"""One fixed synthetic scale trial in the existing bounded offline envelope."""

import json
import os
import re
import resource
import socket
import sys
import time
from argparse import ArgumentParser
from contextlib import redirect_stdout
from hashlib import sha256
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from benchmarks.extraction.run_structured import runtime_cgroup
from benchmarks.multiformat.scale_fixtures import CASES, NEGATIVES, generate, rows
from engine.extraction import DOCX, PDF, PILOT_LIMITS, SCALE_EXPERIMENT_V1, extract_verified
from engine.scope import Source

TOKEN = re.compile(r"SCALE-(?:PDF-\d{3}-\d{2}|DOC-\d{4})")
REPO = Path(__file__).resolve().parents[2]


def score(doc, case):
    authored = rows(case)
    expected = dict(authored)
    expected_sequence = [token for token, _ in authored]
    observations = []
    counts = {}
    localized = 0
    unknown = 0
    for block in doc.blocks:
        tokens = TOKEN.findall(block.text)
        for token in tokens:
            counts[token] = counts.get(token, 0) + 1
            anchor = block.native
            pages = [loc.page for loc in anchor.locations] if anchor else []
            ref = anchor.item_ref if anchor else None
            observations.append(
                {
                    "token": token,
                    "blockOrder": block.order,
                    "nativeRef": ref,
                    "pages": pages,
                    "layer": anchor.content_layer if anchor else None,
                    "hasSpan": block.span is not None,
                }
            )
            if token not in expected:
                unknown += 1
                continue
            if anchor and block.span is None:
                if case.startswith("pdf-"):
                    if pages and all(page == expected[token] for page in pages):
                        localized += 1
                elif (
                    tokens == [token]
                    and anchor.content_layer == "body"
                    and ref == f"#/texts/{expected[token] - 1}"
                    and not pages
                ):
                    # Fixed fixture has one plain body paragraph per marker and
                    # no referenced headers/footers. The pinned extractor's
                    # text-item index must identify that authored ordinal.
                    localized += 1
    sequence = [item["token"] for item in observations]
    exact_order = sequence == expected_sequence
    return {
        "expected": len(expected),
        "found": len(set(counts) & set(expected)),
        "localized": localized,
        "duplicateCount": sum(max(0, n - 1) for n in counts.values()),
        "unknown": unknown,
        "exactOrder": exact_order,
        "observations": observations,
        "pass": doc.status in ("ok", "partial")
        and exact_order
        and localized == len(expected)
        and unknown == 0
        and len(doc.blocks) <= 4096,
    }


def run(case, mode, trial):
    if {n for _, n in socket.if_nameindex()} - {"lo"}:
        raise ValueError("offline namespace required")
    cg = runtime_cgroup()
    if not 0 < int((cg / "pids.max").read_text()) <= 64 or any(
        os.environ.get(key) != "1"
        for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE")
    ):
        raise ValueError("resource/offline policy")
    # Generation is local and deterministic; generation time is excluded from
    # extraction time but included in the containing job resource measurements.
    fmt, raw = generate(case)
    fmt2, other = generate(case)
    if fmt != fmt2 or raw != other:
        raise ValueError("non-deterministic fixture")
    digest = sha256(raw).hexdigest()
    limits = PILOT_LIMITS if mode == "pilot" else SCALE_EXPERIMENT_V1
    start = time.monotonic()
    cpu = time.process_time()
    try:
        doc = extract_verified(
            Source(raw, digest), f"synthetic.{fmt}", PDF if fmt == "pdf" else DOCX, limits=limits
        )
        status = doc.status
        if case in NEGATIVES:
            evidence = {
                "pass": status in ("failed", "unsupported") and not doc.blocks,
                "expected": 0,
                "found": len(doc.blocks),
            }
        else:
            evidence = score(doc, case)
    except ValueError:
        status = "refused"
        evidence = {
            "pass": case in NEGATIVES,
            "expected": len(rows(case)) if case in CASES else 0,
            "found": 0,
        }
    return {
        "case": case,
        "mode": mode,
        "trial": trial,
        "sourceBytes": len(raw),
        "sourceDigest": digest,
        "status": status,
        "seconds": time.monotonic() - start,
        "cpuSeconds": time.process_time() - cpu,
        "chargedPeakBytes": int((cg / "memory.peak").read_text()),
        "peakRssKib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        "evidence": evidence,
    }


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--case", choices=tuple(CASES | NEGATIVES), required=True)
    p.add_argument("--mode", choices=("pilot", "scale"), required=True)
    p.add_argument("--trial", type=int, choices=range(1, 6), required=True)
    args = p.parse_args()
    with redirect_stdout(sys.stderr):
        result = run(args.case, args.mode, args.trial)
    print(json.dumps(result, sort_keys=True))
