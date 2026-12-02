"""Deterministic, local engineering-quality observations and ratchet comparison."""

from __future__ import annotations

import ast
import io
import json
import re
import subprocess
import tokenize
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path

SOURCE_ROOTS = ("plugin/src", "engine", "scripts", "tests", "benchmarks")
PY_SUFFIXES = {".py", ".pyi"}
JS_SUFFIXES = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"}
SUFFIXES = JS_SUFFIXES | PY_SUFFIXES
MAX_SOURCE_BYTES = 16_000_000
SUPPRESSION = re.compile(
    r"(?i)(?:noqa\b|ruff:\s*noqa\b|fmt:\s*(?:off|skip)\b|"
    r"(?:eslint|oxlint)-(?:disable|ignore)\b|prettier-ignore\b|"
    r"jscpd:ignore\b|cpd-disable\b|@ts-(?:ignore|nocheck|expect-error)\b|"
    r"(?:type|pyright):\s*ignore\b|isort:\s*(?:skip(?:_file)?|off)\b)"
)
METRIC_PATTERN = {
    "eslint(complexity)": re.compile(r"complexity of (\d+)"),
    "eslint(max-lines-per-function)": re.compile(r"too many lines \((\d+)\)"),
    "C901": re.compile(r"\((\d+) > \d+\)"),
}


def run(
    args: list[str],
    cwd: Path,
    allowed: tuple[int, ...] = (0,),
    *,
    input_text: str | None = None,
) -> str:
    result = subprocess.run(
        args,
        cwd=cwd,
        input=input_text,
        text=True,
        capture_output=True,
        timeout=120,
        check=False,
    )
    if result.returncode not in allowed:
        raise RuntimeError(
            f"{Path(args[0]).name} failed ({result.returncode}): {result.stderr[-2000:]}"
        )
    return result.stdout


def source_files(root: Path) -> dict[str, str]:
    files = {}
    for folder in SOURCE_ROOTS:
        for path in sorted((root / folder).rglob("*")):
            if path.suffix not in SUFFIXES or not path.is_file():
                continue
            if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
                raise ValueError(f"Unsafe source path: {path.relative_to(root)}")
            if path.stat().st_size > MAX_SOURCE_BYTES:
                raise ValueError(f"Source exceeds scanner size limit: {path.relative_to(root)}")
            files[path.relative_to(root).as_posix()] = path.read_bytes().decode("utf-8")
    return files


def line_opcodes(before: str, after: str) -> list[tuple[str, int, int, int, int]]:
    return SequenceMatcher(
        None, before.splitlines(keepends=True), after.splitlines(keepends=True), autojunk=False
    ).get_opcodes()


def edits(before: str, after: str) -> list[tuple[int, int, int, int]]:
    return [(a, b, c, d) for tag, a, b, c, d in line_opcodes(before, after) if tag != "equal"]


def format_debt(raw: str, formatted: str) -> int:
    return sum(max(b - a, d - c) for a, b, c, d in edits(raw, formatted))


def changed_format_lines(before: str, after: str, formatted: str) -> list[int]:
    added = {n for _, _, c, d in edits(before, after) for n in range(c, d)}
    dirty = {n for a, b, _, _ in edits(after, formatted) for n in range(a, max(a + 1, b))}
    return sorted(n + 1 for n in added & dirty)


def size_excess(path: str, source: str) -> int:
    limit = 800 if path.startswith("tests/") else 500
    return max(0, len(source.splitlines()) - limit)


def symbol_sizes(path: str, text: str) -> dict[tuple[str, str], int]:
    if Path(path).suffix not in PY_SUFFIXES:
        return {}
    result = {}

    def visit(node: ast.AST, prefix: str = "") -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                name = f"{prefix}.{child.name}" if prefix else child.name
                kind = "class" if isinstance(child, ast.ClassDef) else "function"
                limit = 500 if kind == "class" else 150
                key = (kind, name)
                result[key] = max(result.get(key, 0), child.end_lineno - child.lineno + 1 - limit)
                visit(child, name)
            else:
                visit(child, prefix)

    visit(ast.parse(text, filename=path))
    return result


def diagnostic_key(
    item: dict, root: Path, sources: dict[str, str]
) -> tuple[tuple[str, str, str, str], int]:
    path = Path(item["filename"])
    if path.is_absolute():
        path = path.relative_to(root)
    filename = path.as_posix()
    code = item["code"]
    message = item["message"]
    metric = METRIC_PATTERN.get(code)
    match = metric.search(message) if metric else None
    if match:
        # Keep symbol and rule identity, compare measured severity independently.
        normalized = message[: match.start(1)] + "N" + message[match.end(1) :]
        return (filename, code, normalized, ""), int(match.group(1))
    row = item.get("location", {}).get("row")
    if row is None:
        row = item["labels"][0]["span"]["line"]
    line = sources[filename].splitlines()[row - 1]
    anchor = " ".join(line.split())
    # Include the dependency path for cycle diagnostics, not only the generic message.
    note = item.get("note", "") if code == "import(no-cycle)" else ""
    return (filename, code, message + note, anchor), 1


