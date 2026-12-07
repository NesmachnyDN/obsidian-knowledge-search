import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LookupFunction, AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  cloudHttpsSocket,
  pinnedCloudAddress,
  publicCloudAddress,
} from '../plugin/src/ai/cloud-https';
import {
  BoundedJsonTransport,
  CloudDispatchAuthority,
  LoopbackJsonTransport,
} from '../plugin/src/ai/loopback-json';
import { bindActiveDeadline } from '../plugin/src/ai/active-deadline';
import { ProviderFailure, type CallContext, type ProviderConfig } from '../plugin/src/ai/contracts';

const origin = 'https://embedding.example';
const config: ProviderConfig = {
  state: 'configured',
  transport: 'cloud',
  origin,
  identity: { model: 'synthetic', revision: 'v1' },
  limits: {
    timeoutMs: 2500,
    maxInputBytes: 4096,
    maxCandidates: 10,
    maxOutputTokens: 32,
    maxConcurrent: 1,
  },
};
const token = 'synthetic-token';
type Binding = {
  origin: string;
  path: string;
  bodySha256: string;
  deadlineUnixMs: number;
};
type Policy = NonNullable<Parameters<BoundedJsonTransport['sendBounded']>[5]>;
const bodyHash = createHash('sha256').update('{"input":["synthetic"]}').digest('hex');
const policy = (context: CallContext, allowedOrigin = origin): Policy =>
  new CloudDispatchAuthority(allowedOrigin, '/v1/embeddings', bodyHash, context);
class TestTransport extends BoundedJsonTransport {
  async run(
    value = config,
    gate: ((context: CallContext) => Policy) | null = policy,
    signal = new AbortController().signal,
    bearer = token,
  ) {
    const context = bindActiveDeadline(
      { signal, deadlineUnixMs: Date.now() + value.limits.timeoutMs },
      value.limits.timeoutMs,
    );
    return this.sendBounded(
      value,
      '/v1/embeddings',
      { input: ['synthetic'] },
      bearer,
      context,
      gate?.(context),
    );
  }
}

test('cloud DNS denies non-public and mixed addresses without fallback', () => {
  for (const address of [
    '0.1.2.3',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.31.0.1',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.0.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::ffff:8.8.8.8',
    'invalid',
  ]) {
    assert.equal(publicCloudAddress(address), false, address);
    assert.throws(() => pinnedCloudAddress(['8.8.8.8', address]), {
      message: 'ENDPOINT_DENIED',
    });
  }
  assert.equal(pinnedCloudAddress(['8.8.8.8', '1.1.1.1']), '8.8.8.8');
  for (const answers of [[], Array(17).fill('8.8.8.8'), Array<string>(1)])
    assert.throws(() => pinnedCloudAddress(answers), {
      message: 'ENDPOINT_DENIED',
    });
  for (const endpoint of [
    'http://embedding.example',
    'https://embedding.example/path',
    'https://other.example',
  ])
    assert.throws(() => cloudHttpsSocket(endpoint, origin, () => undefined), {
      message: 'ENDPOINT_DENIED',
    });
});

type TlsFixtureSettings = {
  answers: string[];
  trust: boolean;
  beforeDnsReply?: () => void;
  afterIdentity?: () => void;
};
/** Test-only substitution after the production DNS check. Real TLS verification
 * stays enabled; the only additional trust root is a disposable test CA. */
function installLocalTls(
  t: TestContext,
  port: number,
  certificate: Buffer,
  settings: TlsFixtureSettings,
) {
  t.mock.method(
    dns.Resolver.prototype,
    'resolve4',
    (_name: string, callback: (error: null, addresses: string[]) => void) => {
      queueMicrotask(() => {
        settings.beforeDnsReply?.();
        callback(null, settings.answers);
      });
    },
  );
  const request = https.request;
  t.mock.method(
    https,
    'request',
    (url: URL, options: https.RequestOptions, callback: (res: IncomingMessage) => void) => {
      assert.equal(url.protocol, 'https:');
      assert.equal(url.pathname, '/v1/embeddings');
      const agent = options.agent as https.Agent;
      const opts = agent.options as https.AgentOptions;
      assert.equal(opts.rejectUnauthorized, true);
      assert.equal(opts.minVersion, 'TLSv1.2');
      assert.equal(opts.servername, url.hostname);
      assert.equal(opts.family, 4);
      assert.equal(opts.autoSelectFamily, false);
      const approvedLookup = opts.lookup!;
      const fixtureLookup: LookupFunction = (name, lookupOptions, done) => {
        approvedLookup(name, lookupOptions, (error, address, family) => {
          if (error) done(error, address, family);
          else {
            assert.equal(address, '8.8.8.8');
            done(null, '127.0.0.1', 4);
          }
        });
      };
      opts.lookup = fixtureLookup;
      const checkIdentity = opts.checkServerIdentity!;
      opts.checkServerIdentity = (hostname, cert) => {
        const error = checkIdentity(hostname, cert);
        settings.afterIdentity?.();
        return error;
      };
      if (settings.trust) opts.ca = certificate;
      return request(url, { ...options, port }, callback);
    },
  );
}

