/** A command of `mine clip`, as the command sends it (SPEC_AGENT_CLIP.md, АК2). */
export interface AgentClipRequest {
  /** The page to open; none for the page in front of the person. */
  url: string | null;
  type: "content" | "screenshot" | "link" | null;
  /** The folder of the space. */
  space: string;
  collections: string[];
  /** Part of the visible page to keep of its screenshot, in points of the page. */
  area: { x: number; y: number; width: number; height: number } | null;
  /** Text of the page to select first. */
  select: string | null;
  /** A picture of the page to save instead of the page. */
  image: string | null;
  dry_run: boolean;
}

/** What the clipper of a command is told when it opens. */
export interface AgentClip {
  /** The command, named in every word about it. */
  id: number;
  type: AgentClipRequest["type"];
  space: string;
  collections: string[];
  area: AgentClipRequest["area"];
  dryRun: boolean;
}

/** What a page shows, as far as a command waits for it and judges it. */
export interface PageLook {
  href: string;
  visible: boolean;
  /** The visible part of the page, in its points. */
  width: number;
  height: number;
  textLength: number;
  media: number;
  /** The page itself says it is still loading. */
  busy: boolean;
  /** A visible field of a login or a password. */
  loginField: boolean;
  passwordField: boolean;
}

export type TextSelection = "selected" | "absent" | "several" | "unselectable";

export interface AgentClipParts {
  /** Ask the helper and wait for its answer. */
  ask(message: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Tell the helper of a command, with no answer. */
  tell(message: Record<string, unknown>): void;
  filesOfRunningBuild(): Promise<"same" | "reload" | "refused">;
  /** What a refusal over the extension's own files says. */
  readonly anotherBuild: string;
  readonly updateWaits: string;
  isReadable(url: string | null | undefined): boolean;
  /** Open the clipper over the page of `tab`; rejects when it cannot. */
  openClipper(
    tab: chrome.tabs.Tab,
    opening: { agent: AgentClip; contextMenu: Record<string, unknown> | null },
  ): Promise<"overlay" | "window" | "deferred">;
  /** Whether the clipper of `tabId` is open. */
  clipperIsOpen(tabId: number): Promise<boolean>;
  /** An extension update waits while `work` runs. */
  holdUpdate<T>(work: () => Promise<T>): Promise<T>;
}

export interface AgentClipWorker {
  /** Follow the switch from the worker's start on. */
  start(): Promise<void>;
  /** The browser started: connect at once, whatever pause was under way. */
  browserStarted(): Promise<void>;
  /** The connection to the helper is gone. */
  connectionLost(): void;
  /** The helper still works on a Save. */
  helperWorks(): void;
  /** Whether `message` of the helper was a word of this link. */
  fromHelper(message: Record<string, unknown>): boolean;
  /** A word of the clipper of `tabId` on its command. */
  fromClipper(tabId: number, message: Record<string, unknown>): void;
  /** A clipper closed or its page went in `tabId`. */
  clipperGone(tabId: number): void;
}

declare global {
  var MineAgentClip: {
    create(parts: AgentClipParts): AgentClipWorker;
    asksToLogIn(asked: string, look: PageLook): boolean;
    selectText(wanted: string): TextSelection;
  };
}
