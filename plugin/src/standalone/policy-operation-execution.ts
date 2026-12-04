import { BOUNDS, StandaloneError, hash, validPath } from './contracts';
import type { MarkdownParser, PolicyMetadataParser } from './worker';
import {
  EligibilityEvaluator,
  type PolicyHost,
  type PolicyEnvelope,
} from '../ai/processing-policy';
import { ProviderFailure, type CallContext } from '../ai/contracts';
import { captureCallContext, deadlineFailure } from '../ai/active-deadline';
import type { PolicyMetadataProof } from './shared';
import { verifiedOriginalDigest, type SourceProvider } from './source';
import { liveRevocationSignal } from './hard-search-scope';

export type PolicyOperationPorts = Readonly<{
  provider: SourceProvider;
  parser: MarkdownParser;
  scopeCurrent(): boolean;
  scopeSealCurrent(): boolean;
  admissionBusy(): boolean;
  revision(): number;
  liveAt(revision: number): boolean;
  revocableScope: boolean;
  sourceRetirementSignal: AbortSignal | undefined;
  settle<T>(
    physical: Promise<unknown>,
    outcome: Promise<T>,
    prepare: (value: T) => void,
    observePublication: (value: T) => void,
    confirm: (value: T) => void,
    normalize: (error: unknown) => unknown,
  ): Promise<T>;
}>;

/** Observe the source owner on every exceptional exit, then classify
 * using the same lifecycle seals and terminal budget as success. A live
 * budget must not mask ordinary callback errors. No callback after the cut. */
function localSettlementError(
  scopeCurrent: () => boolean,
  error: unknown,
  localLive: () => boolean,
  terminal: () => unknown,
  revoked: () => Error,
): unknown {
  if (!scopeCurrent() || !localLive()) return revoked();
  return terminal() ?? error;
}

/** Final admission follows all accessor-bearing inputs, before reservation.
 * Error vocabulary differs by role; the observation order is shared. */
function admissionFailure(
  ports: PolicyOperationPorts,
  revision: number,
  policyMetadata: PolicyMetadataParser['policyMetadata'] | undefined,
  role: 'preview' | 'evaluation',
): Error | undefined {
  const preview = role === 'preview';
  if (!ports.scopeCurrent())
    return preview ? new StandaloneError('SEARCH_SCOPE_INVALID') : new ProviderFailure('CANCELLED');
  if (ports.admissionBusy() || !policyMetadata)
    return preview ? new StandaloneError('PARSER_BUSY') : new ProviderFailure('BUSY');
  if (ports.revision() !== revision)
    return preview ? new StandaloneError('SOURCE_CHANGED') : new ProviderFailure('CANCELLED');
}

/** Local preview only. Share the existing worker and hold the physical slot
 * through late read/parser completion; a timeout never publishes a proof. */
