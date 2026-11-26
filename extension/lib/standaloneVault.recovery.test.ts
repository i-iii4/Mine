// Independent recovery regressions: real Rust/WASM and in-memory IO only.
// The fake handles do not model OS no-clobber or power-loss guarantees.
import { Blob as NodeBlob } from "node:buffer";
import { webcrypto } from "node:crypto";
import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "./browserFile.js";
import "./pageFiles.js";
import "./saveProtocol.js";
import { LEGACY_ELEMENTS_DIR, LEGACY_LAYOUT_ELEMENTS_KEY } from "../popup/lib/legacyNames";
import "./standaloneVault.js";

const wasm = createRequire(import.meta.url)("../../output/playwright/save-core-node/mine_core.js");
async function call(command: unknown) {
  const response = JSON.parse(wasm.execute_json(JSON.stringify(command)));
  if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
  return response.value;
}

class Journal {
  records = new Map<string, unknown>();
  afterPut?: (store: string, value: Record<string, unknown>) => void;
  async get(store: string, key: string) { return structuredClone(this.records.get(`${store}:${key}`)); }
  async put(store: string, key: string, value: Record<string, unknown>) {
    this.records.set(`${store}:${key}`, structuredClone(value));
    this.afterPut?.(store, value);
  }
  async delete(store: string, key: string) { this.records.delete(`${store}:${key}`); }
  /** The ids of the kept files of a clip. */
  kept() { return [...this.records.keys()].filter((key) => key.startsWith("page_files:")); }
}

class FileHandle {
  blob: NodeBlob;
  constructor(content = "") { this.blob = new NodeBlob([content]); }
  async getFile() { return this.blob; }
  async createWritable() {
    let pending = this.blob;
    return {
      write: async (bytes: string | NodeBlob) => { pending = new NodeBlob([bytes]); },
      close: async () => { this.blob = pending; },
      abort: async () => undefined,
    };
  }
}

class DirectoryHandle {
  kind = "directory";
  permission = "granted";
  failNextDirectory: string | null = null;
  files = new Map<string, FileHandle>();
  directories = new Map<string, DirectoryHandle>();
  constructor(public name: string) {}
  async queryPermission() { return this.permission; }
  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandle> {
    if (name.includes("/")) throw new TypeError("FSA requires one path segment");
    if (options?.create && name === this.failNextDirectory) {
      this.failNextDirectory = null;
      throw new DOMException("interrupted directory initialization", "NotAllowedError");
    }
    if (!this.directories.has(name)) {
      if (!options?.create) throw new DOMException("missing", "NotFoundError");
      this.directories.set(name, new DirectoryHandle(name));
    }
    return this.directories.get(name)!;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (name.includes("/")) throw new TypeError("FSA requires one path segment");
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException("missing", "NotFoundError");
      this.files.set(name, new FileHandle());
    }
    return this.files.get(name)!;
  }
  async *entries(): AsyncGenerator<[string, { kind: string }]> {
    for (const name of this.files.keys()) yield [name, { kind: "file" }];
    for (const [name, directory] of this.directories) yield [name, directory];
  }
  async text(path: string): Promise<string> {
    const pieces = path.split("/");
    const directory = await this.directoryAt(pieces.slice(0, -1));
    return (await (await directory.getFileHandle(pieces.at(-1)!)).getFile()).text();
  }
  /** The folder `pieces` names under this one. */
  async directoryAt(pieces: string[]): Promise<DirectoryHandle> {
    const [first, ...rest] = pieces;
    return first === undefined ? this : (await this.getDirectoryHandle(first)).directoryAt(rest);
  }
}

