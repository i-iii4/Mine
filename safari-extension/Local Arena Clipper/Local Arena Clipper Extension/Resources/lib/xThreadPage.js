// Observe only X conversation and feed responses. Request credentials never leave this world.
(() => {
  "use strict";
  /** @typedef {import("./xThread.types").XThreadPost} XThreadPost */
  /** @typedef {import("./xThread.types").XThreadPageData} XThreadPageData */
  /**
   * A conversation request of the page, kept to load its continuations.
   * @typedef {object} ConversationRequest
   * @property {false} [feed]
   * @property {string} url
   * @property {string} target
   * @property {Record<string, unknown>} variables
   */
  /** @typedef {{ feed: true } | ConversationRequest} ObservedRequest */
  /** A conversation request of the page with the headers it went with. @typedef {{ info: ConversationRequest, headers: Headers }} RequestTemplate */
  /**
   * The query of the page the document's stream answered with a
   * conversation: its ID and variables, as the key of the answer names them.
   * @typedef {{ queryId: string, variables: Record<string, unknown> }} StreamQuery
   */
  /**
   * The pages of one conversation. `template` is the page's own request for
   * it, or `null` for a conversation the document's stream carried, which
   * the page never asked for over the network; `stream` is then the query
   * the stream answered.
   * @typedef {{ template: RequestTemplate | null, stream: StreamQuery | null, pages: XThreadPageData[] }} ConversationRecord
   */
  if (globalThis.MineXThreadPage || !globalThis.MineXThread) return;
  const originalFetch = window.fetch.bind(window);
  /** @type {Map<string, ConversationRecord>} */
  const records = new Map();
  const MAX_RECORDS = 8, MAX_PAGES = 20, MAX_POSTS = 1000, DEADLINE_MS = 15000;
  // Posts the feeds of this page showed, by post ID, for the Mine button of
  // each post (SPEC_CLIPPER.md, «Кнопка Mine в ленте X», rule 6).
  const MAX_KNOWN_POSTS = 500, KNOWN_POST_WAIT_MS = 500;
  const FEED_OPERATIONS = new Set(["ListLatestTweetsTimeline", "HomeTimeline", "HomeLatestTimeline",
    "UserTweets", "UserOriginalsTimeline", "SearchTimeline",
    "Bookmarks", "Likes", "UserVideoTimeline", "UserRepliesTimeline",
    // The X web app of 19.11.2026 (SPEC_X_THREADS.md, «Новая версия
    // веб-приложения X»): its feeds and its request for one post.
    "UserRepostsTimeline", "UserArticlesTweets", "HomeLatestTimelineQuery", "BookmarkTimeline", "likesQuery",
    "TweetResultByRestId"]);
  // The web app asks X's API on its own host, the earlier app on the page's.
  const WEB_APP_API = "https://api.x.com";
  // The headers of the latest request of the page to X's GraphQL API on that
  // host that X answered with success, of any operation, by fetch or XHR:
  // the session of the page, which its requests share. With the query the
  // document's stream names, they ask for the continuations of a
  // conversation the stream carried (checked on x.com 19.11.2026,
  // SPEC_X_THREADS.md, «Новая версия веб-приложения X»). Kept in this
  // world's memory only.
  /** @type {Headers | null} */
  let sessionHeaders = null;
  // What belongs to one request and not to the session: the type of a POST's
  // body and the transaction ID X computes for one path. A continuation is a
  // GET of another path; X answered it 200 without the ID (19.11.2026).
  const REQUEST_OWN_HEADERS = ["content-type", "x-client-transaction-id"];
  /** Collections waiting for the next session of the page. @type {Set<() => void>} */
  const sessionWaiters = new Set();
  // A collection waiting for the session ends when the page leaves its
  // address: at the page's next request, at `popstate`, or at the next look
  // at the address. The app moves by `history.pushState`, which fires no
  // event, so a waiting collection looks this often.
  const ADDRESS_LOOK_MS = 250;
  /** The waiting collections, each to look at the address. @type {Set<() => void>} */
  const addressWatchers = new Set();
  function lookAtAddress() {
    for (const look of [...addressWatchers]) look();
  }
  /** @type {Map<string, XThreadPost>} */
  const knownPosts = new Map();
  /** @type {Set<Promise<unknown>>} */
  const pending = new Set();
  /**
   * @param {RequestInfo | URL} input
   * @param {string} method
   * @returns {ObservedRequest | null}
   */
  function requestInfo(input, method) {
    try {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
      const operation = url.origin === location.origin && url.pathname.match(/^\/i\/api\/graphql\/[^/]+\/([A-Za-z]+)$/)?.[1]
        || url.origin === WEB_APP_API && url.pathname.match(/^\/graphql\/[^/]+\/([A-Za-z]+)$/)?.[1];
      if (!operation) return null;
      // A feed is only read: GET or POST, its request is never replayed.
      if (FEED_OPERATIONS.has(operation)) return { feed: true };
      if (method !== "GET" || (operation !== "TweetDetail" && operation !== "ConversationTimeline")) return null;
      /** @type {unknown} */
      const parsed = JSON.parse(url.searchParams.get("variables") || "{}");
      if (parsed === null || typeof parsed !== "object") return null;
      // Any object can be read field by field; each field is still `unknown`.
      const variables = /** @type {Record<string, unknown>} */ (parsed);
      const target = variables.focalTweetId || variables.focal_tweet_id;
      if (typeof target !== "string" || !/^\d+$/.test(target)) return null;
      return { url: url.href, target, variables };
    } catch { return null; }
  }
  /// Drops the oldest entries of `map` beyond `limit`: a Map iterates in
  /// insertion order.
  /**
   * @template K, V
   * @param {Map<K, V>} map
   * @param {number} limit
   */
  function trimOldest(map, limit) {
    for (const key of map.keys()) {
      if (map.size <= limit) return;
      map.delete(key);
    }
  }
  /** @param {readonly XThreadPost[]} posts */
  function remember(posts) {
    for (const post of posts) {
      knownPosts.delete(post.id);
      knownPosts.set(post.id, post);
    }
    trimOldest(knownPosts, MAX_KNOWN_POSTS);
  }
  /** @param {unknown} data */
  function acceptFeed(data) {
    try { remember(globalThis.MineXThread.feed(data)); } catch { /* An unreadable feed leaves the cache as it was. */ }
  }
  /**
   * @param {ObservedRequest} info
   * @param {Headers} headers
   * @param {unknown} data
   */
  function accept(info, headers, data) {
    if (info.feed) { acceptFeed(data); return; }
    try {
      const page = globalThis.MineXThread.page(data);
      remember(page.posts);
      const prior = records.get(info.target);
      // The initial response owns the request template. Cursor pages only add records.
      if (!info.variables.cursor || !prior) {
        records.delete(info.target);
        records.set(info.target, { template: { info, headers }, stream: null, pages: [page] });
      } else {
        // A conversation the document carried gets the page's own request.
        prior.template ??= { info, headers };
        if (prior.pages.length < MAX_PAGES) prior.pages.push(page);
      }
      trimOldest(records, MAX_RECORDS);
    } catch {
      records.delete(info.target);
    }
  }
  /// The answers of one stream of the X web app: posts for the cache, and a
  /// conversation, without a request of its own, for its focal post.
  /** @param {readonly import("./xThread.types").XDocumentAnswer[]} answers */
  function acceptDocument(answers) {
    for (const answer of answers) {
      acceptFeed(answer.data);
      if (!answer.data.data || typeof answer.data.data !== "object" || !("threaded_conversation_with_injections_v2" in answer.data.data)) continue;
      const target = answer.variables.focalTweetId;
      if (typeof target !== "string" || !/^\d+$/.test(target)) continue;
      try {
        const page = globalThis.MineXThread.page(answer.data);
        remember(page.posts);
        // A conversation the page asked for itself is newer than the document.
        if (records.get(target)?.template) continue;
        records.delete(target);
        records.set(target, { template: null, stream: { queryId: answer.queryId, variables: answer.variables }, pages: [page] });
        trimOldest(records, MAX_RECORDS);
      } catch { /* An unreadable answer leaves the conversations as they were. */ }
    }
  }
  // The inline scripts of the document's stream remove themselves when they
  // run. An observer from document_start keeps each script element: an
  // element keeps its text when it leaves the document, and the text is
  // read once the document is parsed. Read when the observer starts, a
  // script may still be half written (checked in headless Chromium,
  // 19.11.2026, SPEC_X_THREADS.md, «Новая версия веб-приложения X»).
  const MAX_STREAM_SCRIPTS = 2000;
  /** @type {Element[]} */
  const streamScripts = [];
  // Whether this script saw the document from its start: a page it reached
  // later has lost the scripts that ran before.
  const sawDocumentStart = typeof document !== "undefined" && document.readyState === "loading";
  /** @type {Promise<void>} */
  const streamRead = new Promise(resolve => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") { resolve(); return; }
    /** @param {Node} node */
    const keep = node => {
      if (node.nodeName === "SCRIPT" && node instanceof Element && !node.hasAttribute("src") && streamScripts.length < MAX_STREAM_SCRIPTS) {
        streamScripts.push(node);
      }
    };
    const read = () => {
      try {
        if (globalThis.MineXThread.isWebApp(document)) {
          acceptDocument(streamScripts.flatMap(script => globalThis.MineXThread.documentStream(script.textContent || "")));
        }
      } catch { /* The stream is X's; a shape it does not know leaves the page as it was. */ }
      streamScripts.length = 0;
      resolve();
    };
    if (!sawDocumentStart) { read(); return; }
    const observer = new MutationObserver(changes => {
      for (const change of changes) change.addedNodes.forEach(keep);
    });
    observer.observe(document, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", () => {
      for (const change of observer.takeRecords()) change.addedNodes.forEach(keep);
      observer.disconnect();
      read();
    }, { once: true });
  });
  /// The stream of this page's document asked again with the page's own
  /// session: for a page this script reached after its stream ran (the
  /// fetch gets the same stream, checked 19.11.2026). `url` is the address
  /// the collection started at, never a later one.
  /**
   * @param {string} url
   * @param {AbortSignal} signal
   */
  async function refetchDocument(url, signal) {
    const response = await originalFetch(url, { credentials: "include", signal });
    if (!response.ok) return;
    acceptDocument(globalThis.MineXThread.documentStream(await response.text()));
  }
  /// Whether `url` is a request to X's GraphQL API of the web app, the only
  /// requests whose headers make the session of the page.
  /** @param {string | URL} url */
  function isSessionRequest(url) {
    try {
      const parsed = new URL(url, location.href);
      return parsed.origin === WEB_APP_API && parsed.pathname.startsWith("/graphql/");
    } catch { return false; }
  }
  /// Keeps the headers of a request of the page to X's API that X answered
  /// with success, without those of that one request, and wakes the
  /// collections waiting for them.
  /** @param {Headers} headers */
  function keepSession(headers) {
    const session = new Headers(headers);
    for (const name of REQUEST_OWN_HEADERS) session.delete(name);
    sessionHeaders = session;
    for (const wake of [...sessionWaiters]) wake();
  }
  /// Whether the next session of the page came before `signal` ended and
  /// while the page stayed at `url`.
  /** @param {AbortSignal} signal @param {string} url @returns {Promise<boolean>} */
  function nextSession(signal, url) {
    if (signal.aborted || location.href !== url) return Promise.resolve(false);
    return new Promise(resolve => {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      const done = /** @param {boolean} came */ came => {
        sessionWaiters.delete(wake);
        addressWatchers.delete(look);
        signal.removeEventListener("abort", stop);
        window.removeEventListener("popstate", look);
        clearTimeout(timer);
        resolve(came);
      };
      const wake = () => done(true);
      const stop = () => done(false);
      const look = () => { if (location.href !== url) done(false); };
      const tick = () => {
        look();
        if (addressWatchers.has(look)) timer = setTimeout(tick, ADDRESS_LOOK_MS);
      };
      sessionWaiters.add(wake);
      addressWatchers.add(look);
      signal.addEventListener("abort", stop, { once: true });
      window.addEventListener("popstate", look);
      timer = setTimeout(tick, ADDRESS_LOOK_MS);
    });
  }
  /**
   * The request for the continuations of `record`: the page's own request for
   * this conversation, else the query the document's stream answered for it,
   * asked with the session of the page. Never a request Mine made up.
   * @param {ConversationRecord} record
   * @param {string} target
   * @returns {RequestTemplate | null}
   */
  function continuationTemplate(record, target) {
    if (record.template) return record.template;
    if (!waitsForSession(record) || !record.stream || !sessionHeaders) return null;
    return { info: { url: `${WEB_APP_API}/graphql/${record.stream.queryId}/TweetDetail`, target, variables: record.stream.variables }, headers: sessionHeaders };
  }
  /// Whether `record` lacks only the session of the page to ask for its
  /// continuations: a conversation of the stream, whose query is the page's.
  /** @param {ConversationRecord} record */
  function waitsForSession(record) {
    return !record.template && Boolean(record.stream && /^[\w-]+$/.test(record.stream.queryId));
  }
  /** @param {Promise<unknown>} promise */
  function track(promise) {
    pending.add(promise);
    promise.finally(() => pending.delete(promise));
  }
  /**
   * The headers a fetch of the page went with: those of its Request, then
   * those of its init.
   * @param {RequestInfo | URL} input
   * @param {RequestInit | undefined} init
   */
  function fetchHeaders(input, init) {
    const headers = new Headers(typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
    return headers;
  }
  window.fetch = function(input, init) {
    lookAtAddress();
    const response = originalFetch(input, init);
    const requestMethod = typeof input === "object" && input !== null && "method" in input ? input.method : undefined;
    const method = (init?.method || requestMethod || "GET").toUpperCase();
    const info = requestInfo(input, method);
    const address = typeof input === "string" || input instanceof URL ? input : input?.url;
    const session = typeof address === "string" || address instanceof URL ? isSessionRequest(address) : false;
    if (session) {
      try {
        const headers = fetchHeaders(input, init);
        // Only a request X answered with success: a refused one carries no session.
        response.then(r => { if (r.ok) keepSession(headers); }).catch(() => undefined);
      } catch { /* Headers this script cannot read make no session. */ }
    }
    if (info) {
      // A feed request is never replayed: its headers stay out of its info
      // and count only as the session of the page (`keepSession`).
      const headers = info.feed ? new Headers() : fetchHeaders(input, init);
      track(response.then(r => r.ok ? r.clone().json().then(/** @param {unknown} d */ d => accept(info, headers, d)) : undefined).catch(() => undefined));
    }
    return response;
  };
  // The original `open`, called back with the arguments X gave it, as many as
  // it gave: an `async` passed as `undefined` would make the request
  // synchronous.
  /** @type {(this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) => void} */
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const setHeader = XMLHttpRequest.prototype.setRequestHeader;
  /**
   * A request of the page by XHR this script reads: its conversation or
   * feed, and whether its headers make the session of the page.
   * @typedef {{ info: ObservedRequest | null, session: boolean, headers: Headers }} XhrRequest
   */
  /** @type {WeakMap<XMLHttpRequest, XhrRequest | null>} */
  const xhrInfo = new WeakMap();
  /**
   * @this {XMLHttpRequest}
   * @param {string} method
   * @param {string | URL} url
   * @param {...unknown} args
   */
  XMLHttpRequest.prototype.open = function(method, url, ...args) {
    lookAtAddress();
    const info = requestInfo(String(url), String(method).toUpperCase());
    const session = isSessionRequest(String(url));
    xhrInfo.set(this, info || session ? { info, session, headers: new Headers() } : null);
    return open.call(this, method, url, ...args);
  };
  /**
   * @this {XMLHttpRequest}
   * @param {string} name
   * @param {string} value
   */
  XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
    const captured = xhrInfo.get(this);
    if (captured && (captured.session || (captured.info && !captured.info.feed))) {
      try { captured.headers.set(name, value); } catch { /* A header Headers refuses is X's alone. */ }
    }
    return setHeader.call(this, name, value);
  };
  /**
   * @this {XMLHttpRequest}
   * @param {Parameters<typeof send>} args
   */
  XMLHttpRequest.prototype.send = function(...args) {
    const captured = xhrInfo.get(this);
    if (captured) {
      /** @type {Promise<void>} */
      const loaded = new Promise(resolve => this.addEventListener("loadend", () => {
        try {
          if (this.status >= 200 && this.status < 300) {
            if (captured.session) keepSession(captured.headers);
            const { info } = captured;
            if (info) accept(info, info.feed ? new Headers() : captured.headers,
              this.responseType === "json" ? this.response : JSON.parse(this.responseText));
          }
        } catch { /* Preserve X's response and leave extraction unavailable. */ }
        resolve();
      }, { once: true }));
      track(loaded);
    }
    return send.apply(this, args);
  };
  /// The post `id` as a feed or conversation of this page delivered it, or
  /// `null`. A response still on its way is waited for a moment.
  /** @param {unknown} id */
  async function post(id) {
    const key = String(id);
    if (!/^\d+$/.test(key)) return null;
    if (!knownPosts.has(key)) {
      await Promise.race([Promise.all([...pending, streamRead]), new Promise(resolve => setTimeout(resolve, KNOWN_POST_WAIT_MS))]);
    }
    return knownPosts.get(key) ?? null;
  }
  /** @param {string} target */
  async function collect(target) {
    const startedUrl = location.href;
    if (!new RegExp(`/status/${target}(?:[/?#]|$)`).test(new URL(startedUrl).pathname)) return { posts: [], issues: ["The page changed. Open the clipper again."] };
    const controller = new AbortController();
    const cancel = () => controller.abort();
    window.addEventListener("pagehide", cancel, { once: true });
    const timer = setTimeout(() => controller.abort(), DEADLINE_MS);
    /** @type {XThreadPageData[]} */
    let pages = [];
    try {
      await Promise.race([Promise.all([...pending, streamRead]), new Promise(resolve => setTimeout(resolve, 1500))]);
      // A page of the web app this script reached after its stream ran asks
      // for its document once more (SPEC_X_THREADS.md, «Новая версия
      // веб-приложения X»).
      if (!records.has(target) && typeof document !== "undefined" && globalThis.MineXThread.isWebApp(document)) {
        if (location.href !== startedUrl) return { posts: [], issues: ["The page changed. Open the clipper again."] };
        await refetchDocument(startedUrl, controller.signal).catch(() => undefined);
      }
      const record = records.get(target);
      if (!record) return { posts: [], issues: ["Reload this X page once, then open Mine again to collect the thread."] };
      pages = [...record.pages];
      /** @type {Set<string>} */
      const seen = new Set();
      /** @type {string[]} */
      const issues = [];
      let cursors = globalThis.MineXThread.continuations(pages, target).cursors.map(c => c.value);
      let count = 0;
      while (cursors.length) {
        if (location.href !== startedUrl) throw new Error("The page changed. Open the clipper again.");
        if (++count > MAX_PAGES || pages.reduce((n,p) => n + p.posts.length, 0) > MAX_POSTS) { issues.push("The thread exceeded the loading limit."); break; }
        // Read at the continuation: a request of the page may have come since.
        let template = continuationTemplate(record, target);
        // A conversation of the stream that lacks only the session waits,
        // within the deadline of the collection, for the next request of
        // the page to X's API: a clipper opened right after the page loaded,
        // or a script that reached the page after its first requests (on
        // x.com the first poll came 7 s after the start of observation).
        if (!template && !sessionHeaders && waitsForSession(record) && await nextSession(controller.signal, startedUrl)) {
          template = continuationTemplate(record, target);
        }
        if (!template) { issues.push("X gave this page no request to load the rest of this thread."); break; }
        if (location.href !== startedUrl) throw new Error("The page changed. Open the clipper again.");
        // The loop runs while `cursors` is not empty.
        const cursor = /** @type {string} */ (cursors.shift());
        if (seen.has(cursor)) { issues.push("X repeated a continuation page."); break; }
        seen.add(cursor);
        const url = new URL(template.info.url);
        // The variables the page itself asked this conversation with: its
        // referrer, ranking and focal post stay as they were.
        url.searchParams.set("variables", JSON.stringify({ ...template.info.variables, cursor }));
        const response = await originalFetch(url.href, { headers: template.headers, credentials: "include", signal: controller.signal });
        if (!response.ok) throw new Error("X could not load the rest of this thread.");
        const page = globalThis.MineXThread.page(await response.json());
        pages.push(page);
        const relevant = globalThis.MineXThread.continuations(pages, target);
        if (page.cursors.some(c => seen.has(c.value) && relevant.cursors.some(r => r.value === c.value))) {
          issues.push("X repeated a continuation page."); break;
        }
        cursors = relevant.cursors.map(c => c.value).filter(c => !seen.has(c));
      }
      if (location.href !== startedUrl) return { posts: [], issues: ["The page changed. Open the clipper again."] };
      const result = globalThis.MineXThread.select(pages.flatMap(p => p.posts), target);
      if (globalThis.MineXThread.continuations(pages, target).unavailable) issues.push("X withheld part of this conversation.");
      return { posts: result.posts, issues: [...new Set([...issues, ...result.issues])] };
    } catch (error) {
      if (location.href !== startedUrl) return { posts: [], issues: ["The page changed. Open the clipper again."] };
      const result = globalThis.MineXThread.select(pages.flatMap(p => p.posts), target);
      const failure = typeof error === "object" && error !== null ? error : {};
      const name = "name" in failure ? failure.name : undefined;
      const message = "message" in failure && typeof failure.message === "string" ? failure.message : "X could not load the rest of this thread.";
      return { posts: result.posts, issues: [...result.issues, name === "AbortError" ? "Thread loading timed out." : message] };
    } finally { clearTimeout(timer); window.removeEventListener("pagehide", cancel); }
  }
  globalThis.MineXThreadPage = { collect, post };
})();
