// The check before a build and a push (user's decision of 06.12.2026,
// CLAUDE.md): `verify:core`, then only the browser audits of `test:browser`
// that look at the files changed since the installed build. The full set,
// `bun run verify`, runs apart and the build does not wait for it.
//
// An audit looks at a file when the file is in its reach: the audit's script
// and the scripts it imports, the pages and modules they load and the files
// they name, the Rust modules of a Cargo binary they run
// (scripts/test-reach.mjs), followed to the end, with stylesheets and the
// scripts of HTML pages. The reliability registry adds its own bindings of
// files to audits. What the sources cannot say is written in
// scripts/browser-audit-areas.mjs: the page an audit opens by its address, and
// what a changed file outside every reach means. A changed file of the
// interface or the backend that nothing links to an audit is named, and the
// fallback runs: every audit but the speed audits.
//
//   node scripts/verify-changed.mjs [--base <revision>] [--to <revision>] [--dry-run]
//
// The base is the commit of the installed Mine (`mine --version`), else
// origin/main. Uncommitted edits and new files count as changed. `--to`
// compares the base with a commit instead, to see what a past batch would
// have selected. `--dry-run` prints the selection and runs nothing.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { ALL, AREAS, AUDIT_PAGES, IGNORED } from './browser-audit-areas.mjs';
import { changeBase, changedPaths } from './reliability-registry-check.mjs';
import { createReach } from './test-reach.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const BROWSER_AUDITS = 'scripts/browser-audits.mjs';
const REGISTRY = 'scripts/fixtures/reliability/registry.json';

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
// A file of the repository named in an audit's comments: the Rust geometry an
// audit repeats, a module whose behaviour it checks.
const NAMED_FILE = /\b(?:src-tauri\/src|mine-core\/src|src)\/[\w./-]+?\.(?:rs|tsx?|css|html)\b/g;

function isFile(path) {
  try { return statSync(path).isFile(); } catch { return false; }
}

/** The audits of browser-audits.mjs in their order, each with whether it
 *  measures time (`SPEED`). */
export function listAudits(source) {
  const audits = [];
  for (const match of source.matchAll(/runAudit\(\s*"(scripts\/[^"]+)"([\s\S]*?)\);/g)) {
    audits.push({ script: match[1], speed: /\bSPEED\b/.test(match[2]) });
  }
  return audits;
}

/** What is wrong with AUDIT_PAGES against the audits: an audit with no entry,
 *  an entry of no audit, a page that does not exist. */
export function pagesProblems(audits, pages = AUDIT_PAGES, exists = path => isFile(join(ROOT, path))) {
  const problems = [];
  const scripts = new Set(audits.map(audit => audit.script));
  for (const script of scripts) {
    if (!Array.isArray(pages[script])) problems.push(`${script}: no entry in AUDIT_PAGES (scripts/browser-audit-areas.mjs)`);
  }
  for (const [script, files] of Object.entries(pages)) {
    if (!scripts.has(script)) problems.push(`${script}: in AUDIT_PAGES, not run by ${BROWSER_AUDITS}`);
    for (const file of files ?? []) if (!exists(file)) problems.push(`${script}: its page ${file} does not exist`);
  }
  return problems;
}

/** Files a page, a stylesheet or a script loads that test-reach does not read:
 *  the scripts and stylesheets of HTML, `@import` and `url()` of CSS, the
 *  stylesheets a script imports. */
