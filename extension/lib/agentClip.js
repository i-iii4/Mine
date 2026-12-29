// The commands of `mine clip` in the extension (SPEC_AGENT_CLIP.md, АК3, АК5
// to АК7): the connection to Mine that is kept while the browser is open, and
// the work of one command on its page. The page is saved by the ordinary
// clipper: here a command only brings the page before the person's eyes, opens
// the clipper on it with the agent's choice and hands its answer back.
(function (root) {
  "use strict";

  /** @typedef {import("./agentClip.types").AgentClipRequest} AgentClipRequest */
  /** @typedef {import("./agentClip.types").AgentClipParts} AgentClipParts */
  /** @typedef {import("./agentClip.types").PageLook} PageLook */
  /** @typedef {chrome.tabs.Tab & { id: number }} TabWithId */
  /** @typedef {{ ok: false, code: number, error: string, retry?: boolean }} Refusal */

  // Exit codes of `mine` a refusal of the browser carries (АК7).
  const INVALID = 2;
  const NOT_FOUND = 4;
  const BROWSER = 5;

  const FIRST_PAUSE_MS = 1_000;
  const LAST_PAUSE_MS = 60_000;
  /** The browser stops an idle worker, and its timers with it, after 30 s; an
   *  alarm wakes it, and never sooner than that. */
  const ALARM_FROM_MS = 30_000;
  const LISTEN_ALARM = "mine-agent-listen";

  /** A command without a sign of work for this long has failed (Н9). */
  const IDLE_MS = 60_000;
  const LOOK_EVERY_MS = 250;
  /** A page still loading after this long is taken as it is. */
  const LOAD_AT_MOST_MS = 30_000;
  const SHOW_AT_MOST_MS = 10_000;
  /** Sites show their posts after the page has loaded: the page is ready once
   *  it has not changed for a while, or this long after it loaded. */
  const UNCHANGED_MS = 2_000;
  const SETTLE_AT_MOST_MS = 15_000;
  /** The most text a page that is only a login was seen with is 381
   *  characters (27.12.2026, SPEC_AGENT_CLIP.md, АК7). */
  const LOGIN_PAGE_TEXT = 500;

  /** @param {unknown} value @returns {value is Record<string, unknown>} */
  function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  /** @param {unknown} error */
  function text(error) {
    return error instanceof Error ? error.message : String(error);
  }

  /** @param {number} ms */
  function pause(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ── What runs in the page ─────────────────────────────────────────────────
  // Each function travels into the page alone and holds everything it uses.

  /** @returns {PageLook} */
  function lookAtPage() {
    /** @param {Element} node */
    const shown = (node) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      && node.getBoundingClientRect().width > 0;
    const fields = [...document.querySelectorAll("input")].filter((input) => !input.disabled && shown(input));
    const passwordField = fields.some((input) => input.type === "password");
    return {
      href: location.href,
      visible: document.visibilityState === "visible",
      width: innerWidth,
      height: innerHeight,
      textLength: document.body?.innerText?.trim().length ?? 0,
      media: document.querySelectorAll("img, video, picture").length,
      busy: [...document.querySelectorAll("[role=progressbar], [aria-busy=true]")].some(shown),
      loginField: passwordField || fields.some((input) => input.type === "email"
        || /(^|[ _-])(username|user|login|email)([ _-]|$)/i.test(`${input.autocomplete} ${input.name} ${input.id}`)),
      passwordField,
    };
  }

  /// Select `wanted` where the page shows it. Spaces and line breaks are not
  /// compared: an agent copies the text from a preview, where they differ.
  /** @param {string} wanted @returns {import("./agentClip.types").TextSelection} */
  function selectText(wanted) {
    const needle = wanted.replace(/\s+/g, "");
    if (!needle) return "absent";
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let page = "";
    /** @type {Array<{ node: Text, offset: number }>} */
    const places = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!(node instanceof Text) || !parent || parent.closest("script, style, noscript, template")
        || !parent.checkVisibility({ visibilityProperty: true })) continue;
      for (let offset = 0; offset < node.data.length; offset += 1) {
        if (/\s/.test(node.data.charAt(offset))) continue;
        page += node.data.charAt(offset);
        places.push({ node, offset });
      }
    }
    const from = page.indexOf(needle);
    const first = places[from];
    const last = places[from + needle.length - 1];
    if (from < 0 || !first || !last) return "absent";
    if (page.indexOf(needle, from + 1) >= 0) return "several";
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset + 1);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return selection?.toString().trim() ? "selected" : "unselectable";
  }

  // ── A login in place of the page ──────────────────────────────────────────

  /** @param {URL} address */
  function namesLogin(address) {
    return /(^|[./_-])(log-?in|sign-?in|authwall)([./_-]|$)/i.test(address.hostname + address.pathname)
      || address.searchParams.get("mode") === "login";
  }

  /// Whether the site opened its login instead of the page asked for: at
  /// another address that names a login, or in the page's place, with a
  /// password field and next to nothing else. A page that has its content
  /// and invites to log in beside it is the page.
  /** @param {string} asked @param {PageLook} look */
  function asksToLogIn(asked, look) {
    const [from, to] = [new URL(asked), new URL(look.href)];
    if (namesLogin(from)) return false;
    const moved = from.origin !== to.origin || from.pathname !== to.pathname;
    return (moved && namesLogin(to) && look.loginField)
      || (look.passwordField && look.textLength < LOGIN_PAGE_TEXT);
  }

  // ── One command ───────────────────────────────────────────────────────────

  /** @param {number} code @param {string} error @returns {Refusal} */
  function refusal(code, error) {
    return { ok: false, code, error };
  }

  /** @param {unknown} value @returns {value is Refusal} */
  function isRefusal(value) {
    return isRecord(value) && value.ok === false && typeof value.code === "number";
  }

  /** @param {chrome.tabs.Tab | undefined} tab @returns {tab is TabWithId} */
  function hasTabId(tab) {
    return typeof tab?.id === "number";
  }

  /** @param {string} url */
  function sameAddress(url, /** @type {string | undefined} */ other) {
    try {
      return other !== undefined && new URL(url).href === new URL(other).href;
    } catch {
      return false;
    }
  }

  /** @param {AgentClipParts} parts @returns {import("./agentClip.types").AgentClipWorker} */
  function create(parts) {
    /**
     * A command from its arrival to its answer. `fail` ends it with a reason
     * at whatever step it is; `answer` is the clipper's word that ends it.
     * @typedef {object} Job
     * @property {number} id
     * @property {AgentClipRequest} request
     * @property {boolean} saving
     * @property {number | null} tabId
     * @property {Promise<never>} failed
     * @property {(reason: Refusal) => void} fail
     * @property {Promise<Record<string, unknown>>} answered
     * @property {(answer: Record<string, unknown>) => void} answer
     * @property {ReturnType<typeof setTimeout> | undefined} idle
     */
    /** @type {Map<number, Job>} */
    const jobs = new Map();
    /** @type {Job | null} */
    let active = null;
    /** @type {Promise<unknown>} */
    let queue = Promise.resolve();

    /// A sign of work: the deadline of the command under way starts again,
    /// and so do those of the commands that wait for it.
    /** @param {{ activate?: boolean }} [more] */
    function sign(more = {}) {
      if (!active) return;
      const job = active;
      clearTimeout(job.idle);
      job.idle = setTimeout(() => job.fail(refusal(BROWSER,
        job.saving ? "The save did not finish. Check in Mine whether the element is there before saving again." : "The page did not finish loading into the clipper.")), IDLE_MS);
      for (const waiting of jobs.values()) {
        parts.tell({ action: "agent_report", id: waiting.id, saving: waiting.saving, activate: waiting === job && more.activate === true });
      }
    }

    /** @param {number} id @param {AgentClipRequest} request @returns {Job} */
    function newJob(id, request) {
      /** @type {(reason: Refusal) => void} */
      let fail = () => undefined;
      /** @type {Promise<never>} */
      const failed = new Promise((_, reject) => { fail = reject; });
      // A command may fail while nothing waits for it.
      failed.catch(() => undefined);
      /** @type {(answer: Record<string, unknown>) => void} */
      let answer = () => undefined;
      /** @type {Promise<Record<string, unknown>>} */
      const answered = new Promise((resolve) => { answer = resolve; });
      return { id, request, saving: false, tabId: null, failed, fail, answered, answer, idle: undefined };
    }

    /** @param {Job} job */
    async function run(job) {
      if (jobs.get(job.id) !== job) return;
      active = job;
      sign();
      /** @type {Record<string, unknown>} */
      let result;
      try {
        result = await parts.holdUpdate(() => work(job));
      } catch (error) {
        result = isRefusal(error) ? error : refusal(BROWSER, text(error));
      }
      clearTimeout(job.idle);
      active = null;
      if (jobs.get(job.id) !== job) return;
      jobs.delete(job.id);
      parts.tell({ action: "agent_report", id: job.id, result });
    }

    /** @param {Job} job */
    async function work(job) {
      /** @template T @param {Promise<T>} work */
      const step = (work) => Promise.race([work, job.failed]);
      const files = await step(parts.filesOfRunningBuild());
      if (files === "reload") throw { ...refusal(BROWSER, parts.updateWaits), retry: true };
      if (files === "refused") throw refusal(BROWSER, parts.anotherBuild);
      const { request } = job;
      const { tab, opened } = request.url === null
        ? { tab: await step(tabInFront()), opened: false }
        : await step(tabOf(request.url));
      let keep = false;
      try {
        if (request.url === null) {
          if (!await step(isShown(tab))) await showPage(job, tab);
        } else {
          await showPage(job, tab, request.url);
          const page = await step(settled(tab));
          if (asksToLogIn(request.url, page)) {
            keep = true;
            throw refusal(BROWSER, `The site asks to log in: ${new URL(page.href).origin} opened its login instead of the page. Its tab stays open.`);
          }
        }
        if (request.area !== null) fits(request.area, await step(look(tab)));
        if (request.select !== null) await step(select(tab, request.select));
        await step(clip(job, tab));
        return await step(job.answered);
      } finally {
        const { tabId } = job;
        job.tabId = null;
        if (tabId !== null) await chrome.tabs.sendMessage(tabId, { action: "closeClipperOverlay" }).catch(() => undefined);
        if (opened && !keep) await chrome.tabs.remove(tab.id).catch(() => undefined);
      }
    }

    /// The tab in front of the person: the active one of the last window.
    async function tabInFront() {
      const window = await chrome.windows.getLastFocused({ populate: true, windowTypes: ["normal"] }).catch(() => null);
      const tab = window?.tabs?.find((candidate) => candidate.active);
      if (!hasTabId(tab)) throw refusal(NOT_FOUND, "The browser has no page open.");
      if (!parts.isReadable(tab.url)) throw refusal(BROWSER, "The browser does not let extensions read the page in front.");
      return tab;
    }

    /// The tab of the page at `url`: one that shows it already, or a new one
    /// in the person's window. A new tab knows the tab it was opened from,
    /// and the browser returns there when it closes.
    /** @param {string} url */
    async function tabOf(url) {
      const open = (await chrome.tabs.query({ windowType: "normal" })).find((tab) => hasTabId(tab) && sameAddress(url, tab.pendingUrl ?? tab.url));
      if (hasTabId(open)) return { tab: open, opened: false };
      const window = await chrome.windows.getLastFocused({ populate: true, windowTypes: ["normal"] }).catch(() => null);
      const from = window?.tabs?.find((candidate) => candidate.active);
      const tab = window?.type === "normal"
        ? await chrome.tabs.create({ url, windowId: window.id, active: true, openerTabId: from?.id })
        : (await chrome.windows.create({ url, focused: true }))?.tabs?.[0];
      if (!hasTabId(tab)) throw refusal(BROWSER, "The browser did not open the page.");
      return { tab, opened: true };
    }

    /** @param {TabWithId} tab */
    async function look(tab) {
      const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: lookAtPage, injectImmediately: true });
      if (!frame?.result) throw new Error("the page did not answer");
      return frame.result;
    }

    /** @param {TabWithId} tab */
    async function isShown(tab) {
      if ((await chrome.windows.get(tab.windowId)).state === "minimized") return false;
      return (await look(tab)).visible;
    }

    /// Bring the page before the person: its tab, its window, and the browser
    /// itself, which the command brings forward. `url` is the page to wait for
    /// when it may still be loading.
    /** @param {Job} job @param {TabWithId} tab @param {string} [url] */
    async function showPage(job, tab, url) {
      /** @template T @param {Promise<T>} work */
      const step = (work) => Promise.race([work, job.failed]);
      const { state } = await step(chrome.windows.get(tab.windowId));
      await step(chrome.windows.update(tab.windowId, state === "minimized" ? { focused: true, state: "normal" } : { focused: true }));
      await step(chrome.tabs.update(tab.id, { active: true }));
      sign({ activate: true });
      if (url !== undefined) await step(loaded(tab, url));
      const until = Date.now() + SHOW_AT_MOST_MS;
      while (!await step(isShown(tab))) {
        if (Date.now() > until) throw refusal(BROWSER, "The page did not come on screen.");
        await step(pause(LOOK_EVERY_MS));
      }
      sign();
    }

    /** @param {TabWithId} tab @param {string} url */
    async function loaded(tab, url) {
      const until = Date.now() + LOAD_AT_MOST_MS;
      for (;;) {
        const now = await chrome.tabs.get(tab.id).catch(() => null);
        if (!now) throw refusal(BROWSER, "The tab was closed before the page opened.");
        // A slow page is taken as it is, but only once it is a page.
        if (now.status === "complete" || Date.now() > until) {
          if (!parts.isReadable(now.url)) throw refusal(BROWSER, `The page did not open: ${url}`);
          await look(tab).catch((error) => {
            throw refusal(BROWSER, `The page did not open or does not let extensions read it: ${text(error)}`);
          });
          return;
        }
        await pause(LOOK_EVERY_MS);
      }
    }

    /// The page once it stopped changing.
    /** @param {TabWithId} tab @returns {Promise<PageLook>} */
    async function settled(tab) {
      const until = Date.now() + SETTLE_AT_MOST_MS;
      let seen = "";
      let since = Date.now();
      for (;;) {
        const now = await look(tab);
        const signature = JSON.stringify([now.href, now.textLength, now.media, now.busy]);
        if (signature !== seen) {
          seen = signature;
          since = Date.now();
          sign();
        }
        if (Date.now() > until || (!now.busy && Date.now() - since >= UNCHANGED_MS)) return now;
        await pause(LOOK_EVERY_MS);
      }
    }

    /** @param {NonNullable<AgentClipRequest["area"]>} area @param {PageLook} page */
    function fits(area, page) {
      if (area.x + area.width <= page.width && area.y + area.height <= page.height) return;
      throw refusal(INVALID, `The area does not fit the visible part of the page, ${page.width} × ${page.height}.`);
    }

    /** @param {TabWithId} tab @param {string} wanted */
    async function select(tab, wanted) {
      const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: selectText, args: [wanted] });
      switch (frame?.result) {
        case "selected": return;
        case "several": throw refusal(NOT_FOUND, "The text to select is on the page several times. Give a longer part of it.");
        case "unselectable": throw refusal(NOT_FOUND, "The page does not let this text be selected.");
        default: throw refusal(NOT_FOUND, "The text to select is not on the page.");
      }
    }

    /// Open the clipper on the page with the agent's choice.
    /** @param {Job} job @param {TabWithId} tab */
    async function clip(job, tab) {
      const { id, request } = job;
      const here = await chrome.tabs.sendMessage(tab.id, { action: "mineClipperIsOpen" }, { frameId: 0 }).catch(() => null);
      if (isRecord(here) && here.edited === true) {
        throw refusal(BROWSER, "A clipper with unsaved changes is open on this page. Save or close it first.");
      }
      // The tab as it is now: a new one had no address when it was made.
      const page = await chrome.tabs.get(tab.id);
      job.tabId = tab.id;
      const mode = await parts.openClipper(page, {
        agent: {
          id, type: request.type, space: request.space, collections: request.collections,
          area: request.area, dryRun: request.dry_run,
        },
        contextMenu: request.image === null ? null
          : { menuItemId: "save-image", srcUrl: request.image, pageUrl: page.url ?? null },
      }).catch((error) => {
        throw refusal(BROWSER, `The page does not let the clipper open: ${text(error)}`);
      });
      if (mode !== "overlay") throw { ...refusal(BROWSER, parts.updateWaits), retry: true };
      sign();
    }

    /// Give up the commands not saving yet; one that is saving finishes, and
    /// nobody hears of it.
    /** @param {string} reason */
    function dropAll(reason) {
      const dropped = [...jobs.values()];
      jobs.clear();
      for (const job of dropped) if (!job.saving) job.fail(refusal(BROWSER, reason));
    }

    // ── The connection ──────────────────────────────────────────────────────

    let nextPause = FIRST_PAUSE_MS;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let retry;

    /// Tell the helper that this profile takes commands. The helper listens
    /// as long as the connection lives.
    async function listen() {
      clearTimeout(retry);
      retry = undefined;
      const profile = await MineAgentAccess.profile(chrome.storage.local);
      const reply = await parts.ask({ action: "agent_listen", enabled: true, profile });
      if (reply.ok !== true) {
        listenLater();
        return;
      }
      clearTimeout(retry);
      retry = undefined;
      nextPause = FIRST_PAUSE_MS;
      await chrome.alarms.clear(LISTEN_ALARM);
    }

    function listenLater() {
      if (retry !== undefined) return;
      const wait = nextPause;
      nextPause = Math.min(wait * 2, LAST_PAUSE_MS);
      if (wait < ALARM_FROM_MS) retry = setTimeout(() => void listen(), wait);
      else void chrome.alarms.create(LISTEN_ALARM, { when: Date.now() + wait });
    }

    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== LISTEN_ALARM) return;
      // The worker may have started anew for this: the pause stays long.
      nextPause = LAST_PAUSE_MS;
      void listen();
    });

    return {
      async start() {
        // A pause under way when the worker stopped goes on.
        if (!await chrome.alarms.get(LISTEN_ALARM)) await listen();
      },
      async browserStarted() {
        await listen();
      },
      connectionLost() {
        dropAll("The connection to Mine broke.");
        listenLater();
      },
      helperWorks() {
        if (active?.saving) sign();
      },
      fromHelper(message) {
        const { agent_command: command, agent_cancel: cancel } = message;
        if (isRecord(command) && typeof command.id === "number" && isRecord(command.request)) {
          // The command and this worker are of one build of Mine, or the
          // helper would have been replaced: the request is as `mine` made it.
          const job = newJob(command.id, /** @type {AgentClipRequest} */ (/** @type {unknown} */ (command.request)));
          jobs.set(job.id, job);
          queue = queue.then(() => run(job));
          return true;
        }
        if (isRecord(cancel) && typeof cancel.id === "number") {
          const job = jobs.get(cancel.id);
          jobs.delete(cancel.id);
          if (job && !job.saving) job.fail(refusal(BROWSER, "The command was stopped."));
          return true;
        }
        return false;
      },
      fromClipper(tabId, message) {
        const job = active;
        if (!job || job.tabId !== tabId || job.id !== message.id) return;
        if (message.saving === true) job.saving = true;
        if (isRecord(message.result)) job.answer(message.result);
        else sign();
      },
      clipperGone(tabId) {
        const job = active;
        if (!job || job.tabId !== tabId) return;
        // The clipper that was open before this one closes as this one opens.
        void parts.clipperIsOpen(tabId).then((open) => {
          if (!open && job.tabId === tabId) job.fail(refusal(BROWSER, "The clipper closed before the page was saved."));
        });
      },
    };
  }

  root.MineAgentClip = { create, asksToLogIn, selectText };
})(globalThis);
