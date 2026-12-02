import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash } from '../plugin/src/standalone/contracts';
import {
  sameLifecycleProof,
  type DescriptorLifecycleProof,
} from '../plugin/src/standalone/source-proof';

const proof: DescriptorLifecycleProof = {
  stableIdentity: hash('descriptor'),
  version: {
    rootId: hash('root'),
    sourceId: 'synthetic.md',
    sha256: hash('bytes'),
    versionId: hash('version'),
  },
};

test('descriptor equality requires every identity and version field', () => {
  assert.equal(sameLifecycleProof(proof, { ...proof, version: { ...proof.version } }), true);
  assert.equal(sameLifecycleProof(proof, { ...proof, stableIdentity: hash('replacement') }), false);
  for (const key of ['rootId', 'sourceId', 'sha256', 'versionId'] as const) {
    const changed = {
      ...proof,
      version: { ...proof.version, [key]: key === 'sourceId' ? 'renamed.md' : hash(key) },
    };
    assert.equal(sameLifecycleProof(proof, changed), false, key);
    assert.equal(sameLifecycleProof(changed, proof), false, key);
  }
});
