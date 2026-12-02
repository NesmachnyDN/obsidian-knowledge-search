import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureDenseCorpus } from '../plugin/src/standalone/dense-corpus';
import {
  PROTOCOL,
  StandaloneError,
  hash,
  makeGeneration,
} from '../plugin/src/standalone/contracts';
import { parseMarkdown } from '../plugin/src/standalone/markdown';

const rootId = hash('dense-corpus-fixture');
const bytes = (value: string) => Buffer.from(value + '\n');

function fixture() {
  const sources = new Map([
    ['a.md', bytes('#alpha\nshared alpha')],
    ['b.md', bytes('shared beta')],
  ]);
  const generation = makeGeneration(
    rootId,
    [...sources].map(([path, value]) => parseMarkdown(path, value, rootId)),
  );
  let live = true;
  const ports = {
    provider: {
      rootId,
      list: async () => [...sources.keys()],
      versionHints: async (paths: readonly string[]) => [...paths],
      read: async (path: string) => {
        const value = sources.get(path);
        if (!value) throw new StandaloneError('SOURCE_CHANGED');
        return value;
      },
    },
    scopeCurrent: () => live,
    capture: () => ({ generation, current: () => live }),
  };
  return { ports, sources, retire: () => (live = false) };
}

test('dense corpus authenticates complete selected originals and retains metadata eligibility', async () => {
  const f = fixture();
  const lease = await captureDenseCorpus(
    f.ports,
    ['b.md', 'a.md'],
    8,
    new AbortController().signal,
  );
  assert.equal(lease.rootId, rootId);
  assert.equal(lease.evidence.length, 3);
  assert.deepEqual(
    lease.metadataPaths(
      {
        protocolVersion: PROTOCOL,
        requestId: 'metadata',
        query: 'shared',
        requestedMode: 'lexical',
        limit: 8,
        metadata: { tag: 'alpha' },
      },
      lease.lexicalGenerationId,
      ['a.md', 'b.md'],
    ),
    ['a.md'],
  );
  await lease.verify(lease.evidence[0]!);
});

test('dense corpus rejects lifecycle retirement and incompatible generations before disclosure', async () => {
  const f = fixture();
  const lease = await captureDenseCorpus(f.ports, ['a.md'], 8, new AbortController().signal);
  f.retire();
  await assert.rejects(lease.verify(lease.evidence[0]!), { code: 'SOURCE_STALE' });
  await assert.rejects(
    captureDenseCorpus(
      {
        ...f.ports,
        capture: () => {
          throw new StandaloneError('CAPABILITY_UNAVAILABLE');
        },
      },
      ['a.md'],
      8,
      new AbortController().signal,
    ),
    { code: 'CAPABILITY_UNAVAILABLE' },
  );
});

test('dense corpus validates selection before capturing the generation', async () => {
  const f = fixture();
  let captured = false;
  const ports = {
    ...f.ports,
    capture: () => {
      captured = true;
      return f.ports.capture();
    },
  };
  await assert.rejects(
    captureDenseCorpus(ports, ['a.md', 'a.md'], 8, new AbortController().signal),
    { code: 'INVALID_REQUEST' },
  );
  assert.equal(captured, false);
  await captureDenseCorpus(ports, ['a.md'], 8, new AbortController().signal);
  assert.equal(captured, true);
});
