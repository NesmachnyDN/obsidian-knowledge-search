"""Bounded, local-only adapters for the P1.3b practical text formats."""
from __future__ import annotations

import csv
from io import BytesIO, StringIO
from pathlib import PurePosixPath
import re
import stat
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from engine.document import NativeAnchor, ParsedBlock, ParsedDocument

MAX_ENTRIES, MAX_EXPANDED, MAX_ROWS, MAX_COLUMNS, MAX_FIELD = 512, 8 * 1024 * 1024, 8192, 256, 65536
PROFILES={"oks-xlsx-native-v1":"xlsx","oks-pptx-native-v1":"pptx","oks-archimate-xml-v1":"archimate","oks-csv-native-v1":"csv","oks-txt-native-v1":"txt"}
ARCHI_NAMESPACE='http://www.archimatetool.com/archimate'
XSI_NAMESPACE='http://www.w3.org/2001/XMLSchema-instance'
A1_REF=re.compile(r'^[A-Z]{1,3}[1-9][0-9]*$')

def _xml(data:bytes):
    if b'<!DOCTYPE' in data.upper() or b'<!ENTITY' in data.upper(): raise ValueError('xml entities refused')
    return ET.fromstring(data)
def _is(tag,name): return tag.rsplit('}',1)[-1]==name
def _zip(data:bytes):
    archive=ZipFile(BytesIO(data)); entries=archive.infolist()
    if len(entries)>MAX_ENTRIES or sum(i.file_size for i in entries)>MAX_EXPANDED: raise ValueError('archive bound')
    names=set(); actual=0
    for i in entries:
        if (i.filename in names or i.filename.startswith('/') or '\\' in i.filename or ':' in i.filename
            or '..' in PurePosixPath(i.filename).parts or i.flag_bits&1 or stat.S_ISLNK(i.external_attr>>16)): raise ValueError('unsafe archive')
        names.add(i.filename)
        if i.file_size and i.compress_size and i.file_size > i.compress_size * 200: raise ValueError('archive ratio')
        # Read every admitted member to EOF: ZipFile verifies CRC there and this
        # counts actual expansion rather than trusting the central directory.
        with archive.open(i) as stream:
            member=0
            while chunk:=stream.read(65536):
                member+=len(chunk);actual+=len(chunk)
                if member>i.file_size or actual>MAX_EXPANDED: raise ValueError('archive actual expansion bound')
        if member!=i.file_size: raise ValueError('archive expanded size mismatch')
        if i.filename.endswith('.rels') and any(e.get('TargetMode','').casefold()=='external' for e in _xml(archive.read(i))): raise ValueError('external relationship')
    if any(name.casefold().endswith('vbaproject.bin') or '/activex/' in name.casefold()
           or name.casefold().startswith(('ppt/activex/','xl/activex/','customui/')) for name in names):
        raise ValueError('active ooxml content')
    if '[Content_Types].xml' in names and b'macroenabled' in archive.read('[Content_Types].xml').lower(): raise ValueError('active macro content')
    return archive,names
def _part(base,target,names):
    """Resolve an OOXML local relationship target without filesystem semantics."""
    if not target or target.startswith(('/', '\\')) or ':' in target: raise ValueError('invalid relationship target')
    pieces=[]
    for piece in list(PurePosixPath(base).parent.parts)+target.split('/'):
        if piece in ('','.'): continue
        if piece=='..':
            if not pieces: raise ValueError('relationship escapes package')
            pieces.pop()
        else: pieces.append(piece)
    result='/'.join(pieces)
    if result not in names: raise ValueError('missing relationship target')
    return result
def _relationships(z,names,rels_part,base):
    if rels_part not in names: raise ValueError('relationships missing')
    result={}
    for rel in _xml(z.read(rels_part)):
        if not _is(rel.tag,'Relationship'): continue
        if rel.get('TargetMode','').casefold()=='external': raise ValueError('external relationship')
        result[rel.get('Id','')]=_part(base,rel.get('Target',''),names)
    return result
def _block(path,digest,order,kind,text,item,heading=(),row=None,table=None):
    return ParsedBlock(path,digest,order,kind,text,None,tuple(heading),row=row,table=table,
      native=NativeAnchor(item,'body','native-text',original_text=text))
