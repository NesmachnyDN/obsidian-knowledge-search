import assert from 'node:assert/strict';
import { ApiDenseHost } from '../plugin/src/ai/dense-host';
import { configDigest } from '../plugin/src/ai/disclosure';
import { asynchronousGate } from './helpers/standalone-fixture';
import { test } from 'node:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type ApiRetrievalInput, type ApiRetrievalPort } from '../plugin/src/ai/dense-retrieval';
import { ApiDenseIndexManager } from '../plugin/src/ai/dense-index-manager';
import { hash, type SearchRequest } from '../plugin/src/standalone/contracts';
import {
  space,
  token,
  context,
  request,
  type Fixture,
  fixture,
  search,
  ids,
  indexPort,
} from './helpers/api-dense-fixture';

async function metadataFixture(f: Fixture) {
  await writeFile(
    join(f.vault, 'a.md'),
    '---\nversion: 1\ntags: ["approved"]\n---\ncommon alpha [[Target|alias]]\nsecond evidence #inline\n',
  );
  await writeFile(join(f.vault, 'b.md'), '---\nversion: 2\n---\ncommon beta #other [[Target]]\n');
  f.engine.reconcile();
  await f.engine.whenIdle();
  const lease = await f.engine.captureDenseCorpus(['a.md', 'b.md'], 256, context().signal);
  const rebuilt = await new ApiDenseIndexManager(f.engine, f.store).rebuild(
    { paths: ['a.md', 'b.md'], config: f.config, space },
    token,
    context(),
    { ...indexPort(f), current: lease.current },
  );
  assert.equal(rebuilt.status, 'ok', rebuilt.error ?? 'expected rebuild');
  const port: ApiRetrievalPort = {
    ...f.port,
    current: lease.current,
    metadataPaths: lease.metadataPaths,
  };
  const input = (
    query: string,
    mode: 'dense' | 'hybrid',
    overrides: Partial<SearchRequest> = {},
  ): ApiRetrievalInput => ({
    request: request(query, mode, overrides),
    lexicalGenerationId: lease.lexicalGenerationId,
    evidence: lease.evidence,
    approval: f.makeApproval('query', query, []),
  });
  return { lease, port, input };
}
test('D5 authoritative metadata eligibility precedes rank; body evidence, combined scope and typed Properties', async () => {
  await fixture(async (f) => {
    const { lease, port, input } = await metadataFixture(f);
    const before = f.calls();
    const tag = await search(
      f,
      input('common', 'dense', { metadata: { tag: '#APPROVED' }, limit: 1 }),
      port,
    );
    assert.equal(tag.status, 'ok');
    assert.deepEqual(ids(tag), ['a.md']);
    const both = await search(
      f,
      input('common', 'hybrid', { metadata: { tag: 'approved', linkTarget: 'Target' } }),
      port,
    );
    assert.equal(both.executedMode, 'hybrid');
    assert.ok(both.hits.length > 0);
    assert.ok(
      both.hits.every(
        (h) =>
          h.evidence.sourceId === 'a.md' &&
          lease.evidence.some(
            (e) =>
              e.originalExcerpt === h.evidence.originalExcerpt &&
              e.sourceId === h.evidence.sourceId,
          ),
      ),
    );
    assert.ok(
      both.hits.some((h) => h.evidence.originalExcerpt === 'common alpha [[Target|alias]]'),
    );
    const inline = await search(f, input('common', 'dense', { metadata: { tag: 'inline' } }), port);
    assert.equal(inline.status, 'ok');
    assert.ok(inline.hits.length > 0);
    assert.ok(inline.hits.every((h) => h.evidence.sourceId === 'a.md'));
    const typed = await search(
      f,
      input('common', 'hybrid', {
        metadata: { linkTarget: 'Target' },
        predicates: [{ key: 'version', valueType: 'number', value: 2, operator: 'eq' }],
      }),
      port,
    );
    assert.equal(typed.status, 'ok');
    assert.ok(typed.hits.length > 0);
    assert.ok(typed.hits.every((h) => h.evidence.sourceId === 'b.md'));
    for (const overrides of [
      { metadata: { linkTarget: 'Hidden' } },
      { metadata: { linkTarget: 'target' } },
      { metadata: { linkTarget: 'alias' } },
      { metadata: { tag: 'approved' }, scope: ['b.md'] },
    ]) {
      const none = await search(f, input('common', 'hybrid', overrides), port);
      assert.equal(none.status, 'ok');
      assert.deepEqual(none.hits, []);
      assert.equal(none.legs.lexical.status, 'ready');
      assert.equal(none.legs.dense.candidateCount, 0);
    }
    assert.deepEqual(
      f
        .wireRequests()
        .slice(before)
        .map((r) => r.texts),
      Array.from({ length: 8 }, () => ['common']),
    );
  });
});
test('D5 missing, foreign, duplicate and revoked metadata eligibility fail closed before HTTP', async () => {
  await fixture(async (f) => {
    const { lease, port, input } = await metadataFixture(f);
    const query = input('common', 'hybrid', { metadata: { tag: 'approved' } }),
      before = f.calls();
    const otherLease = await f.engine.captureDenseCorpus(['a.md'], 256, context().signal);
    for (const denied of [
      { ...port, metadataPaths: undefined },
      { ...port, metadataPaths: () => ['missing.md'] },
      { ...port, metadataPaths: () => ['a.md', 'a.md'] },
      {
        ...port,
        metadataPaths: (req: SearchRequest, _id: string, paths: readonly string[]) =>
          lease.metadataPaths(req, hash('foreign'), paths),
      },
      { ...port, metadataPaths: otherLease.metadataPaths },
    ]) {
      const failed = await search(f, query, denied);
      assert.equal(failed.executedMode, 'none');
      assert.deepEqual(failed.hits, []);
    }
    const revoked = await search(f, query, {
      ...port,
      metadataPaths: (req, id, selected) => {
        const paths = lease.metadataPaths(req, id, selected);
        f.engine.changed('a.md');
        return paths;
      },
    });
    assert.equal(revoked.error, 'CANCELLED');
    assert.equal(f.calls(), before);
    await f.engine.whenIdle();
    assert.equal(lease.current(), false);
  });
});
test('D5 metadata-only remains lexical, with original frontmatter anchor; AI revocation during query suppresses hits', async () => {
  await fixture(async (f) => {
    const { port, input } = await metadataFixture(f);
    const before = f.calls();
    const metadataOnly = input('', 'dense', { metadata: { tag: 'approved' } });
    assert.equal((await search(f, metadataOnly, port)).error, 'CONFIG_INVALID');
    assert.equal(f.calls(), before);
    const lexical = await f.engine.search({ ...metadataOnly.request, requestedMode: 'lexical' });
    assert.equal(lexical.status, 'ok');
    assert.deepEqual(
      lexical.hits.map((h) => h.originalExcerpt),
      ['tags: ["approved"]'],
    );
    f.onRequest(() => f.engine.changed('a.md'));
    const result = await search(
      f,
      input('common', 'hybrid', { metadata: { tag: 'approved' } }),
      port,
    );
    assert.equal(result.executedMode, 'none');
    assert.deepEqual(result.hits, []);
    assert.equal(f.calls(), before + 1);
    await f.engine.whenIdle();
  });
});

