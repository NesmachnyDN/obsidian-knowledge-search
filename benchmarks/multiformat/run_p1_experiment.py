"""One bounded P1 fixture/profile measurement; never runs on a real Vault.

The committed fixture freeze is a mandatory entry condition. Independent
approval, publication compliance and host admission are operator gates.
"""

import argparse
from contextlib import redirect_stdout
from hashlib import sha256
import json
from pathlib import Path
import resource
import os
import socket
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from benchmarks.extraction.run_structured import runtime_cgroup
from benchmarks.multiformat.p1_profile_oracle import score_document
from engine.extraction import (
    DOCX,
    OCR,
    OCR_RUS_FIRST,
    PDF,
    STRUCTURED_PDF,
    STRUCTURED_SCAN,
    extract,
)
from engine.markdown import parse_markdown
from engine.scope import ScopedReader

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parents[1]
MARKDOWN = "historical-markdown-baseline"
PROFILES = (MARKDOWN, DOCX, PDF, OCR, OCR_RUS_FIRST, STRUCTURED_PDF, STRUCTURED_SCAN)
MAX_RESPONSE = 8 * 1024 * 1024


def committed_bytes(path):
    relative = path.relative_to(REPO).as_posix()
    result = subprocess.run(
        ["git", "show", "HEAD:" + relative], cwd=REPO, capture_output=True, timeout=5
    )
    if result.returncode or result.stdout != path.read_bytes():
        raise ValueError("fixture freeze is not committed at current HEAD")
    return result.stdout


def frozen_case(name):
    """Only fixed, reviewed corpus members, with exact manifest and Git bytes."""
    manifest = json.loads(committed_bytes(ROOT / "manifest-p1-documents.json"))
    oracle_bytes = committed_bytes(ROOT / "oracle-p1-documents.json")
    if manifest["oracleSha256"] != sha256(oracle_bytes).hexdigest():
        raise ValueError("oracle drift")
    committed_bytes(ROOT / "generate_p1_documents.py")
    committed_bytes(ROOT / "verify_p1_documents.py")
    oracle = json.loads(oracle_bytes)
    if name not in manifest["sources"]:
        raise ValueError("unknown fixture")
    rows = oracle["positive"] + oracle["negative"]
    matches = [row for row in rows if row["source"] == name]
    if len(matches) != 1:
        raise ValueError("fixture judgment ambiguity")
    fixture = ROOT / "fixtures-p1-documents" / name
    raw = committed_bytes(fixture)
    if manifest["sources"][name] != {"sha256": sha256(raw).hexdigest(), "bytes": len(raw)}:
        raise ValueError("fixture bytes drift")
    if not 0 < len(raw) <= 65536:
        raise ValueError("fixture byte limit")
    queries = {hit["query"] for row in oracle["positive"] for hit in row["judgments"]}
    queries.update(row["query"] for row in oracle["mixedQueries"])
    return manifest["sources"][name], matches[0], tuple(sorted(queries))


def allowed_profiles(row):
    fmt = row.get("format")
    if fmt == "markdown":
        return (MARKDOWN,)
    if fmt == "docx" or (fmt is None and row["source"].endswith(".docx")):
        return (DOCX,)
    if fmt == "pdf-scan":
        return (PDF, OCR, OCR_RUS_FIRST, STRUCTURED_SCAN)
    if fmt == "pdf":
        return (PDF, STRUCTURED_PDF)
    if fmt is None and row["source"].endswith(".pdf"):
        return (PDF, OCR, OCR_RUS_FIRST, STRUCTURED_PDF, STRUCTURED_SCAN)
    return ()


def run(name, profile, tessdata=None, artifacts=None, *, trial):
    if type(trial) is not int or not 1 <= trial <= 5:
        raise ValueError("invalid trial ordinal")
    metadata, row, queries = frozen_case(name)
    if profile not in allowed_profiles(row):
        raise ValueError("fixture/profile mismatch")
    if {n for _, n in socket.if_nameindex()} - {"lo"}:
        raise ValueError("offline namespace required")
    cgroup = runtime_cgroup()
    if any(
        os.environ.get(key) != "1"
        for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE")
    ):
        raise ValueError("offline library environment required")
    if not 0 < int((cgroup / "pids.max").read_text()) <= 64:
        raise ValueError("ineffective P1 PID bound")
    if profile in (OCR, OCR_RUS_FIRST, STRUCTURED_SCAN) and (
        tessdata is None or not tessdata.is_absolute()
    ):
        raise ValueError("explicit verified local tessdata required")
    if profile in (STRUCTURED_PDF, STRUCTURED_SCAN) and (
        artifacts is None or not artifacts.is_absolute()
    ):
        raise ValueError("explicit verified local artifacts required")
    reader = ScopedReader(ROOT / "fixtures-p1-documents")
    try:
        source = reader.read(name, 65536)
        if source.digest != metadata["sha256"]:
            raise ValueError("source drift")
        start = time.perf_counter()
        cpu_start = time.process_time()
        if profile == MARKDOWN:
            document = parse_markdown(name, source.data)
        else:
            document = extract(reader, name, profile, tessdata=tessdata, artifacts=artifacts)
        elapsed = time.perf_counter() - start
        cpu = time.process_time() - cpu_start
        if reader.read(name, 65536).digest != source.digest:
            raise ValueError("source changed during measurement")
        evidence = score_document(document, row, source.digest, queries, source.data)
        evidence.update(
            profile=profile,
            trial=trial,
            seconds=elapsed,
            processCpuSeconds=cpu,
            chargedPeakBytes=int((cgroup / "memory.peak").read_text()),
            processPeakRssKib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
            childPeakRssKib=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss,
            chargedCpu=dict(
                line.split() for line in (cgroup / "cpu.stat").read_text().splitlines()
            ),
        )
        return evidence
    finally:
        reader.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True)
    parser.add_argument("--profile", required=True, choices=PROFILES)
    parser.add_argument("--trial", type=int, required=True, choices=range(1, 6))
    parser.add_argument("--tessdata", type=Path)
    parser.add_argument("--artifacts", type=Path)
    args = parser.parse_args()
    with redirect_stdout(sys.stderr):
        result = run(args.source, args.profile, args.tessdata, args.artifacts, trial=args.trial)
    encoded = json.dumps(result, ensure_ascii=False, sort_keys=True)
    if len(encoded.encode("utf-8")) > MAX_RESPONSE:
        raise ValueError("measurement response bound")
    print(encoded)
