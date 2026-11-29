// The app's style policy on the dev server, in headless WebKit, the engine of
// Mine's window (ARCHITECTURE.md, 078). The dev server sends the `style-src`
// of `src-tauri/tauri.conf.json` with a nonce, as Tauri does; this audit opens
// the note's editor on `/__editing` and checks that:
//
// - the page has the app's policy: `style-src` with the nonce and without
//   `'unsafe-inline'`;
// - the policy is in force: a `<style>` without the nonce is refused and its
//   rule does not apply;
// - nothing of the page is refused: every `<style>` it holds carries the
//   nonce, CodeMirror's own `<style>` among them, and its rules apply to the
//   editor. The one exception is the graph's libraries, which take no nonce:
//   their rules stand in `global.css`, and their `<style>` is refused in the
//   app too (078, rule 3).
//
// A library that inserts a `<style>` without the page's nonce fails here, as
// the editor without CodeMirror's rules did only in the built app (51.45).
// Starts and stops its own Vite.
import { webkit } from 'playwright';
import { COLD_START_MS, startAuditVite } from './audit-vite.mjs';
import { appStyleSources } from './app-style-policy.mjs';

const PAGE = '/__editing';
/** The `<style>` of force-graph and float-tooltip, by its first rule, and the
 *  modules that insert it: refused by design (078, rule 3). */
const REFUSED_BY_DESIGN = ['.force-graph-container ', '.float-tooltip-kap '];
const REFUSED_BY_DESIGN_SOURCE = /\/(?:react-force-graph-2d|force-graph|float-tooltip)\.js\b/;

let failed = false;
function check(name, ok, detail = '') {
  if (!ok) failed = true;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` (${detail})`}`);
}

const vite = await startAuditVite();
let browser;
try {
  browser = await webkit.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  // Every refusal of the page, from its first byte.
  await page.addInitScript(() => {
    window.__styleRefusals = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__styleRefusals.push({ directive: event.effectiveDirective, sample: event.sample, source: event.sourceFile });
    });
  });
  const response = await page.goto(`${vite.origin}${PAGE}?theme=light`, { waitUntil: 'domcontentloaded', timeout: COLD_START_MS });
  await page.waitForSelector('.mine-note-editor .cm-content', { timeout: COLD_START_MS });
  await page.waitForTimeout(300);

  const policy = response?.headers()['content-security-policy'] ?? '';
  const sources = policy.match(/style-src\s+([^;]*)/)?.[1].trim().split(/\s+/) ?? [];
  const nonce = sources.find((source) => source.startsWith("'nonce-"))?.slice(7, -1);
  check('the page has the app\'s style-src with a nonce',
    nonce && sources.filter((source) => !source.startsWith("'nonce-")).join(' ') === appStyleSources().join(' '),
    policy || 'no Content-Security-Policy');
  check('the policy has no \'unsafe-inline\'', !sources.includes("'unsafe-inline'"), policy);

  const found = await page.evaluate((byDesign) => {
    const styles = [...document.querySelectorAll('style')];
    const editor = document.querySelector('.mine-note-editor .cm-content')?.closest('.cm-editor');
    return {
      styles: styles.length,
      bare: styles
        .filter((style) => !style.nonce && !byDesign.some((rule) => style.textContent.trimStart().startsWith(rule)))
        .map((style) => style.textContent.slice(0, 80)),
      // CodeMirror's own `<style>`: the rules of its themes, under the
      // generated classes `ͼ1`, `ͼ2`, ….
      codeMirror: styles.some((style) => style.nonce && /(?:^|\n)\.ͼ\w/.test(style.textContent)),
      editorDisplay: editor ? getComputedStyle(editor).display : null,
      refusals: window.__styleRefusals.filter((refusal) => refusal.directive.startsWith('style-src')),
    };
  }, REFUSED_BY_DESIGN);
  found.refusals = found.refusals.filter((refusal) => !REFUSED_BY_DESIGN_SOURCE.test(refusal.source ?? ''));
  check('every <style> of the page carries the nonce', found.bare.length === 0,
    `${found.bare.length} of ${found.styles}: ${JSON.stringify(found.bare)}`);
  check('CodeMirror\'s <style> carries the nonce', found.codeMirror);
  check('CodeMirror\'s rules apply to the editor', found.editorDisplay === 'flex', `display: ${found.editorDisplay}`);
  check('nothing of the page is refused', found.refusals.length === 0, JSON.stringify(found.refusals));

  // A `<style>` without the nonce, as a library without one inserts it.
  const probe = await page.evaluate(async () => {
    const before = window.__styleRefusals.length;
    const style = document.createElement('style');
    style.textContent = 'body { --style-policy-probe: refused; }';
    document.head.appendChild(style);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const applied = getComputedStyle(document.body).getPropertyValue('--style-policy-probe').trim();
    style.remove();
    return { applied, refused: window.__styleRefusals.slice(before).some((refusal) => refusal.directive.startsWith('style-src')) };
  });
  check('a <style> without the nonce is refused', probe.refused && probe.applied === '', JSON.stringify(probe));
} finally {
  await browser?.close();
  await vite.close();
}
process.exitCode = failed ? 1 : 0;
