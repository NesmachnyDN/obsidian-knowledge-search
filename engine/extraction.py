"""Explicit, bounded extraction profiles for local document processing.

Run in an isolated supervised process tree. No profile is a fallback for
another, and no model is downloaded by this module.
"""

import stat
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO
from pathlib import PurePosixPath
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from engine.document import ParsedDocument
from engine.document_limits import source_bytes
from engine.document_profiles import PRACTICAL_PROFILES
from engine.native_document import furniture_kind, map_document
from engine.scope import ScopedReader, Source

MAX_BYTES = 65536
MAX_PAGES = 8
MAX_PAGE_POINTS = 2000
PDF_NATIVE_MAX_PAGE_POINTS = 8192
MAX_ZIP_ENTRIES = 256
MAX_ZIP_EXPANDED = 8 * 1024 * 1024
DOCX = "docling-docx-2.151.1"
PDF = "docling-native-pdf-2.151.1"
OCR = "tesseract-cli-5.3.4-eng-rus"
OCR_RUS_FIRST = "tesseract-cli-5.3.4-rus-eng"
STRUCTURED_PDF = "docling-heron-tableformer-fast-2.151.1"
STRUCTURED_SCAN = "docling-heron-tableformer-fast-tesseract-2.151.1"


@dataclass(frozen=True)
class NativeLimits:
    input_bytes: int
    pages: int
    zip_entries: int
    zip_expanded: int
    timeout: int


PILOT_LIMITS = NativeLimits(MAX_BYTES, MAX_PAGES, MAX_ZIP_ENTRIES, MAX_ZIP_EXPANDED, 20)
# Historical P1.3a measured experiment remains an oracle, not production admission.
SCALE_EXPERIMENT_V1 = NativeLimits(2 * 1024**2, 128, 512, 16 * 1024**2, 60)
# P1.5 sanitized corpus maxima: PDF 49.1 MiB / 964 pages; DOCX 8.1 MiB /
# 51.6 MiB expanded. Finite headroom remains under the existing supervised worker.
PDF_OPERATIONAL_LIMITS = NativeLimits(source_bytes(PDF), 2048, 1024, 128 * 1024**2, 60)
DOCX_OPERATIONAL_LIMITS = NativeLimits(source_bytes(DOCX), 2048, 1024, 128 * 1024**2, 60)


def operational_limits(profile: str) -> NativeLimits:
    if profile == PDF:
        return PDF_OPERATIONAL_LIMITS
    if profile == DOCX:
        return DOCX_OPERATIONAL_LIMITS
    raise ValueError("no native operational limits")


def _docx_relationship_is_inert(target_mode, relationship_type):
    """External hyperlinks are inert metadata; other external OOXML relationships are active/untrusted."""
    if str(target_mode).casefold() != "external":
        return True
    return str(relationship_type).rsplit("/", 1)[-1].casefold() == "hyperlink"


def _docx_external_is_sanitizable(target_mode, relationship_type):
    """External display/template references may be omitted from an in-memory parser copy only."""
    if str(target_mode).casefold() != "external":
        return False
    return str(relationship_type).rsplit("/", 1)[-1].casefold() in {"image", "attachedtemplate"}


def _docx_preflight(data, limits=PILOT_LIMITS):
    from defusedxml.ElementTree import fromstring

    sanitizable_external = False
    with ZipFile(BytesIO(data)) as archive:
        entries = archive.infolist()
        names = set()
        actual_expanded = 0
        if (
            len(entries) > limits.zip_entries
            or sum(i.file_size for i in entries) > limits.zip_expanded
        ):
            raise ValueError("docx expansion bound")
        for item in entries:
            name = item.filename
            if (
                name in names
                or name.startswith("/")
                or "\\" in name
                or ":" in name
                or ".." in PurePosixPath(name).parts
                or item.flag_bits & 1
                or stat.S_ISLNK(item.external_attr >> 16)
            ):
                raise ValueError("unsafe archive entry")
            if item.file_size and (
                item.compress_size <= 0 or item.file_size > 200 * item.compress_size
            ):
                raise ValueError("docx compression ratio bound")
            names.add(name)
            # Verify actual expanded bytes and CRC, not only central-directory claims.
            entry_bytes = 0
            with archive.open(item) as stream:
                while True:
                    block = stream.read(65536)
                    if not block:
                        break
                    entry_bytes += len(block)
                    actual_expanded += len(block)
                    if entry_bytes > item.file_size or actual_expanded > limits.zip_expanded:
                        raise ValueError("docx actual expansion bound")
            if entry_bytes != item.file_size:
                raise ValueError("docx expanded size mismatch")
            if name.endswith(".rels"):
                root = fromstring(archive.read(item))
                for relationship in root:
                    if relationship.get("TargetMode", "").casefold() != "external":
                        continue
                    # Hyperlinks are inert authored metadata for the local DOCX extractor.
                    # They are not dereferenced and therefore do not grant any network
                    # capability. Reviewed external image/template references may be
                    # omitted only from an in-memory parser copy; OLE and unknown active
                    # relationship kinds remain rejected before document conversion.
                    mode, kind = relationship.get("TargetMode", ""), relationship.get("Type", "")
                    if _docx_relationship_is_inert(mode, kind):
                        continue
                    if _docx_external_is_sanitizable(mode, kind):
                        sanitizable_external = True
                        continue
                    raise ValueError("external active document relationship")
            if name.endswith("vbaProject.bin"):
                raise ValueError("active document content")
        if "word/document.xml" not in names or "[Content_Types].xml" not in names:
            raise ValueError("invalid DOCX")
        return (
            bool(
                any(
                    n.startswith(("word/header", "word/footer")) and n.endswith(".xml")
                    for n in names
                )
            ),
            sanitizable_external,
        )