async function tlsFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'oks-https-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = join(dir, 'key.pem'),
    cert = join(dir, 'cert.pem');
  const generated = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=embedding.example',
      '-addext',
      'subjectAltName=DNS:embedding.example',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore', timeout: 10000 },
  );
  assert.equal(generated.status, 0, 'disposable TLS fixture certificate generation');
  const certificate = readFileSync(cert);
  const settings: TlsFixtureSettings = { answers: ['8.8.8.8'], trust: true };
  let requests = 0;
  let receivedBytes = 0;
  let respond = (res: ServerResponse) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  };
  const server = https.createServer({ key: readFileSync(key), cert: certificate }, (req, res) => {
    requests++;
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    req.resume();
    respond(res);
  });
  server.on('secureConnection', (socket) => {
    socket.on('data', (chunk: Buffer) => {
      receivedBytes += chunk.length;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  installLocalTls(t, (server.address() as AddressInfo).port, certificate, settings);
  return {
    settings,
    calls: () => requests,
    bytes: () => receivedBytes,
    respond: (handler: typeof respond) => {
      respond = handler;
    },
  };
}

test('shared HTTPS transport enforces origin, TLS, DNS and redirect boundaries', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  assert.deepEqual(await transport.run(), { ok: true });
  assert.equal(fixture.calls(), 1);
  await assert.rejects(transport.run({ ...config, origin: 'https://other.example' }), {
    message: 'ENDPOINT_DENIED',
  });
  await assert.rejects(
    transport.run(config, (context) => {
      const authority = policy(context);
      authority.revoke();
      return authority;
    }),
    { message: 'DISCLOSURE_DENIED' },
  );
  await assert.rejects(transport.run(config, policy, new AbortController().signal, ''), {
    message: 'UNAUTHENTICATED',
  });
  await assert.rejects(
    new LoopbackJsonTransport().send(config, '/v1/embeddings', {}, token, {
      signal: new AbortController().signal,
      deadlineUnixMs: Date.now() + 1000,
    }),
    { message: 'ENDPOINT_DENIED' },
  );
  fixture.settings.answers = ['8.8.8.8', '127.0.0.1'];
  await assert.rejects(transport.run(), { message: 'ENDPOINT_DENIED' });
  fixture.settings.answers = ['8.8.8.8'];
  fixture.settings.trust = false;
  await assert.rejects(transport.run(), { message: 'NETWORK' });
  fixture.settings.trust = true;
  const wrong = 'https://wrong.example';
  await assert.rejects(
    transport.run({ ...config, origin: wrong }, (context) => policy(context, wrong)),
    { message: 'NETWORK' },
  );
  assert.equal(fixture.calls(), 1);
  fixture.respond((res) => {
    res.writeHead(302, { location: 'https://other.example' });
    res.end();
  });
  await assert.rejects(transport.run(), { message: 'ENDPOINT_DENIED' });
  assert.equal(fixture.calls(), 2);
});

test('shared HTTPS transport preserves bounded response, concurrency and cancellation', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  fixture.respond((res) => {
    res.setHeader('content-type', 'application/json');
    res.end('bad json');
  });
  await assert.rejects(transport.run(), { message: 'INVALID_RESPONSE' });
  fixture.respond((res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('content-length', 1048577);
    res.end();
  });
  await assert.rejects(transport.run(), { message: 'INVALID_RESPONSE' });
  let arrive!: () => void;
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  fixture.respond(() => arrive());
  const controller = new AbortController();
  const pending = transport.run(config, policy, controller.signal);
  const rejected = assert.rejects(pending, { message: 'CANCELLED' });
  await arrived;
  await assert.rejects(new TestTransport().run(), {
    message: 'QUOTA_EXCEEDED',
  });
  controller.abort();
  await rejected;
  assert.equal(fixture.calls(), 3);
});

test('cloud transport binds exact wire bytes and rejects revoked results and missing policy', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  await assert.rejects(transport.run(config, null), {
    message: 'ENDPOINT_DENIED',
  });
  assert.equal(fixture.calls(), 0);
  let authority!: Policy;
  const bindings: Binding[] = [];
  const original = CloudDispatchAuthority.assertCurrent;
  t.mock.method(CloudDispatchAuthority, 'assertCurrent', (...args: Parameters<typeof original>) => {
    bindings.push(args[1]);
    return original(...args);
  });
  fixture.respond((res) => {
    authority.revoke();
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  });
  await assert.rejects(
    transport.run(config, (context) => (authority = policy(context))),
    { message: 'DISCLOSURE_DENIED' },
  );
  assert.equal(bindings.length, 4);
  for (const binding of bindings) {
    assert.equal(binding, bindings[0]);
    assert.ok(Object.isFrozen(binding));
  }
  assert.equal(bindings[0]?.origin, origin);
  assert.equal(bindings[0]?.path, '/v1/embeddings');
  assert.equal(
    bindings[0]?.bodySha256,
    createHash('sha256').update('{"input":["synthetic"]}').digest('hex'),
  );
  assert.equal(Number.isSafeInteger(bindings[0]?.deadlineUnixMs), true);
  assert.equal(fixture.calls(), 1);
  fixture.respond(() => {});
  await assert.rejects(transport.run({ ...config, limits: { ...config.limits, timeoutMs: 250 } }), {
    message: 'TIMEOUT',
  });
});