export function previewPolicyMetadata(
  ports: PolicyOperationPorts,
  path: string,
  current: () => boolean,
  requireOriginalProof = false,
  authority?: AbortSignal,
): Promise<PolicyMetadataProof> {
  const parser = ports.parser as MarkdownParser & Partial<PolicyMetadataParser>;
  if (!ports.scopeCurrent()) return Promise.reject(new StandaloneError('SEARCH_SCOPE_INVALID'));
  if (ports.admissionBusy() || !validPath(path))
    return Promise.reject(new StandaloneError('PARSER_BUSY'));
  const revision = ports.revision();
  const localLive = () =>
    ports.liveAt(revision) && (authority === undefined || liveRevocationSignal(authority));
  let policyMetadata: PolicyMetadataParser['policyMetadata'] | undefined, root: string;
  try {
    policyMetadata = parser.policyMetadata;
    root = ports.provider.rootId;
  } catch {
    // Preview has not acquired its deadline or slots yet. Preserve the
    // ordinary admission error, but observe already-known lifecycle loss.
    return Promise.reject(
      localSettlementError(
        ports.scopeCurrent,
        new StandaloneError('PARSER_BUSY'),
        localLive,
        () => undefined,
        () =>
          new StandaloneError(ports.scopeSealCurrent() ? 'SOURCE_CHANGED' : 'SEARCH_SCOPE_INVALID'),
      ),
    );
  }
  // A parser/source accessor may already have admitted another operation.
  // The following observation is the last effectful admission input.
  const admission = admissionFailure(ports, revision, policyMetadata, 'preview');
  if (admission) return Promise.reject(admission);
  // Callback-only legacy callers have no native scope. They cannot acquire
  // a revocable engine lease without an actual host retirement signal.
  if (
    (ports.revocableScope || authority !== undefined) &&
    (!liveRevocationSignal(authority) || authority === ports.sourceRetirementSignal)
  )
    return Promise.reject(new StandaloneError('SOURCE_CHANGED'));
  let expired = false;
  const deadline = performance.now() + 5000;
  const terminal = () =>
    expired || performance.now() >= deadline ? new StandaloneError('PARSER_TIMEOUT') : undefined;
  const revoked = () => new StandaloneError('SOURCE_CHANGED');
  const confirm = () => {
    if (!localLive()) throw revoked();
    const failure = terminal();
    if (failure) throw failure;
    if (!localLive()) throw revoked();
  };
  const observe = () => {
    if (!ports.scopeCurrent()) throw new StandaloneError('SOURCE_CHANGED');
  };
  const check = () => {
    observe();
    confirm();
    try {
      const allowed = current();
      observe();
      confirm();
      if (!allowed) throw new StandaloneError('SOURCE_CHANGED');
    } catch (error) {
      throw localSettlementError(ports.scopeCurrent, error, localLive, terminal, revoked);
    }
  };
  const observePublication = () => {
    // A token-backed operation has already finished all host policy
    // callbacks; observe native state for missed events before the cut.
    if (authority === undefined) check();
    else observe();
  };
  const read = async () => {
    check();
    if (!requireOriginalProof) {
      const bytes = await ports.provider.read(path);
      check();
      return { bytes, digest: null };
    }
    if (!ports.provider.readVerifiedOriginal) throw new StandaloneError('SOURCE_CHANGED');
    const observed = await ports.provider.readVerifiedOriginal(path);
    check();
    return {
      bytes: observed.bytes,
      digest: verifiedOriginalDigest(observed, root, path),
    };
  };
  const physical = Promise.resolve().then(async () => {
    check();
    const { bytes, digest } = await read();
    check();
    if (bytes.byteLength > BOUNDS.fileBytes) throw new StandaloneError('SOURCE_LIMIT');
    const sha = hash(bytes),
      proof = await Reflect.apply(policyMetadata!, parser, [path, bytes, root]);
    check();
    const renewed = await read();
    check();
    if (
      proof.sourceId !== path ||
      proof.sha256 !== sha ||
      proof.scopeId !== root ||
      hash(renewed.bytes) !== sha ||
      renewed.digest !== digest
    )
      throw new StandaloneError('SOURCE_CHANGED');
    check();
    return proof;
  });
  let timer!: ReturnType<typeof setTimeout>;
  const outcome = new Promise<PolicyMetadataProof>((resolve, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new StandaloneError(ports.scopeCurrent() ? 'PARSER_TIMEOUT' : 'SOURCE_CHANGED'));
    }, 5000);
    void physical.then(resolve, reject);
  });
  const logical = ports.settle(physical, outcome, check, observePublication, confirm, (error) =>
    localSettlementError(ports.scopeCurrent, error, localLive, terminal, revoked),
  );
  const clear = () => clearTimeout(timer);
  void logical.then(clear, clear);
  return logical;
}

