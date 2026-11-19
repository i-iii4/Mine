/** A post as its status link spells it. */
export interface TweetIdentity {
  /** Screen name without `@`, lowercased. */
  handle: string;
  tweetId: string;
  /** The status link, absolute. */
  href: string;
}

/** Where to look for a thread and which post it is about. */
export interface TwitterThreadSelectionInput {
  document: Document;
  targetTweetId: string | null | undefined;
  authorHandle: string | null | undefined;
}

declare global {
  var MineTwitterThreadSelection: {
    /** The post a card of the page stands for, or `null` when no status link names it. */
    getTweetIdentity(article: Element): TweetIdentity | null;
    /**
     * The cards of the target post and of the posts of its author next to
     * it, in page order; only the target when it is not found by its id.
     */
    selectTwitterThreadArticles(input: TwitterThreadSelectionInput): Element[];
    /** Whether `element` belongs to the block `article` of the X web app itself, not to a nested post or a quote. */
    isOwnWebElement(article: Element, element: Element): boolean;
    /** The block of the post on a page of the X web app, by its own time link, or `null`. */
    webPostArticle(doc: Document, targetTweetId: string): Element | null;
    /** The post a block of the X web app shows, by its own time link, or `null`. */
    webTweetIdentity(article: Element): TweetIdentity | null;
  };
}
