"""Generate only the authored, held-out UTF-8 CSV subset; never extract."""

import argparse
from pathlib import Path

from benchmarks.multiformat.generate_text_diagram import (
    canonical_json,
    manifest,
    materialize,
)

ROOT = Path(__file__).resolve().parent


def csv_fixtures() -> dict[str, bytes]:
    return {
        "c01.csv": '\ufeffKey,Value\r\nСЛОЙ-701,"CSV-701, ""quoted""\r\ncontinued"\r\n'.encode(),
        "c02.csv": b"Key,Value,Other\rA,,CSV-702\r\rB,CSV-703,\r",
        "c03.csv": 'ID;Value\nПРАВИЛО-704;"=SUM(70,4)"\n'.encode(),
        "c04.csv": 'ID;Value\r\nДАННЫЕ-705;"CSV-705; ""literal"""\r\n'.encode(),
        "c05.csv": "ID\tValue\nСВЯЗЬ-706\tCSV-706\n".encode(),
        "c06.csv": 'ID\tValue\tTail\r\nA\t\tCSV-707 🧩\r\n\r\nB\t"CSV-708"\t\r\n'.encode(),
        "c07.csv": 'Label\n"CSV-709, СТРОКА-709"\n'.encode(),
        "c08.csv": b'\r\n"CSV-710"\r\n\r\n',
        "n01.csv": b"a,b;c\n1,2;3\n",
        "n02.csv": b"a,b\n1,2,3\n",
        "n03.csv": b'a,b\n1,"unclosed',
        "n04.csv": b"a,b\n1,\x00bad\n",
        "n05.csv": b"x\n" * 8193,
        "n06.csv": b"a," * 256 + b"b\n",
        "e01.csv": b"",
    }


def frozen_csv_manifest(sources: dict[str, bytes], oracle: bytes) -> dict:
    return {**manifest(sources, oracle), "schema": "oks-06g1b-csv-utf8-v1"}


def verified_csv_fixtures() -> dict[str, bytes]:
    sources = csv_fixtures()
    expected = frozen_csv_manifest(sources, (ROOT / "oracle-csv-utf8.json").read_bytes())
    if canonical_json(expected) != (ROOT / "manifest-csv-utf8.json").read_bytes():
        raise ValueError("CSV fixture/oracle mismatch")
    return sources


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    materialize(parser.parse_args().output, verified_csv_fixtures())


if __name__ == "__main__":
    main()
