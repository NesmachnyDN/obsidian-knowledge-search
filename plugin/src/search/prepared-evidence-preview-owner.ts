import { configDigest } from '../ai/disclosure';
import type { ProviderConfig, ProviderPreference } from '../ai/contracts';

export type PreparedEvidenceRole = 'reranking' | 'generation';

export type PreparedEvidencePreviewPort = Readonly<{
  config(): ProviderPreference;
  scopeId(): string | undefined;
}>;
export type PreparedEvidencePreviewConfiguration = Readonly<{
  role: PreparedEvidenceRole;
  config: ProviderConfig;
  scopeId: string;
}>;

export function preparedEvidencePreviewConfigurationCurrent(
  preview: PreparedEvidencePreviewConfiguration,
  port: PreparedEvidencePreviewPort | undefined,
): boolean {
  const scope = port?.scopeId(),
    pref = port?.config();
  const scopeAgain = port?.scopeId(),
    again = port?.config();
  const digest = configDigest(preview.role, preview.config);
  return (
    scope === preview.scopeId &&
    scopeAgain === scope &&
    pref?.state === 'configured' &&
    again?.state === 'configured' &&
    configDigest(preview.role, pref) === digest &&
    configDigest(preview.role, again) === digest
  );
}

/** Owns the exact prepared preview identity for each independent evidence role. */
export class PreparedEvidencePreviewOwner<Preview extends object> {
  private readonly previews: Partial<Record<PreparedEvidenceRole, Preview>> = {};

  current(role: PreparedEvidenceRole): Preview | undefined {
    return this.previews[role];
  }

  /** A role cannot replace a live preview without first retiring that exact identity. */
  claim(role: PreparedEvidenceRole, preview: Preview): boolean {
    if (this.previews[role]) return false;
    this.previews[role] = preview;
    return true;
  }

  /** Retire only the current preview, or a supplied exact identity. */
  retire(role: PreparedEvidenceRole, expected?: Preview): Preview | undefined {
    const current = this.previews[role];
    if (!current || (expected && current !== expected)) return undefined;
    delete this.previews[role];
    return current;
  }

  /** Read-only observation for existing targeted internal probes. */
  snapshot(): Readonly<Partial<Record<PreparedEvidenceRole, Preview>>> {
    return Object.freeze({ ...this.previews });
  }
}
