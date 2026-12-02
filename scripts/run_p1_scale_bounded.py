"""Fixed synthetic native-scale comparison; no source path input or runtime admission."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from benchmarks.multiformat.scale_fixtures import CASES, NEGATIVES
from engine.resources import admit, available
from scripts.run_p1_bounded import BUDGET, ensure_idle, scope_active, UNIT
from benchmarks.multiformat.run_p1_experiment import MAX_RESPONSE, committed_bytes

ROOT = Path(__file__).resolve().parents[1]


def run_trial(interpreter, case, mode, trial, work):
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
        str(ROOT / "benchmarks/multiformat/scale_probe.py"),
        "--case",
        case,
        "--mode",
        mode,
        "--trial",
        str(trial),
    ]
    started = time.monotonic()
    with tempfile.TemporaryFile(dir=work) as out:
        child = subprocess.Popen(
            command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.DEVNULL
        )
        try:
            while child.poll() is None:
                memory, disk, _ = available(work)
                if memory < BUDGET.memory_reserve or disk < BUDGET.disk_reserve:
                    raise RuntimeError("host reserve breached")
                if (
                    os.fstat(out.fileno()).st_size > MAX_RESPONSE
                    or time.monotonic() - started > 120
                ):
                    raise RuntimeError("trial output/deadline exceeded")
                time.sleep(0.2)
            if child.returncode != 0:
                raise RuntimeError("trial process failed: " + str(child.returncode))
        finally:
            if child.poll() is None or scope_active(UNIT):
                subprocess.run(["systemctl", "--user", "stop", UNIT], timeout=15, check=True)
                child.wait(timeout=10)
            if scope_active(UNIT):
                raise RuntimeError("scope remains active")
        out.seek(0)
        data = out.read(MAX_RESPONSE + 1)
    if len(data) > MAX_RESPONSE:
        raise RuntimeError("trial output limit")
    row = json.loads(data)
    if (row["case"], row["mode"], row["trial"]) != (case, mode, trial):
        raise ValueError("trial identity")
    row["supervisedWallSeconds"] = time.monotonic() - started
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--mode", choices=("pilot", "scale"), required=True)
    args = parser.parse_args()
    if (
        not args.python.is_absolute()
        or not args.python.is_file()
        or args.output.exists()
        or not args.output.parent.is_dir()
    ):
        raise ValueError("explicit existing interpreter and new output required")
    for path in (
        "benchmarks/multiformat/scale_fixtures.py",
        "benchmarks/multiformat/scale_probe.py",
        "engine/extraction.py",
        "scripts/run_p1_scale_bounded.py",
    ):
        committed_bytes(ROOT / path)
    os.umask(0o077)
    with args.output.open("x", encoding="utf-8") as out:
        for case in CASES | NEGATIVES:
            for trial in range(1, 6):
                row = run_trial(args.python, case, args.mode, trial, args.output.parent)
                out.write(json.dumps(row, sort_keys=True) + "\n")
                out.flush()
                os.fsync(out.fileno())
                print(case, args.mode, trial, row["status"], row["evidence"]["pass"], flush=True)


if __name__ == "__main__":
    main()
