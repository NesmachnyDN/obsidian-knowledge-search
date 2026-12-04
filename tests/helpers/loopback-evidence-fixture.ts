import type { ProviderConfig } from '../../plugin/src/ai/contracts';
import { hash, type EvidenceHit } from '../../plugin/src/standalone/contracts';
import { parseMarkdown } from '../../plugin/src/standalone/markdown';

export function loopbackEvidence(
  scopeId: string,
  passages: readonly { text: string }[],
  prefix: string,
): { bytes: Buffer[]; hits: EvidenceHit[] } {
  const bytes = passages.map((p) => Buffer.from('# Synthetic\n' + p.text + '\n'));
  const hits: EvidenceHit[] = bytes.map((raw, i) => {
    const doc = parseMarkdown(prefix + i + '.md', raw, scopeId);
    const block = doc.blocks[1]!;
    return {
      sourceId: doc.sourceId,
      sourceSha256: doc.sha256,
      originalExcerpt: block.originalText,
      sourceLocators: [block.locator],
      rank: i + 1,
      lexicalRank: i + 1,
      retrievalMode: 'lexical',
      indexGenerationId: hash('generation'),
      score: 2 - i,
      headings: [],
      wikiLinks: [],
      properties: [],
    };
  });
  return { bytes, hits };
}

export function syntheticOptionalEvidenceConfig(model: string, timeoutMs: number): ProviderConfig {
  return {
    state: 'configured',
    transport: 'local',
    origin: 'http://127.0.0.1:43123',
    identity: { model, revision: '1' },
    limits: {
      timeoutMs,
      maxInputBytes: 4096,
      maxCandidates: 4,
      maxOutputTokens: 128,
      maxConcurrent: 1,
    },
  };
}
