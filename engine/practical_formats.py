"""Bounded local-only source adapters for P1.3b; one canonical evidence route."""

import csv
from collections.abc import Callable
from xml.etree import ElementTree as ET
from zipfile import BadZipFile

from engine.document import ParsedDocument
from engine.document_limits import source_bytes
from engine.document_profiles import PRACTICAL_PROFILES
from engine.practical_archimate import archimate
from engine.practical_common import Evidence, FormatError
from engine.practical_pptx import pptx
from engine.practical_text import csv_text, plain_text
from engine.practical_xlsx import xlsx

Adapter = Callable[[bytes, Evidence], None]
ADAPTERS: dict[str, Adapter] = {
    "oks-xlsx-native-v1": xlsx,
    "oks-pptx-native-v1": pptx,
    "oks-archimate-xml-v1": archimate,
    "oks-csv-native-v1": csv_text,
    "oks-txt-native-v1": plain_text,
}


def extract(data: bytes, path: str, digest: str, profile: str) -> ParsedDocument:
    route = ADAPTERS.get(profile)
    if route is None or not path.lower().endswith("." + PRACTICAL_PROFILES[profile]):
        return ParsedDocument(
            path,
            digest,
            "unsupported",
            (),
            ("format-profile-mismatch",),
            extraction_profile=profile,
        )
    evidence = Evidence(path, digest)
    try:
        if type(data) is not bytes or len(data) > source_bytes(profile):
            raise FormatError("input bound")
        route(data, evidence)
    except (
        ValueError,
        ET.ParseError,
        BadZipFile,
        csv.Error,
        KeyError,
        OSError,
        RuntimeError,
        NotImplementedError,
        OverflowError,
    ) as error:
        return ParsedDocument(
            path,
            digest,
            "failed",
            (),
            ("extraction-error:" + type(error).__name__,),
            extraction_profile=profile,
        )
    status = "partial" if evidence.diagnostics else "ok" if evidence.blocks else "empty"
    return ParsedDocument(
        path,
        digest,
        status,
        tuple(evidence.blocks),
        tuple(sorted(evidence.diagnostics)),
        extraction_profile=profile,
    )
