// SPEC_NOTE_BODY_CONTENT.md, МТ2.2, МТ-Т3: the `file` property of a note is
// touched only in the modules whose purpose it is. The first tests prove the
// check sees a reader; the last runs it over the repository.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import {
  isTestFile,
  productionCode,
  propertyAccesses,
  PROPERTY_MODULES,
  scanRepository,
} from './primary-media-readers.mjs';

const lines = (text) => propertyAccesses(text).map((access) => access.line);

function repository(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'primary-media-readers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('МТ-Т3: a reader of the property is seen in every form it is written', () => {
  assert.deepEqual(lines('fn f(element: &ElementFile) -> bool {\n    element.frontmatter.file.is_some()\n}\n'), [2]);
  assert.deepEqual(lines('let name = frontmatter.file.as_deref();\n'), [1]);
  assert.deepEqual(lines('let name = &fm.file;\n'), [1]);
  assert.deepEqual(lines('let name = element\n    .frontmatter\n    .file\n    .clone();\n'), [2]);
  // A write is a touch of the property too.
  assert.deepEqual(lines('rewritten.frontmatter.file = None;\n'), [1]);
  assert.deepEqual(lines('for property in [&mut note.frontmatter.file, &mut note.frontmatter.thumbnail] {}\n'), [1]);
  // Two on one line are two.
  assert.deepEqual(lines('a.frontmatter.file == b.frontmatter.file\n'), [1, 1]);
});

test('МТ-Т3: what is not the property is not reported', () => {
  // Another field, a field of another value, a method, a struct literal.
  assert.deepEqual(lines('element.frontmatter.thumbnail.is_some();\n'), []);
  assert.deepEqual(lines('element.frontmatter.file_name.is_some();\n'), []);
  assert.deepEqual(lines('let path = kept.file.clone();\nlet row = indexed.media_file.clone();\n'), []);
  assert.deepEqual(lines('let handle = frontmatter.file();\n'), []);
  assert.deepEqual(lines('Frontmatter { file: None, thumbnail: None }\n'), []);
  // Comments and literals are not code.
  assert.deepEqual(lines('// reads element.frontmatter.file\n/// `frontmatter.file` points at media\n'), []);
  assert.deepEqual(lines('/* element.frontmatter.file /* nested */ still a comment frontmatter.file */\n'), []);
  assert.deepEqual(lines('let text = "element.frontmatter.file";\nlet raw = r#"frontmatter.file "quoted""#;\n'), []);
  assert.deepEqual(lines("let quote = '\"'; let c = frontmatter.file.clone(); let d = '\\'';\n"), [1]);
  // A lifetime is no character literal: the code after it is still read.
  assert.deepEqual(lines("fn f<'a>(frontmatter: &'a Frontmatter) -> Option<&'a str> { frontmatter.file.as_deref() }\n"), [1]);
});

test('МТ-Т3: tests are not read', () => {
  const text = [
    '#[cfg(test)]',
    'use crate::domain::element::Frontmatter;',
    '',
    'fn production(element: &ElementFile) -> bool {',
    '    element.frontmatter.file.is_some()',
    '}',
    '',
    '#[cfg(test)]',
    'fn helper(element: &mut ElementFile) {',
    '    element.frontmatter.file = None;',
    '}',
    '',
    'fn after(element: &ElementFile) -> bool { element.frontmatter.file.is_none() }',
    '',
    '#[cfg(test)]',
    'mod tests {',
    '    #[test]',
    '    fn reads() {',
    '        let text = "}";',
    '        assert!(element.frontmatter.file.is_some());',
    '    }',
    '}',
    '',
  ].join('\n');
  assert.deepEqual(lines(text), [5, 13]);
  // A place in the cleaned code is the same place in the file.
  assert.equal(productionCode(text).length, text.length);
  assert.equal(productionCode(text).split('\n').length, text.split('\n').length);

  assert.equal(isTestFile('src-tauri/src/storage/index/body_media_tests.rs'), true);
  assert.equal(isTestFile('src-tauri/src/native_host_tests/cloud_tests.rs'), true);
  assert.equal(isTestFile('mine-core/src/legacy_names/tests.rs'), true);
  assert.equal(isTestFile('src-tauri/tests/note_format_on_a_copy.rs'), true);
  assert.equal(isTestFile('src-tauri/src/storage/index.rs'), false);
  assert.equal(isTestFile('src-tauri/src/test_log.rs'), false);
});

test('МТ-Т3: a reader outside the modules of the property fails the check, a stale module too', (t) => {
  const reader = 'pub fn has_media(element: &ElementFile) -> bool {\n    element.frontmatter.file.is_some()\n}\n';
  const root = repository(t, {
    'core/src/element.rs': reader,
    'app/src/storage/thumbnails.rs': `// a reader of the property\n${reader}`,
    'app/src/storage/index_tests.rs': reader,
    'app/src/storage/quiet.rs': 'pub fn nothing() {}\n',
    'app/src/storage/notes.md': 'element.frontmatter.file',
  });
  const modules = new Map([
    ['core/src/element.rs', 'holds the property'],
    ['app/src/storage/quiet.rs', 'touched it once'],
  ]);

  const { findings, stale } = scanRepository(root, modules, ['core/src', 'app/src']);

  assert.deepEqual(findings, [
    { file: 'app/src/storage/thumbnails.rs', line: 3, text: 'element.frontmatter.file.is_some()' },
  ]);
  assert.deepEqual(stale, ['app/src/storage/quiet.rs']);
});

test('МТ-Т3: nothing in the repository reads the property outside its modules', () => {
  const { findings, stale } = scanRepository();
  assert.deepEqual(findings, []);
  assert.deepEqual(stale, []);
  assert.ok(PROPERTY_MODULES.size > 0);
});
