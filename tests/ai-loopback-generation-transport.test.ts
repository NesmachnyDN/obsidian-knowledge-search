import { assertLateSocketTimeout } from './helpers/loopback-timeout-fixture';
import { requestArrival, assertQuotaThenCancel } from './helpers/loopback-provider-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindActiveDeadline } from '../plugin/src/ai/active-deadline';
import { LoopbackGenerationTransport } from '../plugin/src/ai/loopback-generation';
import { token, input, model, context, good, reply, fixture } from './helpers/generation-fixture';

test('generation uses actual loopback chat-completions request, structured output and ordinal-only evidence', async () => {
  let body: Record<string, unknown> | undefined;
  await fixture(
    async (cfg) => {
      const result = await new LoopbackGenerationTransport().generate(cfg, input, token, context());
      assert.deepEqual(result, [
        { kind: 'quotation', text: 'original evidence', citationIds: [0] },
        { kind: 'inference', text: 'The requirements may be related.', citationIds: [0, 1] },
      ]);
      assert.equal(body?.model, model);
      assert.equal(body?.stream, false);
      assert.equal(body?.max_tokens, 32);
      assert.equal(Object.hasOwn(body!, 'tools'), false);
      assert.deepEqual(JSON.parse((body!.messages as { content: string }[])[1]!.content), {
        question: input.query,
        passages: input.passages,
      });
      assert.equal((body!.response_format as { type: string }).type, 'json_schema');
    },
    (req, res) => {
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer ' + token);
      let wire = '';
      req.on('data', (chunk) => {
        wire += String(chunk);
      });
      req.on('end', () => {
        body = JSON.parse(wire);
        reply(res, good());
      });
    },
  );
});
test('reject fabricated quote, unknown/duplicate/empty citations, wrong model, truncation, tools, token excess', async () => {
  const cases: [unknown, string][] = [
    [good([{ kind: 'quotation', text: 'invented', citationIds: [0] }]), 'INVALID_RESPONSE'],
    [
      good([{ kind: 'quotation', text: 'original evidence', citationIds: [0, 1] }]),
      'INVALID_RESPONSE',
    ],
    [good([{ kind: 'inference', text: 'x', citationIds: [2] }]), 'INVALID_RESPONSE'],
    [good([{ kind: 'inference', text: 'x', citationIds: [0, 0] }]), 'INVALID_RESPONSE'],
    [good([{ kind: 'inference', text: 'x', citationIds: [] }]), 'INVALID_RESPONSE'],
    [good([{ kind: 'inference', text: 'x', citationIds: [0], path: 'fake' }]), 'INVALID_RESPONSE'],
    [{ ...good(), model: 'wrong' }, 'MODEL_MISMATCH'],
    [{ ...good(), usage: { completion_tokens: 33 } }, 'INVALID_RESPONSE'],
    [
      { ...good(), choices: [{ ...good().choices[0], finish_reason: 'length' }] },
      'INVALID_RESPONSE',
    ],
    [
      {
        ...good(),
        choices: [
          { ...good().choices[0], message: { ...good().choices[0]!.message, tool_calls: [] } },
        ],
      },
      'INVALID_RESPONSE',
    ],
    [
      {
        ...good(),
        choices: [{ ...good().choices[0], message: { role: 'assistant', content: 'not json' } }],
      },
      'INVALID_RESPONSE',
    ],
  ];
  let count = 0;
  await fixture(
    async (cfg) => {
      const t = new LoopbackGenerationTransport();
      for (const [, message] of cases)
        await assert.rejects(t.generate(cfg, input, token, context()), { message });
      assert.deepEqual(await t.generate(cfg, input, token, context()), []);
    },
    (req, res) => {
      req.resume();
      reply(res, cases[count++]?.[0] ?? good([]));
    },
  );
});

test('generation endpoint denial, authorization, rate limit, abort and no fallback', async () => {
  let calls = 0;
  const { arrive: received, waiting } = requestArrival();
  await fixture(
    async (cfg) => {
      const gen = new LoopbackGenerationTransport();
      await assert.rejects(
        gen.generate(
          { ...cfg, transport: 'cloud', origin: 'https://api.example.com' },
          input,
          token,
          context(),
        ),
        { message: 'ENDPOINT_DENIED' },
      );
      await assert.rejects(gen.generate(cfg, input, '', context()), { message: 'UNAUTHENTICATED' });
      await assert.rejects(gen.generate(cfg, input, token, context()), { message: 'FORBIDDEN' });
      await assert.rejects(gen.generate(cfg, input, token, context()), { message: 'RATE_LIMITED' });
      const abort = new AbortController();
      const pending = gen.generate(cfg, input, token, context(abort.signal));
      await assertQuotaThenCancel(waiting, pending, abort, () =>
        gen.generate(cfg, input, token, context()),
      );
      assert.equal(calls, 3);
    },
    (req, res) => {
      req.resume();
      calls++;
      if (calls === 1) reply(res, {}, 403);
      else if (calls === 2) reply(res, {}, 429);
      else received();
    },
  );
});

test('B-R2-ERR-01: shared generation transport preserves timeout on late socket error', async (t) => {
  await assertLateSocketTimeout(t, fixture, 2000, (cfg, wall) => {
    const budget = bindActiveDeadline(
      { signal: new AbortController().signal, deadlineUnixMs: wall + cfg.limits.timeoutMs },
      cfg.limits.timeoutMs,
    );
    return new LoopbackGenerationTransport().generate(cfg, input, token, budget);
  });
});
