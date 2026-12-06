/** Independently authored smoke cases, not the held-out encoding corpus. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEXT_ENCODING_PROFILES as P } from '../plugin/src/standalone/document-formats';
import { parseNativeText } from '../plugin/src/standalone/native-text/parser';

const raw = (value: string) => new TextEncoder().encode(value);

test('strict native text retains physical lines, form-feed segments and authored replacement character', () => {
  const result = parseNativeText(raw('\ufeffalpha\r\n\r\nbeta\f\fgamma\rdelta � 🧩\n'), P.txt.utf8);
  assert.deepEqual(result, {
    status: 'partial',
    diagnostics: ['form-feed-page-break'],
    items: [
      { ref: 'line:1', row: 1, text: 'alpha' },
      { ref: 'line:3/page-segment:1', row: 3, text: 'beta' },
      { ref: 'line:3/page-segment:3', row: 3, text: 'gamma' },
      { ref: 'line:4', row: 4, text: 'delta � 🧩' },
    ],
  });
  assert.equal(parseNativeText(raw('\ufeff\r\n'), P.txt.utf8).status, 'empty');
  assert.equal(parseNativeText(raw('\f'), P.txt.utf8).status, 'partial');
});

test('same original bytes decode according to the selected policy, not heuristic', () => {
  const ambiguous = Uint8Array.of(0xc3, 0xa9);
  assert.equal(parseNativeText(ambiguous, P.txt.utf8).items[0]?.text, 'é');
  assert.equal(parseNativeText(ambiguous, P.txt.cp1251).items[0]?.text, 'Г©');
  assert.equal(parseNativeText(Uint8Array.of(0x88), P.txt.cp1251).items[0]?.text, '€');
  assert.equal(parseNativeText(Uint8Array.of(0x88), P.txt.utf8).status, 'failed');
  assert.equal(parseNativeText(raw('ASCII'), P.txt.cp1251).items[0]?.text, 'ASCII');
});

test('encoding and controls fail closed without replacement or alternate parsing', () => {
  for (const profile of [P.txt.utf8, P.csv.utf8])
    assert.equal(parseNativeText(Uint8Array.of(0xc3), profile).status, 'failed');
  for (const profile of [P.txt.cp1251, P.csv.cp1251]) {
    assert.equal(parseNativeText(Uint8Array.of(0x98), profile).status, 'failed');
    assert.equal(parseNativeText(raw('\ufeffabc'), profile).status, 'failed');
  }
  assert.equal(parseNativeText(raw('x\0y'), P.txt.utf8).status, 'failed');
  assert.equal(parseNativeText(raw('a,b\n1,\f'), P.csv.utf8).status, 'failed');
});

test('declared legacy CSV preserves quoted text and logical row/cell anchors', () => {
  const bytes = Uint8Array.from([...raw('A;B\r\nX;"'), 0xcf, 0xd0, ...raw(';literal"\r\n\r\nY;Z')]);
  const result = parseNativeText(bytes, P.csv.cp1251);
  assert.equal(result.status, 'ok');
  assert.deepEqual(
    result.items.map((item) => [item.ref, item.text]),
    [
      ['row:1:col:1', 'A'],
      ['row:1:col:2', 'B'],
      ['row:2:col:1', 'X'],
      ['row:2:col:2', 'ПР;literal'],
      ['row:4:col:1', 'Y'],
      ['row:4:col:2', 'Z'],
    ],
  );
  assert.equal(parseNativeText(bytes, P.csv.utf8).status, 'failed');
  assert.equal(parseNativeText(raw('a,b;c\n1,2;3'), P.csv.utf8).status, 'failed');
});

test('pilot source and decoded field limits, complete scalar chunks and row bound', () => {
  assert.equal(parseNativeText(new Uint8Array(65537).fill(65), P.txt.utf8).status, 'failed');
  const bytes = new Uint8Array(32770).fill(0xc0);
  bytes[0] = 65;
  const result = parseNativeText(bytes, P.txt.cp1251);
  assert.equal(result.status, 'ok');
  assert.deepEqual(
    result.items.map((item) => item.ref),
    ['line:1/chunk:1', 'line:1/chunk:2'],
  );
  assert.deepEqual(
    result.items.map((item) => Buffer.byteLength(item.text)),
    [65535, 4],
  );
  assert.equal(result.items.map((item) => item.text).join(''), 'A' + 'А'.repeat(32769));
  assert.equal(parseNativeText(bytes, P.csv.cp1251).status, 'failed');
  assert.equal(parseNativeText(raw('q\n'.repeat(8193)), P.txt.utf8).status, 'failed');
  assert.equal(parseNativeText(raw('a,'.repeat(256) + 'b'), P.csv.utf8).status, 'failed');
});