def _docx_without_sanitizable_external(data):
    """Remove only reviewed external image/template relationships from a parser copy."""
    from defusedxml.ElementTree import fromstring

    output = BytesIO()
    with ZipFile(BytesIO(data)) as source, ZipFile(output, "w") as target:
        for item in source.infolist():
            raw = source.read(item)
            if item.filename.endswith(".rels"):
                root = fromstring(raw)
                changed = False
                for relationship in list(root):
                    if _docx_external_is_sanitizable(
                        relationship.get("TargetMode", ""), relationship.get("Type", "")
                    ):
                        root.remove(relationship)
                        changed = True
                if changed:
                    raw = ET.tostring(root, encoding="utf-8", xml_declaration=True)
            target.writestr(item, raw)
    return output.getvalue()


def _pdf_preflight(
    data,
    limits=PILOT_LIMITS,
    *,
    max_page_points=MAX_PAGE_POINTS,
    allow_xref_repair=False,
    diagnostics=None,
):
    from pypdf import PdfReader
    from pypdf.errors import PdfReadError

    if not data.startswith(b"%PDF-"):
        raise ValueError("invalid PDF signature")
    try:
        reader = PdfReader(BytesIO(data), strict=True)
    except PdfReadError:
        if not allow_xref_repair:
            raise
        reader = PdfReader(BytesIO(data), strict=False)
        if diagnostics is not None:
            diagnostics.append("pdf-xref-repaired")
    if reader.is_encrypted or not 1 <= len(reader.pages) <= limits.pages:
        raise ValueError("encrypted or out-of-bound PDF")
    for page in reader.pages:
        if not (
            0 < float(page.mediabox.width) <= max_page_points
            and 0 < float(page.mediabox.height) <= max_page_points
        ):
            raise ValueError("PDF page geometry bound")
    return len(reader.pages)


def _docling(data, path, digest, profile, artifacts=None, tessdata=None, *, limits=PILOT_LIMITS):
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import NativePdfPipelineOptions
    from docling.document_converter import DocumentConverter, NativePdfFormatOption
    from docling_core.types.doc import ContentLayer
    from docling_core.types.io import DocumentStream

    diagnostics = []
    parse_data = data
    if profile == DOCX:
        has_furniture, sanitize_external = _docx_preflight(data, limits)
        if sanitize_external:
            parse_data = _docx_without_sanitizable_external(data)
            diagnostics.append("external-docx-reference-unrepresented")
        converter = DocumentConverter(allowed_formats=[InputFormat.DOCX])
    elif profile in (STRUCTURED_PDF, STRUCTURED_SCAN):
        from engine.structured_pdf import structured_converter

        page_count = _pdf_preflight(data, limits)
        converter = structured_converter(artifacts, tessdata, profile == STRUCTURED_SCAN)
    else:
        page_count = _pdf_preflight(
            data,
            limits,
            max_page_points=PDF_NATIVE_MAX_PAGE_POINTS,
            allow_xref_repair=True,
            diagnostics=diagnostics,
        )
        diagnostics.append("native-pdf-layout-tables-reading-order-not-inferred")
        options = NativePdfPipelineOptions(
            parser_threads=1,
            generate_page_images=False,
            generate_picture_images=False,
            document_timeout=limits.timeout,
        )
        converter = DocumentConverter(
            allowed_formats=[InputFormat.PDF],
            format_options={InputFormat.PDF: NativePdfFormatOption(pipeline_options=options)},
        )
    result = converter.convert(
        DocumentStream(name=PurePosixPath(path).name, stream=BytesIO(parse_data)),
        raises_on_error=False,
        max_num_pages=limits.pages,
        max_file_size=limits.input_bytes,
    )
    status = result.status.value
    if status not in ("success", "partial_success"):
        return ParsedDocument(
            path, digest, "failed", (), ("docling-conversion-failed",), extraction_profile=profile
        )
    if status == "partial_success" or result.errors:
        diagnostics.append("docling-partial-or-diagnostics")
    if profile != DOCX and len(result.document.pages) != page_count:
        diagnostics.append("pdf-page-count-mismatch")
    if profile == DOCX and has_furniture:
        labels = {
            furniture_kind(item, result.document) or item.label.value
            for item, _ in result.document.iterate_items(included_content_layers=set(ContentLayer))
        }
        if not {"page_header", "page_footer"} <= labels:
            diagnostics.append("docx-furniture-not-fully-classified")
    return map_document(
        result.document,
        path,
        digest,
        profile,
        diagnostics,
        require_page_anchors=(profile != DOCX),
        text_representation=("ocr-native-text" if profile == STRUCTURED_SCAN else "native-text"),
    )


