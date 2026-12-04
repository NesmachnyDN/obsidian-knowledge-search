import { randomUUID } from 'node:crypto';
import { BOUNDS, isRecord, validPath, validateRequest } from '../standalone/contracts';
import type { SelectedCorpus } from '../standalone/engine';
import type { ProviderConfig } from './contracts';
import { validateEmbeddingSpace } from './embedding-space';
import {
  denseHostFailure as fail,
  type DenseRequest,
  type DensePreview,
} from './dense-host-contracts';

function requireRequestShape(input: DenseRequest): void {
  if (
    !isRecord(input) ||
    !['rebuild', 'search'].includes(input.kind) ||
    Object.keys(input).some(
      (key) =>
        !['kind', 'paths', 'space', ...(input.kind === 'search' ? ['request'] : [])].includes(key),
    ) ||
    !Array.isArray(input.paths) ||
    !input.paths.length ||
    input.paths.length > BOUNDS.sources ||
    input.paths.some((path) => !validPath(path)) ||
    new Set(input.paths).size !== input.paths.length
  )
    return fail('CONFIG_INVALID');
}

export function prepareDenseRequest(input: DenseRequest, config: ProviderConfig): DenseRequest {
  requireRequestShape(input);
  const operation = structuredClone(input);
  operation.space = validateEmbeddingSpace(config, operation.space);
  if (operation.kind === 'search') {
    try {
      validateRequest(operation.request);
    } catch {
      return fail('CONFIG_INVALID');
    }
    if (
      !['dense', 'hybrid'].includes(operation.request.requestedMode) ||
      !operation.request.query.trim() ||
      (operation.request.requestedMode === 'dense' && operation.request.matchMode === 'literal')
    )
      return fail('CONFIG_INVALID');
  } else if (operation.kind !== 'rebuild') return fail('CONFIG_INVALID');
  return operation;
}

export function projectDensePreview(
  lease: SelectedCorpus,
  operation: DenseRequest,
  config: ProviderConfig,
  expiresUnixMs: number,
): DensePreview {
  const preview: DensePreview = {
    nonce: randomUUID(),
    scopeId: lease.rootId,
    lexicalGenerationId: lease.lexicalGenerationId,
    expiresUnixMs,
    config,
    operation,
    evidence: structuredClone(lease.evidence),
  };
  return preview;
}