type Reply = { ok: boolean; outcome?: string; code?: string; slug?: string; terminal_rejected?: boolean; resumable?: boolean };
type Options = {
  directory: DirectoryHandle;
  store: Journal;
  binding_id?: string;
  afterPrepared?: () => void;
  afterEffect?: (effect: string) => void;
};
// The adapter as these tests drive it: its folder and journal are the fakes
// above, which hold only the File System Access and IndexedDB calls the adapter
// makes, so its declared options (real handles) do not describe them.
const adapter = (globalThis as unknown as { MineStandaloneVault: {
  saveStandaloneElement(request: Record<string, unknown>, options: Options): Promise<Reply>;
  lookupOperation(id: string, binding: string, options: Options): Promise<Reply>;
  collectPageFiles(request: Record<string, unknown>, work: Record<string, unknown>, options: Options): Promise<unknown[]>;
} }).MineStandaloneVault;
const timestamp = "2026-08-31T12:34:56Z";
const request = (extra = {}) => ({ operation_id: "recovery-1", binding_id: "test-vault", executor_id: "browser",
  frontmatter_type: "article", title: "Original", body: "Original material", tags: [], saved_at: timestamp, ...extra });
const image = (extra = {}) => request({ frontmatter_type: "image", body: "", image_url: "https://example.com/photo.png", ...extra });
type Asked = { url: string };
const imageBytes = (file: Asked) => ({ kind: "file", blob: new NodeBlob(["image bytes"], { type: "image/png" }), source: "browser", finalUrl: file.url });
let folder: DirectoryHandle;
let journal: Journal;
const options = (): Options => ({ directory: folder, store: journal });
/** The clip after its collection, as the clipper fixes it (SPEC_CLIPPER.md, Б9, Б13). */
async function collected(clip: Record<string, unknown>, request: (file: Asked) => unknown = imageBytes) {
  const browser_files = await adapter.collectPageFiles({ document_url: "https://example.com/page", body: null, image_url: clip.image_url, video_posters: null }, {
    signal: new AbortController().signal, limiter: globalThis.MinePageFiles.createLimiter(),
    pageRead: async () => ({ kind: "elsewhere" }), request: async (file: Asked) => request(file), stored: () => undefined,
  }, options());
  return { ...clip, browser_files };
}
beforeEach(() => {
  folder = new DirectoryHandle("Mine");
  journal = new Journal();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("MineCore", { call });
});

