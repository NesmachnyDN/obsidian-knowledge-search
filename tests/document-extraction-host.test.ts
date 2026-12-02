/** Real isolated synthetic host check of the extraction-only route. */
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { AdvancedIngestRunner } from '../plugin/src/advanced/runner';
import { trustedVaultRoot } from '../plugin/src/advanced/source';
import { extractionProfile } from '../plugin/src/advanced/extraction-protocol';
import { sha } from '../plugin/src/advanced/protocol';
import { verifyProvenance } from '../plugin/src/advanced/provenance';
import { attachmentDocument } from '../plugin/src/standalone/native-document';
import {
  AttachmentExtractionCache,
  runnerAttachmentExtractor,
} from '../plugin/src/standalone/attachment-extraction';
const enabled = process.env.OKS_P1_REAL_CGROUP === '1';
test(
  'real PDF/DOCX extraction-only worker with no tokenizer and no provider',
  {
    skip: enabled
      ? undefined
      : 'requires explicitly configured offline runtime and real Linux user cgroup',
    timeout: 60000,
  },
  async () => {
    const runner = new AdvancedIngestRunner();
    const base = await mkdtemp(join(tmpdir(), 'oks-p1-extraction-'));
    const vault = join(base, 'vault'),
      xdg = join(base, 'xdg');
    const previous = process.env.XDG_DATA_HOME;
    const config = {
      enabled: true,
      entry: resolve('engine/document_extraction.py'),
      interpreter: process.env.OKS_P1_PYTHON ?? '',
    };
    try {
      await mkdir(vault, { mode: 0o700 });
      await mkdir(xdg, { mode: 0o700 });
      process.env.XDG_DATA_HOME = xdg;
      const root = await trustedVaultRoot(vault);
      const cache = new AttachmentExtractionCache(root, 'synthetic');
      const adapter = runnerAttachmentExtractor(runner, config, root, 20000);
      const authority = { current: () => true, allows: () => true };
      let calls = 0;
      const extractor = {
        extract: async (input: Parameters<typeof adapter.extract>[0]) => {
          calls++;
          return adapter.extract(input);
        },
      };
      const wide = 'wide.pdf';
      execFileSync(
        config.interpreter,
        [
          '-c',
          'from reportlab.pdfgen import canvas; import sys; c=canvas.Canvas(sys.argv[1],pagesize=(3000,3000)); c.drawString(2200,2400,"Synthetic wide-page geometry"); c.save()',
          join(vault, wide),
        ],
        { timeout: 10000, stdio: 'ignore' },
      );
      for (const path of ['b11.pdf', 'b12.docx', wide]) {
        if (path !== wide)
          await copyFile(
            join('benchmarks/multiformat/fixtures-p1-documents', path),
            join(vault, path),
          );
        const raw = await readFile(join(vault, path));
        // Fixture identity only: not production runtime admission.
        const identity = {
          schema: 'oks-p1-attachment-cache-v1' as const,
          profileId: extractionProfile(path),
          optionsDigest: sha(Buffer.from('fixture-options')),
          buildId: sha(Buffer.from('fixture-build')),
          runtimeId: sha(Buffer.from('fixture-runtime')),
        };
        const fresh = await cache.resolveCurrent(path, identity, authority, extractor);
        assert.equal(fresh.route, 'extract');
        const reply = fresh.value.reply;
        const reused = await new AttachmentExtractionCache(root, 'synthetic').resolveCurrent(
          path,
          identity,
          authority,
          extractor,
        );
        assert.equal(reused.route, 'cache');
        assert.deepEqual(reused.value.reply, reply);
        assert.ok(reply.status === 'ok' || reply.status === 'partial', String(reply.error));
        assert.ok(reply.source && reply.source.blocks.length > 0);
        verifyProvenance({ ...reply, chunks: [] }, raw);
        assert.equal(reply.source.sha256, sha(raw));
        if (path === wide) {
          assert.ok(
            reply.source.blocks.some(
              (b) =>
                b.originalText.includes('Synthetic wide-page geometry') &&
                b.locator.locations.some((l) => l.bbox.some((v) => v > 2000)),
            ),
          );
          assert.ok(attachmentDocument(fresh.value, root.id, raw).blocks.length > 0);
        }
        assert.ok(
          reply.source.blocks.every(
            (b) => b.locator.byteStart === null && b.locator.byteEnd === null,
          ),
        );
        assert.equal(runner.busy, false);
        assert.equal(runner.blocked, false);
      }
      assert.equal(calls, 3);
    } finally {
      try {
        await runner.stop();
      } finally {
        if (previous === undefined) delete process.env.XDG_DATA_HOME;
        else process.env.XDG_DATA_HOME = previous;
        await rm(base, { recursive: true, force: true });
      }
    }
  },
);
