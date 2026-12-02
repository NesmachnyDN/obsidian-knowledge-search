"""Deterministic bounded text and CSV adapters; no spreadsheet interpretation."""

import csv
from io import StringIO
import re

from engine.practical_common import Evidence, FormatError, MAX_COLUMNS, MAX_FIELD, MAX_ROWS


def decode_text(data: bytes, *, allow_form_feed: bool = False) -> str:
    if data.startswith(b"\xef\xbb\xbf"):
        text = data[3:].decode("utf-8")
    else:
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            # Conservative explicit legacy coverage: Cyrillic-bearing CP1251.
            # Unsupported or ambiguous byte sequences are refused, not repaired.
            text = data.decode("cp1251")
            if not re.search("[А-Яа-яЁё]{2,}", text):
                raise FormatError("ambiguous legacy encoding")
    allowed = "\t\r\n\f" if allow_form_feed else "\t\r\n"
    if any(ord(char) < 32 and char not in allowed for char in text):
        raise FormatError("unsupported text control character")
    return text


def _rows(text: str, delimiter: str) -> list[list[str]]:
    rows = []
    for row in csv.reader(StringIO(text, newline=""), delimiter=delimiter, strict=True):
        if (
            len(rows) >= MAX_ROWS
            or len(row) > MAX_COLUMNS
            or any(len(value.encode("utf-8")) > MAX_FIELD for value in row)
        ):
            raise FormatError("CSV structure bound")
        rows.append(row)
    return rows


def csv_text(data: bytes, evidence: Evidence) -> None:
    text = decode_text(data)
    candidates = []
    saw_multicolumn = False
    all_parsed = True
    for separator in (",", ";", "\t"):
        try:
            rows = _rows(text, separator)
        except (csv.Error, FormatError):
            all_parsed = False
            continue
        widths = {len(row) for row in rows if row}
        saw_multicolumn |= any(width > 1 for width in widths)
        if len(widths) == 1:
            candidates.append((next(iter(widths)), rows))
        elif not widths:
            candidates.append((0, rows))
    multi = [rows for width, rows in candidates if width > 1]
    if len(multi) == 1:
        rows = multi[0]
    elif (
        not multi
        and not saw_multicolumn
        and all_parsed
        and candidates
        and all(rows == candidates[0][1] for _, rows in candidates)
    ):
        # A genuinely single-column file is dialect-independent.
        rows = candidates[0][1]
    else:
        raise FormatError("ambiguous or malformed CSV dialect")
    for row_number, values in enumerate(rows, 1):
        for column, value in enumerate(values, 1):
            evidence.add("cell", value, f"row:{row_number}:col:{column}", row=row_number)


def _bounded_chunks(text: str):
    raw = text.encode("utf-8")
    offset = 0
    while offset < len(raw):
        end = min(len(raw), offset + MAX_FIELD)
        while end < len(raw) and (raw[end] & 0xC0) == 0x80:
            end -= 1
        if end <= offset:
            raise FormatError("text chunk boundary")
        yield raw[offset:end].decode("utf-8")
        offset = end


def plain_text(data: bytes, evidence: Evidence) -> None:
    # Preserve physical line numbers across blank lines, CRLF and CR. Long
    # physical lines are losslessly chunked so search does not truncate them.
    text = decode_text(data, allow_form_feed=True)
    if "\f" in text:
        evidence.partial("form-feed-page-break")
    lines = re.split(r"\r\n|\n|\r", text)
    if lines and not lines[-1]:
        lines.pop()
    if len(lines) > MAX_ROWS:
        raise FormatError("text line bound")
    for line_number, line in enumerate(lines, 1):
        segments = line.split("\f")
        for segment_number, segment in enumerate(segments, 1):
            chunks = (
                list(_bounded_chunks(segment))
                if len(segment.encode("utf-8")) > MAX_FIELD
                else [segment]
            )
            for chunk_number, chunk in enumerate(chunks, 1):
                ref = f"line:{line_number}"
                if len(segments) > 1:
                    ref += f"/page-segment:{segment_number}"
                if len(chunks) > 1:
                    ref += f"/chunk:{chunk_number}"
                evidence.add("line", chunk, ref, row=line_number)
