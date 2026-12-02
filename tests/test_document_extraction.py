"""Extraction-only contract; synthetic sources and controlled parser boundary."""

import hashlib
import io
import pathlib
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from engine import advanced_protocol as wire
from engine import document_extraction as worker
from engine.document import ParsedDocument
from engine.scope import ScopedReader


class ExtractionWorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name).resolve()
        self.path = self.root / "synthetic.pdf"
        self.raw = b"%PDF-synthetic"
        self.path.write_bytes(self.raw)
        st = self.root.stat()
        self.req = dict(
            protocolVersion=5,
            requestId="a" * 48,
            operation="extract",
            rootPath=str(self.root),
            sourcePath=self.path.name,
            scopeId=wire.source_root_id(str(self.root), st.st_dev, st.st_ino),
            expectedSha256=hashlib.sha256(self.raw).hexdigest(),
            profileId="docling-native-pdf-2.151.1",
            deadlineUnixMs=int(time.time() * 1000) + 10000,
        )

    def test_strict_contract_rejects_model_ocr_and_mismatch(self):
        self.assertEqual(worker.request(wire.decode(wire.encode(self.req))), self.req)
        for changes in (
            dict(tokenizerSnapshot="/unneeded"),
            dict(profileId="tesseract-cli-5.3.4-eng-rus"),
            dict(sourcePath="test.docx"),
            dict(rootPath="/a//b"),
            dict(rootPath="/a/../b"),
            dict(rootPath="/a\\b"),
            dict(protocolVersion=3),
            dict(requestId="wrong"),
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                worker.request(dict(self.req, **changes))

    def test_refused_resource_stale_and_wrong_scope_never_parse(self):
        with (
            patch.object(worker, "resource_preflight", side_effect=RuntimeError()),
            patch("engine.extraction.extract_verified") as parser,
        ):
            self.assertEqual(
                worker.extract_document(self.req)["error"], "ADVANCED_RESOURCE_REFUSED"
            )
            parser.assert_not_called()
        with (
            patch.object(worker, "resource_preflight"),
            patch("engine.extraction.extract_verified") as parser,
        ):
            self.assertEqual(
                worker.extract_document(dict(self.req, expectedSha256="0" * 64))["error"],
                "SOURCE_STALE",
            )
            self.assertEqual(
                worker.extract_document(dict(self.req, scopeId="0" * 64))["error"],
                "SOURCE_REJECTED",
            )
            parser.assert_not_called()

    def test_exact_verified_bytes_and_mutation_rejected(self):
        def parse(source, path, profile):
            self.assertEqual(source.data, self.raw)
            return ParsedDocument(path, source.digest, "empty", (), extraction_profile=profile)

        with (
            patch.object(worker, "resource_preflight"),
            patch("engine.extraction.extract_verified", side_effect=parse),
        ):
            reply = worker.extract_document(self.req)
        self.assertEqual(reply["status"], "empty")
        self.assertEqual(reply["source"]["sha256"], self.req["expectedSha256"])

        def changed(source, path, profile):
            self.path.write_bytes(b"changed")
            return parse(source, path, profile)

        with (
            patch.object(worker, "resource_preflight"),
            patch("engine.extraction.extract_verified", side_effect=changed),
        ):
            reply = worker.extract_document(self.req)
        self.assertEqual(reply["error"], "SOURCE_STALE")
        self.assertIsNone(reply["source"])

    def test_hardlinked_original_refused(self):
        (self.root / "alias.pdf").hardlink_to(self.path)
        reader = ScopedReader(self.root)
        try:
            with self.assertRaises(ValueError):
                reader.read(self.path.name, 65536)
        finally:
            reader.close()

    def test_persistent_worker_reuses_verified_runtime_identity_but_not_source_preflight(self):
        identity = {"buildId": "b" * 64, "runtimeId": "c" * 64}
        req = dict(self.req, **identity)

        def parse(source, path, profile):
            return ParsedDocument(path, source.digest, "empty", (), extraction_profile=profile)

        worker._SESSION_IDENTITY = None
        self.addCleanup(setattr, worker, "_SESSION_IDENTITY", None)
        with (
            patch.object(worker, "resource_preflight") as preflight,
            patch("engine.runtime_identity.extraction_identity", return_value=identity) as runtime,
            patch("engine.extraction.extract_verified", side_effect=parse),
        ):
            first = worker.extract_document(req)
            second = worker.extract_document(dict(req, requestId="b" * 48))
        self.assertEqual((first["status"], second["status"]), ("empty", "empty"))
        self.assertEqual(runtime.call_count, 1)
        self.assertEqual(preflight.call_count, 2)

    def test_sequential_frames_repeat_resource_preflight_and_correlate(self):
        second = dict(self.req, requestId="b" * 48)
        stdin = SimpleNamespace(buffer=io.BytesIO(wire.encode(self.req) + wire.encode(second)))
        stdout = SimpleNamespace(buffer=io.BytesIO())

        def parse(source, path, profile):
            return ParsedDocument(path, source.digest, "empty", (), extraction_profile=profile)

        with (
            patch.object(worker.sys, "stdin", stdin),
            patch.object(worker.sys, "stdout", stdout),
            patch.object(worker, "resource_preflight") as preflight,
            patch("engine.extraction.extract_verified", side_effect=parse),
        ):
            self.assertEqual(worker.main(), 0)
        replies = [wire.decode(line + b"\n") for line in stdout.buffer.getvalue().splitlines()]
        self.assertEqual(
            [value["requestId"] for value in replies], [self.req["requestId"], second["requestId"]]
        )
        self.assertEqual(preflight.call_count, 2)
