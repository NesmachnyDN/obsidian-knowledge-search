"""Pure P1 selection-oracle scoring; no adapter invocation or index mutation."""

from collections import defaultdict
from math import isfinite
from statistics import median
import re
import unicodedata

from benchmarks.extraction.run import distance
from engine.lexical import searchable_blocks

KIND = {
    "heading": "heading",
    "paragraph": "paragraph",
    "list": "list_item",
    "header": "page_header",
    "footer": "page_footer",
    "table-cell": "table_row",
}


def occurrence(query, text):
    return re.search(r"(?<![\w-])" + re.escape(query) + r"(?![\w-])", text) is not None


def nfc_spaces(text):
    return " ".join(unicodedata.normalize("NFC", text).split())


def score_document(doc, row, digest, all_queries, original_bytes=None):
    """Check current canonical evidence against authored source-local judgments.

    DOCX ordinals are inferred only from the ordered, distinct native body item
    references and are compared to independently authored original positions.
    A missing native item or location is a failed judgment, not a fabricated span.
    """
    identity = doc.path == row["source"] and doc.digest == digest
    blocks = searchable_blocks(doc)
    coherent = all(
        b.path == doc.path and b.digest == digest and b.order == i for i, b in enumerate(doc.blocks)
    )
    body_order = list(
        dict.fromkeys(
            b.native.item_ref for b in blocks if b.native and b.native.content_layer == "body"
        )
    )
    seen = defaultdict(list)
    for query in all_queries:
        for b in blocks:
            if occurrence(query, b.text) or any(occurrence(query, c.text) for c in b.cells):
                seen[query].append(b)
    expected = {h["query"] for h in row.get("judgments", [])}
    unexpected = sorted(set(seen) - expected)

    def locator_matches(hit, block):
        fmt = row["format"]
        if fmt == "markdown":
            span = block.span
            return bool(
                span
                and block.native is None
                and original_bytes is not None
                and 0 <= span.start < span.end <= len(original_bytes)
                and original_bytes[span.start : span.end] == block.text.encode("utf-8")
                and span.line_start == span.line_end == hit["line"]
                and original_bytes[: span.start].count(b"\n") + 1 == hit["line"]
                and occurrence(hit["query"], block.text)
            )
        native = block.native
        if not native or not native.item_ref or block.span is not None:
            return False
        if fmt.startswith("pdf"):
            if not any(loc.page == hit["page"] for loc in native.locations):
                return False
            if fmt == "pdf-scan" and not native.representation.startswith("ocr-"):
                return False
            return occurrence(hit["query"], block.text)
        if block.kind != KIND[hit["kind"]]:
            return False
        if "bodyOrdinal" in hit and (
            native.content_layer != "body"
            or native.item_ref not in body_order
            or body_order.index(native.item_ref) + 1 != hit["bodyOrdinal"]
        ):
            return False
        if hit["kind"] == "table-cell":
            r, c = hit["row"] - 1, hit["column"] - 1
            return any(
                cell.native
                and cell.span is None
                and cell.native.item_ref == native.item_ref
                and cell.native.row_range
                and cell.native.col_range
                and cell.native.row_range[0] <= r < cell.native.row_range[1]
                and cell.native.col_range[0] <= c < cell.native.col_range[1]
                and occurrence(hit["query"], cell.text)
                for cell in block.cells
            )
        return occurrence(hit["query"], block.text)

    judgments = {
        h["query"]: any(locator_matches(h, b) for b in seen[h["query"]])
        for h in row.get("judgments", [])
    }
    # An expected token absent from the source's searchable blocks must not
    # appear as a hit merely because the oracle knows its spelling.
    found = sorted(q for q, candidates in seen.items() if candidates)
    if "expected" in row:
        allowed = {
            "failed-or-unavailable": {"failed", "unsupported"},
            "failed-or-unsupported": {"failed", "unsupported"},
            "empty-or-partial": {"empty", "partial"},
        }[row["expected"]]
        outcome_ok = doc.status in allowed and not any(b.text.strip() for b in blocks)
    else:
        outcome_ok = doc.status in ("ok", "partial") and all(judgments.values())
        if row["format"].startswith("pdf"):
            outcome_ok = outcome_ok and doc.page_count == row["pageCount"]
    result = {
        "source": row["source"],
        "sourceDigest": doc.digest,
        "status": doc.status,
        "identity": identity,
        "coherent": coherent,
        "judgments": judgments,
        "found": found,
        "unexpected": unexpected,
        "diagnostics": list(doc.diagnostics),
    }
    if row.get("format") == "pdf-scan":
        wanted = nfc_spaces(" ".join(line["text"] for line in row["scan"]["lines"]))
        actual = nfc_spaces(" ".join(block.text for block in blocks))
        cer = distance(wanted, actual) / len(wanted)
        wer = distance(wanted.split(), actual.split()) / len(wanted.split())
        result["ocr"] = {"cer": cer, "wer": wer}
        outcome_ok = outcome_ok and cer <= 0.05 and wer <= 0.10
    reported = doc.status != "partial" or bool(doc.diagnostics)
    result["pass"] = identity and coherent and outcome_ok and reported and not unexpected
    return result


def summarize_trials(samples, source, digest, profile):
    """Summarize exactly five recorded trials for one fixed case.

    Preserve the raw measurements. This checks coverage and identity, not
    independent process admission or benchmark authenticity. Those remain
    mandatory evidence from the supervised experiment.
    """
    if len(samples) != 5:
        raise ValueError("exactly five trials required")
    ordered = sorted(samples, key=lambda row: row["trial"])
    if [row["trial"] for row in ordered] != list(range(1, 6)):
        raise ValueError("duplicate or missing trial")
    if any(
        (row["source"], row["sourceDigest"], row["profile"]) != (source, digest, profile)
        for row in ordered
    ):
        raise ValueError("incompatible trial identity")
    metrics = (
        "seconds",
        "processCpuSeconds",
        "chargedPeakBytes",
        "processPeakRssKib",
        "childPeakRssKib",
    )
    summary = {}
    for key in metrics:
        values = [row[key] for row in ordered]
        if any(
            type(value) not in (int, float) or not isfinite(value) or value < 0 for value in values
        ):
            raise ValueError("invalid measurement: " + key)
        summary[key] = {"median": median(values), "max": max(values)}
    if any(type(row["pass"]) is not bool for row in ordered):
        raise ValueError("invalid trial verdict")
    return {
        "source": source,
        "sourceDigest": digest,
        "profile": profile,
        "trials": ordered,
        "metrics": summary,
        "pass": all(row["pass"] for row in ordered),
    }
