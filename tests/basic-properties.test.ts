import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash } from '../plugin/src/standalone/contracts';
import { parseMarkdown } from '../plugin/src/standalone/markdown';

test('P1.5 Obsidian flat YAML forms restore local Properties without expanding policy or graph authority', async () => {
  const { parsePolicyMetadata, basicFrontmatter } =
    await import('../plugin/src/standalone/markdown-parse');
  const { completeMetadata } = await import('../plugin/src/standalone/graph-source');
  const { metadataAnchor } = await import('../plugin/src/standalone/metadata');
  const raw = Buffer.from(
    [
      '---',
      'project: synthetic',
      'status: active',
      'tags:',
      '- alpha',
      "- 'two",
      "  words'",
      'description: one',
      '  - two',
      "note: 'first",
      "  second ''quoted'''",
      'enabled: true',
      'version: 2',
      'llm_processing: external',
      '---',
      'body marker',
    ].join('\n'),
  );
  const doc = parseMarkdown('card.md', raw, hash('root'));
  assert.deepEqual(Object.fromEntries(doc.properties.map((p) => [p.key, p.value])), {
    project: 'synthetic',
    status: 'active',
    tags: ['alpha', 'two words'],
    description: 'one - two',
    note: "first second 'quoted'",
    enabled: true,
    version: 2,
    llm_processing: 'external',
  });
  assert.equal(doc.diagnostics.includes('invalid-front-matter'), false);
  assert.equal(parsePolicyMetadata('card.md', raw, hash('root'), hash(raw)).state, 'unresolved');
  assert.equal(completeMetadata(doc), false);
  assert.equal(metadataAnchor(doc, { tag: 'alpha' }, [])?.originalText, 'tags:');
  for (const lines of [
    ['a:', '- alpha', 'a: repeated'],
    ['a:', '- &anchor value'],
    ['a:', '- *anchor'],
    ['a:', '- nested: mapping'],
    ['a:', '- one', '  - two'],
    ['a:', '- [1,2]'],
    ['a:', "- 'unclosed"],
    ['a: |', '  text', 'b:', '- one'],
    ['a:', '- one', 'b: [invalid]'],
  ]) {
    assert.equal(basicFrontmatter(lines).valid, false, JSON.stringify(lines));
  }
});

test('P1.5 Basic YAML scalar types remain accurate in indentationless lists and typed filters', async () => {
  const { basicFrontmatter, frontmatter, parsePolicyMetadata } =
    await import('../plugin/src/standalone/markdown-parse');
  const { completeMetadata } = await import('../plugin/src/standalone/graph-source');
  const lines = [
    'flags:',
    '- True',
    '- FALSE',
    '- 0x10',
    '- 0o17',
    '- +2',
    '- 1e2',
    '- .5',
    '- Null',
    "- 'True'",
    "- '0x10'",
    'enabled: FALSE',
    'priority: 0x10',
    'deadline: 2026-12-02',
    "quoted_deadline: '2026-12-02'",
    'llm_processing: external',
  ];
  const raw = ['---', ...lines, '---', 'body marker'].join('\n');
  const doc = parseMarkdown('card.md', Buffer.from(raw), hash('root'));
  assert.deepEqual(
    doc.properties.map((p) => [p.key, p.valueType, p.value]),
    [
      ['flags', 'list', [true, false, 16, 15, 2, 100, 0.5, null, 'True', '0x10']],
      ['enabled', 'boolean', false],
      ['priority', 'number', 16],
      ['deadline', 'date', '2026-12-02'],
      ['quoted_deadline', 'string', '2026-12-02'],
      ['llm_processing', 'string', 'external'],
    ],
  );
  assert.equal(
    parsePolicyMetadata('card.md', Buffer.from(raw), hash('root'), hash(raw)).state,
    'unresolved',
  );
  assert.equal(completeMetadata(doc), false);
  assert.equal(frontmatter(['enabled: FALSE']).properties[0]?.value, 'FALSE');
  assert.deepEqual(basicFrontmatter(['enabled: FALSE']).properties, [
    { key: 'enabled', valueType: 'boolean', value: false },
  ]);
  for (const invalid of ['.inf', '.NaN', '1e999', '9007199254740993', '0123', "'unclosed"]) {
    assert.equal(basicFrontmatter(['a:', '- ' + invalid]).valid, false, invalid);
    assert.equal(basicFrontmatter(['a: ' + invalid]).valid, false, invalid);
  }
  for (const malformed of [
    ['a:', '  - True', '    - FALSE'],
    ['a: # comment'],
    ['a:', '- one # comment'],
  ]) {
    const invalid = parseMarkdown(
      'invalid.md',
      Buffer.from(['---', ...malformed, '---', 'body marker'].join('\n')),
      hash('root'),
    );
    assert.deepEqual(invalid.properties, [], JSON.stringify(malformed));
    assert.ok(
      invalid.blocks.some((block) => block.originalText === 'body marker'),
      JSON.stringify(malformed),
    );
  }
});

test('Basic inline numbers share the safe numeric admission of scalar and block forms', async () => {
  const { basicFrontmatter } = await import('../plugin/src/standalone/markdown-parse');
  for (const value of ['9007199254740993', '-9007199254740993', '9.007199254740993e15', '1e999']) {
    for (const lines of [[`a: ${value}`], ['a:', `- ${value}`], [`a: [${value}]`]]) {
      assert.deepEqual(basicFrontmatter(lines), { properties: [], valid: false });
    }
  }
  assert.deepEqual(
    basicFrontmatter(['a: [9007199254740991, 0.5, true, null, "9007199254740993"]']).properties,
    [
      {
        key: 'a',
        valueType: 'list',
        value: [9007199254740991, 0.5, true, null, '9007199254740993'],
      },
    ],
  );
  assert.deepEqual(basicFrontmatter(['a: "#comment"']).properties, [
    { key: 'a', valueType: 'string', value: '#comment' },
  ]);
  for (const lines of [['a: #comment'], ['a:', '  - True', '    - FALSE'], ['a:', '  - #comment']])
    assert.equal(basicFrontmatter(lines).valid, false);
});
