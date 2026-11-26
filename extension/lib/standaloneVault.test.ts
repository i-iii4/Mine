// Real compiled Rust/WASM + deterministic platform adapter. These tests do
// not claim to model FSA's external-writer or power-loss guarantees.
import { createRequire } from "node:module";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { webcrypto } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "./browserFile.js";
import "./pageFiles.js";
import "./saveProtocol.js";
import "../popup/lib/legacyNames";
import "./standaloneVault.js";

const wasm = createRequire(import.meta.url)("../../output/playwright/save-core-node/mine_core.js");
const call = async (command: unknown) => {
  const result = JSON.parse(wasm.execute_json(JSON.stringify(command)));
  if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code, ...(typeof result.error.collection === "string" ? { collection: result.error.collection } : {}) });
  return result.value;
};
type Reply = { ok: boolean; outcome?: string; code?: string; slug?: string; tag?: string; resumable?: boolean; channels?: { tag: string }[] };
type Options = { directory: FakeDirectory; store: MemoryStore; binding_id?: string;
  afterEffect?: (effect: string) => void; afterPrepared?: () => void };
// The adapter as these tests drive it: its folder and journal are the fakes
// below, which hold only the File System Access and IndexedDB calls the adapter
// makes, so its declared options (real handles) do not describe them.
const vault = (globalThis as unknown as { MineStandaloneVault: {
  saveStandaloneElement: (request: Record<string, unknown>, options: Options) => Promise<Reply>;
  lookupOperation: (id: string, binding: string, options: Options) => Promise<Reply>;
  createStandaloneChannel: (tag: string, bindingId: string | null, options: Options) => Promise<Reply>;
  listStandaloneChannels: (options: Options) => Promise<Reply>;
  resolveLayout: (directory: FakeDirectory) => Promise<unknown>;
  getStandaloneStatus: (options: Options) => Promise<unknown>;
  existingStems: (directory: FakeDirectory) => Promise<string[]>;
  collectPageFiles: (request: Record<string, unknown>, work: Record<string, unknown>, options: Options) => Promise<unknown[]>;
} }).MineStandaloneVault;

class MemoryStore {
  values = new Map<string, unknown>();
  async get(store: string, key: string) { return structuredClone(this.values.get(`${store}:${key}`)); }
  async put(store: string, key: string, value: unknown) { this.values.set(`${store}:${key}`, structuredClone(value)); }
  async delete(store: string, key: string) { this.values.delete(`${store}:${key}`); }
}
// A file of the folder as File System Access gives it: a snapshot with its
// modification time, which every write moves on. `reads` counts the reads of
// its text.
let clock = 1_000;
class FakeFile {
  blob: NodeBlob;
  modified = ++clock;
  reads = 0;
  constructor(content = "") { this.blob = new NodeBlob([content]); }
  async getFile() {
    const file = new NodeFile([this.blob], "file", { lastModified: this.modified });
    const read = file.text.bind(file);
    return Object.assign(file, { text: async () => { this.reads += 1; return read(); } });
  }
  async createWritable() {
    let pending = new NodeBlob([]);
    return {
      write: async (content: string | NodeBlob) => { pending = new NodeBlob([content]); },
      close: async () => { this.blob = pending; this.modified = ++clock; },
      abort: async () => undefined,
    };
  }
}
class FakeDirectory {
  kind = "directory";
  files = new Map<string, FakeFile>();
  directories = new Map<string, FakeDirectory>();
  permission = "granted";
  constructor(public name: string) {}
  async queryPermission() { return this.permission; }
  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeDirectory> {
    if (name.includes("/")) throw new TypeError("FSA requires one segment");
    if (!this.directories.has(name)) {
      if (!options?.create) throw new DOMException("missing", "NotFoundError");
      this.directories.set(name, new FakeDirectory(name));
    }
    return this.directories.get(name)!;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (name.includes("/")) throw new TypeError("FSA requires one segment");
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException("missing", "NotFoundError");
      this.files.set(name, new FakeFile());
    }
    return this.files.get(name)!;
  }
  /** How many times this folder's entries were listed. */
  listings = 0;
  async *entries(): AsyncGenerator<[string, { kind: string }]> {
    this.listings += 1;
    for (const name of this.files.keys()) yield [name, { kind: "file" }];
    for (const [name, dir] of this.directories) yield [name, dir];
  }
  async text(path: string): Promise<string> {
    const parts = path.split("/");
    const dir = await this.directoryAt(parts.slice(0, -1));
    return (await (await dir.getFileHandle(parts.at(-1)!)).getFile()).text();
  }
  /** The folder `parts` names under this one. */
  async directoryAt(parts: string[]): Promise<FakeDirectory> {
    const [first, ...rest] = parts;
    return first === undefined ? this : (await this.getDirectoryHandle(first)).directoryAt(rest);
  }
}
let folder: FakeDirectory;
let store: MemoryStore;
const options = (): Options => ({ directory: folder, store });
const request = (extra = {}) => ({ operation_id: "save-1", binding_id: "test-vault", executor_id: "browser",
  frontmatter_type: "article", title: "Article", body: "Content", tags: [],
  saved_at: "2026-08-31T12:00:00Z", ...extra });
