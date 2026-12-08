"""Negative tests for the separate packaged identity-only protocol."""

import io
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from engine.control import identity_bootstrap as worker


class IdentityBootstrapTests(unittest.TestCase):
    def request(self):
        return {
            "protocolVersion": 5,
            "requestId": "a" * 48,
            "operation": "identity",
            "deadlineUnixMs": int(time.time() * 1000) + 60_000,
        }

    def read(self, frame):
        with patch.object(worker.sys, "stdin", io.TextIOWrapper(io.BytesIO(frame))):
            return worker.read_request()

    def test_closed_wire_schema(self):
        request = self.request()
        self.assertEqual(self.read(worker.canonical(request)), request)
        for changes in (
            {"operation": "extract"},
            {"operation": "ingest"},
            {"rootPath": "/synthetic"},
            {"sourcePath": "a.txt"},
            {"protocolVersion": 4},
            {"deadlineUnixMs": True},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.read(worker.canonical(request | changes))
        for frame in (
            worker.canonical(request) * 2,
            b" " + worker.canonical(request),
            b"x" * (worker.MAX_REQUEST + 1),
        ):
            with self.subTest(frame=frame[:32]), self.assertRaises(ValueError):
                self.read(frame)

    def test_unreviewed_module_is_never_loaded(self):
        entry = Path("/synthetic/engine/document_extraction.py")
        with (
            patch.object(worker, "trusted_path"),
            patch.object(worker, "prepare_metadata_path"),
            patch.object(worker, "trusted_bytes", return_value=b"raise AssertionError()"),
            patch.object(worker, "VerifiedIdentityLoader") as loader,
        ):
            with self.assertRaises(ValueError):
                worker.extraction_identity(entry)
            loader.assert_not_called()

    def test_expired_deadline(self):
        with self.assertRaises(ValueError):
            worker.check_deadline(1)

    def test_child_cannot_dispatch_extraction_or_execute_configured_entry(self):
        source = Path(worker.__file__).read_text()
        with tempfile.TemporaryDirectory() as directory:
            entry = Path(directory) / "document_extraction.py"
            marker = Path(directory) / "executed"
            entry.write_text(f"open({str(marker)!r}, 'w').close()")
            for operation in ("extract", "ingest"):
                result = subprocess.run(
                    [sys.executable, "-I", "-B", "-S", "-c", source, str(entry)],
                    input=worker.canonical(self.request() | {"operation": operation}),
                    capture_output=True,
                    timeout=5,
                    check=False,
                )
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, b"")
                self.assertFalse(marker.exists())