function assetLinks(root, path, text) {
  const found = [];
  const add = (specifier, base) => {
    const bare = specifier.replace(/[?#].*$/, '');
    if (!bare || /^(?:[a-z]+:|\/\/|#)/i.test(bare)) return;
    const candidates = bare.startsWith('/')
      ? [join(root, bare.slice(1)), join(root, 'public', bare.slice(1))]
      : bare.startsWith('@/') ? [join(root, 'src', bare.slice(2))] : [join(root, base, bare)];
    for (const candidate of candidates) {
      if (isFile(candidate)) {
        found.push(normalize(candidate).slice(normalize(root).length).replace(/^\/+/, ''));
        return;
      }
    }
  };
  const base = dirname(path);
  if (path.endsWith('.html')) {
    for (const match of text.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) add(match[1], base);
  } else if (path.endsWith('.css')) {
    for (const match of text.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)/g)) add(match[1], base);
    for (const match of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) add(match[1], base);
  } else if (SCRIPT.test(path)) {
    for (const match of text.matchAll(/import\s+(?:[^'"]*?from\s+)?["']([^"']+\.css(?:\?[^"']*)?)["']/g)) add(match[1], base);
  }
  return found;
}

/**
 * The reach of every audit: the set of repository files it looks at.
 * `reach` is scripts/test-reach.mjs's; `read` gives a file's text.
 */
export function auditReaches(audits, { root = ROOT, reach = createReach(root), pages = AUDIT_PAGES,
  read = path => readFileSync(join(root, path), 'utf8') } = {}) {
  const direct = new Map();
  const linksOf = path => {
    if (direct.has(path)) return direct.get(path);
    const links = new Set();
    let text = null;
    try { text = read(path); } catch { /* not a text file of the repository */ }
    if (text !== null) {
      if (SCRIPT.test(path) || path.endsWith('.rs')) {
        try { for (const item of reach.reach(path)) links.add(item); } catch { /* a source test-reach cannot parse */ }
      }
      for (const item of assetLinks(root, path, text)) links.add(item);
    }
    direct.set(path, links);
    return links;
  };
  const reaches = new Map();
  for (const { script } of audits) {
    const named = [...read(script).matchAll(NAMED_FILE)].map(match => match[0]).filter(path => isFile(join(root, path)));
    const seen = new Set([script, ...(pages[script] ?? []), ...named]);
    const queue = [...seen];
    while (queue.length) {
      for (const next of linksOf(queue.pop())) {
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    reaches.set(script, seen);
  }
  return reaches;
}

/** The reliability registry's bindings of files to audits: a path of an entry
 *  whose tests include an audit. */
export function registryLinks(registry, audits) {
  const scripts = new Set(audits.map(audit => audit.script));
  const links = new Map();
  for (const entry of registry.changeCoverage ?? []) {
    const named = (entry.tests ?? []).filter(test => scripts.has(test));
    for (const path of named.length ? entry.paths : []) {
      if (!links.has(path)) links.set(path, new Set());
      for (const script of named) links.get(path).add(script);
    }
  }
  return links;
}

/**
 * What a change of package.json selects. The packages and the settings of
 * the build are every page's: every audit. A command of an audit selects that
 * audit. The other commands are other checks': nothing.
 */
export function packageJsonChange(beforeText, afterText, audits) {
  let before, after;
  try { before = JSON.parse(beforeText); after = JSON.parse(afterText); } catch {
    return { audits: ALL, reason: 'package.json at the base cannot be read: the packages of every page may have changed' };
  }
  const changedKeys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => key !== 'scripts' && JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  if (changedKeys.length) return { audits: ALL, reason: `${changedKeys.join(', ')} of package.json: the packages and settings of every page` };
  const scripts = { before: before.scripts ?? {}, after: after.scripts ?? {} };
  const names = [...new Set([...Object.keys(scripts.before), ...Object.keys(scripts.after)])]
    .filter(name => scripts.before[name] !== scripts.after[name]);
  const selected = new Set();
  for (const name of names) {
    for (const { script } of audits) {
      if ([scripts.before[name], scripts.after[name]].some(command => command?.includes(script))) selected.add(script);
    }
  }
  return selected.size
    ? { audits: [...selected], reason: 'the package.json command of the audit changed' }
    : { audits: [], reason: `only commands of other checks changed in package.json (${names.join(', ') || 'none'})` };
}

/** Whether `path` is a document or a test no browser audit runs. */
export function ignoredKind(path, ignored = IGNORED) {
  const rule = ignored.find(item => item.match.test(path) && !(item.unless && item.unless.test(path)));
  return rule ? rule.kind : null;
}

/**
 * The selection for the `changed` paths. `reaches` and `registry` link files
 * to audits (auditReaches, registryLinks), `exists` says whether a path is
 * still there, `packageJson` is packageJsonChange's answer when package.json
 * changed. The fallback for an unlinked file is every audit but the speed
 * audits: the file may be loaded by any page, and the speed audits measure
 * the time of their own pages, which their reach names.
 */
export function selectAudits(changed, { audits, reaches, registry = new Map(), areas = AREAS, ignored = IGNORED,
  exists = () => true, declarationsOnly = () => false, packageJson = null }) {
  const reasons = new Map(audits.map(audit => [audit.script, []]));
  const paths = [...new Set(changed)].sort();
  const result = { changed: paths.length, ignored: [], deleted: [], none: [], unlinked: [], fallback: false };
  const add = (script, why) => reasons.get(script)?.push(why);
  for (const path of paths) {
    const kind = ignoredKind(path, ignored);
    if (kind) { result.ignored.push({ path, kind }); continue; }
    if (!exists(path)) { result.deleted.push(path); continue; }
    const linked = new Set();
    for (const [script, files] of reaches) if (files.has(path)) linked.add(script);
    for (const script of registry.get(path) ?? []) linked.add(script);
    const area = path === 'package.json' && packageJson ? packageJson : areas.find(rule => rule.match.test(path));
    const areaAudits = area?.audits === ALL ? audits.map(audit => audit.script) : (area?.audits ?? []);
    for (const script of areaAudits) linked.add(script);
    if (linked.size) {
      for (const script of linked) add(script, path);
    } else if (declarationsOnly(path)) {
      result.none.push({ path, reason: DECLARATIONS });
    } else if (area) {
      result.none.push({ path, reason: area.reason });
    } else {
      result.unlinked.push(path);
    }
  }
  if (result.unlinked.length) {
    result.fallback = true;
    for (const audit of audits) if (!audit.speed) add(audit.script, 'fallback');
  }
  result.selected = audits.filter(audit => reasons.get(audit.script).length)
    .map(audit => ({ ...audit, files: [...new Set(reasons.get(audit.script))] }));
  result.skipped = audits.filter(audit => !reasons.get(audit.script).length);
  return result;
}

/** Why a file that only declares selects nothing (scripts/test-reach.mjs,
 *  `declarationsOnly`). */
export const DECLARATIONS = 'they only declare types: tsc of verify:core checks them, and nothing of them runs in a page';

/** The selection as the lines the command prints. */
export function selectionReport(result, audits, base) {
  const lines = [`Changed since ${base.label}: ${result.changed} files.`];
  const list = (files, count = 4) => files.length <= count ? files.join(', ') : `${files.slice(0, count).join(', ')} and ${files.length - count} more`;
  lines.push('', `Browser audits selected: ${result.selected.length} of ${audits.length}.`);
  for (const audit of result.selected) {
    const files = audit.files.filter(file => file !== 'fallback');
    const why = files.length ? list(files) : '';
    const fallback = audit.files.includes('fallback') ? (files.length ? '; fallback' : 'fallback') : '';
    lines.push(`  ${audit.script}${audit.speed ? ' (speed)' : ''}: ${why}${fallback}`);
  }
  if (result.skipped.length) {
    lines.push('', `Skipped, no changed file in their reach: ${result.skipped.length}.`);
    for (const audit of result.skipped) lines.push(`  ${audit.script}${audit.speed ? ' (speed)' : ''}`);
  }
  if (result.unlinked.length) {
    lines.push('', `No audit is linked to these files, so every audit but the speed audits runs (fallback): ${result.unlinked.length}.`);
    for (const path of result.unlinked) lines.push(`  ${path}`);
    lines.push('  Link them in scripts/browser-audit-areas.mjs.');
  }
  if (result.none.length) {
    lines.push('', `No browser audit executes these files: ${result.none.length}.`);
    const byReason = new Map();
    for (const { path, reason } of result.none) byReason.set(reason, [...(byReason.get(reason) ?? []), path]);
    for (const [reason, paths] of byReason) lines.push(`  ${list(paths, 6)}: ${reason}.`);
  }
  if (result.deleted.length) lines.push('', `Deleted, their importers are checked instead: ${list(result.deleted, 6)}.`);
  const documents = result.ignored.filter(item => item.kind === 'document').length;
  const tests = result.ignored.length - documents;
  if (result.ignored.length) lines.push('', `Select nothing: ${documents} documents, ${tests} tests outside test:browser.`);
  return lines;
}

/** The commit of the installed Mine, which `mine --version` prints, if this
 *  repository has it. */
export function installedCommit(root = ROOT, execute = spawnSync) {
  const version = execute('mine', ['--version'], { encoding: 'utf8' });
  if (version.error || version.status !== 0) return null;
  const commit = /\bcommit ([0-9a-f]{7,40})\b/.exec(version.stdout ?? '')?.[1];
  if (!commit) return null;
  const known = execute('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: root, encoding: 'utf8' });
  return known.status === 0 ? commit : null;
}

/** The paths changed between two commits. */
export function committedPaths(root, base, to, execute = spawnSync) {
  const changed = execute('git', ['diff', '--name-only', base, to], { cwd: root, encoding: 'utf8' });
  if (changed.status !== 0) throw new Error(`Cannot compare ${base} with ${to}`);
  return changed.stdout.split('\n').filter(Boolean);
}

function argument(argv, name) {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  if (!argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error(`Missing ${name} value`);
  return argv[index + 1];
}

function main(argv) {
  const requested = argument(argv, '--base');
  const installed = requested ? null : installedCommit();
  const base = requested
    ? { revision: changeBase(ROOT, requested), label: requested }
    : installed
      ? { revision: changeBase(ROOT, installed), label: `the installed build ${installed.slice(0, 8)}` }
      : { revision: changeBase(ROOT, 'origin/main'), label: 'origin/main (no installed build is known)' };
  const audits = listAudits(readFileSync(join(ROOT, BROWSER_AUDITS), 'utf8'));
  const problems = pagesProblems(audits);
  if (problems.length) throw new Error(`scripts/browser-audit-areas.mjs is behind ${BROWSER_AUDITS}:\n${problems.join('\n')}`);
  const to = argument(argv, '--to');
  if (to && !argv.includes('--dry-run')) throw new Error('--to shows a past batch\'s selection: use it with --dry-run');
  const changed = to ? committedPaths(ROOT, base.revision, to) : changedPaths(ROOT, base.revision);
  let packageJson = null;
  if (changed.includes('package.json')) {
    const before = spawnSync('git', ['show', `${base.revision}:package.json`], { cwd: ROOT, encoding: 'utf8' });
    const after = to
      ? spawnSync('git', ['show', `${to}:package.json`], { cwd: ROOT, encoding: 'utf8' }).stdout ?? ''
      : readFileSync(join(ROOT, 'package.json'), 'utf8');
    packageJson = packageJsonChange(before.status === 0 ? before.stdout : '', after, audits);
  }
  const reach = createReach(ROOT);
  const result = selectAudits(changed, {
    audits,
    reaches: auditReaches(audits, { reach }),
    declarationsOnly: path => { try { return reach.declarationsOnly(path); } catch { return false; } },
    registry: registryLinks(JSON.parse(readFileSync(join(ROOT, REGISTRY), 'utf8')), audits),
    exists: path => existsSync(join(ROOT, path)),
    packageJson,
  });
  console.log(selectionReport(result, audits, to ? { ...base, label: `${base.label} to ${to}` } : base).join('\n'));
  if (argv.includes('--dry-run')) return 0;

  console.log('\n$ bun run verify:core');
  const core = spawnSync('bun', ['run', 'verify:core'], { cwd: ROOT, stdio: 'inherit' });
  if (core.status !== 0) return core.status ?? 1;
  if (result.selected.length === 0) {
    console.log('\nNo browser audit to run.');
    return 0;
  }
  const only = result.selected.map(audit => audit.script).join(',');
  console.log(`\n$ MINE_BROWSER_AUDITS_ONLY=… node ${BROWSER_AUDITS}  (${result.selected.length} audits)`);
  const browser = spawnSync(process.execPath, [BROWSER_AUDITS], {
    cwd: ROOT, stdio: 'inherit', env: { ...process.env, MINE_BROWSER_AUDITS_ONLY: only },
  });
  return browser.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
