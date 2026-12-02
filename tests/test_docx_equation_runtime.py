"""Optional real-runtime regression for Docling DOCX OMML equation dependency."""

import importlib.util
import tempfile
import unittest
from pathlib import Path

AVAILABLE = all(
    importlib.util.find_spec(name) is not None for name in ("docling", "docx", "pylatexenc")
)


@unittest.skipUnless(AVAILABLE, "requires pinned full DOCX runtime")
class DocxEquationRuntimeTests(unittest.TestCase):
    def test_omml_equation_does_not_fail_conversion(self):
        from docx import Document
        from docx.oxml import OxmlElement

        from engine.extraction import DOCX, extract
        from engine.scope import ScopedReader

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            document = Document()
            paragraph = document.add_paragraph("Equation: ")
            math = OxmlElement("m:oMath")
            run = OxmlElement("m:r")
            text = OxmlElement("m:t")
            text.text = "x+y"
            run.append(text)
            math.append(run)
            paragraph._p.append(math)
            document.save(root / "equation.docx")
            reader = ScopedReader(root)
            try:
                parsed = extract(reader, "equation.docx", DOCX)
            finally:
                reader.close()
            self.assertIn(parsed.status, ("ok", "partial"), parsed.diagnostics)
            self.assertNotIn("docling-conversion-failed", parsed.diagnostics)
            self.assertTrue(parsed.blocks)


if __name__ == "__main__":
    unittest.main()
