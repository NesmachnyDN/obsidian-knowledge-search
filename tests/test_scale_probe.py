from dataclasses import replace
from hashlib import sha256
import unittest

from engine.extraction import DOCX,OCR,PILOT_LIMITS,SCALE_EXPERIMENT_V1,extract_verified
from engine.scope import Source
from benchmarks.multiformat.scale_fixtures import CASES,rows
from benchmarks.multiformat.scale_probe import score
from engine.document import NativeAnchor,NativeLocation,ParsedBlock,ParsedDocument

class ScaleProbeTest(unittest.TestCase):
    def test_existing_limit_and_no_implicit_expansion(self):
        raw=b'x'*(PILOT_LIMITS.input_bytes+1)
        source=Source(raw,sha256(raw).hexdigest())
        with self.assertRaises(ValueError):
            extract_verified(source,'a.docx',DOCX)
        with self.assertRaises(ValueError):
            extract_verified(source,'a.pdf',OCR,limits=SCALE_EXPERIMENT_V1)
        with self.assertRaises(ValueError):
            extract_verified(source,'a.docx',DOCX,limits=replace(SCALE_EXPERIMENT_V1,input_bytes=3))
    def test_oracle_counts_and_uniqueness(self):
        for case,(fmt,count) in CASES.items():
            tokens=rows(case)
            self.assertEqual(len(tokens),count*(8 if fmt=="pdf" else 1))
            self.assertEqual(len(set(t for t,_ in tokens)),len(tokens))
    def test_native_locator_and_duplicate_score(self):
        expected=rows("pdf-16")
        blocks=tuple(ParsedBlock("synthetic.pdf","a"*64,i,"paragraph",token,None,(),
            native=NativeAnchor(f"#/texts/{i}","body","native-text",(NativeLocation(page,(0,0,1,1),"TOPLEFT"),)))
            for i,(token,page) in enumerate(expected))
        doc=ParsedDocument("synthetic.pdf","a"*64,"partial",blocks)
        self.assertTrue(score(doc,"pdf-16")["pass"])
        self.assertFalse(score(replace(doc,blocks=blocks[:-1]),"pdf-16")["pass"])
        self.assertFalse(score(replace(doc,blocks=blocks+(blocks[0],)),"pdf-16")["pass"])

    def test_reversed_tokens_within_pdf_block_are_rejected(self):
        expected=rows("pdf-16")
        blocks=tuple(ParsedBlock("synthetic.pdf","a"*64,i,"paragraph",
            " ".join(token for token,_ in reversed(expected[i*8:(i+1)*8])),None,(),
            native=NativeAnchor(f"#/texts/{i}","body","native-text",(NativeLocation(i+1,(0,0,1,1),"TOPLEFT"),)))
            for i in range(16))
        doc=ParsedDocument("synthetic.pdf","a"*64,"partial",blocks)
        self.assertFalse(score(doc,"pdf-16")["pass"])

    def test_docx_sequence_and_exact_native_ref_are_required(self):
        expected=rows("docx-400")
        blocks=tuple(ParsedBlock("synthetic.docx","a"*64,i,"paragraph",token,None,(),
            native=NativeAnchor(f"#/texts/{i}","body","native-text"))
            for i,(token,_) in enumerate(expected))
        doc=ParsedDocument("synthetic.docx","a"*64,"partial",blocks)
        self.assertTrue(score(doc,"docx-400")["pass"])
        self.assertFalse(score(replace(doc,blocks=blocks[::-1]),"docx-400")["pass"])
        invalid=replace(blocks[0],native=replace(blocks[0].native,item_ref="#/texts/399"))
        self.assertFalse(score(replace(doc,blocks=(invalid,)+blocks[1:]),"docx-400")["pass"])
        reversed_single=replace(blocks[0],text=" ".join(t for t,_ in reversed(expected)))
        self.assertFalse(score(replace(doc,blocks=(reversed_single,)),"docx-400")["pass"])
