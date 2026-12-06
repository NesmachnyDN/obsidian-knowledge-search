"""Generate authored encoding cases only; no candidate extraction or declaration authority."""

from pathlib import Path

from benchmarks.multiformat.generate_text_diagram import (
    materialize_fixture_cli,
    verify_frozen_fixture_set,
)

ROOT = Path(__file__).resolve().parent


def text_encoding_fixtures() -> dict[str, bytes]:
    return {
        "enc01.txt": "\ufeffENC-TXT-901 СХЕМА\r\n\r\nENC-TXT-902 🧩\rtail\n".encode(),
        "enc02.txt": b"ENC-PAGE-903\f\fENC-PAGE-904\r\nENC-PAGE-905\n",
        "enc03.txt": "ENC-LEGACY-906 СВЯЗЬ\r\nControl\n".encode("cp1251"),
        "enc04.txt": "ENC-SYMBOL-907 © €\n".encode("cp1251"),
        "enc05.txt": b"ENC-AMB-908 \xc2\xa9\n",
        "enc06.txt": b"ENC-UNDEFINED-910 \x98\n",
        "enc07.txt": b"ENC-CONTROL-911 \x00\n",
        "enc08.txt": ("ENC-FIRST-909 " + "А" * 32760 + "ZБ ENC-LAST-909\n").encode("cp1251"),
        "enc09.txt": b"ENC-ROWS-912\n" + b"x\n" * 8192,
        "enc10.txt": b"",
        "enc11.txt": b"\xef\xbb\xbfENC-TRUNC-913 \xe2\x82",
        "enc12.txt": "ENC-LITERAL-914 �\n".encode(),
        "enc13.txt": b"ENC-MAX-915 " + b"x" * 65524,
        "enc01.csv": 'Key;Value\r\nENC-CSV-916;"СХЕМА; ©"\r\n\r\nENC-CSV-917;€\r\n'.encode(
            "cp1251"
        ),
        "enc02.csv": b"Key,Value\nA,ENC-ASCII-918\n",
        "enc03.csv": b"Key\tValue\nENC-AMB-919\t\xc2\xa9\n",
        "enc04.csv": b"Key,Value\nENC-UNDEFINED-920,\x98\n",
        "enc05.csv": "\ufeffKey,Value\nENC-BOM-921,СХЕМА\n".encode(),
        "enc06.csv": b"Key,Value\nENC-CONTROL-922,\x00\n",
        "enc07.csv": 'Key;Value\nENC-QUOTE-923;"СХЕМА'.encode("cp1251"),
        "enc08.csv": ("ENC-FIELD-924," + "А" * 32769 + "\n").encode("cp1251"),
    }


def verified_encoding_fixtures() -> dict[str, bytes]:
    return verify_frozen_fixture_set(
        ROOT, "text-encoding", "oks-06g1b-text-encoding-v1", text_encoding_fixtures()
    )


if __name__ == "__main__":
    materialize_fixture_cli(verified_encoding_fixtures(), __doc__)
