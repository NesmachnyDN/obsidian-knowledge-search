"""Pure profile identifiers; no parser or runtime initialization at import time."""

PRACTICAL_PROFILES = {
    "oks-xlsx-native-v1": "xlsx",
    "oks-pptx-native-v1": "pptx",
    "oks-archimate-xml-v1": "archimate",
    "oks-csv-native-v1": "csv",
    "oks-txt-native-v1": "txt",
}
EXTRACTION_PROFILES = {
    "docling-docx-2.151.1": "docx",
    "docling-native-pdf-2.151.1": "pdf",
    **PRACTICAL_PROFILES,
}
