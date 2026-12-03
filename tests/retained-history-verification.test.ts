import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderFailure } from '../plugin/src/ai/contracts';
import { type EvidenceHit, hash } from '../plugin/src/standalone/contracts';
import type { NavigationAuthority } from '../plugin/src/search/navigation';
import { SourceNavigator } from '../plugin/src/search/navigation';
import { verifyRetainedHistory } from '../plugin/src/search/retained-history-verification';

const generation = hash('retained-history-verification');
const root = hash('synthetic-root');
const sourceId = 'retained-proof.md';
const sourceSha256 = hash('retained proof source');
const hit: EvidenceHit = {
  sourceId,
  sourceSha256,
  originalExcerpt: 'retained proof source',
  sourceLocators: [
    {
      locatorKind: 'markdown',
      sourceVersion: sourceSha256,
      blockOrder: 0,
      byteStart: 0,
      byteEnd: 21,
      charStart: 0,
      charEnd: 21,
      lineStart: 1,
      lineEnd: 1,
    },
  ],
  rank: 1,
  lexicalRank: 1,
  retrievalMode: 'lexical',
  indexGenerationId: generation,
  score: 1,
  headings: [],
  wikiLinks: [],
  properties: [],
};
const scope = {
  selector: { mode: 'vault-wide' } as const,
  rootId: root,
  generationId: generation,
  sources: [{ sourceId, sourceSha256 }],
  coverage: { eligible: 1, excluded: 0, partial: 0, unsupported: 'unknown' as const },
};

test('GC-01: retained proof stops at stale successors and returns checked navigation only', async () => {
  const checkedNavigation = (authority: NavigationAuthority) => authority;
  let current = true;
  let scopeChecks = 0;
  let citationChecks = 0;
  const operation = {
    read: async <T>(check: () => void, effect: () => Promise<T>): Promise<T> => {
      check();
      const value = await effect();
      check();
      return value;
    },
  };
  const guard = (): void => {
    if (!current) throw new ProviderFailure('CANCELLED');
  };
  const history = (citations: readonly EvidenceHit[]) => [
    {
      generationId: generation,
      claims: [{ kind: 'quotation' as const, text: 'synthetic', citations }],
    },
  ];

  await assert.rejects(
    verifyRetainedHistory(
      {
        operation,
        current: guard,
        history: history([hit, hit]),
        scope: {
          snapshot: scope,
          verify: async () => {
            scopeChecks++;
          },
        },
        citations: {
          verify: async () => {
            if (++citationChecks === 1) current = false;
          },
        },
      },
      checkedNavigation,
    ),
    { message: 'CANCELLED' },
  );
  assert.equal(citationChecks, 1);
  assert.equal(scopeChecks, 1);

  current = true;
  scopeChecks = 0;
  citationChecks = 0;
  const forged = { ...hit, originalExcerpt: 'forged exact original' };
  await assert.rejects(
    verifyRetainedHistory(
      {
        operation,
        current: guard,
        history: history([forged]),
        scope: {
          snapshot: scope,
          verify: async () => {
            scopeChecks++;
          },
        },
        citations: {
          verify: async (citation) => {
            citationChecks++;
            if (citation.originalExcerpt !== hit.originalExcerpt)
              throw new ProviderFailure('SOURCE_STALE');
          },
        },
      },
      checkedNavigation,
    ),
    { message: 'SOURCE_STALE' },
  );
  assert.equal(citationChecks, 1);
  assert.equal(scopeChecks, 1);

  let guardCalls = 0;
  let completed = false;
  citationChecks = 0;
  scopeChecks = 0;
  const staleLineage = { ...hit, sourceSha256: hash('wrong-version') };
  await assert.rejects(
    verifyRetainedHistory(
      {
        operation,
        current: () => {
          guardCalls++;
          guard();
        },
        history: history([hit, staleLineage]),
        scope: {
          snapshot: scope,
          verify: async () => {
            scopeChecks++;
          },
        },
        citations: {
          verify: async () => {
            citationChecks++;
          },
        },
      },
      () => {
        completed = true;
      },
    ),
    { message: 'SOURCE_STALE' },
  );
  assert.equal(guardCalls, 4);
  assert.equal(citationChecks, 1);
  assert.equal(scopeChecks, 1);
  assert.equal(completed, false);

  const authority = await verifyRetainedHistory(
    {
      operation,
      current: guard,
      history: history([hit]),
      scope: {
        snapshot: scope,
        verify: async () => {
          scopeChecks++;
        },
      },
      citations: { verify: async () => {} },
    },
    checkedNavigation,
  );
  const navigator = new SourceNavigator(
    { read: async () => Buffer.from('retained proof source') },
    {
      exact: () => null,
      open: async () => ({
        text: () => 'retained proof source',
        select: () => {},
      }),
    },
  );
  await assert.rejects(navigator.open(hit, authority), { message: 'NAVIGATION_REJECTED' });
  navigator.dispose();
  current = false;
  assert.throws(() => authority.current(), { message: 'CANCELLED' });
});
