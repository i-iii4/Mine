// The open element reads no kind (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1, ОЭ9). It
// is the note's text in the editor whatever the note holds: its kind
// (`element_kind`), the reading of its record (`deriveElementContent`) and its
// file (`media_file`) decide nothing there. This check reads the code of the
// open element, its reading mode, its editor and the rule of its surface, and
// names every place that touches one of them. The panel of the element's
// details (`MetadataPanel` in Detail.tsx) may: it shows the element's facts,
// and the article audio's controls in it read the kind by their own rules
// (SPEC_ARTICLE_AUDIO.md).
//
// Tests are not read. Comments are not code.
//
// `node scripts/open-element-kind-readers.mjs` prints every such place and
// fails on any.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
export const repositoryRoot = join(here, '..');

/** The code of the open element: files and folders, from the root. */
export const OPEN_ELEMENT_CODE = [
  'src/components/Detail.tsx',
  'src/components/reading',
  'src/components/editing',
  'src/lib/editing/noteSurface.ts',
];

/** What the open element does not read. */
const KIND_READS = /\b(?:element_kind|deriveElementContent|media_file)\b/g;

/** The top-level declarations of a file that may read them, by file. */
export const ALLOWED_DECLARATIONS = new Map([
  ['src/components/Detail.tsx', ['MetadataPanel']],
]);

/** Whether a file holds tests only, by its name. */
export function isTestFile(file) {
  return /\.test\.tsx?$/.test(file);
}

/** `text` with every comment turned into spaces; line breaks stay, so a
 *  place in the result is the same place in `text`. A `//` or `/*` inside a
 *  string is read as a string's. */
export function withoutComments(text) {
  const out = text.split('');
  const blank = (from, to) => {
    for (let at = from; at < to; at += 1) if (out[at] !== '\n') out[at] = ' ';
  };
  let at = 0;
  while (at < text.length) {
    const sign = text[at];
    const two = text.slice(at, at + 2);
    if (two === '//') {
      const end = text.indexOf('\n', at);
      const stop = end === -1 ? text.length : end;
      blank(at, stop);
      at = stop;
    } else if (two === '/*') {
      const end = text.indexOf('*/', at + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(at, stop);
      at = stop;
    } else if (sign === '"' || sign === "'" || sign === '`') {
      let end = at + 1;
      while (end < text.length && text[end] !== sign) end += text[end] === '\\' ? 2 : 1;
      at = end + 1;
    } else {
      at += 1;
    }
  }
  return out.join('');
}

/** The lines of the top-level declaration `name` in `text`: from its line to
 *  the line before the next top-level declaration. */
function declarationLines(lines, name) {
  const start = lines.findIndex((line) => new RegExp(`^(?:export )?(?:function|const|class) ${name}\\b`).test(line));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !/^(?:export )?(?:async )?(?:function|const|let|class|interface|type) /.test(lines[end])) end += 1;
  return { start, end };
}

/** Every place of `text` that reads a kind, outside the declarations
 *  `allowed`: `{ line, column, name }`, one-based. A declaration of the list
 *  that is not in the file is reported as `missing`. */
export function kindReads(text, allowed = []) {
  const code = withoutComments(text);
  const lines = code.split('\n');
  const ranges = [];
  const missing = [];
  for (const name of allowed) {
    const range = declarationLines(lines, name);
    if (range) ranges.push(range);
    else missing.push(name);
  }
  const reads = [];
  lines.forEach((line, index) => {
    if (ranges.some(({ start, end }) => index >= start && index < end)) return;
    for (const match of line.matchAll(KIND_READS)) {
      reads.push({ line: index + 1, column: match.index + 1, name: match[0] });
    }
  });
  return { reads, missing };
}

/** The code files under `entry`, from the root. */
function codeFiles(root, entry) {
  const path = join(root, entry);
  if (statSync(path).isFile()) return [entry];
  return readdirSync(path, { recursive: true })
    .map((name) => join(entry, String(name)).split(sep).join('/'))
    .filter((file) => /\.tsx?$/.test(file) && !isTestFile(file));
}

export function check(root = repositoryRoot) {
  const problems = [];
  for (const entry of OPEN_ELEMENT_CODE) {
    for (const file of codeFiles(root, entry)) {
      const { reads, missing } = kindReads(readFileSync(join(root, file), 'utf8'), ALLOWED_DECLARATIONS.get(file) ?? []);
      for (const read of reads) problems.push(`${file}:${read.line}:${read.column} reads \`${read.name}\``);
      for (const name of missing) problems.push(`${file}: the allowed declaration \`${name}\` is not there`);
    }
  }
  return problems;
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  const problems = check();
  if (problems.length > 0) {
    console.error('The open element reads a kind (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1):');
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log('The open element reads no kind.');
}
