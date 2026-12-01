"""Bounded regression proofs for final P1.5 real-corpus recovery cases."""
from hashlib import sha256
from io import BytesIO
from types import ModuleType, SimpleNamespace
from unittest import TestCase, mock
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from benchmarks.multiformat.practical_format_fixtures import archive, presentation_parts
from engine.extraction import (
    DOCX_OPERATIONAL_LIMITS, PDF_OPERATIONAL_LIMITS, PDF_NATIVE_MAX_PAGE_POINTS,
    _docx_external_is_sanitizable, _docx_preflight, _docx_relationship_is_inert,
    _docx_without_sanitizable_external, _pdf_preflight,
)
from engine.practical_common import Evidence
from engine.practical_pptx import pptx

REL='http://schemas.openxmlformats.org/package/2006/relationships'
OFFICE='http://schemas.openxmlformats.org/officeDocument/2006/relationships'


def docx_with_external(kind: str) -> bytes:
    rels=(f'<Relationships xmlns="{REL}">'
          f'<Relationship Id="r1" Type="{OFFICE}/{kind}" Target="https://example.invalid/item" TargetMode="External"/>'
          '</Relationships>')
    out=BytesIO()
    with ZipFile(out,'w') as z:
        z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>')
        z.writestr('word/_rels/document.xml.rels',rels)
    return out.getvalue()


