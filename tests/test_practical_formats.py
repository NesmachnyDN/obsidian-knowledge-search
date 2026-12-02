"""P1.3b acceptance against independently authored synthetic documents."""

import sys
import unittest
from hashlib import sha256
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from benchmarks.multiformat.practical_format_fixtures import (
    documents,
    archive,
    workbook_parts,
    presentation_parts,
)
from engine.advanced_protocol import project_bound_document
from engine.document_profiles import PRACTICAL_PROFILES
from engine.extraction import extract_verified
from engine.scope import Source


def project(path: str, raw: bytes) -> dict:
    profile = next(key for key, value in PRACTICAL_PROFILES.items() if path.endswith("." + value))
    source = Source(raw, sha256(raw).hexdigest())
    doc = extract_verified(source, path, profile)
    return project_bound_document(doc, raw, "a" * 64, profile, path, source.digest)


def fields(result: dict) -> dict[str, str]:
    return {block["locator"]["nativeItemRef"]: block["originalText"] for block in result["blocks"]}


class PracticalFormats(unittest.TestCase):
    def test_exact_source_projection(self):
        for path, raw in documents().items():
            with self.subTest(path=path):
                result = project(path, raw)
                self.assertEqual(result["extractionStatus"], "ok")
                self.assertEqual(result["sourceId"], path)
                self.assertEqual(result["sourceType"], path.rsplit(".", 1)[1])
                self.assertEqual(result["sha256"], sha256(raw).hexdigest())
                self.assertTrue(result["blocks"])
                self.assertEqual(len(fields(result)), len(result["blocks"]))
                self.assertEqual(result, project(path, raw))
                for order, block in enumerate(result["blocks"]):
                    self.assertEqual(block["order"], order)
                    self.assertEqual(block["locator"]["sourceVersion"], result["sha256"])
                    self.assertEqual(block["locator"]["blockOrder"], order)

    def test_workbook_authored_values_and_formulas(self):
        values = fields(project("book.xlsx", documents()["book.xlsx"]))
        self.assertEqual(values["sheet:3/name"], "Бюджет Budget")
        self.assertEqual(values["sheet:3!A2"], "РАСХОД-101 XLSX-CANON")
        self.assertEqual(values["sheet:3!B2"], "XLSX-SHARED")
        self.assertEqual(values["sheet:3!C2"], "125.50")
        self.assertEqual(values["sheet:3!D2/formula"], "SUM(C2:C2)")
        self.assertEqual(values["sheet:3!D2/cached"], "125.50")
        self.assertEqual(values["sheet:7/state"], "hidden")
        self.assertEqual(values["sheet:7!A1"], "XLSX-HIDDEN")

    def test_presentation_order_and_structure(self):
        values = fields(project("deck.pptx", documents()["deck.pptx"]))
        self.assertEqual(
            list(values.items()),
            [
                ("slide:901/shape:2/p:1", "ПРЕЗЕНТАЦИЯ-102 PPTX-CANON"),
                ("slide:901/shape:2/p:2", "SECOND-PARAGRAPH"),
                ("slide:901/shape:5/p:1", "PPTX-GROUP"),
                ("slide:901/shape:6/row:1:col:1/p:1", "PPTX-CELL"),
                ("slide:901/notes/shape:2/p:1", "PPTX-NOTE"),
                ("slide:257/shape:2/p:1", "PPTX-SECOND-SLIDE"),
            ],
        )

    def test_inert_external_workbook_relationship_is_partial_and_never_resolved(self):
        parts = workbook_parts()
        rels = "xl/_rels/workbook.xml.rels"
        parts[rels] = str(parts[rels]).replace(
            "</Relationships>",
            '<Relationship Id="rExternal" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" '
            'Target="https://example.invalid/private" TargetMode="External"/>'
            "</Relationships>",
        )
        result = project("book.xlsx", archive(parts))
        self.assertEqual(result["extractionStatus"], "partial")
        self.assertIn("external-package-content-unrepresented", result["diagnostics"])
        self.assertTrue(result["blocks"])
        self.assertNotIn(
            "example.invalid", "".join(block["originalText"] for block in result["blocks"])
        )

    def test_long_text_line_is_losslessly_chunked_with_addressable_locators(self):
        authored = ("А" * 70000).encode("utf-8")
        result = project("long.txt", authored)
        self.assertEqual(result["extractionStatus"], "ok")
        self.assertGreater(len(result["blocks"]), 1)
        self.assertTrue(
            all(
                block["locator"]["nativeItemRef"].startswith("line:1/chunk:")
                for block in result["blocks"]
            )
        )
        self.assertEqual("".join(block["originalText"] for block in result["blocks"]), "А" * 70000)

    def test_plain_text_form_feed_is_an_explicit_partial_page_break(self):
        result = project("pages.txt", b"PAGE-ONE\fPAGE-TWO\nTHIRD")
        self.assertEqual(result["extractionStatus"], "partial")
        self.assertIn("form-feed-page-break", result["diagnostics"])
        self.assertEqual(
            fields(result),
            {
                "line:1/page-segment:1": "PAGE-ONE",
                "line:1/page-segment:2": "PAGE-TWO",
                "line:2": "THIRD",
            },
        )
        self.assertEqual([block["locator"]["row"] for block in result["blocks"]], [1, 1, 2])
        self.assertEqual(project("bad.csv", b"a,b\f1,2")["extractionStatus"], "failed")

    def test_xlsx_uses_scoped_xml_node_headroom_without_widening_package_default(self):
        from engine.practical_common import FormatError
        from engine.practical_ooxml import Package

        parts = workbook_parts()
        parts["xl/styles.xml"] = (
            "<styleSheet>"
            + "".join(f'<xf numFmtId="{index % 164}"/>' for index in range(70000))
            + "</styleSheet>"
        )
        raw = archive(parts)
        with self.assertRaises(FormatError):
            Package(raw)
        result = project("bounded.xlsx", raw)
        self.assertIn(result["extractionStatus"], ("ok", "partial"))
        self.assertTrue(result["blocks"])

        parts["xl/styles.xml"] = (
            "<styleSheet>"
            + "".join(f'<xf numFmtId="{index % 164}"/>' for index in range(131073))
            + "</styleSheet>"
        )
        self.assertEqual(project("over-bound.xlsx", archive(parts))["extractionStatus"], "failed")

    def test_native_archi_ownership_and_authored_relationship(self):
        values = fields(project("model.archimate", documents()["model.archimate"]))
        self.assertEqual(
            [key for key, val in values.items() if val == "ARCH-OWNER"],
            ["id:actor-1/property:1/@value"],
        )
        self.assertEqual(values["id:actor-1/@xsi:type"], "archimate:BusinessActor")
        self.assertEqual(values["id:rel-1/@source"], "actor-1")
        self.assertEqual(values["id:rel-1/@target"], "target-1")
        self.assertEqual(values["id:rel-1/@xsi:type"], "archimate:ServingRelationship")
        self.assertEqual(values["id:view-1/@name"], "ARCH-VIEW")

    def test_exchange_ownership_and_organization(self):
        values = fields(project("exchange.archimate", documents()["exchange.archimate"]))
        self.assertEqual(
            [key for key, val in values.items() if val == "EXCHANGE-OWNER"],
            ["id:exchange-1/property:1/value:1"],
        )
        self.assertEqual(values["id:exchange-rel/@source"], "exchange-1")
        self.assertEqual(values["id:exchange-rel/@target"], "exchange-2")
        self.assertIn("EXCHANGE-FOLDER", values.values())
        self.assertEqual(values["id:view-exchange/name:1"], "EXCHANGE-VIEW")

    def test_csv_quotes_and_single_column(self):
        values = fields(project("table.csv", documents()["table.csv"]))
        self.assertEqual(values["row:2:col:2"], 'CSV-CANON; escaped "quote"\r\ncontinuation')
        self.assertEqual(
            fields(project("single.csv", b"Name\nAlpha\n")),
            {"row:1:col:1": "Name", "row:2:col:1": "Alpha"},
        )
        self.assertEqual(
            fields(project("formula.csv", b'formula\n"=SUM(1,2)"\n'))["row:2:col:1"], "=SUM(1,2)"
        )

    def test_text_blank_lines_and_encoding(self):
        self.assertEqual(
            fields(project("notes.txt", documents()["notes.txt"])),
            {"line:1": "ТЕКСТ-106", "line:3": "TXT-CANON"},
        )
        self.assertEqual(
            fields(project("legacy.txt", "ТЕКСТ-102\n".encode("cp1251"))), {"line:1": "ТЕКСТ-102"}
        )

    def test_invalid_inputs_not_published(self):
        for path, raw in [
            ("bad.txt", b"\xff"),
            ("bad.xlsx", b"not a workbook"),
            ("bad.pptx", b"not a presentation"),
            ("bad.archimate", b"<model/>"),
            ("bad.csv", b"a,b\n1,2,3\n"),
        ]:
            with self.subTest(path=path):
                result = project(path, raw)
                self.assertEqual(result["extractionStatus"], "failed")
                self.assertEqual(result["blocks"], [])

    def test_malformed_workbook_not_published(self):
        parts = workbook_parts()
        part = "xl/worksheets/not-ordinal.xml"
        parts[part] = str(parts[part]).replace(
            '<c r="B2" t="s"><v>0</v>', '<c r="B2" t="s"><v>999</v>'
        )
        result = project("bad.xlsx", archive(parts))
        self.assertEqual(result["extractionStatus"], "failed")
        self.assertEqual(result["blocks"], [])

    def test_ooxml_requires_valid_package_relationships_and_content(self):
        part = "xl/worksheets/not-ordinal.xml"
        parts = workbook_parts()
        parts[part] = str(parts[part]).replace('r="A2" ', "", 1)
        self.assertEqual(project("bad.xlsx", archive(parts))["extractionStatus"], "failed")
        parts = workbook_parts()
        rels = "xl/_rels/workbook.xml.rels"
        parts[rels] = str(parts[rels]).replace(
            "/xl/worksheets/not-ordinal.xml", "sharedStrings.xml"
        )
        self.assertEqual(project("bad.xlsx", archive(parts))["extractionStatus"], "failed")
        parts = workbook_parts()
        parts[rels] = str(parts[rels]).replace('Id="rSheet"', 'Id="rSheet" TargetMode="External"')
        self.assertEqual(project("bad.xlsx", archive(parts))["extractionStatus"], "failed")
        parts = workbook_parts()
        parts["[Content_Types].xml"] = str(parts["[Content_Types].xml"]).replace(
            "spreadsheetml.sheet.main+xml", "spreadsheetml.sheet.macroEnabled.main+xml"
        )
        self.assertEqual(project("bad.xlsx", archive(parts))["extractionStatus"], "failed")
        slides = presentation_parts()
        slides["ppt/presentation.xml"] = str(slides["ppt/presentation.xml"]).replace(
            'id="257"', 'id="901"'
        )
        self.assertEqual(project("bad.pptx", archive(slides))["extractionStatus"], "failed")

    def test_unresolved_archimate_endpoint_is_partial_not_inferred(self):
        raw = documents()["model.archimate"].replace(b'target="target-1"', b'target="missing-id"')
        result = project("model.archimate", raw)
        self.assertEqual(result["extractionStatus"], "partial")
        self.assertEqual(fields(result)["id:rel-1/@target"], "missing-id")
        self.assertIn("unresolved-authored-endpoint", result["diagnostics"])
