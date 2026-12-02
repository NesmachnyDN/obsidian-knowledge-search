"""Model-free P1 pilot; frozen synthetic corpus, one cold job at a time."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from hashlib import sha256
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from benchmarks.multiformat.p1_profile_oracle import summarize_trials
from benchmarks.multiformat.run_p1_experiment import (
    DOCX,
    MARKDOWN,
    MAX_RESPONSE,
    OCR,
    OCR_RUS_FIRST,
    PDF,
    committed_bytes,
    frozen_case,
)
from benchmarks.multiformat.run_p1_experiment import (
    ROOT as CORPUS,
)
from engine.resources import Budget, admit, available
from scripts.run_structured_bounded import scope_active

ROOT = CORPUS.parents[1]
GIB = 1024**3
BUDGET = Budget(memory=4 * GIB, memory_reserve=5 * GIB // 2, disk=GIB, disk_reserve=GIB)
UNIT = "oks-p1-extraction.scope"


def plan(matrix="model-free"):
    if matrix not in ("model-free", "ocr-rus-first"):
        raise ValueError("unknown experiment matrix")
    oracle = json.loads(committed_bytes(CORPUS / "oracle-p1-documents.json"))
    cases = []
    for row in oracle["positive"] + oracle["negative"]:
        source = row["source"]
        frozen_case(source)
        fmt = row.get("format")
        if matrix == "ocr-rus-first":
            if fmt == "pdf-scan" or (fmt is None and source.endswith(".pdf")):
                cases.append((source, OCR_RUS_FIRST))
            continue
        if fmt == "markdown":
            profiles = (MARKDOWN,)
        elif source.endswith(".docx"):
            profiles = (DOCX,)
        elif fmt == "pdf":
            profiles = (PDF,)
        else:
            profiles = (PDF, OCR)
        cases.extend((source, profile) for profile in profiles)
    return cases


def ensure_idle():
    result = subprocess.run(
        [
            "systemctl",
            "--user",
            "list-units",
            "oks-*",
            "--state=running,activating,deactivating",
            "--no-legend",
            "--no-pager",
        ],
        capture_output=True,
        text=True,
        timeout=5,
        check=True,
    )
    if result.stdout.strip() or scope_active(UNIT):
        raise RuntimeError("another managed OKS job is active")


def run_trial(interpreter, tessdata, source, profile, trial, work):
    admit(*available(work), BUDGET)
    ensure_idle()
    cpus = sorted(os.sched_getaffinity(0))[:2]
    if len(cpus) != 2:
        raise RuntimeError("two CPU affinity entries required")
    command = [
        "systemd-run",
        "--user",
        "--scope",
        "--quiet",
        "--unit=" + UNIT,
        "-p",
        "MemoryMax=4G",
        "-p",
        "MemorySwapMax=0",
        "-p",
        "CPUQuota=200%",
        "-p",
        "TasksMax=64",
        "timeout",
        "-k",
        "2s",
        "115s",
        "taskset",
        "-c",
        ",".join(map(str, cpus)),
        "unshare",
        "-Urn",
        "env",
        "OMP_NUM_THREADS=2",
        "OPENBLAS_NUM_THREADS=1",
        "MKL_NUM_THREADS=2",
        "OMP_THREAD_LIMIT=2",
        "HF_HUB_OFFLINE=1",
        "TRANSFORMERS_OFFLINE=1",
        "HF_DATASETS_OFFLINE=1",
        "HF_HUB_DISABLE_TELEMETRY=1",
        "CUDA_VISIBLE_DEVICES=",
        str(interpreter),
        "-I",
        "-B",
        str(CORPUS / "run_p1_experiment.py"),
        "--source",
        source,
        "--profile",
        profile,
        "--trial",
        str(trial),
        "--tessdata",
        str(tessdata),
    ]
    started = time.monotonic()
    with tempfile.TemporaryFile(dir=work) as output:
        child = subprocess.Popen(
            command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.DEVNULL
        )
        try:
            while child.poll() is None:
                memory, disk, _ = available(work)
                if memory < BUDGET.memory_reserve or disk < BUDGET.disk_reserve:
                    raise RuntimeError("host reserve breached")
                if os.fstat(output.fileno()).st_size > MAX_RESPONSE:
                    raise RuntimeError("measurement output exceeded bound")
                if time.monotonic() - started > 120:
                    raise RuntimeError("measurement deadline exceeded")
                time.sleep(0.2)
            if child.returncode != 0:
                raise RuntimeError("measurement process failed: " + str(child.returncode))
        finally:
            if child.poll() is None or scope_active(UNIT):
                subprocess.run(["systemctl", "--user", "stop", UNIT], timeout=15, check=True)
                child.wait(timeout=10)
            if scope_active(UNIT):
                raise RuntimeError("measurement scope remains active")
        output.seek(0)
        data = output.read(MAX_RESPONSE + 1)
    if len(data) > MAX_RESPONSE:
        raise RuntimeError("measurement output exceeded bound")
    result = json.loads(data)
    expected, _, _ = frozen_case(source)
    if (result["source"], result["sourceDigest"], result["profile"], result["trial"]) != (
        source,
        expected["sha256"],
        profile,
        trial,
    ):
        raise ValueError("measurement response identity mismatch")
    result["supervisedWallSeconds"] = time.monotonic() - started
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--matrix", choices=("model-free", "ocr-rus-first"), default="model-free")
    parser.add_argument("--python", type=Path, required=True)
    parser.add_argument("--tessdata", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if (
        not args.python.is_absolute()
        or not args.python.is_file()
        or not args.tessdata.is_absolute()
    ):
        raise ValueError("explicit existing local runtime required")
    if args.output.exists() or not args.output.parent.is_dir():
        raise ValueError("new local evidence path required")
    cases = plan(args.matrix)
    os.umask(0o077)
    with args.output.open("x", encoding="utf-8") as evidence:
        for source, profile in cases:
            samples = []
            for trial in range(1, 6):
                result = run_trial(
                    args.python, args.tessdata, source, profile, trial, args.output.parent
                )
                evidence.write(json.dumps(result, ensure_ascii=False, sort_keys=True) + "\n")
                evidence.flush()
                os.fsync(evidence.fileno())
                samples.append(result)
            expected, _, _ = frozen_case(source)
            summary = summarize_trials(samples, source, expected["sha256"], profile)
            print(
                source,
                profile,
                "PASS" if summary["pass"] else "FAIL",
                summary["metrics"]["seconds"],
                flush=True,
            )


if __name__ == "__main__":
    main()