class FinalRecoveryTest(TestCase):
    def test_docx_sanitizes_only_external_image_and_template_in_parser_copy(self):
        defused=ModuleType('defusedxml'); element=ModuleType('defusedxml.ElementTree'); element.fromstring=ET.fromstring
        defused.ElementTree=element
        modules={'defusedxml':defused,'defusedxml.ElementTree':element}
        with mock.patch.dict('sys.modules',modules):
            for kind in ('image','attachedTemplate'):
                with self.subTest(kind=kind):
                    raw=docx_with_external(kind); before=sha256(raw).hexdigest()
                    self.assertEqual(_docx_preflight(raw,DOCX_OPERATIONAL_LIMITS),(False,True))
                    sanitized=_docx_without_sanitizable_external(raw)
                    self.assertEqual(sha256(raw).hexdigest(),before)
                    with ZipFile(BytesIO(sanitized)) as z:
                        root=ET.fromstring(z.read('word/_rels/document.xml.rels'))
                        self.assertEqual(list(root),[])
            self.assertTrue(_docx_relationship_is_inert('External',OFFICE+'/hyperlink'))
            self.assertFalse(_docx_external_is_sanitizable('External',OFFICE+'/hyperlink'))
            for kind in ('oleObject','unknown-active-kind'):
                self.assertFalse(_docx_external_is_sanitizable('External',OFFICE+'/'+kind))
                with self.assertRaisesRegex(ValueError,'external active document relationship'):
                    _docx_preflight(docx_with_external(kind),DOCX_OPERATIONAL_LIMITS)

    def test_native_pdf_repair_is_explicit_and_geometry_headroom_is_bounded(self):
        class PdfReadError(Exception): pass
        pypdf=ModuleType('pypdf'); errors=ModuleType('pypdf.errors'); errors.PdfReadError=PdfReadError
        pypdf.errors=errors
        page=lambda points:SimpleNamespace(mediabox=SimpleNamespace(width=points,height=points))
        diagnostics=[]
        calls=[]
        def reader(_stream,strict=True):
            calls.append(strict)
            if strict: raise PdfReadError('synthetic xref')
            return SimpleNamespace(is_encrypted=False,pages=[page(7124)])
        pypdf.PdfReader=mock.Mock(side_effect=reader)
        with mock.patch.dict('sys.modules',{'pypdf':pypdf,'pypdf.errors':errors}):
            self.assertEqual(_pdf_preflight(b'%PDF-synthetic',PDF_OPERATIONAL_LIMITS,
                max_page_points=PDF_NATIVE_MAX_PAGE_POINTS,allow_xref_repair=True,
                diagnostics=diagnostics),1)
        self.assertEqual(calls,[True,False])
        self.assertEqual(diagnostics,['pdf-xref-repaired'])
        pypdf.PdfReader=mock.Mock(return_value=SimpleNamespace(is_encrypted=False,pages=[page(8193)]))
        with mock.patch.dict('sys.modules',{'pypdf':pypdf,'pypdf.errors':errors}):
            with self.assertRaisesRegex(ValueError,'PDF page geometry bound'):
                _pdf_preflight(b'%PDF-synthetic',PDF_OPERATIONAL_LIMITS,
                    max_page_points=PDF_NATIVE_MAX_PAGE_POINTS)
        calls.clear(); diagnostics.clear()
        def repaired_oversized(_stream,strict=True):
            calls.append(strict)
            if strict: raise PdfReadError('synthetic xref')
            return SimpleNamespace(is_encrypted=False,pages=[page(8193)])
        pypdf.PdfReader=mock.Mock(side_effect=repaired_oversized)
        with mock.patch.dict('sys.modules',{'pypdf':pypdf,'pypdf.errors':errors}):
            with self.assertRaisesRegex(ValueError,'PDF page geometry bound'):
                _pdf_preflight(b'%PDF-synthetic',PDF_OPERATIONAL_LIMITS,
                    max_page_points=PDF_NATIVE_MAX_PAGE_POINTS,allow_xref_repair=True,
                    diagnostics=diagnostics)
        self.assertEqual(calls,[True,False])
        self.assertEqual(diagnostics,['pdf-xref-repaired'])
        pypdf.PdfReader=mock.Mock(return_value=SimpleNamespace(is_encrypted=True,pages=[page(100)]))
        with mock.patch.dict('sys.modules',{'pypdf':pypdf,'pypdf.errors':errors}):
            with self.assertRaisesRegex(ValueError,'encrypted or out-of-bound PDF'):
                _pdf_preflight(b'%PDF-synthetic',PDF_OPERATIONAL_LIMITS,
                    max_page_points=PDF_NATIVE_MAX_PAGE_POINTS)

    def test_pptx_noncanonical_shape_id_gets_deterministic_partial_locator(self):
        parts=presentation_parts()
        parts['ppt/slides/custom.xml']=str(parts['ppt/slides/custom.xml']).replace('id="2"','id="0"',1)
        raw=archive(parts); evidence=Evidence('deck.pptx',sha256(raw).hexdigest())
        pptx(raw,evidence)
        self.assertIn('noncanonical-slide-shape-identity',evidence.diagnostics)
        refs=[block.native.item_ref for block in evidence.blocks if block.native]
        self.assertTrue(any(ref.startswith('slide:901/shape-order:') for ref in refs))
        self.assertTrue(any('PPTX-CANON' in block.text for block in evidence.blocks))

    def test_pptx_duplicate_ids_use_structural_locators_for_all_instances(self):
        parts = presentation_parts()
        key = 'ppt/slides/custom.xml'
        root = ET.fromstring(parts[key])
        shapes = [node for node in root.iter() if node.tag.endswith('}cNvPr')]
        next(node for node in shapes if node.get('id') == '5').set('id', '2')
        parts[key] = ET.tostring(root, encoding='unicode')
        raw = archive(parts)
        evidence = Evidence('deck.pptx', sha256(raw).hexdigest())
        pptx(raw, evidence)
        self.assertIn('noncanonical-slide-shape-identity', evidence.diagnostics)
        refs = {block.text: block.native.item_ref for block in evidence.blocks if block.native}
        self.assertEqual(refs['ПРЕЗЕНТАЦИЯ-102 PPTX-CANON'], 'slide:901/shape-order:3/p:1')
        self.assertEqual(refs['SECOND-PARAGRAPH'], 'slide:901/shape-order:3/p:2')
        self.assertEqual(refs['PPTX-GROUP'], 'slide:901/shape-order:4.3/p:1')
        self.assertEqual(refs['PPTX-CELL'], 'slide:901/shape:6/row:1:col:1/p:1')
        self.assertEqual(refs['PPTX-SECOND-SLIDE'], 'slide:257/shape:2/p:1')
        self.assertFalse(any(ref.startswith('slide:901/shape:2/') for ref in refs.values()))

    def test_pptx_macro_content_remains_fail_closed(self):
        parts=presentation_parts()
        parts['[Content_Types].xml']=str(parts['[Content_Types].xml']).replace(
            'presentationml.presentation.main+xml','presentationml.presentation.macroEnabled.main+xml')
        raw=archive(parts); evidence=Evidence('deck.pptx',sha256(raw).hexdigest())
        with self.assertRaisesRegex(ValueError,'active package content|unsupported main package part'):
            pptx(raw,evidence)
