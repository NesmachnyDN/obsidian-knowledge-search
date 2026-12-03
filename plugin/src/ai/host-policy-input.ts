import { configDigest } from './disclosure';
import { policyOriginals, type ProcessingPolicyInput } from './generation-policy';
import type { GenerationPolicyHostState } from './generation-policy-host';
import type { AiRole, ProviderPreference } from './contracts';
import type { EffectivePolicyConfig } from './effective-policy';
import type { NewMaterialRuleConfig } from './new-material-policy';

/**
 * Read-only values captured by the composition root for a policy-host read.
 * This is deliberately not an admission, credential, provider, or source
 * reader abstraction: those authorities remain with their existing owners.
 */
export type PolicyHostRuntime = Readonly<{
  unloaded: boolean;
  settingsChanging: boolean;
  sourceRootId: string | undefined;
  currentScopeId(): string | undefined;
  sourceAuthorityRevision(): number;
  trustedFilesystem(): boolean;
  pathAllowed(sourceId: string): boolean;
}>;

export type PolicyHostConfiguration = Readonly<{
  preference: ProviderPreference;
  markingRules(): NewMaterialRuleConfig | undefined;
  effectivePolicy(): EffectivePolicyConfig | undefined;
}>;

export function policyHostSelected(preference: ProviderPreference): boolean {
  return preference.state === 'configured' && preference.transport === 'cloud';
}

/**
 * Construct only the immutable policy input consumed by ProcessingPolicyHost.
 * Recheck the host/source binding on every invocation; source ownership is
 * intentionally queried, never retained, so a retired lease cannot re-enter.
 */
export function constructPolicyHostState<R extends AiRole>(
  input: Pick<ProcessingPolicyInput<R>, 'role' | 'scopeId' | 'scopeSources' | 'sources'>,
  configuration: PolicyHostConfiguration,
  runtime: PolicyHostRuntime,
): GenerationPolicyHostState | null {
  const config = configuration.preference,
    sourceRootId = runtime.sourceRootId;
  if (
    runtime.unloaded ||
    runtime.settingsChanging ||
    !sourceRootId ||
    sourceRootId !== input.scopeId ||
    config.state !== 'configured' ||
    runtime.currentScopeId() !== input.scopeId
  )
    return null;

  const originals = policyOriginals(input);
  if (!originals.every((source) => runtime.pathAllowed(source.sourceId))) return null;

  if (configuration.effectivePolicy()) {
    if (!runtime.trustedFilesystem()) return null;
    return {
      config,
      profile: null,
      adapter: 'unadmitted-cloud',
      policyRevision: String(runtime.sourceAuthorityRevision()),
      configRevision: configDigest(input.role, config),
      restrictions: [],
      materials: [],
      complete: true,
      mode: 'effective',
      effective: {
        config: configuration.effectivePolicy()!,
        origins: policyOriginals(input).map(() => null),
      },
    };
  }

  const materials = policyOriginals(input).map((source) => ({
    lifecycle: {
      state: 'unresolved' as const,
      sourceId: source.sourceId,
      sha256: source.sourceSha256,
      rootId: sourceRootId,
    },
    provenance: null,
  }));
  return {
    config,
    profile: null,
    adapter: 'unadmitted-cloud',
    policyRevision: String(runtime.sourceAuthorityRevision()),
    configRevision: configDigest(input.role, config),
    restrictions: [],
    rules: configuration.markingRules(),
    materials,
    complete: true,
  };
}
