// The nonce of the page's own styles (ARCHITECTURE.md, «078: Стили библиотек
// под CSP с nonce»). The CSP lives in `src-tauri/tauri.conf.json`
// (`app.security.csp`). At build time Tauri marks every `<style>` of the
// page's HTML with a nonce token; when it serves the page it puts a fresh
// number in its place and adds `'nonce-…'` to `style-src`. With a nonce in
// the policy, `'unsafe-inline'` no longer counts: WebKit refuses every
// `<style>` without the nonce and every `style` attribute the HTML parser
// meets. A library that inserts a `<style>` has to carry this nonce; styles
// set through the CSSOM (`element.style`) are not checked.

import { setNonce } from "get-nonce";

/**
 * The nonce Tauri gave the page's own `<style>`, or `undefined` where the page
 * has none. The dev server and the audits' servers put a nonce on the page and
 * send the app's `style-src` with it (`scripts/app-style-policy.mjs`), so there
 * too a `<style>` without it is refused.
 */
export function pageStyleNonce(doc: Document = document): string | undefined {
  const style = doc.querySelector<HTMLStyleElement>("style[nonce]");
  // The browser hides the attribute's value once the page is parsed; the
  // property keeps it.
  const nonce = style?.nonce || style?.getAttribute("nonce");
  return nonce || undefined;
}

/**
 * Hands the page's nonce to the libraries that ask `get-nonce` for it before
 * they insert a `<style>`: the style singleton of react-remove-scroll, which
 * Radix's Dialog, AlertDialog and modal menus mount. Each page calls it once,
 * before its first render.
 */
export function installPageStyleNonce(doc: Document = document): void {
  const nonce = pageStyleNonce(doc);
  if (nonce) setNonce(nonce);
}
