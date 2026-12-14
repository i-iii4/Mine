// What each browser audit of `test:browser` looks at, for the run of the
// changed places (`verify:changed`, scripts/verify-changed.mjs; user's
// decision of 06.12.2026). Most of it is read from the sources: an audit's
// imports and the files it names, the pages and modules they load, the Rust
// modules a Cargo binary it runs uses (scripts/test-reach.mjs). This file holds
// what the sources do not say: the page an audit opens by its address, and
// what a changed file outside every audit's reach means.

/**
 * Pages and files each audit opens by address, which its source does not
 * name as a file. Every audit of browser-audits.mjs has its entry, an empty
 * one when its source names all it loads: scripts/verify-changed.test.mjs
 * fails on an audit missing here.
 */
export const AUDIT_PAGES = {
  'scripts/feed-scroll-audit.mjs': [],
  'scripts/feed-images-audit.mjs': [],
  'scripts/feed-growth-audit.mjs': [],
  'scripts/graph-view-audit.mjs': [],
  // The snapshot and the previews it shows are made by the cold-space-audit
  // binary, which browser-audits.mjs runs before the audits.
  'scripts/cold-space-browser-audit.mjs': ['src-tauri/src/tooling/cold_space_audit.rs'],
  // `/__sidebar-reorder-audit` of the dev server: a route of src/main.tsx.
  'scripts/sidebar-reorder-audit.mjs': ['index.html'],
  // `edge-states.html` of the dev server, by its full address.
  'scripts/edge-states-audit.mjs': ['edge-states.html'],
  'scripts/selection-menu-audit.mjs': [],
  'scripts/sidebar-action-audit.mjs': [],
  'scripts/top-row-wrap-audit.mjs': [],
  'scripts/glass-row-audit.mjs': [],
  'scripts/glass-row-speed-audit.mjs': [],
  'scripts/glass-menu-audit.mjs': [],
  'scripts/detail-image-geometry-audit.mjs': [],
  'scripts/settings-menu-audit.mjs': [],
  // The root page of its own Vite: the whole app.
  'scripts/element-drag-scroll-audit.mjs': ['index.html'],
  'scripts/frame-cost-run-audit.mjs': ['index.html'],
  'scripts/menu-panel-audit.mjs': [],
  'scripts/fade-text-audit.mjs': [],
  'scripts/outside-window-audit.mjs': [],
  // The built app's pages, which scripts/built-app-pages.mjs names.
  'scripts/menu-person-audit.mjs': [],
  'scripts/menu-open-frame-audit.mjs': [],
  'scripts/icloud-evicted-audit.mjs': [],
  'scripts/collection-create-audit.mjs': [],
  'scripts/tab-title-audit.mjs': [],
  'scripts/narrow-window-audit.mjs': [],
  'scripts/sidebar-strip-audit.mjs': [],
  'scripts/reading-mode-audit.mjs': [],
  // `/__editing`: a route of src/main.tsx.
  'scripts/editing-audit.mjs': ['index.html'],
  'scripts/style-policy-audit.mjs': ['index.html'],
  // The root page of its own Vite: the whole app.
  'scripts/focus-ring-audit.mjs': ['index.html'],
  'scripts/paste-feed-audit.mjs': ['index.html'],
  'scripts/feed-arrow-hold-audit.mjs': ['index.html'],
  'scripts/keyboard-hints-audit.mjs': ['index.html'],
  'scripts/image-preview-motion-audit.mjs': [],
  'scripts/element-peek-motion-audit.mjs': [],
  'scripts/element-open-audit.mjs': [],
  'scripts/element-full-page-handover-audit.mjs': [],
  'scripts/element-full-page-rows-audit.mjs': [],
  'scripts/tooltip-motion-audit.mjs': [],
  'scripts/swipe-scroller-audit.mjs': [],
  'scripts/search-overlay-audit.mjs': [],
  'scripts/editing-perf-audit.mjs': [],
};

/** A changed file that selects no audit and asks for no reason: a document,
 *  or a test no browser audit runs (Vitest, node:test, cargo test). */
export const IGNORED = [
  { match: /\.md$/, unless: /^scripts\/fixtures\//, kind: 'document' },
  { match: /^(?:LICENSE|docs\/.*)$/, kind: 'document' },
  { match: /\.(?:test|spec)\.[cm]?[jt]sx?$/, kind: 'test' },
  { match: /^src\/test\//, kind: 'test' },
  { match: /^src-tauri\/(?:tests|src\/native_host_tests)\//, kind: 'test' },
];

/** `audits: 'all'`: every audit, the speed audits too. */
export const ALL = 'all';

/**
 * What a changed file outside every audit's reach selects, first match wins.
 * They add to what the reach selects for files that every page depends on
 * without importing them (`ALL`). `audits: []` says, with its reason, that no
 * browser audit executes the file: the command names such files and selects
 * nothing for them. A file no rule matches and no audit reaches gets the
 * fallback (scripts/verify-changed.mjs, FALLBACK).
 */
export const AREAS = [
  {
    match: /^(?:vite\.config\.ts|tsconfig(?:\.base|\.app)?\.json|bun\.lock)$/,
    audits: ALL,
    reason: 'Vite builds every page an audit opens with this configuration and these packages',
  },
  {
    match: /^(?:Cargo\.toml|Cargo\.lock|src-tauri\/Cargo\.toml|mine-core\/Cargo\.toml|src-tauri\/build\.rs)$/,
    audits: ['scripts/cold-space-browser-audit.mjs'],
    reason: 'the cold-space-audit binary, which makes the cold space\'s snapshot, is built with it',
  },
  {
    match: /^(?:src-tauri|mine-core)\//,
    audits: [],
    reason: 'the backend outside the cold-space-audit binary: the audits run the interface over app-backend-stand-in.mjs and the cargo tests of verify:core check this code; its contract with the interface reaches the audits through the interface files that use src/types/generated.ts',
  },
  {
    match: /^(?:extension|safari-extension)\/|^vite\.(?:extension|overlay)\.config\.ts$|^tsconfig\.extension\.json$/,
    audits: [],
    reason: 'the clipper: no audit page loads it; Vitest of verify:core and verify:built-app check it',
  },
  {
    match: /^scripts\//,
    audits: [],
    reason: 'a script of another check or the runner of test:browser itself, which verify:core and every selected audit run',
  },
  {
    match: /^(?:\.github|\.claude)\/|^(?:\.gitignore|eslint\.config\.js|components\.json|AGENTS\.md)$/,
    audits: [],
    reason: 'settings of the repository and its tools, which no page loads; lint of verify:core reads eslint.config.js',
  },
];
