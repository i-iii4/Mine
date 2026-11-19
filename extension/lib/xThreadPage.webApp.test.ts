import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// The page world of the X web app of 19.11.2026 (SPEC_X_THREADS.md, «Новая
// версия веб-приложения X»): its requests go to api.x.com, and a post page
// opened directly carries its conversation in the document's stream.

const sources = ["extension/lib/xThread.js", "extension/lib/xThreadPage.js"].map((path) => readFileSync(path, "utf8"));
const data = JSON.parse(readFileSync("extension/lib/xWebData.fixtures.json", "utf8")) as Record<string, {
  queryId?: string; variables?: Record<string, unknown>; response: unknown;
}>;
const sample = (name: string) => {
  const entry = data[name];
  if (!entry) throw new Error(`no sample ${name}`);
  return entry;
};
const jsString = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/</g, "\\x3C").replace(/\n/g, "\\n")}"`;
const streamScript = (queryId: string, variables: unknown, answer: unknown) =>
  `<script data-tsr-stream-part>$R[48].next($R[50]={kind:1,requestId:3,key:${jsString(`${queryId}${JSON.stringify(variables)}`)},`
  + `result:$R[51]={kind:"Result.Ok",value:${jsString(JSON.stringify(answer))}}});document.currentScript.remove()</script>`;

interface Collected { posts: Array<{ id: string; text: string; media: Array<{ url: string }> }>; issues: string[] }
interface PageApi { post(id: string): Promise<{ id: string; text: string } | null>; collect(id: string): Promise<Collected> }

const THREAD = ["2099105293938708797", "2099105296912462179", "2099105299630354832", "2099106114575143209"];
const LAST = THREAD[3] as string;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/// A page of the web app reached after its document was parsed: the stream
/// has run, the document answers a fetch of the page with it.
function webPage(path: string, answer: (url: string, init?: RequestInit) => Response = () => json({})) {
  const fetch = vi.fn(async (input: unknown, init?: RequestInit) => answer(String(input), init));
  const document = { readyState: "complete", documentElement: { hasAttribute: (name: string) => name === "data-app-env" },
    querySelector: () => null };
  const location = { href: `https://x.com${path}`, origin: "https://x.com" };
  // The listeners of the page's window, by event.
  const listeners = new Map<string, Set<() => void>>();
  const context = createContext({
    location, document,
    fetch, XMLHttpRequest: PageXhr,
    Headers, Request, Response, URL, AbortController, setTimeout, clearTimeout,
    addEventListener: (type: string, listener: () => void) => {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
    },
    removeEventListener: (type: string, listener: () => void) => { listeners.get(type)?.delete(listener); },
  });
  context.window = context;
  for (const source of sources) runInContext(source, context);
  return { page: context.MineXThreadPage as PageApi, fetch, location, listeners,
    dispatch: (type: string) => { for (const listener of [...listeners.get(type) ?? []]) listener(); },
    request: (url: string, init?: RequestInit) => (context.fetch as typeof globalThis.fetch)(url, init),
    // A request of the page by XHR, through the wrapped prototype of this page.
    xhr: (url: string, headers: Record<string, string>, status = 200) => {
      const Xhr = context.XMLHttpRequest as typeof PageXhr;
      const request = new Xhr();
      request.open("GET", url);
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      request.status = status;
      request.send();
    } };
}

