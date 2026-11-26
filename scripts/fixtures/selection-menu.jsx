import React from "react";
import { createRoot } from "react-dom/client";
import { SearchOverlay } from "../../src/components/SearchOverlay";
import { Detail } from "../../src/components/Detail";
import "../../src/styles/global.css";

const noop = () => {};
const element = {
  id: 1, slug: "fixture", title: "Selection fixture", display_title: "Selection fixture",
  element_kind: "article", frontmatter_type: "article", body: "Author: @test\n\nAuthor: @test",
  body_hash: "fixture-hash", saved_at: "2026-09-13T00:00:00Z", tags: [],
  url: null, author: null, media_file: null, thumbnail: null, description: null,
  related_notes: [], preview_manifest: null, preview_state: "missing", width: null, height: null,
  fallback_label: "Selection fixture", first_image: null, media_urls: null, media_dimensions: null,
  thumb_mtime: 0, thumb_format: null, feed_playback: null,
};
const tags = Array.from({ length: 24 }, (_, i) => ({ tag: `Channel ${String(i).padStart(2, "0")}`, count: i }));
window.auditActions = [];
window.__TAURI_INTERNALS__ = {
  // The editor's Edit menu and focus work name the window they run in.
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
  // Event subscriptions: no event comes in this fixture (paste-feed-audit.mjs).
  transformCallback: () => 0,
  unregisterCallback: () => {},
  convertFileSrc: () => "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  invoke: async (command) => {
    if (command === "get_element") return element;
    // The open element edits its note at once and asks the disk for the body it
    // shows (NoteEditor.tsx), as the backend answers (commands.ts).
    if (command === "begin_note_edit") return element;
    if (command === "note_body_state") return { body_hash: element.body_hash, body: element.body };
    if (command === "list_grid_elements" || command === "search_grid_elements") return {
      generation: 1, elements: [element], total: 1, has_more: false, next_cursor: null,
    };
    return null;
  },
};
const detail = new URLSearchParams(location.search).has("detail");
createRoot(document.getElementById("root")).render(detail ? (
  <Detail element={element} vaultPath="/tmp/fixture" thumbsRootPath="/tmp/fixture"
    tags={tags} onClose={noop} onNavigate={noop} onToggleTag={noop}
    onCreateAndAssign={noop} onTagsChanged={noop} onRequestRename={noop} onRequestDelete={noop}
    onTextSelectionDrop={async (payload, tag) => { window.auditActions.push({ payload, tag }); }}
    onTextSelectionDelete={async (payload) => { window.auditActions.push({ payload, deleted: true }); }} />
) : (
  <SearchOverlay open query="" vaultPath="/tmp/fixture" tags={tags}
    onQueryChange={noop} onClose={noop} onOpenElement={noop} onToggleTag={noop}
    onCreateAndAssign={noop} loadElementTags={async () => new Map([[element.slug, []]])} />
));
