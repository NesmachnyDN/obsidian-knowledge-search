"""Experimental OCR precedence is explicit and not a production profile."""

import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine.advanced_protocol import PROFILE
from engine.extraction import OCR, OCR_RUS_FIRST
from engine.ocr import _lines


class SyntheticImage:
    width = 10
    height = 10

    def save(self, stream, fmt):
        stream.write(b"synthetic")


class P1OcrCandidate(unittest.TestCase):
    def test_exact_explicit_language_precedence_and_no_other_change(self):
        with tempfile.TemporaryDirectory() as folder:
            assets = Path(folder)
            for lang in ("eng", "rus"):
                (assets / (lang + ".traineddata")).write_bytes(b"test")
            header = b"level\ttext\tleft\ttop\twidth\theight\tblock_num\tpar_num\tline_num\n"
            with patch(
                "engine.ocr.subprocess.run", return_value=SimpleNamespace(stdout=header)
            ) as runner:
                self.assertEqual(list(_lines(SyntheticImage(), assets)), [])
                original = runner.call_args.args[0]
                self.assertEqual(original[original.index("-l") + 1], "eng+rus")
                self.assertEqual(list(_lines(SyntheticImage(), assets, languages="rus+eng")), [])
                reversed_args = runner.call_args.args[0]
                changed = list(original)
                changed[changed.index("-l") + 1] = "rus+eng"
                self.assertEqual(reversed_args, changed)
                self.assertEqual(runner.call_count, 2)
                with self.assertRaises(ValueError):
                    list(_lines(SyntheticImage(), assets, languages="arbitrary"))
                self.assertEqual(runner.call_count, 2)

    def test_candidate_not_admitted_by_advanced_wire(self):
        self.assertIn(OCR, PROFILE)
        self.assertNotIn(OCR_RUS_FIRST, PROFILE)


if __name__ == "__main__":
    unittest.main()
