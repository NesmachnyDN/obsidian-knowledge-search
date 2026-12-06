"""Frozen synthetic comparison. Prepare before independent review; run after approval."""

import argparse
import hashlib
import json
import os
import resource
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from benchmarks.multiformat.generate_csv_utf8 import verified_csv_fixtures
from benchmarks.multiformat.generate_text_diagram import canonical_json, materialize
from engine.resources import admit, available
from scripts.run_p1_bounded import BUDGET, ensure_idle

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
LIMIT = 8 * 1024 * 1024
MODES = ("python", "js")
NEGATIVE_QUERY = {
    "n01.csv": "1,2",
    "n02.csv": "1,2,3",
    "n03.csv": "unclosed",
    "n04.csv": "bad",
    "n05.csv": "x",
    "n06.csv": "b",
}
CORPUS = HERE.parent
FREEZE = "7b81446c549cec36aac65fbc77a6c3c9bb96d2c5"


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True, timeout=5).strip()


def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def file_digest(path: Path) -> str:
    return digest(path.read_bytes())


def identity() -> dict:
    if git("status", "--porcelain"):
        raise ValueError("comparison requires clean committed candidate")
    subprocess.run(
        ["git", "merge-base", "--is-ancestor", FREEZE, "HEAD"],
        cwd=ROOT,
        check=True,
        timeout=5,
    )
    return {"head": git("rev-parse", "HEAD"), "tree": git("rev-parse", "HEAD^{tree}")}


def runtime_binary(path: Path) -> dict:
    path = path.resolve(strict=True)
    return {
        "path": str(path),
        "version": subprocess.check_output([str(path), "--version"], text=True, timeout=5).strip(),
        "sha256": file_digest(path),
    }


def prepare(work: Path) -> None:
    base = identity()
    work.mkdir(mode=0o700, exist_ok=False)
    materialize(work / "sources", verified_csv_fixtures())
    node = runtime_binary(Path(shutil.which("node") or ""))
    python = runtime_binary(Path(sys.executable))
    subprocess.run(
        [
            str(ROOT / "node_modules/.bin/esbuild"),
            str(HERE / "trial.ts"),
            str(HERE / "worker.ts"),
            "--bundle",
            "--platform=node",
            "--format=cjs",
            "--target=node22",
            "--outdir=" + str(work),
        ],
        cwd=ROOT,
        check=True,
        timeout=30,
    )
    artifacts = {
        name: {"sha256": file_digest(work / name), "bytes": (work / name).stat().st_size}
        for name in ("trial.js", "worker.js")
    }
    sources = {path.name: file_digest(path) for path in sorted(HERE.iterdir()) if path.is_file()}
    metadata = {
        "schema": "oks-csv-comparison-local-v1",
        "git": base,
        "node": node,
        "python": python,
        "artifacts": artifacts,
        "sources": sources,
        "fixtureManifest": file_digest(CORPUS / "manifest-csv-utf8.json"),
        "fixtureOracle": file_digest(CORPUS / "oracle-csv-utf8.json"),
        "buildIds": {
            "python": digest(canonical_json([base, sources["python_reference.py"], "stdlib-csv"])),
            "js": digest(canonical_json([base, artifacts["worker.js"], "utf8-strict"])),
        },
        "runtimeIds": {
            "python": digest(canonical_json([node["sha256"], python["sha256"]])),
            "js": digest(canonical_json([node["sha256"], "worker-threads"])),
        },
        "provenance": "maintainer-authored MIT code; existing Python and Node builtins; esbuild development-only",
    }
    (work / "runtime.json").write_bytes(canonical_json(metadata))
    print("Frozen runtime manifest SHA-256:", file_digest(work / "runtime.json"))


def verify(work: Path, manifest_sha: str) -> dict:
    raw = (work / "runtime.json").read_bytes()
    if digest(raw) != manifest_sha:
        raise ValueError("unapproved runtime manifest")
    data = json.loads(raw)
    if identity() != data["git"]:
        raise ValueError("candidate tree changed")
    for mode in ("node", "python"):
        if file_digest(Path(data[mode]["path"])) != data[mode]["sha256"]:
            raise ValueError("runtime executable changed")
    for name, value in data["artifacts"].items():
        if file_digest(work / name) != value["sha256"]:
            raise ValueError("bundle changed")
    for name, value in data["sources"].items():
        if file_digest(HERE / name) != value:
            raise ValueError("comparison source changed")
    for name, field in (("manifest", "fixtureManifest"), ("oracle", "fixtureOracle")):
        if file_digest(CORPUS / f"{name}-csv-utf8.json") != data[field]:
            raise ValueError("fixture freeze changed")
    for name, expected in verified_csv_fixtures().items():
        if (work / "sources" / name).read_bytes() != expected:
            raise ValueError("materialized source changed")
    return data


