"""Read-only exact-base quality gate; only repository source snapshots are scanned."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
from importlib.metadata import distribution
from pathlib import Path

from quality_checks import (
    JS_SUFFIXES,
    PY_SUFFIXES,
    SOURCE_ROOTS,
    SUFFIXES,
    audit_report,
    clone_pairs,
    compare_sources,
    diagnostic_debt,
    new_diagnostics,
    read_json,
    run,
    size_excess,
    source_files,
)

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config/quality"


def paths_from_git(output: str) -> list[str]:
    paths = sorted({path for path in output.split("\0") if Path(path).suffix in SUFFIXES})
    outside = [
        path for path in paths if not any(path.startswith(root + "/") for root in SOURCE_ROOTS)
    ]
    if outside:
        raise ValueError(f"Source outside governed roots: {outside}")
    return paths


def snapshot_base(base: str, target: Path) -> None:
    entries = run(["git", "ls-tree", "-r", "-z", base], ROOT)
    objects = {}
    for entry in entries.split("\0"):
        if not entry:
            continue
        metadata, path = entry.split("\t", 1)
        if Path(path).suffix not in SUFFIXES:
            continue
        mode, kind, object_id = metadata.split()
        if kind != "blob" or mode not in {"100644", "100755"}:
            raise ValueError(f"Nonregular base source: {path}")
        objects[path] = object_id
    paths = paths_from_git("\0".join(objects))

    if not paths:
        raise RuntimeError("Base source snapshot is empty")
    data = subprocess.run(
        ["git", "archive", base, "--", *paths],
        cwd=ROOT,
        capture_output=True,
        check=True,
        timeout=60,
    ).stdout
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        if any(not entry.isfile() for entry in archive.getmembers() if not entry.isdir()):
            raise ValueError("Nonregular source in base archive")
        archive.extractall(target, filter="data")
    if set(source_files(target)) != set(paths):
        raise RuntimeError("Base snapshot omitted source files")
    for path, expected in objects.items():
        content = (target / path).read_bytes()
        header = f"blob {len(content)}\0".encode()
        algorithm = "sha1" if len(expected) == 40 else "sha256"
        actual = hashlib.new(algorithm, header + content).hexdigest()
        if actual != expected:
            raise RuntimeError(f"Base snapshot differs from Git object: {path}")


def snapshot_head(target: Path) -> None:
    paths = paths_from_git(
        run(
            [
                "git",
                "ls-files",
                "-z",
                "--cached",
                "--others",
                "--exclude-standard",
            ],
            ROOT,
        )
    )
    for relative in paths:
        path = ROOT / relative
        if path.is_symlink() or not path.resolve().is_relative_to(ROOT):
            raise ValueError(f"Unsafe repository source: {relative}")
        if not path.exists():
            continue
        if not path.is_file():
            raise ValueError(f"Nonregular repository source: {relative}")
        destination = target / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, destination)


def npm_tool(name: str) -> str:
    return str(ROOT / "node_modules" / ".bin" / name)


def lint(root: Path, sources: dict[str, str], ruff: str) -> dict:
    # Config is at the snapshot root so override globs resolve from that root.
    shutil.copyfile(CONFIG / "oxlint.json", root / ".oxlintrc.json")
    shutil.copyfile(ROOT / "tsconfig.json", root / "tsconfig.json")
    shutil.copyfile(CONFIG / "ruff.toml", root / ".ruff.toml")
    js = [path for path in sources if Path(path).suffix in JS_SUFFIXES]
    py = [path for path in sources if Path(path).suffix in PY_SUFFIXES]
    ox = json.loads(
        run(
            [
                npm_tool("oxlint"),
                "--threads=2",
                "--no-ignore",
                "-c",
                ".oxlintrc.json",
                "-f",
                "json",
                *js,
            ],
            root,
            (0, 1),
        )
    )
    if ox["number_of_files"] != len(js):
        raise RuntimeError(f"Oxlint scanned {ox['number_of_files']} of {len(js)} files")
    python = json.loads(
        run(
            [ruff, "check", "--config", ".ruff.toml", "--output-format", "json", *py],
            root,
            (0, 1),
        )
    )
    return diagnostic_debt(ox["diagnostics"] + python, root, sources)


def format_snapshot(root: Path, sources: dict[str, str], ruff: str) -> dict[str, str]:
    js = [path for path in sources if Path(path).suffix in JS_SUFFIXES]
    py = [path for path in sources if Path(path).suffix in PY_SUFFIXES]
    run(
        [
            npm_tool("prettier"),
            "--config",
            str(CONFIG / "prettier.json"),
            "--ignore-path",
            "/dev/null",
            "--write",
            *js,
        ],
        root,
    )
    run([ruff, "format", "--config", str(CONFIG / "ruff.toml"), *py], root)
    return {path: (root / path).read_bytes().decode("utf-8") for path in sources}


def clones(root: Path, output: Path, baseline: Path, create: bool) -> dict:
    output.mkdir()
    args = [
        npm_tool("jscpd"),
        ".",
        "--pattern",
        "**/*.{" + ",".join(sorted(suffix[1:] for suffix in SUFFIXES)) + "}",
        "--formats-exts",
        "typescript:ts,mts,cts;javascript:js,mjs,cjs;python:py,pyi",
        "--format",
        "typescript,tsx,javascript,jsx,python",
        "--max-size",
        "16mb",
        "--min-lines",
        "8",
        "--min-tokens",
        "70",
        "--mode",
        "mild",
        "--ignore-identifiers=consistent",
        "--ignore-literals",
        "--no-tips",
        "--workers",
        "2",
        "--reporters",
        "json",
        "--output",
        str(output),
        "--no-gitignore",
        "--fail-on-empty",
        "--no-colors",
        "--baseline",
        str(baseline),
    ]
    args += ["--update-baseline"] if create else []
    run(args, root)
    return read_json(output / "jscpd-report.json")


def verified_ruff() -> str:
    """Require the hash-pinned development wheel and its installed license notice."""
    package = distribution("ruff")
    notice = package.read_text("licenses/LICENSE")
    if (
        package.version != "0.17.6"
        or package.metadata["License-Expression"] != "MIT"
        or not notice
        or hashlib.sha256(notice.encode()).hexdigest()
        != "2597d854122b77ddc71971564ca2350a37608575ce324adc5650a2b2051c8f18"
    ):
        raise RuntimeError("Ruff version/license differs from reviewed quality tool")
    executable = Path(sys.executable).parent / "ruff"
    ruff = str(executable) if executable.is_file() else shutil.which("ruff")
    if not ruff or run([ruff, "--version"], ROOT).strip() != "ruff 0.17.6":
        raise RuntimeError("Ruff executable does not match the reviewed version")
    return ruff


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True, help="Exact comparison commit/ref")
    parser.add_argument(
        "--audit", action="store_true", help="Print complete sanitized debt inventory"
    )
    options = parser.parse_args()
    ruff = verified_ruff()
    base = run(
        ["git", "rev-parse", "--verify", "--end-of-options", f"{options.base}^{{commit}}"], ROOT
    ).strip()
    print(f"Quality comparison base: {base}", flush=True)
    with tempfile.TemporaryDirectory(prefix="oks-quality-") as directory:
        temp = Path(directory)
        old, new = temp / "base", temp / "head"
        old.mkdir()
        new.mkdir()
        snapshot_base(base, old)
        snapshot_head(new)
        before, after = source_files(old), source_files(new)
        if not before or not after:
            raise RuntimeError("Empty source inventory")
        old_format = format_snapshot(old, before, ruff)
        new_format = format_snapshot(new, after, ruff)
        old_lint = lint(old, old_format, ruff)
        new_lint = lint(new, new_format, ruff)
        baseline = temp / "clones.json"
        old_clones = clones(old, temp / "old-report", baseline, True)
        new_clones = clones(new, temp / "new-report", baseline, False)
        failures = new_diagnostics(old_lint, new_lint)
        failures += compare_sources(before, after, old_format, new_format)
        for pair, count in (clone_pairs(new_clones) - clone_pairs(old_clones)).items():
            failures.append(f"New clone pair/count {pair}: +{count}")
        for clone in new_clones["duplicates"]:
            if clone["isNew"]:
                first, second = clone["firstFile"], clone["secondFile"]
                failures.append(
                    f"New clone: {first['name']}:{first['start']} / {second['name']}:{second['start']}"
                )
        print(
            json.dumps(
                {
                    "files": [len(before), len(after)],
                    "lint_findings": [
                        sum(map(len, old_lint.values())),
                        sum(map(len, new_lint.values())),
                    ],
                    "clones": [len(old_clones["duplicates"]), len(new_clones["duplicates"])],
                    "unformatted_files": [
                        sum(before[p] != old_format[p] for p in before),
                        sum(after[p] != new_format[p] for p in after),
                    ],
                    "oversized_files": [
                        sum(size_excess(p, old_format[p]) > 0 for p in before),
                        sum(size_excess(p, new_format[p]) > 0 for p in after),
                    ],
                    "failures": len(failures),
                },
                indent=2,
            )
        )
        if options.audit:
            print(json.dumps(audit_report(after, new_format, new_lint, new_clones), indent=2))
        for failure in sorted(set(failures)):
            print(f"QUALITY: {failure}")
        return int(bool(failures))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, ValueError, OSError, KeyError, subprocess.SubprocessError) as error:
        print(f"Quality gate failed: {error}", file=sys.stderr)
        sys.exit(1)
