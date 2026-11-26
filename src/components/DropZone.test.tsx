import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";

import { DropZone } from "./DropZone";
import { ActionFailureNoticeStack } from "./ActionFailureNotices";
import { clearActionFailures } from "@/lib/actionFailures";

type DragDropPayload =
  | { type: "enter"; paths: string[]; position: { x: number; y: number } }
  | { type: "over"; position: { x: number; y: number } }
  | { type: "drop"; paths: string[]; position: { x: number; y: number } }
  | { type: "leave" };

/** What the backend sends the tab its window shows (`tab-file-drag`). */
type TabFileDragPayload =
  | { kind: "enter"; paths: string[] }
  | { kind: "over" }
  | { kind: "drop"; paths: string[] }
  | { kind: "leave" };

const mocks = vi.hoisted(() => ({
  createElementFile: vi.fn(),
  dragHandler: null as null | ((event: { payload: TabFileDragPayload }) => void),
  listen: vi.fn(),
  unlisten: vi.fn(),
}));

// Drops reach the page as the backend routes them to the tab its window
// shows, never through the page's own drag events (SPEC_TABS.md, В22).
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    listen: mocks.listen,
    onDragDropEvent: () => {
      throw new Error("a page's own drag events are not heard");
    },
  }),
}));

vi.mock("@/lib/commands", () => ({
  createElementFile: mocks.createElementFile,
}));

/** A drag as the window saw it, delivered as the backend routes it. */
function emitDrag(payload: DragDropPayload) {
  const routed: TabFileDragPayload = payload.type === "enter" || payload.type === "drop"
    ? { kind: payload.type, paths: payload.paths }
    : { kind: payload.type };
  act(() => {
    mocks.dragHandler?.({ payload: routed });
  });
}

