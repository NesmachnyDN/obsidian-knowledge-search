import { Agent, request, type ClientRequest } from 'node:http';
import {
  remainingOperationMs,
  expireActiveDeadline,
  deadlineFailure,
  bindActiveDeadline,
} from './active-deadline';
import { cloudHttpsSocket, dispatchCloudBody } from './cloud-https';
import { hash } from '../standalone/contracts';
import { parsePreference } from './config';
import {
  isBearerToken,
  ProviderFailure,
  type CallContext,
  type ProviderConfig,
  type AuthorizedCandidates,
} from './contracts';

const MAX_WIRE_BYTES = 128 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
// One in-flight HTTP operation per canonical origin and role endpoint, shared
// by Search, Settings and replacement plugin instances during reload.
// The key contains no model inputs or credentials and is removed on settlement.
const activeKey = Symbol.for('oks.loopback.active-requests.v1');
const host = globalThis as typeof globalThis & { [activeKey]?: Set<string> };
const activeRequests = (host[activeKey] ??= new Set<string>());

const fail = (code: ConstructorParameters<typeof ProviderFailure>[0]): never => {
  throw new ProviderFailure(code);
};
/** Only the local HTTP pilot. HTTPS/cloud need a separate authenticated endpoint policy. */
export function pilotConfig(value: ProviderConfig): ProviderConfig {
  const config = parsePreference(value);
  if (config.state !== 'configured') return fail('CONFIG_INVALID');
  if (config.transport !== 'local' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(config.origin))
    return fail('ENDPOINT_DENIED');
  return config;
}
/** The server must expose the exact revision-pinned alias, not merely a family name. */
export const servedAlias = (config: ProviderConfig): string =>
  config.identity.model + '@' + config.identity.revision;

const textBytes = (text: unknown, max: number): number => {
  if (
    typeof text !== 'string' ||
    !text.length ||
    text.length > max ||
    text.includes('\0') ||
    Buffer.from(text, 'utf8').toString('utf8') !== text
  )
    return fail('LIMIT_EXCEEDED');
  const bytes = Buffer.byteLength(text);
  if (bytes > max) return fail('LIMIT_EXCEEDED');
  return bytes;
};

type ProviderPath = '/v1/rerank' | '/v1/chat/completions' | '/v1/embeddings';
export function checkedCandidates(config: ProviderConfig, input: AuthorizedCandidates): string[] {
  if (
    !Array.isArray(input.passages) ||
    input.passages.length < 1 ||
    input.passages.length > config.limits.maxCandidates
  )
    return fail('LIMIT_EXCEEDED');
  let total = textBytes(input.query, config.limits.maxInputBytes);
  return input.passages.map((row, i) => {
    if (row.id !== i) return fail('INVALID_RESPONSE');
    total += textBytes(row.text, config.limits.maxInputBytes - total);
    return row.text;
  });
}
/** Exact wire encoding and size admission, also used by offline batch preflight. */
export function checkedJsonBody(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  if (body.length > MAX_WIRE_BYTES) return fail('LIMIT_EXCEEDED');
  return body;
}
/** Metadata for the trusted host to check against its exact approved operation. */
type CloudDispatchBinding = Readonly<{
  origin: string;
  path: ProviderPath;
  bodySha256: string;
  deadlineUnixMs: number;
}>;
/** The trusted caller supplies exact, already-admitted operation data, never
 * executable authority callbacks. This is a transport binding, not a grant
 * issuer. The future caller must own policy, consent, budget and revocation. */
export class CloudDispatchAuthority {
  readonly #binding: CloudDispatchBinding;
  readonly #context: CallContext;
  #revoked = false;

