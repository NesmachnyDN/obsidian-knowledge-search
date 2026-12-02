/** Read lexical JS/TS comments using the existing pinned Prettier parsers. */
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { parsers as javascript } from 'prettier/plugins/babel';
import { parsers as typescript } from 'prettier/plugins/typescript';

const { path, source } = JSON.parse(readFileSync(0, 'utf8'));
const ts = ['.ts', '.tsx', '.mts', '.cts'].includes(extname(path));
const parser = ts ? typescript.typescript : javascript.babel;
const ast = await parser.parse(source, { filepath: path });
if (!Array.isArray(ast.comments)) throw new Error('Missing lexical comment inventory');
process.stdout.write(
  JSON.stringify(ast.comments.map(({ value, loc }) => [loc.start.line - 1, value])),
);