/** The clip after its collection, as the clipper fixes it (SPEC_CLIPPER.md, Б9, Б13). */
async function collected(clip: Record<string, unknown>, blob: () => NodeBlob) {
  const asked = vi.fn(async (file: { url: string }) => ({ kind: "file", blob: blob(), source: "browser", finalUrl: file.url }));
  const browser_files = await vault.collectPageFiles({ document_url: "https://example.com/page", body: null, image_url: clip.image_url, video_posters: null }, {
    signal: new AbortController().signal, limiter: globalThis.MinePageFiles.createLimiter(),
    pageRead: async () => ({ kind: "elsewhere" }), request: asked, stored: () => undefined,
  }, options());
  return { clip: { ...clip, browser_files }, asked };
}
beforeEach(() => {
  folder = new FakeDirectory("Mine"); store = new MemoryStore();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("MineCore", { call });
});

describe("browser executor backed by actual WASM", () => {
  it.each([{ save_protocol: 3 }, { required_capabilities: ["future_required"] }, { required_capabilities: "invalid" }])("rejects incompatible saves before any platform access: %j", async requirement => {
    const put = vi.spyOn(store, "put");
    const get = vi.spyOn(store, "get");
    const permission = vi.spyOn(folder, "queryPermission");
    expect(await vault.saveStandaloneElement(request(requirement), options())).toMatchObject({
      ok: false, code: "incompatible_protocol", outcome: "not_committed", terminal_rejected: true, operation_id: "save-1",
    });
    expect(put).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled(); expect(permission).not.toHaveBeenCalled();
    expect(folder.files.size).toBe(0); expect(folder.directories.size).toBe(0);
  });
  it("writes canonical Markdown and shared collection references", async () => {
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    mine.files.set("layout.json", new FakeFile(JSON.stringify({ elements: "Elements", media: "Media", collections: "Collections" })));
    const collections = await folder.getDirectoryHandle("Collections", { create: true });
    collections.files.set("Reference.md", new FakeFile("---\ntype: channel\n---\n"));
    expect(await vault.saveStandaloneElement(request({ tags: ["Collections/Reference"] }), options()))
      .toMatchObject({ ok: true, slug: "Elements/Article" });
    const markdown = await folder.text("Elements/Article.md");
    expect(markdown).toContain("# Article\n\nContent");
    expect(markdown).toContain("[[Collections/Reference]]");
    expect(markdown).not.toContain("type:"); expect(markdown).not.toContain("title:");
  });
  // К7 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): a clip into a collection whose
  // page is gone writes nothing; the refusal is terminal and names it, and a
  // save without it goes through.
  it("refuses a clip into a collection without a page before any effect (К7)", async () => {
    const created = await vault.createStandaloneChannel("Reference", null, options());
    expect(created).toMatchObject({ ok: true, tag: "Reference" });
    const collections = await folder.getDirectoryHandle("Collections");
    collections.files.delete("Reference.md");
    collections.files.set("Note.md", new FakeFile("A plain note, no collection page"));
    const paths = async () => (await vault.existingStems(folder)).sort();
    const before = await paths();

    for (const tag of ["Reference", "Note"]) {
      expect(await vault.saveStandaloneElement(request({ operation_id: `into-${tag}`, tags: [tag] }), options()))
        .toMatchObject({ ok: false, outcome: "not_committed", terminal_rejected: true,
          code: "collection_not_found", collection: tag });
    }
    expect(await paths()).toEqual(before);
    expect(await vault.lookupOperation("into-Reference", "test-vault", options()))
      .toMatchObject({ code: "collection_not_found", terminal_rejected: true });

    expect(await vault.saveStandaloneElement(request({ operation_id: "no-collection", tags: [] }), options()))
      .toMatchObject({ ok: true, slug: "Elements/Article" });
  });
  it("saves a selection as shown, without the page title above it (Ф5)", async () => {
    expect(await vault.saveStandaloneElement(request({ body: "Selected words", selection: true }), options()))
      .toMatchObject({ ok: true, slug: "Elements/Article" });
    const markdown = await folder.text("Elements/Article.md");
    expect(markdown.endsWith("---\nSelected words")).toBe(true);
  });
  it("walks nested configured folders one segment at a time", async () => {
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    mine.files.set("layout.json", new FakeFile(JSON.stringify({ elements: "Mine/Notes", media: "Mine/Files", collections: "Mine/Sets" })));
    expect(await vault.saveStandaloneElement(request(), options())).toMatchObject({ ok: true, slug: "Mine/Notes/Article" });
    expect(await folder.text("Mine/Notes/Article.md")).toContain("Content");
  });
  it("creates all three initial folders but does not restore a deleted one on later saves", async () => {
    expect(await vault.saveStandaloneElement(request(), options())).toMatchObject({ ok: true });
    expect([...folder.directories.keys()].sort()).toEqual([".mine", "Collections", "Elements", "Media"]);
    folder.directories.delete("Media");
    expect(await vault.saveStandaloneElement(request({ operation_id: "save-2" }), options())).toMatchObject({ ok: true });
    expect(folder.directories.has("Media")).toBe(false);
  });
  it("writes into the root when an initialized space has no layout marker", async () => {
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    mine.files.set("vault-id", new FakeFile("existing-space"));
    expect(await vault.saveStandaloneElement(request(), options())).toMatchObject({ ok: true, slug: "Article" });
    expect(await folder.text("Article.md")).toContain("Content");
    expect(folder.directories.has("Elements")).toBe(false);
  });
  it("keeps an empty legacy space at the root when its layout is missing", async () => {
    const legacy = await folder.getDirectoryHandle(".arena", { create: true });
    legacy.files.set("vault-id", new FakeFile("legacy-space"));
    expect(await vault.saveStandaloneElement(request(), options())).toMatchObject({ ok: true, slug: "Article" });
    expect(folder.directories.has("Elements")).toBe(false);
  });
  it("does not hide invalid stored layout behind defaults", async () => {
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    mine.files.set("layout.json", new FakeFile('{"elements":"../outside","media":"Media","collections":"Collections"}'));
    expect(await vault.saveStandaloneElement(request(), options())).toMatchObject({ ok: false, code: "invalid_path" });
    expect(folder.directories.size).toBe(1);
  });
  it("serializes concurrent extension saves and selects a free name", async () => {
    const replies = await Promise.all([vault.saveStandaloneElement(request(), options()),
      vault.saveStandaloneElement(request({ operation_id: "save-2" }), options())]);
    expect(replies.map(reply => reply.slug)).toEqual(["Elements/Article", "Elements/Article (2)"]);
  });
  it("chooses a vault-wide free name when another folder owns the filename", async () => {
    (await folder.getDirectoryHandle("Archive", { create: true })).files.set("Article.md", new FakeFile("Existing note"));
    (await folder.getDirectoryHandle("Elsewhere", { create: true })).files.set("Article (2).md", new FakeFile("Existing note"));
    expect(await vault.saveStandaloneElement(request(), options())).toMatchObject({ ok: true, slug: "Article (3)" });
    expect(await folder.text("Archive/Article.md")).toBe("Existing note");
    expect(await folder.text("Elsewhere/Article (2).md")).toBe("Existing note");
  });
  it("replays compact receipt without rewriting a user-edited document", async () => {
    const first = await vault.saveStandaloneElement(request(), options());
    folder.directories.get("Elements")!.files.set("Article.md", new FakeFile("User edit"));
    expect(await vault.saveStandaloneElement(request(), options())).toEqual(first);
    expect(await folder.text("Elements/Article.md")).toBe("User edit");
    expect(await store.get("operations", "save-1")).not.toHaveProperty("markdown");
  });
  it("rejects identity reuse with another payload", async () => {
    await vault.saveStandaloneElement(request(), options());
    expect(await vault.saveStandaloneElement(request({ body: "Other" }), options())).toMatchObject({ ok: false, code: "operation_conflict" });
    expect(folder.directories.get("Elements")!.files.size).toBe(1);
  });
  it("recovers a closed Markdown file after losing the response", async () => {
    expect(await vault.saveStandaloneElement(request(), { ...options(), afterEffect: () => { throw new Error("worker stopped"); } }))
      .toMatchObject({ ok: false, outcome: "unknown" });
    expect(await vault.lookupOperation("save-1", "test-vault", options())).toMatchObject({ ok: true, outcome: "committed" });
    expect(folder.directories.get("Elements")!.files.size).toBe(1);
  });
  it("resumes a prepared operation after worker restart", async () => {
    await vault.saveStandaloneElement(request(), { ...options(), afterPrepared: () => { throw new Error("worker stopped"); } });
    expect(await vault.lookupOperation("save-1", "test-vault", options())).toMatchObject({ resumable: true });
    expect(await vault.saveStandaloneElement(request({ operation_mode: "resume" }), options())).toMatchObject({ ok: true });
  });
  it("does not recreate a file missing after publication intent", async () => {
    await vault.saveStandaloneElement(request(), { ...options(), afterEffect: () => { throw new Error("worker stopped"); } });
    folder.directories.get("Elements")!.files.delete("Article.md");
    expect(await vault.saveStandaloneElement(request({ operation_mode: "resume" }), options())).toMatchObject({ outcome: "unknown" });
    expect(folder.directories.get("Elements")!.files.size).toBe(0);
  });
  it("does not start a fresh operation when its journal was lost", async () => {
    expect(await vault.saveStandaloneElement(request({ operation_mode: "resume" }), options())).toMatchObject({ outcome: "unknown" });
    expect(folder.directories.size).toBe(0);
  });
  it("requires permission without calling another executor", async () => {
    folder.permission = "prompt";
    expect(await vault.saveStandaloneElement(request(), options())).toMatchObject({ code: "permission_required", outcome: "not_committed" });
    expect(folder.directories.size).toBe(0);
  });
  it("does not mistake another same-name folder for the original binding", async () => {
    await vault.saveStandaloneElement(request(), { ...options(), afterPrepared: () => { throw new Error("stop"); } });
    const other = new FakeDirectory("Mine");
    expect(await vault.saveStandaloneElement(request({ operation_mode: "resume", binding_id: "other" }),
      { directory: other, store, binding_id: "other" })).toMatchObject({ code: "binding_mismatch" });
    expect(other.directories.size).toBe(0);
  });
  it("preserves a known foreign target that appeared after preparation", async () => {
    await vault.saveStandaloneElement(request(), { ...options(), afterPrepared: () => { throw new Error("stop"); } });
    (await folder.getDirectoryHandle("Elements", { create: true })).files.set("Article.md", new FakeFile("Foreign"));
    expect(await vault.saveStandaloneElement(request({ operation_mode: "resume" }), options())).toMatchObject({ code: "name_conflict" });
    expect(await folder.text("Elements/Article.md")).toBe("Foreign");
  });
  it("rejects a new same-name file in another folder after the plan was saved", async () => {
    await vault.saveStandaloneElement(request(), { ...options(), afterPrepared: () => { throw new Error("stop"); } });
    (await folder.getDirectoryHandle("Archive", { create: true })).files.set("Article.md", new FakeFile("Foreign"));
    expect(await vault.saveStandaloneElement(request({ operation_mode: "resume" }), options()))
      .toMatchObject({ code: "name_conflict", terminal_rejected: true });
    expect(await folder.text("Archive/Article.md")).toBe("Foreign");
    expect(folder.directories.get("Elements")!.files.size).toBe(0);
  });
  it("publishes media before its reference and recovers without downloading twice", async () => {
    const { clip, asked } = await collected(request({ frontmatter_type: "image", body: "", image_url: "https://example.com/image.png" }),
      () => new NodeBlob(["image"], { type: "image/png" }));
    await vault.saveStandaloneElement(clip, { ...options(), afterEffect: effect => { if (effect === "media") throw new Error("stop"); } });
    expect(await folder.text("Media/Article.png")).toBe("image");
    expect(folder.directories.get("Elements")!.files.size).toBe(0);
    expect(await vault.saveStandaloneElement({ ...clip, operation_mode: "resume" }, options())).toMatchObject({ ok: true });
    expect(await folder.text("Elements/Article.md")).toContain("[[Article.png]]");
    expect(asked).toHaveBeenCalledTimes(1);
  });
  it("names downloaded media by its bytes, not by the address or the declared type", async () => {
    // A server that negotiates formats answers a `.png` URL with AVIF.
    const avif = Uint8Array.from(Buffer.from("\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf", "latin1"));
    const { clip } = await collected(request({ frontmatter_type: "image", body: "", image_url: "https://example.com/logo.png" }),
      () => new NodeBlob([avif], { type: "image/png" }));
    expect(await vault.saveStandaloneElement(clip, options())).toMatchObject({ ok: true });
    expect(folder.directories.get("Media")!.files.has("Article.avif")).toBe(true);
    expect(folder.directories.get("Media")!.files.has("Article.png")).toBe(false);
    expect(await folder.text("Elements/Article.md")).toContain("[[Article.avif]]");
  });
  it("lists only parsed collection documents, including a flat vault", async () => {
    folder.files.set("Note.md", new FakeFile("Plain note"));
    expect(await vault.createStandaloneChannel("Reference", null, options())).toMatchObject({ ok: true, tag: "Reference" });
    expect(await vault.listStandaloneChannels(options())).toMatchObject({ ok: true, channels: [{ tag: "Reference" }] });
  });
  it("puts a new collection first by the order rule, writes it without a position and no other page (КП5)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 10, 24, 10, 0, 0));
      expect(await vault.createStandaloneChannel("Zeta", null, options())).toMatchObject({ ok: true, tag: "Zeta" });
      const zeta = await folder.text("Collections/Zeta.md");
      vi.setSystemTime(new Date(2026, 10, 24, 10, 0, 1));
      expect(await vault.createStandaloneChannel("Alpha", null, options())).toMatchObject({ ok: true, tag: "Alpha" });
      expect(zeta).not.toContain("position");
      expect(await folder.text("Collections/Alpha.md")).not.toContain("position");
      expect(await folder.text("Collections/Zeta.md")).toBe(zeta);
      // The newer page first, not the first name (КП4, step 4).
      expect(await vault.listStandaloneChannels(options())).toMatchObject({ ok: true, channels: [{ tag: "Alpha" }, { tag: "Zeta" }] });
    } finally { vi.useRealTimers(); }
  });
  // SPEC_COLLECTION_ORDER.md, КП3, КП14, КП-Т23: the browser folder lists
  // collections in the order of `.mine/collection-order.json`, a new one
  // first, and never writes the file.
  it("lists collections in the order file's order, a new one first, and leaves the file as it was (КП-Т23)", async () => {
    const collections = await folder.getDirectoryHandle("Collections", { create: true });
    collections.files.set("Art.md", new FakeFile("---\ntype: channel\nposition: 0\nsaved_at: 2026-01-01T00:00:00Z\n---\n"));
    // Renamed outside Mine from "Travel": its entry's `saved_at` keeps its place (КП8).
    collections.files.set("Trips.md", new FakeFile("---\ntype: channel\nposition: 1\nsaved_at: 2026-02-02T00:00:00Z\n---\n"));
    const order = JSON.stringify({ version: 1, collections: [
      { name: "Travel", saved_at: "2026-02-02T00:00:00Z", placed_at: "2026-11-24T10:15:02Z" },
      { name: "Art", saved_at: "2026-01-01T00:00:00Z", placed_at: null },
      { name: "Gone", saved_at: null, placed_at: null },
    ] }, null, 2) + "\n";
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    const file = new FakeFile(order);
    mine.files.set("collection-order.json", file);
    const modified = file.modified;
    const tags = async () => {
      const listed = await vault.listStandaloneChannels(options());
      if (!listed.ok) throw new Error(JSON.stringify(listed));
      return listed.channels!.map((channel) => channel.tag);
    };

    expect(await tags()).toEqual(["Trips", "Art"]);
    expect(await vault.createStandaloneChannel("New", null, options())).toMatchObject({ ok: true, tag: "New" });
    expect(await tags()).toEqual(["New", "Trips", "Art"]);
    expect(await folder.text(".mine/collection-order.json")).toBe(order);
    expect(file.modified).toBe(modified);

    // Without a usable file the pages' positions order them, a page
    // without one above (КП4, step 5).
    file.blob = new NodeBlob(["not json"]);
    file.modified = ++clock;
    expect(await tags()).toEqual(["New", "Art", "Trips"]);
    mine.files.delete("collection-order.json");
    expect(await tags()).toEqual(["New", "Art", "Trips"]);
  });
  it.each([
    ["an empty folder", async () => undefined],
    ["a folder with the standard layout recorded", async () => {
      const mine = await folder.getDirectoryHandle(".mine", { create: true });
      mine.files.set("layout.json", new FakeFile(JSON.stringify({ elements: "Elements", media: "Media", collections: "Collections" })));
      folder.files.set("Note.md", new FakeFile("Plain note"));
    }],
  ])("names a collection created in %s by its reference, so its elements count in one row (Б4.2)", async (_case, prepare) => {
    await prepare();
    const created = await vault.createStandaloneChannel("Reference", null, options());
    expect(created).toMatchObject({ ok: true, slug: "Collections/Reference", tag: "Reference" });
    expect(await vault.saveStandaloneElement(request({ tags: [created.tag] }), options())).toMatchObject({ ok: true });
    expect(await folder.text("Elements/Article.md")).toContain('"[[Reference]]"');
    expect(await vault.listStandaloneChannels(options())).toEqual({ ok: true, channels: [{ tag: "Reference", element_count: 1 }] });
  });
  it("lists collections the way the app does: pages only, in order, with counts (А3.12, К1, К9)", async () => {
    folder.files.set("Travel.md", new FakeFile("---\ntype: channel\nposition: 1\nsaved_at: 2026-08-31T12:00:00Z\n---\n"));
    folder.files.set("Art.md", new FakeFile("---\ntype: channel\nposition: 0\nsaved_at: 2026-08-31T12:00:00Z\n---\n"));
    folder.files.set("Trip.md", new FakeFile("---\nMine Collections:\n  - \"[[Travel]]\"\n  - \"[[Recipes]]\"\n---\nText"));
    folder.files.set("Soup.md", new FakeFile("---\nMine Collections:\n  - \"[[Recipes]]\"\n---\nText"));
    // "Recipes" has no page: elements name it, but it is no collection.
    expect(await vault.listStandaloneChannels(options())).toEqual({ ok: true, channels: [
      { tag: "Art", element_count: 0 }, { tag: "Travel", element_count: 1 },
    ] });
  });
  it("creates a collection only in the folder named when it was asked for (Ф6)", async () => {
    expect(await vault.createStandaloneChannel("Reference", "another-folder", options()))
      .toMatchObject({ ok: false, code: "binding_mismatch" });
    expect([...folder.files.keys()].some((path) => path.includes("Reference"))).toBe(false);
    expect(await vault.createStandaloneChannel("Reference", "test-vault", options())).toMatchObject({ ok: true });
  });
  // A core of another build may name a step this adapter does not know: the
  // save is refused, not recorded as committed without its file (К4).
  it("refuses a step of the core it does not know instead of committing without the file", async () => {
    vi.stubGlobal("MineCore", { call: async (command: { op?: string }) => command.op === "media_evidence" ? { media: "not_required", action: "publish_sidecar" } : call(command) });
    expect(await vault.saveStandaloneElement(request(), options())).toMatchObject({
      ok: false, outcome: "not_committed", code: "core_step_unknown",
    });
    expect(folder.directories.get("Elements")?.files.has("Article.md") ?? false).toBe(false);
    expect(await vault.lookupOperation("save-1", "test-vault", options())).toMatchObject({ ok: false, code: "core_step_unknown" });
    // The core of the running build finishes the same save.
    vi.stubGlobal("MineCore", { call });
    expect(await vault.saveStandaloneElement(request({ operation_mode: "resume" }), options())).toMatchObject({ ok: true, outcome: "committed" });
    expect(await folder.text("Elements/Article.md")).toContain("Content");
  });
  // SPEC_DEEP_AUDIT.md, Е3.10 (contract Н5): the browser folder is read by
  // what changed, not whole on every opening and every step of a save.
  it("reads again for the collection list only the notes that changed since it last read them", async () => {
    const collections = await folder.getDirectoryHandle("Collections", { create: true });
    const elementFolder = await folder.getDirectoryHandle("Elements", { create: true });
    collections.files.set("Travel.md", new FakeFile("---\ntype: channel\nposition: 0\nsaved_at: 2026-08-31T12:00:00Z\n---\n"));
    elementFolder.files.set("Trip.md", new FakeFile("---\nMine Collections:\n  - \"[[Travel]]\"\n---\nText"));
    elementFolder.files.set("Soup.md", new FakeFile("Plain note"));
    const reads = () => [collections.files, elementFolder.files].flatMap((files) => [...files.values()]).reduce((sum, file) => sum + file.reads, 0);

    expect(await vault.listStandaloneChannels(options())).toEqual({ ok: true, channels: [{ tag: "Travel", element_count: 1 }] });
    expect(reads()).toBe(3);
    expect(await vault.listStandaloneChannels(options())).toEqual({ ok: true, channels: [{ tag: "Travel", element_count: 1 }] });
    expect(reads()).toBe(3);

    const soup = elementFolder.files.get("Soup.md")!;
    const writer = await soup.createWritable();
    await writer.write("---\nMine Collections:\n  - \"[[Travel]]\"\n---\nSoup");
    await writer.close();
    expect(await vault.listStandaloneChannels(options())).toEqual({ ok: true, channels: [{ tag: "Travel", element_count: 2 }] });
    expect(reads()).toBe(4);
    // A note gone is no longer counted.
    elementFolder.files.delete("Trip.md");
    expect(await vault.listStandaloneChannels(options())).toEqual({ ok: true, channels: [{ tag: "Travel", element_count: 1 }] });
  });

  it("walks the folder's tree once for a save with media", async () => {
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    mine.files.set("layout.json", new FakeFile(JSON.stringify({ elements: "Elements", media: "Media", collections: "Collections" })));
    const elementFolder = await folder.getDirectoryHandle("Elements", { create: true });
    elementFolder.files.set("Old.md", new FakeFile("Old"));
    const { clip } = await collected(request({ frontmatter_type: "image", body: "", image_url: "https://example.com/image.png" }),
      () => new NodeBlob(["image"], { type: "image/png" }));
    expect(await vault.saveStandaloneElement(clip, options())).toMatchObject({ ok: true });
    expect(elementFolder.listings).toBe(1);
  });

  it("exposes the real browser guarantee profile", async () => {
    expect(await vault.getStandaloneStatus(options())).toMatchObject({ configured: true, bindingId: "test-vault",
      capabilities: { atomic_no_clobber: false, durable_flush: false } });
  });
});