  constructor(origin: string, path: ProviderPath, bodySha256: string, context: CallContext) {
    this.#binding = Object.freeze({
      origin,
      path,
      bodySha256,
      deadlineUnixMs: context.deadlineUnixMs,
    });
    this.#context = context;
    Object.freeze(this);
  }

  revoke(): void {
    this.#revoked = true;
  }

  static allowsOrigin(authority: unknown, origin: string): authority is CloudDispatchAuthority {
    return (
      typeof authority === 'object' &&
      authority !== null &&
      #binding in authority &&
      authority.#binding.origin === origin
    );
  }

  // Non-virtual: no caller-supplied method, getter, thenable or Promise result.
  static assertCurrent(
    authority: CloudDispatchAuthority,
    binding: CloudDispatchBinding,
    context: CallContext,
  ): undefined {
    if (
      !CloudDispatchAuthority.allowsOrigin(authority, binding.origin) ||
      authority.#revoked ||
      authority.#context !== context ||
      authority.#binding.path !== binding.path ||
      authority.#binding.bodySha256 !== binding.bodySha256 ||
      authority.#binding.deadlineUnixMs !== binding.deadlineUnixMs
    )
      return fail('DISCLOSURE_DENIED');
    return undefined;
  }
}
type CloudDispatch = Readonly<{
  allowedOrigin: string;
  assertCurrent(): undefined;
}>;
function bindCloudDispatch(
  cloud: CloudDispatchAuthority,
  origin: string,
  path: ProviderPath,
  body: Buffer,
  context: CallContext,
): CloudDispatch {
  const binding = Object.freeze({
    origin,
    path,
    bodySha256: hash(body),
    deadlineUnixMs: context.deadlineUnixMs,
  });
  return Object.freeze({
    allowedOrigin: origin,
    assertCurrent() {
      remainingOperationMs(context);
      try {
        if (CloudDispatchAuthority.assertCurrent(cloud, binding, context) !== undefined)
          return fail('DISCLOSURE_DENIED');
        return undefined;
      } finally {
        // On both success and failure the existing operation owns terminal
        // precedence, including synchronous expiry or cancellation mid-check.
        remainingOperationMs(context);
      }
    },
  });
}
function socketFor(origin: string, assertDispatch: () => undefined, cloud?: CloudDispatch) {
  if (cloud) return cloudHttpsSocket(origin, cloud.allowedOrigin, assertDispatch);
  const agent = new Agent({ keepAlive: false });
  return { agent, request, dispose: () => agent.destroy() };
}

function transportConfig(value: ProviderConfig, cloud?: CloudDispatchAuthority): ProviderConfig {
  const parsed = parsePreference(value);
  if (parsed.state !== 'configured') return fail('CONFIG_INVALID');
  if (parsed.transport === 'local') {
    if (cloud) return fail('ENDPOINT_DENIED');
    return pilotConfig(parsed);
  }
  if (!CloudDispatchAuthority.allowsOrigin(cloud, parsed.origin)) return fail('ENDPOINT_DENIED');
  return parsed;
}

/** Shared internal wire owner. Cloud callers must be separately admitted by
 * trusted host code, with budget reservation and a revocable operation signal.
 * No production cloud caller is installed. */
