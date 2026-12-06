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
import { canonical } from '../advanced/protocol';
import type { ExtractionConfig } from '../advanced/extraction-protocol';
import type { TrustedVaultRoot } from '../advanced/source';
import { AdvancedIngestRunner } from '../advanced/runner';
import type { SegmentedAttachmentSource } from './segmented-generation';

type AttachmentProjection = Pick<AttachmentSourceVersion, 'sourceId' | 'attachmentIdentity'>;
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
  const exact = Object.freeze({ ...config }),
    cache = new AttachmentExtractionCache(root, pluginId);
  let closed = false;
  const adapter = runnerAttachmentExtractor(
    runner,
    exact,
    root,
    undefined,
    verified ? { buildId, runtimeId } : undefined,
  );
  const identity = (path: string): AttachmentIdentity => {
    const route = attachmentRoute(path);
    if (closed || !exact.enabled || !route) throw new StandaloneError('CAPABILITY_UNAVAILABLE');
    return {
      schema: 'oks-p1-attachment-cache-v1',
      profileId: route.profileId,
      optionsDigest: hash('oks-p1-native-text-no-ocr-v1'),
      buildId,
      runtimeId,
    };
  };
  const guard = (authority: AttachmentAuthority, signal?: AbortSignal): AttachmentAuthority => ({
    current: () => !closed && !signal?.aborted && authority.current(),
    allows: (path) => !closed && !signal?.aborted && authority.allows(path),
  });
  return Object.freeze({
    async projectionCompatibility(authority, signal) {
      const live = guard(authority, signal);
      return (doc) =>
        exact.enabled &&
        live.current() &&
        live.allows(doc.sourceId) &&
        canonical(identity(doc.sourceId)) === canonical(doc.attachmentIdentity);
    },
    async parse(path, raw, authority, signal) {
      const id = identity(path),
        live = guard(authority, signal);
      let stop: Promise<void> | undefined;
      const retire = () => {
        stop ??= runner.stop();
        void stop.catch(() => {});
      };
      signal.addEventListener('abort', retire, { once: true });
      const extractor: AttachmentExtractor = {
        extract: async (input) => {
          if (!live.current() || !live.allows(path) || !live.current())
            throw new StandaloneError('SOURCE_CHANGED');
          return adapter.extract(input);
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
      const id = identity(doc.sourceId);
      if (canonical(id) !== canonical(doc.attachmentIdentity))
        throw new StandaloneError('INDEX_INCOMPATIBLE');
      const observed = await cache.verifyObserved(doc.sourceId, id, raw, guard(authority));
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
      await runner.stop();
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
): AttachmentPort {
  const exact = Object.freeze({ ...config });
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
        if (!signal?.aborted && !closed && authority.current()) failed = true;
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
