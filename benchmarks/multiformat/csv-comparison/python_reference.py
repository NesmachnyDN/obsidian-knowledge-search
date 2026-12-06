"""Synthetic comparator: exact existing parser and projection, not runtime admission."""

import json
import sys
from hashlib import sha256
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from engine.advanced_protocol import project_bound_document
from engine.extraction import extract_verified
from engine.scope import Source

PROFILE = "oks-csv-native-v1"


def main() -> None:
    source_id, scope_id, request_id, digest = sys.argv[1:]
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536 or sha256(raw).hexdigest() != digest:
        raise ValueError("probe source digest or size")
    doc = extract_verified(Source(raw, digest), source_id, PROFILE)
    source = (
        project_bound_document(doc, raw, scope_id, PROFILE, source_id, digest)
        if doc.status in ("ok", "partial", "empty")
        else None
    )
    reply = {
        "protocolVersion": 5,
        "requestId": request_id,
        "operation": "extract",
        "status": source["extractionStatus"] if source is not None else doc.status,
        "source": source,
        "error": None if source is not None else "EXTRACTION_FAILED",
    }
    encoded = json.dumps(reply, ensure_ascii=False).encode("utf-8")
    if len(encoded) > 8 * 1024 * 1024:
        raise ValueError("probe response bound")
    sys.stdout.buffer.write(encoded)


if __name__ == "__main__":
    main()
