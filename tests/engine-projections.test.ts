import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash, StandaloneError } from '../plugin/src/standalone/contracts';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import {
  assembleEvidenceHit,
  markdownEvidenceExcerpt,
} from '../plugin/src/standalone/evidence-projection';
import { projectEngineState } from '../plugin/src/standalone/engine-state';

test('lexical projection retains CRLF and Unicode evidence and rejects altered offsets', () => {
  const bytes = Buffer.from('# 🚀\r\nПример evidence\r\n');
  const document = parseMarkdown('sample.md', bytes, hash('synthetic-root'));
  if (document.sourceType !== 'markdown') assert.fail('Expected Markdown');
  const block = document.blocks.find((value) => value.originalText === 'Пример evidence')!;
  assert.equal(
    markdownEvidenceExcerpt(bytes, block.locator, block.originalText),
    block.originalText,
  );
  assert.throws(
    () =>
      markdownEvidenceExcerpt(
        bytes,
        { ...block.locator, charStart: block.locator.charStart + 1 },
        block.originalText,
      ),
    (error) => error instanceof StandaloneError && error.code === 'EVIDENCE_INCOMPLETE',
  );
});

test('evidence assembly returns detached locator, metadata and rank with no native-only fields', () => {
  const bytes = Buffer.from('---\ntags: ["alpha", "beta"]\n---\n# Sample\n[[source]] evidence\n');
  const doc = parseMarkdown('sample.md', bytes, hash('synthetic-root'));
  if (doc.sourceType !== 'markdown') assert.fail('Expected Markdown');
  const block = doc.blocks.find((value) => value.originalText.includes('evidence'))!;
  const hit = assembleEvidenceHit({
    sourceId: doc.sourceId,
    sourceSha256: doc.sha256,
    originalExcerpt: block.originalText,
    locator: block.locator,
    rank: 3,
    indexGenerationId: 'generation',
    score: 2,
    headings: block.headings,
    wikiLinks: block.wikiLinks,
    properties: doc.properties,
  });
  assert.equal(hit.rank, 3);
  assert.equal(hit.lexicalRank, 3);
  assert.equal(hit.retrievalMode, 'lexical');
  assert.equal(Object.hasOwn(hit, 'sourceFormat'), false);
  assert.notStrictEqual(hit.sourceLocators[0], block.locator);
  assert.notStrictEqual(hit.properties[0], doc.properties[0]);
  hit.headings.length = 0;
  assert.deepEqual(block.headings, ['Sample']);
});

test('state projection counts lexical records and suppresses unavailable attachment coverage after retirement', () => {
  const doc = parseMarkdown(
    'sample.md',
    Buffer.from('first line\n\nsecond line\n'),
    hash('synthetic-root'),
  );
  const input = {
    status: 'ready' as const,
    error: null,
    maintenanceWarning: null,
    generation: { generationId: 'generation', documents: [doc] },
    busy: false,
    scopeRetired: false,
  };
  const basic = projectEngineState(input);
  assert.equal(basic.records, 2);
  assert.equal(basic.sources, 1);
  assert.equal(Object.hasOwn(basic, 'attachmentCoverage'), false);
  const unavailableAttachments = new Set(['sample.PDF', 'unknown.bin']);
  assert.equal(
    projectEngineState({ ...input, unavailableAttachments }).attachmentCoverage?.pdf.unavailable,
    1,
  );
  const retired = projectEngineState({
    ...input,
    status: 'unavailable',
    error: 'SEARCH_SCOPE_INVALID',
    generation: null,
    scopeRetired: true,
    unavailableAttachments,
  });
  assert.equal(retired.generationId, null);
  assert.equal(retired.attachmentCoverage?.pdf.unavailable, 0);
  assert.equal(retired.error, 'SEARCH_SCOPE_INVALID');
});
