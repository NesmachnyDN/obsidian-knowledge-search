import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown } from '../plugin/src/standalone/markdown';
import { hash, type SourceVersion } from '../plugin/src/standalone/contracts';
import {
  collectAttachmentCards,
  filterAttachmentCards,
  verifyAttachmentCard,
} from '../plugin/src/standalone/attachment-cards';
const rootId = hash('root');
const attachment = { sourceId: 'a.pdf', sourceType: 'pdf' } as SourceVersion;
const raw = Buffer.from('---\nproject: test\n---\n[[a.pdf]]\n');
const card = parseMarkdown('card.md', raw, rootId);
const resolve = (_card: string, target: string) => target;

test('P1 attachment card requires an authored, resolved, authorized link and keeps Properties separate', () => {
  const denied = parseMarkdown('excluded.md', raw, rootId);
  const fenced = parseMarkdown('fenced.md', Buffer.from('```\n[[a.pdf]]\n```'), rootId);
  const comment = parseMarkdown('comment.md', Buffer.from('%%\n[[a.pdf]]\n%%'), rootId);
  const htmlCommentEnd = parseMarkdown('html-end.md', Buffer.from('--!>\n[[a.pdf]]'), rootId);
  const refs = collectAttachmentCards(
    [attachment, card, denied, fenced, comment, htmlCommentEnd],
    resolve,
    (path) => path !== 'excluded.md',
    null,
  );
  const rows = refs.get('a.pdf')!;
  assert.deepEqual(
    rows.map((row) => row.ref.sourceId),
    ['card.md'],
  );
  assert.equal(rows[0]!.ref.properties[0]?.value, 'test');
  assert.equal(
    filterAttachmentCards(
      rows,
      [{ key: 'project', valueType: 'string', operator: 'eq', value: 'test' }],
      undefined,
    ).length,
    1,
  );
  assert.equal(
    filterAttachmentCards(
      rows,
      [{ key: 'project', valueType: 'string', operator: 'eq', value: 'other' }],
      undefined,
    ).length,
    0,
  );
  assert.equal(
    collectAttachmentCards([attachment, card], resolve, () => true, new Set(['a.pdf'])).size,
    0,
  );
  assert.equal(
    collectAttachmentCards(
      [attachment, card],
      () => null,
      () => true,
      null,
    ).size,
    0,
  );
});
test('P1 card link is reauthenticated against raw source and current resolver', async () => {
  const ref = collectAttachmentCards([attachment, card], resolve, () => true, null).get(
    'a.pdf',
  )![0]!.ref;
  let bytes: Uint8Array = raw,
    live = true;
  const provider = {
    rootId,
    list: async () => ['card.md', 'a.pdf'],
    versionHints: async () => [],
    read: async () => bytes,
  };
  await verifyAttachmentCard(
    provider,
    ref,
    'a.pdf',
    resolve,
    () => live,
    () => true,
  );
  await assert.rejects(
    verifyAttachmentCard(
      provider,
      ref,
      'a.pdf',
      () => null,
      () => live,
      () => true,
    ),
  );
  bytes = Buffer.from(raw.toString().replace('project: test', 'project: other'));
  await assert.rejects(
    verifyAttachmentCard(
      provider,
      ref,
      'a.pdf',
      resolve,
      () => live,
      () => true,
    ),
  );
  bytes = raw;
  live = false;
  await assert.rejects(
    verifyAttachmentCard(
      provider,
      ref,
      'a.pdf',
      resolve,
      () => live,
      () => true,
    ),
  );
});
