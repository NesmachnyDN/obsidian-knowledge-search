"""Synthetic kernel/identity inputs for the actual bootstrap and supervisor IPC test."""

import os
import sys
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from engine.control import identity_bootstrap as worker


def main():
    mode, entry = sys.argv[1:]
    sys.argv = [sys.argv[0], entry]
    group = "/synthetic/oks-ingest-" + "a" * 24 + ".service"
    files = {
        "/proc/self/cgroup": "0::" + group,
        "memory.max": str(4 * 1024**3 if mode == "wrong-cap" else worker.MEMORY),
        "memory.swap.max": "0",
        "pids.max": "64",
        "cpu.max": "200000 100000",
    }
    available = (worker.MEMORY + worker.RESERVE) // 1024
    if mode in {"memory", "offline"}:
        available -= 1
    fields = {
        "/proc/self/status": {"NoNewPrivs": "0" if mode == "controls" else "1"},
        "/proc/meminfo": {
            "MemAvailable": "unknown kB" if mode == "malformed" else f"{available} kB"
        },
    }
    offline = {
        key: "0" if mode == "offline" else "1"
        for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE")
    }
    with ExitStack() as stack:
        stack.enter_context(
            patch.object(Path, "read_text", lambda path: files.get(str(path), files.get(path.name)))
        )
        stack.enter_context(patch.object(Path, "is_dir", return_value=True))
        stack.enter_context(patch.object(worker, "proc_fields", side_effect=fields.__getitem__))
        stack.enter_context(patch.object(worker.socket, "socket", side_effect=OSError))
        stack.enter_context(patch.dict(os.environ, offline))
        disk = SimpleNamespace(f_bavail=1024**3 - (mode == "disk"), f_frsize=1)
        stack.enter_context(patch.object(worker.os, "statvfs", return_value=disk))
        if mode == "tamper":
            stack.enter_context(patch.object(worker, "trusted_path"))
            stack.enter_context(patch.object(worker, "prepare_metadata_path"))
            stack.enter_context(patch.object(worker, "trusted_bytes", return_value=b"unreviewed"))
        elif mode == "unknown":
            stack.enter_context(
                patch.object(worker, "extraction_identity", side_effect=RuntimeError)
            )
        else:
            identity = {"buildId": "b" * 64, "runtimeId": "c" * 64}
            stack.enter_context(patch.object(worker, "extraction_identity", return_value=identity))
        result = worker.main()
        return os.EX_TEMPFAIL if mode == "forged" else result


if __name__ == "__main__":
    sys.exit(main())
