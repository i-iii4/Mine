// SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ9: the open element reads no kind. The
// first tests prove the check sees a reader; the last runs it over the
// repository.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { check, isTestFile, kindReads, OPEN_ELEMENT_CODE, withoutComments } from './open-element-kind-readers.mjs';

const names = (text, allowed) => kindReads(text, allowed).reads.map((read) => `${read.line}:${read.name}`);

test('ОЭ9: a read of the kind, the record or the file is seen', () => {
  assert.deepEqual(names('const kind = element.element_kind;\n'), ['1:element_kind']);
  assert.deepEqual(names('const parts = deriveElementContent(element);\n'), ['1:deriveElementContent']);
  assert.deepEqual(names('if (element.media_file) {}\nconst a = 1;\nconst b = x.media_file;\n'), ['1:media_file', '3:media_file']);
});

test('ОЭ9: comments, longer names and the allowed declaration are not reported', () => {
  assert.deepEqual(names('// element.element_kind\n/* media_file */\nconst media_file_origin = 1;\n'), []);
  assert.deepEqual(names('const text = "// not a comment"; const k = e.element_kind;\n'), ['1:element_kind']);
  const panel = 'function MetadataPanel() {\n  return element.element_kind;\n}\nfunction Body() {\n  return element.media_file;\n}\n';
  assert.deepEqual(names(panel, ['MetadataPanel']), ['5:media_file']);
  assert.deepEqual(kindReads('const a = 1;\n', ['MetadataPanel']).missing, ['MetadataPanel']);
  assert.equal(withoutComments('a // b\nc').split('\n').length, 2);
});

test('ОЭ9: tests are not read', () => {
  assert.equal(isTestFile('src/components/Detail.test.tsx'), true);
  assert.equal(isTestFile('src/components/Detail.tsx'), false);
  const root = mkdtempSync(join(tmpdir(), 'open-element-kind-readers-'));
  try {
    const files = {
      'src/components/Detail.tsx': 'function MetadataPanel() {\n  return element.element_kind;\n}\n',
      'src/components/reading/Article.tsx': 'export const a = 1;\n',
      'src/components/reading/Article.test.tsx': 'expect(element.element_kind).toBe("article");\n',
      'src/components/editing/Editor.tsx': 'export const kind = element.element_kind;\n',
      'src/lib/editing/noteSurface.ts': 'export const b = 2;\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    assert.deepEqual(check(root), ['src/components/editing/Editor.tsx:1:29 reads `element_kind`']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ОЭ9: the open element of the repository reads no kind', () => {
  assert.ok(OPEN_ELEMENT_CODE.length > 0);
  assert.deepEqual(check(), []);
});
