import { Resolver } from 'node:dns';
import type { ClientRequest } from 'node:http';
import { Agent, request } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { checkServerIdentity, TLSSocket } from 'node:tls';
import { validOrigin } from './config';
import { ProviderFailure } from './contracts';

const ipv4Value = (address: string): number =>
  address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0);
// Conservative special-purpose IPv4 exclusions (including documentation,
// benchmarking, transition, private, shared, link-local and multicast ranges).
const deniedRanges = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '192.175.48.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
].map((range) => {
  const [network, prefix] = range.split('/');
  const shift = 32 - Number(prefix);
  return { network: ipv4Value(network!) >>> shift, shift };
});

/** Deliberately IPv4-only: reject special-use networks and never fall back to
 * another DNS result/family after the approved connection attempt. */
export function publicCloudAddress(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const value = ipv4Value(address);
  return !deniedRanges.some(({ network, shift }) => value >>> shift === network);
}

export function pinnedCloudAddress(addresses: readonly string[]): string {
  if (
    !Array.isArray(addresses) ||
    addresses.length < 1 ||
    addresses.length > 16 ||
    !Array.from(addresses).every(publicCloudAddress)
  )
    throw new ProviderFailure('ENDPOINT_DENIED');
  return addresses[0]!;
}

/** Socket policy only, not a provider admission or caller authorization. */
export function cloudHttpsSocket(
  origin: string,
  allowedOrigin: string,
  assertDispatch: () => undefined,
) {
  if (!validOrigin(origin, 'cloud') || origin !== allowedOrigin)
    throw new ProviderFailure('ENDPOINT_DENIED');
  const hostname = new URL(origin).hostname;
  const resolver = new Resolver();
  const denied = () => Object.assign(new Error('ENDPOINT_DENIED'), { code: 'ENDPOINT_DENIED' });
  const lookup: LookupFunction = (name, options, callback) => {
    if (name !== hostname || options.family !== 4 || options.all) {
      callback(denied(), '', 4);
      return;
    }
    resolver.resolve4(hostname, (error, answers) => {
      if (error) {
        callback(error, '', 4);
        return;
      }
      let address: string;
      try {
        assertDispatch();
        address = pinnedCloudAddress(answers);
      } catch (failure) {
        callback(failure instanceof ProviderFailure ? failure : denied(), '', 4);
        return;
      }
      callback(null, address, 4);
    });
  };
  const agent = new Agent({
    keepAlive: false,
    maxCachedSessions: 0,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    checkServerIdentity,
    servername: hostname,
    family: 4,
    autoSelectFamily: false,
    lookup,
  });
  return {
    agent,
    request,
    dispose(): void {
      resolver.cancel();
      agent.destroy();
    },
  };
}

/** A fresh TLS connection may resolve or authenticate after its operation has
 * expired, before the timer callback runs. Do not queue any HTTP bytes until
 * the verified socket and the exact operation are both current. */
export function dispatchCloudBody(
  req: ClientRequest,
  token: string,
  body: Buffer,
  assertDispatch: () => undefined,
  fail: (error: ProviderFailure) => void,
): void {
  req.once('socket', (socket) => {
    if (!(socket instanceof TLSSocket)) {
      fail(new ProviderFailure('NETWORK'));
      return;
    }
    socket.once('secureConnect', () => {
      try {
        if (req.destroyed || !socket.authorized) throw new ProviderFailure('NETWORK');
        assertDispatch();
        req.setHeader('authorization', 'Bearer ' + token);
        req.end(body);
      } catch (error) {
        fail(error instanceof ProviderFailure ? error : new ProviderFailure('NETWORK'));
      }
    });
  });
}
