"""Generate inert P1 document fixtures; independent of candidate extractors."""

from argparse import ArgumentParser
from hashlib import sha256
from importlib.metadata import version
from io import BytesIO
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.pdfencrypt import StandardEncryption
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

ROOT = Path(__file__).resolve().parent
FONT = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
FONT_HASH = "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280"
VERSIONS = {"reportlab": "5.1.0", "Pillow": "13.0.0"}


def docx_bytes(external=False, second=False):
    # Authored minimal OOXML package: no inherited templates, media or metadata.
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    rel = "http://schemas.openxmlformats.org/package/2006/relationships"
    ct = "http://schemas.openxmlformats.org/package/2006/content-types"
    mime = "application/vnd.openxmlformats-officedocument.wordprocessingml."

    def paragraph(text, style="", extra=""):
        props = (f'<w:pStyle w:val="{style}"/>' if style else "") + extra
        return f"<w:p><w:pPr>{props}</w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"

    def relationship(id_, kind, target, external=False):
        mode = ' TargetMode="External"' if external else ""
        return f'<Relationship Id="{id_}" Type="{r}/{kind}" Target="{target}"{mode}/>'

    def relationships(items):
        return f'<Relationships xmlns="{rel}">{"".join(items)}</Relationships>'

    parts = {
        "document": "document.main",
        "styles": "styles",
        "numbering": "numbering",
        "header1": "header",
        "footer1": "footer",
    }
    types = "".join(
        f'<Override PartName="/word/{name}.xml" ContentType="{mime}{kind}+xml"/>'
        for name, kind in parts.items()
    )
    table_rows = (
        [("Control", "State"), ("Scope", "Ready"), ("ROW-469", "Local")]
        if second
        else [("Item", "Evidence"), ("Archive", "CELL-446")]
    )
    rows = "".join(
        "<w:tr>" + "".join(f"<w:tc>{paragraph(cell)}</w:tc>" for cell in row) + "</w:tr>"
        for row in table_rows
    )
    body = paragraph("CIRCUIT-440", "Heading1") + paragraph("DOC-444: Local content search.")
    body += paragraph(
        "АРХИВ-445: Доказательная навигация.",
        "ListBullet",
        '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
    )
    table = (
        '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/></w:tblGrid>'
        + rows
        + "</w:tbl>"
    )
    if second:
        body = paragraph("POLICY-467", "Heading1") + paragraph("МОДУЛЬ-468: Локальная обработка.")
        body += table + paragraph(
            "LIST-470: Verify version.",
            "ListBullet",
            '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
        )
    else:
        body += table
    body += '<w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:footerReference w:type="default" r:id="rId4"/></w:sectPr>'
    doc_rels = [
        relationship("rId1", "styles", "styles.xml"),
        relationship("rId2", "numbering", "numbering.xml"),
        relationship("rId3", "header", "header1.xml"),
        relationship("rId4", "footer", "footer1.xml"),
    ]
    if external:
        doc_rels.append(
            relationship("rId5", "hyperlink", "https://example.invalid/inert-fixture", True)
        )
    files = {
        "[Content_Types].xml": f'<Types xmlns="{ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>{types}</Types>',
        "_rels/.rels": relationships([relationship("rId1", "officeDocument", "word/document.xml")]),
        "word/_rels/document.xml.rels": relationships(doc_rels),
        "word/document.xml": f'<w:document xmlns:w="{w}" xmlns:r="{r}"><w:body>{body}</w:body></w:document>',
        "word/styles.xml": f'<w:styles xmlns:w="{w}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/></w:style></w:styles>',
        "word/numbering.xml": f'<w:numbering xmlns:w="{w}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
        "word/header1.xml": f'<w:hdr xmlns:w="{w}">{paragraph("HDR-471" if second else "HEADER-448")}</w:hdr>',
        "word/footer1.xml": f'<w:ftr xmlns:w="{w}">{paragraph("FTR-472" if second else "FOOTER-449")}</w:ftr>',
    }
    output = BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as target:
        for name, data in sorted(files.items()):
            entry = ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            entry.compress_type = ZIP_DEFLATED
            target.writestr(entry, data.encode("utf-8"))
    return output.getvalue()


