import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./xThread.js";
import "./xFeedButton.js";

// The Mine button on the posts of the X web app of 19.11.2026
// (SPEC_CLIPPER.md, «Кнопка Mine в ленте X», rules 1 to 3; SPEC_X_THREADS.md,
// «Новая версия веб-приложения X»), on the feed cells and the post box taken
// from the live pages that day.

const feedButton = globalThis.MineXFeedButton;
const OWNED = `[${feedButton.OWNED_ATTRIBUTE}]`;
// The samples of the web app's post boxes, by the paths the registry binds.
const SAMPLES = {
  xWebPhotoPost: "extension/lib/xWebPhotoPost.fixtures.html",
  xWebVideoPost: "extension/lib/xWebVideoPost.fixtures.html",
  xWebFeedRepostQuote: "extension/lib/xWebFeedRepostQuote.fixtures.html",
  xWebFeedLongPost: "extension/lib/xWebFeedLongPost.fixtures.html",
} as const;
const html = (name: keyof typeof SAMPLES) => readFileSync(SAMPLES[name], "utf8");
const REPOST = "1976263214338883873";
const LONG = "2123453758394818911";
const PHOTO = "2122728469675299093";

function showWebPage(markup: string) {
  document.documentElement.setAttribute("data-app-env", "prod");
  document.body.innerHTML = `<main>${markup}</main>`;
}
let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  document.documentElement.removeAttribute("data-app-env");
  document.body.innerHTML = "";
});

/** The post's own "…" in its header. */
const more = (article: Element) => [...article.querySelectorAll('button[aria-haspopup="menu"]')]
  .find((button) => button.querySelector('use[href="#icon-more-dots-hor"]') && button.closest("article") === article) as HTMLElement;
const cell = (id: string) => document.querySelector(`[role="link"][data-href$="/status/${id}"]:not([data-slot])`) as HTMLElement;
/** The post whose header holds "…" in a cell: the reposted post of a repost. */
const postOf = (id: string) => more(cell(id).querySelector("article article") ?? cell(id).querySelector("article") as Element).closest("article") as Element;

describe("the Mine button of the X web app", () => {
  it("stands in each cell's header before Grok, a copy of \"…\", and none in the quote", () => {
    showWebPage(html("xWebFeedRepostQuote") + html("xWebFeedLongPost"));
    feedButton.scan(document, vi.fn());
    for (const id of [REPOST, LONG]) {
      const article = postOf(id);
      const boxes = cell(id).querySelectorAll(OWNED);
      expect(boxes, id).toHaveLength(1);
      const mine = boxes[0] as HTMLElement;
      expect(mine.parentElement).toBe(more(article).parentElement);
      // Grok's box follows it, then "…".
      expect(mine.nextElementSibling?.querySelector('[data-icon="icon-logo-grok"]')).not.toBeNull();
      expect(mine.localName).toBe("button");
      expect(mine.getAttribute("class")).toBe(more(article).getAttribute("class"));
      expect(mine.getAttribute("style")).toBe(more(article).getAttribute("style"));
      expect(mine.getAttribute("aria-label")).toBe("Save to Mine");
      expect(mine.querySelectorAll("[aria-haspopup], [data-slot], use")).toHaveLength(0);
      expect(mine.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 800 500");
    }
    expect(cell(REPOST).querySelector('[data-slot="embedded-tweet-frame"]')?.querySelector(OWNED)).toBeNull();
  });

  it("names the reposted post by the cell's data-href, and a post page's post by its time link", () => {
    showWebPage(html("xWebFeedRepostQuote"));
    expect(feedButton.postIdentity(postOf(REPOST))).toMatchObject({ tweetId: REPOST, handle: "lennyjpg" });
    showWebPage(html("xWebPhotoPost"));
    expect(feedButton.postIdentity(document.querySelector("article") as Element)).toMatchObject({ tweetId: PHOTO, handle: "Orthodox_angels" });
  });

  it("stands on a post page before Grok and after Read", () => {
    showWebPage(html("xWebPhotoPost"));
    feedButton.scan(document, vi.fn());
    const article = document.querySelector("article") as Element;
    const mine = article.querySelector(OWNED) as Element;
    expect(mine.previousElementSibling?.textContent).toBe("Читать");
    expect(mine.nextElementSibling?.querySelector('[data-icon="icon-logo-grok"]')).not.toBeNull();
  });

  it("opens the post and keeps the press from X's cell", () => {
    showWebPage(html("xWebFeedRepostQuote"));
    const activate = vi.fn();
    feedButton.scan(document, activate);
    const navigated = vi.fn();
    for (const type of ["click", "pointerdown", "mousedown", "pointerup"]) cell(REPOST).addEventListener(type, navigated);
    const mine = cell(REPOST).querySelector(OWNED) as HTMLElement;
    for (const type of ["pointerdown", "mousedown", "pointerup"]) mine.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    mine.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(navigated).not.toHaveBeenCalled();
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate.mock.calls[0]?.[0]).toBe(postOf(REPOST));
  });

  it("stays one per post and comes back when X redraws the header or adds a cell", async () => {
    showWebPage(html("xWebFeedLongPost"));
    stop = feedButton.watch(document, vi.fn());
    feedButton.scan(document, vi.fn());
    expect(cell(LONG).querySelectorAll(OWNED)).toHaveLength(1);
    (cell(LONG).querySelector(OWNED) as Element).remove();
    await vi.waitFor(() => expect(cell(LONG).querySelectorAll(OWNED)).toHaveLength(1));
    document.querySelector("main")?.insertAdjacentHTML("beforeend", html("xWebFeedRepostQuote"));
    await vi.waitFor(() => expect(cell(REPOST).querySelectorAll(OWNED)).toHaveLength(1));
    expect(cell(LONG).querySelectorAll(OWNED)).toHaveLength(1);
  });

  it("puts no button on a page of the earlier X by the rules of the web app", () => {
    // Without the mark of the web app a bare <article> is not one of X's posts.
    document.body.innerHTML = `<main>${html("xWebFeedLongPost")}</main>`;
    feedButton.scan(document, vi.fn());
    expect(document.querySelectorAll(OWNED)).toHaveLength(0);
  });
});

