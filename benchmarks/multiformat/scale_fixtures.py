"""Deterministic scale corpus recipe, independent of extractor output.

No real document input, filesystem enumeration or persisted binary fixtures.
The existing reviewed synthetic Word package and pinned font are reused.
"""

from hashlib import sha256
from io import BytesIO
from zipfile import ZIP_STORED, ZipFile, ZipInfo

CASES = {
    "pdf-16": ("pdf", 16),
    "pdf-64": ("pdf", 64),
    "pdf-128": ("pdf", 128),
    "docx-400": ("docx", 400),
    "docx-1200": ("docx", 1200),
    "docx-3000": ("docx", 3000),
}
NEGATIVES = {"pdf-page-overflow": ("pdf", 129), "docx-invalid": ("docx", 0)}


def rows(case):
    fmt, count = CASES[case]
    if fmt == "pdf":
        return [
            (f"SCALE-PDF-{page:03d}-{line:02d}", page)
            for page in range(1, count + 1)
            for line in range(1, 9)
        ]
    return [(f"SCALE-DOC-{n:04d}", n) for n in range(1, count + 1)]


def pdf(count):
    from importlib.metadata import version

    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen.canvas import Canvas

    from benchmarks.multiformat.generate_p1_documents import FONT, FONT_HASH, VERSIONS

    if sha256(FONT.read_bytes()).hexdigest() != FONT_HASH or any(
        version(name) != expected for name, expected in VERSIONS.items()
    ):
        raise ValueError("fixture generator identity drift")
    pdfmetrics.registerFont(TTFont("FixtureSans", str(FONT)))
    output = BytesIO()
    canvas = Canvas(output, pagesize=(595, 842), invariant=1, pageCompression=0)
    for page in range(1, count + 1):
        canvas.setFont("FixtureSans", 12)
        for line in range(1, 9):
            canvas.drawString(
                40, 780 - line * 35, f"SCALE-PDF-{page:03d}-{line:02d} Контур Local source evidence"
            )
        canvas.showPage()
    canvas.save()
    return output.getvalue()


def docx(count):
    from benchmarks.multiformat.generate_p1_documents import docx_bytes

    if count == 0:
        return b"PK\x03\x04"  # deliberately malformed inert ZIP
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = "".join(
        f"<w:p><w:r><w:t>SCALE-DOC-{n:04d} Архив Local source evidence.</w:t></w:r></w:p>"
        for n in range(1, count + 1)
    )
    output = BytesIO()
    with ZipFile(BytesIO(docx_bytes())) as old, ZipFile(output, "w", ZIP_STORED) as target:
        for name in sorted(old.namelist()):
            data = old.read(name)
            if name == "word/document.xml":
                data = f'<w:document xmlns:w="{w}"><w:body>{body}</w:body></w:document>'.encode()
            entry = ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            entry.compress_type = ZIP_STORED
            target.writestr(entry, data)
    return output.getvalue()


def generate(case):
    fmt, count = (CASES | NEGATIVES)[case]
    return fmt, pdf(count) if fmt == "pdf" else docx(count)
