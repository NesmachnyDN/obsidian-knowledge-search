import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOUNDS, hash } from '../plugin/src/standalone/contracts';
import { parsePolicyMetadata } from '../plugin/src/standalone/markdown-parse';
import {
  decideEffectivePolicy,
  defaultEffectivePolicyConfig,
  validEffectivePolicyConfig,
} from '../plugin/src/ai/effective-policy';
import {
  decideNewMaterialMarking,
  defaultMarkingRules,
  validNewMaterialRuleConfig,
} from '../plugin/src/ai/new-material-policy';

test('policy rule lists preserve distinct schemas and common bounds', () => {
  const cases = [
    {
      defaults: defaultEffectivePolicyConfig(),
      validate: validEffectivePolicyConfig,
      rule: { id: 'r', decision: 'eligible', when: { origin: 'scanner' } },
      wrong: { importChannel: 'scanner' },
    },
    {
      defaults: defaultMarkingRules(),
      validate: validNewMaterialRuleConfig,
      rule: { id: 'r', action: 'set-external', when: { importChannel: 'scanner' } },
      wrong: { origin: 'scanner' },
    },
  ];
  for (const { defaults, validate, rule, wrong } of cases) {
    const withRules = (rules: unknown[]) => ({ ...defaults, rules });
    assert.equal(validate(withRules([rule])), true);
    assert.equal(validate(withRules([rule, rule])), false);
    assert.equal(
      validate(
        withRules(
          Array.from({ length: BOUNDS.predicates + 1 }, (_, i) => ({ ...rule, id: String(i) })),
        ),
      ),
      false,
    );
    for (const when of [{}, wrong, { unexpected: 'scanner' }, []]) {
      assert.equal(validate(withRules([{ ...rule, when }])), false);
    }
    assert.equal(validate(withRules([{ ...rule, id: '' }])), false);
  }
});

test('policy provenance preserves distinct binding failure reasons', () => {
  const sourceId = 'inbox/synthetic.md';
  const bytes = Buffer.from('# synthetic');
  const binding = { sourceId, sha256: hash(bytes), rootId: hash('root') };
  const proof = parsePolicyMetadata(sourceId, bytes, binding.rootId, binding.sha256);
  const lifecycle = { ...binding, state: 'verified-new' as const };
  const origin = { ...binding, originId: 'scanner', digest: hash('origin') };
  const provenance = { ...binding, channelId: 'scanner', digest: hash('origin') };
  const effective = { ...defaultEffectivePolicyConfig(), verifiedAbsent: 'eligible' as const };
  const marking = { ...defaultMarkingRules(), defaultAction: 'set-external' as const };
  assert.equal(
    decideEffectivePolicy(effective, { ...binding, proof, origin }).decision,
    'eligible',
  );
  assert.equal(
    decideNewMaterialMarking(marking, { ...binding, proof, lifecycle, provenance }).action,
    'set-external',
  );
  for (const mismatch of [
    { sourceId: 'other.md' },
    { sha256: hash('other') },
    { rootId: hash('other') },
  ]) {
    assert.equal(
      decideEffectivePolicy(effective, { ...binding, proof, origin: { ...origin, ...mismatch } })
        .reason,
      'origin-unresolved',
    );
    assert.equal(
      decideNewMaterialMarking(marking, {
        ...binding,
        proof,
        lifecycle,
        provenance: { ...provenance, ...mismatch },
      }).reason,
      'provenance-unresolved',
    );
  }
});