describe("standalone recovery invariants", () => {
  it.each(["foreign bytes", "image bytes"])("rejects a Prepared media conflict (%s) durably and permits an explicit new save", async foreign => {
    for (const name of ["Elements", "Media", "Collections"]) await folder.getDirectoryHandle(name, { create: true });
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    mine.files.set("layout.json", new FileHandle(JSON.stringify({ elements: "Elements", media: "Media", collections: "Collections" })));
    const clip = await collected(image());
    await adapter.saveStandaloneElement(clip, { ...options(), afterPrepared: () => { throw new Error("worker stopped"); } });
    const media = await folder.getDirectoryHandle("Media", { create: true });
    media.files.set("Original.png", new FileHandle(foreign));
    const rejected = await adapter.lookupOperation("recovery-1", "test-vault", options());
    expect(rejected).toMatchObject({ code: "name_conflict", outcome: "not_committed", terminal_rejected: true });
    expect(await adapter.saveStandaloneElement({ ...clip, operation_mode: "resume" }, options())).toEqual(rejected);
    // The text stays in the entry, and the files go: a new Save collects them anew (Б9, Б13).
    expect(await journal.get("operations", "recovery-1")).toMatchObject({ phase: "rejected", markdown: expect.any(String), files: [{ path: "Media/Original.png" }] });
    expect(journal.kept()).toEqual([]);
    expect(await folder.text("Media/Original.png")).toBe(foreign);
    expect(folder.directories.get("Elements")?.files.size ?? 0).toBe(0);
    expect(await adapter.saveStandaloneElement(await collected(image({ operation_id: "explicit-retry" })), options())).toMatchObject({ ok: true, slug: "Elements/Original" });
    expect(await folder.text("Elements/Original.md")).toContain("[[Original (2).png]]");
    expect(await folder.text("Media/Original.png")).toBe(foreign);
  });

  it("rejects a Prepared Markdown conflict without deleting the body and permits explicit retry", async () => {
    for (const name of ["Elements", "Media", "Collections"]) await folder.getDirectoryHandle(name, { create: true });
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    mine.files.set("layout.json", new FileHandle(JSON.stringify({ elements: "Elements", media: "Media", collections: "Collections" })));
    await adapter.saveStandaloneElement(request(), { ...options(), afterPrepared: () => { throw new Error("worker stopped"); } });
    folder.directories.get("Elements")!.files.set("Original.md", new FileHandle("Foreign content"));
    const rejected = await adapter.saveStandaloneElement(request({ operation_mode: "resume" }), options());
    expect(rejected).toMatchObject({ code: "name_conflict", outcome: "not_committed", terminal_rejected: true });
    expect(await adapter.lookupOperation("recovery-1", "test-vault", options())).toEqual(rejected);
    expect(await journal.get("operations", "recovery-1")).toMatchObject({ phase: "rejected", markdown: expect.stringContaining("Original material") });
    expect(await adapter.saveStandaloneElement(request({ operation_id: "explicit-retry" }), options())).toMatchObject({ ok: true, slug: "Elements/Original (2)" });
    expect(await folder.text("Elements/Original.md")).toBe("Foreign content");
    expect(await folder.text("Elements/Original (2).md")).toContain("Original material");
  });

  // SPEC_ELEMENT_NAMING.md, ЭН5.4: the app moved the folder of elements
  // after the note was written and before the save heard of it.
  it("finds a note written before the folder of elements moved and writes no second one", async () => {
    for (const name of [LEGACY_ELEMENTS_DIR, "Media", "Collections"]) await folder.getDirectoryHandle(name, { create: true });
    const mine = await folder.getDirectoryHandle(".mine", { create: true });
    mine.files.set("layout.json", new FileHandle(JSON.stringify({ [LEGACY_LAYOUT_ELEMENTS_KEY]: LEGACY_ELEMENTS_DIR, media: "Media", collections: "Collections" })));
    await adapter.saveStandaloneElement(request(), { ...options(), afterEffect: effect => { if (effect === "markdown") throw new Error("worker stopped"); } });
    expect(folder.directories.get(LEGACY_ELEMENTS_DIR)?.files.has("Original.md")).toBe(true);

    folder.directories.set("Elements", folder.directories.get(LEGACY_ELEMENTS_DIR)!);
    folder.directories.delete(LEGACY_ELEMENTS_DIR);
    mine.files.set("layout.json", new FileHandle(JSON.stringify({ elements: "Elements", [LEGACY_LAYOUT_ELEMENTS_KEY]: "Elements", media: "Media", collections: "Collections" })));

    expect(await adapter.lookupOperation("recovery-1", "test-vault", options())).toMatchObject({ ok: true, slug: "Elements/Original" });
    expect(folder.directories.has(LEGACY_ELEMENTS_DIR)).toBe(false);
    expect([...folder.directories.get("Elements")!.files.keys()]).toEqual(["Original.md"]);
  });

  it("does not call a conflict terminal after media publication began", async () => {
    const clip = await collected(image());
    await adapter.saveStandaloneElement(clip, { ...options(), afterEffect: effect => { if (effect === "media") throw new Error("worker stopped"); } });
    folder.directories.get("Elements")!.files.set("Original.md", new FileHandle("Foreign content"));
    const result = await adapter.lookupOperation("recovery-1", "test-vault", options());
    expect(result).toMatchObject({ outcome: "unknown" });
    expect(result.terminal_rejected).not.toBe(true);
    expect(await adapter.saveStandaloneElement({ ...clip, operation_mode: "resume" }, options())).toMatchObject({ outcome: "unknown" });
    expect(await journal.get("operations", "recovery-1")).toMatchObject({ phase: "media_publishing", files: [{ path: "Media/Original.png" }] });
    expect(journal.kept()).toHaveLength(1);
    expect(await folder.text("Media/Original.png")).toBe("image bytes");
    expect(await folder.text("Elements/Original.md")).toBe("Foreign content");
  });

  it("does not recreate media that disappeared after MediaPublished", async () => {
    journal.afterPut = (store, value) => {
      if (store === "operations" && value.phase === "media_published") throw new Error("worker stopped after durable transition");
    };
    const clip = await collected(image());
    await adapter.saveStandaloneElement(clip, options());
    expect(await journal.get("operations", "recovery-1")).toMatchObject({ phase: "media_published" });
    journal.afterPut = undefined;
    folder.directories.get("Media")!.files.delete("Original.png");
    expect(await adapter.lookupOperation("recovery-1", "test-vault", options())).toMatchObject({ outcome: "unknown" });
    expect(await adapter.saveStandaloneElement({ ...clip, operation_mode: "resume" }, options())).toMatchObject({ outcome: "unknown" });
    expect(folder.directories.get("Media")!.files.size).toBe(0);
    expect(folder.directories.get("Elements")!.files.size).toBe(0);
  });

  it("passes prepared metadata and explicit media references to the same capture constructor", async () => {
    const metadata = { description: "An image description", width: 640, height: 480, author: "Author" };
    const capture = await collected(image(metadata));
    expect(await adapter.saveStandaloneElement(capture, options())).toMatchObject({ ok: true });
    const canonical = await call({ op: "capture", request: {
      slug: "Elements/Original", frontmatter_type: "image", title: "Original", description: metadata.description,
      url: null, body: "", file: "Original.png", thumbnail: null, tags: [], saved_at: timestamp,
      source: "web-clipper", width: metadata.width, height: metadata.height, author: metadata.author,
    } });
    expect(await folder.text("Elements/Original.md")).toBe(canonical.markdown);
  });

  it("recovers a terminal pre-effect rejection without dispatching the request again", async () => {
    const asked = vi.fn(() => ({ kind: "status", status: 404, retryAfter: null }));
    const clip = await collected(image(), asked);
    const rejected = await adapter.saveStandaloneElement(clip, options());
    expect(rejected).toMatchObject({ outcome: "not_committed", code: "download_failed", terminal_rejected: true });
    expect(await adapter.lookupOperation("recovery-1", "test-vault", options())).toEqual(rejected);
    expect(await adapter.saveStandaloneElement({ ...clip, operation_mode: "resume" }, options())).toEqual(rejected);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(folder.directories.size).toBe(0);
  });

  it("retains the prepared material when permission is revoked and resumes it after regrant", async () => {
    await adapter.saveStandaloneElement(request(), { ...options(), afterPrepared: () => { throw new Error("worker stopped"); } });
    folder.permission = "prompt";
    expect(await adapter.lookupOperation("recovery-1", "test-vault", options())).toMatchObject({ outcome: "unknown", code: "permission_required" });
    expect(await journal.get("operations", "recovery-1")).toHaveProperty("markdown", expect.stringContaining("Original material"));
    folder.permission = "granted";
    expect(await adapter.lookupOperation("recovery-1", "test-vault", options())).toMatchObject({ resumable: true });
    expect(await adapter.saveStandaloneElement(request({ operation_mode: "resume" }), options())).toMatchObject({ ok: true });
    expect(await folder.text("Elements/Original.md")).toContain("Original material");
  });

  it("does not compact the only body while published bytes cannot be confirmed", async () => {
    await adapter.saveStandaloneElement(request(), { ...options(), afterEffect: () => { throw new Error("response lost"); } });
    folder.directories.get("Elements")!.files.set("Original.md", new FileHandle("Changed externally"));
    expect(await adapter.lookupOperation("recovery-1", "test-vault", options())).toMatchObject({ outcome: "unknown" });
    expect(await journal.get("operations", "recovery-1")).toMatchObject({ phase: "markdown_publishing", markdown: expect.stringContaining("Original material") });
    expect(await folder.text("Elements/Original.md")).toBe("Changed externally");
  });

  it("keeps the chosen standard layout after partial directory initialization", async () => {
    folder.failNextDirectory = "Media";
    expect(await adapter.saveStandaloneElement(request(), options())).toMatchObject({ ok: false });
    expect(folder.directories.has("Elements")).toBe(true);
    expect(folder.directories.has("Collections")).toBe(false);
    const next = request({ operation_id: "recovery-2", title: "Next" });
    expect(await adapter.saveStandaloneElement(next, options())).toMatchObject({ ok: true, slug: "Elements/Next" });
    expect(await folder.text("Elements/Next.md")).toContain("Original material");
    expect(folder.files.has("Next.md")).toBe(false);
  });
});
