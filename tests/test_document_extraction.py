"""Extraction-only contract; synthetic sources and controlled parser boundary."""
import hashlib
import pathlib
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
from engine import advanced_protocol as wire
from engine import document_extraction as worker
from engine.document import ParsedDocument
from engine.scope import ScopedReader


class ExtractionWorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=pathlib.Path(self.temp.name).resolve()
        self.path=self.root/'synthetic.pdf'
        self.raw=b'%PDF-synthetic'
        self.path.write_bytes(self.raw)
        st=self.root.stat()
        self.req=dict(protocolVersion=5,requestId='a'*48,operation='extract',
                      rootPath=str(self.root),sourcePath=self.path.name,
                      scopeId=wire.source_root_id(str(self.root),st.st_dev,st.st_ino),
                      expectedSha256=hashlib.sha256(self.raw).hexdigest(),
                      profileId='docling-native-pdf-2.151.1',
                      deadlineUnixMs=int(time.time()*1000)+10000)

    def test_strict_contract_rejects_model_ocr_and_mismatch(self):
        self.assertEqual(worker.request(wire.decode(wire.encode(self.req))),self.req)
        for changes in (dict(tokenizerSnapshot='/unneeded'),dict(profileId='tesseract-cli-5.3.4-eng-rus'),
                        dict(sourcePath='test.docx'),dict(rootPath='/a//b'),
                        dict(rootPath='/a/../b'),dict(rootPath='/a\\b'),
                        dict(protocolVersion=3),dict(requestId='wrong')):
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                worker.request(dict(self.req,**changes))

    def test_refused_resource_stale_and_wrong_scope_never_parse(self):
        with patch.object(worker,'resource_preflight',side_effect=RuntimeError()), \
                patch('engine.extraction.extract_verified') as parser:
            self.assertEqual(worker.extract_document(self.req)['error'],'ADVANCED_RESOURCE_REFUSED')
            parser.assert_not_called()
        with patch.object(worker,'resource_preflight'),patch('engine.extraction.extract_verified') as parser:
            self.assertEqual(worker.extract_document(dict(self.req,expectedSha256='0'*64))['error'],'SOURCE_STALE')
            self.assertEqual(worker.extract_document(dict(self.req,scopeId='0'*64))['error'],'SOURCE_REJECTED')
            parser.assert_not_called()

    def test_exact_verified_bytes_and_mutation_rejected(self):
        def parse(source,path,profile):
            self.assertEqual(source.data,self.raw)
            return ParsedDocument(path,source.digest,'empty',(),extraction_profile=profile)
        with patch.object(worker,'resource_preflight'),patch('engine.extraction.extract_verified',side_effect=parse):
            reply=worker.extract_document(self.req)
        self.assertEqual(reply['status'],'empty')
        self.assertEqual(reply['source']['sha256'],self.req['expectedSha256'])
        def changed(source,path,profile):
            self.path.write_bytes(b'changed')
            return parse(source,path,profile)
        with patch.object(worker,'resource_preflight'),patch('engine.extraction.extract_verified',side_effect=changed):
            reply=worker.extract_document(self.req)
        self.assertEqual(reply['error'],'SOURCE_STALE')
        self.assertIsNone(reply['source'])

    def test_hardlinked_original_refused(self):
        (self.root/'alias.pdf').hardlink_to(self.path)
        reader=ScopedReader(self.root)
        try:
            with self.assertRaises(ValueError):
                reader.read(self.path.name,65536)
        finally:
            reader.close()
