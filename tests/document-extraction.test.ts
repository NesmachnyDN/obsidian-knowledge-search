import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canonicalFrame,
  MAX_RESPONSE,
  validateProjectedSource,
  type IngestResponse,
  type IngestRequest,
} from '../plugin/src/advanced/protocol';
import {
  extractionRequest,
  parseExtractionFrame,
  type ExtractionRequest,
  type ExtractionReply,
} from '../plugin/src/advanced/extraction-protocol';
import { verifyProvenance } from '../plugin/src/advanced/provenance';
const fixtures: { request: IngestRequest; response: IngestResponse; rawBase64: string }[] =
  JSON.parse(readFileSync('contracts/fixtures/advanced-ingestion-v1.json', 'utf8')).cases;

test('source-only contract accepts PDF/DOCX native evidence without model or chunks', () => {
  for (const fixture of fixtures.slice(1)) {
    const { tokenizerSnapshot: _t, tessdataPath: _d, artifactsPath: _a, ...base } = fixture.request;
    const req: ExtractionRequest = {
      ...base,
      protocolVersion: 5,
      operation: 'extract',
      profileId: base.profileId as ExtractionRequest['profileId'],
    };
    const reply: ExtractionReply = {
      protocolVersion: 5,
      requestId: req.requestId,
      operation: 'extract',
      status: fixture.response.status,
      source: fixture.response.source,
      error: null,
    };
    extractionRequest(req);
    const parsed = parseExtractionFrame(canonicalFrame(reply, MAX_RESPONSE), req);
    verifyProvenance({ ...parsed, chunks: [] }, Buffer.from(fixture.rawBase64, 'base64'));
    assert.equal(parsed.source?.sha256, req.expectedSha256);
    assert.throws(() => extractionRequest({ ...req, tokenizerSnapshot: '/model' }));
    assert.throws(() => extractionRequest({ ...req, profileId: 'tesseract-cli-5.3.4-eng-rus' }));
    assert.throws(() =>
      parseExtractionFrame(
        canonicalFrame({ ...reply, requestId: 'f'.repeat(48) }, MAX_RESPONSE),
        req,
      ),
    );
    const fake = structuredClone(reply);
    fake.source!.blocks[0]!.locator.byteStart = 0;
    assert.throws(() => parseExtractionFrame(canonicalFrame(fake, MAX_RESPONSE), req));
    assert.throws(() =>
      parseExtractionFrame(canonicalFrame({ ...reply, status: 'failed' }, MAX_RESPONSE), req),
    );
  }
});

test('P1 runtime identity reply is bound to the exact nonce and carries no source request', async () => {
  const { identityRequest, parseIdentityFrame } =
    await import('../plugin/src/advanced/extraction-protocol');
  const req = {
    protocolVersion: 5 as const,
    requestId: 'a'.repeat(48),
    operation: 'identity' as const,
    deadlineUnixMs: 1,
  };
  const { deadlineUnixMs, ...base } = req;
  const reply = { ...base, status: 'ok', buildId: 'b'.repeat(64), runtimeId: 'c'.repeat(64) };
  assert.ok(identityRequest(req).length);
  assert.deepEqual(parseIdentityFrame(canonicalFrame(reply, 1024), req), {
    buildId: reply.buildId,
    runtimeId: reply.runtimeId,
  });
  const { RuntimeAdmissionError } = await import('../plugin/src/advanced/runtime-admission');
  const failed = { ...base, status: 'failed', buildId: null, runtimeId: null };
  const failedFrame = canonicalFrame(failed, 1024);
  assert.throws(
    () => parseIdentityFrame(failedFrame, req, 75),
    (error) => error instanceof RuntimeAdmissionError && error.reason === 'pressure',
  );
  assert.throws(
    () => parseIdentityFrame(failedFrame, req),
    (error) =>
      !(error instanceof RuntimeAdmissionError) && /ADVANCED_RESOURCE_REFUSED/.test(String(error)),
  );
  for (const code of [1, null]) {
    assert.throws(() => parseIdentityFrame(failedFrame, req, code), /ADVANCED_EXIT/);
  }
  for (const invalid of [
    canonicalFrame({ ...failed, requestId: 'd'.repeat(48) }, 1024),
    canonicalFrame({ ...failed, reason: 'pressure' }, 1024),
    canonicalFrame(reply, 1024),
    Buffer.alloc(1025, 65),
    Buffer.alloc(0),
  ]) {
    assert.throws(() => parseIdentityFrame(invalid, req, 75), /ADVANCED_PROTOCOL_INVALID/);
  }
  for (const invalid of [
    { ...reply, requestId: 'd'.repeat(48) },
    { ...reply, source: 'untrusted' },
    { ...reply, buildId: 'invalid' },
    { ...reply, status: 'failed' },
    { ...reply, status: 'failed', buildId: null, runtimeId: null },
  ])
    assert.throws(() => parseIdentityFrame(canonicalFrame(invalid, 1024), req));
});

test('native PDF page geometry agrees across wire, provenance and persisted source validation', () => {
  const fixture = fixtures[1]!;
  const { tokenizerSnapshot: _t, tessdataPath: _d, artifactsPath: _a, ...base } = fixture.request;
  const req: ExtractionRequest = {
    ...base,
    protocolVersion: 5,
    operation: 'extract',
    profileId: base.profileId as ExtractionRequest['profileId'],
  };
  const reply: ExtractionReply = {
    protocolVersion: 5,
    requestId: req.requestId,
    operation: 'extract',
    status: fixture.response.status,
    source: structuredClone(fixture.response.source),
    error: null,
  };
  const raw = Buffer.from(fixture.rawBase64, 'base64');
  const location = reply.source!.blocks[0]!.locator.locations[0]!;
  location.bbox = [2100, 8192.1, 2200, 8000];
  const parsed = parseExtractionFrame(canonicalFrame(reply, MAX_RESPONSE), req);
  verifyProvenance({ ...parsed, chunks: [] }, raw);
  validateProjectedSource(parsed.source, req, parsed.status);
  for (const bbox of [
    [2100, 8192.10001, 2200, 8000],
    [-1, 3000, 2200, 2000],
    [2201, 3000, 2200, 2000],
    [2100, 3000, 2200],
  ]) {
    location.bbox = bbox;
    assert.throws(() => parseExtractionFrame(canonicalFrame(reply, MAX_RESPONSE), req));
    assert.throws(() => verifyProvenance({ ...reply, chunks: [] }, raw));
  }
  for (const invalid of [NaN, Infinity, -Infinity, undefined]) {
    location.bbox = [2100, invalid as number, 2200, 8000];
    assert.throws(() => verifyProvenance({ ...reply, chunks: [] }, raw));
  }
  location.bbox = [2100, 3000, 2200, 8000];
  delete location.bbox[1];
  assert.throws(() => verifyProvenance({ ...reply, chunks: [] }, raw));
  location.bbox = [2100, 8192, 2200, 8000];
  for (const profile of [
    'tesseract-cli-5.3.4-eng-rus',
    'docling-heron-tableformer-fast-2.151.1',
  ] as const) {
    const source = { ...reply.source!, profileId: profile };
    assert.throws(() =>
      validateProjectedSource(source, { ...req, profileId: profile }, reply.status),
    );
    assert.throws(() => verifyProvenance({ ...reply, source, chunks: [] }, raw));
  }
});
