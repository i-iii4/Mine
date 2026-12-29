// The backend of the audits that act as a person does on the app's built
// pages (scripts/built-app-pages.mjs). Each page gets `installBackend` as an
// init script with one `config`: the elements and collections of a small space,
// and what the audit wants the backend to do differently. The stand-in
// answers every command the page boots on, keeps the collections it is told
// to make, records every command in `window.__auditCommands`, and delivers
// the backend's events through `window.__auditFire(event, payload)`.
//
// Commands the audit's Node side must answer (the menu panel between two
// pages, which only the real backend joins) go to `window.__auditRelay`, a
// binding the audit exposes on the page (`page.exposeBinding`).

/** The elements of the space: notes, links and pictures in turn. `inCloud`
 *  names the elements whose picture's contents wait in iCloud and that have no
 *  preview yet; `thumbless` names the pictures whose preview is not made. */
export function spaceElements({ count = 60, inCloud = [], thumbless = [] } = {}) {
  return Array.from({ length: count }, (_, index) => {
    const i = index + 1;
    const kind = i % 3 === 1 ? "note" : i % 3 === 2 ? "link" : "image";
    const slug = `element-${i}`;
    const cloud = inCloud.includes(slug);
    const noThumb = cloud || thumbless.includes(slug);
    return {
      id: i, slug,
      element_kind: kind === "note" ? "article" : kind === "image" ? "media" : "link",
      title: `Element ${i}`, display_title: `Element ${i}`, fallback_label: `Element ${i}`,
      content_heading: null, description: null,
      url: kind === "link" ? `https://example.com/${i}` : null,
      media_file: kind === "image" ? `Media/picture-${i}.png` : null,
      // A picture is a note of the earlier form: its file in the `file`
      // property, its body without the embed. The backend gives such a row
      // the part the text does not show yet, where the open element draws it
      // (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5; `pending_part_places` in
      // mine-core), and the open element draws nothing else of the file.
      media_file_origin: kind === "image" ? "property" : null,
      pending_parts: kind === "image" ? [{ at: 0, kind: "file", value: `Media/picture-${i}.png` }] : [],
      thumbnail: kind === "image" && !noThumb ? `/thumbs/${slug}.png` : null,
      saved_at: "2026-11-16T10:00:00Z", source: null,
      width: kind === "image" ? 800 : null, height: kind === "image" ? 600 : null,
      author: kind === "link" ? "Author" : null, preview_text: `Some text of element ${i}`,
      first_image: null, media_urls: null, media_dimensions: null,
      // A picture's preview in the app's cache: `<slug>.jpg` under the thumbs root.
      preview_manifest: kind === "image" && !noThumb
        ? JSON.stringify({ kind: "media", primary_preview_path: `${slug}.jpg`, width: 800, height: 600, preview_width: 400, preview_height: 300, tiles: [], overflow_count: 0 })
        : null,
      feed_playback: null, thumb_format: kind === "image" && !noThumb ? "png" : null, thumb_mtime: 0,
      related_notes: [], origin: null, index_warning: null,
      content_in_cloud: cloud,
      tags: ["Inbox"], collections: ["Inbox"],
      body: kind === "note" ? `# Element ${i}\n\nText of the note.` : "", body_hash: `h${i}`,
    };
  });
}

/**
 * The stand-in, run in the page before its scripts. `config`:
 * - `elements`: the space's elements (`spaceElements`);
 * - `collections`: names of the collections besides Inbox;
 * - `label`: the page's window label (`main`, `menu-panel`, `tabbar`);
 * - `assetOrigin`: where the asset protocol is served (`/__asset?path=`);
 * - `icloud`: what `icloud_download_progress` answers for a file;
 * - `notesInCloud`: the file names of notes, by slug, whose contents wait
 *   in iCloud: `begin_note_edit` refuses them with `in_cloud` and
 *   `note_download_progress` says they are still there, with the percent in
 *   `window.__auditNotesInCloud[slug].percent`; deleting the entry is the
 *   note's arrival;
 * - `relayed`: the commands that go to `window.__auditRelay`;
 * - `answers`: fixed answers of more commands.
 */