// The content script on a page of the web app: the post a press reads, and the
// post page's own post box when X's data gives nothing (SPEC_CLIPPER.md, «Кнопка
// Mine в ленте X», rules 4 to 6; SPEC_X_THREADS.md, «Новая версия
// веб-приложения X»).
const libs = ["youtubeSource", "xThread", "twitterThreadSelection", "twitterTweetContent", "tweetTextCompletion", "xLongformArticleExtraction", "xFeedButton", "feedButtonSettings"]
  .map((name) => readFileSync(`extension/lib/${name}.js`, "utf8")).join("\n");
const contentScript = readFileSync("extension/content.js", "utf8");
const shareWithWindow = ["MineXThread", "MineTwitterThreadSelection", "MineTwitterTweetContent", "MineTweetTextCompletion", "MineXLongformArticleExtraction", "MineXFeedButton", "MineFeedButtonSettings"]
  .map((name) => `if (globalThis.${name}) window.${name} = globalThis.${name};`).join("\n");
const feedData = JSON.parse(readFileSync("extension/lib/xWebData.fixtures.json", "utf8")) as { feed_homeLatestTimeline: { response: unknown } };

type Message = Record<string, unknown> & { action?: string; preloaded?: { article: Record<string, unknown> } };
function webContentPage(url: string, markup: string, answers: { cached?: unknown; syndication?: unknown } = {}) {
  const dom = new JSDOM(`<html data-app-env="prod"><head></head><body><main>${markup}</main></body></html>`, { url, pretendToBeVisual: true });
  const messages: Message[] = [];
  let listener: ((message: unknown, sender: unknown, respond: (answer: unknown) => void) => boolean) | null = null;
  const sendMessage = vi.fn((message: Message, callback?: (response: unknown) => void) => {
    messages.push(message);
    if (message.action === "readXPost") callback?.({ post: answers.cached ?? null });
    else if (message.action === "readXSyndication") callback?.(answers.syndication ? { ok: true, data: answers.syndication } : { ok: false, status: 404 });
    else if (message.action === "collectXThread") callback?.({ posts: [], issues: ["Reload this X page once, then open Mine again to collect the thread."] });
    else if (message.action === "showOverlayInThisTab") callback?.({ ok: true, mode: "overlay" });
    else callback?.(undefined);
  });
  runInNewContext(`${libs}\n${shareWithWindow}\n${contentScript}`, {
    window: dom.window, document: dom.window.document, URL, Node: dom.window.Node,
    chrome: { runtime: { onMessage: { addListener: (next: typeof listener) => { listener = next; }, removeListener: vi.fn() },
      sendMessage, lastError: undefined, getURL: (path: string) => path } },
    fetch: vi.fn(async () => ({ ok: false, json: async () => ({}) })), console, setTimeout, clearTimeout,
  });
  const ask = (action: string) => new Promise<Record<string, unknown>>((resolve) => {
    listener?.({ action }, {}, (answer) => resolve(answer as Record<string, unknown>));
  });
  return { dom, messages, ask };
}

