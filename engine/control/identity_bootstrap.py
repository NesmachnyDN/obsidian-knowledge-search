"""OKS_IDENTITY_BOOTSTRAP_V1: packaged identity-only one-shot, outside the build closure."""

from __future__ import annotations

import hashlib
import importlib.machinery
import importlib.util
import json
import os
import re
import socket
import stat
import sys
import time
from pathlib import Path

MEMORY = 2 * 1024**3
RESERVE = 5 * 1024**3 // 2
MAX_REQUEST = 8192
MAX_REPLY = 1024
# Reviewed identity implementation bytes at 4128f846 and the #199-formatted
# successor. These authenticate executable code, not the computed build/runtime ID.
IDENTITY_CODE = frozenset(
    {
        "4ad7636c3d822b86b7007db2811d1351b5b0d99645e7be0078d102a1a3d2fd4d",
        "933ce80bcb5e1d8600a397f8034eae79a8bfdd2d070f7b55e25ca8a7efdcf869",
    }
)


class ResourcePressure(ValueError):
    """Confirmed temporary reserve refusal, never an identity proof."""


def require(condition):
    if not condition:
        raise ValueError("identity admission rejected")


def proc_fields(path):
    return dict(line.split(":", 1) for line in Path(path).read_text().splitlines())


def resource_preflight():
    require(sys.platform == "linux")
    membership = Path("/proc/self/cgroup").read_text().strip()
    require(re.fullmatch(r"0::/[^\n]*oks-ingest-[0-9a-f]{24}\.service", membership))
    group = Path("/sys/fs/cgroup") / membership[4:]
    require(group.is_dir())
    for name, value in (
        ("memory.max", MEMORY),
        ("memory.swap.max", 0),
        ("pids.max", 64),
    ):
        require((group / name).read_text().strip() == str(value))
    quota, period = map(int, (group / "cpu.max").read_text().split())
    require(period > 0 and quota == 2 * period)
    require(proc_fields("/proc/self/status")["NoNewPrivs"].strip() == "1")
    for family in (socket.AF_INET, socket.AF_INET6):
        try:
            with socket.socket(family, socket.SOCK_STREAM):
                pass
        except OSError:
            continue
        raise ValueError("network isolation ineffective")
    require(
        all(
            os.environ.get(key) == "1"
            for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE")
        )
    )
    available, units = proc_fields("/proc/meminfo")["MemAvailable"].split()
    require(units == "kB" and available.isdecimal())
    disk = os.statvfs("/tmp")
    require(disk.f_bavail >= 0 and disk.f_frsize > 0)
    if int(available) * 1024 < MEMORY + RESERVE or disk.f_bavail * disk.f_frsize < 1024**3:
        raise ResourcePressure("identity reserve unavailable")


def trusted_path(path, directory=False):
    require(path.is_absolute() and path.resolve(strict=True) == path)
    for part in (path, *path.parents):
        info = part.lstat()
        require(info.st_uid in (0, os.getuid()) and not info.st_mode & 0o002)
        require(
            not info.st_mode & 0o020 or (info.st_uid == os.getuid() and info.st_gid == os.getgid())
        )
        if part != path or directory:
            require(stat.S_ISDIR(info.st_mode))
        else:
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    return path


def file_identity(info):
    return (
        info.st_dev,
        info.st_ino,
        info.st_size,
        info.st_mtime_ns,
        info.st_ctime_ns,
        info.st_mode,
        info.st_uid,
        info.st_gid,
        info.st_nlink,
    )


def trusted_bytes(path):
    trusted_path(path)
    expected = file_identity(path.lstat())
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        info = os.fstat(stream.fileno())
        require(file_identity(info) == expected)
        require(
            stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= 2 * 1024**2
        )
        data = stream.read(info.st_size + 1)
        require(len(data) == info.st_size and file_identity(os.fstat(stream.fileno())) == expected)
    require(file_identity(trusted_path(path).lstat()) == expected)
    return data


