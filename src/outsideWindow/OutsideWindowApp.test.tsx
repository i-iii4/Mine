import { act, render, screen, waitFor } from "@testing-library/react";
import { THEME_STORAGE_KEY } from "@/lib/themeMode";
import type { LightElement, OutsidePageMessage, OutsidePageReport } from "@/types";

type Handler = (event: { payload: unknown }) => void;
const heard = vi.hoisted(() => new Map<string, Handler>());

vi.mock("@/lib/pageEvents", () => ({
  listenPage: (event: string, handler: Handler) => {
    heard.set(event, handler);
    return Promise.resolve(() => undefined);
  },
}));

const { OutsideWindowApp, collectionContent } = await import("./OutsideWindowApp");

function send(message: OutsidePageMessage) {
  act(() => heard.get("outside-window-message")?.({ payload: message }));
}

const ELEMENT = {
  id: 1,
  slug: "a-note",
  element_kind: "article",
  title: "A note kept for later",
  content_heading: null,
  display_title: "A note kept for later",
  fallback_label: "a-note",
  url: null,
  media_file: null,
  thumbnail: null,
  saved_at: "2026-11-16T10:00:00Z",
  width: null,
  height: null,
  author: null,
  body: "The first lines.",
  preview_text: "The first lines.",
  first_image: null,
  media_urls: null,
  media_dimensions: null,
  preview_manifest: null,
  feed_playback: null,
  collections: [],
  search_match: null,
} satisfies LightElement;