test('expired, cancelled or revoked cloud operations never release HTTP bytes at DNS or TLS', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  const wall = Date.now.bind(Date);
  let offset = 0;
  t.mock.method(Date, 'now', () => wall() + offset);
  // Deterministically cross the deadline inside the async callback, before
  // a timer can run. The same fixture also delivers late cancelled callbacks.
  for (const boundary of ['beforeDnsReply', 'afterIdentity'] as const) {
    for (const reason of ['TIMEOUT', 'CANCELLED', 'DISCLOSURE_DENIED'] as const) {
      const controller = new AbortController();
      let authority!: Policy;
      fixture.settings[boundary] = () => {
        if (reason === 'TIMEOUT') offset = config.limits.timeoutMs + 1;
        else if (reason === 'CANCELLED') controller.abort();
        else authority.revoke();
      };
      await assert.rejects(
        transport.run(config, (context) => (authority = policy(context)), controller.signal),
        { message: reason },
      );
      offset = 0;
      delete fixture.settings[boundary];
      assert.equal(fixture.calls(), 0, boundary + ' ' + reason);
      assert.equal(fixture.bytes(), 0, boundary + ' ' + reason + ' HTTP bytes');
    }
  }
  // An accepted request proves the fixture is still live and drains the
  // preceding connection events without relying on a sleep.
  assert.deepEqual(await transport.run(), { ok: true });
  assert.equal(fixture.calls(), 1);
  assert.ok(fixture.bytes() > 0);
});

test('cloud dispatch rejects executable structural authorities without invoking them', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  type Assertion = typeof CloudDispatchAuthority.assertCurrent;
  const asyncAssignable: (() => Promise<void>) extends Assertion ? true : false = false;
  const voidAssignable: (() => void) extends Assertion ? true : false = false;
  const socketAsync: (() => Promise<void>) extends Parameters<typeof cloudHttpsSocket>[2]
    ? true
    : false = false;
  const structuralAssignable: {
    allowedOrigin: string;
    assertCurrent: () => undefined;
  } extends Policy
    ? true
    : false = false;
  assert.equal(asyncAssignable, false);
  assert.equal(voidAssignable, false);
  assert.equal(socketAsync, false);
  assert.equal(structuralAssignable, false);
  let calls = 0,
    thenAccesses = 0,
    speciesAccesses = 0;
  class BadSpecies extends Promise<never> {
    static get [Symbol.species](): PromiseConstructor {
      speciesAccesses++;
      throw new Error('synthetic species');
    }
  }
  const thenable = (throwOnRead: boolean) =>
    new Proxy(
      {},
      {
        get(_target, key) {
          if (key !== 'then') return undefined;
          thenAccesses++;
          if (throwOnRead) throw new Error('unexpected then access');
          return () => {
            thenAccesses++;
          };
        },
      },
    );
  const invalid = [
    () => Promise.reject(new ProviderFailure('DISCLOSURE_DENIED')),
    () => Promise.resolve(undefined),
    () => thenable(true),
    () => thenable(false),
    () => ({}),
    () => true,
    () => null,
    () => new BadSpecies((_resolve, reject) => reject(new Error('synthetic rejection'))),
  ];
  // Every formerly accepted callback shape, including ones designed to become
  // invalid only at DNS, TLS or publication, now fails nominal admission.
  for (const boundary of [1, 2, 3, 4]) {
    for (const makeResult of invalid) {
      const forged = {
        allowedOrigin: origin,
        assertCurrent: () => (++calls === boundary ? makeResult() : undefined),
      };
      await assert.rejects(
        transport.run(config, () => forged as unknown as Policy),
        { message: 'ENDPOINT_DENIED' },
      );
      assert.equal(calls, 0);
      assert.equal(fixture.calls(), 0);
      assert.equal(fixture.bytes(), 0);
    }
  }
  assert.equal(thenAccesses, 0);
  assert.equal(speciesAccesses, 0);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(await transport.run(), { ok: true });
});

