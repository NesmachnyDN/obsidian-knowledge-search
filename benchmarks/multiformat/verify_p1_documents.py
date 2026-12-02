"""Fixture integrity only: inspect authored PDF pages and embedded scan images.

Not a candidate extraction benchmark or a runtime acceptance test.
Run explicitly in the existing pinned synthetic fixture environment.
"""

from hashlib import sha256
from importlib.metadata import version
from io import BytesIO
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader

ROOT = Path(__file__).resolve().parent
FONT = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")


def verify():
    manifest = json.loads((ROOT / "manifest-p1-documents.json").read_bytes())
    raw_oracle = (ROOT / "oracle-p1-documents.json").read_bytes()
    if sha256(raw_oracle).hexdigest() != manifest["oracleSha256"]:
        raise ValueError("oracle drift")
    if (
        version("pypdf") != "7.1.1"
        or version("Pillow") != manifest["generatorDependencies"]["Pillow"]
    ):
        raise ValueError("fixture verification dependency drift")
    if sha256(FONT.read_bytes()).hexdigest() != manifest["fontSha256"]:
        raise ValueError("fixture verification font drift")
    oracle = json.loads(raw_oracle)

    def reader(name):
        data = (ROOT / "fixtures-p1-documents" / name).read_bytes()
        if manifest["sources"][name] != {"sha256": sha256(data).hexdigest(), "bytes": len(data)}:
            raise ValueError("fixture drift: " + name)
        return PdfReader(BytesIO(data), strict=True)

    def require(condition, reason):
        if not condition:
            raise ValueError(reason)

    counts = {"textPages": 0, "scanImages": 0, "blankPages": 0, "encrypted": 0}
    for row in oracle["positive"]:
        if row["format"] not in ("pdf", "pdf-scan"):
            continue
        pdf = reader(row["source"])
        require(
            not pdf.is_encrypted and len(pdf.pages) == row["pageCount"], "page count/encryption"
        )
        if row["format"] == "pdf":
            for page, lines in zip(pdf.pages, row["pageTexts"], strict=True):
                actual = [line.strip() for line in page.extract_text().splitlines() if line.strip()]
                require(actual == lines, "authored text/page mismatch: " + row["source"])
                require(not page.images, "unexpected text PDF image")
                counts["textPages"] += 1
        else:
            scan = row["scan"]
            page = pdf.pages[0]
            require(
                not page.extract_text().strip() and len(page.images) == 1, "scan must be image-only"
            )
            with Image.new("L", tuple(scan["size"]), 255) as expected:
                draw = ImageDraw.Draw(expected)
                font = ImageFont.truetype(str(FONT), scan["fontSize"])
                for line in scan["lines"]:
                    draw.text(tuple(line["position"]), line["text"], fill=0, font=font)
                with BytesIO() as jpeg:
                    expected.save(jpeg, "JPEG", quality=scan["jpegQuality"], optimize=True)
                    objects = page["/Resources"]["/XObject"]
                    require(len(objects) == 1, "scan XObject count")
                    name, reference = next(iter(objects.items()))
                    image = reference.get_object()
                    require(image["/Subtype"] == "/Image", "scan image subtype")
                    require([image["/Width"], image["/Height"]] == scan["size"], "scan dimensions")
                    draws = [
                        operands
                        for operands, operator in page.get_contents().operations
                        if operator == b"Do"
                    ]
                    require(draws == [[name]], "scan image placement")
                    # Decode the transport filter, not pypdf's re-encoded image export.
                    require(
                        image.get_data() == jpeg.getvalue(),
                        "authored scan bytes mismatch: " + row["source"],
                    )
            counts["scanImages"] += 1
    blank = reader("n15.pdf")
    require(not blank.is_encrypted and len(blank.pages) == 1, "blank page count")
    require(
        not blank.pages[0].extract_text().strip() and not blank.pages[0].images, "blank content"
    )
    require(
        not any(
            operator in (b"Do", b"Tj", b"TJ", b"'", b'"')
            for _, operator in blank.pages[0].get_contents().operations
        ),
        "blank drawing/text operators",
    )
    counts["blankPages"] += 1
    require(reader("n11.pdf").is_encrypted, "encrypted negative fixture")
    counts["encrypted"] += 1
    return counts


if __name__ == "__main__":
    print(json.dumps(verify(), sort_keys=True))