def extract(
    reader: ScopedReader, path: str, profile: str, tessdata=None, artifacts=None
) -> ParsedDocument:
    """Never implicitly downgrade a requested extraction profile."""
    try:
        maximum = (
            source_bytes(profile) if profile in (DOCX, PDF, *PRACTICAL_PROFILES) else MAX_BYTES
        )
        source = reader.read(path, maximum)
    except (OSError, ValueError):
        return ParsedDocument(
            path, None, "failed", (), ("source-read-rejected",), extraction_profile=profile
        )
    return extract_verified(source, path, profile, tessdata, artifacts)


def extract_verified(
    source: Source,
    path: str,
    profile: str,
    tessdata=None,
    artifacts=None,
    *,
    limits: NativeLimits | None = None,
) -> ParsedDocument:
    """Parse exactly the supplied verified bytes, never reopen the source."""
    if profile in PRACTICAL_PROFILES:
        if limits is not None:
            raise ValueError("practical profiles own their structural limits")
        if (
            type(source.data) is not bytes
            or len(source.data) > source_bytes(profile)
            or sha256(source.data).hexdigest() != source.digest
        ):
            raise ValueError("invalid verified source")
        from engine.practical_formats import extract as practical_extract

        return practical_extract(source.data, path, source.digest, profile)

    if limits is None:
        limits = operational_limits(profile) if profile in (DOCX, PDF) else PILOT_LIMITS
    elif limits is SCALE_EXPERIMENT_V1:
        if profile not in (DOCX, PDF):
            raise ValueError("unadmitted extraction limits")
    elif limits in (PDF_OPERATIONAL_LIMITS, DOCX_OPERATIONAL_LIMITS):
        if profile not in (DOCX, PDF) or limits is not operational_limits(profile):
            raise ValueError("profile source limit mismatch")
    elif limits is not PILOT_LIMITS:
        raise ValueError("unadmitted extraction limits")

    if (
        type(source.data) is not bytes
        or len(source.data) > limits.input_bytes
        or sha256(source.data).hexdigest() != source.digest
    ):
        raise ValueError("invalid verified source")
    if (
        profile == DOCX
        and not path.lower().endswith(".docx")
        or profile in (PDF, OCR, OCR_RUS_FIRST, STRUCTURED_PDF, STRUCTURED_SCAN)
        and not path.lower().endswith(".pdf")
        or profile not in (DOCX, PDF, OCR, OCR_RUS_FIRST, STRUCTURED_PDF, STRUCTURED_SCAN)
    ):
        return ParsedDocument(
            path,
            source.digest,
            "unsupported",
            (),
            ("format-profile-mismatch",),
            extraction_profile=profile,
        )
    try:
        if profile in (OCR, OCR_RUS_FIRST):
            from engine.ocr import extract_scan

            _pdf_preflight(source.data, limits)
            return extract_scan(
                source.data,
                path,
                source.digest,
                profile,
                tessdata,
                languages="rus+eng" if profile == OCR_RUS_FIRST else "eng+rus",
            )
        return _docling(
            source.data, path, source.digest, profile, artifacts, tessdata, limits=limits
        )
    except Exception as exc:
        # A bounded worker owns resource failures. Do not publish stack traces,
        # filenames or document text from third-party exceptions.
        return ParsedDocument(
            path,
            sha256(source.data).hexdigest(),
            "failed",
            (),
            ("extraction-error:" + type(exc).__name__,),
            extraction_profile=profile,
        )