def diagnostic_debt(items: list[dict], root: Path, sources: dict[str, str]) -> dict:
    grouped = {}
    for item in items:
        key, value = diagnostic_key(item, root, sources)
        grouped.setdefault(key, []).append(value)
    return {key: sorted(values, reverse=True) for key, values in grouped.items()}


def new_diagnostics(base: dict, head: dict) -> list[str]:
    failures = []
    for key, values in sorted(head.items()):
        prior = base.get(key, [])
        if any(
            value > (prior[index] if index < len(prior) else 0)
            for index, value in enumerate(values)
        ):
            path, code, message, _ = key
            failures.append(f"{path}: new or worse {code}: {message.splitlines()[0]}")
    return failures


def clone_pairs(report: dict) -> Counter:
    return Counter(
        (item["kind"], *sorted((item["firstFile"]["name"], item["secondFile"]["name"])))
        for item in report["duplicates"]
    )


def suppression_lines(path: str, source: str) -> set[int]:
    """Use lexical comments, not strings or regex guesses about comment delimiters."""
    if not SUPPRESSION.search(source):
        return set()
    if Path(path).suffix in PY_SUFFIXES:
        return {
            token.start[0] - 1
            for token in tokenize.generate_tokens(io.StringIO(source).readline)
            if token.type == tokenize.COMMENT
            and any(SUPPRESSION.match(part.lstrip()) for part in token.string.split("#")[1:])
        }
    scanner = Path(__file__).with_name("quality-comments.mjs")
    comments = json.loads(
        run(
            ["node", str(scanner)],
            scanner.parent,
            input_text=json.dumps({"path": path, "source": source}),
        )
    )
    return {
        start + offset
        for start, value in comments
        for offset, line in enumerate(value.splitlines())
        if SUPPRESSION.match(line.lstrip().lstrip("*/").lstrip())
    }


def new_suppression_lines(path: str, before: str, after: str) -> set[int]:
    current = suppression_lines(path, after)
    if not current:
        return set()
    prior = suppression_lines(path, before)
    unchanged = {
        new_start + line - old_start
        for tag, old_start, old_end, new_start, _ in line_opcodes(before, after)
        if tag == "equal"
        for line in prior
        if old_start <= line < old_end
    }
    return current - unchanged


def compare_sources(
    base: dict[str, str],
    head: dict[str, str],
    base_formatted: dict[str, str],
    head_formatted: dict[str, str],
) -> list[str]:
    failures = []
    for path, source in sorted(head.items()):
        before = base.get(path, "")
        if before == source:
            continue
        formatted = head_formatted[path]
        old_formatted = base_formatted.get(path, "")
        if format_debt(source, formatted) > format_debt(before, old_formatted):
            failures.append(f"{path}: formatter debt increased")
        dirty = changed_format_lines(before, source, formatted)
        if dirty:
            failures.append(f"{path}: format changed source lines {dirty[:12]}")
        if size_excess(path, formatted) > size_excess(path, old_formatted):
            failures.append(
                f"{path}: oversized formatted file grew ({len(formatted.splitlines())} lines)"
            )
        old_sizes = symbol_sizes(path, old_formatted)
        for symbol, excess in symbol_sizes(path, formatted).items():
            if excess > old_sizes.get(symbol, 0):
                failures.append(f"{path}: oversized {symbol[0]} {symbol[1]} grew")
        for number in sorted(new_suppression_lines(path, before, source)):
            failures.append(f"{path}:{number + 1}: new inline quality suppression")
    return failures


def read_json(path: Path) -> dict:
    return json.loads(path.read_bytes().decode("utf-8"))


def audit_report(raw: dict[str, str], formatted: dict[str, str], lint: dict, clones: dict) -> dict:
    """Report source coordinates and metrics only; never export clone fragments."""
    sizes = [
        {
            "path": path,
            "raw_lines": len(raw[path].splitlines()),
            "formatted_lines": len(text.splitlines()),
            "excess": size_excess(path, text),
        }
        for path, text in formatted.items()
        if size_excess(path, text)
    ]
    diagnostics = [
        {
            "path": path,
            "rule": rule,
            "message": message.splitlines()[0],
            "severity_values": values,
        }
        for (path, rule, message, _), values in sorted(lint.items())
    ]
    pairs = [
        {
            "kind": item["kind"],
            "first": item["firstFile"],
            "second": item["secondFile"],
            "lines": item["lines"],
            "tokens": item["tokens"],
        }
        for item in clones["duplicates"]
    ]
    return {
        "coordinates": "formatter-normalized source (not working-tree line numbers)",
        "oversized_files": sorted(sizes, key=lambda row: -row["formatted_lines"]),
        "rule_counts": dict(
            sorted(
                Counter(row["rule"] for row in diagnostics for _ in row["severity_values"]).items()
            )
        ),
        "diagnostics": diagnostics,
        "clone_pairs": pairs,
    }
