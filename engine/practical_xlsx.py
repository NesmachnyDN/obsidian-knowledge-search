"""Native XLSX cell values and authored formula/cache fields, without evaluation."""

import re
from xml.etree import ElementTree as ET

from engine.practical_common import MAX_COLUMNS, MAX_ROWS, Evidence, FormatError, namespace
from engine.practical_ooxml import Package, relationship_id, tag

SHEET_NS = (
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "http://purl.oclc.org/ooxml/spreadsheetml/main",
)
MAIN_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
MAX_SHEETS = 128
MAX_CELLS = 131072
# P1.5 real corpus contains a valid workbook part with ~85k XML nodes.
# Keep this increase XLSX-only and below the package/archive/text bounds.
XLSX_MAX_XML_NODES = 131072
CELL = re.compile(r"([A-Z]{1,3})([1-9][0-9]{0,6})")
NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?")


def _coordinate(ref: str) -> tuple[int, int]:
    match = CELL.fullmatch(ref)
    if not match:
        raise FormatError("invalid cell coordinate")
    column = 0
    for char in match[1]:
        column = column * 26 + ord(char) - ord("A") + 1
    row = int(match[2])
    if column > 16384 or row > 1048576:
        raise FormatError("cell outside worksheet")
    return row, column


def _rich_text(node: ET.Element, ns: str, evidence: Evidence) -> str:
    pieces = []
    for child in node:
        if child.tag == tag(ns, "t"):
            pieces.append(child.text or "")
        elif child.tag == tag(ns, "r"):
            pieces.extend(t.text or "" for t in child if t.tag == tag(ns, "t"))
        elif child.tag not in (tag(ns, "rPh"), tag(ns, "phoneticPr")):
            evidence.partial("unsupported-spreadsheet-text-structure")
        else:
            evidence.partial("unrepresented-phonetic-text")
    return "".join(pieces)


def _value(cell: ET.Element, ns: str, shared: list[str], evidence: Evidence) -> tuple[str, str]:
    kind = cell.get("t", "n")
    raw = cell.findtext(tag(ns, "v"), "")
    if kind == "s":
        if not re.fullmatch(r"[0-9]{1,8}", raw) or int(raw) >= len(shared):
            raise FormatError("invalid shared string reference")
        return shared[int(raw)], "cell-text"
    if kind == "inlineStr":
        node = cell.find(tag(ns, "is"))
        if node is None:
            evidence.partial("inline-string-container-missing")
            return "", "cell-text"
        return _rich_text(node, ns, evidence), "cell-text"
    if kind == "b":
        if raw not in ("0", "1"):
            raise FormatError("invalid boolean cell")
        return raw, "cell-boolean"
    if kind == "n":
        if raw and not NUMBER.fullmatch(raw):
            raise FormatError("invalid numeric cell")
        return raw, "cell-number"
    if kind in ("str", "e", "d"):
        return raw, {"str": "cell-text", "e": "cell-error", "d": "cell-date"}[kind]
    raise FormatError("unsupported cell type")


