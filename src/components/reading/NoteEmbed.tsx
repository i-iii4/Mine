import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ReadOnlyElementPreview } from "@/components/FeedElement";
import { getElement, resolveNoteLink } from "@/lib/commands";
import { logFailure } from "@/lib/appLog";
import type { IndexedElement } from "@/types";
import { actOnReadingPart, clickEvent } from "./readingIntents";
import { openPlaceOf, type OpenPlace } from "@/lib/openPlace";

/** A note embed's element: as wide as the previews of related notes, the graph
 *  and the sidebar (SPEC_ELEMENT_STATES.md, С10.4), narrower only in a narrower
 *  column. */
export const NOTE_EMBED_WIDTH_PX = 240;
/** The log line of an embed whose note could not be looked up. */
export const NOTE_EMBED_LOOKUP_FAILED_TITLE = "Could not find the embedded note";

/** What a note embed knows of its target. */
export type NoteEmbedLookup =
  | { state: "loading" }
  | { state: "found"; element: IndexedElement }
  | { state: "missing" };

const LOADING: NoteEmbedLookup = { state: "loading" };
const MISSING: NoteEmbedLookup = { state: "missing" };

/**
 * The note embeds of one article, looked up together (SPEC_READING_MODE.md,
 * Ч11.4): every embed asks for its target when the body is shown; the
 * targets asked in one commit are resolved in one pass (`resolveNoteLink`,
 * then `getElement`), and a target written twice is looked up once. `settled`
 * resolves when no lookup is under way, so the jump to a Markdown block can wait for
 * the embeds' first answers. `refresh`, on `vault-refreshed`, looks every
 * known target up again and keeps what is shown until the new answer comes:
 * a renamed, deleted or new note changes its embed.
 */
export class NoteEmbedLookups {
  private readonly results = new Map<string, NoteEmbedLookup>();
  private readonly listeners = new Set<() => void>();
  private readonly queued = new Set<string>();
  private pendingCount = 0;
  private settledWaiters: Array<() => void> = [];
  private flushScheduled = false;
  private generation = 0;

  constructor(private readonly sourceSlug: string | undefined) {}

  /** What is known of `target` now. */
  lookup(target: string): NoteEmbedLookup {
    return this.results.get(target) ?? LOADING;
  }

  /** Look `target` up, unless it is known or under way. */
  request(target: string): void {
    if (this.results.has(target) || this.queued.has(target)) return;
    this.results.set(target, LOADING);
    this.enqueue(target);
  }

  /** Look every known target up again (`vault-refreshed`). */
  refresh(): void {
    this.generation += 1;
    for (const target of this.results.keys()) this.enqueue(target);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Resolves when no lookup is queued or under way. */
  settled(): Promise<void> {
    if (this.pendingCount === 0) return Promise.resolve();
    return new Promise((resolve) => this.settledWaiters.push(resolve));
  }

  private enqueue(target: string) {
    if (this.queued.has(target)) return;
    this.queued.add(target);
    this.pendingCount += 1;
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => this.flush());
  }

  private flush() {
    this.flushScheduled = false;
    const targets = [...this.queued];
    this.queued.clear();
    const generation = this.generation;
    const elements = new Map<string, Promise<IndexedElement | null>>();
    const elementOf = (slug: string) => {
      let element = elements.get(slug);
      if (!element) {
        element = getElement(slug);
        elements.set(slug, element);
      }
      return element;
    };
    for (const target of targets) {
      const answer = this.sourceSlug
        ? resolveNoteLink(this.sourceSlug, target).then((slug) => (slug ? elementOf(slug) : null))
        : Promise.resolve(null);
      void answer
        .then(
          (element): NoteEmbedLookup => (element ? { state: "found", element } : MISSING),
          (error: unknown): NoteEmbedLookup => {
            logFailure(NOTE_EMBED_LOOKUP_FAILED_TITLE, error);
            return MISSING;
          },
        )
        .then((result) => {
          // A refresh asked again meanwhile: its own answer is the one shown.
          if (generation === this.generation || this.results.get(target) === LOADING) {
            this.results.set(target, result);
            for (const listener of this.listeners) listener();
          }
          this.pendingCount -= 1;
          if (this.pendingCount === 0) {
            const waiters = this.settledWaiters;
            this.settledWaiters = [];
            for (const resolve of waiters) resolve();
          }
        });
    }
  }
}

