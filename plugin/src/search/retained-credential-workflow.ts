import { ProviderFailure, type CredentialResolver } from '../ai/contracts';
import { pilotConfig } from '../ai/loopback-rerank';
import { configDigest } from '../ai/disclosure';
import { deadlineFailure } from '../ai/active-deadline';
import type {
  GenerationCredentialAuthority,
  GenerationCredentialStamp,
} from '../ai/generation-credential';
import { StandaloneError } from '../standalone/contracts';
import type { RerankPort } from './optional-evidence-contracts';
import type {
  ActiveScopedRetrieval,
  RetainedChatSessionOwner,
  RetainedChatTurnOwner,
} from './retained-chat-contracts';

type RetainedCredentialPort = Readonly<{
  credential: Pick<GenerationCredentialAuthority, 'revoke' | 'begin' | 'complete'>;
  generationPort(): RerankPort | undefined;
  resolver(): CredentialResolver | undefined;
  clearHistory(session: RetainedChatSessionOwner): void;
  retire(operation: ActiveScopedRetrieval, code: string): void;
  releaseRetired(): void;
}>;
export function bindRetainedCredential(
  operation: ActiveScopedRetrieval | undefined,
  session: RetainedChatSessionOwner,
  owner: RetainedChatTurnOwner,
  input: { token: string } | undefined,
  host: RetainedCredentialPort,
): Promise<GenerationCredentialStamp> {
  if (!operation) return Promise.reject(new ProviderFailure('CANCELLED'));
  if (operation.inFlight) {
    // Replacement of an outstanding resolver is an explicit retirement,
    // not permission to start a second resolver against the same slot.
    if (operation.retained?.rejectCredential || operation.retained?.generation.busy) {
      host.clearHistory(session);
      host.retire(operation, 'CANCELLED');
    }
    return Promise.reject(new ProviderFailure('BUSY'));
  }
  const retained = operation.retained!;
  if (!retained.check || !retained.lease || !retained.response)
    return Promise.reject(new ProviderFailure('NOT_READY'));
  const replacing = !!retained.credentialBound;
  operation.startWork();
  host.credential.revoke(owner);
  if (replacing) {
    host.clearHistory(session);
    if (retained.prior?.length) {
      host.retire(operation, 'CANCELLED');
      operation.finishWork();
      host.releaseRetired();
      return Promise.reject(new ProviderFailure('CANCELLED'));
    }
  }
  retained.generation.clear();
  const result = new Promise<GenerationCredentialStamp>((resolve, reject) => {
    retained.rejectCredential = reject;
    void (async () => {
      try {
        const check = retained.check!;
        check();
        const pref = host.generationPort()?.config();
        if (pref?.state !== 'configured') throw new ProviderFailure('NOT_READY');
        const config = pilotConfig(pref);
        const binding = configDigest('generation', config);
        const verifyBinding = (): void => {
          // retained.check also checks the pinned lease, index generation,
          // deadline and captured configuration; explicitly compare the
          // resolver's own exact configuration/scope at its commit boundary.
          check();
          const current = host.generationPort()?.config();
          const scopeId = host.generationPort()?.scopeId();
          if (
            current?.state !== 'configured' ||
            configDigest('generation', current) !== binding ||
            JSON.stringify([binding, scopeId ?? null]) !== retained.configuration
          )
            throw new StandaloneError('SCOPE_CHANGED');
          check();
        };
        verifyBinding();
        const attempt = host.credential.begin(owner, binding);
        const resolver = host.resolver();
        if (!input && !resolver) throw new ProviderFailure('NOT_READY');
        const secret = input
          ? input.token
          : await resolver!.resolve('generation', structuredClone(config), operation.abort.signal);
        verifyBinding();
        // The exact original attempt, not a later resolver/input, completes.
        const stamp = host.credential.complete(attempt, secret);
        retained.credentialBound = true;
        resolve(stamp);
      } catch (error) {
        host.credential.revoke(owner);
        const deadline = deadlineFailure(operation.context);
        if (deadline || error instanceof StandaloneError)
          host.retire(operation, deadline?.code ?? (error as StandaloneError).code);
        reject(
          new ProviderFailure(
            deadline?.code ?? (error instanceof ProviderFailure ? error.code : 'CANCELLED'),
          ),
        );
      } finally {
        retained.rejectCredential = undefined;
        operation.finishWork();
        host.releaseRetired();
      }
    })();
  });
  return result;
}