test('D5 fenced code remains excluded by lexical metadata and partial sources remain ineligible for dense indexing', async () => {
  await fixture(async (f) => {
    await writeFile(join(f.vault, 'b.md'), 'common beta\n~~~\n#secret [[Hidden]]\n~~~\n');
    f.engine.reconcile();
    await f.engine.whenIdle();
    const before = f.calls();
    const hidden = await f.engine.search({
      ...request('common', 'hybrid', { metadata: { tag: 'secret', linkTarget: 'Hidden' } }),
      requestedMode: 'lexical',
    });
    assert.equal(hidden.status, 'ok');
    assert.deepEqual(hidden.hits, []);
    await assert.rejects(
      f.engine.captureDenseCorpus(['b.md'], 256, context().signal),
      /EVIDENCE_INCOMPLETE/,
    );
    const result = await new ApiDenseIndexManager(f.engine, f.store).rebuild(
      { paths: ['a.md', 'b.md'], config: f.config, space },
      token,
      context(),
      { ...indexPort(f), current: () => true },
    );
    assert.equal(result.status, 'failed');
    assert.equal(f.calls(), before);
  });
});

function denseHost(f: Fixture, now = Date.now, admitStorage = async () => {}) {
  let enabled = true,
    allowed = true,
    config: import('../plugin/src/ai/contracts').ProviderPreference = f.config;
  const host = new ApiDenseHost(
    f.engine,
    f.vault,
    f.input('common', 'hybrid').approval.scopeId,
    'oks-synthetic-evidence',
    { config: () => config, enabled: () => enabled, allowedPath: () => allowed, admitStorage },
    now,
  );
  const rebuild = { kind: 'rebuild' as const, paths: ['a.md', 'b.md'], space };
  const query = {
    kind: 'search' as const,
    paths: ['a.md', 'b.md'],
    space,
    request: request('common', 'hybrid', {
      predicates: [{ key: 'version', valueType: 'number', value: 2, operator: 'eq' }],
    }),
  };
  return {
    host,
    rebuild,
    query,
    setEnabled: (v: boolean) => {
      enabled = v;
    },
    setAllowed: (v: boolean) => {
      allowed = v;
    },
    setConfig: (v: typeof config) => {
      config = v;
    },
  };
}
test('D6 trusted host prepares without HTTP and consumes exact one-time consent; rebuild then query-only hybrid', async () => {
  await fixture(async (f) => {
    const { host, rebuild, query } = denseHost(f);
    try {
      const before = f.calls(),
        p = await host.prepare(rebuild);
      assert.equal(f.calls(), before);
      assert.equal(p.evidence.length, 2);
      assert.ok(!JSON.stringify(p).includes(token));
      const bad = structuredClone(p);
      bad.evidence[0]!.originalExcerpt = 'modified';
      await assert.rejects(host.confirm(bad, 'synthetic', token), /DISCLOSURE_DENIED/);
      await assert.rejects(host.confirm(p, 'synthetic', token), /DISCLOSURE_DENIED/);
      assert.equal(f.calls(), before);
      const consent = await host.prepare(rebuild);
      const built = await host.confirm(consent, 'synthetic', token);
      assert.equal(built.status, 'ok');
      assert.deepEqual(
        f
          .wireRequests()
          .slice(before)
          .flatMap((row) => row.texts),
        consent.evidence.map((hit) => hit.originalExcerpt),
      );
      await assert.rejects(host.confirm(consent, 'synthetic', token), /DISCLOSURE_DENIED/);
      const next = f.calls(),
        q = await host.prepare(query);
      assert.equal(f.calls(), next);
      const result = await host.confirm(q, 'synthetic', token);
      assert.ok('executedMode' in result);
      assert.equal(result.executedMode, 'hybrid');
      assert.ok(result.hits.length > 0);
      assert.ok(result.hits.every((hit) => hit.evidence.sourceId === 'b.md'));
      assert.deepEqual(
        f
          .wireRequests()
          .slice(next)
          .map((row) => row.texts),
        [['common']],
      );
    } finally {
      await host.close();
    }
  });
});
test('D6 revoked/expired/config-changed or unclassified consent cannot disclose; basic remains usable', async () => {
  await fixture(async (f) => {
    let tick = Date.now();
    const { host, rebuild, query, setEnabled, setAllowed, setConfig } = denseHost(f, () => tick);
    try {
      const before = f.calls();
      const p = await host.prepare(rebuild);
      tick += 300001;
      await assert.rejects(host.confirm(p, 'synthetic', token), /CANCELLED/);
      tick = Date.now();
      const q = await host.prepare(query);
      host.invalidate('a.md');
      await assert.rejects(host.confirm(q, 'synthetic', token), /DISCLOSURE_DENIED/);
      const changed = await host.prepare(rebuild);
      setConfig({ ...f.config, limits: { ...f.config.limits, timeoutMs: 2000 } });
      await assert.rejects(host.confirm(changed, 'public', token), /CANCELLED/);
      setConfig(f.config);
      const denied = await host.prepare(rebuild);
      setAllowed(false);
      await assert.rejects(host.confirm(denied, 'synthetic', token), /CANCELLED/);
      setAllowed(true);
      const unclassified = await host.prepare(rebuild);
      await assert.rejects(
        host.confirm(unclassified, 'unknown' as never, token),
        /DISCLOSURE_DENIED/,
      );
      setEnabled(false);
      await assert.rejects(host.prepare(query), /DISABLED/);
      setEnabled(true);
      setConfig({ ...f.config, transport: 'cloud', origin: 'https://example.org' });
      await assert.rejects(host.prepare(query), /ENDPOINT_DENIED/);
      assert.equal(f.calls(), before);
      const lexical = await f.engine.search({ ...query.request, requestedMode: 'lexical' });
      assert.equal(lexical.executedMode, 'lexical');
      assert.equal(lexical.status, 'ok');
      await host.close();
      await assert.rejects(host.prepare(query), /DISABLED/);
    } finally {
      await host.close();
    }
  });
});
test('D6 metadata-filtered query and source mutation during HTTP suppress stale result; new preview required', async () => {
  await fixture(async (f) => {
    const { host, rebuild, query } = denseHost(f);
    try {
      await metadataFixture(f);
      const p = await host.prepare(rebuild);
      assert.equal((await host.confirm(p, 'synthetic', token)).status, 'ok');
      const req = {
        ...query,
        request: request('common', 'hybrid', { metadata: { tag: 'approved' } }),
      };
      const good = await host.confirm(await host.prepare(req), 'synthetic', token);
      assert.ok('hits' in good);
      assert.equal(good.executedMode, 'hybrid');
      assert.ok(good.hits.length > 0 && good.hits.every((h) => h.evidence.sourceId === 'a.md'));
      const pending = await host.prepare(req),
        before = f.calls();
      f.onRequest(() => {
        host.invalidate('a.md');
        f.engine.changed('a.md');
      });
      const cancelled = await host.confirm(pending, 'synthetic', token);
      assert.equal(cancelled.status, 'failed');
      assert.ok('hits' in cancelled);
      assert.deepEqual(cancelled.hits, []);
      assert.equal(f.calls(), before + 1);
      await assert.rejects(host.confirm(pending, 'synthetic', token), /DISCLOSURE_DENIED/);
      await f.engine.whenIdle();
      const lexical = await f.engine.search({ ...req.request, requestedMode: 'lexical' });
      assert.equal(lexical.status, 'ok');
    } finally {
      await host.close();
    }
  });
});
test('D6 exact corpus mismatch fails before query disclosure; foreign host preview cannot replay', async () => {
  await fixture(async (f) => {
    const first = denseHost(f),
      second = denseHost(f);
    try {
      const p = await first.host.prepare(first.rebuild);
      await assert.rejects(second.host.confirm(p, 'synthetic', token), /DISCLOSURE_DENIED/);
      assert.equal((await first.host.confirm(p, 'synthetic', token)).status, 'ok');
      const before = f.calls();
      const one = await first.host.prepare({ ...first.query, paths: ['a.md'] });
      const result = await first.host.confirm(one, 'synthetic', token);
      assert.equal(result.status, 'failed');
      assert.equal(f.calls(), before);
      const stale = await first.host.prepare(first.query);
      await first.host.close();
      const fresh = await second.host.prepare(second.query);
      assert.notEqual(fresh.nonce, stale.nonce);
      await assert.rejects(second.host.confirm(stale, 'synthetic', token), /DISCLOSURE_DENIED/);
      assert.equal(f.calls(), before);
    } finally {
      await first.host.close();
      await second.host.close();
    }
  });
});