/** The lookups of the embeds of the article of `sourceSlug`, refreshed on
 *  `vault-refreshed`. */
export function useNoteEmbedLookups(sourceSlug: string | undefined): NoteEmbedLookups {
  const lookups = useMemo(() => new NoteEmbedLookups(sourceSlug), [sourceSlug]);
  useEffect(() => {
    const refresh = () => lookups.refresh();
    window.addEventListener("vault-refreshed", refresh);
    return () => window.removeEventListener("vault-refreshed", refresh);
  }, [lookups]);
  return lookups;
}

/** The element's width: 240, or the column's when it is narrower. `shown`
 *  changes when the embed's element comes or goes. */
function useEmbedWidth(shown: string) {
  const ref = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(NOTE_EMBED_WIDTH_PX);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const measure = () => {
      const available = node.clientWidth;
      setWidth(available > 0 ? Math.min(NOTE_EMBED_WIDTH_PX, available) : NOTE_EMBED_WIDTH_PX);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [shown]);
  return { ref, width };
}

/** The file name of the note `slug` names: its last segment and `.md`. */
function noteFileName(slug: string): string {
  return `${slug.split("/").pop() ?? slug}.md`;
}

/**
 * A note embedded in the article, `![[Note]]` (SPEC_READING_MODE.md, Ч11):
 * the note's element as the feed draws it, unfolded, without a shadow, centred on
 * a line of its own. Until its lookup answers it takes no room; a note that is
 * not there is one quiet line with the name as written (or the caption), not
 * pressable, like a missing note among related notes. The element shows the
 * note's preview, not its body, so an embed never unfolds into the note's own
 * embeds: a note that embeds itself, or a ring of two, shows one element each.
 *
 * The element is a button (Ч11.7, user's decision of 18.10.2026): a click,
 * Enter and Space open the note as a row of Related notes does, with the
 * heading or Markdown block after `#` as the place it opens at (Ч11.8). Under the
 * pointer and in keyboard focus it takes the feed element's focus frame, in
 * keyboard focus its picture the feed's focus wash too (SPEC_ELEMENT_STATES.md,
 * С1; `article.css`). A note embedding itself is already open: its element is
 * not pressable.
 */
export function NoteEmbed({
  lookups,
  target,
  fragment,
  label,
  sourceSlug,
  vaultPath,
  thumbsRootPath,
  onOpenNote,
}: {
  lookups: NoteEmbedLookups;
  target: string;
  fragment: string | null;
  label: string | null;
  /** The note the article is of. */
  sourceSlug: string | undefined;
  vaultPath: string;
  thumbsRootPath?: string;
  /** Opens a note, `slug` or `slug#place`. */
  onOpenNote: (slug: string, place?: OpenPlace) => void;
}) {
  const lookup = useSyncExternalStore(lookups.subscribe, () => lookups.lookup(target), () => LOADING);
  const { ref, width } = useEmbedWidth(lookup.state);

  useEffect(() => {
    lookups.request(target);
  }, [lookups, target]);

  if (lookup.state === "loading") return null;
  if (lookup.state === "missing") {
    const written = fragment === null ? target : `${target}#${fragment}`;
    return (
      <span
        ref={ref}
        className="text-muted-foreground"
        title={`No note named “${target}”`}
        data-note-embed="missing"
      >
        {label || written}
      </span>
    );
  }
  const { slug } = lookup.element;
  const node = (
    <ReadOnlyElementPreview
      element={lookup.element}
      vaultPath={vaultPath}
      thumbsRootPath={thumbsRootPath}
      width={width}
      shadow="none"
    />
  );
  return (
    <span ref={ref} data-note-embed="found" data-note-embed-slug={slug}>
      {slug === sourceSlug ? node : (
        <button
          type="button"
          className="block cursor-default rounded-element outline-none"
          aria-label={`Open ${noteFileName(slug)}`}
          data-note-embed-open=""
          onClick={(event) => {
            // A click, Enter or Space opens the note, decided with the
            // editor's (SPEC_EDITING.md, Л11.1).
            actOnReadingPart({ kind: "embed" }, clickEvent(event), {
              openEmbed: () => onOpenNote(fragment === null ? slug : `${slug}#${fragment}`, openPlaceOf(event)),
            });
          }}
        >
          {node}
        </button>
      )}
    </span>
  );
}
