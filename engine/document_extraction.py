"""One-shot extraction-only v5 worker, independent of tokenizer and models."""
from __future__ import annotations

import contextlib
import os
from pathlib import Path
import sys
import time

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine import advanced_protocol as wire
from engine.advanced_ingest import resource_preflight, check_deadline

VERSION = 5
PROFILES = {"docling-docx-2.151.1": "docx", "docling-native-pdf-2.151.1": "pdf"}
KEYS = {"protocolVersion", "requestId", "operation", "rootPath", "sourcePath",
        "scopeId", "expectedSha256", "profileId", "deadlineUnixMs"}


def request(value: dict) -> dict:
    if (type(value) is not dict or set(value) != KEYS
            or type(value["protocolVersion"]) is not int or value["protocolVersion"] != VERSION
            or value["operation"] != "extract"
            or type(value["requestId"]) is not str or not wire.NONCE.fullmatch(value["requestId"])
            or not wire.allowed_path(value["sourcePath"])
            or not wire.digest(value["scopeId"]) or not wire.digest(value["expectedSha256"])
            or type(value["profileId"]) is not str or value["profileId"] not in PROFILES
            or not value["sourcePath"].lower().endswith("." + PROFILES[value["profileId"]])
            or type(value["deadlineUnixMs"]) is not int
            or not 0 < value["deadlineUnixMs"] < wire.MAX_SAFE_INTEGER):
        raise ValueError("invalid extraction request")
    root = value["rootPath"]
    if (type(root) is not str or not root.startswith("/") or len(root) > 4096
            or "\x00" in root or "\\" in root
            or any(p in ("", ".", "..") for p in root.split("/")[1:])):
        raise ValueError("noncanonical root")
    return value


def response(req: dict, status: str, source=None, error=None) -> dict:
    return {"protocolVersion": VERSION, "requestId": req["requestId"], "operation": "extract",
            "status": status, "source": source, "error": error}


def extract_document(value: dict) -> dict:
    req = request(value)
    try:
        resource_preflight()
    except Exception:
        return response(req, "failed", error="ADVANCED_RESOURCE_REFUSED")
    try:
        deadline = req["deadlineUnixMs"]
        if not time.time_ns() // 1_000_000 < deadline <= time.time_ns() // 1_000_000 + 120_000:
            raise TimeoutError("deadline")
        from engine.scope import ScopedReader
        from engine.extraction import extract_verified
        root = Path(req["rootPath"])
        reader = ScopedReader(root)
        try:
            if wire.source_root_id(str(root), *reader.identity) != req["scopeId"]:
                return response(req, "failed", error="SOURCE_REJECTED")
            source = reader.read(req["sourcePath"], 65536)
            if source.digest != req["expectedSha256"]:
                return response(req, "failed", error="SOURCE_STALE")
            check_deadline(deadline)
            with open(os.devnull, "w") as devnull, contextlib.redirect_stdout(devnull):
                doc = extract_verified(source, req["sourcePath"], req["profileId"])
            check_deadline(deadline)
            if reader.read(req["sourcePath"], 65536).digest != source.digest:
                return response(req, "failed", error="SOURCE_STALE")
            if doc.status not in ("ok", "partial", "empty"):
                return response(req, doc.status, error="EXTRACTION_FAILED")
            result = wire.project_bound_document(doc, source.data, req["scopeId"], req["profileId"],
                                                 req["sourcePath"], req["expectedSha256"])
            check_deadline(deadline)
            return response(req, result["extractionStatus"], result)
        finally:
            reader.close()
    except TimeoutError:
        return response(req, "failed", error="ADVANCED_TIMEOUT")
    except (OSError, ValueError):
        return response(req, "failed", error="SOURCE_REJECTED")
    except Exception:
        return response(req, "failed", error="EXTRACTION_FAILED")


def main() -> int:
    try:
        req = request(wire.decode(sys.stdin.buffer.readline(wire.MAX_REQUEST + 1)))
    except (ValueError, KeyError, TypeError, OverflowError):
        return 2
    try:
        sys.stdout.buffer.write(wire.encode(extract_document(req)))
        sys.stdout.buffer.flush()
    except (ValueError, OSError):
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