def _decode(data):
    if data.startswith(b'\xef\xbb\xbf'): return data[3:].decode('utf-8'), 'utf-8-bom'
    try:return data.decode('utf-8'), 'utf-8'
    except UnicodeDecodeError:
        # CP1251 is admitted only where its Cyrillic signal makes the choice non-ambiguous.
        text=data.decode('cp1251')
        if len(re.findall('[А-Яа-яЁё]',text)) < 2: raise ValueError('ambiguous encoding')
        return text,'cp1251'
def _xlsx(data,path,digest):
    z,names=_zip(data)
    if '[Content_Types].xml' not in names or 'xl/workbook.xml' not in names: raise ValueError('invalid xlsx')
    shared=[]
    if 'xl/sharedStrings.xml' in names: shared=[''.join(x.itertext()) for x in _xml(z.read('xl/sharedStrings.xml')).iter() if x.tag.endswith('}si')]
    sheets=_xml(z.read('xl/workbook.xml')); out=[]; order=0; partial=any(x.startswith(('xl/media/','xl/charts/','xl/embeddings/')) for x in names)
    rels='xl/_rels/workbook.xml.rels'
    if rels not in names: raise ValueError('workbook relationships missing')
    targets=_relationships(z,names,rels,'xl/workbook.xml')
    for idx,s in enumerate((x for x in sheets.iter() if x.tag.endswith('}sheet')), 1):
        name=s.get('name',''); out.append(_block(path,digest,order,'sheet',name,f'sheet:{idx}',(name,)));order+=1
        rel=next((value for key,value in s.attrib.items() if key.endswith('}id')),None)
        part=targets.get(rel)
        if not part or not part.startswith('xl/worksheets/') or not part.endswith('.xml'):
            raise ValueError('invalid sheet relationship')
        for c in (x for x in _xml(z.read(part)).iter() if x.tag.endswith('}c')):
            ref=c.get('r'); value=next((x.text or '' for x in c if x.tag.endswith('}v')),''); formula=next((x.text or '' for x in c if x.tag.endswith('}f')),None)
            if not ref or not A1_REF.fullmatch(ref): raise ValueError('invalid cell reference')
            if c.get('t')=='s': value=shared[int(value)] if value.isdigit() and int(value)<len(shared) else ''
            elif c.get('t')=='inlineStr': value=''.join(x.text or '' for x in c.iter() if _is(x.tag,'t'))
            elif c.get('t')=='b': value='TRUE' if value=='1' else 'FALSE' if value=='0' else value
            text=('formula='+formula+' cached='+value) if formula is not None else value
            if text: out.append(_block(path,digest,order,'cell',text,f'sheet:{idx}!{ref}',(name,),row=int(re.sub('[^0-9]','',ref or '0') or 0)));order+=1
    return out,partial
def _pptx(data,path,digest):
    z,names=_zip(data)
    if '[Content_Types].xml' not in names or 'ppt/presentation.xml' not in names: raise ValueError('invalid pptx')
    targets=_relationships(z,names,'ppt/_rels/presentation.xml.rels','ppt/presentation.xml')
    presentation=_xml(z.read('ppt/presentation.xml')); slides=[]
    for item in (x for x in presentation.iter() if _is(x.tag,'sldId')):
        rel=next((v for k,v in item.attrib.items() if k.endswith('}id')),None)
        slide=targets.get(rel)
        if not slide or not slide.startswith('ppt/slides/') or not slide.endswith('.xml'): raise ValueError('invalid slide relationship')
        slide_id=item.get('id')
        if not slide_id: raise ValueError('slide id missing')
        slides.append((slide_id,slide))
    if not slides or len({part for _,part in slides})!=len(slides): raise ValueError('invalid slides')
    partial=any(x.startswith(('ppt/media/','ppt/embeddings/')) for x in names)
    out=[];order=0
    for slide_id,part in slides:
        locator=f'slide:{slide_id}'
        for node in _xml(z.read(part)).iter():
            if node.tag.endswith('}txBody'):
                paragraphs=[p for p in node.iter() if _is(p.tag,'p')]
                text='\n'.join(''.join(t.text or '' for t in p.iter() if _is(t.tag,'t'))
                               for p in paragraphs) if paragraphs else ''.join(
                                   t.text or '' for t in node.iter() if _is(t.tag,'t'))
                text=text.strip()
                if text: out.append(_block(path,digest,order,'slide-text',text,locator,(locator,)));order+=1
        stem=PurePosixPath(part).name
        rels=f'ppt/slides/_rels/{stem}.rels'
        note=next((target for target in _relationships(z,names,rels,part).values()
                   if target.startswith('ppt/notesSlides/')),None) if rels in names else None
        if note:
            text=' '.join(t.text or '' for t in _xml(z.read(note)).iter() if t.tag.endswith('}t')).strip()
            if text: out.append(_block(path,digest,order,'notes',text,locator+':notes',(locator,)));order+=1
    return out,partial
