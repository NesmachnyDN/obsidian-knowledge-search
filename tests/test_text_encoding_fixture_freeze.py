"""Verify authored encoding judgments, never run a candidate or grant declaration authority."""

import csv
import json
import re
import sys
import tempfile
import unittest
from collections import Counter
from io import StringIO
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from benchmarks.multiformat.generate_text_diagram import materialize
from benchmarks.multiformat.generate_text_encoding import ROOT, verified_encoding_fixtures

BOM = b"\xef\xbb\xbf"
BOUND = 65536
REJECTED_DECLARATIONS = {
    "stale-digest",
    "wrong-root",
    "wrong-source",
    "unsupported-encoding",
    "wrong-schema",
}


def authored_text(block: dict) -> str:
    if "text" in block:
        return block["text"]
    p = block["textPattern"]
    if not 0 <= p["count"] <= BOUND or len(p["unit"]) != 1:
        raise ValueError("fixture pattern bound")
    return p["prefix"] + p["unit"] * p["count"] + p["suffix"]


def declared_codec(case: dict) -> str:
    return "cp1251" if case["declaration"] == "current-cp1251" else "utf-8-sig"


def known_rows(raw: bytes, codec: str, separator: str) -> list[list[str]]:
    return list(
        csv.reader(StringIO(raw.decode(codec), newline=""), delimiter=separator, strict=True)
    )


def line_groups(blocks: list[dict]) -> dict[tuple[int, int], list[dict]]:
    groups = {}
    for block in blocks:
        match = re.fullmatch(
            r"line:([1-9][0-9]*)(?:/page-segment:([1-9][0-9]*))?(?:/chunk:([1-9][0-9]*))?",
            block["nativeItemRef"],
        )
        if not match or block["row"] != int(match[1]):
            raise ValueError("invalid authored TXT locator")
        groups.setdefault((int(match[1]), int(match[2] or 1)), []).append(block)
    return groups