def isolation() -> Path:
    membership = Path("/proc/self/cgroup").read_text().strip().split(":", 2)[2]
    cgroup = Path("/sys/fs/cgroup") / membership.lstrip("/")
    if not cgroup.name.startswith("oks-csv-compare-") or not cgroup.name.endswith(".service"):
        raise RuntimeError("comparison cgroup missing")
    expected = {
        "memory.max": "4294967296",
        "memory.swap.max": "0",
        "cpu.max": "200000 100000",
        "pids.max": "64",
    }
    if any((cgroup / name).read_text().strip() != value for name, value in expected.items()):
        raise RuntimeError("ineffective cgroup bounds")
    if (
        len(os.sched_getaffinity(0)) != 2
        or "NoNewPrivs:\t1" not in Path("/proc/self/status").read_text()
    ):
        raise RuntimeError("CPU or privilege bounds")
    for family in (socket.AF_INET, socket.AF_INET6):
        try:
            candidate = socket.socket(family, socket.SOCK_STREAM)
        except OSError:
            continue
        candidate.close()
        raise RuntimeError("network sockets not denied")
    return cgroup


def trial_input(work: Path, data: dict, case: dict, mode: str, repeat: int) -> dict:
    source = work / "sources" / case["source"]
    oracle = json.loads((CORPUS / "oracle-csv-utf8.json").read_bytes())
    return {
        "mode": mode,
        "work": str(work),
        "sourceFile": str(source),
        "expectedSha256": file_digest(source),
        "expected": case,
        "absentQueries": oracle["absentQueries"],
        "negativeQuery": NEGATIVE_QUERY.get(case["source"]),
        "lifecycle": case["source"] == "c01.csv" and repeat == 1,
        "runtime": {
            "python": data["python"]["path"],
            "reference": str(HERE / "python_reference.py"),
            "worker": str(work / "worker.js"),
            "buildIds": data["buildIds"],
            "runtimeIds": data["runtimeIds"],
        },
    }


def execute_trial(work: Path, data: dict, case: dict, mode: str, repeat: int) -> dict:
    memory, disk, _ = available(work)
    if memory < BUDGET.memory_reserve or disk < BUDGET.disk_reserve:
        raise RuntimeError("host reserve breached")
    item = trial_input(work, data, case, mode, repeat)
    started = time.monotonic_ns()
    with tempfile.NamedTemporaryFile(dir=work) as timing:
        proc = subprocess.run(
            [
                "/usr/bin/time",
                "-q",
                "-f",
                "%M %U %S",
                "-o",
                timing.name,
                data["node"]["path"],
                str(work / "trial.js"),
                json.dumps(item, ensure_ascii=False),
            ],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=10,
        )
        rss, user, system = Path(timing.name).read_text().split()
    elapsed = (time.monotonic_ns() - started) / 1e6
    if len(proc.stdout) + len(proc.stderr) > LIMIT:
        raise ValueError("trial output bound")
    record = {
        "source": case["source"],
        "mode": mode,
        "repeat": repeat,
        "elapsedMs": elapsed,
        "returncode": proc.returncode,
        "peakRssKiB": int(rss),
        "cpuUserSec": float(user),
        "cpuSystemSec": float(system),
    }
    if proc.returncode:
        return {**record, "failure": proc.stderr.decode("utf-8", "replace")[:2000]}
    return {**record, **json.loads(proc.stdout)}


