"""Test the scoring logic only; no candidate extraction or product claim."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from benchmarks.multiformat.p1_profile_oracle import score_document, summarize_trials
from engine.document import Cell, NativeAnchor, NativeLocation, ParsedBlock, ParsedDocument, Span

DIGEST = "1" * 64
ROW = {
    "source": "synthetic.pdf",
    "format": "pdf",
    "pageCount": 2,
    "judgments": [{"query": "KEY-123", "page": 2}],
}


def pdf_doc(page=2, text="KEY-123", digest=DIGEST, span=None):
    anchor = NativeAnchor(
        "item-1", "body", "native-text", (NativeLocation(page, (0, 0, 10, 10), "TOPLEFT"),)
    )
    block = ParsedBlock(ROW["source"], digest, 0, "paragraph", text, span, (), native=anchor)
    return ParsedDocument(ROW["source"], digest, "ok", (block,), page_count=2)


class P1ProfileOracle(unittest.TestCase):
    def score(self, doc):
        return score_document(doc, ROW, DIGEST, ("KEY-123", "ABSENT-999"))

    def test_exact_native_location_and_identity(self):
        self.assertTrue(self.score(pdf_doc())["pass"])
        self.assertFalse(self.score(pdf_doc(page=1))["pass"])
        self.assertFalse(self.score(pdf_doc(digest="2" * 64))["pass"])
        self.assertFalse(self.score(pdf_doc(span=Span(0, 7, 1, 1)))["pass"])

    def test_no_partial_identifier_or_unexpected_hit(self):
        self.assertFalse(self.score(pdf_doc(text="KEY-1234"))["pass"])
        result = self.score(pdf_doc(text="KEY-123 ABSENT-999"))
        self.assertFalse(result["pass"])
        self.assertEqual(result["unexpected"], ["ABSENT-999"])
        self.assertEqual(result["found"], ["ABSENT-999", "KEY-123"])

    def test_negative_requires_no_content(self):
        negative = {"source": ROW["source"], "expected": "empty-or-partial"}
        empty = ParsedDocument(ROW["source"], DIGEST, "empty", ())
        self.assertTrue(score_document(empty, negative, DIGEST, ("KEY-123",))["pass"])
        document = pdf_doc()
        partial = ParsedDocument(document.path, DIGEST, "partial", document.blocks)
        self.assertFalse(score_document(partial, negative, DIGEST, ("KEY-123",))["pass"])

    def test_markdown_exact_bytes(self):
        row = {
            "source": "synthetic.md",
            "format": "markdown",
            "judgments": [{"query": "KEY-123", "line": 2}],
        }
        original = b"# Header\nKEY-123\n"
        block = ParsedBlock(row["source"], DIGEST, 0, "paragraph", "KEY-123", Span(9, 16, 2, 2), ())
        document = ParsedDocument(row["source"], DIGEST, "ok", (block,))
        self.assertTrue(score_document(document, row, DIGEST, ("KEY-123",), original)["pass"])
        self.assertFalse(
            score_document(document, row, DIGEST, ("KEY-123",), b"# Header\nBAD-999\n")["pass"]
        )

    def test_docx_native_cell_coordinates(self):
        row = {
            "source": "synthetic.docx",
            "format": "docx",
            "judgments": [
                {"query": "CELL-42", "kind": "table-cell", "bodyOrdinal": 1, "row": 2, "column": 2}
            ],
        }
        native = NativeAnchor("table", "body", "table-cell-serialization", row_range=(1, 2))

        def document(column):
            anchor = NativeAnchor(
                "table",
                "body",
                "native-table-cell",
                row_range=(1, 2),
                col_range=(column, column + 1),
            )
            cell = Cell(column + 1, "CELL-42", None, anchor)
            block = ParsedBlock(
                row["source"], DIGEST, 0, "table_row", "CELL-42", None, (), (cell,), native=native
            )
            return ParsedDocument(row["source"], DIGEST, "ok", (block,))

        self.assertTrue(score_document(document(1), row, DIGEST, ("CELL-42",))["pass"])
        self.assertFalse(score_document(document(0), row, DIGEST, ("CELL-42",))["pass"])

    def test_ocr_requires_derived_representation_and_quality(self):
        row = {
            "source": ROW["source"],
            "format": "pdf-scan",
            "pageCount": 1,
            "scan": {"lines": [{"text": "KEY-123 Source"}]},
            "judgments": [{"query": "KEY-123", "page": 1, "representation": "ocr"}],
        }

        def document(text, representation):
            native = NativeAnchor(
                "ocr-line", "body", representation, (NativeLocation(1, (0, 0, 10, 10), "TOPLEFT"),)
            )
            block = ParsedBlock(
                row["source"], DIGEST, 0, "paragraph", text, None, (), native=native
            )
            return ParsedDocument(
                row["source"],
                DIGEST,
                "partial",
                (block,),
                ("ocr-layout-unavailable",),
                page_count=1,
            )

        self.assertTrue(
            score_document(document("KEY-123 Source", "ocr-text"), row, DIGEST, ("KEY-123",))[
                "pass"
            ]
        )
        self.assertFalse(
            score_document(document("KEY-123 Source", "native-text"), row, DIGEST, ("KEY-123",))[
                "pass"
            ]
        )
        self.assertFalse(
            score_document(document("KEY-123 Wrong", "ocr-text"), row, DIGEST, ("KEY-123",))["pass"]
        )


class P1TrialSummary(unittest.TestCase):
    def samples(self):
        return [
            {
                "source": ROW["source"],
                "sourceDigest": DIGEST,
                "profile": "candidate",
                "trial": i,
                "seconds": i,
                "processCpuSeconds": i / 2,
                "chargedPeakBytes": 100 * i,
                "processPeakRssKib": 20 * i,
                "childPeakRssKib": 0,
                "pass": True,
            }
            for i in range(1, 6)
        ]

    def summarize(self, rows):
        return summarize_trials(rows, ROW["source"], DIGEST, "candidate")

    def test_exact_five_trials_and_raw_samples(self):
        rows = self.samples()
        result = self.summarize(list(reversed(rows)))
        self.assertTrue(result["pass"])
        self.assertEqual(result["trials"], rows)
        self.assertEqual(result["metrics"]["seconds"], {"median": 3, "max": 5})
        self.assertEqual(result["metrics"]["chargedPeakBytes"], {"median": 300, "max": 500})
        rows[0]["pass"] = False
        self.assertFalse(self.summarize(rows)["pass"])

    def test_incomplete_duplicate_drift_and_invalid_metrics(self):
        for change in (
            {"trial": 2},
            {"sourceDigest": "2" * 64},
            {"profile": "different"},
            {"seconds": float("inf")},
            {"chargedPeakBytes": -1},
            {"pass": 1},
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                rows = self.samples()
                rows[0].update(change)
                self.summarize(rows)
        with self.assertRaises(ValueError):
            self.summarize(self.samples()[:-1])


if __name__ == "__main__":
    unittest.main()