def pdf_bytes(kind):
    output = BytesIO()
    encryption = (
        StandardEncryption("synthetic-fixture-only", strength=128) if kind == "encrypted" else None
    )
    canvas = Canvas(output, pagesize=(595, 842), invariant=1, pageCompression=1, encrypt=encryption)
    if kind == "text":
        canvas.setFont("FixtureSans", 15)
        canvas.drawString(40, 750, "CIRCUIT-440")
        canvas.drawString(40, 710, "PDF-441: Verified evidence.")
        canvas.showPage()
        canvas.setFont("FixtureSans", 15)
        canvas.drawString(40, 750, "АРХИВ-442: Проверка источника.")
        canvas.drawString(40, 710, "PDF-443: Second page.")
    elif kind == "text-second":
        canvas.setFont("FixtureSans", 14)
        canvas.drawString(55, 745, "GATE-463: Release controls.")
        canvas.drawString(55, 695, "CACHE-464: Local evidence.")
        canvas.showPage()
        canvas.setFont("FixtureSans", 14)
        canvas.drawString(55, 745, "СЛОЙ-465: Версии документов.")
        canvas.drawString(55, 695, "SCOPE-466: Authorized material.")
    elif kind in ("scan", "scan-second"):
        second = kind == "scan-second"
        image = Image.new("L", (1400, 450 if second else 350), 255)
        draw = ImageDraw.Draw(image)
        font = ImageFont.truetype(str(FONT), 50 if second else 58)
        if second:
            draw.text((35, 35), "INDEX-473: Local retrieval", fill=0, font=font)
            draw.text((35, 165), "КОНТУР-474: Поиск текста", fill=0, font=font)
            draw.text((35, 295), "SEAL-475: Current version", fill=0, font=font)
        else:
            draw.text((40, 40), "SCAN-451: Source verification", fill=0, font=font)
            draw.text((40, 170), "СКАН-452: Проверка архива", fill=0, font=font)
        jpeg = BytesIO()
        image.save(jpeg, "JPEG", quality=65, optimize=True)
        jpeg.seek(0)
        canvas.drawImage(ImageReader(jpeg), 20, 600, 555, 178 if second else 139)
    elif kind == "encrypted":
        canvas.drawString(40, 750, "LOCKED-SYNTHETIC")
    elif kind != "blank":
        raise ValueError("unknown fixture kind")
    canvas.showPage()
    canvas.save()
    return output.getvalue()


def fixtures():
    if sha256(FONT.read_bytes()).hexdigest() != FONT_HASH:
        raise ValueError("fixture font mismatch")
    if any(version(name) != expected for name, expected in VERSIONS.items()):
        raise ValueError("fixture generator dependency version mismatch")
    pdfmetrics.registerFont(TTFont("FixtureSans", str(FONT)))
    document = docx_bytes()
    return {
        "m11.md": "# Synthetic note\n\nCIRCUIT-440 NOTE-447: Evidence.\n".encode(),
        "b11.pdf": pdf_bytes("text"),
        "b12.docx": document,
        "b13.pdf": pdf_bytes("scan"),
        "m12.md": "# Local release notes\n\nNOTE-461: Version seal.\n\nСВЯЗЬ-462: Связанный документ.\n".encode(),
        "b14.pdf": pdf_bytes("text-second"),
        "b15.docx": docx_bytes(second=True),
        "b16.pdf": pdf_bytes("scan-second"),
        "n11.pdf": pdf_bytes("encrypted"),
        "n12.pdf": document,
        "n13.docx": document[:100],
        "n14.docx": docx_bytes(external=True),
        "n15.pdf": pdf_bytes("blank"),
    }


def materialize(output, sources):
    output.mkdir(parents=False, exist_ok=False)
    for name, data in sorted(sources.items()):
        if len(data) > 65536:
            raise ValueError("historical fixture byte bound exceeded")
        (output / name).write_bytes(data)


def manifest(sources):
    oracle = (ROOT / "oracle-p1-documents.json").read_bytes()
    return {
        "version": 1,
        "generatorDependencies": VERSIONS,
        "fontSha256": FONT_HASH,
        "fontProvenance": "P1-FONT-NOTICE.md",
        "oracleSha256": sha256(oracle).hexdigest(),
        "historicalManifestSha256": sha256(
            (ROOT.parent / "extraction" / "manifest.json").read_bytes()
        ).hexdigest(),
        "sources": {
            name: {"sha256": sha256(data).hexdigest(), "bytes": len(data)}
            for name, data in sorted(sources.items())
        },
    }


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    sources = fixtures()
    materialize(args.output, sources)
    print(json.dumps(manifest(sources), indent=2, sort_keys=True))