test('cloud authority is nominal, exact and non-virtual', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  const invalid: ((context: CallContext) => Policy)[] = [
    (context) => new CloudDispatchAuthority(origin, '/v1/rerank', bodyHash, context),
    (context) => new CloudDispatchAuthority(origin, '/v1/embeddings', '0'.repeat(64), context),
    (context) => policy({ ...context }),
  ];
  for (const gate of invalid)
    await assert.rejects(transport.run(config, gate), { message: 'DISCLOSURE_DENIED' });
  await assert.rejects(
    transport.run(config, (context) => new Proxy(policy(context), {})),
    { message: 'ENDPOINT_DENIED' },
  );
  let calls = 0;
  class UnexpectedAuthority extends CloudDispatchAuthority {
    assertCurrent() {
      calls++;
      return Promise.reject(new Error('must never be invoked'));
    }
  }
  assert.equal(fixture.bytes(), 0);
  assert.deepEqual(
    await transport.run(
      config,
      (context) => new UnexpectedAuthority(origin, '/v1/embeddings', bodyHash, context),
    ),
    { ok: true },
  );
  assert.equal(calls, 0);
  assert.equal(fixture.calls(), 1);
});

type TerminalScenario = 'CANCELLED' | 'TIMEOUT' | 'cancel-then-expire' | 'expire-then-cancel';
function triggerTerminal(
  scenario: TerminalScenario,
  controller: AbortController,
  expire: () => void,
): void {
  if (scenario === 'CANCELLED' || scenario === 'cancel-then-expire') {
    controller.abort();
    if (scenario === 'cancel-then-expire') expire();
    return;
  }
  expire();
  if (scenario === 'expire-then-cancel') controller.abort();
}

test('first terminal cause wins across all dispatch assertions on return and throw', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  const original = CloudDispatchAuthority.assertCurrent;
  const wall = Date.now.bind(Date);
  let offset = 0;
  t.mock.method(Date, 'now', () => wall() + offset);
  const scenarios: TerminalScenario[] = [
    'CANCELLED',
    'TIMEOUT',
    'cancel-then-expire',
    'expire-then-cancel',
  ];
  for (const boundary of [1, 2, 3, 4]) {
    for (const scenario of scenarios) {
      for (const outcome of ['return', 'throw', 'invalid-return'] as const) {
        const controller = new AbortController();
        const before = fixture.calls(),
          bytes = fixture.bytes();
        let checks = 0;
        const reason =
          scenario === 'CANCELLED' || scenario === 'cancel-then-expire' ? 'CANCELLED' : 'TIMEOUT';
        const mock = t.mock.method(
          CloudDispatchAuthority,
          'assertCurrent',
          (...args: Parameters<typeof original>) => {
            if (++checks === boundary) {
              triggerTerminal(scenario, controller, () => {
                offset = config.limits.timeoutMs + 1;
              });
              if (outcome === 'throw') args[0].revoke();
              if (outcome === 'invalid-return') return true as unknown as undefined;
            }
            return original(...args);
          },
        );
        try {
          await assert.rejects(transport.run(config, policy, controller.signal), {
            message: reason,
          });
          assert.equal(checks, boundary);
          assert.equal(fixture.calls(), before + (boundary === 4 ? 1 : 0));
          if (boundary < 4) assert.equal(fixture.bytes(), bytes);
          else assert.ok(fixture.bytes() > bytes);
        } finally {
          mock.mock.restore();
          offset = 0;
        }
      }
    }
  }
  assert.deepEqual(await transport.run(), { ok: true });
});

test('unexpected internal synchronous return denies without dispatch or publication', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  const original = CloudDispatchAuthority.assertCurrent;
  for (const boundary of [1, 2, 3, 4]) {
    let checks = 0;
    const before = fixture.calls(),
      bytes = fixture.bytes();
    const mock = t.mock.method(
      CloudDispatchAuthority,
      'assertCurrent',
      (...args: Parameters<typeof original>) =>
        ++checks === boundary ? (true as unknown as undefined) : original(...args),
    );
    try {
      await assert.rejects(transport.run(), { message: 'DISCLOSURE_DENIED' });
      assert.equal(checks, boundary);
      assert.equal(fixture.calls(), before + (boundary === 4 ? 1 : 0));
      if (boundary < 4) assert.equal(fixture.bytes(), bytes);
      else assert.ok(fixture.bytes() > bytes);
    } finally {
      mock.mock.restore();
    }
  }
  assert.deepEqual(await transport.run(), { ok: true });
});
