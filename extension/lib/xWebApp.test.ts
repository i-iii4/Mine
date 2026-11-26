import { readFileSync } from "node:fs";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmAutolinkLiteralFromMarkdown } from "mdast-util-gfm-autolink-literal";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preprocessWikilinks } from "@/lib/markdownWikilinks";
import { parseReadingSyntax } from "@/lib/reading/syntax";
import "./xThread.js";
import "./twitterThreadSelection.js";
import "./twitterTweetContent.js";
import "./xLongformArticleExtraction.js";

// The X web app of 19.11.2026 (SPEC_X_THREADS.md, «Новая версия
// веб-приложения X»): its answers, the stream of its document and the post
// boxes of its posts, read from the samples taken that day.

const api = globalThis.MineXThread;
const data = JSON.parse(readFileSync("extension/lib/xWebData.fixtures.json", "utf8")) as Record<string, {
  queryId?: string; variables?: Record<string, unknown>; response: unknown;
}>;
const sample = (name: string) => {
  const entry = data[name];
  if (!entry) throw new Error(`no sample ${name}`);
  return entry;
};
// The samples of the web app's post boxes, by the paths the registry binds.
const SAMPLES = {
  xWebPhotoPost: "extension/lib/xWebPhotoPost.fixtures.html",
  xWebVideoPost: "extension/lib/xWebVideoPost.fixtures.html",
  xWebFeedRepostQuote: "extension/lib/xWebFeedRepostQuote.fixtures.html",
  xWebFeedLongPost: "extension/lib/xWebFeedLongPost.fixtures.html",
  xWebArticle: "extension/lib/xWebArticle.fixtures.html",
} as const;
const html = (name: keyof typeof SAMPLES) => readFileSync(SAMPLES[name], "utf8");