export function installBackend(config) {
  const elements = config.elements ?? [];
  const channels = [];
  const channel = (tag, position) => ({
    tag, description: null, color: null, icon: null, position,
    created_at: "2026-11-16T10:00:00Z", element_count: 0,
  });
  for (const tag of ["Inbox", ...(config.collections ?? [])]) channels.push(channel(tag, channels.length));
  const memberships = () => {
    const rows = [];
    for (const element of elements) for (const tag of element.collections) rows.push({ element_id: element.id, tag });
    return rows;
  };
  const taxonomy = () => {
    const counts = new Map();
    for (const row of memberships()) counts.set(row.tag, (counts.get(row.tag) ?? 0) + 1);
    return {
      generation: generation,
      tags: channels.map((item) => ({ tag: item.tag, count: counts.get(item.tag) ?? 0 })),
      channels: channels.map((item) => ({ ...item, element_count: counts.get(item.tag) ?? 0 })),
      total_elements: elements.length,
      memberships: memberships(),
    };
  };
  let generation = 1;
  const changed = (value, ids = null) => {
    generation += 1;
    return { value, elements: ids };
  };
  const find = (slug) => elements.find((element) => element.slug === slug) ?? null;
  const freeName = (base) => {
    const taken = (name) => channels.some((item) => item.tag.toLowerCase() === name.toLowerCase());
    if (!taken(base)) return base;
    for (let n = 2; ; n += 1) if (!taken(`${base} (${n})`)) return `${base} (${n})`;
  };
  const feed = (elements) => ({ generation, elements: elements, total_elements: elements.length, has_more: false });
  const answers = {
    get_vault_path: "/vault",
    open_vault: { vault_id: "space", indexed: elements.length, derived_store_ready: true, thumbs_root: "/thumbs" },
    selection_generation: 1,
    list_known_vaults: ["/vault"],
    list_spaces: [],
    cloud_recommendation_state: { due: false },
    list_vault_conflict_paths: [],
    list_channel_previews: () => ({ generation, previews: {} }),
    space_onboarding_pending: false,
    list_grid_elements: (args) => {
      const tag = args?.tag ?? args?.route?.tag ?? null;
      return feed(tag ? elements.filter((element) => element.collections.includes(tag)) : elements);
    },
    list_taxonomy_snapshot: taxonomy,
    list_pending_thumb_upgrades: [],
    search_grid_elements: () => ({ generation, search_generation: 1, elements: elements, has_more: false, next_cursor: null, cursor_reset: false }),
    begin_note_edit: (args) => {
      const waiting = window.__auditNotesInCloud[args?.slug];
      if (waiting) throw { kind: "in_cloud", file_name: waiting.file_name };
      return find(args?.slug) ?? elements[0];
    },
    note_download_progress: (args) => {
      const waiting = window.__auditNotesInCloud[args?.slug];
      return waiting ? { in_icloud: true, percent: waiting.percent ?? null } : { in_icloud: false, percent: null };
    },
    note_body_state: (args) => {
      const note = find(args?.slug) ?? elements[0];
      return { body: note.body, body_hash: note.body_hash };
    },
    get_element: (args) => find(args?.slug) ?? elements[0],
    end_note_edit: null,
    list_element_associations: (args) => ({ generation, slug: args?.slug, groups: [] }),
    icloud_download_progress: (args) => config.icloud?.[args?.mediaRef] ?? { status: "current", percent: null },
    check_collection_name: null,
    create_channel: (args) => {
      const made = channel(args.tag, channels.length);
      channels.push(made);
      return changed(made);
    },
    create_untitled_channel: () => {
      const made = channel(freeName("Untitled Collection"), channels.length);
      channels.push(made);
      return changed(made);
    },
    set_elements_membership: (args) => {
      const ids = [];
      for (const slug of args.slugs) {
        const element = find(slug);
        if (!element) continue;
        ids.push(element.id);
        element.collections = args.connected
          ? [...new Set([...element.collections, args.tag])]
          : element.collections.filter((tag) => tag !== args.tag);
        element.tags = element.collections;
      }
      return changed(null, ids);
    },
    add_tag: (args) => {
      const element = find(args.slug);
      if (element && !element.collections.includes(args.tag)) element.collections = [...element.collections, args.tag];
      if (element) element.tags = element.collections;
      return changed(null, element ? [element.id] : []);
    },
    ...(config.answers ?? {}),
  };
  const callbacks = new Map();
  const listeners = [];
  let next = 1;
  window.__auditCommands = [];
  window.__auditNotesInCloud = Object.fromEntries(
    Object.entries(config.notesInCloud ?? {}).map(([slug, fileName]) => [slug, { file_name: fileName, percent: null }]),
  );
  window.__auditState = { channels, elements };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: config.label ?? "main" }, currentWebview: { label: config.label ?? "main" } },
    convertFileSrc: (filePath) => {
      const path = filePath.startsWith("//") ? filePath.slice(1) : filePath;
      return `${config.assetOrigin ?? location.origin}/__asset?path=${encodeURIComponent(path)}`;
    },
    transformCallback(callback) {
      const id = next++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command, args) {
      if (command === "plugin:event|listen") {
        listeners.push({ event: args.event, handler: args.handler });
        return listeners.length;
      }
      if (command.startsWith("plugin:event|")) return null;
      window.__auditCommands.push({ command, args, at: performance.now() });
      if ((config.relayed ?? []).includes(command)) return window.__auditRelay(command, args ?? null);
      const answer = answers[command];
      if (answer === undefined) return null;
      return typeof answer === "function" ? answer(args ?? {}) : answer;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__auditFire = (event, payload) => {
    for (const listener of listeners) {
      if (listener.event === event) callbacks.get(listener.handler)?.({ event, id: 0, payload });
    }
  };
  for (const [key, value] of Object.entries(config.storage ?? {})) {
    try { localStorage.setItem(key, value); } catch { /* a page without storage keeps its defaults */ }
  }
}

/** Frames of the page drawn: what is on the screen after the next paint. */
export function painted(page, frames = 2) {
  return page.evaluate((count) => new Promise((resolve) => {
    let left = count;
    const step = () => (left-- <= 0 ? resolve() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  }), frames);
}
