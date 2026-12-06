// The selection of `verify:changed` (scripts/verify-changed.mjs; user's
// decision of 06.12.2026): the browser audits that look at the changed files,
// a fallback for a file nothing links, nothing for documents and tests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { ALL, AREAS, AUDIT_PAGES, IGNORED } from './browser-audit-areas.mjs';
import { createReach } from './test-reach.mjs';
import {
  BROWSER_AUDITS, DECLARATIONS, ROOT, auditReaches, committedPaths, ignoredKind, listAudits,
  packageJsonChange, pagesProblems, registryLinks, selectAudits,
} from './verify-changed.mjs';

const audits = listAudits(readFileSync(join(ROOT, BROWSER_AUDITS), 'utf8'));
const reach = createReach(ROOT);
const reaches = auditReaches(audits, { reach });
const registry = registryLinks(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/reliability/registry.json'), 'utf8')), audits);
const select = (changed, options = {}) => selectAudits(changed, {
  audits, reaches, registry, ...options,
  declarationsOnly: path => { try { return reach.declarationsOnly(path); } catch { return false; } },
});
const scripts = result => result.selected.map(audit => audit.script);
const nonSpeed = audits.filter(audit => !audit.speed).map(audit => audit.script);

test('every audit of browser-audits.mjs is in the map, with pages that exist', () => {
  assert.ok(audits.length > 30, `${audits.length} audits read from ${BROWSER_AUDITS}`);
  assert.equal(new Set(audits.map(audit => audit.script)).size, audits.length);
  assert.ok(audits.some(audit => audit.speed) && audits.some(audit => !audit.speed));
  assert.deepEqual(pagesProblems(audits), []);
});

test('the map names an audit it lacks, an audit no run has and a page that is gone', () => {
  const pages = { 'scripts/b-audit.mjs': ['gone.html'], 'scripts/c-audit.mjs': [] };
  assert.deepEqual(pagesProblems([{ script: 'scripts/a-audit.mjs' }, { script: 'scripts/b-audit.mjs' }], pages, () => false), [
    'scripts/a-audit.mjs: no entry in AUDIT_PAGES (scripts/browser-audit-areas.mjs)',
    'scripts/b-audit.mjs: its page gone.html does not exist',
    `scripts/c-audit.mjs: in AUDIT_PAGES, not run by ${BROWSER_AUDITS}`,
  ]);
});

test('the speed audits are read from browser-audits.mjs', () => {
  assert.deepEqual(listAudits(`await runAudit("scripts/a-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/b-audit.mjs", {}, onAuditChildChange, ["--skip-rust"], SPEED);
    await runAudit("scripts/c-audit.mjs", {
      KEY: value,
    }, onAuditChildChange);`), [
    { script: 'scripts/a-audit.mjs', speed: false },
    { script: 'scripts/b-audit.mjs', speed: true },
    { script: 'scripts/c-audit.mjs', speed: false },
  ]);
});

test('a changed component selects the audits whose pages load it, and only them', () => {
  const result = select(['src/components/FadeScrollRow.tsx']);
  assert.ok(scripts(result).includes('scripts/narrow-window-audit.mjs'), scripts(result).join('\n'));
  // The whole app loads it, so do the audits of the built app's pages.
  assert.ok(scripts(result).includes('scripts/menu-person-audit.mjs'));
  // The probe page of the fading text does not.
  assert.ok(result.skipped.some(audit => audit.script === 'scripts/fade-text-audit.mjs'));
  assert.equal(result.fallback, false);
  for (const audit of result.selected) assert.deepEqual(audit.files, ['src/components/FadeScrollRow.tsx']);
});

test('a module of the menu panel selects the panel\'s audit; a page of its own selects its audit alone', () => {
  assert.ok(scripts(select(['src/lib/menuSpec.ts'])).includes('scripts/menu-panel-audit.mjs'));
  assert.deepEqual(scripts(select(['src/dev/fadeTextProbe.tsx'])), ['scripts/fade-text-audit.mjs']);
});

test('a changed backend file: the cold space\'s Rust selects its audit, the rest is named with its reason', () => {
  assert.deepEqual(scripts(select(['src-tauri/src/storage/files.rs'])), ['scripts/cold-space-browser-audit.mjs']);
  const tabs = select(['src-tauri/src/tabs/drag.rs']);
  assert.deepEqual(scripts(tabs), []);
  assert.equal(tabs.fallback, false);
  assert.deepEqual(tabs.none.map(item => item.path), ['src-tauri/src/tabs/drag.rs']);
  assert.match(tabs.none[0].reason, /app-backend-stand-in\.mjs/);
});

test('only documents and tests select nothing and ask for no fallback', () => {
  const result = select(['SPEC_TABS.md', 'docs/save-core-acceptance.md', 'src/lib/menuSpec.test.ts', 'src/test/namedElements.ts',
    'scripts/verify-changed.test.mjs']);
  assert.deepEqual(scripts(result), []);
  assert.equal(result.fallback, false);
  assert.deepEqual(result.ignored.map(item => item.kind), ['document', 'document', 'test', 'test', 'test']);
  // A fixture an audit reads is not a document.
  assert.equal(ignoredKind('scripts/fixtures/reading-mode.md'), null);
  assert.ok(scripts(select(['scripts/fixtures/reading-mode.md'])).includes('scripts/reading-mode-audit.mjs'));
});

test('a file nothing links is named, and every audit but the speed audits runs', () => {
  const result = select(['src/brand-new-module.ts', 'SPEC_TABS.md']);
  assert.deepEqual(result.unlinked, ['src/brand-new-module.ts']);
  assert.equal(result.fallback, true);
  assert.deepEqual(scripts(result), nonSpeed);
  for (const audit of result.selected) assert.deepEqual(audit.files, ['fallback']);
});

test('a deleted file is left to its importers; a file that only declares types selects nothing', () => {
  const result = select(['src/components/Gone.tsx', 'src/types/generated.ts'], { exists: path => path !== 'src/components/Gone.tsx' });
  assert.deepEqual(result.deleted, ['src/components/Gone.tsx']);
  assert.deepEqual(result.none, [{ path: 'src/types/generated.ts', reason: DECLARATIONS }]);
  assert.equal(result.fallback, false);
});

test('the build\'s configuration selects every audit, the speed audits too', () => {
  assert.deepEqual(scripts(select(['vite.config.ts'])), audits.map(audit => audit.script));
  assert.equal(AREAS.find(rule => rule.match.test('bun.lock')).audits, ALL);
});

test('package.json: the packages select every audit, an audit\'s command its audit, another check\'s command nothing', () => {
  const before = { name: 'mine', dependencies: { react: '19.0.0' }, scripts: { 'test:menu-panel': 'node scripts/menu-panel-audit.mjs', lint: 'eslint .' } };
  const text = value => JSON.stringify(value);
  assert.equal(packageJsonChange(text(before), text({ ...before, dependencies: { react: '19.1.0' } }), audits).audits, ALL);
  assert.deepEqual(packageJsonChange(text(before), text({ ...before, scripts: { ...before.scripts, 'test:menu-panel': 'node scripts/menu-panel-audit.mjs --x' } }), audits).audits,
    ['scripts/menu-panel-audit.mjs']);
  const other = packageJsonChange(text(before), text({ ...before, scripts: { ...before.scripts, lint: 'eslint . --fix' } }), audits);
  assert.deepEqual(other.audits, []);
  assert.deepEqual(scripts(select(['package.json'], { packageJson: other })), []);
  assert.equal(packageJsonChange('', text(before), audits).audits, ALL);
});

test('the batch 5867fcad..8ca8c206 selects the five audits it broke, through its product files alone', () => {
  // Its scripts and package.json left out: the audits must be reached by the
  // product's files, and with no fallback.
  const product = committedPaths(ROOT, '5867fcad', '8ca8c206')
    .filter(path => !path.startsWith('scripts/') && path !== 'package.json');
  const result = select(product, { exists: path => path !== 'src/components/VideoFromBlob.tsx' });
  assert.deepEqual(result.unlinked, []);
  assert.equal(result.fallback, false);
  const selected = scripts(result);
  for (const audit of ['menu-person', 'focus-ring', 'paste-feed', 'element-drag-scroll', 'menu-panel']) {
    assert.ok(selected.includes(`scripts/${audit}-audit.mjs`), `${audit}: ${selected.join(', ')}`);
  }
});

test('every rule of the map has its reason or its audits, and every ignored rule its kind', () => {
  const known = new Set(audits.map(audit => audit.script));
  for (const rule of AREAS) {
    assert.ok(rule.reason.length > 30, String(rule.match));
    if (Array.isArray(rule.audits)) for (const script of rule.audits) assert.ok(known.has(script), script);
  }
  for (const rule of IGNORED) assert.ok(['document', 'test'].includes(rule.kind));
  for (const files of Object.values(AUDIT_PAGES)) assert.ok(Array.isArray(files));
});