def prepare_metadata_path():
    # -S prevents arbitrary .pth/sitecustomize execution. The reviewed Linux
    # venv layout has one private site-packages directory; metadata still sees
    # its actual installed distributions and RECORDs.
    require(sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode)
    executable = trusted_path(Path(sys.executable))
    prefix = executable.parent.parent
    configuration = trusted_bytes(prefix / "pyvenv.cfg").decode("utf-8")
    fields = {
        key.strip().lower(): value.strip().lower()
        for key, value in (line.split("=", 1) for line in configuration.splitlines() if "=" in line)
    }
    require(fields.get("include-system-site-packages") == "false")
    version = f"python{sys.version_info.major}.{sys.version_info.minor}"
    site = trusted_path(prefix / "lib" / version / "site-packages", directory=True)
    require(str(site) not in sys.path)
    return site


class VerifiedIdentityLoader(importlib.machinery.SourceFileLoader):
    def __init__(self, path, source):
        super().__init__("_oks_verified_identity", str(path))
        self.source = source

    def get_code(self, fullname):
        return self.source_to_code(self.source, self.path)


def extraction_identity(entry):
    require(entry.name == "document_extraction.py" and entry.parent.name == "engine")
    trusted_path(entry)
    site = prepare_metadata_path()
    module = entry.with_name("runtime_identity.py")
    source = trusted_bytes(module)
    require(hashlib.sha256(source).hexdigest() in IDENTITY_CODE)
    # Execute only the reviewed identity module bytes, not a module resolved
    # through the configured project directory or a stale bytecode cache.
    loader = VerifiedIdentityLoader(module, source)
    spec = importlib.util.spec_from_file_location(loader.name, module, loader=loader)
    identity = importlib.util.module_from_spec(spec)
    loader.exec_module(identity)
    sys.path.append(str(site))
    try:
        result = identity.extraction_identity()
    finally:
        sys.path.remove(str(site))
    require(trusted_bytes(module) == source)
    return result


def canonical(value):
    return (
        json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
        + b"\n"
    )


def read_request():
    # This closed ASCII/integer-only subset is canonical v5, without loading
    # the general extraction protocol or accepting its additional operations.
    frame = sys.stdin.buffer.read(MAX_REQUEST + 1)
    require(len(frame) <= MAX_REQUEST)
    value = json.loads(frame)
    require(type(value) is dict)
    require(set(value) == {"protocolVersion", "requestId", "operation", "deadlineUnixMs"})
    require(type(value["protocolVersion"]) is int and value["protocolVersion"] == 5)
    require(value["operation"] == "identity")
    require(type(value["requestId"]) is str and re.fullmatch(r"[0-9a-f]{48}", value["requestId"]))
    require(type(value["deadlineUnixMs"]) is int and 0 < value["deadlineUnixMs"] < 2**53)
    require(canonical(value) == frame)
    return value


def check_deadline(deadline):
    now = time.time_ns() // 1_000_000
    require(now < deadline <= now + 120_000)


def main():
    try:
        request = read_request()
    except (ValueError, TypeError, KeyError, OSError, RecursionError):
        return 2
    reply = {
        "protocolVersion": 5,
        "requestId": request["requestId"],
        "operation": "identity",
        "status": "failed",
        "buildId": None,
        "runtimeId": None,
    }
    try:
        require(len(sys.argv) == 2)
        check_deadline(request["deadlineUnixMs"])
        try:
            resource_preflight()
        except ResourcePressure:
            # Keep the canonical v5 failure frame; systemd --wait conveys
            # EX_TEMPFAIL only for a confirmed worker-side reserve refusal.
            check_deadline(request["deadlineUnixMs"])
            write_reply(reply)
            return os.EX_TEMPFAIL
        identity = extraction_identity(Path(sys.argv[1]))
        check_deadline(request["deadlineUnixMs"])
        require(set(identity) == {"buildId", "runtimeId"})
        require(all(re.fullmatch(r"[0-9a-f]{64}", value) for value in identity.values()))
        reply.update(identity, status="ok")
    except (ValueError, TypeError, KeyError, OSError, RuntimeError, ImportError, AttributeError):
        return write_reply(reply)
    return write_reply(reply)


def write_reply(reply):
    frame = canonical(reply)
    require(len(frame) <= MAX_REPLY)
    sys.stdout.buffer.write(frame)
    return 0


if __name__ == "__main__":
    sys.exit(main())
