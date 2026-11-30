// Pure X response normalization and author-chain selection. Shared by both worlds.
(function (root) {
  "use strict";
  /** @typedef {import("./xThread.types").XPostContent} XPostContent */
  /** @typedef {import("./xThread.types").XPostMedia} XPostMedia */
  /** @typedef {import("./xThread.types").XThreadPost} XThreadPost */
  /** @typedef {import("./xThread.types").XThreadCursor} XThreadCursor */
  /** @typedef {import("./xThread.types").XThreadModule} XThreadModule */
  /** @typedef {import("./xThread.types").XThreadPageData} XThreadPageData */
  // X's answers are read as they come: each level is checked before it is
  // used, and a value of another shape reads as absent.
  /**
   * `value` when it is an object whose fields can be read, else `null`. Any
   * object can be read field by field; each field is still `unknown`.
   * @param {unknown} value
   * @returns {Record<string, unknown> | null}
   */
  const record = value => value !== null && typeof value === "object" ? /** @type {Record<string, unknown>} */ (value) : null;
  /**
   * The value at `keys` below `value`, read through objects only.
   * @param {unknown} value
   * @param {...string} keys
   * @returns {unknown}
   */
  function field(value, ...keys) {
    let current = value;
    for (const key of keys) current = record(current)?.[key];
    return current;
  }
  /**
   * @param {unknown} value
   * @returns {unknown[]}
   */
  const list = value => Array.isArray(value) ? value : [];
  /**
   * @param {unknown} value
   * @returns {string}
   */
  const str = value => typeof value === "string" ? value : "";
  /**
   * @param {unknown} value
   * @returns {string | null}
   */
  const id = value => typeof value === "string" && /^\d+$/.test(value) ? value : null;
  /**
   * @param {unknown} value
   * @returns {string | null}
   */
  const https = value => {
    if (typeof value !== "string") return null;
    try { const u = new URL(value); return u.protocol === "https:" ? u.href : null; }
    catch { return null; }
  };
  // X escapes `&`, `<` and `>` in the legacy text of a post, GraphQL and the
  // syndication service alike; the text of a long post (`note_tweet`) comes
  // unescaped (live answers of 13.10.2026, xPost.live.test.json). One
  // pass, so an escaped `&lt;` the author typed stays `&lt;`.
  const ENTITIES = { amp: "&", lt: "<", gt: ">" };
  /** @param {string} value */
  const unescapeText = value => value.replace(/&(amp|lt|gt);/g,
    // The pattern captures only the names ENTITIES holds.
    /** @param {string} _ @param {keyof typeof ENTITIES} name */ (_, name) => ENTITIES[name]);
  // The part of the legacy text X shows: the mentions a reply starts with
  // and a trailing media link fall outside `display_text_range`. GraphQL
  // counts it in code points, the syndication service in UTF-16 units, both
  // over the escaped text.
  /**
   * @param {unknown} text
   * @param {unknown} range
   * @param {"utf16" | "codepoints"} units
   */
  function shownText(text, range, units) {
    const value = String(text || "");
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) return unescapeText(value);
    // Checked above: two integers.
    const [start, end] = /** @type {[number, number]} */ (range);
    const shown = units === "utf16" ? value.slice(start, end) : Array.from(value).slice(start, end).join("");
    return unescapeText(shown);
  }
  /// The text a syndication answer of a post (or of its quote) shows.
  /** @param {{ text?: unknown; display_text_range?: unknown } | null | undefined} data */
  const syndicationText = data => shownText(data?.text, data?.display_text_range, "utf16");
  // The hosts of X whose `/<handle>/status/<id>` address is a post: one rule
  // for every check, a host that merely ends in "x.com" is not X.
  const X_HOSTS = new Set(["x.com", "www.x.com", "pro.x.com", "twitter.com", "www.twitter.com"]);
  /// The address `value` parsed, when it is a page of X.
  /** @param {unknown} value */
  function xPage(value) {
    let url;
    try { url = new URL(String(value ?? "")); } catch { return null; }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return X_HOSTS.has(url.hostname.toLowerCase()) ? url : null;
  }
  /// Whether `value` is a page of X, any page.
  /** @param {unknown} value */
  const isXPage = value => xPage(value) !== null;
  /// The post an address of X names, `{ handle, id }`, or `null`.
  /**
   * @param {unknown} value
   * @returns {{ handle: string; id: string } | null}
   */
  function postAddress(value) {
    const url = xPage(value);
    const match = url?.pathname.match(/^\/([^/]+)\/status\/(\d+)(?:\/|$)/);
    if (!match) return null;
    // Both groups of the pattern are required, so a match has them.
    const [, handle, postId] = /** @type {[string, string, string]} */ (match);
    return { handle, id: postId };
  }
  // How many characters of a post's text name it.
  const POST_NAME_LENGTH = 80;
  /// The name of an X post, for the post itself and for a picture saved
  /// out of it: the start of its text on one line, `@handle` for a post
  /// without text (SPEC_CLIPPER.md, «Имя картинки из поста X»).
  /**
   * @param {string | null | undefined} text
   * @param {string} handle screen name, with or without `@`
   */
  function postName(text, handle) {
    return String(text ?? "").replace(/\n/g, " ").trim().slice(0, POST_NAME_LENGTH) || `@${String(handle).replace(/^@/, "")}`;
  }
  /**
   * @param {unknown} result
   * @param {number} [quoteDepth]
   * @returns {XThreadPost | null}
   */
  function post(result, quoteDepth = 0) {
    const t = record(field(result, "tweet") || result);
    // The X web app of 19.11.2026 answers with `details` in place of the
    // text fields of `legacy` (SPEC_X_THREADS.md, «Новая версия
    // веб-приложения X»); an answer of the earlier app has no `details`.
    if (t && record(t.details)) return webPost(t, quoteDepth);
    const l = record(t?.legacy);
    const user = record(field(t, "core", "user_results", "result"));
    const postId = id(t?.rest_id || l?.id_str);
    const authorId = id(user?.rest_id);
    if (!t || !l || !user || !postId || !authorId) return null;
    const note = record(field(t, "note_tweet", "note_tweet_results", "result"));
    let text = str(note?.text) || shownText(l.full_text, l.display_text_range, "codepoints");
    const entities = record(note?.entity_set || l.entities);
    for (const link of list(entities?.urls)) {
      const shortUrl = str(field(link, "url")), expandedUrl = str(field(link, "expanded_url"));
      if (shortUrl && expandedUrl) text = text.split(shortUrl).join(expandedUrl);
    }
    /** @type {XPostMedia[]} */
    const media = [];
    let incomplete = !!l.truncated && !note?.text;
    let hasVideo = false;
    for (const m of list(field(l, "extended_entities", "media") || field(l, "entities", "media"))) {
      const type = field(m, "type");
      const isVideo = type === "video" || type === "animated_gif";
      hasVideo ||= isVideo;
      const variants = list(field(m, "video_info", "variants")).filter(v => field(v, "content_type") === "video/mp4" && https(field(v, "url")));
      variants.sort((a, b) => (Number(field(b, "bitrate")) || 0) - (Number(field(a, "bitrate")) || 0));
      const url = https(isVideo ? field(variants[0], "url") : field(m, "media_url_https"));
      if (!url) incomplete = true;
      else if (!media.some(existing => existing.url === url)) media.push({ url, kind: isVideo ? "video" : "image", poster: https(field(m, "media_url_https")) });
      const mediaLink = str(field(m, "url"));
      if (mediaLink) text = text.split(mediaLink).join("");
    }
    const quoted = field(t, "quoted_status_result", "result");
    const quote = quoteDepth === 0 && quoted ? post(quoted, 1) : null;
    if (quoted && !quote || quote?.incomplete) incomplete = true;
    // The quote block names and links the quoted post; a trailing permalink
    // to it in the parent text would only repeat that link.
    if (quote) text = text.replace(new RegExp(`\\s*https?://(?:www\\.|mobile\\.)?(?:x|twitter)\\.com/[^/\\s]+/status/${quote.id}(?:[/?#]\\S*)?\\s*$`, "i"), "");
    const declaredMedia = field(l, "extended_entities", "media");
    const mediaComplete = Array.isArray(declaredMedia) && media.length === declaredMedia.length;
    return { id: postId, authorId,
      handle: str(field(user, "core", "screen_name")) || str(field(user, "legacy", "screen_name")),
      name: str(field(user, "core", "name")) || str(field(user, "legacy", "name")),
      parentId: id(l.in_reply_to_status_id_str), text: text.trim(), media, quote, incomplete, hasVideo, mediaComplete };
  }
  // The code points of `text` from `start` to `end`: X counts `indices` and
  // `display_text_range` of the web app in code points (an emoji post of
  // 19.11.2026: [0,14] over 14 code points and 23 UTF-16 units).
  /**
   * @param {string} text
   * @param {unknown} range
   */
  function codePointSlice(text, range) {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) return "";
    const [start, end] = /** @type {[number, number]} */ (range);
    return Array.from(text).slice(start, end).join("");
  }
  /**
   * One post of an answer of the X web app: its text in `details` and
   * `note_tweet`, links in `url_entities`, media in `media_entities2`, parent
   * in `reply_to_results`, quote in `quoted_tweet_results`. The same post the
   * earlier answers give (SPEC_X_THREADS.md, «Новая версия веб-приложения X»).
   * @param {Record<string, unknown>} t
   * @param {number} quoteDepth
   * @returns {XThreadPost | null}
   */
  function webPost(t, quoteDepth) {
    const details = record(t.details);
    const user = record(field(t, "core", "user_results", "result"));
    const postId = id(t.rest_id);
    const authorId = id(user?.rest_id);
    if (!details || !user || !postId || !authorId) return null;
    const fullText = str(details.full_text);
    const note = record(field(t, "note_tweet", "note_tweet_results", "result"));
    let text = str(note?.text) || shownText(fullText, details.display_text_range, "codepoints");
    const links = note ? list(field(note, "entity_set", "urls")) : list(t.url_entities);
    for (const link of links) {
      const shortUrl = str(field(link, "url")), expandedUrl = str(field(link, "expanded_url"));
      if (shortUrl && expandedUrl) text = text.split(shortUrl).join(expandedUrl);
    }
    /** @type {XPostMedia[]} */
    const media = [];
    const declaredMedia = list(t.media_entities2);
    let incomplete = Boolean(record(t.note_tweet)) && !note?.text;
    let hasVideo = false;
    for (const m of declaredMedia) {
      const type = field(m, "type");
      const isVideo = type === "video" || type === "animated_gif";
      hasVideo ||= isVideo;
      const variants = list(field(m, "video_info", "variants")).filter(v => field(v, "content_type") === "video/mp4" && https(field(v, "url")));
      variants.sort((a, b) => (Number(field(b, "bitrate")) || 0) - (Number(field(a, "bitrate")) || 0));
      const url = https(isVideo ? field(variants[0], "url") : field(m, "media_url_https"));
      if (!url) incomplete = true;
      else if (!media.some(existing => existing.url === url)) media.push({ url, kind: isVideo ? "video" : "image", poster: https(field(m, "media_url_https")) });
      // The web app names no short link of a medium; its place in the full
      // text does. A long post repeats that link in its note.
      const mediaLink = codePointSlice(fullText, field(m, "indices"));
      if (/^https:\/\/t\.co\/\w+$/.test(mediaLink)) text = text.split(mediaLink).join("");
    }
    const quoted = field(t, "quoted_tweet_results", "result");
    const quote = quoteDepth === 0 && quoted ? post(quoted, 1) : null;
    if (quoted && !quote || quote?.incomplete) incomplete = true;
    if (quote) text = text.replace(new RegExp(`\\s*https?://(?:www\\.|mobile\\.)?(?:x|twitter)\\.com/[^/\\s]+/status/${quote.id}(?:[/?#]\\S*)?\\s*$`, "i"), "");
    return { id: postId, authorId,
      handle: str(field(user, "core", "screen_name")) || str(field(user, "legacy", "screen_name")),
      name: str(field(user, "core", "name")) || str(field(user, "legacy", "name")),
      parentId: id(field(t, "reply_to_results", "rest_id")), text: text.trim(), media, quote, incomplete, hasVideo,
      mediaComplete: media.length === declaredMedia.length };
  }
  // A feed shows a repost as the post it reposts: that post, under its own ID,
  // is what the feed cell and its timestamp link stand for.
  /** @param {unknown} result */
  function feedPost(result) {
    const t = field(result, "tweet") || result;
    const original = field(t, "legacy", "retweeted_status_result", "result") || field(t, "retweeted_status_result", "result")
      || field(t, "legacy", "retweeted_status_results", "result");
    return post(original || result);
  }
  /**
   * @param {unknown} data
   * @returns {XThreadPageData}
   */
  function page(data) {
    const instructions = field(data, "data", "threaded_conversation_with_injections_v2", "instructions");
    if (!Array.isArray(instructions) || field(data, "errors", "length")) throw new Error("X did not return a readable conversation.");
    return walk(instructions, { normalize: post, promoted: false });
  }
  // Every `instructions` list of a feed response: its place above them differs
  // per operation (list, home, profile, search, X Pro column).
  /**
   * @param {unknown} value
   * @param {number} depth
   * @param {unknown[][]} out
   * @returns {unknown[][]}
   */
  function instructionLists(value, depth, out) {
    const object = record(value);
    if (!object || Array.isArray(object) || depth > 8) return out;
    if (Array.isArray(object.instructions)) out.push(object.instructions);
    for (const key of Object.keys(object)) if (key !== "instructions") instructionLists(object[key], depth + 1, out);
    return out;
  }
  // The posts of a feed response (SPEC_CLIPPER.md, «Кнопка Mine в ленте X»,
  // rule 6). A shape it does not know gives no posts, never an error.
  /** @param {unknown} data */
  function feed(data) {
    const posts = instructionLists(field(data, "data"), 0, []).flatMap(list => walk(list, { normalize: feedPost, promoted: true }).posts);
    // The web app asks for one post by its ID (`TweetResultByRestId`), and
    // its post page carries that answer beside the conversation.
    const single = field(data, "data", "tweet_result_by_rest_id", "result");
    const one = single ? feedPost(single) : null;
    return one ? [...posts, one] : posts;
  }
  /** @type {ReadonlyArray<XThreadCursor["direction"]>} */
  const CURSOR_DIRECTIONS = ["Bottom", "ShowMore", "Top", "ShowMoreThreads"];
  /**
   * @param {unknown} value
   * @returns {value is XThreadCursor["direction"]}
   */
  const isCursorDirection = value => CURSOR_DIRECTIONS.some(direction => direction === value);
  /**
   * @param {readonly unknown[]} instructions
   * @param {{ normalize: (result: unknown) => XThreadPost | null, promoted: boolean }} options
   * @returns {XThreadPageData}
   */
  function walk(instructions, { normalize, promoted }) {
    /** @type {XThreadPost[]} */
    const posts = [];
    /** @type {XThreadCursor[]} */
    const cursors = [];
    /** @type {XThreadModule[]} */
    const modules = [];
    let unavailable = false;
    /**
     * @param {unknown} value
     * @param {XThreadModule | null} [scope]
     */
    function item(value, scope = null) {
      const content = record(value);
      if (!content) return;
      const type = content.__typename || content.itemType || content.entryType;
      if (type === "TimelineTimelineCursor" || type === "TimelineCursor") {
        const direction = content.cursorType ?? content.cursor_type;
        if (isCursorDirection(direction) && typeof content.value === "string") {
          cursors.push({ value: content.value, direction, moduleId: scope?.id || null });
        }
      } else if (type === "TimelineTweet" && (promoted || !(content.promotedMetadata || content.promoted_metadata))) {
        const normalized = normalize(field(content, "tweet_results", "result"));
        if (normalized) { posts.push(normalized); scope?.postIds.push(normalized.id); }
        else if (scope) scope.unavailable = true;
        else unavailable = true;
      } else if (content.itemContent) item(content.itemContent, scope);
      // The web app nests an entry's item as `content` and a module's as `item.content`.
      else if (record(content.content)) item(content.content, scope);
      else if (content.item) item(content.item, scope);
      else if (Array.isArray(content.items)) content.items.forEach(/** @param {unknown} value */ value => item(value, scope));
    }
    /** @param {unknown} e */
    function entry(e) {
      const content = field(e, "content");
      if (Array.isArray(field(content, "items"))) {
        const scope = { id: str(field(e, "entryId")) || str(field(e, "entry_id")) || `anonymous-${modules.length}`, postIds: [], unavailable: false };
        modules.push(scope);
        item(content, scope);
      } else item(content);
    }
    for (const instruction of instructions) {
      const type = field(instruction, "type") || field(instruction, "__typename");
      if (type === "TimelineAddEntries") for (const e of list(field(instruction, "entries"))) entry(e);
      else if (type === "TimelineAddToModule") {
        const scope = { id: str(field(instruction, "moduleEntryId")) || str(field(instruction, "module_entry_id")) || `anonymous-${modules.length}`, postIds: [], unavailable: false };
        modules.push(scope);
        for (const e of list(field(instruction, "moduleItems") ?? field(instruction, "module_items"))) item(e, scope);
      } else if ((type === "TimelineReplaceEntry" || type === "TimelinePinEntry") && field(instruction, "entry")) entry(field(instruction, "entry"));
    }
    return { posts, cursors, modules, unavailable };
  }
  // Global Bottom/ShowMore paginate the discussion, not the author chain.
  // Module continuations keep their ownership through normalization and appends.
  /**
   * @param {readonly XThreadPageData[]} pages
   * @param {string} targetId
   */
  function continuations(pages, targetId) {
    const allPosts = pages.flatMap(p => p.posts);
    const selected = select(allPosts, targetId);
    const selectedIds = new Set(selected.posts.map(p => p.id));
    const selectedModules = new Set(pages.flatMap(p => p.modules || [])
      .filter(m => m.postIds.some(value => selectedIds.has(value))).map(m => m.id));
    const missingAncestor = selected.posts.some(p => p.parentId && !allPosts.some(a => a.id === p.parentId));
    const cursors = pages.flatMap(p => p.cursors).filter(c => c.moduleId
      ? selectedModules.has(c.moduleId)
      : c.direction === "Top" && missingAncestor);
    const unavailable = pages.some(p => p.unavailable || (p.modules || []).some(m => selectedModules.has(m.id) && m.unavailable));
    return { cursors: [...new Map(cursors.map(c => [c.value, c])).values()], unavailable };
  }
  /**
   * @param {readonly XThreadPost[]} posts
   * @param {string} targetId
   * @returns {{ posts: XThreadPost[]; issues: string[] }}
   */
  function select(posts, targetId) {
    /** @type {Map<string, XThreadPost>} */
    const byId = new Map();
    /** @type {string[]} */
    const issues = [];
    for (const p of posts) {
      const previous = byId.get(p.id);
      if (previous && (previous.parentId !== p.parentId || previous.authorId !== p.authorId)) issues.push("Conflicting post relationships.");
      byId.set(p.id, p);
    }
    const target = byId.get(targetId);
    if (!target) return { posts: [], issues: ["The requested post was not found."] };
    let first = target;
    /** @type {Set<string>} */
    const visited = new Set();
    while (first.parentId) {
      if (visited.has(first.id)) { issues.push("Invalid reply cycle."); break; }
      visited.add(first.id);
      const parent = byId.get(first.parentId);
      if (!parent) { issues.push("An earlier post could not be loaded."); break; }
      if (parent.authorId !== target.authorId) break;
      first = parent;
    }
    /** @type {XThreadPost[]} */
    const selected = [];
    const queue = [first];
    /** @type {Set<string>} */
    const included = new Set();
    /** @param {XThreadPost} a @param {XThreadPost} b */
    const compare = (a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id);
    for (let p = queue.shift(); p; p = queue.shift()) {
      if (included.has(p.id)) continue;
      included.add(p.id); selected.push(p);
      const parentId = p.id;
      const children = [...byId.values()].filter(c => c.parentId === parentId && c.authorId === target.authorId);
      queue.push(...children); queue.sort(compare);
    }
    if (selected.some(p => p.incomplete)) issues.push("Some text or media could not be loaded.");
    return { posts: selected, issues: [...new Set(issues)] };
  }
  // Name, @handle and a link to the quoted post: the first line of its quote block
  // (SPEC_CLIPPER.md, «Пост с цитатой как в оригинале», rule 2).
  /** @param {XPostContent} q */
  function quoteAuthor(q) {
    const handle = q.handle && /^\w{1,15}$/.test(q.handle) ? q.handle : "";
    const name = String(q.name || "").replace(/\s+/g, " ").trim().replace(/[\\`*_[\]<>~]/g, "\\$&");
    // Only an underscore at the edge of a handle can open emphasis.
    const at = handle && `@${handle.replace(/^_+|_+$/g, edge => edge.replace(/_/g, "\\_"))}`;
    const url = id(q.id) && `https://x.com/${handle || "i"}/status/${q.id}`;
    const link = url ? `[${at || url.slice("https://".length)}](${url})` : at;
    return [name && `**${name}**`, link].filter(Boolean).join(" ");
  }
  // Each post: its text, then its own media in post order, then the quote as
  // one blockquote with its author, text and media. Parts are joined by `***`,
  // not `---`: three dashes at the top of a body read as front matter.
  /** @param {readonly XPostContent[]} posts */
  function compose(posts) {
    /**
     * @param {XPostContent} p
     * @param {boolean} [quoted]
     * @returns {string}
     */
    function body(p, quoted = false) {
      const parts = [quoted ? quoteAuthor(p) : "", p.text, ...p.media.map(m => `![](${m.url})`)].filter(Boolean);
      if (p.quote) parts.push(body(p.quote, true).split("\n").map(line => `> ${line}`).join("\n"));
      return parts.join("\n\n");
    }
    return posts.map(p => body(p)).filter(Boolean).join("\n\n***\n\n");
  }
  /// Whether `doc` is a page of the X web app of 19.11.2026: its `<html>`
  /// names the app's environment, or the page runs the app's script. A
  /// document of the earlier app has neither (SPEC_X_THREADS.md, «Новая
  /// версия веб-приложения X»). The attribute is there at document_start.
  /** @param {Document | null | undefined} doc */
  function isWebApp(doc) {
    if (!doc?.documentElement) return false;
    return doc.documentElement.hasAttribute("data-app-env")
      || Boolean(doc.querySelector?.('script[src*="abs.twimg.com/x-web/"]'));
  }
  // The JavaScript string escapes a stream of the page can hold.
  /** @type {Record<string, string>} */
  const SIMPLE_ESCAPES = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };
  /**
   * The JavaScript string literal opened by the `"` at `start` of `text`:
   * its value and the index after its closing quote, or `null`. Read by hand:
   * the page's own world may not evaluate code.
   * @param {string} text
   * @param {number} start
   * @returns {{ value: string, end: number } | null}
   */
  function stringLiteral(text, start) {
    if (text[start] !== '"') return null;
    let value = "";
    let index = start + 1;
    while (index < text.length) {
      const next = text.indexOf("\\", index);
      const quote = text.indexOf('"', index);
      if (quote < 0) return null;
      if (next < 0 || quote < next) return { value: value + text.slice(index, quote), end: quote + 1 };
      value += text.slice(index, next);
      const escape = text[next + 1];
      if (escape === undefined) return null;
      if (escape === "x") {
        const code = Number.parseInt(text.slice(next + 2, next + 4), 16);
        if (!/^[0-9a-f]{2}$/i.test(text.slice(next + 2, next + 4))) return null;
        value += String.fromCharCode(code);
        index = next + 4;
      } else if (escape === "u" && text[next + 2] === "{") {
        const close = text.indexOf("}", next + 3);
        const code = Number.parseInt(text.slice(next + 3, close), 16);
        if (close < 0 || !Number.isFinite(code) || code > 0x10ffff) return null;
        value += String.fromCodePoint(code);
        index = close + 1;
      } else if (escape === "u") {
        const digits = text.slice(next + 2, next + 6);
        if (!/^[0-9a-f]{4}$/i.test(digits)) return null;
        value += String.fromCharCode(Number.parseInt(digits, 16));
        index = next + 6;
      } else if (escape === "\r" || escape === "\n" || escape === " " || escape === " ") {
        // A line continuation adds nothing.
        index = next + (escape === "\r" && text[next + 2] === "\n" ? 3 : 2);
      } else {
        value += SIMPLE_ESCAPES[escape] ?? escape;
        index = next + 2;
      }
    }
    return null;
  }
  // What follows the key of one answer in the stream:
  // `,result:$R[51]={kind:"Result.Ok",value:"<JSON>"}`.
  const STREAM_RESULT = /\s*,\s*result\s*:\s*(?:\$R\[\d+\]\s*=\s*)?\{\s*kind\s*:\s*"Result\.Ok"\s*,\s*value\s*:\s*(?=")/y;
  /**
   * The GraphQL answers a page of the X web app carries in its document: the
   * stream of its inline scripts (`$R[n].next({kind:1,key:"<queryId>{<variables>}",
   * result:{kind:"Result.Ok",value:"<JSON>"}})`, TanStack Router, seroval).
   * `text` is the text of such scripts or of the whole document. An entry it
   * cannot read is skipped (SPEC_X_THREADS.md, «Новая версия веб-приложения X»).
   * @param {string} text
   * @returns {import("./xThread.types").XDocumentAnswer[]}
   */
  function documentStream(text) {
    /** @type {import("./xThread.types").XDocumentAnswer[]} */
    const answers = [];
    const source = String(text || "");
    const KEY = /key\s*:\s*(?=")/g;
    for (let match = KEY.exec(source); match; match = KEY.exec(source)) {
      const key = stringLiteral(source, KEY.lastIndex);
      if (!key) continue;
      STREAM_RESULT.lastIndex = key.end;
      if (!STREAM_RESULT.exec(source)) continue;
      const value = stringLiteral(source, STREAM_RESULT.lastIndex);
      if (!value) continue;
      KEY.lastIndex = value.end;
      const brace = key.value.indexOf("{");
      if (brace <= 0) continue;
      try {
        /** @type {unknown} */
        const variables = JSON.parse(key.value.slice(brace));
        /** @type {unknown} */
        const data = JSON.parse(value.value);
        const vars = record(variables);
        const answer = record(data);
        if (!vars || !answer) continue;
        answers.push({ queryId: key.value.slice(0, brace), variables: vars, data: answer });
      } catch { /* An answer that is not JSON is not one of X's. */ }
    }
    return answers;
  }
  root.MineXThread = { page, feed, post, select, compose, continuations, syndicationText, postAddress, postName, isXPage, isWebApp, documentStream };
})(globalThis);