export abstract class BoundedJsonTransport {
  private busy = false;
  protected async sendBounded(
    value: ProviderConfig,
    path: ProviderPath,
    payload: unknown,
    token: string,
    context: CallContext,
    cloud?: CloudDispatchAuthority,
  ): Promise<unknown> {
    const config = transportConfig(value, cloud);
    if (cloud) context = bindActiveDeadline(context, config.limits.timeoutMs);
    if (!['/v1/rerank', '/v1/chat/completions', '/v1/embeddings'].includes(path))
      return fail('ENDPOINT_DENIED');
    if (context.signal.aborted) remainingOperationMs(context);
    if (!Number.isSafeInteger(context.deadlineUnixMs)) return fail('CONFIG_INVALID');
    if (!isBearerToken(token)) return fail('UNAUTHENTICATED');
    const key = config.origin + path;
    if (this.busy || activeRequests.has(key)) return fail('QUOTA_EXCEEDED');
    const body = checkedJsonBody(payload);
    const timeout = Math.min(config.limits.timeoutMs, remainingOperationMs(context));
    this.busy = true;
    activeRequests.add(key);
    try {
      const dispatch = cloud
        ? bindCloudDispatch(cloud, config.origin, path, body, context)
        : undefined;
      const result = await this.post(config.origin, path, body, token, context, timeout, dispatch);
      dispatch?.assertCurrent();
      return result;
    } finally {
      this.busy = false;
      activeRequests.delete(key);
    }
  }
  private post(
    origin: string,
    path: ProviderPath,
    body: Buffer,
    token: string,
    context: CallContext,
    timeout: number,
    cloud?: CloudDispatch,
  ): Promise<unknown> {
    const signal = context.signal;
    const responseLimit = path === '/v1/embeddings' ? 1024 * 1024 : MAX_RESPONSE_BYTES;
    return new Promise((resolve, reject) => {
      // Explicit agent; never use environment proxy/global agent or follow redirects.
      let settled = false;
      const assertDispatch = (): undefined => {
        if (settled) fail('CANCELLED');
        if (cloud) cloud.assertCurrent();
        else remainingOperationMs(context);
        return undefined;
      };
      const socket = socketFor(origin, assertDispatch, cloud);
      let req: ClientRequest | undefined;
      const finish = (error: ProviderFailure | null, result?: unknown): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        req?.destroy();
        socket.dispose();
        const failure = deadlineFailure(context, error ?? undefined);
        if (failure) reject(failure);
        else resolve(result);
      };
      const cancel = (): void => finish(new ProviderFailure('CANCELLED'));
      const timer = setTimeout(() => {
        expireActiveDeadline(context);
        finish(new ProviderFailure('TIMEOUT'));
      }, timeout);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) {
        cancel();
        return;
      }
      try {
        assertDispatch();
        req = socket.request(
          new URL(path, origin),
          {
            method: 'POST',
            agent: socket.agent,
            maxHeaderSize: 8192,
            headers: {
              ...(cloud ? {} : { authorization: 'Bearer ' + token }),
              'content-type': 'application/json',
              accept: 'application/json',
              'content-length': String(body.length),
            },
          },
          (res) => {
            const status = res.statusCode ?? 0;
            if (status !== 200) {
              const code =
                status === 401
                  ? 'UNAUTHENTICATED'
                  : status === 403
                    ? 'FORBIDDEN'
                    : status === 429
                      ? 'RATE_LIMITED'
                      : status >= 500
                        ? 'SERVER_ERROR'
                        : status >= 300 && status < 400
                          ? 'ENDPOINT_DENIED'
                          : 'INVALID_RESPONSE';
              finish(new ProviderFailure(code));
              res.destroy();
              return;
            }
            const length = res.headers['content-length'];
            if (
              !/^application\/json(?:\s*;|$)/i.test(res.headers['content-type'] ?? '') ||
              (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') ||
              (length !== undefined && (!/^\d+$/.test(length) || Number(length) > responseLimit))
            ) {
              finish(new ProviderFailure('INVALID_RESPONSE'));
              res.destroy();
              return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            res.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > responseLimit) {
                finish(new ProviderFailure('LIMIT_EXCEEDED'));
                res.destroy();
              } else chunks.push(chunk);
            });
            res.on('aborted', () => finish(new ProviderFailure('NETWORK')));
            res.on('error', () => finish(new ProviderFailure('NETWORK')));
            res.on('end', () => {
              if (settled) return;
              try {
                finish(
                  null,
                  JSON.parse(
                    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
                  ),
                );
              } catch {
                finish(new ProviderFailure('INVALID_RESPONSE'));
              }
            });
          },
        );
        req.on('error', (error: NodeJS.ErrnoException) =>
          finish(
            error instanceof ProviderFailure
              ? error
              : new ProviderFailure(
                  cloud && error.code === 'ENDPOINT_DENIED' ? 'ENDPOINT_DENIED' : 'NETWORK',
                ),
          ),
        );
        if (cloud) dispatchCloudBody(req, token, body, assertDispatch, finish);
        else req.end(body);
      } catch (error) {
        finish(error instanceof ProviderFailure ? error : new ProviderFailure('NETWORK'));
      }
    });
  }
}

/** Existing public internal pilot adapter; never admits a cloud endpoint. */
export class LoopbackJsonTransport extends BoundedJsonTransport {
  async send(
    value: ProviderConfig,
    path: ProviderPath,
    payload: unknown,
    token: string,
    context: CallContext,
  ): Promise<unknown> {
    return this.sendBounded(pilotConfig(value), path, payload, token, context);
  }
}
