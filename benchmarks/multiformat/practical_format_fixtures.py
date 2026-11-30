"""Deterministic synthetic P1.3b documents; authored independently of parser code."""
from io import BytesIO
from pathlib import Path
from sys import argv
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
PRES = 'http://schemas.openxmlformats.org/presentationml/2006/main'
DRAW = 'http://schemas.openxmlformats.org/drawingml/2006/main'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'
CTYPE = 'http://schemas.openxmlformats.org/package/2006/content-types'
BASE = 'application/vnd.openxmlformats-officedocument.'


def archive(parts: dict[str, str | bytes]) -> bytes:
    out = BytesIO()
    with ZipFile(out, 'w') as package:
        for name, value in parts.items():
            info = ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            package.writestr(info, value.encode() if isinstance(value, str) else value)
    return out.getvalue()


def relationships(*entries: tuple[str, str, str]) -> str:
    body = ''.join(f'<Relationship Id="{identity}" Type="{REL}/{kind}" Target="{target}"/>'
                   for identity, kind, target in entries)
    return f'<Relationships xmlns="{PKG}">{body}</Relationships>'


def manifest(types: dict[str, str]) -> str:
    body = ''.join(f'<Override PartName="/{part}" ContentType="{BASE}{kind}+xml"/>'
                   for part, kind in types.items())
    return (f'<Types xmlns="{CTYPE}"><Default Extension="rels" '
            'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>' + body + '</Types>')


def workbook_parts() -> dict[str, str | bytes]:
    types = {'xl/workbook.xml': 'spreadsheetml.sheet.main',
             'xl/worksheets/not-ordinal.xml': 'spreadsheetml.worksheet',
             'xl/worksheets/hidden.xml': 'spreadsheetml.worksheet',
             'xl/sharedStrings.xml': 'spreadsheetml.sharedStrings'}
    return {
        '[Content_Types].xml': manifest(types),
        '_rels/.rels': relationships(('root', 'officeDocument', 'xl/workbook.xml')),
        'xl/workbook.xml': f'<workbook xmlns="{SHEET}" xmlns:r="{REL}"><sheets>'
                           '<sheet name="Бюджет Budget" sheetId="3" r:id="rSheet"/>'
                           '<sheet name="Hidden" sheetId="7" state="hidden" r:id="rHidden"/>'
                           '</sheets></workbook>',
        'xl/_rels/workbook.xml.rels': relationships(('rSheet', 'worksheet', '/xl/worksheets/not-ordinal.xml'),
                                                   ('rHidden', 'worksheet', 'worksheets/hidden.xml'),
                                                   ('rStrings', 'sharedStrings', 'sharedStrings.xml')),
        'xl/sharedStrings.xml': f'<sst xmlns="{SHEET}"><si><r><t>XLSX-</t></r><r><t>SHARED</t></r></si></sst>',
        'xl/worksheets/not-ordinal.xml': f'<worksheet xmlns="{SHEET}"><sheetData><row r="2">'
                                         '<c r="A2" t="inlineStr"><is><t>РАСХОД-101 XLSX-CANON</t></is></c>'
                                         '<c r="B2" t="s"><v>0</v></c><c r="C2"><v>125.50</v></c>'
                                         '<c r="D2"><f>SUM(C2:C2)</f><v>125.50</v></c>'
                                         '<c r="E2" t="b"><v>1</v></c></row></sheetData></worksheet>',
        'xl/worksheets/hidden.xml': f'<worksheet xmlns="{SHEET}"><sheetData><row r="1">'
                                    '<c r="A1" t="inlineStr"><is><t>XLSX-HIDDEN</t></is></c>'
                                    '</row></sheetData></worksheet>',
    }


def shape(identity: int, *paragraphs: str) -> str:
    body = ''.join(f'<a:p><a:r><a:t>{text}</a:t></a:r></a:p>' for text in paragraphs)
    return (f'<p:sp><p:nvSpPr><p:cNvPr id="{identity}" name="Shape {identity}"/>'
            '<p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>'
            '<a:lstStyle/>' + body + '</p:txBody></p:sp>')


def slide_tree(kind: str, body: str) -> str:
    return (f'<p:{kind} xmlns:p="{PRES}" xmlns:a="{DRAW}" xmlns:r="{REL}">'
            '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/>'
            '<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' + body +
            f'</p:spTree></p:cSld></p:{kind}>')


