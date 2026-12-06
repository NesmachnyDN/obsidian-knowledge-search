/** Author smoke inputs only, deliberately independent of the held-out fixture set. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCandidate } from '../benchmarks/multiformat/csv-comparison/candidate';

const raw = (value: string) => new TextEncoder().encode(value);
test('synthetic CSV candidate smoke retains literal fields and coordinates', () => {
  const result = csvCandidate(raw('A;B\nfoo;"bar; baz"\n'));
  assert.equal(result.status, 'ok');
  assert.deepEqual(
    result.cells.map((cell) => [cell.ref, cell.text]),
    [
      ['row:1:col:1', 'A'],
      ['row:1:col:2', 'B'],
      ['row:2:col:1', 'foo'],
      ['row:2:col:2', 'bar; baz'],
    ],
  );
});
test('synthetic CSV candidate smoke rejects malformed bytes and never guesses a legacy encoding', () => {
  assert.deepEqual(csvCandidate(Uint8Array.of(0xff)), { status: 'failed', cells: [] });
  assert.equal(csvCandidate(raw('foo;bar\nx;"unfinished')).status, 'failed');
  assert.equal(csvCandidate(raw('')).status, 'empty');
});
