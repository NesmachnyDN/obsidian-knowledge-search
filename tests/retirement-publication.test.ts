import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RetirementPublication,
  type RetirementPublicationPort,
  type RetirementPublicationState,
} from '../plugin/src/search/retirement-publication';

const readyState = (): RetirementPublicationState => ({
  disposed: false,
  terminalReady: true,
  retirementRunning: false,
  sourceRetirementRunning: false,
  basicRetirementPending: false,
  sharedAuthorityFault: false,
  notifying: false,
});

const publicationPort = (events: string[]): RetirementPublicationPort => ({
  state: readyState,
  revokeSharedAuthority: () => events.push('hook'),
  reservePublication: (revoking) => {
    events.push('cancel-expiry');
    if (!revoking) events.push('reset-wave');
    events.push('queue', 'version');
  },
  recoverFromHookFailure: () => events.push('recover-failure'),
  clearSharedHookFault: () => events.push('clear-fault'),
  drainNotifications: (continued) => events.push(continued ? 'drain-continued' : 'drain'),
  failRetirement: () => events.push('fail-retirement'),
});

test('publication retains its exact pending host through nested terminal completion', () => {
  const events: string[] = [];
  let publication!: RetirementPublication;
  const target = {
    invalidate: () => {
      events.push('target-enter');
      publication.complete();
      events.push('target-return');
    },
  };
  publication = new RetirementPublication(publicationPort(events));

  publication.request(target);
  publication.complete();

  assert.deepEqual(events, [
    'cancel-expiry',
    'reset-wave',
    'queue',
    'version',
    'hook',
    'target-enter',
    'target-return',
    'clear-fault',
    'drain-continued',
    'drain',
  ]);
});
