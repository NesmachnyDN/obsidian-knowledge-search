/** Normalize the additional, bounded flat YAML forms emitted by Obsidian and
 * ordinary YAML serializers for local Basic retrieval only. This is not a
 * general YAML interpreter or an AI policy proof. Keep the existing scalar
 * interpreter and fail closed on unsupported or ambiguous syntax. */
const KEY = /^([A-Za-z_][\w-]*):(?:[ \t]*(.*))?$/;
const ITEM = /^( *)- (.*)$/;
const SINGLE_QUOTED = /^'(?:[^']|'')*'$/u;
const PLAIN_START = /^(?:[-?:](?:\s|$)|[!&*{}[\]#|>"'%@`])/u;

function hasUnsafeControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if ((code < 32 && code !== 9) || code === 133 || code === 8232 || code === 8233) return true;
  }
  return false;
}

function normalizedFlatScalar(value: string): string | null {
  const scalar = value.trim();
  if (scalar.startsWith("'")) return SINGLE_QUOTED.test(scalar) ? scalar : null;
  if (scalar.startsWith('"') || scalar.startsWith('[')) return scalar;
  return PLAIN_START.test(scalar) || /(?:^|\s)#/u.test(scalar) ? null : scalar;
}

function foldedScalar(first: string, continuation: readonly string[]): string | null {
  const start = first.trim();
  if (!continuation.length) return normalizedFlatScalar(start);
  if (!start || continuation.some((line) => !line.trim() || line.includes('\t'))) return null;
  const folded = [start, ...continuation.map((line) => line.trim())].join(' ');
  if (start.startsWith("'")) {
    if (SINGLE_QUOTED.test(start) || !SINGLE_QUOTED.test(folded)) return null;
    return JSON.stringify(folded.slice(1, -1).replace(/''/g, "'"));
  }
  if (PLAIN_START.test(start) || /[[\]{}&*!]|\0|(?:^|\s)#|:\s/u.test(folded)) return null;
  return JSON.stringify(folded);
}

function consumeList(
  lines: readonly string[],
  start: number,
  key: string,
  indent: number,
  output: string[],
): number | null {
  output.push(`${key}:`);
  let index = start;
  while (index < lines.length && !KEY.test(lines[index]!)) {
    const item = ITEM.exec(lines[index++]!);
    if (!item || item[1]!.length !== indent) return null;
    const continuation: string[] = [];
    while (index < lines.length && !KEY.test(lines[index]!)) {
      const next = ITEM.exec(lines[index]!);
      if (next) {
        if (next[1]!.length !== indent) return null;
        break;
      }
      const line = lines[index]!;
      if (!line.trim() || line.length - line.trimStart().length <= indent) return null;
      continuation.push(line);
      index++;
    }
    const scalar = foldedScalar(item[2]!, continuation);
    if (scalar === null) return null;
    output.push(`  - ${scalar}`);
  }
  return index;
}

function consumeScalar(
  lines: readonly string[],
  start: number,
  key: string,
  raw: string,
  output: string[],
): number | null {
  const continuation: string[] = [];
  let index = start;
  while (index < lines.length && !KEY.test(lines[index]!)) {
    const line = lines[index++]!;
    if (!/^ +\S/u.test(line)) return null;
    continuation.push(line);
  }
  const scalar = foldedScalar(raw, continuation);
  if (scalar === null) return null;
  output.push(`${key}: ${scalar}`);
  return index;
}

export function normalizeBasicFrontmatter(lines: readonly string[]): string[] | null {
  if (lines.some(hasUnsafeControl)) return null;
  const output: string[] = [];
  for (let index = 0; index < lines.length;) {
    const match = KEY.exec(lines[index++]!);
    if (!match) return null;
    const key = match[1]!;
    const raw = (match[2] ?? '').trim();
    const firstItem = !raw && index < lines.length ? ITEM.exec(lines[index]!) : null;
    const next = firstItem
      ? consumeList(lines, index, key, firstItem[1]!.length, output)
      : consumeScalar(lines, index, key, raw, output);
    if (next === null) return null;
    index = next;
  }
  return output;
}
