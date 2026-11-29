import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { pageStyleNonce } from "@/lib/pageStyleNonce";

/**
 * The page's nonce for the `<style>` CodeMirror inserts with its base theme
 * and the editors' own themes (SPEC_EDITING.md, Л15; ARCHITECTURE.md, 078).
 * Without it the app's CSP refuses that `<style>`, and the editor stands
 * without any of CodeMirror's rules. CodeMirror makes the `<style>` once per
 * page, when the first editor mounts, so every editor carries the nonce: the
 * note's and a table cell's.
 */
export function editorStyleNonce(): Extension {
  const nonce = pageStyleNonce();
  return nonce ? EditorView.cspNonce.of(nonce) : [];
}