def presentation_parts() -> dict[str, str | bytes]:
    types = {'ppt/presentation.xml': 'presentationml.presentation.main',
             'ppt/slides/custom.xml': 'presentationml.slide',
             'ppt/slides/second.xml': 'presentationml.slide',
             'ppt/notesSlides/note.xml': 'presentationml.notesSlide'}
    grouped = ('<p:grpSp><p:nvGrpSpPr><p:cNvPr id="4" name="Group"/>'
               '<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
               shape(5, 'PPTX-GROUP') + '</p:grpSp>')
    table = ('<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Table"/>'
             '<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>'
             f'<a:graphic><a:graphicData uri="{DRAW}/table"><a:tbl><a:tblPr/><a:tblGrid/>'
             '<a:tr h="100"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>'
             '<a:t>PPTX-CELL</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr>'
             '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>')
    return {
        '[Content_Types].xml': manifest(types),
        '_rels/.rels': relationships(('root', 'officeDocument', 'ppt/presentation.xml')),
        'ppt/presentation.xml': f'<p:presentation xmlns:p="{PRES}" xmlns:r="{REL}"><p:sldIdLst>'
                                '<p:sldId id="901" r:id="first"/><p:sldId id="257" r:id="second"/>'
                                '</p:sldIdLst></p:presentation>',
        'ppt/_rels/presentation.xml.rels': relationships(('first', 'slide', 'slides/custom.xml'),
                                                        ('second', 'slide', '/ppt/slides/second.xml')),
        'ppt/slides/custom.xml': slide_tree('sld', shape(2, 'ПРЕЗЕНТАЦИЯ-102 PPTX-CANON', 'SECOND-PARAGRAPH') + grouped + table),
        'ppt/slides/second.xml': slide_tree('sld', shape(2, 'PPTX-SECOND-SLIDE')),
        'ppt/slides/_rels/custom.xml.rels': relationships(('notes', 'notesSlide', '../notesSlides/note.xml')),
        'ppt/notesSlides/note.xml': slide_tree('notes', shape(2, 'PPTX-NOTE')),
    }


NATIVE = '''<archimate:model xmlns:archimate="http://www.archimatetool.com/archimate"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="model-1" name="Synthetic model" version="5.0.0">
 <folder id="folder-1" name="Business" type="business">
 <element id="actor-1" xsi:type="archimate:BusinessActor" name="АРХИТЕКТУРА-103 ARCH-CANON">
 <documentation>Actor documentation</documentation><property key="owner" value="ARCH-OWNER"/>
 </element><element id="target-1" xsi:type="archimate:BusinessRole" name="Target"/>
 </folder><folder id="relations" name="Relations"><element id="rel-1" xsi:type="archimate:ServingRelationship"
 source="actor-1" target="target-1" name="Authored relationship"/></folder>
 <folder id="views" name="Views"><element id="view-1" xsi:type="archimate:ArchimateDiagramModel" name="ARCH-VIEW"/></folder>
 </archimate:model>'''.encode()
EXCHANGE = '''<model xmlns="http://www.opengroup.org/xsd/archimate/3.2/"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" identifier="model-exchange">
 <name xml:lang="en">Exchange model</name><elements><element identifier="exchange-1" xsi:type="BusinessActor">
 <name xml:lang="ru">ОБМЕН-104 ARCH-EXCHANGE</name><documentation>Exchange documentation</documentation>
 <properties><property propertyDefinitionRef="pd-1"><value>EXCHANGE-OWNER</value></property></properties>
 </element><element identifier="exchange-2" xsi:type="BusinessRole"><name>Target</name></element></elements>
 <relationships><relationship identifier="exchange-rel" xsi:type="Serving" source="exchange-1" target="exchange-2"/></relationships>
 <organizations><item><label>EXCHANGE-FOLDER</label><item identifierRef="exchange-1"/></item></organizations>
 <propertyDefinitions><propertyDefinition identifier="pd-1" type="string"><name>owner</name></propertyDefinition></propertyDefinitions>
 <views><diagrams><view identifier="view-exchange" xsi:type="Diagram"><name>EXCHANGE-VIEW</name></view></diagrams></views>
 </model>'''.encode()


def documents() -> dict[str, bytes]:
    return {
        'book.xlsx': archive(workbook_parts()),
        'deck.pptx': archive(presentation_parts()),
        'model.archimate': NATIVE,
        'exchange.archimate': EXCHANGE,
        'table.csv': 'Key,Value\r\nТАБЛИЦА-105,"CSV-CANON; escaped ""quote""\r\ncontinuation"\r\n'.encode(),
        'notes.txt': '\ufeffТЕКСТ-106\r\n\r\nTXT-CANON\r\n'.encode(),
    }


def assistant_documents() -> dict[str, bytes]:
    """Additional shared synthetic query, without altering P1.3b frozen fixtures."""
    result = documents()
    workbook = workbook_parts()
    workbook['xl/worksheets/hidden.xml'] = workbook['xl/worksheets/hidden.xml'].replace('XLSX-HIDDEN', 'XLSX-HIDDEN CIRCUIT-440')
    result['book.xlsx'] = archive(workbook)
    slides = presentation_parts()
    slides['ppt/slides/second.xml'] = slides['ppt/slides/second.xml'].replace('PPTX-SECOND-SLIDE', 'PPTX-SECOND-SLIDE CIRCUIT-440')
    result['deck.pptx'] = archive(slides)
    result['model.archimate'] = NATIVE.replace(b'Actor documentation', b'Actor documentation CIRCUIT-440')
    result['table.csv'] += b'shared,CIRCUIT-440\r\n'
    result['notes.txt'] += b'CIRCUIT-440\r\n'
    return result


if __name__ == '__main__':
    directory = Path(argv[1])
    directory.mkdir(parents=True, exist_ok=True)
    for name, data in (assistant_documents() if argv[2:] == ['--assistant'] else documents()).items():
        (directory / name).write_bytes(data)
