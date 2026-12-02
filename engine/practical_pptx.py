"""Native slide paragraphs, table cells and accessible notes, without rendering."""

from collections import Counter
import re
from xml.etree import ElementTree as ET

from engine.practical_common import Evidence, FormatError, MAX_COLUMNS, MAX_ROWS, namespace
from engine.practical_ooxml import Package, relationship_id, tag

PRESENTATION_NS = (
    "http://schemas.openxmlformats.org/presentationml/2006/main",
    "http://purl.oclc.org/ooxml/presentationml/main",
)
DRAWING_NS = (
    "http://schemas.openxmlformats.org/drawingml/2006/main",
    "http://purl.oclc.org/ooxml/drawingml/main",
)
MAIN_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"
MAX_SLIDES = 128
MAX_SHAPES = 8192


def _paragraphs(
    body: ET.Element, ref: str, evidence: Evidence, heading: str, layer: str, kind: str
) -> None:
    for index, paragraph in enumerate(
        (p for p in body if p.tag in {tag(ns, "p") for ns in DRAWING_NS}), 1
    ):
        ns = namespace(paragraph.tag)
        runs = []
        for node in paragraph:
            if node.tag in (tag(ns, "r"), tag(ns, "fld")):
                runs.append(node.findtext(tag(ns, "t"), ""))
            elif node.tag == tag(ns, "br"):
                runs.append("\n")
            elif node.tag not in (tag(ns, "pPr"), tag(ns, "endParaRPr")):
                evidence.partial("unsupported-slide-paragraph")
        evidence.add(kind, "".join(runs), f"{ref}/p:{index}", headings=(heading,), layer=layer)


def _table(table: ET.Element, ref: str, evidence: Evidence, heading: str, layer: str) -> None:
    ns = namespace(table.tag)
    for row, tr in enumerate(table.findall(tag(ns, "tr")), 1):
        if row > MAX_ROWS:
            raise FormatError("slide table row bound")
        for col, cell in enumerate(tr.findall(tag(ns, "tc")), 1):
            if col > MAX_COLUMNS:
                raise FormatError("slide table column bound")
            body = cell.find(tag(ns, "txBody"))
            if body is not None:
                _paragraphs(
                    body, f"{ref}/row:{row}:col:{col}", evidence, heading, layer, "table-cell"
                )


def _shape_tree(root: ET.Element, ref: str, evidence: Evidence, heading: str, layer: str) -> None:
    ns = namespace(root.tag)
    tree = root.find(f"{tag(ns, 'cSld')}/{tag(ns, 'spTree')}")
    if tree is None:
        raise FormatError("missing slide shape tree")
    # XML admission already bounds the tree. Count every authored shape ID,
    # including unsupported shapes and the root group, before using any ID as
    # an unambiguous locator. Later occurrences cannot invalidate earlier hits.
    id_counts = Counter(
        info.get("id", "")
        for info in tree.iter(tag(ns, "cNvPr"))
        if re.fullmatch(r"[1-9][0-9]{0,9}", info.get("id", ""))
    )
    shape_count = 0

    def visit(parent: ET.Element, prefix: tuple[int, ...] = ()) -> None:
        nonlocal shape_count
        for ordinal, shape in enumerate(parent, 1):
            kind = shape.tag.rsplit("}", 1)[-1]
            if kind in ("nvGrpSpPr", "grpSpPr"):
                continue
            if (
                kind not in ("sp", "grpSp", "graphicFrame", "cxnSp", "pic")
                or namespace(shape.tag) != ns
            ):
                evidence.partial("unsupported-slide-shape")
                continue
            nv = next((child for child in shape if child.tag.startswith("{" + ns + "}nv")), None)
            info = nv.find(tag(ns, "cNvPr")) if nv is not None else None
            identity = info.get("id", "") if info is not None else ""
            shape_count += 1
            if shape_count > MAX_SHAPES:
                raise FormatError("slide shape count bound")
            position = prefix + (ordinal,)
            if id_counts[identity] == 1:
                shape_ref = f"{ref}/shape:{identity}"
            else:
                evidence.partial("noncanonical-slide-shape-identity")
                shape_ref = f"{ref}/shape-order:{'.'.join(map(str, position))}"
            if kind == "grpSp":
                visit(shape, position)
            elif kind in ("sp", "cxnSp"):
                body = shape.find(tag(ns, "txBody"))
                if body is not None:
                    _paragraphs(
                        body,
                        shape_ref,
                        evidence,
                        heading,
                        layer,
                        "notes" if layer == "notes" else "slide-text",
                    )
            elif kind == "graphicFrame":
                tables = [
                    node for node in shape.iter() if node.tag in {tag(d, "tbl") for d in DRAWING_NS}
                ]
                if len(tables) != 1:
                    evidence.partial("unsupported-slide-graphic")
                else:
                    _table(tables[0], shape_ref, evidence, heading, layer)
            else:
                evidence.partial("unsupported-embedded-content")

    visit(tree)


def pptx(data: bytes, evidence: Evidence) -> None:
    package = Package(data)
    if package.external_content:
        evidence.partial("external-package-content-unrepresented")
    presentation = package.main(MAIN_TYPE)
    root = package.root(presentation, PRESENTATION_NS, "presentation")
    ns = namespace(root.tag)
    slide_list = root.find(tag(ns, "sldIdLst"))
    if slide_list is None:
        return  # Empty presentation, not a guessed slide list.
    if len(slide_list) > MAX_SLIDES:
        raise FormatError("slide count bound")
    ids: set[str] = set()
    parts: set[str] = set()
    for item in slide_list:
        identity = item.get("id", "")
        if (
            item.tag != tag(ns, "sldId")
            or not re.fullmatch(r"[1-9][0-9]{0,9}", identity)
            or identity in ids
        ):
            raise FormatError("invalid slide identity")
        ids.add(identity)
        relation = package.relationship(presentation, relationship_id(item))
        if not relation.is_kind("slide") or relation.target in parts:
            raise FormatError("invalid slide relationship")
        parts.add(relation.target)
        ref = f"slide:{identity}"
        slide = package.root(
            relation.target,
            PRESENTATION_NS,
            "sld",
            "application/vnd.openxmlformats-officedocument.presentationml.slide+xml",
        )
        name = slide.find(tag(namespace(slide.tag), "cSld"))
        if name is not None and name.get("name"):
            evidence.add("slide-name", name.attrib["name"], ref + "/name")
        _shape_tree(slide, ref, evidence, ref, "body")
        notes = package.unique(relation.target, "notesSlide")
        if notes:
            if notes in parts:
                raise FormatError("duplicate notes target")
            parts.add(notes)
            notes_root = package.root(
                notes,
                PRESENTATION_NS,
                "notes",
                "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml",
            )
            _shape_tree(notes_root, ref + "/notes", evidence, ref, "notes")
    if package.has_unrepresented_parts(
        (
            "ppt/media/",
            "ppt/embeddings/",
            "ppt/charts/",
            "ppt/diagrams/",
            "ppt/comments/",
            "ppt/commentauthors",
        )
    ):
        evidence.partial("unsupported-embedded-content")
