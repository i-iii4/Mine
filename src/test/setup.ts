import "@testing-library/jest-dom/vitest";

// Startup tracing is useful in the desktop console but overwhelms Vitest's
// result stream. Warnings and errors remain untouched.
vi.spyOn(console, "info").mockImplementation(() => undefined);

// A browser stamps a frame on the clock of `performance.now()`. jsdom counts from the
// window's creation, while `performance` here is Node's, counted from the process's start,
// so code comparing the two saw a gap as long as the process took to start: a second and
// more on a busy machine, longer than a test waits (the element's window, ElementPeek.tsx).
const jsdomRequestAnimationFrame = window.requestAnimationFrame;
window.requestAnimationFrame = (callback) => (
  jsdomRequestAnimationFrame(() => callback(performance.now()))
);

// Mock ResizeObserver for components that measure their layout in tests.
globalThis.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// Mock scrollIntoView for keyboard navigation in virtualized UI.
Element.prototype.scrollIntoView = vi.fn();

// jsdom lays nothing out and gives a range no rectangle: an empty one, as for
// a node (FadeText measures its text with a range; tests that need a width
// override it).
if (!("getBoundingClientRect" in Range.prototype)) {
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(0, 0, 0, 0),
  });
}

// JSDOM intentionally omits media playback and Canvas 2D. Production behavior
// is covered by Playwright; unit tests need deterministic no-op platform APIs
// so expected capability gaps do not drown actionable warnings.
Object.defineProperty(HTMLMediaElement.prototype, "play", {
  configurable: true,
  // JSDOM's native placeholder returns undefined after logging. Preserve that
  // synchronous contract without the log; playback-specific tests override it.
  value: vi.fn(() => undefined),
});
Object.defineProperty(HTMLMediaElement.prototype, "pause", {
  configurable: true,
  value: vi.fn(),
});
Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
  configurable: true,
  value: vi.fn(function getContext(this: HTMLCanvasElement, contextId: string) {
    if (contextId !== "2d") return null;
    return {
      canvas: this,
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      textAlign: "start",
      textBaseline: "alphabetic",
      measureText: (text: string) => ({ width: text.length * 7.5 }),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      arcTo: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      clearRect: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(),
      fillText: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
      putImageData: vi.fn(),
    };
  }),
});

// Mock @tauri-apps/api/core — all invoke calls return empty by default.
// Individual tests override via vi.mocked(invoke).mockResolvedValue().
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${path}`),
  isTauri: vi.fn(() => false),
}));

// Mock @tauri-apps/api/event — bridge Tauri events onto window CustomEvents
// so tests can drive listener-based flows.
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (payload: unknown) => void) => {
    const wrapped: EventListener = (domEvent) => {
      const customEvent = domEvent as CustomEvent;
      void handler(customEvent.detail);
    };
    window.addEventListener(event, wrapped);
    return () => window.removeEventListener(event, wrapped);
  }),
  // A broadcast reaches every listener, the sender's own page included, as a
  // Tauri `emit` does; the detail carries the Tauri event envelope.
  emit: vi.fn(async (event: string, payload?: unknown) => {
    window.dispatchEvent(new CustomEvent(event, { detail: { event, payload } }));
  }),
  // An event addressed to one page: tests assert on the mock.
  emitTo: vi.fn(async () => {}),
}));

// Mock @tauri-apps/api/webview the same way: a page's own subscriptions
// (SPEC_TABS.md, В22) hear window CustomEvents, so tests drive them exactly
// like the global ones. File drops arrive as `mine-test-drag-drop`.
vi.mock("@tauri-apps/api/webview", () => {
  const bridge = (event: string, handler: (payload: unknown) => void) => {
    const wrapped: EventListener = (domEvent) => {
      const customEvent = domEvent as CustomEvent;
      void handler(customEvent.detail);
    };
    window.addEventListener(event, wrapped);
    return () => window.removeEventListener(event, wrapped);
  };
  const webview = {
    label: "tab-test",
    listen: vi.fn(async (event: string, handler: (payload: unknown) => void) => bridge(event, handler)),
    onDragDropEvent: vi.fn(async (handler: (payload: unknown) => void) => bridge("mine-test-drag-drop", handler)),
  };
  return { getCurrentWebview: vi.fn(() => webview) };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => ({
    startDragging: vi.fn(async () => {}),
    setBackgroundColor: vi.fn(async () => {}),
  })),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(() => Promise.resolve("0.1.0")),
  setTheme: vi.fn(async () => {}),
}));

// Mock @tauri-apps/plugin-dialog
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn().mockResolvedValue(null),
}));

// The page hears `thumb:updated` for the versions of element pictures as the
// app does (main.tsx), and every case starts with none
// (SPEC_THUMBNAILS.md, «Адрес картинки»). Loaded once the test file has
// declared its own mocks: a file that mocks the page's webview hears its
// events through its mock.
beforeAll(async () => {
  const { startElementPictureVersions } = await import("@/lib/pictureVersions");
  void startElementPictureVersions();
  // A chosen menu item blinks for 150 ms before its command runs
  // (menuBlink.ts). Tests that are not about the blink choose at once; the
  // blink's own tests put its length back (menuBlink.test.tsx). Loaded late,
  // as the motion module it reads may be a file's mock.
  const { setMenuBlinkMsForTests } = await import("@/lib/menuBlink");
  setMenuBlinkMsForTests(0);
});
afterEach(async () => {
  const { forgetElementPictureVersions } = await import("@/lib/pictureVersions");
  forgetElementPictureVersions();
  // Every case starts with no failed loads of a preview address
  // (SPEC_THUMBNAILS.md, «Предел повторов отсутствующего файла»).
  const { forgetPreviewMisses } = await import("@/lib/previewMisses");
  forgetPreviewMisses();
  // Every case starts at Full (SPEC_MOTION_LEVELS.md, «Тесты»). Loaded late
  // for the same reason: a file that mocks the motion module gets its mock.
  const { resetMotionLevel } = await import("./motionLevel");
  resetMotionLevel();
  const { setMenuBlinkMsForTests } = await import("@/lib/menuBlink");
  setMenuBlinkMsForTests(0);
});
