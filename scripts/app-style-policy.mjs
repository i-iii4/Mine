// The style policy of the app's pages outside the app (ARCHITECTURE.md, 078):
// what the dev server and the audits' own servers send, so a `<style>`
// without the page's nonce is refused there as WebKit refuses it in Mine.
//
// Tauri serves each HTML page with the CSP of `src-tauri/tauri.conf.json`
// (`app.security.csp`) and, for `style-src`, puts a fresh nonce on every
// `<style>` of the page that has none, adds `'self'` when the directive lacks
// it and then `'nonce-…'` (tauri 2.10.3, `manager::set_csp`,
// `replace_csp_nonce`; tauri-utils, `html::inject_nonce_token`). The same
// steps here read the same file, so the policy outside the app cannot drift
// from the app's.
//
// Only `style-src` is sent. The other directives name what exists in the app
// alone (`asset:`, the IPC of Tauri) or would stop the dev server's own
// machinery that the built app does not have (its inline preamble script,
// its socket); the breakage they guard against is not the one 078 is about.
import { createHash, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// A path, not a URL: under jsdom the global URL is not the one `node:fs` takes.
const CONFIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'tauri.conf.json');

/**
 * The directives of the app's CSP by name, each a list of sources.
 * @param {string | Record<string, string | string[]> | null | undefined} csp
 * @returns {Map<string, string[]>}
 */
export function cspDirectives(csp) {
  const directives = new Map();
  if (!csp) return directives;
  if (typeof csp === 'string') {
    for (const part of csp.split(';')) {
      const [name, ...sources] = part.trim().split(/\s+/);
      if (name) directives.set(name, sources);
    }
    return directives;
  }
  for (const [name, sources] of Object.entries(csp)) {
    directives.set(name, Array.isArray(sources) ? [...sources] : sources.split(/\s+/).filter(Boolean));
  }
  return directives;
}

/**
 * The app's CSP, as `tauri.conf.json` holds it.
 * @returns {string | Record<string, string | string[]> | null}
 */
export function appCsp() {
  return JSON.parse(readFileSync(CONFIG, 'utf8')).app?.security?.csp ?? null;
}

/**
 * The sources of `style-src` a page with a `<style>` gets from Tauri, without
 * the nonce: the configured ones and `'self'`, which Tauri adds when missing.
 * @param {ReturnType<typeof appCsp>} [csp]
 * @returns {string[]}
 */
export function appStyleSources(csp = appCsp()) {
  const sources = [...(cspDirectives(csp).get('style-src') ?? [])];
  if (!sources.includes("'self'")) sources.push("'self'");
  return sources;
}

/**
 * The `Content-Security-Policy` value of a page whose `<style>` carries
 * `nonce`.
 * @param {string} nonce
 * @param {ReturnType<typeof appCsp>} [csp]
 */
export function stylePolicy(nonce, csp = appCsp()) {
  return `style-src ${[...appStyleSources(csp), `'nonce-${nonce}'`].join(' ')}`;
}

/** A fresh nonce, a decimal number as Tauri makes it. */
export function newStyleNonce() {
  return String(randomInt(1, 2 ** 48 - 1));
}

/**
 * `html` with `nonce` on every `<style>` that has no nonce of its own, as
 * Tauri marks a page before serving it.
 * @param {string} html
 * @param {string} nonce
 */
export function stampStyleNonce(html, nonce) {
  return html.replace(/<style\b([^>]*)>/gi, (tag, attributes) =>
    (/\snonce\s*=/i.test(attributes) ? tag : `<style nonce="${nonce}"${attributes}>`));
}

/**
 * Answers a request with the HTML page at `path` as Tauri serves a page of
 * the app: a fresh nonce on its `<style>` and the app's `style-src` with it.
 * Every server of the audits answers its pages so.
 * @param {import('node:http').ServerResponse} response
 * @param {string} path
 */
export function sendAppPage(response, path) {
  const nonce = newStyleNonce();
  response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': stylePolicy(nonce) });
  response.end(stampStyleNonce(readFileSync(path, 'utf8'), nonce));
}

/**
 * What the Vite config sets for `command` (`vite.config.ts`). The dev server
 * gives its pages a nonce and the app's `style-src` with it: Vite puts the
 * nonce on the page's own tags and on every `<style>` its client inserts for
 * an imported stylesheet. A build has neither: Tauri stamps its own nonce and
 * skips a `<style>` that already has one.
 * @param {string} command
 * @param {string} [nonce]
 * @param {ReturnType<typeof appCsp>} [csp]
 * @returns {{ html: { cspNonce?: string }, headers: Record<string, string> }}
 */
export function viteStylePolicy(command, nonce = newStyleNonce(), csp = appCsp()) {
  if (command !== 'serve') return { html: {}, headers: {} };
  return { html: { cspNonce: nonce }, headers: { 'Content-Security-Policy': stylePolicy(nonce, csp) } };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** The libraries that insert a `<style>` and take no nonce (078, rule 3). */
const NO_NONCE_LIBRARIES = ['node_modules/force-graph/dist/force-graph.mjs', 'node_modules/float-tooltip/dist/float-tooltip.mjs'];

/**
 * The CSP hashes of the `<style>` that force-graph and float-tooltip insert
 * when their module loads, and of the empty `<style>` each appends before it
 * fills it. Their rules stand in `global.css`, and the browser refuses these
 * `<style>` in the app as well (ARCHITECTURE.md, 078, rule 3). Read from the
 * installed libraries, so an update of their rules updates the hashes.
 * @returns {Set<string>}
 */
export function refusedByDesignHashes() {
  const hash = (/** @type {string} */ text) => `sha256-${createHash('sha256').update(text).digest('base64')}`;
  const hashes = new Set([hash('')]);
  for (const library of NO_NONCE_LIBRARIES) {
    const source = readFileSync(join(ROOT, library), 'utf8');
    /** @type {string[]} */
    const rules = [...source.matchAll(/var css_\w+ = ("(?:[^"\\]|\\.)*")/g)].map((match) => JSON.parse(match[1] ?? '""'));
    if (rules.length === 0) throw new Error(`${library}: its inserted stylesheet was not found`);
    for (const text of rules) hashes.add(hash(text));
  }
  return hashes;
}

/**
 * Whether a console message is the refusal of one of those `<style>`:
 * Chromium names the hash of the refused text in it.
 * @param {string} message
 * @param {Set<string>} [hashes]
 */
export function isRefusedByDesign(message, hashes = refusedByDesignHashes()) {
  if (!/Content Security Policy directive 'style-src/.test(message)) return false;
  const named = message.match(/'(sha256-[A-Za-z0-9+/=]+)'/)?.[1];
  return named !== undefined && hashes.has(named);
}
