"""Verify frozen synthetic originals and oracle, not parser acceptance."""

from collections import Counter
from hashlib import sha256
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile, BadZipFile
import json
import unittest

ROOT = Path(__file__).resolve().parents[1] / "benchmarks" / "multiformat"
FIXTURES = ROOT / "fixtures-p1-documents"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class P1DocumentFixtureFreeze(unittest.TestCase):
    def setUp(self):
        self.oracle_raw = (ROOT / "oracle-p1-documents.json").read_bytes()
        self.oracle = json.loads(self.oracle_raw)
        self.manifest = json.loads((ROOT / "manifest-p1-documents.json").read_bytes())

    def test_exact_bytes_and_historical_binding(self):
        self.assertEqual(self.manifest["oracleSha256"], sha256(self.oracle_raw).hexdigest())
        historical = ROOT.parent / "extraction" / "manifest.json"
        self.assertEqual(
            self.manifest["historicalManifestSha256"], sha256(historical.read_bytes()).hexdigest()
        )
        sources = self.manifest["sources"]
        self.assertEqual(set(sources), {p.name for p in FIXTURES.iterdir()})
        for name, metadata in sources.items():
            raw = (FIXTURES / name).read_bytes()
            self.assertEqual(metadata, {"bytes": len(raw), "sha256": sha256(raw).hexdigest()})
            self.assertLessEqual(len(raw), 65536)

    def test_positive_and_negative_partition(self):
        rows = self.oracle["positive"] + self.oracle["negative"]
        self.assertEqual(len(rows), len({r["source"] for r in rows}))
        self.assertEqual({r["source"] for r in rows}, set(self.manifest["sources"]))
        self.assertEqual(
            Counter(r["format"] for r in self.oracle["positive"]),
            {"markdown": 2, "pdf": 2, "docx": 2, "pdf-scan": 2},
        )
        self.assertEqual(
            len({self.manifest["sources"][r["source"]]["sha256"] for r in self.oracle["positive"]}),
            8,
        )
        self.assertEqual(
            {r["reason"] for r in self.oracle["negative"]},
            {
                "encrypted",
                "extension-mismatch",
                "truncated-container",
                "external-relationship",
                "blank-page",
            },
        )
        for row in self.oracle["positive"]:
            for hit in row["judgments"]:
                self.assertNotIn(hit["query"], row["source"])
        mixed = self.oracle["mixedQueries"][0]
        self.assertEqual(
            set(mixed["sources"]),
            {
                r["source"]
                for r in self.oracle["positive"]
                if any(hit["query"] == mixed["query"] for hit in r["judgments"])
            },
        )
        self.assertEqual(self.oracle["mixedQueries"][1]["sources"], [])

    def test_docx_authored_structure(self):
        expected_parts = {
            "[Content_Types].xml",
            "_rels/.rels",
            "word/_rels/document.xml.rels",
            "word/document.xml",
            "word/styles.xml",
            "word/numbering.xml",
            "word/header1.xml",
            "word/footer1.xml",
        }
        docx_rows = [r for r in self.oracle["positive"] if r["format"] == "docx"]
        for name in [r["source"] for r in docx_rows] + ["n14.docx"]:
            with ZipFile(FIXTURES / name) as archive:
                self.assertEqual(set(archive.namelist()), expected_parts)
                self.assertEqual(len(archive.namelist()), len(expected_parts))
                self.assertIsNone(archive.testzip())
        self.assertEqual(self.manifest["fontProvenance"], "P1-FONT-NOTICE.md")
        self.assertIn("Bitstream", (ROOT / self.manifest["fontProvenance"]).read_text())
        for row in docx_rows:
            with ZipFile(FIXTURES / row["source"]) as archive:
                document = ET.fromstring(archive.read("word/document.xml"))
                body = list(document.find(W + "body"))
                text = lambda element: "".join(t.text or "" for t in element.iter(W + "t"))
                for hit in row["judgments"]:
                    kind = hit["kind"]
                    if kind in {"header", "footer"}:
                        part = next(
                            p
                            for p in archive.namelist()
                            if p.startswith("word/" + kind) and p.endswith(".xml")
                        )
                        target = ET.fromstring(archive.read(part))
                    else:
                        target = body[hit["bodyOrdinal"] - 1]
                        if kind == "table-cell":
                            self.assertEqual(target.tag, W + "tbl")
                            target = target.findall(W + "tr")[hit["row"] - 1].findall(W + "tc")[
                                hit["column"] - 1
                            ]
                        else:
                            self.assertEqual(target.tag, W + "p")
                            if kind in {"heading", "list"}:
                                style = target.find(W + "pPr/" + W + "pStyle").get(W + "val")
                                self.assertEqual(
                                    style, "Heading1" if kind == "heading" else "ListBullet"
                                )
                    self.assertIn(hit["query"], text(target))

    def test_markdown_and_inert_negative_shapes(self):
        for row in self.oracle["positive"]:
            if row["format"] == "markdown":
                lines = (FIXTURES / row["source"]).read_text(encoding="utf-8").splitlines()
                for hit in row["judgments"]:
                    self.assertIn(hit["query"], lines[hit["line"] - 1])
            elif row["format"] == "pdf":
                self.assertEqual(len(row["pageTexts"]), row["pageCount"])
                for hit in row["judgments"]:
                    self.assertTrue(
                        any(hit["query"] in line for line in row["pageTexts"][hit["page"] - 1])
                    )
            elif row["format"] == "pdf-scan":
                self.assertEqual(row["pageCount"], 1)
                for hit in row["judgments"]:
                    self.assertEqual((hit["page"], hit["representation"]), (1, "ocr"))
                    self.assertTrue(
                        any(hit["query"] in line["text"] for line in row["scan"]["lines"])
                    )
        pdfs = [r["source"] for r in self.oracle["positive"] if r["format"].startswith("pdf")]
        for name in pdfs + ["n11.pdf", "n15.pdf"]:
            data = (FIXTURES / name).read_bytes()
            self.assertTrue(data.startswith(b"%PDF-"))
            self.assertTrue(data.rstrip().endswith(b"%%EOF"))
        self.assertIn(b"/Encrypt", (FIXTURES / "n11.pdf").read_bytes())
        self.assertEqual((FIXTURES / "n12.pdf").read_bytes(), (FIXTURES / "b12.docx").read_bytes())
        with self.assertRaises(BadZipFile):
            ZipFile(FIXTURES / "n13.docx")
        with ZipFile(FIXTURES / "n14.docx") as archive:
            rels = ET.fromstring(archive.read("word/_rels/document.xml.rels"))
            self.assertTrue(
                any(
                    r.get("TargetMode") == "External"
                    and r.get("Target") == "https://example.invalid/inert-fixture"
                    for r in rels
                )
            )


if __name__ == "__main__":
    unittest.main()
