(function (root) {
  "use strict";

  /** @typedef {import("./twitterThreadSelection.types").TweetIdentity} TweetIdentity */
  /** @typedef {import("./twitterTweetContent.types").TweetQuoteGroup} TweetQuoteGroup */
  /** @typedef {import("./twitterTweetContent.types").TweetContentParts} TweetContentParts */
  /** @typedef {import("./twitterTweetContent.types").TweetQuoteText} TweetQuoteText */

  const TWEET_ARTICLE_SELECTOR = 'article[data-testid="tweet"]';
  const TWEET_TEXT_SELECTOR = 'div[data-testid="tweetText"]';
  const TWEET_PHOTO_SELECTOR = 'div[data-testid="tweetPhoto"] img';

  /**
   * @param {string | null | undefined} href
   * @param {string | undefined} baseURI
   * @returns {TweetIdentity | null}
   */
  function statusIdentityFromHref(href, baseURI) {
    if (!href) return null;
    try {
      const url = new URL(href, baseURI || "https://x.com/");
      const match = url.pathname.match(/^\/([^/?#]+)\/status\/(\d+)/i);
      if (!match) return null;
      // Both groups of the pattern are required, so a match has them.
      const [, handle, tweetId] = /** @type {[string, string, string]} */ (match);
      return {
        handle: handle.replace(/^@/, "").trim().toLowerCase(),
        tweetId,
        href: url.href,
      };
    } catch {
      return null;
    }
  }

  /**
   * @param {Element} article
   * @returns {TweetIdentity | null}
   */
  function getTweetIdentity(article) {
    const fromSharedSelector = root.MineTwitterThreadSelection?.getTweetIdentity?.(article);
    if (fromSharedSelector?.tweetId) return fromSharedSelector;

    const baseURI = article.ownerDocument?.baseURI;
    for (const time of article.querySelectorAll("time")) {
      const identity = statusIdentityFromHref(time.closest("a[href]")?.getAttribute("href"), baseURI);
      if (identity) return identity;
    }
    for (const link of article.querySelectorAll('a[href*="/status/"]')) {
      const identity = statusIdentityFromHref(link.getAttribute("href"), baseURI);
      if (identity) return identity;
    }
    return null;
  }

  /** @param {Element} node */
  function closestAncestorTweetArticle(node) {
    let parent = node?.parentElement || null;
    while (parent) {
      if (parent.matches?.(TWEET_ARTICLE_SELECTOR)) return parent;
      parent = parent.parentElement;
    }
    return null;
  }

  /**
   * @param {Element} node
   * @param {string | undefined} baseURI
   */
  function nodeStatusIdentity(node, baseURI) {
    if (node.matches?.('a[href*="/status/"]')) {
      const identity = statusIdentityFromHref(node.getAttribute("href"), baseURI);
      if (identity) return identity;
    }
    for (const link of node.querySelectorAll?.('a[href*="/status/"]') || []) {
      const identity = statusIdentityFromHref(link.getAttribute("href"), baseURI);
      if (identity) return identity;
    }
    return null;
  }

  /**
   * @param {Element} rootArticle
   * @param {Element} node
   * @param {TweetIdentity | null} rootIdentity
   * @returns {Element | null}
   */
  function quoteContainerForNode(rootArticle, node, rootIdentity) {
    const nestedTweet = closestAncestorTweetArticle(node);
    if (nestedTweet && nestedTweet !== rootArticle && rootArticle.contains(nestedTweet)) {
      return nestedTweet;
    }

    const baseURI = rootArticle.ownerDocument?.baseURI;
    let current = node?.parentElement || null;
    while (current && current !== rootArticle) {
      const isClickableQuoteShell = current.matches?.('a[href*="/status/"], [role="link"]');
      if (isClickableQuoteShell) {
        const identity = nodeStatusIdentity(current, baseURI);
        if (identity?.tweetId && identity.tweetId !== rootIdentity?.tweetId) {
          return current;
        }
      }
      current = current.parentElement;
    }
    return null;
  }

  /**
   * @param {Element} rootArticle
   * @param {TweetIdentity | null} rootIdentity
   */
  function firstTopLevelTweetText(rootArticle, rootIdentity) {
    for (const textEl of rootArticle.querySelectorAll(TWEET_TEXT_SELECTOR)) {
      if (!quoteContainerForNode(rootArticle, textEl, rootIdentity)) return textEl;
    }
    return null;
  }

  /**
   * @param {Node} node
   * @returns {node is Element}
   */
  function isDomElement(node) {
    return node.nodeType === Node.ELEMENT_NODE;
  }

  /**
   * @param {Node} el
   * @returns {string}
   */
  function tweetTextToMarkdown(el) {
    let result = "";
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.textContent;
      } else if (node.nodeName === "BR") {
        result += "\n";
      } else if (node.nodeName === "A" && isDomElement(node)) {
        const href = node.getAttribute("href") || "";
        const text = node.textContent || "";
        if (href.startsWith("/hashtag/") || href.startsWith("/")) {
          result += text;
        } else {
          result += `[${text}](${href})`;
        }
      } else if (node.nodeName === "IMG" && isDomElement(node)) {
        result += node.getAttribute("alt") || "";
      } else if (node.childNodes.length > 0) {
        result += tweetTextToMarkdown(node);
      } else {
        result += node.textContent || "";
      }
    }
    return result;
  }

  /** @param {string | null | undefined} src */
  function normalizeTweetImageSrc(src) {
    if (!src || !src.includes("pbs.twimg.com/media")) return null;
    const base = src.split("?")[0];
    return base + "?format=jpg&name=large";
  }

  /**
   * @param {string[]} list
   * @param {string} value
   */
  function pushUnique(list, value) {
    if (!value || list.includes(value)) return;
    list.push(value);
  }

  /**
   * @param {Element} rootArticle
   * @param {Element} container
   * @param {TweetIdentity | null} rootIdentity
   */
  function quoteIdentityForContainer(rootArticle, container, rootIdentity) {
    const baseURI = rootArticle.ownerDocument?.baseURI;
    const identity = container.matches?.(TWEET_ARTICLE_SELECTOR)
      ? getTweetIdentity(container)
      : nodeStatusIdentity(container, baseURI);
    if (identity?.tweetId && identity.tweetId !== rootIdentity?.tweetId) return identity;
    return null;
  }

  /**
   * @param {Node} node
   * @returns {string}
   */
  function textWithEmoji(node) {
    let out = "";
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) out += child.textContent;
      else if (child.nodeName === "IMG" && isDomElement(child)) out += child.getAttribute("alt") || "";
      else out += textWithEmoji(child);
    }
    return out;
  }

  /// The quoted author as the quote box shows it: display name, then
  /// `@handle`. The permalink only knows the handle, lowercased.
  /**
   * @param {Element} container
   * @param {TweetIdentity | null} identity
   */
  function quoteAuthorFromContainer(container, identity) {
    const userName = container.querySelector?.('[data-testid="User-Name"]');
    const text = userName ? textWithEmoji(userName).replace(/\s+/g, " ") : "";
    const handles = [...text.matchAll(/@(\w{1,15})/g)];
    // The pattern's one group is required, so every match has it.
    const match = handles.find((m) => /** @type {string} */ (m[1]).toLowerCase() === identity?.handle) || handles[0];
    return {
      handle: match?.[1] || identity?.handle || "",
      name: match ? text.slice(0, match.index).replace(/[\s·]+$/, "").trim() : "",
    };
  }

  /**
   * @param {Map<string | Element, TweetQuoteGroup>} groups
   * @param {Array<string | Element>} order
   * @param {string | Element} key
   * @param {TweetIdentity | null} identity
   * @param {Element} container
   * @returns {TweetQuoteGroup}
   */
  function ensureQuoteGroup(groups, order, key, identity, container) {
    let group = groups.get(key);
    if (!group) {
      const author = quoteAuthorFromContainer(container, identity);
      group = {
        tweetId: identity?.tweetId || null,
        handle: author.handle,
        name: author.name,
        text: "",
        media: [],
      };
      groups.set(key, group);
      order.push(key);
    }
    return group;
  }

  // ── The X web app of 19.11.2026 (SPEC_X_THREADS.md, «Новая версия
  // веб-приложения X») ────────────────────────────────────────────────────
  //
  // The post box of a post: its text is a `div[dir=auto]` that keeps line
  // breaks (`whitespace-pre-wrap`, the one mark it has), a link of the text
  // names its whole address in `title`, a picture is a `pbs.twimg.com/media`
  // image, a video plays from `blob:` (a GIF from its MP4), and a quoted post
  // is an embedded frame with its address in `data-href`.

  const WEB_QUOTE_FRAME = '[data-slot="embedded-tweet-frame"]';
  const WEB_VIDEO_THUMB = /pbs\.twimg\.com\/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//;

  /** @param {Element} node */
  function isWebText(node) {
    return node.matches('div[dir="auto"]') && node.classList.contains("whitespace-pre-wrap");
  }

  /**
   * @param {Element} scope
   * @param {Element} node
   */
  function ownedByWebScope(scope, node) {
    const selection = root.MineTwitterThreadSelection;
    if (scope.localName === "article") return selection ? selection.isOwnWebNode(scope, node) : node.closest("article") === scope;
    // A quote frame: its own article, nothing nested deeper.
    return node.closest(WEB_QUOTE_FRAME) === scope;
  }

  /// The text of a post's box as Markdown: a link with its whole address,
  /// a mention or hashtag as its text, X's "Show more" left out.
  /**
   * @param {Node} el
   * @returns {string}
   */
  function webTextToMarkdown(el) {
    let result = "";
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) result += node.textContent;
      else if (!isDomElement(node) || node.localName === "button") continue;
      else if (node.localName === "br") result += "\n";
      else if (node.localName === "a") {
        const href = node.getAttribute("href") || "";
        const title = node.getAttribute("title") || "";
        const text = webTextToMarkdown(node);
        const address = /^https?:\/\//i.test(title) ? title : href;
        result += href.startsWith("/") || !address ? text : `[${text}](${address})`;
      } else if (node.localName === "img") result += node.getAttribute("alt") || "";
      else result += webTextToMarkdown(node);
    }
    return result;
  }

  /**
   * The text, pictures and video of one post box of the web app (a post or a
   * quote frame), its own only.
   * @param {Element} scope
   */
  function webPostBoxContent(scope) {
    const textEl = [...scope.querySelectorAll('div[dir="auto"]')].find((el) => isWebText(el) && ownedByWebScope(scope, el));
    /** @type {string[]} */
    const media = [];
    let hasVideo = false;
    for (const node of scope.querySelectorAll("img, video")) {
      if (!ownedByWebScope(scope, node)) continue;
      if (node.localName === "video") {
        hasVideo = true;
        // The selector names video elements alone.
        const video = /** @type {HTMLVideoElement} */ (node);
        const src = video.src || video.querySelector("source")?.src || "";
        if (src && !src.startsWith("blob:") && src.includes("video.twimg.com/")) pushUnique(media, src);
        continue;
      }
      const src = node.getAttribute("src") || "";
      if (WEB_VIDEO_THUMB.test(src)) { hasVideo = true; continue; }
      const picture = normalizeTweetImageSrc(src);
      if (picture) pushUnique(media, picture);
    }
    return { text: textEl ? webTextToMarkdown(textEl).trim() : "", media, hasVideo };
  }

  /**
   * The parts of a post's box on a page of the X web app.
   * @param {Element} article
   * @returns {TweetContentParts}
   */
  function extractWebTweetContentParts(article) {
    const own = webPostBoxContent(article);
    /** @type {TweetQuoteGroup[]} */
    const quotes = [];
    for (const frame of article.querySelectorAll(WEB_QUOTE_FRAME)) {
      // The frames of this post, not of a post nested in it.
      if (frame.closest("article") !== article) continue;
      const identity = statusIdentityFromHref(frame.getAttribute("data-href"), article.ownerDocument?.baseURI);
      const quote = webPostBoxContent(frame);
      const nameLink = identity ? [...frame.querySelectorAll("a[href]")].find((link) =>
        (link.getAttribute("href") || "").replace(/^\//, "").toLowerCase() === identity.handle && link.querySelector('div[dir="auto"]')) : null;
      const handle = (frame.getAttribute("data-href") || "").match(/^\/([^/]+)\/status\//)?.[1] || identity?.handle || "";
      quotes.push({ tweetId: identity?.tweetId || null, handle, name: nameLink ? textWithEmoji(nameLink).replace(/\s+/g, " ").trim() : "",
        text: quote.text, media: quote.media, hasVideo: quote.hasVideo });
    }
    return { mainText: own.text, media: own.media, hasVideo: own.hasVideo, quotes };
  }

  /**
   * @param {Element} article
   * @returns {TweetContentParts}
   */
  function extractTweetContentParts(article) {
    if (!article.matches(TWEET_ARTICLE_SELECTOR) && root.MineXThread?.isWebApp(article.ownerDocument)) {
      return extractWebTweetContentParts(article);
    }
    const rootIdentity = getTweetIdentity(article);
    const mainTextEl = firstTopLevelTweetText(article, rootIdentity);
    const mainText = mainTextEl ? tweetTextToMarkdown(mainTextEl).trim() : "";
    /** @type {string[]} */
    const media = [];
    let hasVideo = false;
    /** @type {Map<string | Element, TweetQuoteGroup>} */
    const quoteGroups = new Map();
    /** @type {Array<string | Element>} */
    const quoteOrder = [];

    for (const textEl of article.querySelectorAll(TWEET_TEXT_SELECTOR)) {
      if (textEl === mainTextEl) continue;
      const container = quoteContainerForNode(article, textEl, rootIdentity);
      if (!container) continue;
      const identity = quoteIdentityForContainer(article, container, rootIdentity);
      const quote = ensureQuoteGroup(quoteGroups, quoteOrder, identity?.tweetId || container, identity, container);
      const text = tweetTextToMarkdown(textEl).trim();
      if (text) quote.text = quote.text ? `${quote.text}\n\n${text}` : text;
    }

    // The selector ends in `img`, so it matches only image elements.
    const images = /** @type {NodeListOf<HTMLImageElement>} */ (article.querySelectorAll(TWEET_PHOTO_SELECTOR));
    for (const img of images) {
      const src = normalizeTweetImageSrc(img.src || "");
      if (!src) continue;
      const container = quoteContainerForNode(article, img, rootIdentity);
      if (container) {
        const identity = quoteIdentityForContainer(article, container, rootIdentity);
        pushUnique(ensureQuoteGroup(quoteGroups, quoteOrder, identity?.tweetId || container, identity, container).media, src);
      } else {
        pushUnique(media, src);
      }
    }

    for (const video of article.querySelectorAll("video")) {
      const container = quoteContainerForNode(article, video, rootIdentity);
      /** @type {TweetQuoteGroup | null} */
      let quote = null;
      if (container) {
        const identity = quoteIdentityForContainer(article, container, rootIdentity);
        quote = ensureQuoteGroup(quoteGroups, quoteOrder, identity?.tweetId || container, identity, container);
        quote.hasVideo = true;
      } else hasVideo = true;
      const src = video.src || video.querySelector("source")?.src || "";
      if (!src || src.startsWith("blob:") || !src.includes("video.twimg.com/")) continue;
      if (quote) pushUnique(quote.media, src);
      else {
        pushUnique(media, src);
      }
    }

    return {
      mainText,
      media,
      hasVideo,
      quotes: quoteOrder
        .map((container) => quoteGroups.get(container))
        .filter(/** @returns {quote is TweetQuoteGroup} */ (quote) => quote !== undefined),
    };
  }

  /// The text of post `tweetId` as the page shows it, in the post's own box
  /// or in the frame another post quotes it in: empty for a post without
  /// text, `null` when the page shows no such post. `near` is the post box
  /// looked at first, the one around the picture the text is read for.
  /**
   * @param {Document} doc
   * @param {string} tweetId
   * @param {Element | null} [near]
   * @returns {string | null}
   */
  function shownPostText(doc, tweetId, near = null) {
    const id = String(tweetId);
    const web = Boolean(root.MineXThread?.isWebApp(doc));
    for (const box of [...(near ? [near] : []), ...doc.querySelectorAll("article")]) {
      const parts = extractTweetContentParts(box);
      const quote = parts.quotes.find((candidate) => candidate.tweetId === id);
      if (quote) return quote.text;
      const own = web ? root.MineTwitterThreadSelection?.webTweetIdentity(box) : getTweetIdentity(box);
      if (own?.tweetId === id) return parts.mainText;
    }
    return null;
  }

  /** @param {TweetQuoteText | null | undefined} quote */
  function quoteToMarkdown(quote) {
    const parts = [];
    const text = String(quote?.text || "").trim();
    if (text) parts.push(text);
    for (const src of quote?.media || []) {
      if (src) parts.push(`![](${src})`);
    }
    if (parts.length === 0) return "";
    return parts
      .join("\n\n")
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
  }

  /**
   * @param {string | null | undefined} mainText
   * @param {readonly TweetQuoteText[] | null | undefined} quotes
   */
  function composeTweetText(mainText, quotes) {
    const parts = [];
    const normalizedMainText = String(mainText || "").trim();
    if (normalizedMainText) parts.push(normalizedMainText);
    for (const quote of quotes || []) {
      const markdown = quoteToMarkdown(quote);
      if (markdown) parts.push(markdown);
    }
    return parts.join("\n\n");
  }

  /** @param {Element} article */
  function extractTweetContent(article) {
    const parts = extractTweetContentParts(article);
    return {
      text: composeTweetText(parts.mainText, parts.quotes),
      media: parts.media,
    };
  }

  root.MineTwitterTweetContent = {
    composeTweetText,
    extractTweetContent,
    extractTweetContentParts,
    normalizeTweetImageSrc,
    quoteToMarkdown,
    shownPostText,
    tweetTextToMarkdown,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