def summarize(records: list[dict], cgroup: Path) -> dict:
    successes = [r for r in records if r["returncode"] == 0]
    return {
        "trials": len(records),
        "pass": len(successes),
        "failedCases": sorted({r["source"] for r in records if r["returncode"]}),
        "elapsedMedianMs": statistics.median(r["elapsedMs"] for r in records),
        "elapsedMaxMs": max(r["elapsedMs"] for r in records),
        "coldMedianMs": statistics.median(r["coldMs"] for r in successes) if successes else None,
        "coldMaxMs": max((r["coldMs"] for r in successes), default=None),
        "warmMedianMs": statistics.median(r["warmMs"] for r in successes) if successes else None,
        "warmMaxMs": max((r["warmMs"] for r in successes), default=None),
        "lifecyclePassed": sum(r.get("lifecycle") is True for r in successes),
        "childrenMaxRssKiB": resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss,
        "trialMaxRssKiB": max(r["peakRssKiB"] for r in records),
        "derivedMedianBytes": statistics.median(r["derivedBytes"] for r in successes)
        if successes
        else None,
        "derivedMaxBytes": max((r["derivedBytes"] for r in successes), default=None),
        "cgroupMemoryPeakBytes": int((cgroup / "memory.peak").read_text()),
        "cpuStat": (cgroup / "cpu.stat").read_text(),
        "network": "AF_INET and AF_INET6 socket creation denied",
    }


def child(work: Path, mode: str, manifest_sha: str) -> None:
    cgroup = isolation()
    data = verify(work, manifest_sha)
    oracle = json.loads((CORPUS / "oracle-csv-utf8.json").read_bytes())
    records = []
    with (work / f"{mode}.jsonl").open("x", encoding="utf-8") as output:
        for case in oracle["cases"]:
            for repeat in range(1, 6):
                result = execute_trial(work, data, case, mode, repeat)
                records.append(result)
                output.write(json.dumps(result, ensure_ascii=False) + "\n")
                output.flush()
                if len((cgroup / "cgroup.procs").read_text().splitlines()) != 1:
                    raise RuntimeError("trial process tree not settled")
    verify(work, manifest_sha)
    result = summarize(records, cgroup)
    (work / f"{mode}-summary.json").write_bytes(canonical_json(result))
    print(json.dumps(result), flush=True)


def run(work: Path, mode: str, manifest_sha: str) -> None:
    ensure_idle()
    admit(*available(work), BUDGET)
    data = verify(work, manifest_sha)
    if (work / f"{mode}.jsonl").exists():
        raise ValueError("evidence already exists; no implicit retry")
    cpus = ",".join(map(str, sorted(os.sched_getaffinity(0))[:2]))
    unit = "oks-csv-compare-" + mode + "-" + uuid.uuid4().hex[:12]
    command = [
        "systemd-run",
        "--user",
        "--wait",
        "--pipe",
        "--collect",
        "--quiet",
        "--service-type=exec",
        "--unit=" + unit,
        "--property=MemoryMax=4G",
        "--property=MemorySwapMax=0",
        "--property=CPUQuota=200%",
        "--property=TasksMax=64",
        "--property=RuntimeMaxSec=115s",
        "--property=TimeoutStopSec=2s",
        "--property=KillMode=control-group",
        "--property=RestrictAddressFamilies=AF_UNIX",
        "--property=NoNewPrivileges=yes",
        "--working-directory=" + str(ROOT),
        "--",
        "/usr/bin/taskset",
        "-c",
        cpus,
        "/usr/bin/env",
        "-i",
        "PATH=/usr/bin:/bin",
        "LANG=C.UTF-8",
        "HOME=" + str(work),
        data["python"]["path"],
        "-I",
        "-B",
        str(Path(__file__).resolve()),
        "child",
        "--work",
        str(work),
        "--mode",
        mode,
        "--manifest-sha",
        manifest_sha,
    ]
    try:
        subprocess.run(command, stdin=subprocess.DEVNULL, check=True, timeout=120)
    except BaseException:
        subprocess.run(
            ["systemctl", "--user", "stop", unit + ".service"],
            timeout=8,
            check=False,
        )
        raise
    ensure_idle()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "run", "child"))
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--mode", choices=MODES)
    parser.add_argument("--manifest-sha")
    args = parser.parse_args()
    work = args.work
    if work.parent != Path("/tmp") or not work.name.startswith("oks-csv-comparison-"):
        parser.error("use a new dedicated /tmp/oks-csv-comparison-* directory")
    if args.action == "prepare":
        prepare(work)
    else:
        if not args.mode or not args.manifest_sha or len(args.manifest_sha) != 64:
            parser.error("mode and reviewed manifest SHA required")
        if work.is_symlink() or work.stat().st_uid != os.getuid() or work.stat().st_mode & 0o077:
            parser.error("private comparison work directory required")
        (child if args.action == "child" else run)(work, args.mode, args.manifest_sha)


if __name__ == "__main__":
    main()
