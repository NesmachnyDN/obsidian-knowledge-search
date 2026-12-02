import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chatError,
  scopeDescription,
  scopeDetails,
  coverageDescription,
} from '../plugin/src/search/chat-presentation';
import type { ScopeSelector } from '../plugin/src/standalone/chat-scope';

for (const locale of ['en', 'ru'] as const) {
  const t = (en: string, ru: string) => (locale === 'en' ? en : ru);
  test('chat presentation distinguishes exact scopes and typed errors: ' + locale, () => {
    const sourceSha256 = '0'.repeat(64);
    const range = {
      sourceId: 'fixture.md',
      sourceSha256,
      byteStart: 0,
      byteEnd: 5,
      charStart: 0,
      charEnd: 5,
    };
    const first: ScopeSelector = {
      mode: 'selected',
      kind: 'editor-selection',
      range,
    };
    const second: ScopeSelector = {
      ...first,
      range: {
        ...range,
        byteStart: 10,
        byteEnd: 15,
        charStart: 10,
        charEnd: 15,
      },
    };
    assert.notEqual(scopeDescription(first, t), scopeDescription(second, t));
    assert.match(scopeDescription(first, t), /1–5/);
    const results = (sourceId: string): ScopeSelector => ({
      mode: 'selected',
      kind: 'applied-results',
      sources: [{ sourceId, sourceSha256 }],
    });
    assert.deepEqual(scopeDetails(results('a.md')), ['a.md']);
    assert.deepEqual(scopeDetails(results('b.md')), ['b.md']);
    const property = (valueType: 'date' | 'string'): ScopeSelector => ({
      mode: 'selected',
      kind: 'properties',
      predicates: [{ key: 'date', operator: 'eq', valueType, value: '2026-01-01' }],
    });
    assert.notEqual(scopeDescription(property('date'), t), scopeDescription(property('string'), t));
    const errors = [
      'SCOPE_EMPTY',
      'SCOPE_UNSUPPORTED',
      'NOT_READY',
      'FORBIDDEN',
      'DISCLOSURE_DENIED',
    ];
    const messages = errors.map((code) => chatError(code, t));
    assert.equal(new Set(messages).size, errors.length);
    assert.ok(messages.every((message) => message !== chatError('UNKNOWN', t)));
    assert.match(
      coverageDescription(
        { eligible: 8, excluded: 2, partial: 1, unsupported: 'unknown' },
        3,
        5,
        t,
      ),
      /3 \/ 5/,
    );
  });
}
