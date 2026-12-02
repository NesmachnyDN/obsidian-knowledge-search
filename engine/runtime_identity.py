"""Exact installed native extraction identity; no OCR, model or source access.

The historical lock and installed inventory are reviewed inputs. RECORD checks
prove local consistency, not a new independent package provenance assessment.
"""

from __future__ import annotations

import base64
import hashlib
import importlib.metadata as metadata
import json
from pathlib import Path
import platform
import re
import sys

ROOT = Path(__file__).resolve().parents[1] / "benchmarks" / "extraction"
MAX_FILES = 100_000
MAX_BYTES = 2 * 1024**3


def name(value):
    return re.sub(r"[-_.]+", "-", value).lower()


def file_digest(path, algorithm="sha256"):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).digest()


def verify_native_runtime():
    if (sys.platform, platform.machine(), platform.python_version()) != (
        "linux",
        "x86_64",
        "3.12.3",
    ):
        raise ValueError("historical runtime platform mismatch")
    lock = ROOT / "requirements-full-cpu-linux-py312.txt"
    inventory = json.loads((ROOT / "full-cpu-installed-inventory.json").read_text())
    lock_digest = file_digest(lock).hex()
    if inventory["lock_sha256"] != lock_digest:
        raise ValueError("historical lock inventory mismatch")
    pins = {
        name(k): v for k, v in re.findall(r"^([A-Za-z0-9._-]+)==([^\s]+)", lock.read_text(), re.M)
    }
    historical = {name(r["package"]): r["version"] for r in inventory["installed_distributions"]}
    installed = list(metadata.distributions())
    current = {name(d.metadata["Name"]): d for d in installed}
    if (
        len(installed) != len(current)
        or pins != historical
        or pins != {k: d.version for k, d in current.items()}
    ):
        raise ValueError("installed closure drift")
    record_digest = hashlib.sha256()
    records, byte_count = 0, 0
    for package, dist in sorted(current.items()):
        record = dist.read_text("RECORD")
        if record is None or dist.files is None:
            raise ValueError("missing installed RECORD")
        record_digest.update(
            package.encode() + b"\0" + dist.version.encode() + b"\0" + record.encode() + b"\0"
        )
        for entry in dist.files:
            if entry.hash is None:
                continue
            path = Path(dist.locate_file(entry))
            if not path.is_file() or entry.hash.mode != "sha256":
                raise ValueError("unverified installed file")
            size = path.stat().st_size
            records += 1
            byte_count += size
            if records > MAX_FILES or byte_count > MAX_BYTES:
                raise ValueError("runtime integrity scan bound")
            value = base64.urlsafe_b64encode(file_digest(path)).decode().rstrip("=")
            if value != entry.hash.value or (entry.size is not None and size != entry.size):
                raise ValueError("installed file integrity mismatch")
    return {
        "version": 1,
        "python": platform.python_version(),
        "platform": "Linux x86_64",
        "lockDigest": lock_digest,
        "recordDigest": record_digest.hexdigest(),
        "distributionCount": len(installed),
        "hashedFileCount": records,
        "verifiedBytes": byte_count,
        "historicalLicenseInventoryDigest": file_digest(
            ROOT / "full-cpu-installed-inventory.json"
        ).hex(),
        "historicalWheelPreflightDigest": file_digest(ROOT / "full-cpu-wheel-preflight.json").hex(),
        "currentVulnerabilityAssessment": "not-performed",
    }


def extraction_identity():
    """Identity of the actual checked runtime and source-only extraction code."""
    native = verify_native_runtime()
    executable = Path(sys.executable)
    if (
        not executable.is_file()
        or executable.is_symlink()
        or executable.stat().st_size > 32 * 1024**2
    ):
        raise ValueError("unverified interpreter")
    native["interpreterDigest"] = file_digest(executable).hex()
    directory = Path(__file__).resolve().parent
    files = sorted(path for path in directory.iterdir() if path.suffix in (".py", ".json"))
    if len(files) > 64:
        raise ValueError("build identity count")
    total = 0
    build = []
    for path in files:
        if path.is_symlink() or not path.is_file():
            raise ValueError("invalid build file")
        total += path.stat().st_size
        if total > 32 * 1024**2:
            raise ValueError("build identity bytes")
        build.append((path.name, file_digest(path).hex()))
    encode = lambda value: json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    return {
        "buildId": hashlib.sha256(encode(build)).hexdigest(),
        "runtimeId": hashlib.sha256(encode(native)).hexdigest(),
    }
