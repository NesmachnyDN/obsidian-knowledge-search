"""Verify authored CSV fixtures without running any candidate extractor."""

import csv
import json
import sys
import tempfile
import unittest
from io import StringIO
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from benchmarks.multiformat.generate_csv_utf8 import (
    ROOT,
    csv_fixtures,
    verified_csv_fixtures,
)
from benchmarks.multiformat.generate_text_diagram import materialize


def rows(raw: bytes, delimiter: str) -> list[list[str]]:
    return list(
        csv.reader(
            StringIO(raw.decode("utf-8-sig"), newline=""),
            delimiter=delimiter,
            strict=True,
        )
    )


class CsvUtf8FixtureFreeze(unittest.TestCase):
    def setUp(self):
        self.sources = verified_csv_fixtures()
        self.oracle = json.loads((ROOT / "oracle-csv-utf8.json").read_bytes())

    def test_inventory_and_materialization(self):
        self.assertEqual(self.sources, csv_fixtures())
        self.assertEqual(set(self.sources), {case["source"] for case in self.oracle["cases"]})
        self.assertEqual(len(self.sources), 15)
        with tempfile.TemporaryDirectory() as parent:
            target = Path(parent) / "first"
            materialize(target, self.sources)
            materialize(Path(parent) / "second", csv_fixtures())
            with self.assertRaises(FileExistsError):
                materialize(target, self.sources)
            for name, raw in self.sources.items():
                self.assertEqual((target / name).read_bytes(), raw)
                self.assertEqual((Path(parent) / "second" / name).read_bytes(), raw)
                raw.decode("utf-8", errors="strict")

    def test_positive_authored_cells(self):
        cases = [case for case in self.oracle["cases"] if case["status"] == "ok"]
        self.assertEqual(len(cases), 8)
        for delimiter in (",", ";", "\t", None):
            self.assertEqual(sum(case["delimiter"] == delimiter for case in cases), 2)
        for case in cases:
            raw = self.sources[case["source"]]
            delimiters = (case["delimiter"],) if case["delimiter"] else (",", ";", "\t")
            for delimiter in delimiters:
                self.assertEqual(rows(raw, delimiter), case["rows"])
            for hit in case["judgments"]:
                row, column = hit["row"], hit["column"]
                query = hit["query"]
                self.assertIn(query, case["rows"][row - 1][column - 1])
                self.assertEqual(hit["nativeItemRef"], f"row:{row}:col:{column}")
                self.assertEqual(sum(query.encode() in raw for raw in self.sources.values()), 1)
        self.assertTrue(self.sources["c01.csv"].startswith(b"\xef\xbb\xbf"))

    def test_negative_intent_and_absent_queries(self):
        negative = {
            case["source"]: case["reason"]
            for case in self.oracle["cases"]
            if case["status"] == "failed"
        }
        self.assertEqual(set(negative), {f"n{i:02}.csv" for i in range(1, 7)})
        ambiguous = self.sources["n01.csv"]
        self.assertTrue(
            all({len(row) for row in rows(ambiguous, sep)} == {2} for sep in (",", ";"))
        )
        self.assertEqual({len(row) for row in rows(self.sources["n02.csv"], ",")}, {2, 3})
        with self.assertRaises(csv.Error):
            rows(self.sources["n03.csv"], ",")
        self.assertIn(b"\x00", self.sources["n04.csv"])
        self.assertEqual(len(rows(self.sources["n05.csv"], ",")), 8193)
        self.assertEqual(len(rows(self.sources["n06.csv"], ",")[0]), 257)
        self.assertEqual(self.sources["e01.csv"], b"")
        for query in self.oracle["absentQueries"]:
            self.assertFalse(any(query.encode() in raw for raw in self.sources.values()))
