import unittest
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import sys
from zipfile import ZipFile
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine.practical_formats import extract
from engine.extraction import extract_verified
from engine.advanced_protocol import project_bound_document
from engine.scope import Source

def package(parts):
    out=BytesIO()
    with ZipFile(out,'w') as z:
        for name,value in parts.items(): z.writestr(name,value)
    return out.getvalue()
def run(name,data,profile): return extract(data,name,sha256(data).hexdigest(),profile)

class PracticalFormats(unittest.TestCase):
    def test_csv_txt_archimate_and_refusals(self):
        self.assertIn('CSV-101',run('a.csv',b'head;token\nru;CSV-101\n','oks-csv-native-v1').blocks[3].text)
        self.assertEqual(run('a.txt','ТЕКСТ-102\n'.encode('cp1251'),'oks-txt-native-v1').blocks[0].native.item_ref,'line:1')
        arch=run('a.archimate',b'<model xmlns="http://www.opengroup.org/xsd/archimate/3.0/" name="M"><propertyDefinition identifier="pd" name="owner"/><element identifier="e" name="ARCH-103"><documentation>RU</documentation><properties><property propertyDefinitionRef="pd" value="team"/></properties></element><relationship identifier="r" source="e" target="x" type="serving"/></model>','oks-archimate-xml-v1')
        self.assertIn('ARCH-103',' '.join(block.text for block in arch.blocks));self.assertEqual(run('bad.txt',b'\xff','oks-txt-native-v1').status,'failed')
        self.assertIn('e x serving',' '.join(block.text for block in arch.blocks));self.assertIn('owner=team',' '.join(block.text for block in arch.blocks))
        self.assertEqual(run('bad.archimate',b'<!DOCTYPE x [<!ENTITY x "x">]><model/>','oks-archimate-xml-v1').status,'failed')
        self.assertEqual(run('generic.archimate',b'<model><element name="no"/></model>','oks-archimate-xml-v1').status,'failed')
        csv_doc=run('a.csv',b'head;token\nru;CSV-101\n','oks-csv-native-v1')
        self.assertIn('row:2:col:2',[b.native.item_ref for b in csv_doc.blocks])
        self.assertEqual(run('a.csv',b'formula\n"=SUM(1,2)"\n','oks-csv-native-v1').blocks[1].text,'=SUM(1,2)')
    def test_native_archi_preserves_authored_ids_relation_and_view(self):
        native=b'''<archimate:model xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:archimate="http://www.archimatetool.com/archimate" name="RU Model" id="model-1" version="5.0.0"><element xsi:type="archimate:BusinessActor" name="RU-ACTOR EN-ACTOR" id="actor-1"><documentation>RU-DOC EN-DOC</documentation><properties><property key="owner" value="team"/></properties></element><element xsi:type="archimate:ServingRelationship" name="RU-REL EN-REL" id="rel-1" source="actor-1" target="target-1"/><element xsi:type="archimate:ArchimateDiagramModel" name="RU-VIEW EN-VIEW" id="view-1"/></archimate:model>'''
        source=Source(native,sha256(native).hexdigest())
        doc=extract_verified(source,'native.archimate','oks-archimate-xml-v1')
        self.assertEqual(doc.status,'ok')
        blocks={block.native.item_ref:block.text for block in doc.blocks}
        self.assertIn('RU-ACTOR EN-ACTOR RU-DOC EN-DOC owner=team',blocks['actor-1'])
        self.assertIn('actor-1 target-1 archimate:ServingRelationship',blocks['rel-1'])
        self.assertIn('RU-VIEW EN-VIEW',blocks['view-1'])
        projected=project_bound_document(doc,native,'a'*64,'oks-archimate-xml-v1','native.archimate',source.digest)
        locators={block['locator']['nativeItemRef'] for block in projected['blocks']}
        self.assertTrue({'actor-1','rel-1','view-1'} <= locators)
        searchable=' '.join(block['originalText'] for block in projected['blocks'])
        self.assertIn('actor-1 target-1 archimate:ServingRelationship',searchable)
        self.assertIn('RU-VIEW EN-VIEW',searchable)
    def test_ooxml_content_and_external_refusal(self):
        xlsx=package({'[Content_Types].xml':'<x/>','xl/workbook.xml':'<workbook xmlns="x" xmlns:r="r"><sheets><sheet name="Sheet RU" r:id="rSheet"/></sheets></workbook>',
          'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="rSheet" Target="worksheets/not-ordinal.xml"/></Relationships>',
          'xl/sharedStrings.xml':'<x xmlns="x"><si><t>SHARED</t></si></x>','xl/worksheets/not-ordinal.xml':'<x xmlns="x"><c r="B2"><f>1+1</f><v>2</v></c><c r="C3" t="inlineStr"><is><t>INLINE</t></is></c><c r="D4" t="s"><v>0</v></c><c r="E5" t="b"><v>1</v></c></x>'})
        doc=run('a.xlsx',xlsx,'oks-xlsx-native-v1');self.assertIn('formula=1+1 cached=2',' '.join(x.text for x in doc.blocks));self.assertIn('sheet:1!B2',[x.native.item_ref for x in doc.blocks]);self.assertIn('SHARED',' '.join(x.text for x in doc.blocks));self.assertIn('TRUE',' '.join(x.text for x in doc.blocks))
        ppt=package({'[Content_Types].xml':'<x/>','ppt/presentation.xml':'<p:presentation xmlns:p="x" xmlns:r="r"><p:sldIdLst><p:sldId id="901" r:id="r-slide"/></p:sldIdLst></p:presentation>',
          'ppt/_rels/presentation.xml.rels':'<Relationships><Relationship Id="r-slide" Target="slides/slide-custom.xml"/></Relationships>',
          'ppt/slides/slide-custom.xml':'<x xmlns="x"><txBody><t>PPT-104</t></txBody><t>NOT-DUPLICATED</t></x>',
          'ppt/slides/_rels/slide-custom.xml.rels':'<Relationships><Relationship Id="notes" Target="../notesSlides/local.xml"/></Relationships>',
          'ppt/notesSlides/local.xml':'<x xmlns="x"><t>LOCAL-NOTE-105</t></x>'})
        ppt_doc=run('a.pptx',ppt,'oks-pptx-native-v1')
        self.assertEqual(sum('PPT-104' in x.text for x in ppt_doc.blocks),1)
        self.assertIn('LOCAL-NOTE-105',' '.join(x.text for x in ppt_doc.blocks))
        self.assertIn('slide:901',[x.native.item_ref for x in ppt_doc.blocks])
        multiline=package({'[Content_Types].xml':'<x/>','ppt/presentation.xml':'<p:presentation xmlns:p="x" xmlns:r="r"><p:sldIdLst><p:sldId id="902" r:id="r"/></p:sldIdLst></p:presentation>','ppt/_rels/presentation.xml.rels':'<Relationships><Relationship Id="r" Target="slides/multiline.xml"/></Relationships>','ppt/slides/multiline.xml':'<x xmlns="x"><txBody><p><r><t>FIRST-TOKEN</t></r></p><p><r><t>SECOND-TOKEN</t></r></p></txBody></x>'})
        multiline_doc=run('multiline.pptx',multiline,'oks-pptx-native-v1')
        self.assertIn('FIRST-TOKEN\nSECOND-TOKEN',' '.join(x.text for x in multiline_doc.blocks))
        missing_ref=package({'[Content_Types].xml':'<x/>','xl/workbook.xml':'<workbook xmlns="x" xmlns:r="r"><sheets><sheet name="S" r:id="r"/></sheets></workbook>','xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r" Target="worksheets/s.xml"/></Relationships>','xl/worksheets/s.xml':'<x xmlns="x"><c><v>NO-REF</v></c></x>'})
        self.assertEqual(run('bad.xlsx',missing_ref,'oks-xlsx-native-v1').status,'failed')
        non_worksheet=package({'[Content_Types].xml':'<x/>','xl/workbook.xml':'<workbook xmlns="x" xmlns:r="r"><sheets><sheet name="S" r:id="r"/></sheets></workbook>','xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r" Target="sharedStrings.xml"/></Relationships>','xl/sharedStrings.xml':'<x/>'})
        self.assertEqual(run('bad.xlsx',non_worksheet,'oks-xlsx-native-v1').status,'failed')
        hostile=package({'[Content_Types].xml':'<x/>','_rels/.rels':'<Relationships><Relationship TargetMode="External"/></Relationships>'})
        self.assertEqual(run('bad.xlsx',hostile,'oks-xlsx-native-v1').status,'failed')
        macro=package({'[Content_Types].xml':'macroEnabled','xl/vbaProject.bin':b'unsafe'})
        self.assertEqual(run('bad.xlsx',macro,'oks-xlsx-native-v1').status,'failed')
        active=package({'[Content_Types].xml':'<x/>','ppt/presentation.xml':'<x/>','ppt/activeX/activeX1.bin':b'unsafe'})
        self.assertEqual(run('bad.pptx',active,'oks-pptx-native-v1').status,'failed')

    def test_every_profile_projects_exact_verified_source(self):
        files={
          'a.csv':(b'key;CSV-CANON\n','oks-csv-native-v1'),
          'a.txt':(b'TXT-CANON\n','oks-txt-native-v1'),
          'a.archimate':(b'<model xmlns="http://www.opengroup.org/xsd/archimate/3.0/"><element identifier="e" name="ARCH-CANON"/></model>','oks-archimate-xml-v1'),
          'a.xlsx':(package({'[Content_Types].xml':'<x/>','xl/workbook.xml':'<workbook xmlns="x" xmlns:r="r"><sheets><sheet name="S" r:id="r"/></sheets></workbook>','xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r" Target="worksheets/s.xml"/></Relationships>','xl/worksheets/s.xml':'<x xmlns="x"><c r="A1"><v>XLSX-CANON</v></c></x>'}),'oks-xlsx-native-v1'),
          'a.pptx':(package({'[Content_Types].xml':'<x/>','ppt/presentation.xml':'<p:presentation xmlns:p="x" xmlns:r="r"><p:sldIdLst><p:sldId id="7" r:id="r"/></p:sldIdLst></p:presentation>','ppt/_rels/presentation.xml.rels':'<Relationships><Relationship Id="r" Target="slides/s.xml"/></Relationships>','ppt/slides/s.xml':'<x xmlns="x"><txBody><t>PPTX-CANON</t></txBody></x>'}),'oks-pptx-native-v1'),
        }
        scope='a'*64
        for path,(raw,profile) in files.items():
            source=Source(raw,sha256(raw).hexdigest())
            doc=extract_verified(source,path,profile)
            projected=project_bound_document(doc,raw,scope,profile,path,source.digest)
            self.assertEqual((projected['sourceId'],projected['sourceType'],projected['profileId']),(path,path.rsplit('.',1)[1],profile))
            self.assertTrue(projected['blocks'])
        bad=Source(b'bad',sha256(b'bad').hexdigest())
        self.assertEqual(extract_verified(bad,'a.csv','oks-csv-native-v1').status,'failed')