describe("DropZone", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearActionFailures();
    mocks.dragHandler = null;
    mocks.listen.mockImplementation(
      async (event: string, handler: (event: { payload: TabFileDragPayload }) => void) => {
        if (event === "tab-file-drag") mocks.dragHandler = handler;
        return mocks.unlisten;
      },
    );
  });

  it("ignores non-file drag over events", async () => {
    render(<DropZone onElementsCreated={vi.fn()} />);
    await waitFor(() => expect(mocks.dragHandler).not.toBeNull());

    emitDrag({ type: "over", position: { x: 10, y: 10 } });

    expect(screen.queryByText("Drop files to add")).not.toBeInTheDocument();
  });

  it("shows the overlay only after file enter and imports on drop", async () => {
    const onElementsCreated = vi.fn();
    mocks.createElementFile.mockResolvedValue(undefined);
    render(<DropZone currentTag="Inbox" onElementsCreated={onElementsCreated} />);
    await waitFor(() => expect(mocks.dragHandler).not.toBeNull());

    emitDrag({
      type: "enter",
      paths: ["/tmp/example.png"],
      position: { x: 10, y: 10 },
    });

    expect(screen.getByText("Drop files to add")).toBeInTheDocument();

    emitDrag({
      type: "drop",
      paths: ["/tmp/example.png"],
      position: { x: 10, y: 10 },
    });

    await waitFor(() => {
      expect(mocks.createElementFile).toHaveBeenCalledWith({
        frontmatter_type: "image",
        title: "example",
        url: null,
        tags: ["Inbox"],
        file_path: "/tmp/example.png",
      });
    });
    expect(onElementsCreated).toHaveBeenCalledOnce();
  });

  it("imports a duplicated native path only once", async () => {
    mocks.createElementFile.mockResolvedValue(undefined);
    render(<DropZone onElementsCreated={vi.fn()} />);
    await waitFor(() => expect(mocks.dragHandler).not.toBeNull());

    emitDrag({
      type: "drop",
      paths: ["/tmp/example.png", "/tmp/example.png", "/tmp/example.png"],
      position: { x: 10, y: 10 },
    });

    await waitFor(() => expect(mocks.createElementFile).toHaveBeenCalledOnce());
  });

  it("does not resubscribe when its completion callback changes", async () => {
    const view = render(<DropZone onElementsCreated={vi.fn()} />);
    await waitFor(() => expect(mocks.listen).toHaveBeenCalledOnce());

    view.rerender(<DropZone onElementsCreated={vi.fn()} />);

    expect(mocks.listen).toHaveBeenCalledOnce();
  });

  it("unsubscribes when registration resolves after unmount", async () => {
    let finishRegistration!: (unlisten: () => void) => void;
    mocks.listen.mockImplementation(
      (_event: string, handler: (event: { payload: TabFileDragPayload }) => void) => {
        mocks.dragHandler = handler;
        return new Promise<() => void>((resolve) => {
          finishRegistration = resolve;
        });
      },
    );
    const view = render(<DropZone onElementsCreated={vi.fn()} />);
    await waitFor(() => expect(mocks.listen).toHaveBeenCalledOnce());

    view.unmount();
    finishRegistration(mocks.unlisten);

    await waitFor(() => expect(mocks.unlisten).toHaveBeenCalledOnce());
  });

  it("hides the file overlay on Escape", async () => {
    render(<DropZone onElementsCreated={vi.fn()} />);
    await waitFor(() => expect(mocks.dragHandler).not.toBeNull());

    emitDrag({
      type: "enter",
      paths: ["/tmp/example.png"],
      position: { x: 10, y: 10 },
    });
    expect(screen.getByText("Drop files to add")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByText("Drop files to add")).not.toBeInTheDocument();
  });

  /// SPEC_DEEP_AUDIT.md, Е6.5: a file that cannot become an element does not
  /// stop the others, and the tab's notice names it and says the rest came
  /// in; before, the drop stopped at the first failure and said nothing of
  /// what was already created.
  it("keeps adding past a file that fails and names it in the tab's notice", async () => {
    mocks.createElementFile.mockImplementation(async ({ file_path }: { file_path: string }) => {
      if (file_path.endsWith("b.png")) throw new Error("The disk is full.");
    });
    const onElementsCreated = vi.fn();
    render(
      <>
        <DropZone onElementsCreated={onElementsCreated} />
        <ActionFailureNoticeStack />
      </>,
    );
    await waitFor(() => expect(mocks.dragHandler).not.toBeNull());

    emitDrag({ type: "drop", paths: ["/tmp/a.png", "/tmp/b.png", "/tmp/c.png"], position: { x: 0, y: 0 } });

    expect(await screen.findByText("Could not create an element")).toBeInTheDocument();
    expect(mocks.createElementFile).toHaveBeenCalledTimes(3);
    expect(screen.getByText("2 other elements were created.")).toBeInTheDocument();
    expect(screen.getByText("“b.png”: The disk is full.")).toBeInTheDocument();
    expect(onElementsCreated).toHaveBeenCalledOnce();
  });

  /// Е6.5: a drop that arrives while the last one is still being added
  /// waits its turn; before, it was thrown away.
  it("adds a second drop that arrives during the first", async () => {
    let finishFirst!: () => void;
    mocks.createElementFile.mockImplementation(({ file_path }: { file_path: string }) => (
      file_path.endsWith("first.png")
        ? new Promise<void>((resolve) => { finishFirst = resolve; })
        : Promise.resolve()
    ));
    const onElementsCreated = vi.fn();
    render(<DropZone onElementsCreated={onElementsCreated} />);
    await waitFor(() => expect(mocks.dragHandler).not.toBeNull());

    emitDrag({ type: "drop", paths: ["/tmp/first.png"], position: { x: 0, y: 0 } });
    await waitFor(() => expect(mocks.createElementFile).toHaveBeenCalledOnce());
    emitDrag({ type: "drop", paths: ["/tmp/second.png"], position: { x: 0, y: 0 } });
    await act(async () => finishFirst());

    await waitFor(() => expect(mocks.createElementFile).toHaveBeenCalledTimes(2));
    expect(mocks.createElementFile).toHaveBeenLastCalledWith(expect.objectContaining({ file_path: "/tmp/second.png" }));
    await waitFor(() => expect(onElementsCreated).toHaveBeenCalledTimes(2));
  });
});
