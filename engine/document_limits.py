"""Finite source admission limits for the source-only document profiles."""

from __future__ import annotations

from engine.document_profiles import EXTRACTION_PROFILES

MIB = 1024 * 1024
MARKDOWN_SOURCE_BYTES = 2 * MIB
PROFILE_SOURCE_BYTES = {
    "docling-native-pdf-2.151.1": 64 * MIB,
    "docling-docx-2.151.1": 16 * MIB,
    "oks-xlsx-native-v1": 4 * MIB,
    "oks-pptx-native-v1": 64 * MIB,
    "oks-archimate-xml-v1": 4 * MIB,
    "oks-csv-native-v1": 4 * MIB,
    "oks-txt-native-v1": 4 * MIB,
}
SCOPED_READER_HARD_MAX = max(PROFILE_SOURCE_BYTES.values())


def source_bytes(profile: str) -> int:
    """Return the selected profile's caller-owned descriptor read bound."""
    if profile not in EXTRACTION_PROFILES or profile not in PROFILE_SOURCE_BYTES:
        raise ValueError("unsupported extraction profile")
    return PROFILE_SOURCE_BYTES[profile]