/** A JavaScript string literal the way the stream writes one (seroval). */
const jsString = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/</g, "\\x3C")
  .replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")}"`;
/** One script of the document's stream carrying `answer`. */
function streamScript(queryId: string, variables: unknown, answer: unknown, index = 48) {
  return `$R[${index}].next($R[${index + 2}]={kind:1,requestId:3,key:${jsString(`${queryId}${JSON.stringify(variables)}`)},`
    + `result:$R[${index + 3}]={kind:"Result.Ok",value:${jsString(JSON.stringify(answer))}}});document.currentScript.remove()`;
}

function showWebPage(markup: string) {
  document.documentElement.setAttribute("data-app-env", "prod");
  document.body.innerHTML = `<main>${markup}</main>`;
}
afterEach(() => {
  document.documentElement.removeAttribute("data-app-env");
  document.body.innerHTML = "";
});

const PHOTO_ID = "2122728469675299093";
const VIDEO_ID = "2103621844733714547";
const THREAD = ["2099105293938708797", "2099105296912462179", "2099105299630354832", "2099106114575143209"];

describe("answers of the X web app", () => {
  it("reads a post with a photo from the stream of its page", () => {
    const page = api.page(sample("photo_ssrConversation").response);
    const post = page.posts.find((p) => p.id === PHOTO_ID);
    expect(post).toMatchObject({ authorId: "1949166438075224064", handle: "Orthodox_angels", name: "Angel enjoyer",
      parentId: null, text: "", incomplete: false, mediaComplete: true,
      media: [{ kind: "image", url: "https://pbs.twimg.com/media/HB77mRXWwAkVgLX.jpg", poster: "https://pbs.twimg.com/media/HB77mRXWwAkVgLX.jpg" }] });
    // The earlier reader gave no post of this answer (19.11.2026).
    expect(page.posts.length).toBeGreaterThan(0);
  });

  it("gives an age-restricted post its MP4 of the best bitrate and its GIF", () => {
    const [post] = api.page(sample("video_ssrConversation").response).posts;
    expect(post?.id).toBe(VIDEO_ID);
    expect(post?.text).toBe("😏🪄✨🍆🍾💦⛓️‍💥😵‍💫🥵");
    expect(post?.media).toEqual([
      { kind: "video", url: "https://video.twimg.com/amplify_video/2103618771441360896/vid/avc1/1280x720/SRz40Vsis3bFBscQ.mp4?tag=14",
        poster: "https://pbs.twimg.com/amplify_video_thumb/2103618771441360896/img/S3Q12YRWjxuEvwWU.jpg" },
      { kind: "video", url: "https://video.twimg.com/tweet_video/HTGOUI-a8AA8ROt.mp4", poster: "https://pbs.twimg.com/tweet_video_thumb/HTGOUI-a8AA8ROt.jpg" },
    ]);
    expect(post).toMatchObject({ hasVideo: true, mediaComplete: true, incomplete: false });
  });

  it("collects the four parts of the author's chain and leaves the replies out", () => {
    const page = api.page(sample("thread_ssrConversation_lastPart").response);
    const chain = api.select(page.posts, THREAD[3] as string);
    expect(chain.posts.map((p) => p.id)).toEqual(THREAD);
    expect(chain.posts.map((p) => p.parentId)).toEqual([null, ...THREAD.slice(0, 3)]);
    expect(chain.issues).toEqual([]);
    // The parts stand as entries of their own: no continuation of the chain to load.
    expect(api.continuations([page], THREAD[3] as string).cursors).toEqual([]);
    // The module of another reply keeps its ShowMore and its ownership.
    expect(page.cursors).toContainEqual({ value: "CURSOR_ShowMore_1", direction: "ShowMore", moduleId: "conversationthread-2099431133154824359" });
  });

  it("adds a continuation to its module", () => {
    const page = api.page(sample("thread_tweetDetail_showMore").response);
    expect(page.modules).toEqual([{ id: "conversationthread-2099431133154824359", postIds: ["2099734073841201364"], unavailable: false }]);
    expect(page.posts[0]?.parentId).toBe("2099492222098169936");
  });

  it("reads a feed: the reposted post, a quote, a long post whole, a link by its address", () => {
    const posts = api.feed(sample("feed_homeLatestTimeline").response);
    expect(posts.map((p) => p.id)).toEqual(["2123110677850251433", "2123157658236559635", "2123095547913326779", "2123061989115363755"]);
    const [repost, quote, long, link] = posts;
    expect(repost?.handle).toBe("zetalyrae");
    expect(quote?.quote).toMatchObject({ id: "2123057536287068625", handle: "firstpost", name: "Firstpost" });
    expect(long?.text.endsWith("MANUALLY TYPE in the directory to trust.\n\nGood lord.")).toBe(true);
    expect(link?.text).toBe("So close to 34K stars on github! ⭐\n\nSharing the repo here if anyone wants to help:\n\nhttps://github.com/davila7/claude-code-templates");
    expect(link?.media).toEqual([{ kind: "image", url: "https://pbs.twimg.com/media/HXahoGwWUAAN9zG.jpg", poster: "https://pbs.twimg.com/media/HXahoGwWUAAN9zG.jpg" }]);
  });

  it("reads the answer for one post", () => {
    expect(api.feed(sample("photo_ssrTweetResultByRestId").response).map((p) => p.id)).toEqual([PHOTO_ID]);
  });

  it("drops the short link of a medium from the note of a long post", () => {
    const answer = { data: { tweet_result_by_rest_id: { result: { __typename: "Tweet", rest_id: "5",
      core: { user_results: { result: { rest_id: "7", core: { screen_name: "a", name: "A" } } } },
      details: { full_text: "Long start https://t.co/media1", display_text_range: [0, 10] },
      note_tweet: { note_tweet_results: { result: { text: "Long start and its end https://t.co/media1", entity_set: { urls: [] } } } },
      media_entities2: [{ type: "photo", media_url_https: "https://pbs.twimg.com/media/A.jpg", indices: [11, 31] }],
      url_entities: [] } } } };
    expect(api.feed(answer)[0]?.text).toBe("Long start and its end");
  });
});

describe("the stream of a document of the X web app", () => {
  it("reads every answer of the scripts, keys and values as JavaScript strings", () => {
    const photo = sample("photo_ssrConversation");
    const text = [
      streamScript(photo.queryId ?? "", photo.variables, photo.response),
      // Another stream entry that is no GraphQL answer is skipped.
      '$R[9].next($R[10]={kind:1,key:"loader",result:$R[11]={kind:"Result.Ok",value:"not json"}})',
      streamScript("Q2", { restId: "1" }, { data: { s: 'a "q" </script> \u2028 \\ end\n' } }, 60),
    ].join(";");
    const answers = api.documentStream(text);
    expect(answers.map((a) => a.queryId)).toEqual(["gKu0Ai2jl-IuhdvtCmWj_g", "Q2"]);
    expect(answers[0]?.variables.focalTweetId).toBe(PHOTO_ID);
    expect(answers[0]?.data).toEqual(photo.response);
    expect(answers[1]?.data).toEqual({ data: { s: 'a "q" </script> \u2028 \\ end\n' } });
  });

  it("reads the stream out of the whole document, other scripts around it", () => {
    const video = sample("video_ssrConversation");
    const documentText = `<!doctype html><html data-app-env="prod"><head><script>self.$R=[]</script></head><body>`
      + `<script data-tsr-stream-part>${streamScript(video.queryId ?? "", video.variables, video.response)}</script>`
      + `<script>var key = "x";</script></body></html>`;
    const [answer] = api.documentStream(documentText);
    expect(api.page(answer?.data).posts[0]?.id).toBe(VIDEO_ID);
  });

  it("tells the web app by its document", () => {
    const doc = document.implementation.createHTMLDocument("x");
    expect(api.isWebApp(doc)).toBe(false);
    doc.documentElement.setAttribute("data-app-env", "prod");
    expect(api.isWebApp(doc)).toBe(true);
    const scripted = document.implementation.createHTMLDocument("x");
    scripted.head.innerHTML = '<script src="https://abs.twimg.com/x-web/x-web/entry-client-iXH1CZ1v.js"></script>';
    expect(api.isWebApp(scripted)).toBe(true);
  });
});

describe("the post box of a post of the X web app", () => {
  const selection = globalThis.MineTwitterThreadSelection;
  const content = globalThis.MineTwitterTweetContent;

  it("finds the post by its own time link and reads its picture at its large size", () => {
    showWebPage(html("xWebPhotoPost"));
    const article = selection.webPostArticle(document, PHOTO_ID);
    expect(article?.localName).toBe("article");
    expect(selection.webTweetIdentity(article as Element)).toMatchObject({ tweetId: PHOTO_ID, handle: "orthodox_angels" });
    expect(content.extractTweetContentParts(article as Element)).toEqual({ mainText: "", hasVideo: false, quotes: [],
      media: ["https://pbs.twimg.com/media/HB77mRXWwAkVgLX?format=jpg&name=large"] });
  });

  it("finds the post among its ancestors, not the first post box of the page", () => {
    const ancestor = html("xWebPhotoPost").replaceAll(PHOTO_ID, "2000000000000000001");
    showWebPage(`${ancestor}${html("xWebVideoPost")}`);
    const article = selection.webPostArticle(document, VIDEO_ID);
    expect(article).not.toBe(document.querySelector("article"));
    expect(selection.webTweetIdentity(article as Element)?.tweetId).toBe(VIDEO_ID);
  });

  it("reads a video under blob: as a video to ask for and a GIF by its MP4", () => {
    showWebPage(html("xWebVideoPost"));
    const parts = content.extractTweetContentParts(selection.webPostArticle(document, VIDEO_ID) as Element);
    expect(parts.mainText).toBe("😏🪄✨🍆🍾💦⛓️‍💥😵‍💫🥵");
    expect(parts.hasVideo).toBe(true);
    expect(parts.media).toEqual(["https://video.twimg.com/tweet_video/HTGOUI-a8AA8ROt.mp4"]);
  });

  it("reads a repost cell: the reposted post's text and its quote with author, not the quote's text as the post's", () => {
    showWebPage(html("xWebFeedRepostQuote"));
    const inner = document.querySelector("article article") as Element;
    const parts = content.extractTweetContentParts(inner);
    expect(parts.mainText).toBe("DOM3 22A /144 BPM");
    expect(parts.hasVideo).toBe(true);
    expect(parts.quotes).toHaveLength(1);
    expect(parts.quotes[0]).toMatchObject({ tweetId: "1976258492555227619", handle: "Greekdx", name: "Giannis Sourdis (🦉,🦉)", hasVideo: true });
    expect(parts.quotes[0]?.text.startsWith("DOM3 22A by @lennyjpg")).toBe(true);
  });

  it("leaves X's Show more out of a long post's text", () => {
    showWebPage(html("xWebFeedLongPost"));
    const parts = content.extractTweetContentParts(document.querySelector("article") as Element);
    expect(parts.mainText).toContain("How do I use spaces?");
    expect(parts.mainText).not.toContain("Показать ещё");
  });

  it("writes a link of the text with the whole address X keeps in its title", () => {
    showWebPage(`<article><div><a href="/a/status/5">1h</a></div><div dir="auto" class="text-body whitespace-pre-wrap"><span>Watch `
      + `<a href="https://t.co/abc" title="https://youtu.be/lFoVVKJKTNY?is=1" target="_blank">youtu.be/lFoVVKJKTNY?is…</a> `
      + `with <a href="/lennyjpg">@lennyjpg</a></span></div></article>`);
    expect(content.extractTweetContentParts(document.querySelector("article") as Element).mainText)
      .toBe("Watch [youtu.be/lFoVVKJKTNY?is…](https://youtu.be/lFoVVKJKTNY?is=1) with @lennyjpg");
  });

  it("leaves the earlier X's reading of a post as it was", () => {
    document.body.innerHTML = '<article data-testid="tweet"><div data-testid="User-Name"><a href="/a"><span>@a</span></a>'
      + '<a href="/a/status/5"><time>1h</time></a></div><div data-testid="tweetText"><span>old post</span></div></article>';
    expect(content.extractTweetContentParts(document.querySelector("article") as Element).mainText).toBe("old post");
  });
});

describe("an article of the X web app", () => {
  const extract = () => globalThis.MineXLongformArticleExtraction.extractXLongformArticle({
    document, locationHref: "https://x.com/DaveShapi/status/2123194511329304615", fallbackTitle: "og title", fallbackByline: null });

  it("reads its title and its whole body, links, headings, quotes, lists and figures in their order", () => {
    showWebPage(`<article><a href="/DaveShapi/status/2123194511329304615">1h</a><h1>The post-labor economy</h1>`
      + `<div data-article-part="body"><div class="x-article-body"><div data-article-body-html>`
      + `<p>First <strong>bold</strong> paragraph with <a href="https://example.com/a">a link</a>.</p>`
      + `<h3>A heading</h3><figure><img src="https://pbs.twimg.com/media/ART1?format=jpg&amp;name=small"></figure>`
      + `<blockquote><p>Quoted words.</p></blockquote><ul><li>one</li><li>two</li></ul><p>Last paragraph.</p>`
      + `</div></div></div></article>`);
    expect(extract()).toEqual({ status: "article", article: {
      title: "The post-labor economy", byline: "@DaveShapi", embeddedVideos: [],
      content: "First **bold** paragraph with [a link](https://example.com/a).\n\n### A heading\n\n"
        + "![](https://pbs.twimg.com/media/ART1?format=jpg&name=large)\n\n> Quoted words.\n\n- one\n- two\n\nLast paragraph.",
      excerpt: expect.stringContaining("First bold paragraph") } });
  });

  const articlePage = (body: string) => showWebPage(`<article><a href="/DaveShapi/status/2123194511329304615">1h</a><h1>The post-labor economy</h1>`
    + `<div data-article-part="body"><div class="x-article-body"><div data-article-body-html>${body}</div></div></div></article>`);

  // X marks bold as <b><strong> and bold italics as <i><b><strong> (x.com, 19.11.2026).
  it("gives nested marks of one kind one mark, and a bold heading none", () => {
    articlePage(`<h3><b><strong>Post-Labor Economics</strong></b></h3>`
      + `<p>Plain <b><strong>bold words</strong></b> and <i><b><strong>Post-Labor Economics</strong></b></i>, then <i><em>italics</em></i>.</p>`
      + `<p><b><strong>Bold </strong></b>start, <i>it<b>a</b>lic</i>.</p>`
      + `<figure><img src="https://pbs.twimg.com/media/ART1?format=jpg&amp;name=small"><figcaption><i>A <b>caption</b></i></figcaption></figure>`);
    expect(extract()?.article.content).toBe("### Post-Labor Economics\n\n"
      + "Plain **bold words** and ***Post-Labor Economics***, then *italics*.\n\n"
      + "**Bold** start, *it**a**lic*.\n\n"
      + "![](https://pbs.twimg.com/media/ART1?format=jpg&name=large)\n\n*A **caption***");
  });

  it("reads an article of pictures alone as an article", () => {
    articlePage(`<figure><img src="https://pbs.twimg.com/media/ART1?format=jpg&amp;name=small"></figure>`
      + `<figure><img src="https://pbs.twimg.com/media/ART2?format=jpg&amp;name=small"></figure>`);
    expect(extract()).toEqual({ status: "article", article: { title: "The post-labor economy", byline: "@DaveShapi", embeddedVideos: [], excerpt: "",
      content: "![](https://pbs.twimg.com/media/ART1?format=jpg&name=large)\n\n![](https://pbs.twimg.com/media/ART2?format=jpg&name=large)" } });
  });

  it("gives an article body with nothing in it the empty state", () => {
    articlePage(`<p> </p>`);
    expect(extract()?.status).toBe("empty");
  });

  // The second independent review (19.11.2026), findings 5–10. Markdown is
  // checked the way CommonMark reads it (micromark, under the app's remark).

  const compact = (text: string) => text.replace(/\s+/g, " ").trim();
  /** Each letter and digit of `root` with its marks, `b` bold and `i` italic. */
  type Marked = Array<[string, string]>;
  const domMarks = (root: Element, italic = false): Marked => {
    const marked: Marked = [];
    // A heading keeps no marks (the earlier reader's headings keep none).
    const walk = (node: Node, bold: boolean, slanted: boolean, plain: boolean) => {
      if (node.nodeType === Node.TEXT_NODE) {
        for (const char of node.nodeValue ?? "") if (/[\p{L}\p{N}]/u.test(char)) marked.push([char, `${bold ? "b" : ""}${slanted ? "i" : ""}`]);
        return;
      }
      if (!(node instanceof Element) || node.localName === "code") return;
      const tag = node.localName;
      const flat = plain || /^h[1-6]$/.test(tag);
      for (const child of node.childNodes) {
        walk(child, !flat && (bold || tag === "b" || tag === "strong"),
          !flat && (slanted || tag === "i" || tag === "em" || tag === "figcaption"), flat);
      }
    };
    walk(root, false, italic, false);
    return marked;
  };
  interface MdNode { type: string; value?: string; children?: MdNode[] }
  const markdownMarks = (markdown: string): Marked => {
    const marked: Marked = [];
    const walk = (node: MdNode, bold: boolean, slanted: boolean) => {
      if (node.type === "text") {
        for (const char of node.value ?? "") if (/[\p{L}\p{N}]/u.test(char)) marked.push([char, `${bold ? "b" : ""}${slanted ? "i" : ""}`]);
        return;
      }
      for (const child of node.children ?? []) walk(child, bold || node.type === "strong", slanted || node.type === "emphasis");
    };
    walk(fromMarkdown(markdown) as MdNode, false, false);
    return marked;
  };
  /** The text of every text node of the Markdown as CommonMark reads it. */
  const markdownText = (markdown: string) => {
    const texts: string[] = [];
    const walk = (node: MdNode) => {
      if (node.type === "text") texts.push(node.value ?? "");
      for (const child of node.children ?? []) walk(child);
    };
    walk(fromMarkdown(markdown) as MdNode);
    return texts.join("");
  };

  it("takes the body of this post only from its post box, not the one body of another post", () => {
    showWebPage(`<article><a href="/other/status/100">1h</a><h1>Someone's article</h1><div data-article-body-html><p>Body of the other post's article.</p></div></article>`
      + `<article><a href="/DaveShapi/status/2123194511329304615">1h</a><div dir="auto" class="whitespace-pre-wrap">My short reply</div></article>`);
    expect(extract()).toBeNull();
  });

  it("reads a container with text and inline pieces as one paragraph, its HTML block children as Markdown blocks", () => {
    articlePage(`<div>Hello <b>world</b> end</div><div><span>Hello </span><span><b>world</b></span><span> again</span></div>`
      + `<blockquote>Quote text <b>bold</b> tail</blockquote><div>Lead <p>inner paragraph</p> tail</div>`);
    expect(extract()?.article.content).toBe("Hello **world** end\n\nHello **world** again\n\n> Quote text **bold** tail\n\n"
      + "Lead\n\ninner paragraph\n\ntail");
  });

  it("gives neighbouring pieces one mark each, which CommonMark reads as X shows them", () => {
    articlePage(`<p><b><strong>one</strong></b><s><b><strong>two</strong></b></s> x</p><p><i>one</i><i>two</i></p>`);
    expect(extract()?.article.content).toBe("**onetwo** x\n\n*onetwo*");
    const pieces = ["plain", "<b><strong>bold</strong></b>", "<i><em>slant</em></i>", "<i><b><strong>both</strong></b></i>",
      '<a href="https://example.com/l">link</a>', '<b><strong><a href="https://example.com/m">boldlink</a></strong></b>', "<b>Note:</b>"];
    for (const first of pieces) {
      for (const second of pieces) {
        for (const between of ["", " ", "<span> </span>"]) {
          articlePage(`<p>lead ${first}${between}${second} tail</p>`);
          const body = document.querySelector("[data-article-body-html]") as Element;
          const markdown = extract()?.article.content ?? "";
          expect(markdownMarks(markdown), `${first}${between}${second} → ${markdown}`).toEqual(domMarks(body));
          expect(markdownText(markdown), `${first}${between}${second} → ${markdown}`).not.toContain("*");
        }
      }
    }
  });

  it("keeps the spaces at the edges of a link outside it", () => {
    articlePage(`<p>see<a href="https://example.com/a"> the link </a>here</p>`);
    expect(extract()?.article.content).toBe("see [the link](https://example.com/a) here");
  });

  it("keeps the paragraphs of a list item apart and a nested list nested", () => {
    articlePage(`<ul><li><p>first</p><p>second</p></li><li>third <ul><li>nested</li></ul></li></ul><ol start="3"><li>a</li><li>b</li></ol>`);
    const markdown = extract()?.article.content ?? "";
    expect(markdown).toBe("- first\n\n  second\n- third\n  - nested\n\n3. a\n4. b");
    const tree = fromMarkdown(markdown) as MdNode;
    expect(tree.children?.map((node) => node.type)).toEqual(["list", "list"]);
    expect(tree.children?.[0]?.children?.[0]?.children?.map((node) => node.type)).toEqual(["paragraph", "paragraph"]);
    expect(tree.children?.[0]?.children?.[1]?.children?.map((node) => node.type)).toEqual(["paragraph", "list"]);
  });

  it("gives code its text without marks, in a fence longer than its backticks", () => {
    articlePage("<p>run <code>a  *b*  c</code> and <code>x`y</code> and <code><b>k</b></code></p><pre><code>a ``` b</code></pre>");
    const markdown = extract()?.article.content ?? "";
    expect(markdown).toBe("run `a  *b*  c` and ``x`y`` and `k`\n\n````\na ``` b\n````");
    const tree = fromMarkdown(markdown) as MdNode;
    expect(tree.children?.[0]?.children?.filter((node) => node.type === "inlineCode").map((node) => node.value)).toEqual(["a  *b*  c", "x`y", "k"]);
    expect(tree.children?.[1]).toMatchObject({ type: "code", value: "a ``` b" });
  });

  // The article of x.com/DaveShapi/status/2123194511329304615 as X served it
  // on 19.11.2026, its text replaced by placeholders of the same length.
  it("reads the sample of a real article of the web app into the Markdown CommonMark shows as X does", () => {
    showWebPage(html("xWebArticle"));
    const result = extract();
    expect(result?.status).toBe("article");
    const markdown = result?.article.content ?? "";
    const body = document.querySelector("[data-article-body-html]") as Element;
    expect(result?.article.title).toBe(compact(document.querySelector("h1")?.textContent ?? ""));
    const tree = fromMarkdown(markdown) as MdNode;
    const kinds = (tree.children ?? []).map((node) => node.type === "heading" ? "h" : node.type === "paragraph" && node.children?.every((c) => c.type === "image") ? "img" : node.type);
    const expected = [...body.children].flatMap((child) => child.localName === "h3" ? ["h"] : child.localName === "p" ? ["paragraph"]
      : child.localName === "blockquote" ? ["blockquote"] : child.localName === "ul" ? ["list"] : child.localName === "figure" ? ["img", "paragraph"] : [child.localName]);
    expect(kinds).toEqual(expected);
    expect(markdownMarks(markdown)).toEqual(domMarks(body));
    expect(markdownText(markdown)).not.toContain("*");
    // The headings are as X shows them, without the bold of their marks.
    expect(markdown).toMatch(/^### X{1}x+ X{1}x+/m);
    expect(markdown).not.toMatch(/^### \*/m);
    expect((tree.children ?? []).find((node) => node.type === "list")?.children).toHaveLength(4);
    expect(markdown.match(/!\[\]\(https:\/\/pbs\.twimg\.com\/media\/[\w]+\.jpg\)/g)).toHaveLength(3);
  });

  it("leaves a post without an article body to the reading of posts", () => {
    showWebPage(html("xWebPhotoPost"));
    expect(globalThis.MineXLongformArticleExtraction.extractXLongformArticle({
      document, locationHref: `https://x.com/Orthodox_angels/status/${PHOTO_ID}` })).toBeNull();
  });
});

