import { render, screen } from "@testing-library/react";
import { Suspense, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const detail = vi.hoisted(() => ({
  preloadNoteEditor: vi.fn(() => Promise.resolve()),
  warmReading: vi.fn(),
}));

vi.mock("./Detail", () => ({
  Detail: ({ element }: { element: { slug: string } }) => <div data-testid="open-element">{element.slug}</div>,
  preloadNoteEditor: detail.preloadNoteEditor,
  warmReading: detail.warmReading,
}));

const { DetailView, preloadDetail } = await import("./DetailView");

type DetailProps = ComponentProps<typeof DetailView>;
// The stand-in reads the slug alone; the rest of the element's props do not
// reach it.
const props = { element: { slug: "element" } } as unknown as DetailProps;

/// The open element's part of the bundle (SPEC_ELEMENT_PEEK.md, О12): through a
/// Suspense boundary until its module is loaded, at once after.
describe("DetailView", () => {
  it("waits for the module the first time, then renders the element at once", async () => {
    const first = render(
      <Suspense fallback={<div data-testid="waiting" />}>
        <DetailView {...props} />
      </Suspense>,
    );
    expect(await screen.findByTestId("open-element")).toHaveTextContent("element");
    first.unmount();

    // Loaded: no boundary is needed, nothing suspends.
    render(<DetailView {...props} />);
    expect(screen.getByTestId("open-element")).toHaveTextContent("element");
  });

  it("loads the module and its editor ahead of the first element and reads a text once", async () => {
    await preloadDetail();
    expect(detail.preloadNoteEditor).toHaveBeenCalledTimes(1);
    expect(detail.warmReading).toHaveBeenCalledTimes(1);
  });
});

/// The parts load ahead of the first element after the page's first elements,
/// whatever view the element opens in (SPEC_READING_MODE.md, Ч0.6).
describe("preloadDetailAfterFirstElements", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Its own page each time: the first elements are painted once per page.
    vi.resetModules();
    detail.preloadNoteEditor.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The page's modules, new: nothing painted, nothing loaded. */
  async function page() {
    const view = await import("./DetailView");
    const startup = await import("@/lib/startup");
    return { ...view, ...startup };
  }

  /** Two frames: the load starts a frame after the one that shows the elements. */
  async function passFrames() {
    await vi.advanceTimersToNextFrame();
    await vi.advanceTimersToNextFrame();
  }

  it("waits for the first elements, then loads both parts a frame later", async () => {
    const { preloadDetailAfterFirstElements, reportElementsRendered, whenDetailPreloaded } = await page();
    let preloaded = false;
    void whenDetailPreloaded().then(() => {
      preloaded = true;
    });
    preloadDetailAfterFirstElements();
    await passFrames();
    expect(detail.preloadNoteEditor).not.toHaveBeenCalled();

    reportElementsRendered();
    await vi.advanceTimersByTimeAsync(0);
    // Not inside the frame that shows the elements.
    expect(detail.preloadNoteEditor).not.toHaveBeenCalled();
    await passFrames();
    await vi.advanceTimersByTimeAsync(0);
    expect(detail.preloadNoteEditor).toHaveBeenCalledTimes(1);
    expect(preloaded).toBe(true);
  });

  it("loads them when the page paints no elements, once the first elements' budget has passed", async () => {
    const { preloadDetailAfterFirstElements, DETAIL_PRELOAD_LATEST_MS } = await page();
    preloadDetailAfterFirstElements();
    await vi.advanceTimersByTimeAsync(DETAIL_PRELOAD_LATEST_MS - 1);
    expect(detail.preloadNoteEditor).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await passFrames();
    await vi.advanceTimersByTimeAsync(0);
    expect(detail.preloadNoteEditor).toHaveBeenCalledTimes(1);
  });

  it("loads them once when the elements come after the wait has run out", async () => {
    const { preloadDetailAfterFirstElements, reportElementsRendered, DETAIL_PRELOAD_LATEST_MS } = await page();
    preloadDetailAfterFirstElements();
    await vi.advanceTimersByTimeAsync(DETAIL_PRELOAD_LATEST_MS);
    await passFrames();
    reportElementsRendered();
    await passFrames();
    await vi.advanceTimersByTimeAsync(0);
    expect(detail.preloadNoteEditor).toHaveBeenCalledTimes(1);
  });

  it("loads nothing once called off", async () => {
    const { preloadDetailAfterFirstElements, reportElementsRendered, DETAIL_PRELOAD_LATEST_MS } = await page();
    const callOff = preloadDetailAfterFirstElements();
    reportElementsRendered();
    await vi.advanceTimersByTimeAsync(0);
    callOff();
    await passFrames();
    await vi.advanceTimersByTimeAsync(DETAIL_PRELOAD_LATEST_MS);
    await passFrames();
    expect(detail.preloadNoteEditor).not.toHaveBeenCalled();
  });
});
