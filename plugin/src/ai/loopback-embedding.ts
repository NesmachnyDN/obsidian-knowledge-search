import {
  type ProviderConfig,
  type EmbeddingSpace,
  type CallContext,
  type AuthorizedCandidates,
} from './contracts';
import { LoopbackJsonTransport, pilotConfig, servedAlias, checkedJsonBody } from './loopback-json';
import { validateEmbeddingSpace, embeddingSpaceId } from './embedding-space';
import { embeddingPayload, decodeEmbeddingVectors, type EmbeddingPurpose } from './embedding-wire';
export type { EmbeddingPurpose } from './embedding-wire';
export { MAX_EMBEDDING_BATCH } from './embedding-wire';
export type EmbeddingBatch = {
  spaceId: string;
  purpose: EmbeddingPurpose;
  vectors: number[][];
};
/** Size-only local check; never issues grants or permits egress. */
export function preflightDocumentEmbedding(
  config: ProviderConfig,
  input: AuthorizedCandidates,
): void {
  checkedJsonBody(embeddingPayload(config, 'document', input, servedAlias(config)));
}
export class LoopbackEmbeddingTransport {
  private readonly transport = new LoopbackJsonTransport();
  async embed(
    value: ProviderConfig,
    declared: EmbeddingSpace,
    purpose: EmbeddingPurpose,
    input: AuthorizedCandidates,
    token: string,
    context: CallContext,
  ): Promise<EmbeddingBatch> {
    const config = pilotConfig(value),
      space = validateEmbeddingSpace(config, declared);
    const payload = embeddingPayload(config, purpose, input, servedAlias(config));
    const { model, input: texts } = payload;
    const reply = await this.transport.send(config, '/v1/embeddings', payload, token, context);
    const vectors = decodeEmbeddingVectors(reply, model, texts.length, space);
    return {
      spaceId: embeddingSpaceId(config, space),
      purpose,
      vectors,
    };
  }
}