class TextEncodingFixtureFreeze(unittest.TestCase):
    def setUp(self):
        self.raw = verified_encoding_fixtures()
        self.oracle = json.loads((ROOT / "oracle-text-encoding.json").read_bytes())
        self.cases = self.oracle["cases"]

    def test_inventory_and_materialization(self):
        self.assertEqual(len(self.raw), 21)
        self.assertEqual(len(self.cases), 34)
        self.assertEqual(set(self.raw), {c["source"] for c in self.cases})
        self.assertEqual(len({c["caseId"] for c in self.cases}), len(self.cases))
        self.assertTrue(all(len(v) <= BOUND for v in self.raw.values()))
        self.assertEqual(len(self.raw["enc13.txt"]), BOUND)
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "sources"
            materialize(target, self.raw)
            for name, value in self.raw.items():
                self.assertEqual((target / name).read_bytes(), value)
            with self.assertRaises(FileExistsError):
                materialize(target, self.raw)

    def test_declaration_scenario_consistency(self):
        rejected = [c for c in self.cases if c["declaration"] in REJECTED_DECLARATIONS]
        self.assertEqual({c["declaration"] for c in rejected}, REJECTED_DECLARATIONS)
        for case in self.cases:
            with self.subTest(case=case["caseId"]):
                choice = case["declaration"]
                if choice in REJECTED_DECLARATIONS:
                    self.assertIsNone(case["expectedPolicy"])
                    self.assertEqual(case["reason"], "declaration-rejected")
                    self.assertEqual(case["status"], "failed")
                else:
                    self.assertIn(choice, {"none", "current-cp1251"})
                    expected = "declared-cp1251" if choice == "current-cp1251" else "strict-utf8"
                    self.assertEqual(case["expectedPolicy"], expected)

    def test_exact_txt_authored_blocks(self):
        for case in self.cases:
            if not case["source"].endswith(".txt") or case["status"] == "failed":
                continue
            with self.subTest(case=case["caseId"]):
                decoded = self.raw[case["source"]].decode(declared_codec(case))
                lines = decoded.replace("\r\n", "\n").replace("\r", "\n").split("\n")
                groups = line_groups(case["blocks"])
                seen = []
                for number, line in enumerate(lines, 1):
                    parts = line.split("\f")
                    for segment, part in enumerate(parts, 1):
                        if not part:
                            continue
                        group = groups.pop((number, segment))
                        seen.extend(group)
                        self.assert_segment(number, segment, len(parts), part, group)
                self.assertFalse(groups)
                self.assertEqual(seen, case["blocks"])
                expected_status = "partial" if "\f" in decoded else "ok" if seen else "empty"
                self.assertEqual(case["status"], expected_status)
                self.assertEqual(
                    case.get("diagnostics", []),
                    ["form-feed-page-break"] if "\f" in decoded else [],
                )

    def assert_segment(self, number, segment, part_count, part, group):
        texts = [authored_text(b) for b in group]
        self.assertEqual("".join(texts), part)
        ref = f"line:{number}"
        if part_count > 1:
            ref += f"/page-segment:{segment}"
        for index, (block, text) in enumerate(zip(group, texts, strict=True), 1):
            suffix = f"/chunk:{index}" if len(group) > 1 else ""
            self.assertEqual(block["nativeItemRef"], ref + suffix)
            size = len(text.encode("utf-8"))
            self.assertTrue(0 < size <= BOUND)
            if index < len(group):
                # The next entire Unicode scalar cannot fit into this chunk.
                self.assertGreater(size + len(texts[index][0].encode("utf-8")), BOUND)

    def test_exact_csv_authored_cells(self):
        for case in self.cases:
            if not case["source"].endswith(".csv") or case["status"] != "ok":
                continue
            with self.subTest(case=case["caseId"]):
                rows = known_rows(self.raw[case["source"]], declared_codec(case), case["delimiter"])
                cells = [
                    (f"row:{r}:col:{c}", r, text)
                    for r, row in enumerate(rows, 1)
                    for c, text in enumerate(row, 1)
                    if text
                ]
                expected = [
                    (b["nativeItemRef"], b["row"], authored_text(b)) for b in case["blocks"]
                ]
                self.assertEqual(cells, expected)

    def test_content_only_queries_and_negative_absence(self):
        for case in self.cases:
            with self.subTest(case=case["caseId"]):
                refs = {b["nativeItemRef"]: b for b in case["blocks"]}
                self.assertEqual(len(refs), len(case["blocks"]))
                for hit in case["judgments"]:
                    block = refs[hit["nativeItemRef"]]
                    self.assertIn(hit["query"], authored_text(block))
                    self.assertEqual(hit["row"], block["row"])
                    self.assertEqual(
                        sum(hit["query"].encode() in raw for raw in self.raw.values()), 1
                    )
                if case["status"] == "failed":
                    self.assertEqual(case["blocks"], [])
                    self.assertEqual(case["judgments"], [])
                    self.assertIn(case["absentQuery"].encode(), self.raw[case["source"]])
        for query in self.oracle["absentQueries"]:
            self.assertFalse(any(query.encode() in raw for raw in self.raw.values()))

    def test_same_bytes_different_policy_judgments(self):
        for name in ("enc05.txt", "enc03.csv"):
            raw = self.raw[name]
            self.assertNotEqual(raw.decode("utf-8"), raw.decode("cp1251"))
            cases = [c for c in self.cases if c["source"] == name]
            self.assertEqual(len(cases), 2)
            self.assertNotEqual(cases[0]["expectedPolicy"], cases[1]["expectedPolicy"])
            self.assertNotEqual(cases[0]["blocks"], cases[1]["blocks"])
        ascii_cases = [c for c in self.cases if c["source"] == "enc02.csv"]
        self.assertEqual(len(ascii_cases), 2)
        self.assertEqual(ascii_cases[0]["blocks"], ascii_cases[1]["blocks"])
        self.assertNotEqual(ascii_cases[0]["expectedPolicy"], ascii_cases[1]["expectedPolicy"])
        self.assertFalse(re.search("[А-Яа-яЁё]", self.raw["enc04.txt"].decode("cp1251")))

    def test_negative_byte_and_structure_intent(self):
        reasons = Counter(c["reason"] for c in self.cases if c["status"] == "failed")
        self.assertEqual(
            reasons,
            {
                "encoding-declaration-required": 2,
                "declaration-rejected": 6,
                "undefined-cp1251-byte": 2,
                "conflicting-bom": 2,
                "forbidden-control": 2,
                "record-limit": 1,
                "invalid-utf8": 1,
                "malformed-dialect": 1,
                "field-byte-limit": 1,
            },
        )
        for name in ("enc03.txt", "enc01.csv"):
            self.raw[name].decode("cp1251")
            with self.assertRaises(UnicodeDecodeError):
                self.raw[name].decode("utf-8")
        for name in ("enc06.txt", "enc04.csv"):
            self.assertIn(b"\x98", self.raw[name])
            with self.assertRaises(UnicodeDecodeError):
                self.raw[name].decode("cp1251")
        for name in ("enc01.txt", "enc05.csv"):
            self.assertTrue(self.raw[name].startswith(BOM))
        for name in ("enc07.txt", "enc06.csv"):
            self.assertIn(b"\0", self.raw[name])
        self.assertEqual(len(self.raw["enc09.txt"].splitlines()), 8193)
        self.assertTrue(self.raw["enc11.txt"].startswith(BOM))
        with self.assertRaises(UnicodeDecodeError):
            self.raw["enc11.txt"].decode("utf-8-sig")
        with self.assertRaises(csv.Error):
            known_rows(self.raw["enc07.csv"], "cp1251", ";")
        field = known_rows(self.raw["enc08.csv"], "cp1251", ",")[0][1]
        self.assertGreater(len(field.encode("utf-8")), BOUND)
