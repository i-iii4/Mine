// Browser platform adapter: all document/naming/layout/recovery rules run in
// Rust/WASM. IndexedDB stores identity, prepared payloads, the bytes of a clip's
// files until its operation ends, and durable receipts.
(function (root) {
  "use strict";
  /** @typedef {import("./standaloneVault.types").StandaloneOptions} StandaloneOptions */
  /** @typedef {import("./standaloneVault.types").StandaloneStore} StandaloneStore */
  /** @typedef {import("./standaloneVault.types").StandaloneSaveRequest} StandaloneSaveRequest */
  /** @typedef {import("./standaloneVault.types").StandaloneSaveReply} StandaloneSaveReply */
  /** @typedef {import("./standaloneVault.types").StandaloneCommitted} StandaloneCommitted */
  /** @typedef {import("./standaloneVault.types").StandaloneFailure} StandaloneFailure */
  /** @typedef {import("./standaloneVault.types").StandaloneStatusReply} StandaloneStatusReply */
  /** @typedef {import("./standaloneVault.types").StandaloneChannelsReply} StandaloneChannelsReply */
  /** @typedef {import("./standaloneVault.types").StandaloneFileRecord} StandaloneFileRecord */
  /** @typedef {import("./standaloneVault.types").StandalonePageFile} StandalonePageFile */
  /** @typedef {import("./standaloneVault.types").StandaloneCollection} StandaloneCollection */
  /** @typedef {import("./standaloneVault.types").StandaloneRemoteMedia} StandaloneRemoteMedia */
  /** @typedef {import("./standaloneVault.types").StandaloneMediaReason} StandaloneMediaReason */
  /** @typedef {import("./pageFiles.types").BrowserFileEntry} BrowserFileEntry */
  /** @typedef {import("./standaloneVault.types").StandaloneOperationRecord} StandaloneOperationRecord */
  /** @typedef {import("./standaloneVault.types").StandaloneReceipt} StandaloneReceipt */
  /** @typedef {import("./standaloneVault.types").StandaloneJournalEntry} StandaloneJournalEntry */
  /** @typedef {import("../../src/types/generated").CoreCommand} CoreCommand */
  /** @typedef {import("../../src/types/generated").CollectionPage} CollectionPage */
  /** @typedef {import("../../src/types/generated").PageFilesRequest} PageFilesRequest */
  /** @typedef {import("../../src/types/generated").MediaFailure} MediaFailure */
  /** @typedef {import("../../src/types/generated").PublicationEvidence} PublicationEvidence */
  /** @typedef {import("../../src/types/generated").SaveOutcome} SaveOutcome */
  /** @typedef {import("../../src/types/generated").VaultWriteLayout} VaultWriteLayout */
  /** @typedef {import("../../src/types/generated").VaultWriteLayoutDto} VaultWriteLayoutDto */
  /** What the collection list keeps of the notes. @typedef {Pick<StandaloneStore, "get" | "put">} NotesStore */
  /** A chosen folder and the id its journal entries name it by. @typedef {{ id: string, handle: FileSystemDirectoryHandle }} Binding */
  /** What the collection list learned of one note: `position` and `saved_at` as the page holds them. @typedef {{ collection: boolean, position: number | null, saved_at: string | null, collections: string[] }} NoteFacts */
  /** A note's facts with the modification time and size it had. @typedef {{ lastModified: number, size: number, note: NoteFacts | null }} NoteStamp */

  /** The order of the space's collections, which the browser folder only reads (SPEC_COLLECTION_ORDER.md, КП1, КП15). */
  const COLLECTION_ORDER_FILE = ".mine/collection-order.json";
  /** The store of the bytes of a clip's files until its receipt (SPEC_CLIPPER.md, Б13). */
  const PAGE_FILES = "page_files";
  /** Bytes of a file per digest: `crypto.subtle.digest` has no stream (Б13). */
  const HASH_PART_BYTES = 4 * 1024 * 1024;
  const SHA256_BYTES = 32;
  /** A kept file nothing names goes after this long (Б13). */
  const PAGE_FILE_LIFE_MS = 24 * 60 * 60 * 1000;
  /** Pauses before the second and the third request, as `fill_with_attempts` of the helper (Б13). */
  const RETRY_PAUSES_MS = Object.freeze([500, 1_000]);
  /** The phases of an entry whose files may still be needed. */
  const OPEN_PHASES = Object.freeze(["prepared", "media_publishing", "media_published", "markdown_publishing", "source_committed"]);

  const capabilities = Object.freeze({ save_operation_v1: true, operation_lookup_v1: true,
    atomic_no_clobber: false, durable_flush: false, serialized_extension_writes: true });
  /** `429 Too Many Requests`: what a host closed for this save said (Б8). */
  const TOO_MANY_REQUESTS = 429;
  const NO_BYTES = "Downloaded media is empty";
  /** @typedef {{ file?: { upload_id: string, size: number, hash: string, extension: string }, reason?: string }} ObtainedFile */
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  /**
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  function serialized(task) {
    // A lock request resolves with what the task's promise resolves to: the
    // lock is held until it settles. lib.dom types it as the promise itself.
    const result = queue.then(() => root.navigator?.locks
      ? /** @type {Promise<T>} */ (root.navigator.locks.request("mine-vault-writer", task)) : task());
    queue = result.catch(() => undefined);
    return result;
  }
  /**
   * @template {CoreCommand} C
   * @param {C} command
   */
  const core = (command) => root.MineCore.call(command);
  /**
   * @param {string} dir
   * @param {string} name
   */
  const join = (dir, name) => dir ? `${dir}/${name}` : name;
  /**
   * The field `key` of a thrown value, when it is an object that has one.
   * @param {unknown} value
   * @param {string} key
   * @returns {unknown}
   */
  const fieldOf = (value, key) => typeof value === "object" && value !== null && key in value ? Reflect.get(value, key) : undefined;
  /** @param {unknown} error */
  const missing = (error) => fieldOf(error, "name") === "NotFoundError";
  /**
   * @param {string} code
   * @param {string} message
   */
  function error(code, message) { return Object.assign(new Error(message), { code }); }
  // saved_at fallback: the local wall clock without a zone, the same form as
  // popup/lib/savedAt.ts (Obsidian reads it as a date; a `Z` makes it text).
  /** @param {number} value */
  const pad = (value) => String(value).padStart(2, "0");
  const now = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const newId = () => root.crypto.randomUUID();

  /** @returns {Promise<IDBDatabase>} */
  function openDb() {
    return new Promise((resolve, reject) => {
      const request = root.indexedDB.open("mine-standalone", 3);
      request.onupgradeneeded = () => {
        for (const name of ["vault", "bindings", "operations", PAGE_FILES]) {
          if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(error("storage_blocked", "Close other Mine setup windows and retry"));
    });
  }
  /**
   * The result of the request `run` makes, once the transaction commits;
   * `undefined` when `run` makes none to answer.
   * @template T
   * @param {string[]} stores
   * @param {IDBTransactionMode} mode
   * @param {(tx: IDBTransaction) => IDBRequest<T> | void} run
   * @returns {Promise<T | undefined>}
   */
  async function transaction(stores, mode, run) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      /** @type {IDBRequest<T> | void} */
      let result;
      try { result = run(tx); } catch (failure) { db.close(); reject(failure); return; }
      tx.oncomplete = () => { const value = result?.result; db.close(); resolve(value); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error ?? error("storage_error", "Operation journal could not be committed")); };
    });
  }
  const persisted = {
    /** @type {StandaloneStore["get"]} */
    get: (store, key) => transaction([store], "readonly", tx => tx.objectStore(store).get(key)),
    /** @type {StandaloneStore["put"]} */
    put: (store, key, value) => transaction([store], "readwrite", tx => tx.objectStore(store).put(value, key)),
    /** @type {StandaloneStore["delete"]} */
    delete: (store, key) => transaction([store], "readwrite", tx => tx.objectStore(store).delete(key)),
    /** @type {StandaloneStore["all"]} */
    all: async (store) => /** @type {unknown[]} */ (await transaction([store], "readonly", tx => tx.objectStore(store).getAll())),
  };
  /** @param {StandaloneOptions | undefined} options @returns {StandaloneStore} */
  const storage = options => options?.store ?? persisted;
  // Each store holds only what this file puts there: `vault` the chosen
  // binding's id under "binding" and its folder under "directory", `bindings`
  // each binding by id, `operations` each journal entry by id, `page_files` the
  // bytes of each file of a clip by the id `browser_files` names it by. A read
  // is therefore typed by what was put.
  /** @param {StandaloneStore} store @param {string} id */
  const readBinding = (store, id) => /** @type {Promise<Binding | undefined>} */ (store.get("bindings", id));
  // An entry an earlier build wrote names the type of its capture in the
  // words of save protocol 1; it is read in those of protocol 2
  // (SPEC_ELEMENT_NAMING.md, ЭН5.3).
  /** @param {StandaloneStore} store @param {string} id */
  const readOperation = async (store, id) => root.MineLegacyNames.fromSaveProtocol1(
    /** @type {StandaloneJournalEntry | undefined} */ (await store.get("operations", id)));
  /** @param {StandaloneStore} store @param {string} id */
  const readPageFile = (store, id) => /** @type {Promise<StandalonePageFile | undefined>} */ (store.get(PAGE_FILES, id));

  /** @param {FileSystemDirectoryHandle} handle */
  async function storeDirectoryHandle(handle) {
    // Same display name is NOT the same folder. Preserve binding on regrant.
    const known = /** @type {Binding[]} */ (await persisted.all("bindings"));
    /** @type {Binding | undefined} */
    let binding;
    for (const item of known) {
      if (await handle.isSameEntry(item.handle)) { binding = item; break; }
    }
    binding ??= { id: newId(), handle };
    await transaction(["vault", "bindings"], "readwrite", tx => {
      tx.objectStore("bindings").put(binding, binding.id);
      tx.objectStore("vault").put(binding.id, "binding");
      tx.objectStore("vault").put(handle, "directory");
    });
  }
  /**
   * @param {string} [bindingId]
   * @returns {Promise<FileSystemDirectoryHandle | null>}
   */
  const loadDirectoryHandle = async (bindingId) => bindingId
    ? (await readBinding(persisted, bindingId))?.handle ?? null
    : /** @type {FileSystemDirectoryHandle | undefined} */ (await persisted.get("vault", "directory")) ?? null;
  async function clearDirectoryHandle() {
    await transaction(["vault"], "readwrite", tx => {
      tx.objectStore("vault").delete("binding");
      tx.objectStore("vault").delete("directory");
    });
    // Pending operations and their original handles survive a folder switch.
  }
  /**
   * @param {StandaloneOptions} [options]
   * @returns {Promise<Binding | null | undefined>}
   */
  async function selectedBinding(options) {
    if (options?.directory) return { id: options.binding_id ?? "test-vault", handle: options.directory };
    const id = /** @type {string | undefined} */ (await persisted.get("vault", "binding"));
    if (id) return readBinding(persisted, id);
    const legacy = await loadDirectoryHandle();
    if (!legacy) return null;
    await storeDirectoryHandle(legacy);
    return selectedBinding();
  }
  /** @param {FileSystemDirectoryHandle} handle */
  async function requirePermission(handle) {
    if (await handle.queryPermission({ mode: "readwrite" }) !== "granted") {
      throw error("permission_required", "Restore access to the saved folder in the Mine extension window");
    }
  }
  /**
   * @param {FileSystemDirectoryHandle} handle
   * @param {string} path
   * @param {boolean} [create]
   */
  async function directory(handle, path, create = false) {
    let current = handle;
    for (const segment of path.split("/").filter(Boolean)) current = await current.getDirectoryHandle(segment, { create });
    return current;
  }
  /**
   * @param {FileSystemDirectoryHandle} handle
   * @param {string} path
   * @param {boolean} [create]
   */
  async function fileAt(handle, path, create = false) {
    const split = path.lastIndexOf("/");
    const parent = await directory(handle, split < 0 ? "" : path.slice(0, split), create);
    return parent.getFileHandle(path.slice(split + 1), { create });
  }
  /** @param {FileSystemDirectoryHandle} handle */
  async function resolveLayout(handle) {
    // The folder's own marker, as written; the core validates it.
    /** @type {VaultWriteLayout | null} */
    let stored = null;
    try { stored = JSON.parse(await (await (await fileAt(handle, ".mine/layout.json")).getFile()).text()); }
    catch (failure) { if (!missing(failure)) throw failure; }
    let initialized = false;
    try { await fileAt(handle, ".mine/vault-id"); initialized = true; }
    catch (failure) { if (!missing(failure)) throw failure; }
    if (!initialized) {
      try { await fileAt(handle, ".arena/vault-id"); initialized = true; }
      catch (failure) { if (!missing(failure)) throw failure; }
    }
    let empty = true;
    for await (const [name] of handle.entries()) if (!name.startsWith(".")) { empty = false; break; }
    const newSpace = stored === null && !initialized && empty;
    const layout = await core({ op: "detect_layout", stored, empty: newSpace, elements: false, media: false, collections: false });
    return { layout, newSpace };
  }
  /**
   * @param {FileSystemDirectoryHandle} handle
   * @param {string} [prefix]
   * @param {string[]} [result]
   * @returns {Promise<string[]>}
   */
  async function existingPaths(handle, prefix = "", result = []) {
    for await (const [name, entry] of handle.entries()) {
      if (name.startsWith(".")) continue;
      if (entry.kind === "directory") await existingPaths(await handle.getDirectoryHandle(name), join(prefix, name), result);
      else result.push(join(prefix, name));
    }
    return result;
  }
  /**
   * Where the note of `slug` is now, after the folder of elements moved:
   * `null` when it stands where it was (SPEC_ELEMENT_NAMING.md, ЭН5.4).
   * @param {FileSystemDirectoryHandle} handle
   * @param {string} slug
   * @returns {Promise<string | null>}
   */
  async function movedSlug(handle, slug) {
    const { layout } = await resolveLayout(handle);
    const { path } = await core({ op: "moved_element_path", path: `${slug}.md`, layout, paths: await existingPaths(handle) });
    return path === null ? null : path.replace(/\.md$/, "");
  }
  /** @param {FileSystemDirectoryHandle} handle */
  async function existingStems(handle) { return (await existingPaths(handle)).map(path => path.replace(/\.[^.]+$/, "")); }
  /**
   * @param {FileSystemDirectoryHandle} handle
   * @param {VaultWriteLayoutDto} layout
   * @param {boolean} newSpace
   */
  async function ensureLayout(handle, layout, newSpace) {
    // The folder's own marker, as written; the core validates it.
    /** @type {VaultWriteLayout} */
    let recorded;
    try { recorded = JSON.parse(await (await (await fileAt(handle, ".mine/layout.json")).getFile()).text()); }
    catch (failure) {
      if (!missing(failure)) throw failure;
      // Record the decision before partial directory creation can change the
      // next detection from standard to flat. Existing markers are never replaced.
      await publish(handle, ".mine/layout.json", JSON.stringify(layout, null, 2) + "\n");
      recorded = layout;
    }
    const normalized = await core({ op: "layout", layout: recorded });
    // The layout of an entry an earlier extension prepared names the folder
    // of elements by its old key; the core reads both (SPEC_ELEMENT_NAMING.md, ЭН5.1).
    const expected = await core({ op: "layout", layout });
    if (/** @type {const} */ (["elements", "media", "collections"]).some(key => normalized[key] !== expected[key])) {
      throw error("layout_changed", "Folder layout changed since this operation was prepared");
    }
    if (newSpace) for (const path of [expected.elements, expected.media, expected.collections]) await directory(handle, path, true);
  }
  /** @param {BufferSource} bytes */
  const digest = async (bytes) => new Uint8Array(await root.crypto.subtle.digest("SHA-256", bytes));
  /** @param {Uint8Array} bytes */
  const hex = (bytes) => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
  /** @param {string | Blob} data */
  async function hash(data) {
    return hex(await digest(typeof data === "string" ? new TextEncoder().encode(data) : await data.arrayBuffer()));
  }
  // The hash of a file in the journal: SHA-256 of the SHA-256 of each part of
  // HASH_PART_BYTES. Only one part at a time is in memory, whatever the file's
  // size (SPEC_CLIPPER.md, Б13).
  /** @param {Blob} file */
  async function fileHash(file) {
    const parts = Math.ceil(file.size / HASH_PART_BYTES);
    const list = new Uint8Array(parts * SHA256_BYTES);
    for (let part = 0; part < parts; part += 1) {
      const start = part * HASH_PART_BYTES;
      list.set(await digest(await file.slice(start, start + HASH_PART_BYTES).arrayBuffer()), part * SHA256_BYTES);
    }
    return hex(await digest(list));
  }
  /**
   * @param {FileSystemDirectoryHandle} handle
   * @param {string} path
   * @param {string} expectedHash
   * @returns {Promise<PublicationEvidence>}
   */
  async function evidence(handle, path, expectedHash) {
    try { return await hash(await (await fileAt(handle, path)).getFile()) === expectedHash ? "matches" : "conflict"; }
    catch (failure) { return missing(failure) ? "missing" : "unreadable"; }
  }
  /**
   * What the folder holds at the place of `file`: the bytes are compared by size
   * and by hash, and the core is told only the word (Б13). An entry written
   * before the list of files names the plain SHA-256 of its medium.
   * @param {FileSystemDirectoryHandle} handle
   * @param {StandaloneFileRecord} file
   * @returns {Promise<PublicationEvidence>}
   */
  async function fileEvidence(handle, file) {
    try {
      const found = await (await fileAt(handle, file.path)).getFile();
      if (found.size !== file.size) return "conflict";
      return await (file.blob ? hash(found) : fileHash(found)) === file.hash ? "matches" : "conflict";
    } catch (failure) { return missing(failure) ? "missing" : "unreadable"; }
  }
  /**
   * @param {FileSystemDirectoryHandle} handle
   * @param {string} path
   * @param {string | Blob} data
   */
  async function publish(handle, path, data) {
    // FSA has no O_EXCL: this prevents known conflicts, not external races.
    try { await fileAt(handle, path); throw error("name_conflict", `File already exists: ${path}`); }
    catch (failure) { if (!missing(failure)) throw failure; }
    const file = await fileAt(handle, path, true);
    const writer = await file.createWritable();
    try { await writer.write(data); await writer.close(); }
    catch (failure) { try { await writer.abort(); } catch { /* already closed/disconnected */ } throw failure; }
  }
  // The save core names the file by its bytes, and by the type the server
  // declared only when the bytes are not a picture it recognises: a server
  // that negotiates formats answers a `.png` URL with AVIF (SPEC_SAVE_CORE.md,
  // «Имя медиафайла по содержимому»). 64 bytes is the core's IMAGE_HEAD_LEN.
  /**
   * @param {Blob} blob
   * @param {string | null} [url] the address of the file: it states a type, and
   *   gives a file about which nothing says anything the helper's assumption
   */
  async function mediaExtension(blob, url = null) {
    const head = Array.from(new Uint8Array(await blob.slice(0, 64).arrayBuffer()));
    const { extension } = await core({ op: "media_extension", head, content_type: blob.type || null, url });
    if (!extension) throw error("unsupported_media", "Unsupported downloaded media type");
    return extension;
  }
  /**
   * Keep the bytes of a file until its operation ends.
   * @param {Blob} blob
   * @param {string} url
   * @param {StandaloneStore} store
   * @returns {Promise<StandalonePageFile>} `id` is what `browser_files` names it by
   */
  async function keepPageFile(blob, url, store) {
    const id = newId();
    /** @type {StandalonePageFile} */
    const kept = { id, url, blob, size: blob.size, hash: await fileHash(blob), stored_at: Date.now() };
    await store.put(PAGE_FILES, id, kept);
    return kept;
  }
  /**
   * What the browser did about the files of a clip, as the request says it.
   * @param {StandaloneSaveRequest} request
   * @returns {BrowserFileEntry[]}
   */
  const browserFilesOf = (request) => Array.isArray(request.browser_files)
    ? request.browser_files.filter(entry => typeof fieldOf(entry, "url") === "string") : [];
  /**
   * The ids a request names.
   * @param {StandaloneSaveRequest} request
   * @returns {string[]}
   */
  const uploadsOf = (request) => browserFilesOf(request).flatMap(entry => entry.upload_id ? [entry.upload_id] : []);
  /**
   * Remove kept files whose operation ended. What cannot be removed now goes with
   * the sweep at a later start of the worker.
   * @param {string[]} ids
   * @param {StandaloneStore} store
   */
  async function forgetPageFiles(ids, store) {
    for (const id of ids) {
      try { await store.delete(PAGE_FILES, id); }
      catch (failure) { console.warn("[Mine] a kept file of a clip was not removed:", String(fieldOf(failure, "message") ?? failure)); }
    }
  }
  /**
   * The collection of a clip's files for this folder, before its operation is
   * fixed and outside the queue of writes, so a long file holds no other write
   * (SPEC_CLIPPER.md, Б13). The plan is the core's and the order of the work
   * lib/pageFiles.js's; the page's half and the request from outside are the
   * worker's. Nobody else asks for these files, so a failure that may pass is
   * asked again here.
   * @param {PageFilesRequest} request
   * @param {StandaloneCollection} work
   * @param {StandaloneOptions} [options]
   * @returns {Promise<BrowserFileEntry[]>}
   */
  async function collectPageFiles(request, work, options) {
    const store = storage(options);
    const plan = await core({ op: "page_file_plan", ...request });
    return root.MinePageFiles.collect(plan, { signal: work.signal, limiter: work.limiter, pageRead: work.pageRead, request: work.request,
      retryPausesMs: RETRY_PAUSES_MS,
      ...(work.onTransfer ? { onTransfer: work.onTransfer } : {}),
      store: async (blob, url) => {
        if (work.signal.aborted) return null;
        const { id } = await keepPageFile(blob, url, store);
        work.stored(id);
        return id;
      } });
  }
  /**
   * The clipper left before its Save: the files of its collection go with it.
   * @param {string[]} ids
   * @param {StandaloneOptions} [options]
   */
  const discardPageFiles = (ids, options) => forgetPageFiles(ids, storage(options));
  /**
   * Remove a kept file older than a day that neither an open journal entry nor a
   * fixed operation of the clipper names: a browser that fell between a
   * collection and its Save. What an entry with an unknown outcome names stays:
   * it is the only copy (SPEC_SAVE_CORE.md, инвариант 8).
   * @param {() => Promise<string[]>} namedByClipper
   * @param {StandaloneOptions} [options]
   */
  async function sweepPageFiles(namedByClipper, options) {
    if (!options?.store && !root.indexedDB) return;
    const store = storage(options);
    const kept = /** @type {StandalonePageFile[]} */ (await store.all(PAGE_FILES));
    const old = kept.filter(file => Date.now() - file.stored_at > PAGE_FILE_LIFE_MS);
    if (old.length === 0) return;
    const named = new Set(await namedByClipper());
    for (const entry of /** @type {StandaloneJournalEntry[]} */ (await store.all("operations"))) {
      if (!OPEN_PHASES.includes(entry.phase)) continue;
      for (const id of /** @type {StandaloneOperationRecord} */ (entry).uploads ?? []) named.add(id);
    }
    await forgetPageFiles(old.filter(file => !named.has(file.id)).map(file => file.id), store);
  }
  /**
   * The file of a screenshot or of a `data:` address: its bytes are at hand, and
   * it takes no route (SPEC_CLIPPER.md, Б4).
   * @param {string} url
   * @param {StandaloneOptions} [options]
   */
  async function bytesAtHand(url, options) {
    const response = await (options?.fetch ?? root.fetch)(url);
    if (!response.ok) throw error("download_failed", `Image download failed: HTTP ${response.status}`);
    const blob = await response.blob();
    if (!blob.size) throw error("missing_media", NO_BYTES);
    return blob;
  }
  /**
   * What a browser said about a file it has no bytes for, as the core reads it.
   * @param {BrowserFileEntry} entry
   * @returns {MediaFailure}
   */
  function failureOf(entry) {
    if (entry.failure === "host_limited" || typeof entry.status === "number") {
      return { kind: "refused", status: entry.status ?? TOO_MANY_REQUESTS, retry_after_seconds: entry.retry_after ?? null };
    }
    const failure = entry.failure === "not_a_file" || entry.failure === "too_large" || entry.failure === "not_stored" ? entry.failure : "no_answer";
    return { kind: "browser", failure };
  }
  /**
   * The bytes the collection kept for each address a request names, or why
   * there are none (SPEC_CLIPPER.md, Б13), with one line per file in the console
   * of the worker: this executor has no journal of its own (Б10).
   * @param {StandaloneSaveRequest} request
   * @param {StandaloneStore} store
   */
  function pageFilesOf(request, store) {
    /** @type {Map<string, BrowserFileEntry>} */
    const entries = new Map();
    for (const entry of browserFilesOf(request)) if (!entries.has(entry.url)) entries.set(entry.url, entry);
    /** @type {Map<string, Promise<ObtainedFile>>} */
    const known = new Map();
    /**
     * @param {string} url
     * @param {MediaFailure} failure
     * @param {string} [answeredAt] the address that gave the answer, when a redirect led elsewhere
     * @returns {Promise<ObtainedFile>}
     */
    const notObtained = async (url, failure, answeredAt = url) => {
      const { reason } = await core({ op: "media_failure", url: answeredAt, failure });
      console.info(`[Mine] page-file: ${url} from link: ${reason}`);
      return { reason };
    };
    /**
     * @param {string} url
     * @returns {Promise<ObtainedFile>}
     */
    const first = async (url) => {
      const entry = entries.get(url);
      if (!entry) {
        const check = await core({ op: "address_check", url });
        return notObtained(url, check.allowed ? { kind: "browser", failure: "not_asked" } : { kind: "address", refusal: check.refusal });
      }
      if (!entry.upload_id) return notObtained(url, failureOf(entry));
      // A request from outside the page may have been led inside by a
      // redirect; a request of the page is the page's own (Б7).
      if (entry.source === "browser" && entry.final_url) {
        const check = await core({ op: "address_check", url: entry.final_url });
        if (!check.allowed) return notObtained(url, { kind: "address", refusal: check.refusal }, entry.final_url);
      }
      const kept = await readPageFile(store, entry.upload_id);
      if (!kept?.blob) return notObtained(url, { kind: "browser", failure: "not_stored" });
      console.info(`[Mine] page-file: ${url} from ${entry.source ?? "browser"}`);
      return { file: { upload_id: kept.id, size: kept.size, hash: kept.hash, extension: await mediaExtension(kept.blob, url) } };
    };
    /** @param {string} url */
    const of = (url) => {
      let answer = known.get(url);
      if (!answer) { answer = first(url); known.set(url, answer); }
      return answer;
    };
    return {
      urls: () => [...entries.keys()],
      of,
      /**
       * The file at the first of `urls` that has one; without any, the
       * reason of the last address.
       * @param {string[]} urls
       * @returns {Promise<ObtainedFile>}
       */
      first: async (urls) => {
        /** @type {ObtainedFile} */
        let answer = { reason: "" };
        for (const url of urls) {
          answer = await of(url);
          if (answer.file) return answer;
        }
        return answer;
      },
    };
  }
  /**
   * The path a file takes among `planned`, the paths the folder holds and the
   * files of this save named so far, which it joins.
   * @param {string} stem
   * @param {string} extension
   * @param {VaultWriteLayoutDto} layout
   * @param {string[]} planned
   * @returns {Promise<string>}
   */
  async function namedInMedia(stem, extension, layout, planned) {
    const { name } = await core({ op: "unique_file_name", name: stem, extension, existing: planned });
    const path = join(layout.media, `${name}.${extension}`);
    planned.push(path);
    return path;
  }
  /**
   * The same for a file of the body or a poster, which stays a link alone when
   * it can have no name (SPEC_DEEP_AUDIT.md, Н10).
   * @param {string} stem
   * @param {string} extension
   * @param {VaultWriteLayoutDto} layout
   * @param {string[]} planned
   * @returns {Promise<string | null>}
   */
  async function namedOrLink(stem, extension, layout, planned) {
    try {
      return await namedInMedia(stem, extension, layout, planned);
    } catch (failure) {
      if (typeof fieldOf(failure, "code") !== "string") throw failure;
      console.warn(`[Mine] page-file: no name for ${stem}: ${String(fieldOf(failure, "message") ?? failure)}`);
      return null;
    }
  }
  /**
   * The media of a body as local files, by the rules of the core, the same the
   * helper follows (`localize_body_images`): every address once, each place with
   * its caption, identical bytes in one file, a file that was not obtained a
   * link named in `remote` with why.
   * @param {StandaloneSaveRequest} request
   * @param {string} elementName
   * @param {VaultWriteLayoutDto} layout
   * @param {string[]} planned
   * @param {ReturnType<typeof pageFilesOf>} obtained
   */
  async function localizedBody(request, elementName, layout, planned, obtained) {
    const body = request.body ?? "";
    /** @type {StandaloneFileRecord[]} */
    const files = [];
    /** @type {StandaloneRemoteMedia[]} */
    const failed = [];
    /** @type {StandaloneRemoteMedia[]} */
    const nameless = [];
    /** @type {StandaloneMediaReason[]} */
    const reasons = [];
    /** @type {string[]} */
    const unresolvedVideos = [];
    /** @type {import("../../src/types/generated").BodyPlacement[]} */
    const placements = [];
    if (!body.trim()) return { body, files, remote: failed, reasons, unresolvedVideos };
    // An address that states no type takes the type of the file it gave.
    /** @type {Record<string, string>} */
    const types = {};
    for (const url of obtained.urls()) {
      const { file } = await obtained.of(url);
      if (file) types[url] = file.extension;
    }
    const media = await core({ op: "inline_media", body, slug: elementName, types });
    /** One file for the same bytes: the first of them, wherever else they stand. */
    /** @type {Map<string, string>} */
    const pathOfBytes = new Map();
    for (const medium of media) {
      const dot = medium.file_name.lastIndexOf(".");
      const stem = dot < 0 ? medium.file_name : medium.file_name.slice(0, dot);
      const reserved = await namedOrLink(stem, medium.extension, layout, planned);
      if (reserved === null) {
        for (const _place of medium.places) nameless.push({ url: medium.url, kind: medium.kind, reason: "name" });
        continue;
      }
      const { file, reason } = await obtained.of(medium.url);
      if (!file) {
        for (const _place of medium.places) failed.push({ url: medium.url, kind: medium.kind, reason: "download_failed" });
        reasons.push({ url: medium.url, reason: reason ?? "" });
        if (medium.kind === "video") unresolvedVideos.push(medium.url);
        continue;
      }
      const sameBytes = `${file.size}:${file.hash}`;
      let path = pathOfBytes.get(sameBytes);
      if (!path) {
        // The name of a file its bytes contradict changes before anybody sees it.
        path = reserved;
        if (file.extension !== medium.extension) {
          planned.splice(planned.indexOf(reserved), 1);
          path = await namedOrLink(stem, file.extension, layout, planned) ?? reserved;
          if (path === reserved) planned.push(reserved);
        }
        pathOfBytes.set(sameBytes, path);
        files.push({ path, hash: file.hash, size: file.size, upload_id: file.upload_id });
      }
      for (const place of medium.places) placements.push({ start: place.start, end: place.end, caption: place.caption, file: path });
    }
    const rewritten = await core({ op: "rewrite_body", body, placements, paths: planned });
    return { body: rewritten.body, files, remote: [...failed, ...nameless], reasons, unresolvedVideos };
  }
  // A collection answers with the reference elements name it by, not with the
  // path of its page: `Collections/Reference` tagged on an element splits one
  // collection into two rows (SPEC_AUDIT_FIXES.md, Б4.2).
  /**
   * @param {StandaloneOperationRecord | StandaloneReceipt} record
   * @returns {StandaloneCommitted}
   */
  function result(record) {
    return { ok: true, outcome: "committed", operation_id: record.id, binding_id: record.binding,
      executor_id: "browser", standalone: true, slug: record.slug, frontmatter_type: record.frontmatter_type,
      remote_media: record.remote_media ?? [],
      ...(record.media_reasons?.length ? { media_reasons: record.media_reasons } : {}),
      ...(record.warning ? { warning: record.warning } : {}),
      ...(record.kind === "collection" && typeof record.tag === "string" ? { tag: record.tag } : {}) };
  }
  // The reference of a new collection page, by the rule the collection list
  // follows (collection_ref_for_slug): the shortest Obsidian link that
  // resolves to the page. Its name is free among every note of the folder, so
  // the link is the bare name, whatever folder the layout puts it in.
  /**
   * @param {string} slug
   * @param {string[]} paths
   */
  async function collectionTag(slug, paths) {
    const page = `${slug}.md`;
    const notes = [...paths.filter(path => path.endsWith(".md")), page];
    return (await core({ op: "shortest_link", target: page, paths: notes, omit_md_ext: true })).target;
  }
  /**
   * A reply for `failure`. Its code is the executor's or the core's own; any
   * other thrown value (a DOMException's numeric `code` among them) is a
   * `storage_error`.
   * @param {string | undefined} id
   * @param {unknown} failure
   * @param {SaveOutcome} [outcome]
   * @returns {StandaloneFailure}
   */
  function failed(id, failure, outcome = "not_committed") {
    const code = fieldOf(failure, "code");
    const collection = fieldOf(failure, "collection");
    return { ok: false, outcome, operation_id: id, executor_id: "browser", standalone: true,
      code: typeof code === "string" ? code : "storage_error", error: String(fieldOf(failure, "message") ?? failure),
      ...(typeof collection === "string" ? { collection } : {}) };
  }
  // The collections among `tags` whose page is in the folder: a note
  // `<collections folder>/<name>.md` (also the name's own path for a
  // path-qualified one) with `type: channel`. These are the facts; the rule
  // over them is the core's, the same the helper applies
  // (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
  /**
   * @param {FileSystemDirectoryHandle} handle
   * @param {VaultWriteLayoutDto} layout
   * @param {string[]} tags
   */
  async function collectionsWithPages(handle, layout, tags) {
    /** @type {string[]} */
    const found = [];
    for (const tag of tags) {
      const slugs = [join(layout.collections, tag), ...(tag.includes("/") ? [tag] : [])];
      for (const slug of slugs) {
        let markdown;
        try { markdown = await (await (await fileAt(handle, `${slug}.md`)).getFile()).text(); }
        catch (failure) {
          // No such note, or a name the folder cannot hold: no page there.
          if (missing(failure) || fieldOf(failure, "name") === "TypeError") continue;
          throw failure;
        }
        try {
          if ((await core({ op: "inspect", slug, markdown })).collection) { found.push(tag); break; }
        } catch (failure) { if (fieldOf(failure, "code") !== "invalid_request") throw failure; }
      }
    }
    return found;
  }
  /** @param {string} id */
  const unknown = id => failed(id, error("operation_unknown", "Save outcome is unknown. Check the original folder; Mine will not create another copy."), "unknown");
  /**
   * The files of a journal entry. An entry written before the list names one
   * `media` with its bytes, and is read to its end as it was written.
   * @param {StandaloneOperationRecord} record
   * @returns {StandaloneFileRecord[]}
   */
  function filesOf(record) {
    if (record.files) return record.files;
    return record.media ? [{ path: record.media.path, hash: record.media.hash, size: record.media.blob.size, blob: record.media.blob }] : [];
  }
  /**
   * A save refused before its first effect: final for this operation id. The text
   * of the note stays in the entry, and its files go: a new Save collects them anew.
   * @param {StandaloneOperationRecord} record
   * @param {StandaloneStore} store
   * @param {string} code
   * @param {string} message
   * @returns {Promise<StandaloneFailure>}
   */
  async function rejected(record, store, code, message) {
    const response = { ...failed(record.id, error(code, message)), binding_id: record.binding, terminal_rejected: true };
    await store.put("operations", record.id, { ...record, phase: "rejected", response });
    await forgetPageFiles(record.uploads ?? [], store);
    return response;
  }
  /**
   * Publish the files of a save, each checked once written (Б13). An effect
   * has begun from here on: a break or a refused write among the files is an
   * unknown outcome, and nothing is written anew.
   * @param {StandaloneOperationRecord} record
   * @param {StandaloneFileRecord[]} files
   * @param {Map<string, Blob>} bytes
   * @param {Binding} binding
   * @param {StandaloneStore} store
   * @param {StandaloneOptions | undefined} options
   * @returns {Promise<boolean>} whether every file shows what was meant
   */
  async function publishFiles(record, files, bytes, binding, store, options) {
    record.phase = "media_publishing";
    await store.put("operations", record.id, record);
    for (const file of files) {
      await publish(binding.handle, file.path, /** @type {Blob} */ (bytes.get(file.path)));
      await options?.afterEffect?.("media", record);
      if (await fileEvidence(binding.handle, file) !== "matches") return false;
    }
    record.phase = "media_published";
    await store.put("operations", record.id, record);
    return true;
  }
  // `paths` is the folder's listing this save already read: one walk of the
  // tree serves naming and every check of the same run, the files the run
  // publishes being its own (SPEC_DEEP_AUDIT.md, Е3.10). A resume walks once.
  // `known` is what this run just saw of its files: the note checks all of them
  // before it is written, and nothing asks about them again after it.
  /**
   * @param {StandaloneJournalEntry} record
   * @param {Binding} binding
   * @param {StandaloneStore} store
   * @param {StandaloneOptions | undefined} options
   * @param {boolean} execute
   * @param {string[] | null} [paths]
   * @param {PublicationEvidence[] | null} [known]
   * @returns {Promise<StandaloneSaveReply>}
   */
  async function advance(record, binding, store, options, execute, paths = null, known = null) {
    if (record.phase === "committed") return result(record);
    if (record.phase === "rejected") return record.response;
    await requirePermission(binding.handle);
    if (execute && record.phase === "prepared") await ensureLayout(binding.handle, record.layout, record.newSpace);
    const files = filesOf(record);
    let md = await evidence(binding.handle, `${record.slug}.md`, record.hash);
    if (md === "missing" && ["markdown_publishing", "source_committed"].includes(record.phase)) {
      // A note written before the folder of elements moved is found in its
      // new place, never written a second time (SPEC_ELEMENT_NAMING.md, ЭН5.4).
      const moved = await movedSlug(binding.handle, record.slug);
      if (moved !== null) {
        record.slug = moved;
        await store.put("operations", record.id, record);
        md = await evidence(binding.handle, `${record.slug}.md`, record.hash);
      }
    }
    /** @type {PublicationEvidence[]} */
    const media = known ?? [];
    if (!known) for (const file of files) media.push(await fileEvidence(binding.handle, file));
    if (["prepared", "media_publishing", "media_published"].includes(record.phase)) {
      const targets = [`${record.slug}.md`, ...files.map(file => file.path)];
      const owned = new Set(targets);
      const names = new Set(targets.map(path => path.split("/").pop()));
      paths ??= await existingPaths(binding.handle);
      if (paths.some(path => !owned.has(path) && names.has(path.split("/").pop()))) {
        if (record.phase !== "prepared") return unknown(record.id);
        return rejected(record, store, "name_conflict", "The planned filename became occupied elsewhere in the folder. Save again to choose a free name.");
      }
    }
    const { action } = await core({ op: "media_evidence", phase: record.phase, markdown: md, media });
    if (action === "unknown_outcome") return unknown(record.id);
    if (action === "name_conflict") {
      // The core can prove no element/media effect began only in Prepared.
      // Persist that terminal result before allowing an explicit new save to
      // collect fresh names.
      if (record.phase !== "prepared") return unknown(record.id);
      return rejected(record, store, "name_conflict", "The selected filename is now occupied. No clip files were written; save again to choose a free name.");
    }
    if (!execute && ["publish_media", "publish_markdown"].includes(action)) {
      return { ...failed(record.id, error("operation_prepared", "Prepared save can be resumed")), resumable: true, binding_id: record.binding };
    }
    if (action === "publish_media") {
      // All the bytes are looked for before the first effect: without them
      // nothing can be written, and this much is still certain.
      /** @type {Map<string, Blob>} */
      const bytes = new Map();
      for (const file of files) {
        const blob = file.blob ?? (await readPageFile(store, file.upload_id ?? ""))?.blob;
        if (!blob) return rejected(record, store, "missing_media", NO_BYTES);
        bytes.set(file.path, blob);
      }
      if (!await publishFiles(record, files, bytes, binding, store, options)) return unknown(record.id);
      return advance(record, binding, store, options, true, paths);
    }
    if (action === "publish_markdown") {
      record.phase = "markdown_publishing";
      await store.put("operations", record.id, record);
      await publish(binding.handle, `${record.slug}.md`, record.markdown);
      await options?.afterEffect?.("markdown", record);
      record.phase = "source_committed";
      await store.put("operations", record.id, record);
      return advance(record, binding, store, options, true, paths, media);
    }
    // Only these two steps record the save as committed. A step this adapter
    // does not know, from a core of another build, writes nothing and is
    // refused: it never passes for a save whose files were written
    // (SPEC_CLIPPER.md, К4).
    if (action !== "persist_receipt" && action !== "return_committed") {
      throw error("core_step_unknown", "This version of the Mine extension cannot finish the save. Reload the extension, then save again.");
    }
    /** @type {StandaloneReceipt} */
    const receipt = { id: record.id, binding: record.binding, fingerprint: record.fingerprint,
      phase: "committed", slug: record.slug, frontmatter_type: record.frontmatter_type, kind: record.kind,
      ...(typeof record.tag === "string" ? { tag: record.tag } : {}),
      ...(record.remote_media ? { remote_media: record.remote_media } : {}),
      ...(record.media_reasons?.length ? { media_reasons: record.media_reasons } : {}),
      ...(record.warning ? { warning: record.warning } : {}) };
    await store.put("operations", record.id, receipt);
    await forgetPageFiles(record.uploads ?? [], store);
    return result(receipt);
  }
  /**
   * @param {StandaloneJournalEntry} record
   * @param {StandaloneOptions} [options]
   */
  async function bindingFor(record, options) {
    if (options?.directory) {
      // A given folder always makes a binding.
      const binding = await selectedBinding(options);
      return binding?.id === record.binding ? binding : null;
    }
    return readBinding(storage(options), record.binding);
  }
  /** @param {StandaloneSaveRequest} request */
  function semanticRequest(request) {
    const value = { ...request };
    for (const key of ["operation_id", "operation_mode", "mode", "binding_id", "executor_id", "vault_path"]) delete value[key];
    return value;
  }
  /**
   * @param {StandaloneSaveRequest} request
   * @param {StandaloneOptions | undefined} options
   * @param {"capture" | "collection"} [kind]
   * @returns {Promise<StandaloneSaveReply>}
   */
  async function save(request, options, kind = "capture") {
    const id = request.operation_id || newId();
    const store = storage(options);
    /** @type {StandaloneJournalEntry | undefined} */
    let record;
    let fresh = false;
    /** @type {string | undefined} */
    let fingerprint;
    /** Every kept file this operation may need; they all go when it ends. */
    const uploads = uploadsOf(request);
    try {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw error("invalid_request", "Invalid operation identity");
      if (request.executor_id && request.executor_id !== "browser") throw error("binding_mismatch", "Save belongs to another executor");
      fingerprint = await core({ op: "fingerprint", value: JSON.stringify({ kind, request: semanticRequest(request) }) });
      record = await readOperation(store, id);
      if (record) {
        // An entry an earlier build wrote holds the fingerprint of the same
        // request in the names of save protocol 1 (ЭН5.3).
        const same = record.fingerprint === fingerprint || record.fingerprint === await core({ op: "fingerprint",
          value: JSON.stringify({ kind, request: semanticRequest(root.MineLegacyNames.toSaveProtocol1(request)) }) });
        if (!same) throw error("operation_conflict", "Operation identity belongs to another payload");
        if (request.binding_id && record.binding !== request.binding_id) throw error("binding_mismatch", "Operation belongs to another folder");
        if (record.phase === "committed") return result(record);
        if (record.phase === "rejected") return record.response;
        const binding = await bindingFor(record, options);
        if (!binding) return unknown(id);
        return await advance(record, binding, store, options, true);
      }
      if ((request.operation_mode ?? request.mode) === "resume") return unknown(id);
      if (request.operation_mode && request.operation_mode !== "start") throw error("invalid_request", "Invalid operation mode");
      fresh = true;
      const binding = await selectedBinding(options);
      if (!binding) throw error("folder_required", "Choose a folder in the Mine extension window");
      if (request.binding_id && request.binding_id !== binding.id) throw error("binding_mismatch", "The selected folder changed before this save began");
      await requirePermission(binding.handle);
      const { layout, newSpace } = await resolveLayout(binding.handle);
      if (kind === "capture") {
        // A clip joins only collections that have a page: one without
        // refuses the save before any effect (К7).
        const tags = request.tags ?? [];
        await core({ op: "collection_pages", selected: tags,
          with_pages: await collectionsWithPages(binding.handle, layout, tags) });
      }
      const namingLayout = kind === "collection" ? { ...layout, elements: layout.collections } : layout;
      const paths = await existingPaths(binding.handle);
      const named = await core({ op: "name", title: request.title ?? null, url: request.url ?? null,
        layout: namingLayout, existing: paths });
      /** The folder's paths and every file this save names: the links are shortened against them. */
      const planned = [...paths];
      const obtained = pageFilesOf(request, store);
      /** @type {StandaloneFileRecord | null} */
      let elementFile = null;
      /** @type {string | null} */
      let warning = null;
      /** @type {"file" | "thumbnail"} */
      let elementRole = "file";
      if (kind === "capture") {
        const atHand = request.screenshot_data_url || (request.image_url?.startsWith("data:") ? request.image_url : null);
        if (atHand) {
          const blob = await bytesAtHand(atHand, options);
          const extension = await mediaExtension(blob);
          const kept = await keepPageFile(blob, "data:", store);
          uploads.push(kept.id);
          const path = await namedInMedia(named.name, extension, layout, planned);
          elementFile = { path, hash: kept.hash, size: kept.size, upload_id: kept.id };
        } else if (request.image_url) {
          // The cover of a YouTube page is taken at the size every video has
          // when the largest one gave no file (SPEC_NOTE_BODY_CONTENT.md, МТ11.6).
          // The plan of the core names the stand-in, as it did for the collection.
          const imageUrl = request.image_url;
          const plan = await core({ op: "page_file_plan", document_url: request.url ?? "", body: null, image_url: imageUrl, video_posters: null });
          const standIns = plan.files.flatMap(planned => planned.fallback_of === imageUrl ? [planned.url] : []);
          const { file, reason } = await obtained.first([imageUrl, ...standIns]);
          if (file) {
            const path = await namedInMedia(named.name, file.extension, layout, planned);
            elementRole = await core({ op: "element_picture_role", frontmatter_type: request.frontmatter_type ?? "", extension: file.extension });
            elementFile = { path, hash: file.hash, size: file.size, upload_id: file.upload_id };
          } else {
            warning = reason ?? null;
          }
        }
      }
      const localized = kind === "capture"
        ? await localizedBody(request, named.name, layout, planned, obtained)
        : { body: request.body ?? "", files: [], remote: [], reasons: [], unresolvedVideos: [] };
      const { files, remote, reasons } = localized;
      /** @type {StandaloneFileRecord | null} */
      let posterFile = null;
      // A video too large to store leaves the note on someone else's server; its
      // poster gives the feed a real element. A poster that cannot be saved is named
      // with the video (SPEC_DEEP_AUDIT.md, Н10).
      if (!(elementFile && elementRole === "thumbnail") && localized.unresolvedVideos.length > 0) {
        const poster = request.video_posters?.find(entry => localized.unresolvedVideos.includes(entry.video_url));
        if (poster) {
          const { file, reason } = await obtained.of(poster.poster_url);
          const path = file ? await namedOrLink(`${named.name} (poster)`, file.extension, layout, planned) : null;
          if (file && path) {
            posterFile = { path, hash: file.hash, size: file.size, upload_id: file.upload_id };
          } else {
            remote.push({ url: poster.poster_url, kind: "poster", reason: file ? "name" : "download_failed" });
            if (reason) reasons.push({ url: poster.poster_url, reason });
          }
        }
      }
      // The covers of the YouTube videos the text shows, by the list, the
      // names and the addresses of the core, the same the helper follows
      // (`save_video_covers`; SPEC_NOTE_BODY_CONTENT.md, МТ11.5, МТ11.6). A
      // cover that was not saved leaves its video without an entry and is
      // named in the answer; the Save goes on.
      /** @type {StandaloneFileRecord[]} */
      const coverFiles = [];
      if (kind === "capture") {
        const covers = await core({ op: "video_covers", body: localized.body, url: request.url ?? null, name: named.name });
        for (const cover of covers) {
          const namedBy = cover.addresses[cover.addresses.length - 1] ?? "";
          const { file, reason } = await obtained.first(cover.addresses);
          const path = file ? await namedOrLink(cover.file_stem, file.extension, layout, planned) : null;
          if (file && path) {
            coverFiles.push({ path, hash: file.hash, size: file.size, upload_id: file.upload_id });
          } else {
            remote.push({ url: namedBy, kind: "poster", reason: file ? "name" : "download_failed" });
            if (reason) reasons.push({ url: namedBy, reason });
          }
        }
      }
      // An element that needs its file and did not get it says why (Б3).
      if (request.frontmatter_type === "image" && !elementFile && !posterFile && warning) throw error("download_failed", warning);
      if (elementFile) files.push(elementFile);
      if (posterFile) files.push(posterFile);
      files.push(...coverFiles);
      const linkTo = async (/** @type {StandaloneFileRecord | null} */ target) => target
        ? (await core({ op: "shortest_link", target: target.path, paths: planned, omit_md_ext: false })).target : null;
      /** @type {string[]} */
      const videoCovers = [];
      for (const cover of coverFiles) {
        const link = await linkTo(cover);
        if (link) videoCovers.push(link);
      }
      const file = await linkTo(elementRole === "file" ? elementFile : null);
      const thumbnail = await linkTo(elementRole === "thumbnail" ? elementFile : posterFile);
      // A new collection page carries no position: the order file does not
      // know it, so the core's order puts it first (SPEC_COLLECTION_ORDER.md, КП5).
      const document = kind === "collection"
        ? await core({ op: "collection", slug: named.slug, saved_at: request.saved_at ?? now() })
        // A capture without a frontmatter type is refused here by the core, its
        // request lacking a required field, before anything is recorded.
        : await core({ op: "capture", request: { slug: named.slug, frontmatter_type: /** @type {string} */ (request.frontmatter_type),
          title: request.title ?? null, url: request.url ?? null, body: localized.body, file,
          thumbnail, video_covers: videoCovers, tags: request.tags ?? [], saved_at: request.saved_at ?? now(),
          author: request.author ?? null, description: request.description ?? null,
          width: request.width ?? null, height: request.height ?? null,
          selection: request.selection === true } });
      record = { id, binding: binding.id, fingerprint, kind, phase: "prepared", layout, newSpace,
        // A capture has a frontmatter type: the core refused it above otherwise.
        slug: named.slug, frontmatter_type: kind === "collection" ? "channel" : /** @type {string} */ (request.frontmatter_type),
        ...(kind === "collection" ? { tag: await collectionTag(named.slug, paths) } : {}),
        markdown: document.markdown, hash: await hash(document.markdown), files, uploads,
        ...(kind === "capture" ? { remote_media: remote } : {}),
        ...(reasons.length > 0 ? { media_reasons: reasons } : {}),
        ...(warning ? { warning } : {}) };
      await store.put("operations", id, record);
      await options?.afterPrepared?.(record);
      return await advance(record, binding, store, options, true, paths);
    } catch (failure) {
      if (fresh && !record) {
        // Acquisition/preflight failure before any source effect is terminal,
        // not unknown. Persist the rejection so a lost response can recover it.
        const response = { ...failed(id, failure), terminal_rejected: true };
        try {
          await store.put("operations", id, { id, binding: request.binding_id ?? "", fingerprint,
            phase: "rejected", response });
        } catch { /* this reply still proves this attempt performed no source effect */ }
        await forgetPageFiles(uploads, store);
        return response;
      }
      const code = fieldOf(failure, "code");
      const mismatch = typeof code === "string" && ["operation_conflict", "binding_mismatch"].includes(code);
      return failed(id, failure, !mismatch && record && record.phase !== "prepared" ? "unknown" : "not_committed");
    }
  }
  /**
   * @param {StandaloneSaveRequest} request
   * @param {StandaloneOptions} [options]
   * @returns {Promise<StandaloneSaveReply>}
   */
  const saveStandaloneElement = (request, options) => {
    const rejection = root.MineSaveProtocol.validate(request);
    return rejection ? Promise.resolve(rejection) : serialized(() => save(request, options));
  };
  // The folder named at the action receives the collection; a folder chosen
  // since then refuses it (SPEC_AUDIT_FIXES.md, Ф6).
  /**
   * @param {string} tag
   * @param {string | null} bindingId
   * @param {StandaloneOptions} [options]
   */
  const createStandaloneChannel = (tag, bindingId, options) => serialized(() => save(
    { title: tag, operation_id: newId(), ...(bindingId ? { binding_id: bindingId } : {}) }, options, "collection"));
  /**
   * @param {string} id
   * @param {string} bindingId
   * @param {StandaloneOptions} [options]
   * @returns {Promise<StandaloneSaveReply>}
   */
  async function lookupOperation(id, bindingId, options) {
    return serialized(async () => {
      try {
        const store = storage(options);
        const record = await readOperation(store, id);
        if (!record) return unknown(id);
        if (record.binding !== bindingId) return failed(id, error("binding_mismatch", "Operation belongs to another folder"));
        if (record.phase === "committed") return result(record);
        if (record.phase === "rejected") return record.response;
        const binding = await bindingFor(record, options);
        if (!binding) return unknown(id);
        return await advance(record, binding, store, options, false);
      } catch (failure) { return failed(id, failure, "unknown"); }
    });
  }
  /**
   * @param {StandaloneOptions} [options]
   * @returns {Promise<StandaloneStatusReply>}
   */
  async function getStandaloneStatus(options) {
    try {
      const binding = await selectedBinding(options);
      if (!binding) return { configured: false, capabilities };
      return { configured: true, bindingId: binding.id, folderName: binding.handle.name,
        permission: await binding.handle.queryPermission({ mode: "readwrite" }), capabilities };
    } catch (failure) { return { configured: false, capabilities, error: String(fieldOf(failure, "message") ?? failure) }; }
  }
  // What the collection list learned of each note of a folder, by its path,
  // with the modification time and size the note had: the next list reads
  // again only the notes that changed (SPEC_DEEP_AUDIT.md, Е3.10). Derived
  // data in a database of its own, beside the folder handles; losing it
  // costs one full read.
  /** @returns {Promise<IDBDatabase>} */
  function openNotesDb() {
    return new Promise((resolve, reject) => {
      const request = root.indexedDB.open("mine-standalone-notes", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("folders")) request.result.createObjectStore("folders");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  /**
   * @template T
   * @param {IDBTransactionMode} mode
   * @param {(folders: IDBObjectStore) => IDBRequest<T>} run
   * @returns {Promise<T>}
   */
  async function notesTransaction(mode, run) {
    const db = await openNotesDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["folders"], mode);
      const request = run(tx.objectStore("folders"));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }
  /** @type {NotesStore} */
  const notesPersisted = {
    get: (_store, key) => notesTransaction("readonly", folders => folders.get(key)),
    put: (_store, key, value) => notesTransaction("readwrite", folders => folders.put(value, key)),
  };
  /** @param {StandaloneOptions | undefined} options @returns {NotesStore | null} */
  const notesStorage = options => options?.store ?? (root.indexedDB ? notesPersisted : null);
  /**
   * @param {string} bindingId
   * @param {StandaloneOptions | undefined} options
   * @returns {Promise<Record<string, NoteStamp>>}
   */
  async function knownNotes(bindingId, options) {
    try {
      const known = await notesStorage(options)?.get("notes", bindingId);
      // The cache holds only what rememberNotes put there.
      return known && typeof known === "object" ? /** @type {Record<string, NoteStamp>} */ (known) : {};
    } catch (failure) {
      console.warn("[Mine] collection list reads every note:", String(fieldOf(failure, "message") ?? failure));
      return {};
    }
  }
  /**
   * @param {string} bindingId
   * @param {Record<string, NoteStamp>} notes
   * @param {StandaloneOptions | undefined} options
   */
  async function rememberNotes(bindingId, notes, options) {
    try { await notesStorage(options)?.put("notes", bindingId, notes); }
    catch (failure) { console.warn("[Mine] collection list could not keep what it read:", String(fieldOf(failure, "message") ?? failure)); }
  }
  // The collection pages of the folder, with the `position` and `saved_at`
  // the order of collections reads, and each element's `Mine Collections`, read
  // through the notes cache.
  /**
   * @param {Binding} binding
   * @param {StandaloneOptions | undefined} options
   */
  async function readNotes(binding, options) {
    /** @type {CollectionPage[]} */
    const pages = [];
    /** @type {string[][]} */
    const memberships = [];
    const known = await knownNotes(binding.id, options);
    /** @type {Record<string, NoteStamp>} */
    const seen = {};
    /**
     * @param {FileSystemDirectoryHandle} handle
     * @param {string} [prefix]
     */
    async function scan(handle, prefix = "") {
      for await (const [name, entry] of handle.entries()) {
        if (name.startsWith(".")) continue;
        if (entry.kind === "directory") { await scan(await handle.getDirectoryHandle(name), join(prefix, name)); continue; }
        if (!name.endsWith(".md")) continue;
        const slug = join(prefix, name.slice(0, -3));
        const file = await (await handle.getFileHandle(name)).getFile();
        const stamped = typeof file.lastModified === "number";
        const previous = known[slug];
        /** @type {NoteFacts | null} */
        let note;
        // Facts kept by a build that did not read `saved_at` are read again.
        if (stamped && previous && previous.lastModified === file.lastModified && previous.size === file.size
          && (previous.note === null || "saved_at" in previous.note)) {
          note = previous.note;
        } else {
          note = null;
          try {
            const inspected = await core({ op: "inspect", slug, markdown: await file.text() });
            note = { collection: Boolean(inspected.collection), position: inspected.position ?? null,
              saved_at: inspected.saved_at ?? null,
              collections: Array.isArray(inspected.collections) ? inspected.collections : [] };
          } catch (failure) { if (fieldOf(failure, "code") !== "invalid_request") throw failure; }
        }
        if (stamped) seen[slug] = { lastModified: file.lastModified, size: file.size, note };
        if (note?.collection) pages.push({ slug, position: note.position, saved_at: note.saved_at });
        else if (note?.collections.length) memberships.push(note.collections);
      }
    }
    await scan(binding.handle);
    await rememberNotes(binding.id, seen, options);
    return { pages, memberships };
  }
  /**
   * The text of the order file, `null` without it or without `.mine/`. The
   * core reads an unusable text as no file (SPEC_COLLECTION_ORDER.md, КП3, КП14).
   * @param {FileSystemDirectoryHandle} handle
   * @returns {Promise<string | null>}
   */
  async function collectionOrderText(handle) {
    try { return await (await (await fileAt(handle, COLLECTION_ORDER_FILE)).getFile()).text(); }
    catch (failure) {
      if (missing(failure)) return null;
      throw failure;
    }
  }
  /**
   * @param {StandaloneOptions} [options]
   * @returns {Promise<StandaloneChannelsReply>}
   */
  async function listStandaloneChannels(options) {
    try {
      const binding = await selectedBinding(options);
      if (!binding) throw error("folder_required", "Choose a folder first");
      await requirePermission(binding.handle);
      // The same list the app shows: collection pages in the order of the
      // space's order file and how many elements each holds
      // (SPEC_COLLECTION_ORDER.md, КП4). A collection exists only as its
      // page: a name elements link without one is not listed
      // (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1 and К9).
      const { pages, memberships } = await readNotes(binding, options);
      const order = await collectionOrderText(binding.handle);
      const channels = await core({ op: "collections", pages, memberships, order });
      return { ok: true, channels };
    } catch (failure) { return failed(undefined, failure); }
  }
  root.MineStandaloneVault = { storeDirectoryHandle, loadDirectoryHandle, clearDirectoryHandle,
    resolveLayout, existingStems, getStandaloneStatus, saveStandaloneElement, lookupOperation,
    createStandaloneChannel, listStandaloneChannels, collectPageFiles, discardPageFiles, sweepPageFiles };
})(globalThis);
