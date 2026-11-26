// SPEC_ELEMENT_NAMING.md, ЭН9: the old names of an element do not come back.
// Tests ЭН-Т1 to ЭН-Т4, the run over the repository against its baseline,
// and the samples of the DOM sense check (ЭН9.6) and of the agreement search
// (ЭН11.3).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

import {
  agreementFindings,
  baselinePath,
  compareWithBaseline,
  counts,
  exceptionsPath,
  foreignPath,
  DOM_CHECK_ROOTS,
  domSenseFindings,
  fileWords,
  repositoryDomFindings,
  formatBaseline,
  loadExceptions,
  loadForeign,
  readBaseline,
  repositoryRoot,
  scanRepository,
} from './element-naming.mjs';

const rules = { foreign: loadForeign(), exceptions: [] };
const words = (file, text) => fileWords(file, text, rules).map((word) => word.word);

function scratch(t, prefix) {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

test('ЭН-Т1: every form of the old names is found, the words of other products are not', () => {
  assert.deepEqual(words('src/a.ts', 'export const FirstCard = 1;\n'), ['Card']);
  assert.deepEqual(words('src/a.rs', 'pub card_kind: CardKind,\n'), ['card', 'Card']);
  assert.deepEqual(words('src/a.tsx', '<div data-card-x="" />\n'), ['card']);
  assert.deepEqual(words('src/a.css', '.x { border-radius: var(--radius-card); }\n'), ['card']);
  assert.deepEqual(words('src/a.css', '.x { transform: var(--card-lift); }\n'), ['card']);
  assert.deepEqual(words('data/cards.json', '{}\n'), ['cards']);
  assert.deepEqual(words('src/Blocks.tsx', null), ['Blocks']);
  assert.deepEqual(words('src/components/reading/CodeBlock.tsx', null), []);
  assert.deepEqual(words('src/lib/editing/editorBlocks.ts', null), []);
  assert.deepEqual(words('SPEC_X.md', 'Открытая карточка и блоки автора.\n'), ['карточка', 'блоки']);
  assert.deepEqual(words('SPEC_X.md', 'Пять карточек, карточный вид.\n'), ['карточек', 'карточный']);

  const foreign = [
    'const x = <CodeBlock />; const y = isCodeBlock(node);\n',
    'p { display: block; } q { display: inline-block; margin-block-start: 0; }\n',
    'const style = { display: "block" };\n',
    '<div className="bg-card text-card-foreground block min-w-0" />\n',
    ':root { --card: oklch(1 0 0); --card-foreground: oklch(0 0 0); --color-card: var(--card); }\n',
    'pub struct ArenaBlock; fn f(arena_block: ArenaBlock) {}\n',
    '<blockquote>quote</blockquote> spawn_blocking(f); futures::executor::block_on(f);\n',
    'node.scrollIntoView({ block: "nearest" }); const size = entry.blockSize;\n',
    'A code block, an HTML block and the block id of Obsidian.\n',
  ];
  for (const text of foreign) assert.deepEqual(words('src/a.tsx', text), [], text);
});

/** The files part Ч3 renamed inside that no test of their own imports: the
 *  renaming is their whole change, and this test reads each of them. A file
 *  of `src/` holds no old name; the clipper's file, whose own names part Ч4
 *  renames, holds no more than its baseline. */
const RENAMED_WITHOUT_OWN_TEST = [
  'extension/popup/components/ChannelList.tsx',
  'src/components/CloudBadge.tsx',
  'src/components/ElementReferenceRow.tsx',
  'src/components/ElementRow.tsx',
  'src/components/PlayBadge.tsx',
  'src/components/ui/menu-icon-slot.tsx',
  'src/dev/ButtonAdaptationPage.tsx',
  'src/dev/ButtonDepthPage.tsx',
  'src/dev/ButtonsDecisionPage.tsx',
  'src/dev/ConnectIconsPage.tsx',
  'src/dev/TextLadderPage.tsx',
  'src/dev/UiInventoryPage.tsx',
  'src/dev/connectIconData.ts',
  'src/hooks/usePreviewFileRetry.ts',
  'src/lib/domSelectors.ts',
  'src/lib/feedVideoPoster.ts',
  'src/lib/wordWidths.ts',
  'src/workers/fontMetrics.worker.ts',
];

test('ЭН-Т1 over the files part Ч3 renamed that no test of their own imports', () => {
  const all = { foreign: loadForeign(), exceptions: loadExceptions() };
  for (const file of RENAMED_WITHOUT_OWN_TEST) {
    const found = fileWords(file, readFileSync(join(repositoryRoot, file), 'utf8'), all).map((word) => `${word.line} ${word.word}`);
    if (file.startsWith('src/')) assert.deepEqual(found, [], file);
    else assert.ok(found.length <= (readBaseline()[file] ?? 0), file);
  }
});

test('ЭН-Т2: a foreign entry or an exception that matches nothing is named', (t) => {
  const root = scratch(t, 'mine-element-naming-repo-');
  write(root, {
    'kept.md': 'The `card` key of layout.json stays readable.\n',
    'new.ts': 'export const FirstCard = 1;\n',
  });
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', 'kept.md'], { cwd: root });
  const used = { file: 'kept.md', text: 'The `card` key', reason: 'a sample' };
  const gone = { file: 'kept.md', text: 'not in the file', reason: 'a sample' };
  const never = { pattern: 'never-matches-anything', reason: 'a sample', expression: /never-matches-anything/g, scope: null };
  const scan = scanRepository(root, { foreign: [...rules.foreign, never], exceptions: [used, gone] });
  // The new file Git does not track yet is read too.
  assert.deepEqual(counts(scan.byFile), { 'new.ts': 1 });
  assert.deepEqual(scan.staleExceptions, [gone]);
  assert.ok(scan.staleForeign.includes(never));
});

test('ЭН-Т3: the baseline only goes down', () => {
  const baseline = { 'a.ts': 3, 'b.ts': 2 };
  assert.deepEqual(compareWithBaseline({ 'a.ts': 3, 'b.ts': 2 }, baseline), []);
  assert.deepEqual(compareWithBaseline({ 'a.ts': 4, 'b.ts': 2 }, baseline), [{ kind: 'grew', file: 'a.ts', count: 4, allowed: 3 }]);
  assert.deepEqual(compareWithBaseline({ 'a.ts': 3, 'b.ts': 2, 'c.ts': 1 }, baseline), [{ kind: 'new', file: 'c.ts', count: 1 }]);
  assert.deepEqual(compareWithBaseline({ 'a.ts': 3 }, baseline), [{ kind: 'shrank', file: 'b.ts', count: 0, allowed: 2 }]);
});

test('ЭН-Т4: «блок» of a Markdown block is not the entity', () => {
  assert.deepEqual(words('SPEC_EDITING.md', 'Блок рисуется из своего источника.\n'), []);
  assert.deepEqual(words('SPEC_CLIPPER.md', 'Блоки кода, блок формулы, блок-схема и блокировка записи.\n'), []);
  assert.deepEqual(words('SPEC_CLIPPER.md', 'Клиппер создаёт блок в пространстве.\n'), ['блок']);
});

test('an exception keeps the one place it names', () => {
  const exception = { file: 'ARCHITECTURE.md', text: 'ключ `cards` читается', reason: 'a sample' };
  const text = 'Прежний ключ `cards` читается. Новый `cards` нет.\n';
  assert.deepEqual(fileWords('ARCHITECTURE.md', text, { foreign: rules.foreign, exceptions: [exception] }).map((word) => word.word), ['cards']);
});

test('the repository holds no old name beyond its baseline, and every entry is used', () => {
  const scan = scanRepository();
  const problems = compareWithBaseline(counts(scan.byFile), readBaseline());
  assert.deepEqual(problems, [], 'run `node scripts/element-naming.mjs` for the places');
  assert.deepEqual(scan.staleForeign.map((entry) => entry.pattern), []);
  assert.deepEqual(scan.staleExceptions, []);
  for (const exception of loadExceptions()) assert.ok(exception.reason, `${exception.file}: an exception names its reason`);
  for (const entry of loadForeign()) assert.ok(entry.reason, `${entry.pattern}: a foreign entry names its reason`);
});

test('the check reads its data from scripts/fixtures/element-naming/', () => {
  assert.equal(foreignPath, join(repositoryRoot, 'scripts/fixtures/element-naming/foreign.json'));
  assert.equal(exceptionsPath, join(repositoryRoot, 'scripts/fixtures/element-naming/exceptions.json'));
  assert.equal(baselinePath, join(repositoryRoot, 'scripts/fixtures/element-naming/baseline.json'));
});

test('the baseline is in its format: keys in order, two-space JSON and a final newline', () => {
  const text = readFileSync(baselinePath, 'utf8');
  assert.equal(text, formatBaseline(JSON.parse(text)));
  const keys = Object.keys(JSON.parse(text));
  assert.deepEqual(keys, [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
});

/** A program over sample files that sees the DOM, React and hast types. */
function sampleProgram(t, files) {
  const root = scratch(t, 'mine-element-naming-dom-');
  symlinkSync(join(repositoryRoot, 'node_modules'), join(root, 'node_modules'));
  write(root, files);
  const program = ts.createProgram(Object.keys(files).map((file) => join(root, file)), {
    strict: true,
    noEmit: true,
    jsx: ts.JsxEmit.ReactJSX,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ['hast'],
    skipLibCheck: true,
  });
  return domSenseFindings(program, (file) => file.includes('/mine-element-naming-dom-') && !file.includes('/node_modules/'))
    .map((finding) => finding.name)
    .sort();
}

test('ЭН9.6: a DOM, React or hast `element` and a name of the platform are found', (t) => {
  const found = sampleProgram(t, {
    'dom.ts': [
      'export const element: HTMLElement = document.body;',
      'export const scrollElement: HTMLDivElement | null = null;',
      'export function rowElement(): HTMLDivElement | null { return null; }',
      'export type ElementType = string;',
      'export interface ElementInternals { slug: string }',
      '',
    ].join('\n'),
    'react.tsx': [
      'import type { ReactElement } from "react";',
      'export const element: ReactElement = <div />;',
      '',
    ].join('\n'),
    'hast.ts': [
      'import type { Element as HastElement } from "hast";',
      'export function hastElementsNamed(): HastElement[] { return []; }',
      'export const contentElement: HastElement | null = null;',
      '',
    ].join('\n'),
  });
  assert.deepEqual(found, ['ElementInternals', 'ElementType', 'contentElement', 'element', 'element', 'rowElement', 'scrollElement']);
});

test('ЭН9.6: the entity named `element` and the DOM named with its qualifier are left alone', (t) => {
  const found = sampleProgram(t, {
    'entity.ts': [
      'export interface LightElement { slug: string }',
      'export const element: LightElement = { slug: "a" };',
      'export const elements: LightElement[] = [element];',
      'export const scrollNode: HTMLDivElement | null = null;',
      'export const isDomElement = (value: unknown): value is Element => value instanceof Element;',
      'export function elementSlug(element: LightElement): string { return element.slug; }',
      '',
    ].join('\n'),
    'component.tsx': [
      'import type { ReactElement } from "react";',
      'export function FeedElement(): ReactElement { return <div />; }',
      '',
    ].join('\n'),
  });
  assert.deepEqual(found, []);
});

test('ЭН9.6 runs over the repository only in the areas whose part renamed them (ЭН10)', () => {
  // Part Ч3 adds `src/`, part Ч4 adds `extension/`.
  assert.deepEqual(DOM_CHECK_ROOTS, ['src/', 'extension/']);
});

test('ЭН-Т9: no own declaration of src/ or extension/ says `element` of a DOM node, a React element or a node of hast', () => {
  assert.deepEqual(repositoryDomFindings().map((finding) => `${finding.file}:${finding.line} ${finding.name}`), []);
});

test('ЭН11.3: a feminine word left by the change is found', () => {
  const found = agreementFindings('Открытая элемент закрылся. Элемент открылась. Тот элемент, которая лежит.').map((finding) => finding.text);
  assert.deepEqual(found, ['Открытая элемент', 'Элемент открылась', 'элемент, которая']);
  assert.deepEqual(agreementFindings('Открытый элемент открылся, а элемент, который лежит, виден.'), []);
});