/// An XHR of the page that X answers at once with `status` and an empty object.
class PageXhr {
  status = 0;
  responseType = "";
  responseText = "{}";
  response: unknown = null;
  #listeners: Array<() => void> = [];
  open(_method: string, _url: string) {}
  setRequestHeader(_name: string, _value: string) {}
  addEventListener(_type: string, listener: () => void) { this.#listeners.push(listener); }
  send() { queueMicrotask(() => { for (const listener of this.#listeners) listener(); }); }
}

describe("requests of the X web app on api.x.com", () => {
  it("keeps the posts of its feeds, POST and GET, under their new names", async () => {
    const home = sample("feed_homeLatestTimeline").response;
    const { page, request } = webPage("/home", () => json(home));
    await request("https://api.x.com/graphql/Hq1/HomeLatestTimelineQuery", { method: "POST", body: "{}" });
    expect((await page.post("2123110677850251433"))?.text).toBe("Millennial Rationalist: I'm updating my heckin' priorinos");
    for (const operation of ["UserRepostsTimeline", "UserArticlesTweets", "BookmarkTimeline", "likesQuery"]) {
      const { page: other, request: ask } = webPage("/someone", () => json(home));
      await ask(`https://api.x.com/graphql/Q1/${operation}?variables=%7B%7D`);
      expect(await other.post("2123061989115363755"), operation).not.toBeNull();
    }
  });

  it("collects the chain from the page's own TweetDetail and leaves X's answer as it was", async () => {
    const conversation = sample("thread_ssrConversation_lastPart").response;
    const { page, request, fetch } = webPage(`/michaelmicasso/status/${LAST}`, () => json(conversation));
    const url = `https://api.x.com/graphql/vvLgkQFHLjb3oiZc8_5TcQ/TweetDetail?variables=${encodeURIComponent(JSON.stringify({ focalTweetId: LAST }))}`;
    expect(await (await request(url, { headers: { "x-csrf-token": "t" } })).json()).toEqual(conversation);
    const collected = await page.collect(LAST);
    expect(collected.posts.map((p) => p.id)).toEqual(THREAD);
    expect(collected.issues).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not take a request of another host for the page's own", async () => {
    const { page, request } = webPage(`/michaelmicasso/status/${LAST}`, () => json(sample("thread_ssrConversation_lastPart").response));
    await request(`https://api.example.com/graphql/Q/TweetDetail?variables=${encodeURIComponent(JSON.stringify({ focalTweetId: LAST }))}`);
    await request(`https://x.com/graphql/Q/TweetDetail?variables=${encodeURIComponent(JSON.stringify({ focalTweetId: LAST }))}`);
    expect((await page.collect(LAST)).posts).toEqual([]);
  });
});

describe("a post page of the X web app opened directly", () => {
  it("asks for its document once more and reads the conversation out of the stream", async () => {
    const thread = sample("thread_ssrConversation_lastPart");
    const documentText = `<!doctype html><html data-app-env="prod"><body>${streamScript(thread.queryId ?? "", thread.variables, thread.response)}</body></html>`;
    const { page, fetch } = webPage(`/i/status/${LAST}`, () => new Response(documentText, { status: 200, headers: { "content-type": "text/html" } }));
    const collected = await page.collect(LAST);
    expect(collected.posts.map((p) => p.id)).toEqual(THREAD);
    expect(collected.issues).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe(`https://x.com/i/status/${LAST}`);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ credentials: "include" });
    // The posts of the stream answer the Mine buttons of the page too.
    expect((await page.post(THREAD[0] as string))?.id).toBe(THREAD[0]);
  });

  it("gives the age-restricted post its MP4 from the stream", async () => {
    const video = sample("video_ssrConversation");
    const { page } = webPage("/GasprArt/status/2103621844733714547",
      () => new Response(streamScript(video.queryId ?? "", video.variables, video.response), { status: 200 }));
    const [post] = (await page.collect("2103621844733714547")).posts;
    expect(post?.media.map((m) => m.url)).toContain("https://video.twimg.com/amplify_video/2103618771441360896/vid/avc1/1280x720/SRz40Vsis3bFBscQ.mp4?tag=14");
  });

  // A module of the chain with a continuation: the stream holds the first part
  // and the cursor, the page's request answers the rest.
  const user = { rest_id: "7", core: { screen_name: "author", name: "Author" } };
  const tweet = (id: string, parent: string | null) => ({ __typename: "Tweet", rest_id: id, core: { user_results: { result: user } },
    details: { full_text: `part ${id}`, display_text_range: [0, 5 + id.length] }, legacy: {}, media_entities2: [], url_entities: [],
    ...(parent ? { reply_to_results: { rest_id: parent } } : {}) });
  const moduleAnswer = (posts: unknown[], cursor: string | null) => ({ data: { threaded_conversation_with_injections_v2: { instructions: [
    { __typename: "TimelineAddEntries", entries: [{ entry_id: "conversationthread-10", content: { __typename: "TimelineTimelineModule", items: [
      ...posts.map((result) => ({ entry_id: "x", item: { __typename: "TimelineTimelineItem", content: { __typename: "TimelineTweet", tweet_results: { result } } } })),
      ...(cursor ? [{ entry_id: "c", item: { __typename: "TimelineTimelineItem", content: { __typename: "TimelineTimelineCursor", cursor_type: "ShowMore", value: cursor } } }] : []),
    ] } }] },
  ] } } });

  // The page's query of the stream asked with the session of any request of
  // the page to X's API: on x.com 19.11.2026 X answered such a request 200
  // with the rest of the author's module (SPEC_X_THREADS.md, «Реализация»).
  const streamVariables = { focalTweetId: "10", cursor: null, rankingMode: null, referrer: null, withFocalTweet: true };
  const continuationPage = (requested: string[]) => (url: string) => {
    if (url.startsWith("https://x.com/author/status/10")) {
      return new Response(streamScript("Qd", streamVariables, moduleAnswer([tweet("10", null)], "MORE")), { status: 200 });
    }
    requested.push(url);
    return json(new URL(url).searchParams.get("variables")?.includes("MORE")
      ? moduleAnswer([tweet("11", "10"), tweet("12", "11")], null) : { data: {} });
  };

  it("loads a continuation of the chain by the stream's query with the session of the page", async () => {
    const requested: string[] = [];
    const { page, request, fetch } = webPage("/author/status/10", continuationPage(requested));
    // Any request of the page to X's API carries its session.
    await request("https://api.x.com/graphql/Nb/fetchNotificationBadgeCountsQuery?variables=%7B%7D", { headers: { "x-csrf-token": "kept-in-the-page" } });
    const collected = await page.collect("10");
    expect(collected.posts.map((p) => p.id)).toEqual(["10", "11", "12"]);
    expect(collected.issues).toEqual([]);
    const continuation = fetch.mock.calls.find(([url]) => String(url).includes("MORE"));
    const asked = new URL(String(continuation?.[0]));
    expect(asked.origin + asked.pathname).toBe("https://api.x.com/graphql/Qd/TweetDetail");
    expect(JSON.parse(asked.searchParams.get("variables") ?? "{}")).toEqual({ ...streamVariables, cursor: "MORE" });
    expect(new Headers(continuation?.[1]?.headers).get("x-csrf-token")).toBe("kept-in-the-page");
    expect(continuation?.[1]).toMatchObject({ credentials: "include" });
  });

  it("keeps the variables of this post when the page asked for another post", async () => {
    const requested: string[] = [];
    const { page, request, fetch } = webPage("/author/status/10", continuationPage(requested));
    await request(`https://api.x.com/graphql/Qd/TweetDetail?variables=${encodeURIComponent(JSON.stringify({ focalTweetId: "99", referrer: "profile", rankingMode: "Relevance", withFocalTweet: false }))}`,
      { headers: { "x-csrf-token": "kept-in-the-page" } });
    expect((await page.collect("10")).posts.map((p) => p.id)).toEqual(["10", "11", "12"]);
    const continuation = fetch.mock.calls.find(([url]) => String(url).includes("MORE"));
    expect(JSON.parse(new URL(String(continuation?.[0])).searchParams.get("variables") ?? "{}")).toEqual({ ...streamVariables, cursor: "MORE" });
  });

  it("takes no session from a request to another host", async () => {
    vi.useFakeTimers();
    try {
      const requested: string[] = [];
      const { page, request } = webPage("/author/status/10", continuationPage(requested));
      await request("https://api.example.com/graphql/Nb/fetchNotificationBadgeCountsQuery", { headers: { "x-csrf-token": "elsewhere" } });
      const collecting = page.collect("10");
      await vi.advanceTimersByTimeAsync(15_000);
      const collected = await collecting;
      expect(collected.posts.map((p) => p.id)).toEqual(["10"]);
      expect(collected.issues).toEqual(["X gave this page no request to load the rest of this thread."]);
      expect(requested).toEqual(["https://api.example.com/graphql/Nb/fetchNotificationBadgeCountsQuery"]);
    } finally { vi.useRealTimers(); }
  });

  it("makes up no request: without one of the page within the deadline the chain stays partial", async () => {
    vi.useFakeTimers();
    try {
      const stream = streamScript("Qd", { focalTweetId: "10", cursor: null }, moduleAnswer([tweet("10", null)], "MORE"));
      const { page, fetch } = webPage("/author/status/10", () => new Response(stream, { status: 200 }));
      const collecting = page.collect("10");
      await vi.advanceTimersByTimeAsync(15_000);
      const collected = await collecting;
      expect(collected.posts.map((p) => p.id)).toEqual(["10"]);
      expect(collected.issues).toEqual(["X gave this page no request to load the rest of this thread."]);
      // Only the document was asked for.
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  // Finding 1 of the second review (19.11.2026): a clipper opened before the
  // page's first request to X's API waits for it within the deadline.
  it("waits for the page's first request to X's API when the session is not there yet", async () => {
    const requested: string[] = [];
    const { page, request, fetch } = webPage("/author/status/10", continuationPage(requested));
    const collecting = page.collect("10");
    setTimeout(() => void request("https://api.x.com/graphql/Nb/fetchNotificationBadgeCountsQuery?variables=%7B%7D",
      { headers: { "x-csrf-token": "came-later" } }), 300);
    const collected = await collecting;
    expect(collected.posts.map((p) => p.id)).toEqual(["10", "11", "12"]);
    expect(collected.issues).toEqual([]);
    const continuation = fetch.mock.calls.find(([url]) => String(url).includes("MORE"));
    expect(new Headers(continuation?.[1]?.headers).get("x-csrf-token")).toBe("came-later");
  });

  // Finding 2: the session from a request of the page by XHR.
  it("takes the session from a request of the page by XHR", async () => {
    const requested: string[] = [];
    const { page, xhr, fetch } = webPage("/author/status/10", continuationPage(requested));
    xhr("https://api.x.com/graphql/Nb/fetchNotificationBadgeCountsQuery?variables=%7B%7D", { "x-csrf-token": "by-xhr" });
    const collected = await page.collect("10");
    expect(collected.posts.map((p) => p.id)).toEqual(["10", "11", "12"]);
    const continuation = fetch.mock.calls.find(([url]) => String(url).includes("MORE"));
    expect(new Headers(continuation?.[1]?.headers).get("x-csrf-token")).toBe("by-xhr");
  });

  // Finding 3: only a request X answered with success makes the session,
  // and the headers of that one request stay with it.
  it("takes no session from a request X refused, by fetch or XHR", async () => {
    const requested: string[] = [];
    const answer = continuationPage(requested);
    const { page, request, xhr, fetch } = webPage("/author/status/10",
      (url) => url.includes("/Nb/") ? new Response("{}", { status: 401 }) : answer(url));
    await request("https://api.x.com/graphql/Nb/fetchNotificationBadgeCountsQuery", { headers: { "x-csrf-token": "refused" } });
    xhr("https://api.x.com/graphql/Nx/fetchNotificationBadgeCountsQuery", { "x-csrf-token": "refused-xhr" }, 401);
    const collecting = page.collect("10");
    setTimeout(() => void request("https://api.x.com/graphql/Ok/exploreSidebarQuery", { headers: { "x-csrf-token": "accepted" } }), 300);
    expect((await collecting).posts.map((p) => p.id)).toEqual(["10", "11", "12"]);
    const continuation = fetch.mock.calls.find(([url]) => String(url).includes("MORE"));
    expect(new Headers(continuation?.[1]?.headers).get("x-csrf-token")).toBe("accepted");
  });

  it("sends the continuation without the body type and transaction ID of the request the session came from", async () => {
    const requested: string[] = [];
    const { page, request, fetch } = webPage("/author/status/10", continuationPage(requested));
    await request("https://api.x.com/graphql/Hq/HomeLatestTimelineQuery", { method: "POST", body: "{}",
      headers: { "content-type": "application/json", "x-client-transaction-id": "for-the-post", "x-csrf-token": "kept" } });
    expect((await page.collect("10")).posts.map((p) => p.id)).toEqual(["10", "11", "12"]);
    const continuation = fetch.mock.calls.find(([url]) => String(url).includes("MORE"));
    expect([...new Headers(continuation?.[1]?.headers).keys()]).toEqual(["x-csrf-token"]);
  });

  // Finding 4: the document asked once more is the one the collection started at.
  it("asks for no document of another address when the page changed before", async () => {
    const thread = sample("thread_ssrConversation_lastPart");
    const documentText = streamScript(thread.queryId ?? "", thread.variables, thread.response);
    const { page, fetch, location } = webPage(`/i/status/${LAST}`, () => new Response(documentText, { status: 200 }));
    const collecting = page.collect(LAST);
    location.href = "https://x.com/someone/status/55";
    expect(await collecting).toEqual({ posts: [], issues: ["The page changed. Open the clipper again."] });
    expect(fetch).not.toHaveBeenCalled();
  });
  // Finding of the third review (19.11.2026): a collection waiting for the
  // session ends as soon as the app leaves the post, not at the deadline.
  describe("a collection waiting for the session when the app leaves the post", () => {
    const waitingPage = () => {
      const requested: string[] = [];
      const page = webPage("/author/status/10", continuationPage(requested));
      let settled: Collected | null = null;
      const collecting = page.page.collect("10").then((collected) => { settled = collected; return collected; });
      return { ...page, collecting, settled: () => settled };
    };
    const changed = { posts: [], issues: ["The page changed. Open the clipper again."] };
    const left = (listeners: Map<string, Set<() => void>>) => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);

    it("ends at the next look at the address after pushState, which fires no event", async () => {
      vi.useFakeTimers();
      try {
        const { collecting, settled, location, listeners } = waitingPage();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(settled()).toBeNull();
        location.href = "https://x.com/someone/status/55";
        await vi.advanceTimersByTimeAsync(300);
        expect(settled()).toEqual(changed);
        await collecting;
        expect(vi.getTimerCount()).toBe(0);
        expect(left(listeners)).toBe(0);
      } finally { vi.useRealTimers(); }
    });

    it("ends at once at popstate and at the page's next request", async () => {
      vi.useFakeTimers();
      try {
        const back = waitingPage();
        await vi.advanceTimersByTimeAsync(2_000);
        back.location.href = "https://x.com/home";
        back.dispatch("popstate");
        await vi.advanceTimersByTimeAsync(0);
        expect(back.settled()).toEqual(changed);
        const asked = waitingPage();
        await vi.advanceTimersByTimeAsync(2_000);
        asked.location.href = "https://x.com/home";
        void asked.request("https://api.x.com/graphql/Hq/HomeLatestTimelineQuery", { method: "POST", body: "{}" });
        await vi.advanceTimersByTimeAsync(0);
        expect(asked.settled()).toEqual(changed);
        await Promise.all([back.collecting, asked.collecting]);
        expect(vi.getTimerCount()).toBe(0);
        expect(left(back.listeners) + left(asked.listeners)).toBe(0);
      } finally { vi.useRealTimers(); }
    });

    it("still waits while the page stays, and leaves nothing behind once the session comes", async () => {
      vi.useFakeTimers();
      try {
        const { collecting, settled, request, listeners } = waitingPage();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(settled()).toBeNull();
        void request("https://api.x.com/graphql/Nb/fetchNotificationBadgeCountsQuery?variables=%7B%7D", { headers: { "x-csrf-token": "came-later" } });
        await vi.advanceTimersByTimeAsync(0);
        expect((await collecting).posts.map((p) => p.id)).toEqual(["10", "11", "12"]);
        expect(vi.getTimerCount()).toBe(0);
        expect(left(listeners)).toBe(0);
      } finally { vi.useRealTimers(); }
    });
  });
});
