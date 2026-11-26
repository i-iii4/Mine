(function (root) {
  "use strict";

  /** @typedef {import("./xLongformArticleExtraction.types").XLongformInput} XLongformInput */
  /** @typedef {import("./xLongformArticleExtraction.types").XLongformResult} XLongformResult */
  /**
   * @typedef {object} ExtractionOptions
   * @property {boolean} [excludeTweetText]
   * @property {Element | null} [rootTweetArticle]
   */
  /**
   * A piece of the article and the node that places it in document order.
   * @typedef {{ markdown: string, node: Element }} MarkdownPiece
   */

  const TWEET_ARTICLE_SELECTOR = 'article[data-testid="tweet"]';
  const TWEET_TEXT_SELECTOR = '[data-testid="tweetText"]';
  const LONGFORM_READ_SELECTOR = '[data-testid="twitterArticleReadView"]';
  const LONGFORM_RICH_SELECTOR = [
    '[data-testid="twitterArticleRichTextView"]',
    '[data-testid="longformRichTextComponent"]',
  ].join(",");
  const LONGFORM_TITLE_SELECTOR = '[data-testid="twitter-article-title"]';
  const EXCLUDED_SELECTOR = [
    "script",
    "style",
    "noscript",
    "svg",
    "button",
    "input",
    "textarea",
    "select",
    "nav",
    '[role="button"]',
    '[data-testid="User-Name"]',
    '[data-testid="caret"]',
    '[data-testid="reply"]',
    '[data-testid="retweet"]',
    '[data-testid="like"]',
    '[data-testid="bookmark"]',
    '[data-testid="socialContext"]',
    '[data-testid="tweetPhoto"]',
    '[data-testid="videoPlayer"]',
    '[data-testid="card.wrapper"]',
  ].join(",");

  const MIN_BODY_CHARS = 360;
  const MIN_PARAGRAPH_COUNT = 2;

  /** @param {string | null | undefined} value */
  function normalizeText(value) {
    return String(value || "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t\r\f\v]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /** @param {string | null | undefined} value */
  function compactText(value) {
    return normalizeText(value).replace(/\s+/g, " ").trim();
  }

  /** @param {string} value */
  function plainTextFromMarkdown(value) {
    return compactText(String(value || "")
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^#{1,6}\s+/gm, ""));
  }

  /**
   * @param {string | null | undefined} url
   * @returns {{ authorHandle: string, tweetId: string } | null}
   */
  function parseStatusIdentity(url) {
    if (!url) return null;
    try {
      const parsed = new URL(url, "https://x.com/");
      const match = parsed.pathname.match(/^\/([^/?#]+)\/status\/(\d+)/i);
      if (!match) return null;
      // Both groups of the pattern are required, so a match has them.
      const [, authorHandle, tweetId] = /** @type {[string, string, string]} */ (match);
      return {
        authorHandle: authorHandle.replace(/^@/, ""),
        tweetId,
      };
    } catch {
      return null;
    }
  }

  /**
   * @param {Node} node
   * @returns {node is Element}
   */
  function isDomElement(node) {
    return node.nodeType === Node.ELEMENT_NODE;
  }

  /** @param {Element} node */
  function isVisibleNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (("hidden" in node && node.hidden) || node.getAttribute("aria-hidden") === "true") return false;
    const view = node.ownerDocument?.defaultView;
    if (!view?.getComputedStyle) return true;
    const style = view.getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden";
  }

  /**
   * @param {Element} node
   * @param {ExtractionOptions} [options]
   */
  function isExcludedNode(node, { excludeTweetText = true } = {}) {
    if (!node || node.nodeType !== 1) return true;
    if (!isVisibleNode(node)) return true;
    if (excludeTweetText && node.closest(TWEET_TEXT_SELECTOR)) return true;
    return Boolean(node.closest(EXCLUDED_SELECTOR));
  }

  /**
   * @param {Element} surface
   * @returns {Element | null}
   */
  function rootTweetArticleFor(surface) {
    return surface.matches?.(TWEET_ARTICLE_SELECTOR)
      ? surface
      : surface.closest?.(TWEET_ARTICLE_SELECTOR) || null;
  }

  /**
   * @param {Element} node
   * @param {Element | null | undefined} rootTweetArticle
   */
  function isInsideDifferentTweet(node, rootTweetArticle) {
    const closestTweet = node.closest?.(TWEET_ARTICLE_SELECTOR);
    return Boolean(rootTweetArticle && closestTweet && closestTweet !== rootTweetArticle);
  }

  /**
   * @param {Node} node
   * @param {ExtractionOptions} [options]
   * @returns {string}
   */
  function markdownFromNode(node, options = {}) {
    if (node.nodeType === Node.TEXT_NODE) {
      return compactText(node.nodeValue);
    }
    if (!isDomElement(node)) return "";

    if (isExcludedNode(node, options) || isInsideDifferentTweet(node, options.rootTweetArticle)) {
      return "";
    }

    const childText = Array.from(node.childNodes)
      .map((child) => markdownFromNode(child, options))
      .filter(Boolean)
      .join(" ");
    const text = compactText(childText);
    if (!text || isChromeText(text)) return "";

    if (node.tagName === "A") {
      const href = node.getAttribute("href");
      if (!href) return text;
      let absoluteHref = href;
      try {
        absoluteHref = new URL(href, node.ownerDocument.baseURI).href;
      } catch { /* An address the page cannot resolve stays as the page wrote it. */ }
      return `[${text}](${absoluteHref})`;
    }

    return text;
  }

  /**
   * @param {Element} container
   * @param {ExtractionOptions} [options]
   */
  function textFromNode(container, options = {}) {
    const doc = container.ownerDocument;
    const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    /** @type {string[]} */
    const pieces = [];

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!parent || isExcludedNode(parent, options)) continue;
      const closestTweet = parent.closest(TWEET_ARTICLE_SELECTOR);
      if (options.rootTweetArticle && closestTweet && closestTweet !== options.rootTweetArticle) {
        continue;
      }
      const text = compactText(node.nodeValue);
      if (!text || isChromeText(text)) continue;
      pieces.push(text);
    }

    return compactText(pieces.join(" "));
  }

  /** @param {string} text */
  function isChromeText(text) {
    const value = compactText(text);
    if (!value) return true;
    const lower = value.toLowerCase();
    if (/^@\w{1,30}$/.test(value)) return true;
    if (/^\d+([.,]\d+)?[kmb]?$/i.test(value)) return true;
    if (/^\d+[smhd]$/i.test(value)) return true;
    return [
      "follow",
      "following",
      "subscribe",
      "show more",
      "read more",
      "reply",
      "repost",
      "like",
      "likes",
      "bookmark",
      "share",
      "views",
      "view",
      "translate post",
      "copy link",
    ].includes(lower);
  }

  /**
   * @param {Element} surface
   * @param {ExtractionOptions} [options]
   * @returns {MarkdownPiece[]}
   */
  function collectParagraphTexts(surface, options = {}) {
    const rootTweetArticle = rootTweetArticleFor(surface);
    const textOptions = { ...options, rootTweetArticle };
    const selector = [
      "p",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "li",
      "blockquote",
      "div[dir]",
      "span[dir]",
      "[data-testid]",
    ].join(",");
    const candidates = Array.from(surface.querySelectorAll(selector));
    const candidateSet = new Set(candidates);
    /** @type {MarkdownPiece[]} */
    const paragraphs = [];

    for (const candidate of candidates) {
      if (isExcludedNode(candidate, textOptions)) continue;
      const closestTweet = candidate.closest(TWEET_ARTICLE_SELECTOR);
      if (rootTweetArticle && closestTweet && closestTweet !== rootTweetArticle) {
        continue;
      }
      const hasNestedCandidate = Array.from(candidate.querySelectorAll(selector)).some((child) => {
        const childTweet = child.closest(TWEET_ARTICLE_SELECTOR);
        return (
          candidateSet.has(child) &&
          (!rootTweetArticle || !childTweet || childTweet === rootTweetArticle) &&
          !isExcludedNode(child, textOptions)
        );
      });
      if (hasNestedCandidate && !/^(P|H1|H2|H3|H4|H5|H6|LI|BLOCKQUOTE)$/.test(candidate.tagName)) {
        continue;
      }
      const text = textFromNode(candidate, textOptions);
      if (text.length < 2) continue;
      if (paragraphs.some((existing) => existing.markdown === text)) continue;
      if (paragraphs.some((existing) => existing.markdown.includes(text) && text.length < 120)) continue;
      if (paragraphs.some((existing) => text.includes(existing.markdown) && existing.markdown.length < 120)) {
        for (let index = paragraphs.length - 1; index >= 0; index -= 1) {
          const paragraph = paragraphs[index];
          if (paragraph && text.includes(paragraph.markdown) && paragraph.markdown.length < 120) {
            paragraphs.splice(index, 1);
          }
        }
      }
      paragraphs.push({ markdown: text, node: candidate });
    }

    if (paragraphs.length === 0) {
      const text = textFromNode(surface, textOptions);
      if (text) paragraphs.push({ markdown: text, node: surface });
    }

    return paragraphs;
  }

  /**
   * @param {Element} surface
   * @param {ExtractionOptions} [options]
   * @returns {MarkdownPiece[]}
   */
  function collectDraftEditorBlocks(surface, options = {}) {
    const richRoot = surface.querySelector?.(LONGFORM_RICH_SELECTOR);
    if (!richRoot) return [];

    const rootTweetArticle = rootTweetArticleFor(surface);
    const textOptions = { ...options, rootTweetArticle, excludeTweetText: false };
    const editorBlocks = Array.from(richRoot.querySelectorAll('[data-block="true"]'));
    /** @type {MarkdownPiece[]} */
    const paragraphs = [];

    for (const editorBlock of editorBlocks) {
      if (isExcludedNode(editorBlock, textOptions) || isInsideDifferentTweet(editorBlock, rootTweetArticle)) {
        continue;
      }
      let markdown = markdownFromNode(editorBlock, textOptions);
      if (!markdown || markdown.length < 2) continue;

      const tagName = editorBlock.tagName;
      const className = String(editorBlock.className || "");
      if (/^H[1-6]$/.test(tagName) || className.includes("longform-header")) {
        markdown = `## ${markdown.replace(/^#+\s*/, "")}`;
      }

      if (!paragraphs.some((existing) => existing.markdown === markdown)) {
        paragraphs.push({ markdown, node: editorBlock });
      }
    }

    return paragraphs;
  }

  /** @param {Element} surface */
  function hasLongformSignal(surface) {
    if (!surface) return false;
    const rootTweetArticle = rootTweetArticleFor(surface);
    for (const node of surface.querySelectorAll("[data-testid], [aria-label], a[href]")) {
      const closestTweet = node.closest(TWEET_ARTICLE_SELECTOR);
      if (rootTweetArticle && closestTweet && closestTweet !== rootTweetArticle) continue;
      const attrs = [
        node.getAttribute("data-testid"),
        node.getAttribute("aria-label"),
        node.getAttribute("href"),
      ].filter(Boolean).join(" ").toLowerCase();
      if (
        attrs.includes("longform") ||
        attrs.includes("article") ||
        attrs.includes("/i/article") ||
        attrs.includes("note_tweet")
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * @param {Document} doc
   * @param {{ authorHandle: string, tweetId: string }} identity
   * @returns {Element | null}
   */
  function targetArticleFromDocument(doc, identity) {
    const threadSelection = root.MineTwitterThreadSelection;
    const selected = threadSelection?.selectTwitterThreadArticles?.({
      document: doc,
      targetTweetId: identity.tweetId,
      authorHandle: identity.authorHandle,
    }) || [];
    const target = selected.find((article) => {
      return threadSelection?.getTweetIdentity?.(article)?.tweetId === identity.tweetId;
    });
    if (target) return target;
    if (selected[0]) return selected[0];

    for (const article of doc.querySelectorAll(TWEET_ARTICLE_SELECTOR)) {
      const statusLink = article.querySelector(`a[href*="/status/${identity.tweetId}"]`);
      if (statusLink) return article;
    }
    return null;
  }

  // Document-order test: true when node `a` precedes node `b`, or when `b` is
  // nested inside `a` (an ancestor is considered to come first).
  /**
   * @param {Node} a
   * @param {Node} b
   */
  function isNodeBeforeInDocument(a, b) {
    if (!a || !b || a === b) return false;
    const rel = a.compareDocumentPosition(b);
    return Boolean(rel & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY));
  }

  /**
   * @param {Element} surface
   * @returns {MarkdownPiece[]}
   */
  function collectArticleImages(surface) {
    /** @type {MarkdownPiece[]} */
    const images = [];
    /** @type {Set<string>} */
    const seen = new Set();
    for (const img of surface.querySelectorAll("img")) {
      const articleMediaLink = img.closest('a[href*="/article/"][href*="/media/"]');
      if (img.closest(EXCLUDED_SELECTOR) && !articleMediaLink) continue;
      const src = img.currentSrc || img.src || img.getAttribute("src") || "";
      if (!src) continue;
      if (src.includes("profile_images") || src.includes("/emoji/")) continue;
      /** @type {string} */
      let normalizedSrc;
      try {
        normalizedSrc = normalizeXArticleImageUrl(new URL(src, surface.ownerDocument.baseURI).href);
      } catch {
        normalizedSrc = normalizeXArticleImageUrl(src);
      }
      if (seen.has(normalizedSrc)) continue;
      seen.add(normalizedSrc);
      // `node` anchors the image in document order so the assembly step can
      // interleave it with the surrounding paragraphs at its real position.
      // `querySelectorAll` already yields images in document order.
      images.push({
        markdown: `![](${normalizedSrc})`,
        node: articleMediaLink || img,
      });
    }
    return images;
  }

  /** @param {string} src */
  function normalizeXArticleImageUrl(src) {
    try {
      const url = new URL(src, "https://x.com/");
      if (url.hostname === "pbs.twimg.com" && url.pathname.startsWith("/media/")) {
        if (url.searchParams.has("name")) {
          url.searchParams.set("name", "large");
        }
        return url.href;
      }
    } catch { /* An address that does not parse is kept as it is. */ }
    return src;
  }

  // Merge paragraphs and images into a single stream that follows document
  // order, so inline images land between the paragraphs that surround them
  // instead of being bucketed before/after the whole body. Both inputs are
  // already in document order, so this is a linear two-pointer merge — stable,
  // no sort. Each item carries `{ markdown, node }`.
  /**
   * @param {readonly MarkdownPiece[]} paragraphs
   * @param {readonly MarkdownPiece[]} images
   */
  function buildMarkdown(paragraphs, images) {
    /** @type {string[]} */
    const merged = [];
    let pi = 0;
    let ii = 0;
    for (;;) {
      const paragraph = paragraphs[pi];
      const image = images[ii];
      if (!paragraph || !image) break;
      if (isNodeBeforeInDocument(image.node, paragraph.node)) {
        merged.push(image.markdown);
        ii += 1;
      } else {
        merged.push(paragraph.markdown);
        pi += 1;
      }
    }
    for (const paragraph of paragraphs.slice(pi)) merged.push(paragraph.markdown);
    for (const image of images.slice(ii)) merged.push(image.markdown);
    return merged
      .map((part) => part.trim())
      .filter(Boolean)
      .join("\n\n")
      .trim();
  }

  /**
   * @param {readonly MarkdownPiece[]} paragraphs
   * @param {string} fallbackTitle
   * @param {Element} surface
   */
  function titleFromParagraphs(paragraphs, fallbackTitle, surface) {
    const titleNode = surface?.querySelector?.(LONGFORM_TITLE_SELECTOR);
    const explicitTitle = titleNode ? compactText(titleNode.textContent || "") : "";
    if (explicitTitle) return explicitTitle;
    const candidate = paragraphs.find((paragraph) => {
      const plain = paragraph.markdown.replace(/^#+\s*/, "");
      return plain.length >= 8 && plain.length <= 140;
    })?.markdown.replace(/^#+\s*/, "");
    return candidate || fallbackTitle || "";
  }

  // ── The X web app of 19.11.2026 (SPEC_CLIPPER.md, «X long-form article
  // extractor»; SPEC_X_THREADS.md, «Новая версия веб-приложения X») ────────
  //
  // An article's page shows its title in an `h1` and its whole body as HTML
  // under `[data-article-body-html]`: paragraphs, headings, figures, quotes
  // and lists. Read 19.11.2026 from the live page by selectors; the sample
  // is `xWebArticle.fixtures.html`. The reader keeps to plain HTML, so any
  // markup of the body gives Markdown that CommonMark reads as the page
  // shows it (`xWebApp.test.ts`, «on any markup»).

  const WEB_ARTICLE_BODY = "[data-article-body-html]";

  // The HTML elements that start an HTML block of their own; anything else (text,
  // spans, marks, links, code, pictures) is a piece of the paragraph it
  // stands in, read by `webRuns`.
  const HTML_BLOCK_TAGS = new Set(["address", "article", "aside", "blockquote", "dd", "details", "div", "dl", "dt",
    "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup",
    "hr", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th",
    "thead", "tr", "ul"]);
  const HTML_BLOCK_SELECTOR = [...HTML_BLOCK_TAGS].join(",");
  const WEB_SKIPPED_TAGS = new Set(["script", "style", "button", "svg", "noscript", "template"]);

  /**
   * The marks of a piece of a paragraph. X nests marks of one kind
   * (`<b><strong>`, `<i><b><strong>`, `<i><em>`), and a mark already open
   * gives no second one. `href` is the link the piece stands in.
   * @typedef {{ bold?: boolean, italic?: boolean, href?: string }} WebMarks
   */
  /**
   * A piece of a paragraph: text, code, a picture, or a line break.
   * @typedef {{ kind: "text" | "code" | "atom" | "break", text: string, marks: WebMarks }} WebRun
   */
  /**
   * A Markdown block of the article. A list names its kind and whether it is written
   * with the other marker (`*`, `1)`), which a list right after a list of its
   * kind takes: CommonMark reads two lists of one marker in a row as one.
   * @typedef {{ markdown: string, list: null | { ordered: boolean, other: boolean } }} MarkdownBlock
   */

  // The values of `white-space` that show the line breaks of the text.
  const LINE_KEEPING = new Set(["pre", "pre-wrap", "pre-line", "break-spaces"]);

  /**
   * Whether `node` shows the line breaks of its text, or `null` when its
   * parent decides. The page's style says so; where it is not read (a page
   * without X's style sheet) X's class `whitespace-*` does.
   * @param {Element} node
   * @returns {boolean | null}
   */
  function ownLineKeeping(node) {
    let computed = "";
    try {
      computed = node.ownerDocument?.defaultView?.getComputedStyle(node).whiteSpace ?? "";
    } catch { /* A style the page cannot give leaves the class to say. */ }
    if (computed) return LINE_KEEPING.has(computed);
    const match = /(?:^|\s)whitespace-(pre|pre-wrap|pre-line|break-spaces|normal|nowrap)(?:\s|$)/.exec(node.getAttribute("class") || "");
    return match ? LINE_KEEPING.has(match[1] ?? "") : null;
  }

  /** @param {Element | null} start */
  function linesKept(start) {
    for (let node = start; node; node = node.parentElement) {
      const own = ownLineKeeping(node);
      if (own !== null) return own;
    }
    return false;
  }

  /**
   * The Markdown of a picture of the article, or text for an emoji.
   * @param {Element} node
   * @returns {WebRun | null}
   */
  function webMedia(node) {
    const src = node.getAttribute("src") || "";
    if (node.localName === "img") {
      if (!src) return null;
      if (src.includes("/emoji/")) return { kind: "text", text: node.getAttribute("alt") || "", marks: {} };
      if (src.includes("profile_images")) return null;
      let absolute = src;
      try { absolute = new URL(src, node.ownerDocument.baseURI).href; } catch { /* Kept as the page wrote it. */ }
      return { kind: "atom", text: `![](${destination(normalizeXArticleImageUrl(absolute))})`, marks: {} };
    }
    // A video under `blob:` lives only in the tab.
    return /^https:\/\/video\.twimg\.com\//.test(src) ? { kind: "atom", text: `![](${destination(src)})`, marks: {} } : null;
  }

  /**
   * The pieces of a paragraph in `node`, in order, with the marks around each.
   * A heading is `plain`: it keeps no emphasis, as the earlier reader's
   * headings keep none (`collectDraftEditorBlocks`). `keepLines`: the
   * node shows the line breaks of its text (`white-space: pre-wrap`).
   * @param {Node} node
   * @param {WebMarks} marks
   * @param {boolean} plain
   * @param {WebRun[]} runs
   * @param {boolean} keepLines
   */
  function webRuns(node, marks, plain, runs, keepLines) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = String(node.nodeValue || "");
      const lines = keepLines ? text.split(/\r\n|\r|\n/) : [text];
      lines.forEach((line, index) => {
        if (index) runs.push({ kind: "break", text: "\n", marks });
        if (line) runs.push({ kind: "text", text: line, marks });
      });
      return;
    }
    if (!isDomElement(node)) return;
    const tag = node.localName;
    if (WEB_SKIPPED_TAGS.has(tag)) return;
    if (tag === "br") { runs.push({ kind: "break", text: "\n", marks }); return; }
    if (tag === "img" || tag === "video") {
      const media = webMedia(node);
      if (media) runs.push({ ...media, marks: media.kind === "atom" ? (marks.href ? { href: marks.href } : {}) : marks });
      return;
    }
    // Code is its text: no marks inside it.
    if (tag === "code") {
      runs.push({ kind: "code", text: String(node.textContent || "").replace(/\s/g, " "), marks });
      return;
    }
    /** @type {WebMarks} */
    let inside = marks;
    if (!plain && (tag === "strong" || tag === "b")) inside = { ...marks, bold: true };
    else if (!plain && (tag === "em" || tag === "i")) inside = { ...marks, italic: true };
    else if (tag === "a") {
      const href = node.getAttribute("href");
      if (href) {
        let absolute = href;
        try { absolute = new URL(href, node.ownerDocument.baseURI).href; } catch { /* Kept as the page wrote it. */ }
        inside = { ...marks, href: absolute };
      }
    }
    const keep = ownLineKeeping(node) ?? keepLines;
    for (const child of node.childNodes) webRuns(child, inside, plain, runs, keep);
  }

  /**
   * Code as a CommonMark code span: a fence longer than the longest run of
   * backticks inside it, and a space inside the fence where the code starts
   * or ends with a backtick (the rule of turndown, which Defuddle uses).
   * @param {string} code
   */
  function codeSpan(code) {
    const longest = Math.max(0, ...(code.match(/`+/g) || []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    const pad = /^`|^ .*?[^ ].* $|`$/.test(code) ? " " : "";
    return `${fence}${pad}${code}${pad}${fence}`;
  }

  /**
   * An address as the destination of a CommonMark link, read back as the
   * same address: spaces percent-encoded; a backslash, `<` and square
   * brackets escaped (`[[` would start a wikilink for the app), parentheses
   * escaped unless they pair, and an `&` that would read as a character
   * reference escaped.
   * @param {string} url
   */
  function destination(url) {
    let value = url.replace(/\s/g, (char) => encodeURIComponent(char)).replace(/[\\<[\]]/g, "\\$&");
    let depth = 0;
    for (const char of value) {
      if (char === "(") depth += 1;
      else if (char === ")" && --depth < 0) break;
    }
    if (depth !== 0) value = value.replace(/[()]/g, "\\$&");
    return value.replace(CHARACTER_REFERENCE, "\\&");
  }

  // `&` that CommonMark reads as the start of a character reference.
  const CHARACTER_REFERENCE = /&(?=#\d{1,7};|#[xX][\da-fA-F]{1,6};|[A-Za-z][A-Za-z\d]{0,31};)/g;
  const REFERENCE_START = new RegExp(`^${CHARACTER_REFERENCE.source}`);

  // ── Addresses in the text (GFM's autolink literal) ───────────────────────
  //
  // The reading of the app (remark-gfm) makes an address in the text a link
  // and takes its characters as written: an escape inside one stays in the
  // address. So an address the text shows is written without escapes, or,
  // where that is not read back as the same address, as a link of its own.
  // The rules are those of `micromark-extension-gfm-autolink-literal` 2.1.0,
  // which reads the source, and of `mdast-util-gfm-autolink-literal`, which
  // reads the text left over; both are read here on one piece of text.

  /** @typedef {{ start: number, end: number, href: string, kind: "http" | "www" | "email" }} WebAddress */

  /** @param {number | null} code */
  const isAsciiAlpha = (code) => code !== null && ((code >= 65 && code <= 90) || (code >= 97 && code <= 122));
  /** @param {number | null} code */
  const isAsciiAlphanumeric = (code) => isAsciiAlpha(code) || (code !== null && code >= 48 && code <= 57);
  /** @param {number | null} code */
  const isAddressSpace = (code) => code !== null && /\s/.test(String.fromCharCode(code));
  /** @param {number | null} code */
  const isAddressPunctuation = (code) => code !== null && /\p{P}|\p{S}/u.test(String.fromCharCode(code));
  /** @param {number | null} code */
  const isAtext = (code) => code === 43 || code === 45 || code === 46 || code === 95 || isAsciiAlphanumeric(code);
  // The characters a path ends on only when trail follows them.
  const PATH_CHECKED = new Set([33, 34, 38, 39, 41, 42, 44, 46, 58, 59, 60, 63, 93, 95, 126]);
  const TRAIL = new Set([33, 34, 39, 41, 42, 44, 46, 58, 59, 63, 95, 126]);

  /**
   * The reader of an address of the source at a place of `text`, as
   * micromark's: the address that starts there, or `null`. `previous` is the
   * code before the text, `null` at a start.
   * @param {string} text
   * @param {number | null} [previous]
   * @returns {(at: number) => WebAddress | null}
   */
  function addressReader(text, previous = null) {
    /** @param {number} at */
    const code = (at) => (at >= 0 && at < text.length ? text.charCodeAt(at) : null);
    /** @param {number} at */
    const before = (at) => (at > 0 ? code(at - 1) : previous);
    // A trail: punctuation an address does not end with, then its end.
    /** @param {number} at */
    const isTrail = (at) => {
      for (let k = at; ;) {
        const c = code(k);
        if (c !== null && TRAIL.has(c)) { k += 1; continue; }
        if (c === 38) {
          k += 1;
          if (!isAsciiAlpha(code(k))) return false;
          while (isAsciiAlpha(code(k))) k += 1;
          if (code(k) !== 59) return false;
          k += 1;
          continue;
        }
        if (c === 93) {
          k += 1;
          const next = code(k);
          if (next === null || next === 40 || next === 91 || isAddressSpace(next)) return true;
          continue;
        }
        return c === 60 || c === null || isAddressSpace(c);
      }
    };
    /** @param {number} at */
    const domainEnd = (at) => {
      let underscore = false;
      let underscoreBefore = false;
      let seen = false;
      let k = at;
      for (;;) {
        const c = code(k);
        if (c === 46 || c === 95) {
          if (isTrail(k)) break;
          if (c === 95) underscore = true;
          else { underscoreBefore = underscore; underscore = false; }
          k += 1;
          continue;
        }
        if (c === null || isAddressSpace(c) || (c !== 45 && isAddressPunctuation(c))) break;
        seen = true;
        k += 1;
      }
      return underscoreBefore || underscore || !seen ? -1 : k;
    };
    /** @param {number} at */
    const pathEnd = (at) => {
      let open = 0;
      let close = 0;
      for (let k = at; ;) {
        const c = code(k);
        if (c === 40) { open += 1; k += 1; continue; }
        if (c === 41 && close < open) { close += 1; k += 1; continue; }
        if (c !== null && PATH_CHECKED.has(c)) {
          if (isTrail(k)) return k;
          if (c === 41) close += 1;
          k += 1;
          continue;
        }
        if (c === null || isAddressSpace(c)) return k;
        k += 1;
      }
    };
    /** @param {number} at @returns {WebAddress | null} */
    const email = (at) => {
      const p = before(at);
      if (!isAtext(code(at)) || p === 47 || isAtext(p)) return null;
      let k = at;
      while (isAtext(code(k))) k += 1;
      if (code(k) !== 64) return null;
      k += 1;
      let dot = false;
      let data = false;
      for (;;) {
        const c = code(k);
        if (c === 46) {
          if (!isAsciiAlphanumeric(code(k + 1))) break;
          dot = true;
          k += 1;
          continue;
        }
        if (c === 45 || c === 95 || isAsciiAlphanumeric(c)) { data = true; k += 1; continue; }
        break;
      }
      return data && dot && isAsciiAlpha(code(k - 1)) ? { start: at, end: k, href: `mailto:${text.slice(at, k)}`, kind: "email" } : null;
    };
    /** @param {number} at @returns {WebAddress | null} */
    const www = (at) => {
      const p = before(at);
      const w = /** @param {number | null} c */ (c) => c === 87 || c === 119;
      if (!w(code(at)) || !(p === null || p === 40 || p === 42 || p === 95 || p === 91 || p === 93 || p === 126 || isAddressSpace(p))) return null;
      if (!w(code(at + 1)) || !w(code(at + 2)) || code(at + 3) !== 46 || code(at + 4) === null) return null;
      const domain = domainEnd(at);
      if (domain < 0) return null;
      const end = pathEnd(domain);
      return { start: at, end, href: `http://${text.slice(at, end)}`, kind: "www" };
    };
    /** @param {number} at @returns {WebAddress | null} */
    const protocol = (at) => {
      const c = code(at);
      if (!(c === 72 || c === 104) || isAsciiAlpha(before(at))) return null;
      let k = at + 1;
      while (isAsciiAlpha(code(k)) && k - at < 5) k += 1;
      const name = text.slice(at, k).toLowerCase();
      if (code(k) !== 58 || (name !== "http" && name !== "https") || code(k + 1) !== 47 || code(k + 2) !== 47) return null;
      k += 3;
      const first = code(k);
      if (first === null || first < 32 || first === 127 || isAddressSpace(first) || isAddressPunctuation(first)) return null;
      const domain = domainEnd(k);
      if (domain < 0) return null;
      const end = pathEnd(domain);
      return { start: at, end, href: text.slice(at, end), kind: "http" };
    };
    return (at) => {
      const c = code(at);
      return email(at) ?? (c === 72 || c === 104 ? protocol(at) : c === 87 || c === 119 ? www(at) : null);
    };
  }

  /**
   * The addresses of `text` as remark-gfm makes them links, by UTF-16
   * offsets: those of the source, then those of the text left over.
   * @param {string} text
   * @returns {WebAddress[]}
   */
  function findAddresses(text) {
    // Every address has one of these.
    if (!/@|:\/\/|www\./i.test(text)) return [];
    const read = addressReader(text);
    /** @type {WebAddress[]} */
    const found = [];
    for (let at = 0; at < text.length;) {
      const address = read(at);
      if (address && address.end > at) { found.push(address); at = address.end; } else at += 1;
    }
    return [...found, ...treeAddresses(text, found)].sort((a, b) => a.start - b.start);
  }

  /**
   * The addresses mdast-util-gfm-autolink-literal makes links of in the
   * text of `text` between the links `found` the source gave, each piece of
   * it a text node of the tree.
   * @param {string} text
   * @param {readonly WebAddress[]} found
   * @returns {WebAddress[]}
   */
  function treeAddresses(text, found) {
    /** @type {WebAddress[]} */
    const more = [];
    /** @type {Array<[number, number]>} */
    let pieces = [];
    let from = 0;
    for (const address of found) { pieces.push([from, address.start]); from = address.end; }
    pieces.push([from, text.length]);
    /** @param {string} piece @param {number} index @param {boolean} [mail] */
    const startsWell = (piece, index, mail = false) => {
      const c = index > 0 ? piece.charCodeAt(index - 1) : null;
      return (c === null || isAddressSpace(c) || isAddressPunctuation(c)) && (!mail || c !== 47);
    };
    /** @type {Array<[number, number]>} */
    const left = [];
    for (const [start, end] of pieces) {
      const piece = text.slice(start, end);
      let rest = 0;
      const pattern = /(https?:\/\/|www(?=\.))([-.\w]+)([^ \t\r\n]*)/gi;
      for (let match = pattern.exec(piece); match; match = pattern.exec(piece)) {
        const [whole, scheme = "", host = "", path = ""] = match;
        const www = /^w/i.test(scheme);
        const domain = www ? scheme + host : host;
        const split = startsWell(piece, match.index) && correctDomain(domain) ? splitAddress(domain + path) : "";
        if (!split) { pattern.lastIndex = match.index + 1; continue; }
        const shown = (www ? "" : scheme) + split;
        more.push({ start: start + match.index, end: start + match.index + shown.length, href: (www ? "http://" : "") + shown, kind: www ? "www" : "http" });
        left.push([start + rest, start + match.index]);
        left.push([start + match.index + shown.length, start + match.index + whole.length]);
        rest = match.index + whole.length;
      }
      left.push([start + rest, end]);
    }
    pieces = left.filter(([start, end]) => end > start);
    for (const [start, end] of pieces) {
      const piece = text.slice(start, end);
      const pattern = /(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu;
      for (let match = pattern.exec(piece); match; match = pattern.exec(piece)) {
        if (!startsWell(piece, match.index, true) || /[-\d_]$/.test(match[2] ?? "")) { pattern.lastIndex = match.index + 1; continue; }
        more.push({ start: start + match.index, end: start + match.index + match[0].length, href: `mailto:${match[0]}`, kind: "email" });
      }
    }
    return more;
  }

  /** @param {string} domain */
  function correctDomain(domain) {
    const parts = domain.split(".");
    const bad = /** @param {string | undefined} part */ (part) => Boolean(part && (/_/.test(part) || !/[a-zA-Z\d]/.test(part)));
    return parts.length >= 2 && !bad(parts[parts.length - 1]) && !bad(parts[parts.length - 2]);
  }

  /**
   * An address without the punctuation it ends with, the closing
   * parentheses it opened kept, or `""`.
   * @param {string} url
   */
  function splitAddress(url) {
    const trail = /[!"&'),.:;<>?\]}]+$/.exec(url);
    if (!trail) return url;
    let kept = url.slice(0, trail.index);
    let rest = trail[0];
    const opened = (kept.match(/\(/g) || []).length;
    let closed = (kept.match(/\)/g) || []).length;
    for (let at = rest.indexOf(")"); at !== -1 && opened > closed; at = rest.indexOf(")")) {
      kept += rest.slice(0, at + 1);
      rest = rest.slice(at + 1);
      closed += 1;
    }
    return kept;
  }

  /**
   * One unit of a paragraph as it is written: a character of text, a space,
   * a line break, code, a picture, or a link with the units of its text.
   * `bold` and `italic` are the emphasis around the unit; a link's are the
   * emphasis written around the whole link, and its units carry the rest.
   * `markdown` is a character as written, escaped where CommonMark would
   * read it as a sign; `entity`, as a character reference instead.
   * `address` is the number of the address of the text the character is
   * part of, written as it is (`findAddresses`), or -1. `order` is the
   * place of the unit in the paragraph; a `pinned` sign keeps its emphasis
   * when a repair would set it outside (`repairEmphasis`). `shownBold` and
   * `shownItalic` are the emphasis before the repairs.
   * @typedef {{ kind: "char" | "space" | "break" | "code" | "image" | "link", text: string, bold: boolean, italic: boolean,
   *   href: string | null, units: WebUnit[], entity: boolean, markdown: string, address: number,
   *   order: number, pinned: boolean, shownBold: boolean, shownItalic: boolean, charClass?: "W" | "P" | "O" }} WebUnit
   */
  /** An address of the text: its units, as it is written, and its link. @typedef {{ units: WebUnit[], href: string }} WebTextAddress */

  /**
   * @param {WebUnit["kind"]} kind
   * @param {string} text
   * @param {WebMarks} marks
   * @returns {WebUnit}
   */
  function webUnit(kind, text, marks) {
    return { kind, text, bold: Boolean(marks.bold), italic: Boolean(marks.italic), href: marks.href ?? null, units: [], entity: false, markdown: text, address: -1, order: -1, pinned: false,
      shownBold: false, shownItalic: false };
  }

  /** @param {WebUnit | undefined} unit */
  const isSolid = (unit) => unit?.kind === "char" || unit?.kind === "code";
  /** @param {WebUnit | undefined} unit */
  const isBlank = (unit) => unit?.kind === "space" || unit?.kind === "break";

  /**
   * CommonMark's class of a character next to an emphasis sign: whitespace
   * (and a line's edge), punctuation (Unicode P and S), or other, as
   * micromark, the parser of the app, tells them. It reads UTF-16 code
   * units, so a character beyond them (an emoji) is a pair of surrogates,
   * which are other.
   * @param {string | undefined} char
   * @returns {"W" | "P" | "O"}
   */
  function charClass(char) {
    if (char === undefined || /^\s$/u.test(char)) return "W";
    if (char.length > 1) return "O";
    return /^[\p{P}\p{S}]$/u.test(char) ? "P" : "O";
  }

  /**
   * The class of the edge of `unit` as written: a line break is `\` and a
   * line ending, code, a picture and a link start and end with signs.
   * @param {WebUnit} unit
   * @param {"left" | "right"} side
   */
  function edgeClass(unit, side) {
    if (unit.kind === "char") return unit.entity ? "P" : (unit.charClass ??= charClass(unit.text));
    if (unit.kind === "space") return "W";
    if (unit.kind === "break") return side === "left" ? "P" : "W";
    return "P";
  }

  /**
   * The units of a paragraph: spaces collapsed as the browser shows them,
   * none at a line's edges; a space, a line break or a picture inside the
   * marks both its neighbours share (`** x **` is no emphasis); the
   * units of one link gathered into it; each address of the text marked,
   * or made a link where `explicit` has its number; the characters at the
   * places `references` has written as character references, those at the
   * places `pinned` has pinned.
   * @param {readonly WebRun[]} runs
   * @param {boolean} breaks whether line breaks stay; a heading has none.
   * @param {ReadonlySet<number>} explicit
   * @param {ReadonlySet<number>} references
   * @param {ReadonlySet<number>} pinned
   * @returns {{ sequence: WebUnit[], addresses: WebTextAddress[] }}
   */
  function webUnits(runs, breaks, explicit, references, pinned) {
    /** @type {WebUnit[]} */
    const units = [];
    for (const run of runs) {
      if (run.kind === "text") {
        for (const char of run.text) units.push(/\s/.test(char) ? webUnit("space", " ", run.marks) : webUnit("char", char, run.marks));
      } else if (run.kind === "code") {
        // Code right after code of the same marks is one span: two spans in
        // a row would read as one fence of two backticks.
        const last = units[units.length - 1];
        const unit = webUnit("code", run.text, run.marks);
        if (last?.kind === "code" && last.bold === unit.bold && last.italic === unit.italic && last.href === unit.href) last.text += run.text;
        else if (run.text) units.push(unit);
      } else if (run.kind === "atom") {
        units.push(webUnit("image", run.text, run.marks));
      } else {
        units.push(breaks ? webUnit("break", "\n", run.marks) : webUnit("space", " ", run.marks));
      }
    }
    /** @type {WebUnit[]} */
    const kept = [];
    for (const unit of units) {
      const last = kept[kept.length - 1];
      if (unit.kind === "space" && (!last || isBlank(last))) continue;
      if (unit.kind === "break") {
        if (last?.kind === "space") kept.pop();
        if (!kept.length) continue;
      }
      kept.push(unit);
    }
    while (isBlank(kept[kept.length - 1])) kept.pop();
    kept.forEach((unit, index) => {
      unit.order = index;
      unit.entity = references.has(index);
      unit.pinned = pinned.has(index);
    });
    // The nearest text or code on each side of each unit, and the nearest
    // unit that is not a space or a line break.
    /** @type {Array<WebUnit | undefined>} */
    const solidBefore = [];
    /** @type {Array<WebUnit | undefined>} */
    const solidAfter = [];
    /** @type {Array<WebUnit | undefined>} */
    const filledBefore = [];
    /** @type {Array<WebUnit | undefined>} */
    const filledAfter = [];
    for (let index = 0, solid, filled; index < kept.length; index += 1) {
      solidBefore[index] = solid;
      filledBefore[index] = filled;
      const unit = /** @type {WebUnit} */ (kept[index]);
      if (isSolid(unit)) solid = unit;
      if (!isBlank(unit)) filled = unit;
    }
    for (let index = kept.length - 1, solid, filled; index >= 0; index -= 1) {
      solidAfter[index] = solid;
      filledAfter[index] = filled;
      const unit = /** @type {WebUnit} */ (kept[index]);
      if (isSolid(unit)) solid = unit;
      if (!isBlank(unit)) filled = unit;
    }
    kept.forEach((unit, index) => {
      if (isSolid(unit)) return;
      const before = solidBefore[index];
      const after = solidAfter[index];
      unit.bold = Boolean(before?.bold && after?.bold);
      unit.italic = Boolean(before?.italic && after?.italic);
      if (unit.kind !== "image") {
        const linkBefore = filledBefore[index];
        unit.href = linkBefore?.href && linkBefore.href === filledAfter[index]?.href ? linkBefore.href : null;
      }
    });
    /** @type {WebUnit[]} */
    const sequence = [];
    for (const unit of kept) {
      const last = sequence[sequence.length - 1];
      if (!unit.href) sequence.push(unit);
      else if (last?.kind === "link" && last.href === unit.href) last.units.push(unit);
      else sequence.push({ ...webUnit("link", "", {}), href: unit.href, units: [unit] });
    }
    const addresses = markAddresses(sequence, explicit);
    for (const unit of kept) {
      unit.shownBold = unit.bold;
      unit.shownItalic = unit.italic;
    }
    for (const link of sequence) {
      if (link.kind !== "link") continue;
      const solid = link.units.filter(isSolid);
      const basis = solid.length ? solid : link.units;
      link.bold = basis.every((unit) => unit.bold);
      link.italic = basis.every((unit) => unit.italic);
    }
    escapeUnits(sequence);
    return { sequence, addresses };
  }

  /**
   * Marks the addresses of the text of `sequence` (`findAddresses`) on their
   * units, in place; an address whose number `explicit` has becomes a link
   * of its own, `[www.x.com](http://www.x.com)`. An address is read in a
   * piece of text of one emphasis between code, pictures, links and line
   * breaks, as remark-gfm reads the text of one node.
   * @param {WebUnit[]} sequence
   * @param {ReadonlySet<number>} explicit
   * @returns {WebTextAddress[]}
   */
  function markAddresses(sequence, explicit) {
    /** @type {WebTextAddress[]} */
    const addresses = [];
    /** @type {Map<WebUnit, WebUnit>} the first unit of each address made a link, and the link */
    const links = new Map();
    /** @param {WebUnit[]} piece */
    const read = (piece) => {
      if (!piece.length) return;
      /** @type {number[]} */
      const offsets = [];
      let text = "";
      for (const unit of piece) { offsets.push(text.length); text += unit.text; }
      for (const found of findAddresses(text)) {
        const units = piece.filter((_, index) => offsets[index] !== undefined && /** @type {number} */ (offsets[index]) >= found.start && /** @type {number} */ (offsets[index]) < found.end);
        const number = addresses.length;
        addresses.push({ units, href: found.href });
        const first = units[0];
        if (!first) continue;
        if (explicit.has(number)) {
          for (const unit of units) unit.href = found.href;
          links.set(first, { ...webUnit("link", "", {}), href: found.href, units });
        } else {
          for (const unit of units) unit.address = number;
        }
      }
    };
    /** @type {WebUnit[]} */
    let piece = [];
    for (const unit of sequence) {
      const last = piece[piece.length - 1];
      if ((unit.kind === "char" || unit.kind === "space") && (!last || (last.bold === unit.bold && last.italic === unit.italic))) piece.push(unit);
      else {
        read(piece);
        piece = unit.kind === "char" || unit.kind === "space" ? [unit] : [];
      }
    }
    read(piece);
    if (links.size) {
      const inLink = new Set([...links.values()].flatMap((link) => link.units));
      const rebuilt = sequence.flatMap((unit) => links.get(unit) ?? (inLink.has(unit) ? [] : [unit]));
      sequence.splice(0, sequence.length, ...rebuilt);
    }
    return addresses;
  }

  /**
   * Writes each character of `sequence` as CommonMark reads it as text: the
   * signs of emphasis, code, links and GFM's strikethrough escaped, and `]`
   * in a link's text. The signs that are signs only next to some
   * characters are `escapeInContext`'s, at a line's start `guardLines`'s.
   * @param {readonly WebUnit[]} sequence
   * @param {boolean} [inLink]
   */
  function escapeUnits(sequence, inLink = false) {
    for (const unit of sequence) {
      if (unit.kind === "link") escapeUnits(unit.units, true);
      if (unit.kind !== "char") continue;
      const sign = "\\*`~[".includes(unit.text) || (inLink && unit.text === "]");
      unit.markdown = sign && unit.address < 0 ? `\\${unit.text}` : unit.text;
    }
  }

  /** @typedef {"bold" | "italic"} EmphasisKey */
  /** @typedef {{ index: number, keys: EmphasisKey[], side: "start" | "end" }} EmphasisFault */

  /**
   * Where the emphasis of `items` as written breaks a rule of CommonMark, or
   * `null`. A run of `*` opens only before a character that is not a space,
   * and only after a space or punctuation when punctuation follows; it
   * closes the other way round. `outer` is the class of what stands around
   * the items: a line's edge, or the brackets of a link. The marks open
   * before each place are kept in `states`, and the reading resumes at the
   * place `from` with those kept there.
   * @param {readonly WebUnit[]} items
   * @param {"W" | "P"} outer
   * @param {(open: EmphasisKey[], close: EmphasisKey[], index: number) => void} [write]
   * @param {number} [from]
   * @param {EmphasisKey[][]} [states]
   * @returns {EmphasisFault | null}
   */
  function emphasisFault(items, outer, write, from = 0, states = []) {
    /** @type {EmphasisKey[]} */
    let open = states[from] ?? [];
    for (let index = from; index <= items.length; index += 1) {
      // The open marks are kept as they are: a change makes a new list.
      states[index] = open;
      const item = items[index];
      const bold = Boolean(item?.bold);
      const italic = Boolean(item?.italic);
      /** @param {EmphasisKey | undefined} key */
      const wants = (key) => (key === "bold" ? bold : italic);
      let keep = 0;
      while (keep < open.length && wants(open[keep])) keep += 1;
      // Nothing closes or opens inside an emphasis or outside one.
      if (keep === open.length && Number(bold) + Number(italic) === keep) continue;
      /** @type {EmphasisKey[]} */
      const wanted = bold && italic ? ["bold", "italic"] : bold ? ["bold"] : italic ? ["italic"] : [];
      const closing = open.slice(keep).reverse();
      /** @param {EmphasisKey} key */
      const reach = (key) => {
        let end = index;
        while (end < items.length && items[end]?.[key]) end += 1;
        return end - index;
      };
      // A mark that goes on longer opens outside the other.
      const opening = wanted.filter((key) => !open.slice(0, keep).includes(key))
        .sort((a, b) => reach(b) - reach(a) || (a === "bold" ? -1 : 1));
      const previous = items[index - 1];
      const before = previous ? edgeClass(previous, "right") : outer;
      const after = item ? edgeClass(item, "left") : outer;
      const canOpen = after !== "W" && (after !== "P" || before !== "O");
      const canClose = before !== "W" && (before !== "P" || after !== "O");
      // Signs that close and open at one place are one run: it must do both.
      if (closing.length && (!canClose || (opening.length && !canOpen))) {
        return !canClose ? { index: index - 1, keys: closing, side: "end" } : { index, keys: opening, side: "start" };
      }
      if (opening.length && !canOpen) return { index, keys: opening, side: "start" };
      open = [...open.slice(0, keep), ...opening];
      write?.(opening, closing, index);
    }
    return null;
  }

  /**
   * Makes the emphasis of `items` writable where `fault` says it is not, the
   * text left as it is shown: a space, a line break, a picture or
   * punctuation at the edge of the emphasis stands outside it (`**Note:**`
   * before a letter is `**Note**:`), emphasis at the edge of a link goes
   * inside it, and a letter next to code at the edge of emphasis is
   * written as a character reference (`*`npm`*&#x73;`), the one way
   * CommonMark leaves. Returns the place from which the emphasis is read
   * again: the start of each emphasis the repair shortened, whose nesting
   * with the others may change, or the place of the character written as a
   * reference. The places before it read as they did.
   * @param {WebUnit[]} items
   * @param {EmphasisFault} fault
   */
  function repairEmphasis(items, fault) {
    const edge = /** @type {WebUnit} */ (items[fault.index]);
    const movable = edge.kind === "space" || edge.kind === "break" || edge.kind === "image" || edge.kind === "link"
      || (edge.kind === "char" && !edge.entity && !edge.pinned && charClass(edge.text) !== "O");
    const at = fault.side === "end" ? fault.index + 1 : fault.index - 1;
    const outside = items[at];
    if (!movable && outside?.kind === "char" && !outside.entity) {
      outside.entity = true;
      return Math.min(fault.index, at);
    }
    let from = fault.index;
    for (const key of fault.keys) {
      edge[key] = false;
      let start = fault.index;
      while (start > 0 && items[start - 1]?.[key]) start -= 1;
      from = Math.min(from, start);
    }
    return from;
  }

  /**
   * A piece of a paragraph as written: a character of the text, or signs.
   * `inLink`: the piece stands in the text of a link.
   * @typedef {{ text: string, unit: WebUnit | null, inLink?: boolean }} WebToken
   */

  /**
   * `items` as written with their emphasis, `*` for italics and `**` for
   * bold, the signs of Defuddle, which writes the other articles of the
   * clipper.
   * @param {WebUnit[]} items
   * @param {"W" | "P"} outer
   * @returns {WebToken[]}
   */
  function emphasisTokens(items, outer) {
    /** @type {EmphasisKey[][]} */
    const states = [];
    let fault = emphasisFault(items, outer, undefined, 0, states);
    // Each repair takes a mark off a unit or writes a character as a
    // reference, so they end.
    while (fault) {
      fault = emphasisFault(items, outer, undefined, repairEmphasis(items, fault), states);
    }
    /** @type {string[]} */
    const signs = [];
    const sign = /** @param {EmphasisKey} key */ (key) => (key === "bold" ? "**" : "*");
    emphasisFault(items, outer, (opening, closing, index) => {
      signs[index] = closing.map(sign).join("") + opening.map(sign).join("");
    });
    /** @type {WebToken[]} */
    const tokens = [];
    items.forEach((item, index) => {
      if (signs[index]) tokens.push({ text: signs[index], unit: null });
      tokens.push(...unitTokens(item));
    });
    if (signs[items.length]) tokens.push({ text: signs[items.length] ?? "", unit: null });
    return tokens;
  }

  /**
   * @param {WebUnit} unit
   * @returns {WebToken[]}
   */
  function unitTokens(unit) {
    if (unit.kind === "char") return [{ text: "", unit }];
    if (unit.kind === "space") return [{ text: " ", unit }];
    if (unit.kind === "break") return [{ text: "\\\n", unit: null }];
    if (unit.kind === "code") return [{ text: codeSpan(unit.text), unit: null }];
    if (unit.kind === "image") return [{ text: unit.text, unit: null }];
    // The emphasis around the link is written outside it; inside, the rest.
    const inner = unit.units.map((item) => ({ ...item, bold: item.bold && !unit.bold, italic: item.italic && !unit.italic }));
    return [{ text: "[", unit: null }, ...emphasisTokens(inner, "P").map((token) => ({ ...token, inLink: true })),
      { text: `](${destination(unit.href ?? "")})`, unit: null }];
  }

  /** @param {WebToken} token */
  function tokenText(token) {
    const unit = token.unit;
    if (!unit) return token.text;
    return unit.entity ? `&#x${(unit.text.codePointAt(0) ?? 0).toString(16).toUpperCase()};` : unit.markdown;
  }

  // The characters `escapeInContext` decides on.
  const CONTEXT_SIGNS = new Set(["_", "<", "&", "!", "=", "$", "["]);

  // What CommonMark reads as inline HTML or an autolink from a `<` on:
  // an autolink, an open or closing tag, a comment, a processing
  // instruction, a declaration, CDATA.
  const HTML_START = new RegExp([
    "<[A-Za-z][A-Za-z\\d+.-]{1,31}:[^\\s<>]*>",
    "<[A-Za-z\\d.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z\\d](?:[A-Za-z\\d-]{0,61}[A-Za-z\\d])?(?:\\.[A-Za-z\\d](?:[A-Za-z\\d-]{0,61}[A-Za-z\\d])?)*>",
    "<[A-Za-z][A-Za-z\\d-]*(?:\\s+[A-Za-z_:][A-Za-z\\d_.:-]*(?:\\s*=\\s*(?:[^\\s\"'=<>`]+|'[^']*'|\"[^\"]*\"))?)*\\s*\\/?>",
    "<\\/[A-Za-z][A-Za-z\\d-]*\\s*>",
    "<!--(?:-?>|[\\s\\S]*?-->)",
    "<\\?[\\s\\S]*?\\?>",
    "<![A-Za-z][^>]*>",
    "<!\\[CDATA\\[[\\s\\S]*?\\]\\]>",
  ].join("|"), "y");

  /**
   * Escapes the characters of the text that are signs only next to some
   * others, read on the paragraph as written, its signs, code and
   * addresses too: `_` off a word (`snake_case` stays as it is), `<` that
   * starts a tag (`x<y` stays as it is), `&` before a character reference,
   * `!` before a link, `==` of a highlight, `$` that opens a formula in the
   * reading of the app, a `[` before a link as a reference (`\[[` would
   * start a wikilink for the app and Obsidian). Each of them is punctuation
   * with its escape or without, so the emphasis written stays as it is. The
   * characters of an address stay as they are (`markAddresses`).
   * @param {readonly WebToken[]} tokens
   */
  function escapeInContext(tokens) {
    if (!tokens.some((token) => token.unit && CONTEXT_SIGNS.has(token.unit.text))) return;
    /** @type {Array<{ char: string, unit: WebUnit | null }>} */
    const chars = [];
    for (const token of tokens) {
      const text = tokenText(token);
      // A character of the text is the last character it is written as.
      Array.from(text).forEach((char, index, all) => chars.push({ char, unit: index === all.length - 1 ? token.unit : null }));
    }
    const raw = chars.map((entry) => entry.char);
    /** @type {number[]} */
    const offsets = [];
    let written = "";
    for (const char of raw) { offsets.push(written.length); written += char; }
    /** @param {WebUnit | null | undefined} unit */
    const free = (unit) => Boolean(unit && !unit.entity && unit.address < 0 && unit.markdown === unit.text);
    raw.forEach((char, index) => {
      const unit = chars[index]?.unit;
      if (unit && unit.text === "[" && unit.address < 0 && raw[index + 1] === "[") unit.entity = true;
      if (!unit || !free(unit)) return;
      const before = raw[index - 1];
      const after = raw[index + 1];
      let escaped = false;
      if (char === "_") escaped = !(charClass(before) === "O" && charClass(after) === "O");
      else if (char === "<") {
        HTML_START.lastIndex = offsets[index] ?? 0;
        escaped = HTML_START.test(written);
      } else if (char === "&") escaped = REFERENCE_START.test(raw.slice(index, index + 40).join(""));
      else if (char === "!") escaped = after === "[";
      else if (char === "=") escaped = before === "=" || after === "=";
      if (escaped) unit.markdown = `\\${char}`;
    });
    // `$`: a run of them is escaped whole (`$$` of remark-math). Then the
    // dollars are read as the reading of the app reads them, from the
    // first; where one opens a formula, its closing `$` is escaped, which
    // leaves the dollars before it as they read, or the opening one where
    // the closing one is code or an address. Each round escapes one more.
    /** @type {Set<number>} */
    const escapedDollars = new Set();
    /** @param {number} index */
    const escapeDollar = (index) => {
      escapedDollars.add(index);
      const unit = chars[index]?.unit;
      if (unit) unit.markdown = "\\$";
    };
    raw.forEach((char, index) => {
      if (char === "$" && free(chars[index]?.unit) && (raw[index - 1] === "$" || raw[index + 1] === "$")) escapeDollar(index);
    });
    for (;;) {
      /** @type {[number, number] | null} */
      let formula = null;
      for (let index = 0; index < raw.length && !formula; index += 1) {
        if (raw[index] !== "$" || escapedDollars.has(index) || !free(chars[index]?.unit)) continue;
        const end = formulaEnd(raw, index, escapedDollars);
        if (end > 0) formula = [index, end];
      }
      if (!formula) break;
      const [open, close] = formula;
      escapeDollar(free(chars[close]?.unit) ? close : open);
    }
  }

  /**
   * Where the formula of `$…$` that the `$` at `index` of the paragraph as
   * written opens in the reading of the app ends, or -1, by the rule of
   * `remarkObsidianInlineMath`: it opens before a character that is not a
   * space, the formula reads everything as written, code too, a backslash
   * takes the next character with it, and the next `$` closes it unless a
   * space or a line ending stands before it. `escaped` are the dollars
   * written `\$`.
   * @param {readonly string[]} raw
   * @param {number} index
   * @param {ReadonlySet<number>} escaped
   */
  function formulaEnd(raw, index, escaped) {
    const next = raw[index + 1];
    if (next === undefined || /^[ \t\r\n]$/.test(next)) return -1;
    let afterSpace = false;
    for (let at = index + 1; at < raw.length; at += 1) {
      const char = raw[at];
      if (char === "\n") {
        afterSpace = true;
        continue;
      }
      if (char === "$" && !escaped.has(at)) return afterSpace ? -1 : at;
      if (char === "\\" || escaped.has(at)) {
        // A backslash and the character it takes; an escaped dollar is one.
        if (!escaped.has(at)) at += 1;
        if (raw[at] === "\n") afterSpace = true;
        else afterSpace = false;
        continue;
      }
      afterSpace = char === " " || char === "\t";
    }
    return -1;
  }

  /**
   * The Markdown of the units of a paragraph, and the numbers of the
   * addresses of `addresses` that the reading of the app would not read
   * back as written: one that does not start where it is, or runs on into
   * the signs after it (`**https://e.com**now`); and the places of the
   * characters to write as references where the writing makes an address
   * the text does not show (`www.e.com_[` is none, `www.e.com\\_\\[` one).
   * A paragraph that is not `plain` has the starts of its lines guarded
   * (`guardLines`).
   * @param {WebUnit[]} sequence
   * @param {readonly WebTextAddress[]} addresses
   * @param {boolean} plain
   */
  function writeUnits(sequence, addresses, plain) {
    const tokens = emphasisTokens(sequence, "W");
    escapeInContext(tokens);
    let written = "";
    /** @type {Array<[number, WebToken]>} */
    const starts = [];
    for (const token of tokens) {
      if (token.unit) starts.push([written.length, token]);
      written += tokenText(token);
    }
    // A guarded line has one sign more at its start: the places after it move.
    const markdown = plain ? written : guardLines(written);
    /** @type {number[]} */
    const shifts = [];
    if (markdown !== written) {
      let shift = 0;
      let from = 0;
      const lines = written.split("\n");
      const guarded = markdown.split("\n");
      lines.forEach((line, index) => {
        shift += (guarded[index] ?? line).length - line.length;
        from += line.length + 1;
        shifts.push(from, shift);
      });
    }
    /** @type {Map<WebUnit, number>} */
    const places = new Map();
    /** @type {Map<number, WebToken>} */
    const at = new Map();
    let line = 0;
    for (const [start, token] of starts) {
      // The places come in order, and so do the lines.
      while (line + 2 < shifts.length && start >= /** @type {number} */ (shifts[line])) line += 2;
      const place = start + (shifts.length ? /** @type {number} */ (shifts[line + 1]) : 0);
      places.set(/** @type {WebUnit} */ (token.unit), place);
      at.set(place, token);
    }
    /** @type {number[]} */
    const references = [];
    /** @type {number[]} */
    const failed = [];
    addresses.forEach((address, number) => {
      const first = address.units[0];
      const last = address.units[address.units.length - 1];
      if (!first || !last || first.address !== number) return;
      const start = places.get(first);
      const lastPlace = places.get(last);
      const text = address.units.map((unit) => unit.text).join("");
      const read = start === undefined ? null : addressReader(markdown)(start);
      const end = lastPlace === undefined ? -1 : lastPlace + last.text.length;
      // `[[` or `]]` in an address as written would make a wikilink; a
      // backslash before it would take its first character.
      const backslashes = start === undefined ? 0 : /\\*$/.exec(markdown.slice(Math.max(0, start - 16), start))?.[0].length ?? 0;
      if (!read || backslashes % 2 === 1 || address.units.some((unit) => unit.entity) || markdown.slice(start, end) !== text || read.end !== end || read.href !== address.href
        || /\[\[|\]\]/.test(text)) failed.push(number);
    });
    if (failed.length || !/@|:\/\/|www\./i.test(markdown)) return { markdown, failed, references, pins: [] };
    // An address the source would give where the text shows none: its `@`,
    // the `.` after `www` or the `:` after `http` written as a reference
    // stops it, and the text left is the text shown.
    const read = addressReader(markdown);
    for (const [start, token] of at) {
      const unit = /** @type {WebUnit} */ (token.unit);
      if (token.inLink || unit.address >= 0) continue;
      const extra = read(start);
      if (!extra) continue;
      const sign = extra.kind === "email" ? markdown.indexOf("@", start) : extra.kind === "www" ? start + 3 : markdown.indexOf(":", start);
      const stop = at.get(sign)?.unit;
      references.push(stop && stop.order >= 0 && !stop.entity ? stop.order : unit.order);
      break;
    }
    if (references.length) return { markdown, failed, references, pins: [] };
    // An address the tree's text would give where the text shows none: the
    // writing set a sign at the edge of emphasis outside it, and the text
    // node ends elsewhere than the text of that emphasis
    // (`**user@e.com_**4` read as `**user@e.com**_4`). The signs moved keep
    // their emphasis then, and a letter next to them is a reference.
    /** @type {WebUnit[]} */
    let node = [];
    let extra = false;
    const check = () => {
      if (node.length && treeAddresses(node.map((unit) => unit.text).join(""), []).length) extra = true;
      node = [];
    };
    for (const token of tokens) {
      const unit = token.unit;
      if (unit && !token.inLink && unit.address < 0) node.push(unit);
      else check();
    }
    check();
    /** @type {number[]} */
    const pins = extra ? sequence.filter((unit) => unit.kind === "char" && !unit.pinned
      && (unit.bold !== unit.shownBold || unit.italic !== unit.shownItalic)).map((unit) => unit.order) : [];
    return { markdown, failed, references, pins };
  }

  /**
   * Escapes the signs that would make a line of a paragraph start a
   * Markdown block of its own: a heading, a quote, a list item, a thematic break, the
   * underline of a heading, a row of a GFM table, an HTML block.
   * @param {string} markdown
   */
  function guardLines(markdown) {
    return markdown.split("\n").map((line) => {
      if (/^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes("|")) return `\\${line}`;
      return line
        .replace(/^(#{1,6})(?=[ \t]|$)/, "\\$1")
        .replace(/^>/, "\\>")
        .replace(/^<(?=[A-Za-z!/?])/, "\\<")
        .replace(/^([-+])(?=[ \t]|$)/, "\\$1")
        .replace(/^-(?=-|\s*$)/, "\\-")
        .replace(/^=+\s*$/, "\\$&")
        .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, "$1\\$2");
    }).join("\n");
  }

  /**
   * The Markdown of the inline content `nodes`, one paragraph. A heading
   * is `plain`: without emphasis and line breaks.
   * @param {readonly Node[]} nodes
   * @param {{ plain?: boolean, marks?: WebMarks }} [options]
   */
  function webParagraph(nodes, { plain = false, marks = {} } = {}) {
    /** @type {WebRun[]} */
    const runs = [];
    const keepLines = !plain && linesKept(nodes[0]?.parentElement ?? null);
    for (const node of nodes) webRuns(node, marks, plain, runs, keepLines);
    // An address the reading would not read back as written becomes a link
    // of its own; each round makes one more, so they end.
    /** @type {Set<number>} */
    const explicit = new Set();
    /** @type {Set<number>} */
    const references = new Set();
    /** @type {Set<number>} */
    const pinned = new Set();
    for (;;) {
      const { sequence, addresses } = webUnits(runs, !plain, explicit, references, pinned);
      const written = writeUnits(sequence, addresses, plain);
      if (!written.failed.length && !written.references.length && !written.pins.length) return written.markdown;
      for (const number of written.failed) explicit.add(number);
      for (const order of written.references) references.add(order);
      for (const order of written.pins) pinned.add(order);
    }
  }

  /** @param {Element} node */
  function isHtmlBlock(node) {
    return HTML_BLOCK_TAGS.has(node.localName) || Boolean(node.querySelector(HTML_BLOCK_SELECTOR));
  }

  /**
   * `text` as the body of a list item after `marker`: its further lines set
   * under the first one's text.
   * @param {string} marker
   * @param {readonly MarkdownBlock[]} markdownBlocks
   */
  function webListItem(marker, markdownBlocks) {
    const indent = " ".repeat(marker.length + 1);
    // A nested list follows its line directly; paragraphs stand apart, and
    // so does a list whose first line starts an ordered list from a number
    // other than 1, at once or inside its first item (`- 3. x`): CommonMark
    // would read it as more of the line before it.
    const close = /** @param {MarkdownBlock} markdownBlock */ (markdownBlock) => {
      if (!markdownBlock.list) return false;
      let line = markdownBlock.markdown.split("\n", 1)[0] ?? "";
      for (let marker = /^(?:[-*]|(\d{1,9})[.)]) /.exec(line); marker; marker = /^(?:[-*]|(\d{1,9})[.)]) /.exec(line)) {
        if (marker[1] !== undefined && Number(marker[1]) !== 1) return false;
        line = line.slice(marker[0].length);
      }
      return true;
    };
    const body = markdownBlocks.map((markdownBlock, index) => (index === 0 ? "" : close(markdownBlock) ? "\n" : "\n\n") + markdownBlock.markdown).join("");
    return body.split("\n").map((line, index) => (index === 0 ? `${marker} ${line}` : line ? `${indent}${line}` : "")).join("\n");
  }

  // The largest number of an ordered list item CommonMark reads: nine digits.
  const MAX_LIST_NUMBER = 999999999;

  /** @param {string | null} value */
  function listNumber(value) {
    const number = Number(value ?? "");
    return value !== null && value.trim() !== "" && Number.isInteger(number) && number >= 0 && number <= MAX_LIST_NUMBER ? number : null;
  }

  /**
   * The Markdown of a list. An item's `value` gives its number, and the
   * items after it follow on; Markdown numbers a list from its first item
   * only, so an item whose number does not follow starts a list of its own.
   * `other`: the list starts with the other marker, as after a list of its
   * kind; each list after it takes the other one again.
   * @param {Element} node
   * @param {boolean} other
   * @returns {MarkdownBlock[]}
   */
  function webList(node, other) {
    const ordered = node.localName === "ol";
    let number = ordered ? listNumber(node.getAttribute("start")) ?? 1 : 1;
    /** @type {MarkdownBlock[]} */
    const lists = [];
    /** @type {string[]} */
    let items = [];
    let style = other;
    let expected = number;
    const flush = () => {
      if (items.length) lists.push({ markdown: items.join("\n"), list: { ordered, other: style } });
      items = [];
    };
    for (const item of node.children) {
      if (item.localName !== "li") continue;
      const value = ordered ? listNumber(item.getAttribute("value")) : null;
      if (value !== null) number = value;
      const markdownBlocks = webMarkdownBlocks(item);
      if (markdownBlocks.length) {
        if (ordered && items.length && number !== expected) {
          flush();
          style = !style;
        }
        items.push(webListItem(ordered ? `${number}${style ? ")" : "."}` : style ? "*" : "-", markdownBlocks));
        expected = number + 1;
      }
      number = Math.min(number + 1, MAX_LIST_NUMBER);
    }
    flush();
    return lists;
  }

  /**
   * The text of a code block, its line breaks those of its text and of
   * its `<br>`.
   * @param {Node} node
   * @returns {string}
   */
  function preText(node) {
    if (node.nodeType === Node.TEXT_NODE) return String(node.nodeValue || "");
    if (!isDomElement(node) || WEB_SKIPPED_TAGS.has(node.localName)) return "";
    if (node.localName === "br") return "\n";
    return [...node.childNodes].map(preText).join("");
  }

  /**
   * The Markdown blocks of one HTML block. `previous` is the Markdown block before it,
   * which a list of the same kind must not continue.
   * @param {Element} node
   * @param {MarkdownBlock | null} previous
   * @returns {MarkdownBlock[]}
   */
  function webMarkdownBlock(node, previous) {
    const tag = node.localName;
    if (/^h[1-6]$/.test(tag)) {
      // A run of `#` at the end after a space would close the heading.
      const text = webParagraph([...node.childNodes], { plain: true }).replace(/(^|\s)(#+)$/, "$1\\$2");
      return text ? [{ markdown: `${tag === "h1" || tag === "h2" ? "##" : "###"} ${text}`, list: null }] : [];
    }
    if (tag === "blockquote") {
      const text = webMarkdownBlocks(node).map((markdownBlock) => markdownBlock.markdown).join("\n\n").trim();
      return text ? [{ markdown: text.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n"), list: null }] : [];
    }
    if (tag === "ul" || tag === "ol") {
      const ordered = tag === "ol";
      return webList(node, previous?.list?.ordered === ordered && !previous.list.other);
    }
    if (tag === "pre") {
      const code = preText(node).replace(/\r\n?/g, "\n").replace(/\n$/, "");
      if (!code.trim()) return [];
      const longest = Math.max(0, ...(code.match(/`+/g) || []).map((run) => run.length));
      const fence = "`".repeat(Math.max(3, longest + 1));
      const language = /(?:^|\s)lang(?:uage)?-([\w+#.-]+)/.exec(node.querySelector("code")?.getAttribute("class") || node.getAttribute("class") || "")?.[1] ?? "";
      return [{ markdown: `${fence}${language}\n${code}\n${fence}`, list: null }];
    }
    if (tag === "figure") {
      /** @type {MarkdownBlock[]} */
      const markdownBlocks = [];
      for (const media of node.querySelectorAll("img, video")) {
        const run = webMedia(media);
        if (run?.kind === "atom") markdownBlocks.push({ markdown: run.text, list: null });
      }
      const caption = node.querySelector("figcaption");
      // The caption is set in italics: an italic mark inside it adds none.
      const text = caption ? webParagraph([...caption.childNodes], { marks: { italic: true } }) : "";
      if (text) markdownBlocks.push({ markdown: text, list: null });
      return markdownBlocks;
    }
    if (tag === "hr") return [{ markdown: "***", list: null }];
    return webMarkdownBlocks(node, previous);
  }

  /**
   * The Markdown blocks of a container, in its order: each HTML block child
   * its Markdown blocks, each run of text and inline children between them
   * one paragraph. `previous` is the Markdown block before the container,
   * for a container that only groups HTML blocks (a `div`).
   * @param {Element} node
   * @param {MarkdownBlock | null} [previous]
   * @returns {MarkdownBlock[]}
   */
  function webMarkdownBlocks(node, previous = null) {
    /** @type {MarkdownBlock[]} */
    const markdownBlocks = [];
    /** @type {Node[]} */
    let inline = [];
    const flush = () => {
      const text = webParagraph(inline);
      if (text) markdownBlocks.push({ markdown: text, list: null });
      inline = [];
    };
    for (const child of node.childNodes) {
      if (isDomElement(child) && WEB_SKIPPED_TAGS.has(child.localName)) continue;
      if (isDomElement(child) && isHtmlBlock(child)) {
        flush();
        markdownBlocks.push(...webMarkdownBlock(child, markdownBlocks[markdownBlocks.length - 1] ?? previous));
      } else {
        inline.push(child);
      }
    }
    flush();
    return markdownBlocks;
  }

  /**
   * The article of a post page of the X web app, or `null` when the page
   * shows no article body.
   * @param {Document} doc
   * @param {{ authorHandle: string, tweetId: string }} identity
   * @param {string} fallbackTitle
   * @param {string | null} fallbackByline
   * @returns {XLongformResult | null}
   */
  function extractWebArticle(doc, identity, fallbackTitle, fallbackByline) {
    const post = root.MineTwitterThreadSelection?.webPostArticle(doc, identity.tweetId) ?? null;
    const bodies = [...doc.querySelectorAll(WEB_ARTICLE_BODY)];
    // The body inside the post box of this post. Only a page whose post box
    // is not found falls back to its one body: a post box without a body
    // is a post of its own, and the one body of the page is another post's.
    const body = post ? bodies.find((candidate) => post.contains(candidate)) : bodies.length === 1 ? bodies[0] : null;
    if (!body) return null;
    const byline = fallbackByline || `@${identity.authorHandle}`;
    let heading = null;
    for (let node = body.parentElement; node && !heading; node = node.parentElement) heading = node.querySelector("h1");
    const title = heading ? compactText(heading.textContent || "") : "";
    // An article of pictures alone is an article: its Markdown blocks, not its
    // text, say whether the body gave anything.
    const content = webMarkdownBlocks(body).map((markdownBlock) => markdownBlock.markdown).join("\n\n").trim();
    const bodyText = compactText(body.textContent);
    if (!content) {
      return { status: "empty", article: { title: title || fallbackTitle || "", content: "", byline, excerpt: "", embeddedVideos: [] } };
    }
    return { status: "article", article: { title: title || fallbackTitle || "", content, byline, excerpt: bodyText.slice(0, 200), embeddedVideos: [] } };
  }

  /**
   * @param {XLongformInput} input
   * @returns {XLongformResult | null}
   */
  function extractXLongformArticle({
    document: doc,
    locationHref,
    fallbackTitle = "",
    fallbackByline = null,
  }) {
    const identity = parseStatusIdentity(locationHref || doc?.location?.href);
    if (!identity || !doc) return null;
    if (root.MineXThread?.isWebApp(doc)) return extractWebArticle(doc, identity, fallbackTitle, fallbackByline);

    const targetArticle = targetArticleFromDocument(doc, identity);
    if (!targetArticle) return null;

    const longformSurface = targetArticle.querySelector(LONGFORM_READ_SELECTOR) || targetArticle;
    const hasSignal = hasLongformSignal(longformSurface);
    const paragraphs = collectDraftEditorBlocks(longformSurface, { excludeTweetText: false });
    if (paragraphs.length === 0) {
      paragraphs.push(...collectParagraphTexts(longformSurface, { excludeTweetText: true }));
    }
    const bodyText = plainTextFromMarkdown(
      paragraphs.map((paragraph) => paragraph.markdown).join(" "),
    );
    const hasBody =
      paragraphs.length >= MIN_PARAGRAPH_COUNT &&
      bodyText.length >= MIN_BODY_CHARS;

    if (!hasBody && !hasSignal) {
      return null;
    }

    if (!hasBody) {
      return {
        status: "empty",
        article: {
          title: fallbackTitle || "",
          content: "",
          byline: fallbackByline || `@${identity.authorHandle}`,
          excerpt: "",
          embeddedVideos: [],
        },
      };
    }

    const images = collectArticleImages(targetArticle);
    const content = buildMarkdown(paragraphs, images);
    const title = titleFromParagraphs(paragraphs, fallbackTitle, longformSurface);

    return {
      status: "article",
      article: {
        title,
        content,
        byline: fallbackByline || `@${identity.authorHandle}`,
        excerpt: bodyText.slice(0, 200),
        embeddedVideos: [],
      },
    };
  }

  root.MineXLongformArticleExtraction = {
    extractXLongformArticle,
    parseStatusIdentity,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