test('D6 storage admission refuses failed prior writer shutdown and cancellation during admission', async () => {
  await fixture(async (f) => {
    const before = f.calls();
    const blocked = denseHost(f, Date.now, async () => {
      throw new Error('prior writer failed');
    });
    try {
      await assert.rejects(
        blocked.host.confirm(await blocked.host.prepare(blocked.rebuild), 'synthetic', token),
        /NOT_READY/,
      );
      assert.equal(f.calls(), before);
    } finally {
      await blocked.host.close();
    }
    let release!: () => void;
    const waiting = denseHost(
      f,
      Date.now,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    try {
      const pending = waiting.host.confirm(
        await waiting.host.prepare(waiting.rebuild),
        'synthetic',
        token,
      );
      waiting.host.invalidate();
      release();
      await assert.rejects(pending, /CANCELLED/);
      assert.equal(f.calls(), before);
    } finally {
      await waiting.host.close();
    }
  });
});

test('dense machine verification retains its exact physical job until stale corpus read drains', async (t) => {
  await fixture(async (f) => {
    const { host, rebuild, query } = denseHost(f);
    const gate = asynchronousGate();
    const signal = new AbortController().signal;
    try {
      assert.equal(
        (await host.confirm(await host.prepare(rebuild), 'synthetic', token)).status,
        'ok',
      );
      const result = await host.confirm(await host.prepare(query), 'synthetic', token);
      assert.ok('hits' in result && result.status === 'ok');
      const before = f.calls();
      const fence = {
        digest: configDigest('embedding', f.config),
        expiresUnixMs: Date.now() + 300000,
      };
      const verified = await host.verifyMachineResult(query, fence, result, signal);
      assert.equal(verified(), true);
      const original = f.engine.captureDenseCorpus.bind(f.engine);
      let hold = true;
      t.mock.method(
        f.engine,
        'captureDenseCorpus',
        async (...args: Parameters<typeof original>) => {
          const lease = await original(...args);
          if (hold) {
            hold = false;
            gate.enter();
            await gate.held;
          }
          return lease;
        },
      );
      const stale = assert.rejects(
        host.verifyMachineResult(query, fence, result, signal),
        /SOURCE_STALE/,
      );
      await gate.entered;
      host.invalidate();
      assert.equal(verified(), false);
      await assert.rejects(host.prepare(query), /QUOTA_EXCEEDED/);
      gate.release();
      await stale;
      const fresh = await host.verifyMachineResult(query, fence, result, signal);
      assert.equal(fresh(), true);
      assert.equal(verified(), false);
      assert.equal(f.calls(), before);
      const next = await host.prepare(query);
      assert.ok(host.isPreviewCurrent(next));
      assert.equal(fresh(), false);
    } finally {
      gate.release();
      await host.close();
    }
  });
});