def _archimate(data,path,digest):
    root=_xml(data)
    namespace=root.tag.partition('}')[0].lstrip('{')
    exchange=namespace in {
      'http://www.opengroup.org/xsd/archimate/3.0/',
      'http://www.opengroup.org/xsd/archimate/3.1/',
      'http://www.opengroup.org/xsd/archimate/3.2/'} and _is(root.tag,'model')
    native=namespace==ARCHI_NAMESPACE and root.tag.rsplit('}',1)[-1] in {'model','ArchimateModel'}
    if not (exchange or native): raise ValueError('unsupported dialect')
    definitions={x.get('identifier'):x.get('name','') for x in root.iter() if _is(x.tag,'propertyDefinition')}
    out=[]
    for e in root.iter():
        name=e.get('name') or next((x.text or '' for x in e if _is(x.tag,'name')),''); doc=next((x.text or '' for x in e if _is(x.tag,'documentation')),'')
        props=' '.join('='.join((p.get('key') or definitions.get(p.get('propertyDefinitionRef')) or p.get('propertyDefinitionRef',''),p.get('value','') or ''.join(p.itertext()))) for p in e.iter() if _is(p.tag,'property'))
        xsi_type=e.get(f'{{{XSI_NAMESPACE}}}type')
        is_relation=_is(e.tag,'relationship') or bool(xsi_type and xsi_type.rsplit(':',1)[-1].endswith('Relationship'))
        relation=' '.join(x for x in (e.get('source'),e.get('target'),e.get('type'),xsi_type) if x) if is_relation else ''
        text=' '.join(x for x in (name,doc,props,relation) if x)
        if text:
            order=len(out)
            out.append(_block(path,digest,order,e.tag.rsplit('}',1)[-1],text,e.get('identifier') or e.get('id') or f'item:{order}'))
    return out,False
def _csv(data,path,digest):
    text,enc=_decode(data); sample=text[:4096]
    dialect=next((d for d in (',',';','\t') if sample.count(d)>0),None)
    if dialect is None or sum(sample.count(d)>0 for d in (',',';','\t'))!=1: raise ValueError('ambiguous dialect')
    rows=list(csv.reader(StringIO(text),delimiter=dialect))
    if len(rows)>MAX_ROWS or any(len(r)>MAX_COLUMNS or any(len(v)>MAX_FIELD for v in r) for r in rows): raise ValueError('csv bound')
    out=[]
    for row,values in enumerate(rows,1):
        for column,value in enumerate(values,1):
            if value:
                out.append(_block(path,digest,len(out),'cell',value,f'row:{row}:col:{column}',row=row))
    return out,False
def _txt(data,path,digest):
    text,enc=_decode(data)
    lines=text.splitlines()
    if len(lines)>MAX_ROWS or any(len(x)>MAX_FIELD for x in lines): raise ValueError('text bound')
    return [_block(path,digest,i,'line',line,f'line:{i+1}',row=i+1) for i,line in enumerate(lines) if line],False
def extract(data,path,digest,profile):
    try:
        if profile=='oks-xlsx-native-v1': blocks,partial=_xlsx(data,path,digest)
        elif profile=='oks-pptx-native-v1': blocks,partial=_pptx(data,path,digest)
        elif profile=='oks-archimate-xml-v1': blocks,partial=_archimate(data,path,digest)
        elif profile=='oks-csv-native-v1': blocks,partial=_csv(data,path,digest)
        elif profile=='oks-txt-native-v1': blocks,partial=_txt(data,path,digest)
        else: return ParsedDocument(path,digest,'unsupported',(),('format-profile-mismatch',),extraction_profile=profile)
        return ParsedDocument(path,digest,'partial' if partial else ('ok' if blocks else 'empty'),tuple(blocks),('unsupported-embedded-content',) if partial else (),extraction_profile=profile)
    except Exception as exc:return ParsedDocument(path,digest,'failed',(),('extraction-error:'+type(exc).__name__,),extraction_profile=profile)