def _worksheet(
    package: Package, part: str, sheet_ref: str, name: str, shared: list[str], evidence: Evidence
) -> int:
    root = package.root(
        part,
        SHEET_NS,
        "worksheet",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
    )
    ns = namespace(root.tag)
    sheet_data = root.find(tag(ns, "sheetData"))
    if sheet_data is None:
        raise FormatError("missing worksheet data")
    cells: set[str] = set()
    rows: set[int] = set()
    columns: set[int] = set()
    for row_node in sheet_data:
        if row_node.tag != tag(ns, "row"):
            raise FormatError("invalid worksheet row")
        for cell in row_node:
            if cell.tag != tag(ns, "c"):
                evidence.partial("unsupported-row-structure")
                continue
            ref = cell.get("r", "")
            row, column = _coordinate(ref)
            if ref in cells or row_node.get("r", str(row)) != str(row):
                raise FormatError("duplicate or inconsistent cell coordinate")
            cells.add(ref)
            rows.add(row)
            columns.add(column)
            if len(cells) > MAX_CELLS or len(rows) > MAX_ROWS or len(columns) > MAX_COLUMNS:
                raise FormatError("worksheet structure bound")
            locator = f"{sheet_ref}!{ref}"
            value, kind = _value(cell, ns, shared, evidence)
            formula = cell.find(tag(ns, "f"))
            if formula is not None:
                if formula.text:
                    evidence.add(
                        "formula",
                        formula.text,
                        locator + "/formula",
                        headings=(name,),
                        row=row,
                        representation="native-field",
                    )
                else:
                    evidence.partial("formula-text-unavailable")
                if formula.get("t", "normal") != "normal":
                    evidence.partial("formula-structure-not-expanded")
                evidence.add(
                    "cached-" + kind,
                    value,
                    locator + "/cached",
                    headings=(name,),
                    row=row,
                    representation="native-field",
                )
            else:
                evidence.add(kind, value, locator, headings=(name,), row=row)
    if any(
        root.find(tag(ns, name)) is not None
        for name in ("drawing", "legacyDrawing", "oleObjects", "controls", "headerFooter", "extLst")
    ):
        evidence.partial("unsupported-worksheet-content")
    return len(cells)


def xlsx(data: bytes, evidence: Evidence) -> None:
    package = Package(data, max_xml_nodes=XLSX_MAX_XML_NODES)
    if package.external_content:
        evidence.partial("external-package-content-unrepresented")
    workbook = package.main(MAIN_TYPE)
    root = package.root(workbook, SHEET_NS, "workbook")
    ns = namespace(root.tag)
    shared_part = package.unique(workbook, "sharedStrings")
    shared = []
    if shared_part:
        strings = package.root(
            shared_part,
            SHEET_NS,
            "sst",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
        )
        shared_ns = namespace(strings.tag)
        shared = [
            _rich_text(node, shared_ns, evidence)
            for node in strings
            if node.tag == tag(shared_ns, "si")
        ]
        if len(shared) > MAX_CELLS:
            raise FormatError("shared strings bound")
    sheets = root.find(tag(ns, "sheets"))
    if sheets is None or not 1 <= len(sheets) <= MAX_SHEETS:
        raise FormatError("worksheet count bound")
    ids: set[str] = set()
    names: set[str] = set()
    parts: set[str] = set()
    total = 0
    for sheet in sheets:
        identity, name = sheet.get("sheetId", ""), sheet.get("name", "")
        if (
            sheet.tag != tag(ns, "sheet")
            or not re.fullmatch(r"[1-9][0-9]{0,9}", identity)
            or identity in ids
            or not name
            or name.casefold() in names
        ):
            raise FormatError("invalid worksheet identity")
        ids.add(identity)
        names.add(name.casefold())
        ref = f"sheet:{identity}"
        evidence.add("sheet", name, ref + "/name", headings=(name,))
        state = sheet.get("state", "visible")
        if state not in ("visible", "hidden", "veryHidden"):
            raise FormatError("invalid worksheet state")
        if "state" in sheet.attrib:
            evidence.add(
                "sheet-state",
                state,
                ref + "/state",
                headings=(name,),
                representation="native-field",
            )
        relation = package.relationship(workbook, relationship_id(sheet))
        if relation.target in parts:
            raise FormatError("duplicate worksheet target")
        parts.add(relation.target)
        if relation.is_kind("worksheet"):
            total += _worksheet(package, relation.target, ref, name, shared, evidence)
            if total > MAX_CELLS:
                raise FormatError("workbook cell bound")
        elif relation.is_kind("chartsheet"):
            evidence.partial("unsupported-chart-sheet")
        else:
            raise FormatError("unsupported worksheet relationship")
    if package.has_unrepresented_parts(
        (
            "xl/media/",
            "xl/charts/",
            "xl/embeddings/",
            "xl/comments",
            "xl/drawings/",
            "xl/threadedcomments/",
            "xl/pivottables/",
            "xl/externallinks/",
        )
    ):
        evidence.partial("unsupported-embedded-content")