/** One existing worker/source owner, shared with lexical indexing and dry-run. */
export function evaluateProcessingPolicy(
  ports: PolicyOperationPorts,
  host: PolicyHost,
  context: CallContext,
): Promise<PolicyEnvelope> {
  const parser = ports.parser as MarkdownParser & Partial<PolicyMetadataParser>;
  if (!ports.scopeCurrent()) return Promise.reject(new ProviderFailure('CANCELLED'));
  if (ports.admissionBusy()) return Promise.reject(new ProviderFailure('BUSY'));
  const revision = ports.revision();
  let authority: AbortSignal | undefined,
    operation: CallContext,
    requireOriginalProof: PolicyHost['requireOriginalProof'],
    marking: PolicyHost['marking'],
    policyMetadata: PolicyMetadataParser['policyMetadata'] | undefined;
  // A throwing authority accessor has not supplied a seal. Do not retry
  // it; preserve ordinary configuration failure unless a known authority
  // or the incoming bound operation has already terminated.
  let authorityCaptured = false;
  const localLive = () =>
    ports.liveAt(revision) &&
    (!authorityCaptured ||
      (!ports.revocableScope && authority === undefined) ||
      (authority !== ports.sourceRetirementSignal && liveRevocationSignal(authority)));
  const revoked = () => new ProviderFailure('CANCELLED');
  try {
    authority = host.authority;
    authorityCaptured = true;
    operation = captureCallContext(context);
    requireOriginalProof = host.requireOriginalProof;
    marking = host.marking;
    policyMetadata = parser.policyMetadata;
  } catch {
    // No evaluator or reservation exists yet. The incoming context is
    // already the canonical bound identity when a budget exists.
    return Promise.reject(
      localSettlementError(
        ports.scopeCurrent,
        new ProviderFailure('CONFIG_INVALID'),
        localLive,
        () => deadlineFailure(context),
        revoked,
      ),
    );
  }
  // All accessor-bearing inputs are captured before this final claim.
  // Reentrant admission wins the slot; never overwrite its reservations.
  const admission = admissionFailure(ports, revision, policyMetadata, 'evaluation');
  if (admission) return Promise.reject(admission);
  const operationSignal = operation.signal;
  if (
    (ports.revocableScope || authority !== undefined) &&
    (!liveRevocationSignal(authority) || authority === ports.sourceRetirementSignal)
  )
    return Promise.reject(new ProviderFailure('CANCELLED'));
  const live = () => ports.scopeCurrent() && localLive();
  const callback = <T>(call: () => T, denied: T): T => {
    if (!live()) return denied;
    let value: T;
    try {
      value = call();
    } catch (error) {
      ports.scopeCurrent();
      throw error;
    }
    // Observe after the callback, then decide using the local seals; do
    // not run another effectful native port in a return-value finally.
    return live() ? value : denied;
  };
  const current = () => callback(() => host.current(), false);
  const evaluator = new EligibilityEvaluator(
    ports.provider,
    {
      policyMetadata: (path, bytes, root) =>
        Reflect.apply(policyMetadata!, parser, [path, bytes, root]),
    },
    {
      snapshot: () => callback(() => host.snapshot(), null),
      current,
      ...(requireOriginalProof ? { requireOriginalProof: true as const } : {}),
      ...(marking
        ? {
            marking: (proof, original) =>
              callback(() => Reflect.apply(marking, host, [proof, original]), false),
          }
        : {}),
    },
    () => {
      // Host revocation is independent of source retirement. Observe the
      // source even on host-denied paths; never process a returned proof
      // or assemble an envelope after the explicit host seal has retired.
      if (!ports.scopeCurrent() || (authority !== undefined && !liveRevocationSignal(authority)))
        throw new ProviderFailure('CANCELLED');
    },
  );
  const result = Promise.resolve().then(() => evaluator.evaluate(operation));
  const physical = result.then(
    () => evaluator.drain(),
    () => evaluator.drain(),
  );
  const outcome = result.then((envelope) =>
    evaluator.physicallyPending ? envelope : physical.then(() => envelope),
  );
  const confirm = (envelope: PolicyEnvelope) => {
    // Denied envelopes also contain source identity and policy evidence.
    // Host/source retirement or a local lifecycle change fences them too.
    if (!localLive()) throw new ProviderFailure('CANCELLED');
    // Keep already-terminal typed cancellation/timeout denials. Every
    // other bound outcome must still fit its original operation budget.
    if (envelope.reason !== 'cancelled' && envelope.reason !== 'timeout') {
      evaluator.assertPublicationDeadline();
      if (!localLive() || !liveRevocationSignal(operationSignal))
        throw new ProviderFailure('CANCELLED');
    }
  };
  const observe = () => {
    if (!ports.scopeCurrent()) throw new ProviderFailure('CANCELLED');
  };
  const observePublication = (envelope: PolicyEnvelope) => {
    // Historical unscoped callers have only a point-in-time callback.
    // Revocable owners must supply an event seal instead.
    if (envelope.allowed && authority === undefined && !current())
      throw new ProviderFailure('CANCELLED');
    observe();
  };
  return ports.settle(
    physical,
    outcome,
    (envelope) => {
      observe();
      confirm(envelope);
      if (envelope.allowed && !current()) throw new ProviderFailure('CANCELLED');
    },
    observePublication,
    confirm,
    (error) =>
      localSettlementError(
        ports.scopeCurrent,
        error,
        localLive,
        () => evaluator.publicationDeadlineFailure(operation),
        revoked,
      ),
  );
}
