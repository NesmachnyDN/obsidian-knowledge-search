import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ingestLegacyAdvanced,
  verifiedLegacyAdvanced,
  indexLegacyAdvanced,
  searchLegacyAdvanced,
  legacySourceRouteAdmitted,
} from '../plugin/src/search/legacy-advanced-routes';
import { openLegacyAdvancedHit } from '../plugin/src/search/legacy-advanced-navigation';

test('GC-02: every historical Advanced source route denies before acquiring any host capability', async () => {
  let accesses = 0;
  const forbiddenHost = () => {
    accesses++;
    throw new Error('unexpected host access');
  };
  assert.equal(legacySourceRouteAdmitted(), false);
  await assert.rejects(ingestLegacyAdvanced('fixture.md', forbiddenHost), {
    message: 'ADVANCED_UNAVAILABLE',
  });
  assert.equal(await verifiedLegacyAdvanced('fixture.md', forbiddenHost), null);
  await assert.rejects(indexLegacyAdvanced('fixture.md', true, forbiddenHost), {
    message: 'MODEL_UNAVAILABLE',
  });
  await assert.rejects(
    searchLegacyAdvanced({ query: 'fixture', requestedMode: 'lexical', limit: 1 }, forbiddenHost),
    { message: 'MODEL_UNAVAILABLE' },
  );
  await assert.rejects(
    openLegacyAdvancedHit({} as Parameters<typeof openLegacyAdvancedHit>[0], forbiddenHost),
    { message: 'MODEL_UNAVAILABLE' },
  );
  assert.equal(accesses, 0);
});
