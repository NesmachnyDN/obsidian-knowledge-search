import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalFrame, MAX_RESPONSE, type IngestResponse, type IngestRequest } from '../plugin/src/advanced/protocol';
import { extractionRequest, parseExtractionFrame, type ExtractionRequest, type ExtractionReply } from '../plugin/src/advanced/extraction-protocol';
import { verifyProvenance } from '../plugin/src/advanced/provenance';
const fixtures: {request:IngestRequest;response:IngestResponse;rawBase64:string}[] =
  JSON.parse(readFileSync('contracts/fixtures/advanced-ingestion-v1.json','utf8')).cases;

test('source-only contract accepts PDF/DOCX native evidence without model or chunks',()=>{
  for (const fixture of fixtures.slice(1)) {
    const {tokenizerSnapshot:_t,tessdataPath:_d,artifactsPath:_a,...base}=fixture.request;
    const req:ExtractionRequest={...base,protocolVersion:5,operation:'extract',
      profileId:base.profileId as ExtractionRequest['profileId']};
    const reply:ExtractionReply={protocolVersion:5,requestId:req.requestId,operation:'extract',
      status:fixture.response.status,source:fixture.response.source,error:null};
    extractionRequest(req);
    const parsed=parseExtractionFrame(canonicalFrame(reply,MAX_RESPONSE),req);
    verifyProvenance({...parsed,chunks:[]},Buffer.from(fixture.rawBase64,'base64'));
    assert.equal(parsed.source?.sha256,req.expectedSha256);
    assert.throws(()=>extractionRequest({...req,tokenizerSnapshot:'/model'}));
    assert.throws(()=>extractionRequest({...req,profileId:'tesseract-cli-5.3.4-eng-rus'}));
    assert.throws(()=>parseExtractionFrame(canonicalFrame({...reply,requestId:'f'.repeat(48)},MAX_RESPONSE),req));
    const fake=structuredClone(reply);
    fake.source!.blocks[0]!.locator.byteStart=0;
    assert.throws(()=>parseExtractionFrame(canonicalFrame(fake,MAX_RESPONSE),req));
    assert.throws(()=>parseExtractionFrame(canonicalFrame({...reply,status:'failed'},MAX_RESPONSE),req));
  }
});
