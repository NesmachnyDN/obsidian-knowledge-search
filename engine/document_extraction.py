"""Sequential extraction-only v5 worker, independent of tokenizer and models."""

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
from engine.document_profiles import EXTRACTION_PROFILES as PROFILES

VERSION = 5
KEYS = {
    "protocolVersion",
    "requestId",
    "operation",
    "rootPath",
    "sourcePath",
    "scopeId",
    "expectedSha256",
    "profileId",
    "deadlineUnixMs",
}


def request(value: dict) -> dict:
    if (
        type(value) is not dict
        or set(value) not in (KEYS, KEYS | {"buildId", "runtimeId"})
        or type(value["protocolVersion"]) is not int
        or value["protocolVersion"] != VERSION
        or value["operation"] != "extract"
        or type(value["requestId"]) is not str
        or not wire.NONCE.fullmatch(value["requestId"])
        or not wire.allowed_path(value["sourcePath"])
        or not wire.digest(value["scopeId"])
        or not wire.digest(value["expectedSha256"])
        or type(value["profileId"]) is not str
        or value["profileId"] not in PROFILES
        or not value["sourcePath"].lower().endswith("." + PROFILES[value["profileId"]])
        or type(value["deadlineUnixMs"]) is not int
        or not 0 < value["deadlineUnixMs"] < wire.MAX_SAFE_INTEGER
    ):
        raise ValueError("invalid extraction request")
    if "buildId" in value and not all(wire.digest(value[k]) for k in ("buildId", "runtimeId")):
        raise ValueError("invalid extraction identity")
    root = value["rootPath"]
    if (
        type(root) is not str
        or not root.startswith("/")
        or len(root) > 4096
        or "\x00" in root
        or "\\" in root
        or any(p in ("", ".", "..") for p in root.split("/")[1:])
    ):
        raise ValueError("noncanonical root")
    return value


_SESSION_IDENTITY = None


def session_identity():
    """Verify the loaded extraction runtime once per bounded worker process.

    A persistent worker cannot change its already-loaded runtime between requests;
    source/scope/deadline/resource checks are still repeated for every document.
    Failed identity verification is never cached.
    """
    global _SESSION_IDENTITY
    if _SESSION_IDENTITY is None:
        from engine.runtime_identity import extraction_identity

        _SESSION_IDENTITY = extraction_identity()
    return _SESSION_IDENTITY


def response(req: dict, status: str, source=None, error=None) -> dict:
    return {
        "protocolVersion": VERSION,
        "requestId": req["requestId"],
        "operation": "extract",
        "status": status,
        "source": source,
        "error": error,
    }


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
        if "buildId" in req:
            actual = session_identity()
            if any(actual[k] != req[k] for k in ("buildId", "runtimeId")):
                return response(req, "failed", error="ADVANCED_RESOURCE_REFUSED")
            check_deadline(deadline)
        from engine.scope import ScopedReader
        from engine.document_limits import source_bytes
        from engine.extraction import extract_verified

        root = Path(req["rootPath"])
        reader = ScopedReader(root)
        try:
            if wire.source_root_id(str(root), *reader.identity) != req["scopeId"]:
                return response(req, "failed", error="SOURCE_REJECTED")
            maximum = source_bytes(req["profileId"])
            source = reader.read(req["sourcePath"], maximum)
            if source.digest != req["expectedSha256"]:
                return response(req, "failed", error="SOURCE_STALE")
            check_deadline(deadline)
            with open(os.devnull, "w") as devnull, contextlib.redirect_stdout(devnull):
                doc = extract_verified(source, req["sourcePath"], req["profileId"])
            check_deadline(deadline)
            if reader.read(req["sourcePath"], maximum).digest != source.digest:
                return response(req, "failed", error="SOURCE_STALE")
            if doc.status not in ("ok", "partial", "empty"):
                return response(req, doc.status, error="EXTRACTION_FAILED")
            result = wire.project_bound_document(
                doc,
                source.data,
                req["scopeId"],
                req["profileId"],
                req["sourcePath"],
                req["expectedSha256"],
            )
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


def identity_request(req):
    if (
        type(req) is not dict
        or set(req) != {"protocolVersion", "requestId", "operation", "deadlineUnixMs"}
        or req["protocolVersion"] != VERSION
        or req["operation"] != "identity"
        or type(req["requestId"]) is not str
        or not wire.NONCE.fullmatch(req["requestId"])
        or type(req["deadlineUnixMs"]) is not int
    ):
        raise ValueError("invalid identity request")
    result = {
        "protocolVersion": VERSION,
        "requestId": req["requestId"],
        "operation": "identity",
        "status": "failed",
        "buildId": None,
        "runtimeId": None,
    }
    try:
        resource_preflight()
        deadline = req["deadlineUnixMs"]
        if not time.time_ns() // 1_000_000 < deadline <= time.time_ns() // 1_000_000 + 120_000:
            return result
        identity = session_identity()
        check_deadline(deadline)
        return {**result, **identity, "status": "ok"}
    except Exception:
        return result


def main() -> int:
    while True:
        try:
            frame = sys.stdin.buffer.readline(wire.MAX_REQUEST + 1)
            if not frame:
                return 0
            req = wire.decode(frame)
            if req.get("operation") != "identity":
                request(req)
        except (ValueError, KeyError, TypeError, OverflowError, AttributeError):
            return 2
        try:
            reply = (
                identity_request(req)
                if req.get("operation") == "identity"
                else extract_document(req)
            )
            maximum = 1024 if req.get("operation") == "identity" else wire.SOURCE_ONLY_MAX_RESPONSE
            sys.stdout.buffer.write(wire.encode(reply, maximum))
            sys.stdout.buffer.flush()
            # Do not retain a request, projected evidence, or source-backed
            # response between newline-delimited exchanges.
            del req, reply, frame
        except (ValueError, OSError):
            return 3


if __name__ == "__main__":
    sys.exit(main())