describe("the outside window's page (SPEC_OUTSIDE_WINDOW.md, НО1, НО6)", () => {
  beforeEach(() => {
    heard.clear();
  });

  it("says it listens once it is subscribed, and draws a showing's element where the backend says", async () => {
    const told: OutsidePageReport[] = [];
    render(<OutsideWindowApp tell={(report) => told.push(report)} />);
    await waitFor(() => expect(told).toContainEqual({ kind: "ready" }));
    expect(document.querySelector("[data-hover-preview-window]")).toBeNull();

    send({ kind: "preview", session: 1, area: { left: 22, top: 22, right: 262, bottom: 1102 }, look: { vault_id: null, vault_path: "/vault", thumbs_root_path: null, collection_order: [] } });
    send({
      kind: "preview_step",
      session: 1,
      number: 1,
      step: { kind: "offer", key: "row", trigger: { x: -300, y: 380, width: 280, height: 40 }, content: { kind: "element", element: ELEMENT, thumb_version: null } },
    });
    await waitFor(() => expect(told.some((report) => report.kind === "preview" && report.report.event?.kind === "settled")).toBe(true));
    // The element's name, then its heading after it (SPEC_ELEMENT_UNIFIED.md, Е17).
    expect(screen.getByText("a-note")).toBeInTheDocument();
    expect(document.querySelector("[data-outside-preview]")).not.toBeNull();

    send({ kind: "end", session: 1, reason: "window" });
    expect(document.querySelector("[data-hover-preview-window]")).toBeNull();
  });

  it("draws the dragged element at the frame's spot, says when it is drawn, and drops it at the drag's end (ПК1, ПК2)", async () => {
    const told: OutsidePageReport[] = [];
    render(<OutsideWindowApp tell={(report) => told.push(report)} />);
    await waitFor(() => expect(told).toContainEqual({ kind: "ready" }));
    send({
      kind: "drag",
      session: 7,
      tip: { x: 274, y: 80 },
      stack: { elements: [ELEMENT], width: 147, grab: { x: 100, y: 30 }, slack: { x: 9, y: 0 }, raised: 1, thumb_versions: [null], look: { vault_id: null, vault_path: "/vault", thumbs_root_path: null, collection_order: [] } },
    });
    const node = document.querySelector<HTMLElement>("[data-outside-drag]");
    expect(node).not.toBeNull();
    // As its page lifted it: as wide, held by the same point; unseen until
    // its pictures are in, over the page's own.
    expect(node).toHaveStyle({ left: "174px", top: "50px", visibility: "hidden" });
    expect(document.querySelector("[data-element-preview]")).toHaveStyle({ width: "147px" });
    // The element's name, then its heading after it (SPEC_ELEMENT_UNIFIED.md, Е17).
    expect(screen.getByText("a-note")).toBeInTheDocument();
    // jsdom lays nothing out: every size is 0.
    const size = { height: 0, caption_width: 0, caption_height: 0 };
    await waitFor(() => expect(told).toContainEqual({ kind: "drag_shown", session: 7, size }));
    expect(node!.style.visibility).toBe("");
    send({ kind: "drag_end", session: 6 });
    expect(document.querySelector("[data-outside-drag]")).not.toBeNull();
    send({ kind: "drag_end", session: 7 });
    expect(document.querySelector("[data-outside-drag]")).toBeNull();
  });

  it("takes the element into the place it was let go to, and is clear once it is gone (SPEC_DRAG_ACTIONS.md, ДП25)", async () => {
    render(<OutsideWindowApp tell={() => undefined} />);
    const drag = (session: number): OutsidePageMessage => ({
      kind: "drag",
      session,
      tip: { x: 274, y: 80 },
      stack: { elements: [ELEMENT], width: 147, grab: { x: 100, y: 30 }, slack: { x: 0, y: 0 }, raised: 0, thumb_versions: [null], look: { vault_id: null, vault_path: "/vault", thumbs_root_path: null, collection_order: [] } },
    });
    const view = () => document.querySelector<HTMLElement>("[data-drag-view-element]");
    await act(async () => undefined);
    send(drag(7));
    send({ kind: "drag_look", session: 7, number: 1, action: "connect", place: { row: "below", beside: false } });
    // jsdom lays nothing out and plays nothing: at the end of its way at once.
    view()!.getBoundingClientRect = () => new DOMRect(270, 76, 120, 160);
    send({ kind: "drag_land", session: 6, into: null });
    expect(view()!.style.opacity).toBe("");
    send({ kind: "drag_land", session: 7, into: { x: 0, y: 60, width: 288, height: 40 } });
    await waitFor(() => expect(view()).toBeNull());
    // The next one is not touched by the end of the last.
    send(drag(8));
    send({ kind: "drag_land", session: 8, into: null });
    send(drag(9));
    await act(async () => undefined);
    expect(view()!.style.opacity).toBe("");
  });

  it("shows what a drop would do as the backend says, and tells the frame that has it (SPEC_DRAG_ACTIONS.md, ДП12, ДП15)", async () => {
    const told: OutsidePageReport[] = [];
    render(<OutsideWindowApp tell={(report) => told.push(report)} />);
    await waitFor(() => expect(told).toContainEqual({ kind: "ready" }));
    send({
      kind: "drag",
      session: 7,
      tip: { x: 274, y: 80 },
      stack: { elements: [ELEMENT], width: 240, grab: { x: 100, y: 30 }, slack: { x: 9, y: 0 }, raised: 1, thumb_versions: [null], look: { vault_id: null, vault_path: "/vault", thumbs_root_path: null, collection_order: [] } },
    });
    const element = () => document.querySelector<HTMLElement>("[data-drag-view-element]")!.style.transform;
    const caption = () => document.querySelector<HTMLElement>("[data-drag-caption]")!;
    const words = () => caption().querySelector("[data-named]")?.textContent ?? null;
    // As its page held it, until the backend's first look.
    expect(element()).toBe("translate(-9px, 0px) scale(1)");
    expect(document.querySelector("[data-drag-held] [data-drag-raised]")).not.toBeNull();
    expect(caption()).not.toHaveAttribute("data-shown");

    send({ kind: "drag_look", session: 7, number: 2, action: "open_in_new_window", place: { row: "on", beside: true } });
    expect(element()).toBe("translate(96px, 26px) scale(1.25)");
    expect(words()).toBe("Open in New Window");
    expect(caption()).toHaveAttribute("data-shown");
    expect(caption().parentElement).toHaveAttribute("data-drag-caption-place", "on");
    expect(caption().parentElement).toHaveAttribute("data-beside");
    await waitFor(() => expect(told).toContainEqual({ kind: "drag_look_shown", session: 7, number: 2 }));

    // Late, or another drag's: not shown.
    send({ kind: "drag_look", session: 7, number: 1, action: "connect", place: { row: "below", beside: false } });
    send({ kind: "drag_look", session: 6, number: 3, action: "connect", place: { row: "below", beside: false } });
    expect(words()).toBe("Open in New Window");

    // The caption that goes keeps its words until it faded.
    send({ kind: "drag_look", session: 7, number: 3, action: null, place: { row: "below", beside: false } });
    expect(element()).toBe("translate(0px, 0px) scale(1)");
    expect(words()).toBe("Open in New Window");
    expect(caption()).not.toHaveAttribute("data-shown");
  });

  it("turns the backend's collection into the window's own content (С7.12)", () => {
    expect(collectionContent({
      row_key: "tag:Reading",
      name: "Reading",
      count: 2,
      elements: [{ slug: null, url: "asset://a", text: true, has_thumb: false }],
      placeholders: 1,
    })).toEqual({
      kind: "collection",
      rowKey: "tag:Reading",
      name: "Reading",
      count: 2,
      elements: [{ slug: undefined, url: "asset://a", text: true, hasThumb: false }],
      placeholders: 1,
    });
  });
});

describe("the outside window's entry", () => {
  it("applies the stored look before the first render and renders the page into #root", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    document.documentElement.removeAttribute("data-theme");
    document.body.innerHTML = '<div id="root"></div>';
    await act(async () => {
      await import("./main");
    });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    localStorage.clear();
  }, 30_000);
});
