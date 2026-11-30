"""Read-only preflight of the previously reviewed local extraction environment.

This verifies installed metadata/RECORD consistency and historical pins. It
is not independent package provenance or a current vulnerability assessment.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import importlib.metadata as metadata
import json
from pathlib import Path
import platform
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1] / 'extraction'
MAX_FILES = 100_000
MAX_BYTES = 2 * 1024**3


def name(value):
    return re.sub(r'[-_.]+', '-', value).lower()


def file_digest(path, algorithm='sha256'):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, algorithm).digest()


def verify_runtime(tessdata):
    if (sys.platform, platform.machine(), platform.python_version()) != ('linux', 'x86_64', '3.12.3'):
        raise ValueError('historical runtime platform mismatch')
    lock = ROOT / 'requirements-full-cpu-linux-py312.txt'
    inventory = json.loads((ROOT / 'full-cpu-installed-inventory.json').read_text())
    lock_digest = file_digest(lock).hex()
    if inventory['lock_sha256'] != lock_digest:
        raise ValueError('historical lock inventory mismatch')
    pins = {name(k): v for k,v in re.findall(r'^([A-Za-z0-9._-]+)==([^\s]+)', lock.read_text(), re.M)}
    historical = {name(r['package']): r['version'] for r in inventory['installed_distributions']}
    installed = list(metadata.distributions())
    current = {name(d.metadata['Name']): d for d in installed}
    if len(installed) != len(current) or pins != historical or pins != {k:d.version for k,d in current.items()}:
        raise ValueError('installed closure drift')
    record_digest = hashlib.sha256()
    records, byte_count = 0, 0
    for package, dist in sorted(current.items()):
        record = dist.read_text('RECORD')
        if record is None or dist.files is None:
            raise ValueError('missing installed RECORD')
        record_digest.update(package.encode()+b'\0'+dist.version.encode()+b'\0'+record.encode()+b'\0')
        for entry in dist.files:
            if entry.hash is None:
                continue
            path = Path(dist.locate_file(entry))
            if not path.is_file() or entry.hash.mode != 'sha256':
                raise ValueError('unverified installed file')
            size = path.stat().st_size
            records += 1
            byte_count += size
            if records > MAX_FILES or byte_count > MAX_BYTES:
                raise ValueError('runtime integrity scan bound')
            value = base64.urlsafe_b64encode(file_digest(path)).decode().rstrip('=')
            if value != entry.hash.value or (entry.size is not None and size != entry.size):
                raise ValueError('installed file integrity mismatch')
    if not tessdata.is_absolute() or not tessdata.is_dir():
        raise ValueError('explicit local OCR assets required')
    readme = (ROOT / 'README.md').read_text()
    ocr_assets = {}
    for language in ('eng', 'rus'):
        matches = re.findall(r'^- '+language+r': `([a-f0-9]{64})`', readme, re.M)
        asset = tessdata / (language+'.traineddata')
        if len(matches) != 1 or asset.is_symlink() or not asset.is_file() or asset.stat().st_size > 32*1024**2:
            raise ValueError('unverified OCR asset')
        digest = file_digest(asset).hex()
        if digest != matches[0]:
            raise ValueError('OCR asset drift')
        ocr_assets[language] = digest
    version = subprocess.check_output(['/usr/bin/tesseract','--version'], text=True, timeout=5).splitlines()[0]
    if version != 'tesseract 5.3.4':
        raise ValueError('OCR runtime drift')
    return {'version': 1, 'python': platform.python_version(), 'platform': 'Linux x86_64',
            'lockDigest': lock_digest, 'recordDigest': record_digest.hexdigest(),
            'distributionCount': len(installed), 'hashedFileCount': records,
            'verifiedBytes': byte_count, 'ocrVersion': version, 'ocrAssets': ocr_assets,
            'historicalLicenseInventoryDigest': file_digest(ROOT/'full-cpu-installed-inventory.json').hex(),
            'historicalWheelPreflightDigest': file_digest(ROOT/'full-cpu-wheel-preflight.json').hex(),
            'currentVulnerabilityAssessment': 'not-performed'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tessdata', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(verify_runtime(args.tessdata), sort_keys=True))