// The third independent review (19.11.2026): the Markdown of an article is
// right on any inline markup. CommonMark (micromark, the parser of the app)
// gives each character the bold, italics, code and link it has on the page,
// and the text holds no sign of Markdown; the reading of the app (wikilinks,
// GFM, `$…$`, `==…==`) reads the same.
describe("the Markdown of an article of the X web app on any markup", () => {
  const extract = () => globalThis.MineXLongformArticleExtraction.extractXLongformArticle({
    document, locationHref: "https://x.com/DaveShapi/status/2123194511329304615" })?.article.content ?? "";
  const articlePage = (body: string) => showWebPage(`<article><a href="/DaveShapi/status/2123194511329304615">1h</a><h1>Title</h1>`
    + `<div data-article-body-html>${body}</div></article>`);
  const markdownOf = (body: string) => { articlePage(body); return extract(); };

  /** A character with its marks, a line break, or a picture. `auto`: a link remark-gfm makes of an address of the text. */
  type Piece = { kind: "char"; char: string; bold: boolean; italic: boolean; code: boolean; href: string | null; auto?: boolean }
    | { kind: "break" } | { kind: "image"; url: string; href: string | null } | { kind: "foreign"; type: string };
  interface Tree { type: string; value?: string; url?: string; ordered?: boolean | null; start?: number | null; lang?: string | null; depth?: number; children?: Tree[] }

  // The constructs of CommonMark switched off, to read the links remark-gfm
  // makes of the addresses of a plain text and nothing else.
  const CONSTRUCTS = ["attention", "autolink", "blockQuote", "characterEscape", "characterReference", "codeFenced", "codeIndented", "codeText",
    "definition", "hardBreakEscape", "headingAtx", "htmlFlow", "htmlText", "labelEnd", "labelStartImage", "labelStartLink", "list",
    "setextUnderline", "thematicBreak"];
  /** The links remark-gfm makes of the addresses of `text`, by UTF-16 offsets. */
  const addressesOf = (text: string) => {
    const tree = fromMarkdown(text, { extensions: [gfmAutolinkLiteral(), { disable: { null: CONSTRUCTS } }],
      mdastExtensions: [gfmAutolinkLiteralFromMarkdown()] }) as Tree;
    const found: Array<{ start: number; end: number; url: string }> = [];
    // The paragraph's text starts after its leading spaces.
    let at = text.length - text.trimStart().length;
    const walk = (node: Tree) => {
      if (node.type === "text") { at += node.value?.length ?? 0; return; }
      const start = at;
      for (const child of node.children ?? []) walk(child);
      if (node.type === "link") found.push({ start, end: at, url: node.url ?? "" });
    };
    walk(tree);
    return found;
  };

  /**
   * What the page shows of the inline content of `container`, worked out from
   * the markup alone. A heading shows no emphasis and no line breaks, a
   * caption is set in italics. With `addresses`, the addresses of the text
   * are links, as remark-gfm reads them in a piece of text of one emphasis
   * between code, pictures, links and line breaks.
   */
  const shown = (container: Element, { heading = false, caption = false, addresses = false } = {}): Piece[] => {
    const pieces: Piece[] = [];
    const keepsLines = !heading && (/whitespace-pre-wrap/.test(container.className) || /pre/.test((container as HTMLElement).style.whiteSpace));
    const walk = (node: Node, marks: { bold: boolean; italic: boolean; code: boolean; href: string | null }) => {
      if (node.nodeType === Node.TEXT_NODE) {
        for (const char of node.nodeValue ?? "") {
          if (marks.code) pieces.push({ kind: "char", char: /\s/.test(char) ? " " : char, ...marks });
          else if (char === "\n" && keepsLines) pieces.push({ kind: "break" });
          else pieces.push({ kind: "char", char: /\s/.test(char) ? " " : char, ...marks });
        }
        return;
      }
      if (!(node instanceof Element)) return;
      const tag = node.localName;
      if (tag === "br") { pieces.push(heading ? { kind: "char", char: " ", ...marks } : { kind: "break" }); return; }
      if (tag === "img") { pieces.push({ kind: "image", url: (node as HTMLImageElement).src.replace("name=small", "name=large"), href: marks.href }); return; }
      const inner = { ...marks };
      if (!heading && !marks.code && (tag === "b" || tag === "strong")) inner.bold = true;
      if (!heading && !marks.code && (tag === "i" || tag === "em")) inner.italic = true;
      if (tag === "a") inner.href = new URL(node.getAttribute("href") ?? "", "https://x.com/").href;
      if (tag === "code") inner.code = true;
      for (const child of node.childNodes) walk(child, inner);
    };
    walk(container, { bold: false, italic: caption, code: false, href: null });
    // Spaces collapse as the browser shows them; none at a line's edges.
    const collapsed: Piece[] = [];
    const isSpace = (piece: Piece | undefined) => piece?.kind === "char" && !piece.code && piece.char === " ";
    for (const piece of pieces) {
      const last = collapsed[collapsed.length - 1];
      if (isSpace(piece) && (!last || isSpace(last) || last.kind === "break")) continue;
      if (piece.kind === "break") {
        if (isSpace(last)) collapsed.pop();
        if (!collapsed.length) continue;
      }
      collapsed.push(piece);
    }
    while (collapsed.length && (isSpace(collapsed[collapsed.length - 1]) || collapsed[collapsed.length - 1]?.kind === "break")) collapsed.pop();
    if (addresses) {
      let run: Array<Piece & { kind: "char" }> = [];
      const flush = () => {
        const text = run.map((piece) => piece.char).join("");
        const offsets: number[] = [];
        run.reduce((at, piece) => { offsets.push(at); return at + piece.char.length; }, 0);
        for (const { start, end, url } of addressesOf(text)) {
          run.forEach((piece, index) => {
            const at = offsets[index] ?? -1;
            if (at >= start && at < end) { piece.href = url; piece.auto = true; }
          });
        }
        run = [];
      };
      for (const piece of collapsed) {
        const last = run[run.length - 1];
        if (piece.kind === "char" && !piece.code && !piece.href && (!last || (last.bold === piece.bold && last.italic === piece.italic))) run.push(piece);
        else {
          flush();
          if (piece.kind === "char" && !piece.code && !piece.href) run.push(piece);
        }
      }
      flush();
    }
    return collapsed;
  };
  /** What a Markdown tree shows of the inline content of `node`. */
  const read = (node: Tree, marks = { bold: false, italic: false, href: null as string | null }, pieces: Piece[] = []): Piece[] => {
    for (const child of node.children ?? []) {
      if (child.type === "text") for (const char of child.value ?? "") pieces.push({ kind: "char", char, ...marks, code: false });
      else if (child.type === "inlineCode") for (const char of child.value ?? "") pieces.push({ kind: "char", char, ...marks, code: true });
      else if (child.type === "break") pieces.push({ kind: "break" });
      else if (child.type === "image") pieces.push({ kind: "image", url: child.url ?? "", href: marks.href });
      else if (child.type === "strong") read(child, { ...marks, bold: true }, pieces);
      else if (child.type === "emphasis") read(child, { ...marks, italic: true }, pieces);
      else if (child.type === "link") read(child, { ...marks, href: child.url ?? null }, pieces);
      else pieces.push({ kind: "foreign", type: child.type });
    }
    return pieces;
  };
  const classOf = (char: string) => /^\s$/u.test(char) ? "space" : /^[\p{P}\p{S}]$/u.test(char) ? "sign" : "word";
  /**
   * Where `markdown` differs from what the page shows, or `null`. Each
   * character, code and link are as shown; bold and italics are as shown
   * on letters, digits and code. A space or a sign at the edge of emphasis
   * may stand outside it: CommonMark gives `**Note:**text` no emphasis.
   */
  const difference = (expected: Piece[], actual: Piece[]) => {
    const text = (pieces: Piece[]) => pieces.map((piece) => piece.kind === "char" ? (piece.code ? `{${piece.char}}` : piece.href ? `[${piece.char}]` : piece.char)
      : piece.kind === "break" ? "⏎" : piece.kind === "image" ? "▣" : `<${piece.type}>`).join("");
    let at = -1;
    const mismatch = expected.length !== actual.length || expected.some((want, index) => {
      at = index;
      const got = actual[index];
      if (!got || got.kind !== want.kind) return true;
      if (want.kind === "image" && got.kind === "image") return want.url !== got.url || want.href !== got.href;
      if (want.kind !== "char" || got.kind !== "char") return false;
      if (want.char !== got.char || want.code !== got.code) return true;
      if (classOf(want.char) === "space") return false;
      if (want.href !== got.href) return true;
      return (want.code || classOf(want.char) === "word") && (want.bold !== got.bold || want.italic !== got.italic);
    });
    return mismatch ? `at ${at}: ${JSON.stringify(expected[at])} ${JSON.stringify(actual[at])}\nshown ${text(expected)}\nread  ${text(actual)}` : null;
  };
  /** The inline content of the one Markdown block `tree` is, and of its one paragraph or heading. */
  const paragraphOf = (tree: Tree | undefined): Tree | undefined =>
    tree?.type === "paragraph" || tree?.type === "heading" ? tree : tree?.children?.length === 1 ? paragraphOf(tree.children[0]) : undefined;
  // remark-gfm, as the app reads, makes the addresses of the text links;
  // CommonMark alone does not, and reads the signs inside an address as
  // written, so a Markdown block with an address is the app's to check.
  const readings: Array<[string, (markdown: string) => Tree, boolean]> = [
    ["CommonMark", (markdown) => fromMarkdown(markdown) as Tree, false],
    ["the reading of the app", (markdown) => parseReadingSyntax(preprocessWikilinks(markdown)) as Tree, true],
  ];
  /** The Markdown blocks of each HTML block of the body: what each shows and where. */
  const shownMarkdownBlocks = (htmlBlock: Element, addresses: boolean): Array<{ pieces: Piece[] | "image"; heading: boolean }> => {
    if (htmlBlock.localName === "figure") {
      return [{ pieces: "image", heading: false }, { pieces: shown(htmlBlock.querySelector("figcaption") as Element, { caption: true, addresses }), heading: false }];
    }
    if (/^h[1-6]$/.test(htmlBlock.localName)) return [{ pieces: shown(htmlBlock, { heading: true, addresses }), heading: true }];
    return [{ pieces: shown(htmlBlock.localName === "p" ? htmlBlock : htmlBlock.querySelector("p") ?? htmlBlock, { addresses }), heading: false }];
  };
  /** Every HTML block of the body against its Markdown blocks, in both readings. */
  const expectShownAsMarkup = () => {
    const markdown = extract();
    const htmlBlocks = [...(document.querySelector("[data-article-body-html]")?.children ?? [])];
    const expectedOf = (addresses: boolean) => htmlBlocks.flatMap((htmlBlock) => shownMarkdownBlocks(htmlBlock, addresses).map((entry) => ({ ...entry, html: htmlBlock.outerHTML })));
    const linked = expectedOf(true);
    for (const [name, parse, addresses] of readings) {
      const tree = parse(markdown);
      const expected = addresses ? linked : expectedOf(false);
      expect(tree.children?.length, `${name}: Markdown blocks of\n${markdown}`).toBe(expected.length);
      expected.forEach(({ pieces, heading, html }, index) => {
        const node = tree.children?.[index];
        if (pieces === "image") {
          expect(node?.children?.map((child) => child.type), `${name}: ${html}`).toEqual(["image"]);
          return;
        }
        const withAddress = linked[index]?.pieces;
        if (!addresses && withAddress !== "image" && withAddress?.some((piece) => piece.kind === "char" && piece.auto)) return;
        const paragraph = paragraphOf(node);
        expect(paragraph?.type, `${name}: ${html}`).toBe(heading ? "heading" : "paragraph");
        expect(difference(pieces, read(paragraph as Tree)), `${name}: ${html}\n→ ${markdown.split("\n\n")[index]}`).toBeNull();
      });
    }
    return markdown;
  };

  it("keeps italics of code before a letter and writes no sign into the code (finding 1)", () => {
    expect(markdownOf("<p>Use <i><em><code>npm</code></em></i>s here</p><p><b><code>x</code></b>s</p>")).toBe("Use *`npm`*&#x73; here\n\n**`x`**&#x73;");
    expectShownAsMarkup();
  });

  it("sets a sign and a space at the start of emphasis after a word outside it (finding 2)", () => {
    expect(markdownOf("<p>Step 1<b><strong>: Do this</strong></b> now</p><p>word<b>, bold</b></p>")).toBe("Step 1: **Do this** now\n\nword, **bold**");
    expectShownAsMarkup();
  });

  it("sets the sign at the end of emphasis of several pieces outside it before a letter (finding 3)", () => {
    expect(markdownOf("<p><b><strong>Note</strong></b><b><strong>:</strong></b>text</p><p><i><b><strong>Note</strong></b></i><b><strong>:</strong></b>text</p>"))
      .toBe("**Note**:text\n\n***Note***:text");
    expectShownAsMarkup();
  });

  it("writes emphasis of signs alone between letters as the signs (finding 4)", () => {
    expect(markdownOf("<p>x<b>:</b>y</p>")).toBe("x:y");
    expectShownAsMarkup();
  });

  it("keeps neighbouring lists apart by their marker, as CommonMark reads them (finding 5)", () => {
    expect(markdownOf("<ol><li>a</li></ol><ol><li>b</li></ol><ol><li>c</li></ol><ul><li>d</li></ul><div><ul><li>e</li></ul></div><p>f</p><ul><li>g</li></ul>"))
      .toBe("1. a\n\n1) b\n\n1. c\n\n- d\n\n* e\n\nf\n\n- g");
    const tree = fromMarkdown(extract()) as Tree;
    expect(tree.children?.map((node) => [node.type, node.ordered, node.start, node.children?.length]))
      .toEqual([["list", true, 1, 1], ["list", true, 1, 1], ["list", true, 1, 1], ["list", false, null, 1], ["list", false, null, 1],
        ["paragraph", undefined, undefined, 1], ["list", false, null, 1]]);
  });

  it("writes a ] of a link's text and line breaks inside a link or emphasis in the one paragraph (finding 6)", () => {
    expect(markdownOf('<p><a href="https://e.com">x]y</a> and <a href="https://e.com/a">a<br><br>b</a> and <b>c<br><br>d</b></p>'))
      .toBe("[x\\]y](https://e.com/) and [a\\\n\\\nb](https://e.com/a) and **c\\\n\\\nd**");
    expectShownAsMarkup();
  });

  it("numbers an item by its value, the items after it following on", () => {
    expect(markdownOf('<ol start="3"><li>a</li><li>b</li><li value="10">c</li><li>d</li></ol><ol><li value="7">e</li><li>f</li></ol>'))
      .toBe("3. a\n4. b\n\n10) c\n11) d\n\n7. e\n8. f");
    const tree = fromMarkdown(extract()) as Tree;
    expect(tree.children?.map((node) => [node.start, node.children?.length])).toEqual([[3, 2], [10, 2], [7, 2]]);
  });

  it("writes the line breaks of an HTML element that shows them, and only of one that does", () => {
    expect(markdownOf('<p class="whitespace-pre-wrap">one\ntwo\n</p><p style="white-space: pre-line"><span>three\n</span><b>four</b></p>'
      + '<p>five\nsix</p><div class="whitespace-pre-wrap"><span>seven\n\neight</span></div>'))
      .toBe("one\\\ntwo\n\nthree\\\n**four**\n\nfive six\n\nseven\\\n\\\neight");
    expectShownAsMarkup();
  });

  it("writes a <br> as a line break of its paragraph, and a sign at the start of a line as text", () => {
    expect(markdownOf("<p>a<br>b</p><p>2026. A year<br># not a heading<br>- not an item<br>&gt; not a quote<br>---<br>=<br>+ x<br>1) y</p><p>=</p>"))
      .toBe("a\\\nb\n\n2026\\. A year\\\n\\# not a heading\\\n\\- not an item\\\n\\> not a quote\\\n\\---\\\n=\\\n\\+ x\\\n1\\) y\n\n\\=");
    expectShownAsMarkup();
  });

  it("writes the signs of Markdown in the text as text, and keeps the rest readable", () => {
    expect(markdownOf("<p>*a* _b_ snake_case [c](d) [[e]] &lt;b&gt; &amp;copy; AT&amp;T $x$ costs $5 and $10 ==m== ~s~ 2*3 a\\b `q`</p>"))
      .toBe("\\*a\\* \\_b\\_ snake_case \\[c](d) \\[\\[e]] \\<b> \\&copy; AT&T $x\\$ costs $5 and $10 \\=\\=m\\=\\= \\~s\\~ 2\\*3 a\\\\b \\`q\\`");
    expectShownAsMarkup();
  });

  it("writes a link's address so that CommonMark keeps it whole", () => {
    expect(markdownOf('<p><a href="https://e.com/a(b)">x</a> <a href="https://e.com/p(q">y</a> <a href="https://e.com/a b">z</a> [<a href="https://e.com/w">w</a>]</p>'))
      .toBe("[x](https://e.com/a(b)) [y](https://e.com/p\\(q) [z](https://e.com/a%20b) &#x5B;[w](https://e.com/w)]");
    expectShownAsMarkup();
  });

  it("writes a code block whole, its language kept, inside a list item too", () => {
    expect(markdownOf('<pre><code class="language-js">a\n\n  b</code></pre><pre>x<br>y</pre><ul><li><pre><code>c\n\nd</code></pre></li></ul>'))
      .toBe("```js\na\n\n  b\n```\n\n```\nx\ny\n```\n\n- ```\n  c\n\n  d\n  ```");
    const tree = fromMarkdown(extract()) as Tree;
    expect(tree.children?.map((node) => [node.type, node.lang, node.value])).toEqual([["code", "js", "a\n\n  b"], ["code", null, "x\ny"], ["list", undefined, undefined]]);
    expect(tree.children?.[2]?.children?.[0]?.children?.[0]).toMatchObject({ type: "code", value: "c\n\nd" });
  });

  it("closes no heading early with a # at its end", () => {
    expect(markdownOf("<h3>C# and F #</h3>")).toBe("### C# and F \\#");
    expect((fromMarkdown(extract()) as Tree).children?.[0]?.children?.[0]?.value).toBe("C# and F #");
  });

  // The fourth independent review (19.11.2026), findings 1–3.
  it("writes an address of the text as it is, and as a link of its own where the reading would run it on (finding 1)", () => {
    expect(markdownOf("<p>See https://en.wikipedia.org/wiki/Python_(programming_language) now</p>"
      + "<p>https://e.com/~bob and www.e.com/a_b, mail a_b@e.com.</p><p>https://github.com/user/my_project_</p>"
      + "<p><b>https://e.com</b>now</p><p>x https://e.com/a<br>b</p>"))
      .toBe("See https://en.wikipedia.org/wiki/Python_(programming_language) now\n\nhttps://e.com/~bob and www.e.com/a_b, mail a_b@e.com.\n\n"
        + "[https://github.com/user/my_project](https://github.com/user/my_project)\\_\n\n[**https://e.com**](https://e.com)now\n\n"
        + "x [https://e.com/a](https://e.com/a)\\\nb");
    expectShownAsMarkup();
    const links = (parseReadingSyntax(preprocessWikilinks(extract())) as Tree).children?.map((paragraph) =>
      (paragraph.children ?? []).filter((node) => node.type === "link").map((node) => node.url));
    expect(links).toEqual([["https://en.wikipedia.org/wiki/Python_(programming_language)"], ["https://e.com/~bob", "http://www.e.com/a_b", "mailto:a_b@e.com"],
      ["https://github.com/user/my_project"], ["https://e.com"], ["https://e.com/a"]]);
  });

  it("starts a nested ordered list from a number other than 1 apart from the line before it (finding 2)", () => {
    expect(markdownOf('<ul><li><p>Steps</p><ol start="3"><li>three</li><li>four</li></ol></li><li><p>x</p><ol start="0"><li>zero</li></ol></li>'
      + '<li><p>y</p><ol><li value="4">four</li></ol></li><li><p>z</p><ul><li><ol start="2"><li>two</li></ol></li></ul></li>'
      + "<li><p>w</p><ol><li>one</li></ol></li></ul>"))
      .toBe("- Steps\n\n  3. three\n  4. four\n- x\n\n  0. zero\n- y\n\n  4. four\n- z\n\n  - 2. two\n- w\n  1. one");
    for (const [name, parse] of readings) {
      const items = parse(extract()).children?.[0]?.children ?? [];
      expect(items.map((item) => item.children?.map((node) => node.type === "list" ? `list ${node.start ?? "-"}` : node.type)), name)
        .toEqual([["paragraph", "list 3"], ["paragraph", "list 0"], ["paragraph", "list 4"], ["paragraph", "list -"], ["paragraph", "list 1"]]);
    }
  });

  it("escapes a $ only where the reading of the app opens a formula, and a < only where a tag starts (finding 3)", () => {
    expect(markdownOf("<p>cost $5 and <code>a\\ $b</code></p><p>rose 3.5% to $5, then $5-$10</p><p>x&lt;y and &lt;b&gt; and a&lt;!-- c --&gt;</p>"))
      .toBe("cost \\$5 and `a\\ $b`\n\nrose 3.5% to $5, then $5-\\$10\n\nx<y and \\<b> and a\\<!-- c -->");
    expectShownAsMarkup();
  });

  // Random inline markup of a fixed seed: text with every sign of Markdown
  // and addresses, marks of X nested three deep and side by side, links,
  // code, pictures, line breaks and spaces at every edge, ordinary and
  // non-breaking, in paragraphs, quotes, lists, headings and captions.
  it("reads random markup as the page shows it", () => {
    // The style of a node as its own attribute says it: the reader's
    // fallback to X's classes is what is read where no style sheet is.
    const computed = vi.spyOn(window, "getComputedStyle").mockImplementation((node) =>
      ({ whiteSpace: (node as HTMLElement).style.whiteSpace }) as CSSStyleDeclaration);
    try {
      let seed = 20261119;
      const random = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
      const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const words = ["ab", "Cd", "e", "x1", "42", "ü", "😀", ",", ".", ":", "!", "?", "\"", "(", ")", "-", "—", "“", "”", "*", "**", "_", "a_b",
        "`", "[", "]", "[[", "]]", "\\", "$", "$$", "=", "==", "~", "<", ">", "&", "&amp;", "#", "# ", "1.", "1) ", "|", "+ ", "- ", "> ",
        "---", "[y](z)", "![x]", " ", "  ", " ", "\n",
        // Addresses remark-gfm makes links of, with the signs they hold and end with.
        "https://e.com/a_b", "http://e.com/x*y", "www.e.com", "WWW.e.com/a.b", "user@e.com", "a.b_c@e.co", "https://e.com/~bob",
        "https://en.wikipedia.org/wiki/Python_(programming_language)", "https://github.com/user/my_project_", "https://e.com/?a=1&b=2",
        "https://e.com/$x$", "www.e.com/a_b_", "https://e.com/[x]", "https://e.com/a\\b"];
      const codes = ["k", "a b", "x`y", "`", "*x*", "\\", "[a]", " c ", "$x$", "``"];
      const links = ["https://e.com/0", "https://e.com/1", "https://e.com/p(q", "https://e.com/a?b=1&amp;c=2", "https://e.com/r)"];
      const text = () => escapeHtml(Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(words)).join(""));
      const inline = (depth: number, pictures = true): string => Array.from({ length: 1 + Math.floor(random() * 4) }, () => {
        switch (Math.floor(random() * (depth >= 3 ? 4 : 12))) {
          case 0: return `<span>${text()}</span>`;
          case 1: return `<code>${escapeHtml(pick(codes))}</code>`;
          case 2: return random() < 0.5 || !pictures ? "<br>" : `<img src="https://pbs.twimg.com/media/I${Math.floor(random() * 3)}?format=jpg&amp;name=small">`;
          case 4: return `<b><strong>${inline(depth + 1, pictures)}</strong></b>`;
          case 5: return `<strong>${inline(depth + 1, pictures)}</strong>`;
          case 6: return `<i><em>${inline(depth + 1, pictures)}</em></i>`;
          case 7: return `<em>${inline(depth + 1, pictures)}</em>`;
          case 8: return `<i><b><strong>${inline(depth + 1, pictures)}</strong></b></i>`;
          case 9: return `<a href="${pick(links)}">${inline(depth + 1, pictures)}</a>`;
          case 10: return ` ${text()} `;
          default: return text();
        }
      }).join("");
      let cases = 0;
      for (let batch = 0; batch < 20; batch += 1) {
        const htmlBlocks = Array.from({ length: 100 }, () => {
          // A letter at the end keeps each HTML block one Markdown block.
          const paragraph = `<p${random() < 0.3 ? ' class="whitespace-pre-wrap"' : ""}>${inline(0)} Q</p>`;
          const container = random();
          return container < 0.6 ? paragraph : container < 0.7 ? `<blockquote>${paragraph}</blockquote>`
            : container < 0.77 ? `<ul><li>${paragraph}</li></ul>` : container < 0.84 ? `<ol><li>${paragraph}</li></ol>`
            : container < 0.92 ? `<h3>${inline(0)} Q</h3>`
            : `<figure><img src="https://pbs.twimg.com/media/F?format=jpg&amp;name=small"><figcaption>${inline(0, false)} Q</figcaption></figure>`;
        });
        articlePage(htmlBlocks.join(""));
        expectShownAsMarkup();
        cases += htmlBlocks.length;
      }
      expect(cases).toBe(2000);
    } finally { computed.mockRestore(); }
  }, 30_000);

  // Random Markdown blocks of a fixed seed: lists side by side and nested,
  // from any `start` and `value`, with items of several Markdown blocks, quotes, code and
  // headings. Each list reads as the page numbers it; a list whose number
  // does not follow on is a list of its own.
  it("reads random lists, quotes, code and headings in their structure", () => {
    let seed = 20261120;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const below = (count: number) => Math.floor(random() * count);
    type Shown = { kind: "p" | "h"; text: string } | { kind: "code"; text: string } | { kind: "quote"; inner: Shown[] }
      | { kind: "list"; ordered: boolean; numbers: number[]; items: Shown[][] };
    let word = 0;
    const markdownBlocks = (depth: number, count: number): [string, Shown[]] => {
      let html = "";
      const shownMarkdownBlocks: Shown[] = [];
      for (let index = 0; index < count; index += 1) {
        const choice = random();
        if (choice < 0.35 || depth > 2) {
          const text = `w${word++}`;
          html += `<p>${text}</p>`;
          shownMarkdownBlocks.push({ kind: "p", text });
        } else if (choice < 0.75) {
          const ordered = random() < 0.6;
          const start = ordered && random() < 0.5 ? below(5) : null;
          let number = start ?? 1;
          const numbers: number[] = [];
          const items: Shown[][] = [];
          let list = ordered ? `<ol${start === null ? "" : ` start="${start}"`}>` : "<ul>";
          for (let item = 1 + below(3); item > 0; item -= 1) {
            const value = ordered && random() < 0.25 ? below(6) : null;
            if (value !== null) number = value;
            const [inner, shownInner] = markdownBlocks(depth + 1, 1 + below(2));
            list += `<li${value === null ? "" : ` value="${value}"`}>${inner}</li>`;
            numbers.push(number);
            items.push(shownInner);
            number += 1;
          }
          list += ordered ? "</ol>" : "</ul>";
          html += random() < 0.3 ? `<div>${list}</div>` : list;
          shownMarkdownBlocks.push({ kind: "list", ordered, numbers, items });
        } else if (choice < 0.85) {
          const [inner, shownInner] = markdownBlocks(depth + 1, 1 + below(2));
          html += `<blockquote>${inner}</blockquote>`;
          shownMarkdownBlocks.push({ kind: "quote", inner: shownInner });
        } else if (choice < 0.93) {
          const code = ["a\n\n  b", "```x```", "~~~\nq", "  lead", "a`b``c```d", "\n\nmid"][below(6)] as string;
          html += `<pre><code>${code.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;
          shownMarkdownBlocks.push({ kind: "code", text: code.replace(/\n$/, "") });
        } else {
          const text = ["C#", "a # b ##", "F #", "1. no", "- no", "Q&amp;A"][below(6)] as string;
          html += `<h3>${text}</h3>`;
          shownMarkdownBlocks.push({ kind: "h", text: text.replace("&amp;", "&") });
        }
      }
      return [html, shownMarkdownBlocks];
    };
    const expected = (shownMarkdownBlocks: Shown[]): string => shownMarkdownBlocks.map((markdownBlock) => {
      if (markdownBlock.kind === "code") return `code(${JSON.stringify(markdownBlock.text)})`;
      if (markdownBlock.kind === "quote") return `quote[${expected(markdownBlock.inner)}]`;
      if (markdownBlock.kind !== "list") return `${markdownBlock.kind}(${markdownBlock.text})`;
      const lists: Array<{ start: number; items: Shown[][] }> = [];
      markdownBlock.numbers.forEach((number, index) => {
        const last = lists[lists.length - 1];
        const item = markdownBlock.items[index] as Shown[];
        if (!last || (markdownBlock.ordered && number !== (markdownBlock.numbers[index - 1] as number) + 1)) lists.push({ start: number, items: [item] });
        else last.items.push(item);
      });
      return lists.map((list) => `${markdownBlock.ordered ? `ol${list.start}` : "ul"}{${list.items.map(expected).join(" | ")}}`).join(" ");
    }).join(" ");
    const read = (nodes: Tree[]): string => nodes.map((node) => {
      const text = () => (node.children ?? []).map((child) => child.value ?? `<${child.type}>`).join("");
      if (node.type === "paragraph") return `p(${text()})`;
      if (node.type === "heading") return `h(${text()})`;
      if (node.type === "code") return `code(${JSON.stringify(node.value)})`;
      if (node.type === "blockquote") return `quote[${read(node.children ?? [])}]`;
      if (node.type === "list") return `${node.ordered ? `ol${node.start}` : "ul"}{${(node.children ?? []).map((item) => read(item.children ?? [])).join(" | ")}}`;
      return `<${node.type}>`;
    }).join(" ");
    const computed = vi.spyOn(window, "getComputedStyle").mockImplementation(() => ({ whiteSpace: "" }) as CSSStyleDeclaration);
    try {
      for (let index = 0; index < 500; index += 1) {
        const [html, shownMarkdownBlocks] = markdownBlocks(0, 2 + below(4));
        const markdown = markdownOf(html);
        for (const [name, parse] of readings) expect(read(parse(markdown).children ?? []), `${name}: ${html}\n→ ${markdown}`).toBe(expected(shownMarkdownBlocks));
      }
    } finally { computed.mockRestore(); }
  }, 30_000);
});
