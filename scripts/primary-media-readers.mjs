// One reader of an element's media file (SPEC_NOTE_BODY_CONTENT.md, МТ2.2,
// МТ-Т3). The file of an element is named by the `file` property of a note in
// the earlier form or by the only embed of its text, and one function of the
// core says which: `element::primary_media`. Code that reads the property
// itself sees a note in the current form as an element without media, so the
// property is touched only where that is the purpose of the module
// (PROPERTY_MODULES). This check reads the Rust code of the application and
// names every other place that touches `frontmatter.file`.
//
// Tests are not read: they build notes of both forms on purpose. Comments
// and string literals are not code.
//
// `node scripts/primary-media-readers.mjs` prints every such place and every
// module of the list that no longer touches the property, and fails on any.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
export const repositoryRoot = join(here, '..');

/** The folders whose Rust code is read. */
export const CODE_ROOTS = ['mine-core/src', 'src-tauri/src'];

/** The modules whose purpose is the property itself. Nothing else may touch
 *  it. A module that stops touching it leaves this list (the check fails on a
 *  stale entry). */
export const PROPERTY_MODULES = new Map([
  ['mine-core/src/domain/element.rs', 'reads and writes the properties of a note and holds `primary_media`'],
  ['mine-core/src/domain/note_format.rs', 'converts a note of the earlier form (МТ9.2)'],
  ['src-tauri/src/storage/primary_media.rs', 'brings the property to a path and changes it for the commands of the application'],
]);

/** A touch of the property: the field `file` of a value named `frontmatter`
 *  (`element.frontmatter.file`, `frontmatter.file`) or `fm`. A method named
 *  `file` is something else. */
const PROPERTY_ACCESS = /\b(?:frontmatter|fm)\s*\.\s*file\b(?!\s*\()/g;

/** Whether a Rust file holds tests only, by its place and name. */
export function isTestFile(file) {
  const parts = file.split('/');
  const name = parts.at(-1);
  return (
    name === 'tests.rs' ||
    /_tests?\.rs$/.test(name) ||
    parts.slice(0, -1).some((folder) => folder === 'tests' || /_tests$/.test(folder))
  );
}

/** `text` with every comment and every string and character literal turned
 *  into spaces. Line breaks stay, so a place in the result is the same place
 *  in `text`. */
export function withoutCommentsAndLiterals(text) {
  const out = text.split('');
  const blank = (from, to) => {
    for (let at = from; at < to; at += 1) if (out[at] !== '\n') out[at] = ' ';
  };
  let at = 0;
  while (at < text.length) {
    const two = text.slice(at, at + 2);
    if (two === '//') {
      const end = text.indexOf('\n', at);
      const stop = end === -1 ? text.length : end;
      blank(at, stop);
      at = stop;
    } else if (two === '/*') {
      // A comment of this form nests.
      let depth = 1;
      let end = at + 2;
      while (end < text.length && depth > 0) {
        if (text.startsWith('/*', end)) { depth += 1; end += 2; }
        else if (text.startsWith('*/', end)) { depth -= 1; end += 2; }
        else end += 1;
      }
      blank(at, end);
      at = end;
    } else if (/^b?r#*"/.test(text.slice(at, at + 12)) && !/[A-Za-z0-9_]/.test(text[at - 1] ?? '')) {
      // A raw string ends at a quote followed by as many `#` as opened it.
      const open = /^b?r(#*)"/.exec(text.slice(at))[0];
      const hashes = open.length - open.indexOf('r') - 2;
      const close = text.indexOf(`"${'#'.repeat(hashes)}`, at + open.length);
      const end = close === -1 ? text.length : close + 1 + hashes;
      blank(at, end);
      at = end;
    } else if (text[at] === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      end = Math.min(end + 1, text.length);
      blank(at, end);
      at = end;
    } else if (text[at] === "'") {
      // A character literal holds one character or one escape and closes; a
      // lifetime (`'a`) never closes.
      const literal = /^'(?:\\(?:u\{[0-9A-Fa-f_]+\}|x[0-9A-Fa-f]{2}|.)|[^\\'\n])'/u.exec(text.slice(at, at + 16));
      if (literal) {
        blank(at, at + literal[0].length);
        at += literal[0].length;
      } else {
        at += 1;
      }
    } else {
      at += 1;
    }
  }
  return out.join('');
}

/** The code of a Rust file without its tests: every item under
 *  `#[cfg(test)]` is turned into spaces, after comments and literals were.
 *  A place in the result is the same place in `text`. */
export function productionCode(text) {
  const code = withoutCommentsAndLiterals(text).split('');
  const source = code.join('');
  const attribute = /#\[cfg\(test\)\]/g;
  for (let found = attribute.exec(source); found; found = attribute.exec(source)) {
    // The item the attribute stands on ends at its `;` or at the brace that
    // closes its body, whichever comes first outside brackets.
    let at = found.index + found[0].length;
    let depth = 0;
    let end = source.length;
    for (; at < source.length; at += 1) {
      const char = source[at];
      if (char === '(' || char === '[') depth += 1;
      else if (char === ')' || char === ']') depth -= 1;
      else if (char === ';' && depth === 0) { end = at + 1; break; }
      else if (char === '{' && depth === 0) {
        let braces = 1;
        at += 1;
        for (; at < source.length && braces > 0; at += 1) {
          if (source[at] === '{') braces += 1;
          else if (source[at] === '}') braces -= 1;
        }
        end = at;
        break;
      }
    }
    for (let blank = found.index; blank < end; blank += 1) if (code[blank] !== '\n') code[blank] = ' ';
    attribute.lastIndex = end;
  }
  return code.join('');
}

/** Every place of `text`, outside tests, that touches the property. */
export function propertyAccesses(text) {
  const code = productionCode(text);
  const lines = text.split('\n');
  const found = [];
  for (const match of code.matchAll(PROPERTY_ACCESS)) {
    const line = code.slice(0, match.index).split('\n').length;
    found.push({ line, text: lines[line - 1].trim() });
  }
  return found;
}

function rustFiles(root, folder) {
  const files = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) files.push(...rustFiles(root, path));
    else if (entry.name.endsWith('.rs')) files.push(path.split(sep).join('/'));
  }
  return files;
}

/** Every touch of the property outside the modules of the list, and the
 *  modules of the list that touch it no longer (or are gone). */
export function scanRepository(root = repositoryRoot, modules = PROPERTY_MODULES, roots = CODE_ROOTS) {
  const findings = [];
  const touching = new Set();
  for (const folder of roots) {
    for (const file of rustFiles(root, folder).sort()) {
      if (isTestFile(file)) continue;
      const accesses = propertyAccesses(readFileSync(join(root, file), 'utf8'));
      if (accesses.length === 0) continue;
      if (modules.has(file)) {
        touching.add(file);
        continue;
      }
      for (const access of accesses) findings.push({ file, ...access });
    }
  }
  const stale = [...modules.keys()].filter((file) => !touching.has(file));
  return { findings, stale };
}

// ─── Command line ───────────────────────────────────────────────────────────

function main() {
  const { findings, stale } = scanRepository();
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line} reads the \`file\` property itself: ${finding.text}`);
  }
  for (const file of stale) {
    console.error(`${relative(repositoryRoot, fileURLToPath(import.meta.url))}: ${file} no longer touches the property`);
  }
  if (findings.length > 0) {
    console.error('Ask `element::primary_media` for the media file of an element (SPEC_NOTE_BODY_CONTENT.md, МТ2.2).');
  }
  return findings.length > 0 || stale.length > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
