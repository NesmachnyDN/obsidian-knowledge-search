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
import { BoundedJsonTransport, LoopbackJsonTransport } from '../plugin/src/ai/loopback-json';
import { ProviderFailure, type ProviderConfig } from '../plugin/src/ai/contracts';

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
const policy: Policy = {
  allowedOrigin: origin,
  assertCurrent() {
    return undefined;
  },
};
class TestTransport extends BoundedJsonTransport {
  run(
    value = config,
    gate: typeof policy | null = policy,
    signal = new AbortController().signal,
    bearer = token,
  ) {
    return this.sendBounded(
      value,
      '/v1/embeddings',
      { input: ['synthetic'] },
      bearer,
      { signal, deadlineUnixMs: Date.now() + value.limits.timeoutMs },
      gate ?? undefined,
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
    transport.run(config, {
      ...policy,
      assertCurrent() {
        throw new ProviderFailure('DISCLOSURE_DENIED');
      },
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
    transport.run({ ...config, origin: wrong }, { ...policy, allowedOrigin: wrong }),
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
  let current = true;
  const bindings: Binding[] = [];
  fixture.respond((res) => {
    current = false;
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  });
  await assert.rejects(
    transport.run(config, {
      allowedOrigin: origin,
      assertCurrent(binding) {
        bindings.push(binding);
        if (!current) throw new ProviderFailure('DISCLOSURE_DENIED');
        return undefined;
      },
    }),
    { message: 'DISCLOSURE_DENIED' },
  );
  assert.equal(bindings.length, 4);
  for (const binding of bindings) assert.deepEqual(binding, bindings[0]);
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
      let current = true;
      fixture.settings[boundary] = () => {
        if (reason === 'TIMEOUT') offset = config.limits.timeoutMs + 1;
        else if (reason === 'CANCELLED') controller.abort();
        else current = false;
      };
      await assert.rejects(
        transport.run(
          config,
          {
            ...policy,
            assertCurrent() {
              if (!current) throw new ProviderFailure('DISCLOSURE_DENIED');
              return undefined;
            },
          },
          controller.signal,
        ),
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

test('cloud dispatch requires synchronous undefined at every assertion boundary', async (t) => {
  const fixture = await tlsFixture(t);
  const transport = new TestTransport();
  type Assertion = typeof policy.assertCurrent;
  const asyncAssignable: (() => Promise<void>) extends Assertion ? true : false = false;
  const voidAssignable: (() => void) extends Assertion ? true : false = false;
  assert.equal(asyncAssignable, false);
  const socketAsync: (() => Promise<void>) extends Parameters<typeof cloudHttpsSocket>[2]
    ? true
    : false = false;
  assert.equal(voidAssignable, false);
  assert.equal(socketAsync, false);
  let thenAccesses = 0;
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
  ];
  // Initial admission, completed DNS, authenticated TLS, result publication.
  for (const boundary of [1, 2, 3, 4]) {
    for (const makeResult of invalid) {
      let checks = 0;
      const before = fixture.calls();
      const bytes = fixture.bytes();
      const gate = {
        ...policy,
        assertCurrent: (() => (++checks === boundary ? makeResult() : undefined)) as Assertion,
      };
      await assert.rejects(transport.run(config, gate), {
        message: 'DISCLOSURE_DENIED',
      });
      assert.equal(checks, boundary);
      assert.equal(fixture.calls(), before + (boundary === 4 ? 1 : 0));
      if (boundary < 4) assert.equal(fixture.bytes(), bytes);
      else assert.ok(fixture.bytes() > bytes);
    }
  }
  assert.equal(thenAccesses, 0);
  assert.equal(fixture.calls(), invalid.length);
  const dispatchedBytes = fixture.bytes();
  // Rejection handlers must have run and the operation slot must be reusable.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(await transport.run(), { ok: true });
  assert.equal(fixture.calls(), invalid.length + 1);
  assert.equal(dispatchedBytes, (fixture.bytes() - dispatchedBytes) * invalid.length);
});
