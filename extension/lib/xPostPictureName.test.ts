import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

// The name of a picture saved out of an X post (SPEC_CLIPPER.md, «Имя картинки
// из поста X», 30.11.2026): the content script reads it of the post the
// picture's element links to, by the rule that names the post itself.

// The page reader as the manifest loads it: the libraries, then content.js.
const reader = ["lib/xThread.js", "lib/twitterThreadSelection.js", "lib/twitterTweetContent.js", "lib/youtubeSource.js", "content.js"]
  .map((path) => readFileSync(`extension/${path}`, "utf8")).join("\n");
const sample = (name: string) => readFileSync(`extension/lib/${name}.fixtures.html`, "utf8");

interface PageApi {
  getXPostName(postUrl: string, src: string): string | null;
  getImageInfo(src: string): { postUrl: string | null };
}

/// A page of X with the page reader in it; `webApp` marks the web app of 19.11.2026.
function xPage(markup: string, { url = "https://x.com/home", webApp = true } = {}) {
  const dom = new JSDOM(`<html${webApp ? ' data-app-env="prod"' : ""}><body><main>${markup}</main></body></html>`,
    { url, runScripts: "outside-only" });
  // The one part of the extension's API the reader touches as it loads.
  Object.assign(dom.window, { chrome: { runtime: { onMessage: { addListener: () => undefined } } } });
  dom.window.eval(reader);
  return (dom.window as unknown as { __mineClipper: PageApi }).__mineClipper;
}

const LONG_POST = "https://x.com/thorstenball/status/2123453758394818911";
const QUOTING_POST = "https://x.com/lennyjpg/status/1976263214338883873";
const QUOTED_POST = "https://x.com/Greekdx/status/1976258492555227619";
const QUOTED_PICTURE = "https://pbs.twimg.com/amplify_video_thumb/1976258423349010432/img/mgen_u21TeuLUeOH?format=webp&name=medium";
const PHOTO_POST = "https://x.com/Orthodox_angels/status/2122728469675299093";
const PHOTO = "https://pbs.twimg.com/media/HB77mRXWwAkVgLX?format=webp&name=large";

describe("the name of a picture saved out of a post of the X web app", () => {
  it("is the first 80 characters of a long post a feed cuts with «Показать ещё»", () => {
    const name = xPage(sample("xWebFeedLongPost")).getXPostName(LONG_POST, "");
    expect(name).toBe("Spaces might be the most controversial Amp feature we've ever launched.  A lot o");
    expect(name).toHaveLength(80);
  });

  it("is @author for a post without text, on the post's own page", () => {
    const page = xPage(sample("xWebPhotoPost"), { url: PHOTO_POST });
    // The address the picture's element takes, and the name of that post.
    const postUrl = page.getImageInfo(PHOTO).postUrl;
    expect(postUrl).toBe(`${PHOTO_POST}/photo/1`);
    expect(page.getXPostName(String(postUrl), PHOTO)).toBe("@Orthodox_angels");
  });

  it("is the quoted post's for a picture of the quote, and the quoting post's for its own", () => {
    const page = xPage(sample("xWebFeedRepostQuote") + sample("xWebFeedLongPost"));
    expect(page.getImageInfo(QUOTED_PICTURE).postUrl).toBe(QUOTED_POST);
    expect(page.getXPostName(QUOTED_POST, QUOTED_PICTURE)).toBe("DOM3 22A by @lennyjpg   @nguyenwahed");
    expect(page.getXPostName(QUOTING_POST, "")).toBe("DOM3 22A /144 BPM");
  });

  it("is none for a post the page does not show and for an address that is no post of X", () => {
    const page = xPage(sample("xWebFeedLongPost"));
    expect(page.getXPostName("https://x.com/someone/status/1", "")).toBeNull();
    expect(page.getXPostName("https://x.com/thorstenball", "")).toBeNull();
    expect(page.getXPostName("https://example.com/thorstenball/status/2123453758394818911", "")).toBeNull();
  });
});

describe("the name of a picture saved out of a post of the earlier X", () => {
  const OWN_PICTURE = "https://pbs.twimg.com/media/main-one?format=jpg&name=small";
  const QUOTE_PICTURE = "https://pbs.twimg.com/media/quote-one?format=jpg&name=small";
  const feed = `
    <div data-testid="cellInnerDiv"><article data-testid="tweet">
      <div data-testid="User-Name"><a href="/a16z">@a16z</a></div>
      <a href="/a16z/status/2060036559173501349"><time datetime="2026-05-29T00:00:00Z"></time></a>
      <div data-testid="tweetText">Main post text,
on two lines.</div>
      <a href="/a16z/status/2060036559173501349/photo/1"><div data-testid="tweetPhoto"><img src="${OWN_PICTURE}"></div></a>
      <div role="link">
        <div data-testid="User-Name"><a href="/marty_kausas">@marty_kausas</a></div>
        <a href="/marty_kausas/status/2060028343315988884"><time datetime="2026-05-29T00:00:00Z"></time></a>
        <div data-testid="tweetText">Quoted post text.</div>
        <a href="/marty_kausas/status/2060028343315988884/photo/1"><div data-testid="tweetPhoto"><img src="${QUOTE_PICTURE}"></div></a>
      </div>
    </article></div>
    <div data-testid="cellInnerDiv"><article data-testid="tweet">
      <div data-testid="User-Name"><a href="/reply">@reply</a></div>
      <a href="/reply/status/900"><time datetime="2026-05-29T00:00:00Z"></time></a>
      <a href="/reply/status/900/photo/1"><div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/wordless?format=jpg&name=small"></div></a>
    </article></div>`;

  it("names each picture by the post its element links to", () => {
    const page = xPage(feed, { webApp: false });
    const own = String(page.getImageInfo(OWN_PICTURE).postUrl);
    const quoted = String(page.getImageInfo(QUOTE_PICTURE).postUrl);
    expect(own).toBe("https://x.com/a16z/status/2060036559173501349/photo/1");
    expect(quoted).toBe("https://x.com/marty_kausas/status/2060028343315988884/photo/1");
    expect(page.getXPostName(own, OWN_PICTURE)).toBe("Main post text, on two lines.");
    expect(page.getXPostName(quoted, QUOTE_PICTURE)).toBe("Quoted post text.");
    expect(page.getXPostName("https://x.com/reply/status/900", "")).toBe("@reply");
  });
});