describe("the content script on a page of the X web app", () => {
  it("opens the clipper with the post of the feed the page read, by the cell's ID", async () => {
    const cached = globalThis.MineXThread.feed(feedData.feed_homeLatestTimeline.response)[3];
    const { dom, messages } = webContentPage("https://x.com/home", html("xWebFeedRepostQuote"), { cached: { ...cached, id: REPOST } });
    const button = await vi.waitFor(() => {
      const found = dom.window.document.querySelector(OWNED) as HTMLButtonElement | null;
      if (!found) throw new Error("no Mine button yet");
      return found;
    });
    button.click();
    await vi.waitFor(() => expect(messages.some((message) => message.action === "showOverlayInThisTab")).toBe(true));
    expect(messages[0]).toMatchObject({ action: "readXPost", tweetId: REPOST });
    const opened = messages.find((message) => message.action === "showOverlayInThisTab");
    expect(opened?.preloaded?.article).toMatchObject({ twitterPosts: [{ id: REPOST }], threadPostCount: 1 });
    expect(String(opened?.preloaded?.article.content)).toContain("https://github.com/davila7/claude-code-templates");
    // The cached post answers: syndication is not asked.
    expect(messages.some((message) => message.action === "readXSyndication")).toBe(false);
  });

  it("reads a cell no feed delivered from syndication and the cell, and refuses by rule 7 without either", async () => {
    const syndicated = webContentPage("https://x.com/home", html("xWebFeedRepostQuote"),
      { syndication: { __typename: "Tweet", id_str: REPOST, text: "DOM3 22A /144 BPM", user: { screen_name: "lennyjpg", name: "Leander Herzog" }, mediaDetails: [] } });
    const refused = webContentPage("https://x.com/home", html("xWebFeedRepostQuote"));
    const results = [];
    for (const { dom, messages } of [syndicated, refused]) {
      const button = await vi.waitFor(() => {
        const found = dom.window.document.querySelector(OWNED) as HTMLButtonElement | null;
        if (!found) throw new Error("no Mine button yet");
        return found;
      });
      button.click();
      await vi.waitFor(() => expect(messages.some((message) => message.action === "showOverlayInThisTab")).toBe(true));
      results.push(messages.find((message) => message.action === "showOverlayInThisTab")?.preloaded?.article);
    }
    expect(String(results[0]?.content)).toContain("DOM3 22A /144 BPM");
    // The quote of the cell stays inside the post, with its author.
    expect(String(results[0]?.content)).toContain("> **Giannis Sourdis (🦉,🦉)** [@Greekdx](https://x.com/Greekdx/status/1976258492555227619)");
    expect(results[1]).toMatchObject({ content: "", unavailableReason: "Mine couldn't read this post here. Open the post and save it from its page." });
  });

  it("reads the post page's own post box when X's data gives nothing", async () => {
    const page = webContentPage(`https://x.com/Orthodox_angels/status/${PHOTO}`, html("xWebPhotoPost"));
    const article = await page.ask("extractArticleAsync");
    expect(article).toMatchObject({ threadPostCount: 1, twitterPosts: [{ id: PHOTO }] });
    expect(article.content).toBe("![](https://pbs.twimg.com/media/HB77mRXWwAkVgLX?format=jpg&name=large)");
  });

  it("marks the video of a post page's post box for the video path of the signed-in session", async () => {
    const page = webContentPage("https://x.com/GasprArt/status/2103621844733714547", html("xWebVideoPost"), { syndication: { __typename: "TweetTombstone" } });
    const article = await page.ask("extractArticleAsync");
    expect(article.twitterPosts).toMatchObject([{ id: "2103621844733714547", hasVideo: true }]);
    expect(String(article.content)).toContain("😏🪄✨🍆🍾💦⛓️‍💥😵‍💫🥵");
  });
});
