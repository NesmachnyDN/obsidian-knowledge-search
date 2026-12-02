"""Read-only preflight of the previously reviewed local extraction environment.

This verifies installed metadata/RECORD consistency and historical pins. It
is not independent package provenance or a current vulnerability assessment.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from engine.runtime_identity import ROOT, file_digest, verify_native_runtime


def verify_runtime(tessdata):
    native = verify_native_runtime()
    if not tessdata.is_absolute() or not tessdata.is_dir():
        raise ValueError("explicit local OCR assets required")
    readme = (ROOT / "README.md").read_text()
    ocr_assets = {}
    for language in ("eng", "rus"):
        matches = re.findall(r"^- " + language + r": `([a-f0-9]{64})`", readme, re.M)
        asset = tessdata / (language + ".traineddata")
        if (
            len(matches) != 1
            or asset.is_symlink()
            or not asset.is_file()
            or asset.stat().st_size > 32 * 1024**2
        ):
            raise ValueError("unverified OCR asset")
        digest = file_digest(asset).hex()
        if digest != matches[0]:
            raise ValueError("OCR asset drift")
        ocr_assets[language] = digest
    version = subprocess.check_output(
        ["/usr/bin/tesseract", "--version"], text=True, timeout=5
    ).splitlines()[0]
    if version != "tesseract 5.3.4":
        raise ValueError("OCR runtime drift")
    return {**native, "ocrVersion": version, "ocrAssets": ocr_assets}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tessdata", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(verify_runtime(args.tessdata), sort_keys=True))
