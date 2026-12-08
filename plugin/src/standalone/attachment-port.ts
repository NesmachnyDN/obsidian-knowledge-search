/** Explicitly configured native attachment port to the common Standalone engine.
 * The caller owns the runtime/build admission and source-scope lease. */
import { hash, StandaloneError } from './contracts';
import {
  attachmentRoute,
  AttachmentExtractionCache,
  runnerAttachmentExtractor,
  type AttachmentAuthority,
  type AttachmentIdentity,
  type AttachmentExtractor,
} from './attachment-extraction';
import { attachmentDocument, type AttachmentSourceVersion } from './native-document';
import { canonical, IngestError } from '../advanced/protocol';
import { retryableRuntimeRefusal } from '../advanced/runtime-admission';
import { SOURCE_FULL_AUDIT_INTERVAL_MS } from './shared';
import type { ExtractionConfig } from '../advanced/extraction-protocol';
import type { TrustedVaultRoot } from '../advanced/source';
import { AdvancedIngestRunner } from '../advanced/runner';
import type { SegmentedAttachmentSource } from './segmented-generation';

type AttachmentProjection = Pick<
  AttachmentSourceVersion,
  'sourceId' | 'sha256' | 'attachmentIdentity'
>;
export type AttachmentCompatibility = (doc: AttachmentProjection) => boolean;

export type AttachmentPort = Readonly<{
  projectionCompatibility(
    authority: AttachmentAuthority,
    signal: AbortSignal,
  ): Promise<AttachmentCompatibility>;
  parse(
    path: string,
    raw: Uint8Array,
    authority: AttachmentAuthority,
    signal: AbortSignal,
  ): Promise<AttachmentSourceVersion>;
  verify(
    doc: AttachmentSourceVersion | SegmentedAttachmentSource,
    raw: Uint8Array,
    authority: AttachmentAuthority,
  ): Promise<void>;
  close(): Promise<void>;
}>;
export function createAttachmentPort(
  root: TrustedVaultRoot,
  pluginId: string,
  config: ExtractionConfig,
  buildId: string,
  runtimeId: string,
  runner = new AdvancedIngestRunner(),
  verified = false,
): AttachmentPort {
  const exact = Object.freeze({ ...config });
  const adapter = runnerAttachmentExtractor(
    runner,
    exact,
    root,
    undefined,
    verified ? { buildId, runtimeId } : undefined,
  );
  return createBoundAttachmentPort(root, pluginId, {
    identity(path) {
      const route = attachmentRoute(path);
      if (!exact.enabled || !route) throw new StandaloneError('CAPABILITY_UNAVAILABLE');
      return {
        schema: 'oks-p1-attachment-cache-v1',
        profileId: route.profileId,
        optionsDigest: hash('oks-p1-native-text-no-ocr-v1'),
        buildId,
        runtimeId,
      };
    },
    extract: (input) => adapter.extract(input),
    stop: () => runner.stop(),
  });
}

/** An explicitly admitted, immutable route binding, never inferred from cache contents.
 * Its caller must retire the port on any policy/runtime change. */
export type AttachmentBinding = AttachmentExtractor &
  Readonly<{
    identity(path: string, digest: string): AttachmentIdentity;
    stop(): Promise<void>;
  }>;
export function createBoundAttachmentPort(
  root: TrustedVaultRoot,
  pluginId: string,
  binding: AttachmentBinding,
): AttachmentPort {
  const exact = Object.freeze({ ...binding });
  const cache = new AttachmentExtractionCache(root, pluginId);
  let closed = false;
  const identity = (path: string, digest: string): AttachmentIdentity => {
    if (closed) throw new StandaloneError('CAPABILITY_UNAVAILABLE');
    return exact.identity(path, digest);
  };
  const guard = (authority: AttachmentAuthority, signal?: AbortSignal): AttachmentAuthority => ({
    current: () => !closed && !signal?.aborted && authority.current(),
    allows: (path) => !closed && !signal?.aborted && authority.allows(path),
  });
  return Object.freeze({
    async projectionCompatibility(authority, signal) {
      const live = guard(authority, signal);
      return (doc) => {
        if (!live.current() || !live.allows(doc.sourceId)) return false;
        try {
          return (
            canonical(identity(doc.sourceId, doc.sha256)) === canonical(doc.attachmentIdentity)
          );
        } catch {
          return false;
        }
      };
    },
    async parse(path, raw, authority, signal) {
      const live = guard(authority, signal);
      if (!live.current() || !live.allows(path)) throw new StandaloneError('SOURCE_CHANGED');
      const digest = hash(raw);
      const id = identity(path, digest);
      let stop: Promise<void> | undefined;
      const retire = () => {
        stop ??= exact.stop();
        void stop.catch(() => {});
      };
      signal.addEventListener('abort', retire, { once: true });
      const extractor: AttachmentExtractor = {
        extract: async (input) => {
          if (!live.current() || !live.allows(path) || !live.current())
            throw new StandaloneError('SOURCE_CHANGED');
          if (input.sha256 !== digest) throw new StandaloneError('SOURCE_CHANGED');
          return exact.extract(input);
        },
      };
      try {
        const result = await cache.resolveCurrent(path, id, live, extractor);
        return attachmentDocument(result.value, root.id, raw);
      } finally {
        signal.removeEventListener('abort', retire);
        if (stop) await stop;
      }
    },
    async verify(doc, raw, authority) {
      const live = guard(authority);
      if (!live.current() || !live.allows(doc.sourceId))
        throw new StandaloneError('SOURCE_CHANGED');
      const id = identity(doc.sourceId, hash(raw));
      if (canonical(id) !== canonical(doc.attachmentIdentity))
        throw new StandaloneError('INDEX_INCOMPATIBLE');
      const observed = await cache.verifyObserved(doc.sourceId, id, raw, live);
      if (observed.sha256 !== doc.sha256 || observed.reply.status !== doc.extractionStatus)
        throw new StandaloneError('EVIDENCE_INCOMPLETE');
      // Unsegmented callers (navigation during a just-built generation) retain
      // the historical full projection check. Segmented search authenticates
      // individual immutable evidence records in its store instead.
      if (
        !('segmented' in doc) &&
        canonical(attachmentDocument(observed, root.id, raw)) !== canonical(doc)
      )
        throw new StandaloneError('EVIDENCE_INCOMPLETE');
    },
    async close() {
      closed = true;
      await exact.stop();
    },
  });
}

/** Production-host candidate: lazily admit actual local code and dependency
 * identity, without delaying Markdown startup or requiring OCR/tokenizer. */
export function createVerifiedAttachmentPort(
  root: TrustedVaultRoot,
  pluginId: string,
  config: ExtractionConfig,
  runner = new AdvancedIngestRunner(),
  now = () => performance.now(),
): AttachmentPort {
  const exact = Object.freeze({ ...config });
  let retryAt = 0;
  let ambiguousRetryUsed = false;
  let port: AttachmentPort | undefined,
    closed = false,
    failed = false,
    admission: Promise<AttachmentPort> | undefined;
  const admit = (
    authority: AttachmentAuthority,
    signal?: AbortSignal,
    path?: string,
  ): Promise<AttachmentPort> => {
    const live = () =>
      !closed &&
      !failed &&
      !signal?.aborted &&
      authority.current() &&
      (!path || authority.allows(path));
    if (port)
      return live() ? Promise.resolve(port) : Promise.reject(new StandaloneError('SOURCE_CHANGED'));
    if (!live()) return Promise.reject(new StandaloneError('ATTACHMENT_UNAVAILABLE'));
    if (admission)
      return admission.then((value) =>
        live() ? value : Promise.reject(new StandaloneError('SOURCE_CHANGED')),
      );
    if (now() < retryAt) return Promise.reject(new IngestError('ADVANCED_RESOURCE_REFUSED'));
    let drain: Promise<void> | undefined;
    const retire = () => {
      drain ??= runner.stop();
      void drain.catch(() => {});
    };
    signal?.addEventListener('abort', retire, { once: true });
    admission = (async () => {
      try {
        const identity = await runner.verifyExtractionRuntime(exact);
        if (!live()) throw new StandaloneError('SOURCE_CHANGED');
        const created = createAttachmentPort(
          root,
          pluginId,
          exact,
          identity.buildId,
          identity.runtimeId,
          runner,
          true,
        );
        port = created;
        return created;
      } catch (error) {
        if (!signal?.aborted && !closed && authority.current()) {
          const retry = retryableRuntimeRefusal(error, ambiguousRetryUsed);
          if (!runner.blocked && retry) {
            if (retry === 'unknown') ambiguousRetryUsed = true;
            retryAt = now() + SOURCE_FULL_AUDIT_INTERVAL_MS;
          } else failed = true;
        }
        throw error;
      } finally {
        signal?.removeEventListener('abort', retire);
        if (drain) await drain;
      }
    })();
    void admission
      .finally(() => {
        admission = undefined;
      })
      .catch(() => {});
    return admission;
  };
  return Object.freeze({
    async projectionCompatibility(authority, signal) {
      const current = await admit(authority, signal);
      return current.projectionCompatibility(authority, signal);
    },
    async parse(path, raw, authority, signal) {
      if (closed || failed || signal.aborted || !authority.current() || !authority.allows(path))
        throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
      const current = await admit(authority, signal, path);
      return current.parse(path, raw, authority, signal);
    },
    async verify(doc, raw, authority) {
      if (closed || failed || !authority.current() || !authority.allows(doc.sourceId))
        throw new StandaloneError('ATTACHMENT_UNAVAILABLE');
      const current = await admit(authority, undefined, doc.sourceId);
      await current.verify(doc, raw, authority);
    },
    async close() {
      closed = true;
      await runner.stop();
      if (port) await port.close();
      await admission?.catch(() => {});
    },
  });
}
