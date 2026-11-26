import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type {
  GraphLink,
  GraphNode,
  GraphOptions,
  GraphScope,
  GraphSnapshot,
  IndexedElement,
  LightElement,
} from "@/types";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { GraphView, type GraphViewHandle } from "./GraphView";
import { GraphDisplayMenu } from "./GraphDisplayMenu";
import { reloadGraphPreferences, useGraphPreferences } from "@/lib/graphPreferences";
import { GRAPH_CONTEXT_OPACITY } from "@/lib/colorLaw";
import { GRAPH_HIT_CANVAS_REFRESH_MS, GRAPH_PREVIEW_GAP } from "./graph/contracts";
import { graphNodeScreenSize } from "./graph/nodeSize";
import { HOVER_INTENT } from "@/lib/hoverIntent";
import { MOTION_LEVELS } from "@/lib/motion";
import { setMotionLevel } from "@/test/motionLevel";
import { HOVER_PREVIEW_COLD_OPEN_DELAY_MS, HOVER_PREVIEW_WARM_WINDOW_MS } from "@/lib/hoverPreviewTiming";
import { HOVER_PREVIEW_WINDOW_SETTLE_MS } from "@/lib/hoverPreviewWindow";
import { indexedElement, lightElement } from "@/test/elements";

type MockGraphNode = GraphNode & {
  x?: number;
  y?: number;
};

type MockGraphProps = {
  graphData?: {
    nodes: MockGraphNode[];
    links: GraphLink[];
  };
  width?: number;
  height?: number;
  onNodeClick?: (node: MockGraphNode, event: MouseEvent) => void;
  onNodeRightClick?: (node: MockGraphNode, event: MouseEvent) => void;
  onNodeHover?: (node: MockGraphNode | null) => void;
  onZoom?: (transform: { k: number; x: number; y: number }) => void;
  enablePointerInteraction?: boolean;
  onBackgroundClick?: () => void;
  onEngineTick?: () => void;
  onEngineStop?: () => void;
  d3VelocityDecay?: number;
  cooldownTicks?: number;
  onNodeDrag?: (node: MockGraphNode) => void;
  onNodeDragEnd?: (node: MockGraphNode) => void;
  onRenderFramePost?: (context: CanvasRenderingContext2D, globalScale: number) => void;
  nodeCanvasObject?: (
    node: MockGraphNode,
    context: CanvasRenderingContext2D,
    globalScale: number,
  ) => void;
  linkCurvature?: (link: GraphLink) => number;
  linkLineDash?: (link: GraphLink) => number[] | null;
  linkColor?: (link: GraphLink) => string;
};

type MockGraphHandle = {
  d3Force: (_name: string, _force?: unknown) => MockForceAccessor;
  zoomToFit: () => void;
  zoom: () => number;
  d3ReheatSimulation: () => void;
  graph2ScreenCoords: (x: number, y: number) => { x: number; y: number };
  centerAt: (x: number, y: number, duration?: number) => void;
};

type MockForceAccessor = {
  strength: (_accessor: unknown) => MockForceAccessor;
  distanceMax: (_distance: number) => MockForceAccessor;
  distance: (_accessor: unknown) => MockForceAccessor;
  x: (_value: number) => MockForceAccessor;
  y: (_value: number) => MockForceAccessor;
};

const commandMocks = vi.hoisted(() => ({
  listGraphSnapshot: vi.fn<(
    scope: GraphScope,
    options: GraphOptions,
  ) => Promise<GraphSnapshot>>(),
  getElement: vi.fn<(slug: string) => Promise<IndexedElement | null>>(),
  collectionPagePath: vi.fn<(tag: string) => Promise<string | null>>(),
}));

// Where the camera stands: graph coordinates times `k`, shifted by `x`, `y`.
const cameraSpy = vi.hoisted(() => ({ k: 1, x: 0, y: 0 }));
// Where the camera's centre stands in graph coordinates, as `centerAt()`
// answers it (SPEC_GRAPH_VIEW.md, ВК3).
const cameraCentreSpy = vi.hoisted(() => ({ x: 0, y: 0 }));

const graphMethodMocks = vi.hoisted(() => ({
  zoomToFit: vi.fn(),
  d3ReheatSimulation: vi.fn(),
  centerAt: vi.fn(),
  zoom: vi.fn(),
}));

// Camera glides are instant here unless a test asks for real motion: the
// assertions read where the camera ended, not every frame on the way. The
// graph keeps to the system's "Reduce motion" alone (SPEC_MOTION_LEVELS.md,
// УД9), so that flag is what the tests turn.
const motionMocks = vi.hoisted(() => ({ glide: false }));
vi.mock("@/lib/motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/motion")>();
  return { ...actual, systemReducesMotion: () => !motionMocks.glide };
});

// The lengths the graph hands its camera glide and its dimming, the motions
// themselves left as they are.
const motionSpies = vi.hoisted(() => ({ cameraMs: [] as number[], dimMs: [] as number[] }));
vi.mock("./graph/cameraAnimation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./graph/cameraAnimation")>();
  return {
    ...actual,
    animateCamera: (...args: Parameters<typeof actual.animateCamera>) => {
      motionSpies.cameraMs.push(args[2]);
      return actual.animateCamera(...args);
    },
  };
});
vi.mock("./graph/hoverDim", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./graph/hoverDim")>();
  return {
    ...actual,
    beginDimTransition: (...args: Parameters<typeof actual.beginDimTransition>) => {
      motionSpies.dimMs.push(args[3]);
      return actual.beginDimTransition(...args);
    },
  };
});

// The nodes the canvas was last handed. Positions live on these objects, so a
// test asserting where a node is pinned has to read the very objects d3 would.
const graphDataSpy = vi.hoisted(() => ({ current: null as { nodes: Array<Record<string, unknown>> } | null }));

// The painter itself, so a test can ask what a pill is actually drawn with
// rather than trusting a flag that claims it was highlighted.
const paintSpy = vi.hoisted(() => {
  const spy: { current: MockGraphProps["nodeCanvasObject"] } = { current: undefined };
  return spy;
});

const centerAimSpy = vi.hoisted(() => ({ current: { x: 0, y: 0 } }));

// The line colour the canvas was last handed, to ask what a link is drawn in.
const linkColorSpy = vi.hoisted(() => {
  const spy: { current: MockGraphProps["linkColor"] } = { current: undefined };
  return spy;
});

vi.mock("@/lib/commands", () => ({
  listGraphSnapshot: commandMocks.listGraphSnapshot,
  getElement: commandMocks.getElement,
  collectionPagePath: commandMocks.collectionPagePath,
  nameRefusal: () => null,
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

// An element's preview opens at once, except in the test of its timing, which runs
// the shared rule itself.
const previewTimingMocks = vi.hoisted(() => ({ real: false }));
vi.mock("@/lib/hoverPreviewTiming", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/hoverPreviewTiming")>();
  class TestHoverPreviewOpener extends actual.HoverPreviewOpener {
    override request(show: () => void) {
      if (previewTimingMocks.real) super.request(show);
      else show();
    }
  }
  return { ...actual, HoverPreviewOpener: TestHoverPreviewOpener };
});

vi.mock("react-force-graph-2d", async () => {
  const React = await import("react");

  const forceAccessor: MockForceAccessor = {
    strength: () => forceAccessor,
    distanceMax: () => forceAccessor,
    distance: () => forceAccessor,
    // Records where the centring force is aimed. Aiming it anywhere but the
    // pinned collection is what dragged that collection's elements off screen.
    x: (value: number) => { centerAimSpy.current.x = value; return forceAccessor; },
    y: (value: number) => { centerAimSpy.current.y = value; return forceAccessor; },
  };

  const MockForceGraph2D = React.forwardRef<MockGraphHandle, MockGraphProps>(
    function MockForceGraph2D({
      graphData,
      width,
      height,
      onNodeClick,
      onNodeRightClick,
      onNodeHover,
      onZoom,
      enablePointerInteraction,
      onBackgroundClick,
      onEngineTick,
      onEngineStop,
      d3VelocityDecay,
      cooldownTicks,
      onNodeDrag,
      onNodeDragEnd,
      onRenderFramePost,
      nodeCanvasObject,
      linkCurvature,
      linkLineDash,
      linkColor,
    }, ref) {
      React.useImperativeHandle(ref, () => ({
        d3Force: () => forceAccessor,
        zoomToFit: graphMethodMocks.zoomToFit,
        zoom: (k?: number, ms?: number) => {
          if (k === undefined) return 1;
          graphMethodMocks.zoom(k, ms);
          return undefined as never;
        },
        d3ReheatSimulation: graphMethodMocks.d3ReheatSimulation,
        graph2ScreenCoords: (x: number, y: number) => ({
          x: x * cameraSpy.k + cameraSpy.x,
          y: y * cameraSpy.k + cameraSpy.y,
        }),
        getGraphBbox: () => ({ x: [0, 200] as [number, number], y: [0, 100] as [number, number] }),
        centerAt: (x?: number, y?: number, ms?: number) => {
          // Called without arguments this reads the camera centre; only a call
          // that moves it counts as a camera move.
          if (x === undefined) return { ...cameraCentreSpy };
          graphMethodMocks.centerAt(x, y, ms);
          return undefined as never;
        },
      }));
      // The canvas the pointer moves over. Like force-graph, this stand-in
      // reports a hover change only while the pointer is over the graph: a
      // pointer leaving a node for the empty canvas unhovers it, a pointer
      // leaving the graph altogether reports nothing (force-graph.mjs keeps
      // its last point and never resets it on leave).
      const surfaceRef = React.useRef<HTMLDivElement>(null);
      const leaveNode = (event: React.MouseEvent) => {
        const to = event.relatedTarget;
        if (to instanceof Node && surfaceRef.current?.contains(to)) onNodeHover?.(null);
      };

      (graphData?.nodes ?? []).forEach((node, index) => {
        node.x ??= 100 + index * 40;
        node.y ??= 120;
      });
      graphDataSpy.current = graphData as never;
      paintSpy.current = nodeCanvasObject;
      linkColorSpy.current = linkColor;
      const membershipLink = graphData?.links.find(
        (link) => link.kind === "collection_membership",
      );
      const referenceLink = graphData?.links.find(
        (link) => link.kind === "wikilink",
      );

      return React.createElement(
        "div",
        {
          ref: surfaceRef,
          "data-testid": "force-graph",
          "data-pointer-interaction": String(enablePointerInteraction ?? true),
          "data-velocity-decay": String(d3VelocityDecay ?? ""),
          "data-cooldown-ticks": String(cooldownTicks ?? ""),
          "data-width": String(width),
          "data-height": String(height),
          "data-membership-curvature": membershipLink && linkCurvature
            ? String(linkCurvature(membershipLink))
            : "",
          "data-membership-dash": membershipLink && linkLineDash
            ? String(linkLineDash(membershipLink))
            : "",
          "data-reference-curvature": referenceLink && linkCurvature
            ? String(linkCurvature(referenceLink))
            : "",
          "data-reference-dash": referenceLink && linkLineDash
            ? String(linkLineDash(referenceLink))
            : "",
          onClick: (event: React.MouseEvent) => {
            if (event.target === event.currentTarget) onBackgroundClick?.();
          },
        },
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "graph-engine-tick",
            onClick: () => onEngineTick?.(),
          },
          "tick engine",
        ),
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "graph-engine-stop",
            onClick: () => onEngineStop?.(),
          },
          "stop engine",
        ),
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "graph-node-drag",
            onClick: () => onNodeDrag?.((graphData?.nodes ?? [])[0] as never),
          },
          "drag node",
        ),
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "graph-node-drag-end",
            onClick: () => onNodeDragEnd?.((graphData?.nodes ?? [])[0] as never),
          },
          "drop node",
        ),
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "graph-zoom",
            onClick: () => onZoom?.({ k: 1, x: 0, y: 0 }),
          },
          "zoom",
        ),
        React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "graph-render-frame",
            onClick: () => onRenderFramePost?.(null as never, 1),
          },
          "render frame",
        ),
        (graphData?.nodes ?? []).map((node) => {
          const paintAlpha = paintNodeAlpha(node, nodeCanvasObject);
          return React.createElement(
            "button",
            {
              key: node.id,
              type: "button",
              onClick: () => {
                onNodeClick?.(
                  node,
                  new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 144,
                    clientY: 188,
                  }),
                );
              },
              onContextMenu: () => {
                onNodeRightClick?.(
                  node,
                  new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 144,
                    clientY: 188,
                  }),
                );
              },
              onMouseEnter: () => onNodeHover?.(node),
              onMouseLeave: leaveNode,
              "data-paint-alpha": String(paintAlpha),
            },
            node.label,
          );
        }),
      );
    },
  );

  return { default: MockForceGraph2D };
});

// Records the stroke a pill is drawn with. The outline is the whole question:
// hover and the opened collection must produce the same one.
function paintPill(node: MockGraphNode): { stroke: string; lineWidth: number; text: string } {
  const strokes: Array<{ stroke: string; lineWidth: number }> = [];
  const fills: string[] = [];
  const context = {
    globalAlpha: 1,
    filter: "none",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
    save() {}, restore() {}, beginPath() {}, rect() {}, moveTo() {}, lineTo() {},
    arcTo() {}, arc() {}, closePath() {}, clip() {}, translate() {}, scale() {},
    drawImage() {}, fillRect() {}, strokeRect() {}, setLineDash() {},
    measureText: () => ({ width: 40 }),
    fill() { fills.push(String(this.fillStyle)); },
    stroke() { strokes.push({ stroke: String(this.strokeStyle), lineWidth: this.lineWidth }); },
    fillText() { fills.push(String(this.fillStyle)); },
  };
  paintSpy.current?.(node as never, context as never, 1);
  return {
    stroke: strokes.at(-1)?.stroke ?? "",
    lineWidth: strokes.at(-1)?.lineWidth ?? 0,
    text: fills.at(-1) ?? "",
  };
}

function paintNodeAlpha(
  node: MockGraphNode,
  paint: MockGraphProps["nodeCanvasObject"],
): number {
  if (!paint) return 1;
  let paintedAlpha = 1;
  const alphaStack: number[] = [];
  const fake = {
    globalAlpha: 1,
    filter: "none",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
    save() {
      alphaStack.push(this.globalAlpha);
    },
    restore() {
      this.globalAlpha = alphaStack.pop() ?? 1;
    },
    beginPath() {},
    rect() {},
    moveTo() {},
    lineTo() {},
    arcTo() {},
    arc() {},
    closePath() {},
    clip() {},
    fill() {
      paintedAlpha = this.globalAlpha;
    },
    stroke() {},
    fillRect() {
      paintedAlpha = this.globalAlpha;
    },
    strokeRect() {},
    translate() {},
    scale() {},
    fillText() {},
  };
  // The painter calls only the members the fake implements; a canvas would
  // also need the hundred others it never touches.
  const context = fake as unknown as CanvasRenderingContext2D;
  paint(node, context, 1);
  return paintedAlpha;
}

function makeElement(overrides: Partial<LightElement> = {}): LightElement {
  return lightElement({
    id: 1,
    slug: "alpha-element",
    element_kind: "article",
    frontmatter_type: "article",
    title: "Alpha element",
    url: null,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    width: null,
    height: null,
    author: null,
    body: "Alpha body",
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    collections: [],
    feed_playback: null,
    ...overrides,
  });
}

function makeIndexedElement(element: LightElement): IndexedElement {
  return indexedElement({
    ...element,
    description: null,
    source: null,
    thumb_format: null,
    thumb_mtime: 0,
    related_notes: [],
    body_hash: null,
    tags: [],
  });
}

function makeSnapshot(node: GraphNode): GraphSnapshot {
  return makeSnapshotFromNodes([node]);
}

function makeSnapshotFromNodes(
  nodes: GraphNode[],
  overrides: Partial<GraphSnapshot> = {},
): GraphSnapshot {
  return {
    generation: 1,
    nodes,
    links: [],
    total_elements: nodes.filter((node) => node.kind === "element").length,
    total_collections: nodes.filter((node) => node.kind === "collection").length,
    current_collection: null,
    truncated: false,
    truncation_reason: null,
    can_materialize_full: false,
    visible_nodes: nodes.length,
    visible_links: 0,
    total_nodes: nodes.length,
    total_links: 0,
    ...overrides,
  };
}

function graphElementNode(
  slug: string,
  label: string,
  position: { x?: number; y?: number } = {},
): MockGraphNode {
  return {
    id: `element:${slug}`,
    kind: "element",
    label,
    slug,
    collection_ref: null,
    element_kind: "article",
    frontmatter_type: "article",
    thumbnail: null,
    preview_manifest: null,
    degree: 1,
    ...position,
  };
}

function graphCollectionNode(ref: string, degree = 1): GraphNode {
  return {
    id: `collection:${ref}`,
    kind: "collection",
    label: ref,
    slug: null,
    collection_ref: ref,
    element_kind: null,
    frontmatter_type: null,
    thumbnail: null,
    preview_manifest: null,
    degree,
  };
}

/**
 * The pointer's own movement onto a node: two reports at different points, then
 * force-graph telling the node under it. A node arriving with no step answers
 * nothing (SPEC_ELEMENT_STATES.md, С7.5). The graph must have been brought in by
 * `renderGraphOnFakeClock`: see there.
 */
let graphPointerX = 300;
function hoverNode(node: Element) {
  graphPointerX += 4;
  fireEvent.pointerMove(node, { clientX: graphPointerX, clientY: 300 });
  fireEvent.pointerMove(node, { clientX: graphPointerX + 1, clientY: 300 });
  fireEvent.mouseEnter(node);
}

function renderGraph(props: Partial<Parameters<typeof GraphView>[0]> = {}) {
  const onNavigateCollection = vi.fn();
  const onOpenElement = vi.fn();
  const onOpenElementMenu = vi.fn();
  const onRenameCollection = vi.fn(async (_tag: string, name: string) => name);
  const onDeleteCollection = vi.fn();

  const utils = render(
    <GraphView
      vaultPath="/vault"
      loadedElements={[]}
      thumbVersions={new Map()}
      graphPreferences={{
        include_wikilinks: true,
        include_related_notes: true,
      }}
      hoverPreviewFrozen={false}
      onOpenElement={onOpenElement}
      onOpenElementMenu={onOpenElementMenu}
      onNavigateCollection={onNavigateCollection}
      onRenameCollection={onRenameCollection}
      onDeleteCollection={onDeleteCollection}
      {...props}
    />,
  );

  return {
    ...utils,
    rerenderGraph: (nextProps: Partial<Parameters<typeof GraphView>[0]> = {}) => {
      utils.rerender(
        <GraphView
          vaultPath="/vault"
          loadedElements={[]}
          thumbVersions={new Map()}
          graphPreferences={{
            include_wikilinks: true,
            include_related_notes: true,
          }}
          hoverPreviewFrozen={false}
          onOpenElement={onOpenElement}
          onOpenElementMenu={onOpenElementMenu}
          onNavigateCollection={onNavigateCollection}
          onRenameCollection={onRenameCollection}
          onDeleteCollection={onDeleteCollection}
          {...props}
          {...nextProps}
        />,
      );
    },
    onNavigateCollection,
    onOpenElement,
    onOpenElementMenu,
    onRenameCollection,
    onDeleteCollection,
  };
}

const INTENT_TIMERS = {
  toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date", "requestAnimationFrame", "cancelAnimationFrame"],
} satisfies Parameters<typeof vi.useFakeTimers>[0];

const preview = () => document.querySelector("[data-graph-element-hover-preview]");

/** `ms` of the fake clock inside `act`: what falls due runs, and every commit's effects land. */
async function settle(ms = 0) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    for (let flush = 0; flush < 8; flush += 1) await Promise.resolve();
  });
  await act(async () => {
    for (let flush = 0; flush < 8; flush += 1) await Promise.resolve();
  });
}

/**
 * The graph with its snapshot in, for a test that hovers a node. `findBy*` will
 * not do: it returns at the commit's DOM change, while that commit's effects are
 * still on React's scheduler, and on a busy worker its timer overtakes them. The
 * effect that shuts the still-pointer gate (`graphPointer.displace`) then lands
 * between the pointer's step and the node's hover report, and the node answers
 * nothing. Here every commit happens inside `act`, and the gate's `performance`,
 * the window's frames and the engine's timers read no real time.
 */
async function renderGraphOnFakeClock(props: Partial<Parameters<typeof GraphView>[0]> = {}) {
  vi.useFakeTimers(INTENT_TIMERS);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const view = renderGraph(props);
  await settle();
  await settle(16);
  return view;
}

describe("GraphView", () => {
  beforeEach(() => {
    class ImmediateResizeObserver {
      private readonly callback: ResizeObserverCallback;

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }

      observe(target: Element) {
        this.callback(
          [
            {
              target,
              contentRect: {
                width: 1234,
                height: 777,
              },
            } as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
      }

      unobserve() {}
      disconnect() {}
    }

    Object.defineProperty(globalThis, "ResizeObserver", {
      writable: true,
      value: ImmediateResizeObserver,
    });
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    commandMocks.listGraphSnapshot.mockReset();
    commandMocks.getElement.mockReset();
    commandMocks.collectionPagePath.mockReset();
    commandMocks.collectionPagePath.mockResolvedValue(null);
    Object.assign(cameraSpy, { k: 1, x: 0, y: 0 });
    Object.assign(cameraCentreSpy, { x: 0, y: 0 });
    graphMethodMocks.zoomToFit.mockReset();
    graphMethodMocks.d3ReheatSimulation.mockReset();
    graphMethodMocks.centerAt.mockReset();
    graphMethodMocks.zoom.mockReset();
  });

  it("does not publish a graph snapshot rejected by the projection owner", async () => {
    const acceptSnapshotRevision = vi.fn(() => false);
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot(
      graphElementNode("stale-element", "Stale element"),
    ));

    renderGraph({ acceptSnapshotRevision });

    await waitFor(() => expect(acceptSnapshotRevision).toHaveBeenCalledWith(1));
    expect(screen.queryByRole("button", { name: "Stale element" })).not.toBeInTheDocument();
  });

  it("renders membership solid and semantic references curved and dashed", async () => {
    const element = graphElementNode("alpha-element", "Alpha element");
    const collection: GraphNode = {
      id: "collection:Design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    };
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes(
      [element, collection],
      {
        links: [
          {
            id: "membership:Design:alpha-element",
            kind: "collection_membership",
            source: collection.id,
            target: element.id,
            directed: false,
            count: 1,
            target_ref: null,
          },
          {
            id: "wikilink:alpha-element:beta-element",
            kind: "wikilink",
            source: element.id,
            target: "element:beta-element",
            directed: true,
            count: 1,
            target_ref: "beta-element",
          },
        ],
        visible_links: 2,
        total_links: 2,
      },
    ));

    renderGraph();

    // The canvas mounts before the snapshot, and these are the snapshot's lines.
    await screen.findByRole("button", { name: "Design" });
    const graph = screen.getByTestId("force-graph");
    expect(graph).toHaveAttribute("data-membership-curvature", "0");
    expect(graph).toHaveAttribute("data-membership-dash", "null");
    expect(Math.abs(Number(graph.getAttribute("data-reference-curvature")))).toBe(0.14);
    expect(graph).toHaveAttribute("data-reference-dash", "4,4");
  });

  it("opens the element on element node left click", async () => {
    const element = makeElement();
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot({
      id: "element:alpha-element",
      kind: "element",
      label: "Alpha element",
      slug: element.slug,
      collection_ref: null,
      element_kind: "article",
      frontmatter_type: "article",
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    }));
    commandMocks.getElement.mockResolvedValue(makeIndexedElement(element));

    const { onOpenElement, onOpenElementMenu } = renderGraph({ loadedElements: [element] });

    fireEvent.click(await screen.findByRole("button", { name: "Alpha element" }));

    await waitFor(() => {
      expect(onOpenElement).toHaveBeenCalledWith(element);
    });
    expect(onOpenElementMenu).not.toHaveBeenCalled();
    expect(commandMocks.getElement).not.toHaveBeenCalled();
  });

  it("opens the shared element action menu request on element node right click", async () => {
    const element = makeElement();
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot({
      id: "element:alpha-element",
      kind: "element",
      label: "Alpha element",
      slug: element.slug,
      collection_ref: null,
      element_kind: "article",
      frontmatter_type: "article",
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    }));
    commandMocks.getElement.mockResolvedValue(makeIndexedElement(element));

    const { onOpenElement, onOpenElementMenu } = renderGraph({ loadedElements: [element] });

    fireEvent.contextMenu(await screen.findByRole("button", { name: "Alpha element" }));

    await waitFor(() => {
      expect(onOpenElementMenu).toHaveBeenCalledWith(element, { x: 144, y: 188 });
    });
    expect(onOpenElement).not.toHaveBeenCalled();
    expect(commandMocks.getElement).not.toHaveBeenCalled();
  });

  it("keeps an open hover preview when right clicking an element node", async () => {
    const element = makeElement();
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot({
      id: "element:alpha-element",
      kind: "element",
      label: "Alpha element",
      slug: element.slug,
      collection_ref: null,
      element_kind: "article",
      frontmatter_type: "article",
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    }));
    commandMocks.getElement.mockResolvedValue(makeIndexedElement(element));

    const { onOpenElementMenu } = await renderGraphOnFakeClock({ loadedElements: [element] });
    const nodeButton = screen.getByRole("button", { name: "Alpha element" });

    hoverNode(nodeButton);
    await settle();

    expect(preview()).toBeInTheDocument();
    // The feed's own element unfolded, no lift, with nothing to press
    // (SPEC_ELEMENT_STATES.md, С10).
    const shown = preview()!;
    expect(shown.querySelector("[data-element-preview]")).toHaveAttribute("data-element-preview-unfolded");
    expect(shown.querySelector("[data-element-preview]")).not.toHaveAttribute("data-element-lift-pinned");
    expect(shown.querySelector("[data-element-preview-collections]")).not.toBeNull();
    expect(shown.querySelector("button")).toBeNull();

    fireEvent.contextMenu(nodeButton);
    await settle();

    expect(onOpenElementMenu).toHaveBeenCalledWith(element, { x: 144, y: 188 });
    expect(preview()).toBeInTheDocument();
  });

  it("freezes hover preview changes while an element menu is open", async () => {
    const alpha = makeElement({ slug: "alpha-element", title: "Alpha element" });
    const beta = makeElement({ id: 2, slug: "beta-element", title: "Beta element" });
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
      {
        id: "element:alpha-element",
        kind: "element",
        label: "Alpha element",
        slug: alpha.slug,
        collection_ref: null,
        element_kind: "article",
        frontmatter_type: "article",
        thumbnail: null,
        preview_manifest: null,
        degree: 1,
      },
      {
        id: "element:beta-element",
        kind: "element",
        label: "Beta element",
        slug: beta.slug,
        collection_ref: null,
        element_kind: "article",
        frontmatter_type: "article",
        thumbnail: null,
        preview_manifest: null,
        degree: 1,
      },
    ]));
    commandMocks.getElement.mockImplementation(async (slug) => {
      if (slug === alpha.slug) return makeIndexedElement(alpha);
      if (slug === beta.slug) return makeIndexedElement(beta);
      return null;
    });

    const { rerenderGraph } = await renderGraphOnFakeClock({ loadedElements: [alpha, beta] });
    const alphaNode = screen.getByRole("button", { name: "Alpha element" });
    const betaNode = screen.getByRole("button", { name: "Beta element" });

    hoverNode(alphaNode);
    await settle();

    expect(preview()).toBeInTheDocument();

    rerenderGraph({ loadedElements: [alpha, beta], hoverPreviewFrozen: true });
    hoverNode(betaNode);

    expect(commandMocks.getElement).not.toHaveBeenCalledWith(beta.slug);
    expect(preview()).toBeInTheDocument();
  });

  describe("the one preview window (SPEC_ELEMENT_STATES.md, С7.11; SPEC_GRAPH_VIEW.md, «Hover»)", () => {
    const alpha = makeElement({ slug: "alpha-element", title: "Alpha element" });
    const beta = makeElement({ id: 2, slug: "beta-element", title: "Beta element" });
    const nodeButton = (element: LightElement): GraphNode => ({
      id: `element:${element.slug}`,
      kind: "element",
      label: element.title ?? element.slug,
      slug: element.slug,
      collection_ref: null,
      element_kind: "article",
      frontmatter_type: "article",
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    });
    /** A real pointer step at (x, 10), a frame after the last. */
    let pointerX = 100;
    const stepOn = async (node: Element, dx = 1) => {
      await settle(16);
      pointerX += dx;
      fireEvent.pointerMove(node, { clientX: pointerX, clientY: 10 });
    };

    beforeEach(() => {
      previewTimingMocks.real = true;
      pointerX = 100;
      commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([nodeButton(alpha), nodeButton(beta)]));
    });

    afterEach(() => {
      previewTimingMocks.real = false;
    });

    async function renderElements() {
      const view = await renderGraphOnFakeClock({ loadedElements: [alpha, beta] });
      return {
        ...view,
        alphaNode: screen.getByRole("button", { name: "Alpha element" }),
        betaNode: screen.getByRole("button", { name: "Beta element" }),
        canvas: screen.getByTestId("force-graph"),
      };
    }

    /** The first window, on the alpha element, its fade done. */
    async function openOnAlpha(view: Awaited<ReturnType<typeof renderElements>>) {
      await stepOn(view.alphaNode);
      await stepOn(view.alphaNode);
      fireEvent.mouseEnter(view.alphaNode);
      await settle(HOVER_PREVIEW_COLD_OPEN_DELAY_MS + HOVER_INTENT.velocityWindowMs);
      await settle(HOVER_INTENT.fadeInMs + 32);
      expect(preview()).toBeInTheDocument();
    }

    it("waits the shared delay and a pointer that has slowed, whatever crosses the node on the way", async () => {
      const view = await renderElements();
      await stepOn(view.alphaNode);
      await stepOn(view.alphaNode);
      fireEvent.mouseEnter(view.alphaNode);
      // A pointer still fast over the node past the delay opens nothing.
      for (let elapsed = 0; elapsed < HOVER_PREVIEW_COLD_OPEN_DELAY_MS + 100; elapsed += 16) {
        await stepOn(view.alphaNode, 40);
      }
      expect(preview()).toBeNull();
      await settle(HOVER_INTENT.velocityWindowMs * 2);
      expect(preview()).toBeInTheDocument();
    });

    it("stands by the node, under it, in a portal of its own that takes no pointer", async () => {
      const view = await renderElements();
      await openOnAlpha(view);
      const window = preview() as HTMLElement;
      expect(window.parentElement).toBe(document.body);
      expect(window).toHaveClass("pointer-events-none");
      expect(window.querySelector("[data-element-preview]")).toHaveAttribute("data-element-preview-unfolded");
      // The stand-in's coordinates are the node's own.
      const node = graphDataSpy.current!.nodes[0] as { x: number; y: number };
      const size = graphNodeScreenSize(1);
      expect(window.style.top).toBe(`${node.y + size / 2 + GRAPH_PREVIEW_GAP}px`);
      expect(window.style.left).toBe(`${node.x - size / 2}px`);
    });

    it("changes the element in one window on a new node", async () => {
      const view = await renderElements();
      await openOnAlpha(view);
      const window = preview();
      expect(window).toHaveTextContent("Alpha element");
      fireEvent.mouseLeave(view.alphaNode, { relatedTarget: view.canvas });
      await stepOn(view.betaNode);
      fireEvent.mouseEnter(view.betaNode);
      await settle();
      expect(preview()).toBe(window);
      await settle(HOVER_PREVIEW_WINDOW_SETTLE_MS + 32);
      expect(preview()).toBe(window);
      expect(preview()).toHaveTextContent("Beta element");
      expect(preview()).not.toHaveTextContent("Alpha element");
    });

    it("on a fast pass keeps its element, and takes the node the pointer stops on", async () => {
      const view = await renderElements();
      await openOnAlpha(view);
      fireEvent.mouseLeave(view.alphaNode, { relatedTarget: view.canvas });
      await stepOn(view.betaNode, 40);
      await stepOn(view.betaNode, 40);
      fireEvent.mouseEnter(view.betaNode);
      await stepOn(view.betaNode, 40);
      expect(preview()).toHaveTextContent("Alpha element");
      expect(preview()).not.toHaveTextContent("Beta element");
      await settle(HOVER_INTENT.velocityWindowMs + HOVER_PREVIEW_WINDOW_SETTLE_MS);
      expect(preview()).toHaveTextContent("Beta element");
    });

    it("goes after the grace and the fade over the empty canvas, and comes back warm with no delay", async () => {
      const view = await renderElements();
      await openOnAlpha(view);
      fireEvent.mouseLeave(view.alphaNode, { relatedTarget: view.canvas });
      await stepOn(view.canvas);
      await settle(HOVER_INTENT.velocityWindowMs);
      await settle(HOVER_INTENT.leaveGraceMs - 100);
      expect(preview()).toBeInTheDocument();
      await settle(100 + HOVER_INTENT.fadeOutMs + 32);
      expect(preview()).toBeNull();

      // Within the warm window, no second delay.
      await stepOn(view.betaNode);
      fireEvent.mouseEnter(view.betaNode);
      await settle(HOVER_INTENT.velocityWindowMs);
      expect(preview()).toHaveTextContent("Beta element");

      // Past it, the delay is back.
      fireEvent.pointerLeave(view.betaNode);
      await settle(HOVER_INTENT.fadeOutMs + 32 + HOVER_PREVIEW_WARM_WINDOW_MS + 1);
      expect(preview()).toBeNull();
    });

    it("answers no node that moved under a still pointer until the pointer really moves", async () => {
      const view = await renderElements();
      await stepOn(view.canvas);
      await stepOn(view.canvas);
      await settle(GRAPH_HIT_CANVAS_REFRESH_MS + 16);
      commandMocks.getElement.mockClear();
      // force-graph tells a node under the same point: physics brought it.
      fireEvent.mouseEnter(view.alphaNode);
      await settle(HOVER_PREVIEW_COLD_OPEN_DELAY_MS * 2);
      expect(preview()).toBeNull();
      // The same point again is no step either.
      fireEvent.pointerMove(view.alphaNode, { clientX: pointerX, clientY: 10 });
      await settle(HOVER_PREVIEW_COLD_OPEN_DELAY_MS * 2);
      expect(preview()).toBeNull();

      // Its own step answers on that same node, with no new hover report.
      await stepOn(view.alphaNode);
      await settle(HOVER_PREVIEW_COLD_OPEN_DELAY_MS + HOVER_INTENT.velocityWindowMs);
      expect(preview()).toBeInTheDocument();
    });

    it("answers a node told late after the pointer's step: the library's hit canvas lags the graph", async () => {
      const view = await renderElements();
      await stepOn(view.canvas);
      await stepOn(view.canvas);
      await settle(GRAPH_HIT_CANVAS_REFRESH_MS - 100);
      fireEvent.mouseEnter(view.alphaNode);
      await settle(HOVER_PREVIEW_COLD_OPEN_DELAY_MS + HOVER_INTENT.velocityWindowMs);
      expect(preview()).toBeInTheDocument();
    });

    it("stays silent after the camera moved a node under a still pointer, and keeps a shown window", async () => {
      const view = await renderElements();
      await openOnAlpha(view);
      const window = preview();
      fireEvent.click(screen.getByTestId("graph-zoom"));
      await settle(16);
      // The window goes on following its node.
      expect(preview()).toBe(window);
      // The camera brought another node under the pointer: the same point, no step.
      fireEvent.mouseLeave(view.alphaNode, { relatedTarget: view.canvas });
      fireEvent.pointerMove(view.betaNode, { clientX: pointerX, clientY: 10 });
      fireEvent.mouseEnter(view.betaNode);
      await settle(HOVER_PREVIEW_WINDOW_SETTLE_MS);
      expect(preview()).toHaveTextContent("Alpha element");
      expect(preview()).not.toHaveTextContent("Beta element");

      // Its own step answers once the camera's quiet is over.
      await stepOn(view.betaNode);
      await settle(HOVER_INTENT.scrollSettleMs + HOVER_INTENT.velocityWindowMs);
      await settle(HOVER_PREVIEW_WINDOW_SETTLE_MS);
      expect(preview()).toHaveTextContent("Beta element");
    });

    it("follows its node every frame, by coordinates, with no layout read", async () => {
      const view = await renderElements();
      await openOnAlpha(view);
      await settle(HOVER_PREVIEW_WINDOW_SETTLE_MS + 32);
      const window = preview() as HTMLElement;
      const top = Number.parseFloat(window.style.top);
      const left = Number.parseFloat(window.style.left);
      const node = graphDataSpy.current!.nodes[0] as { x: number; y: number };
      const reads = vi.spyOn(Element.prototype, "getBoundingClientRect");
      node.x += 30;
      node.y += 12;
      await settle(16);
      expect(window.style.transform).toBe("translate(30px, 12px)");
      expect(window.style.willChange).toContain("transform");
      node.x += 5;
      await settle(16);
      expect(window.style.transform).toBe("translate(35px, 12px)");
      expect(reads).not.toHaveBeenCalled();
      reads.mockRestore();
      await settle(HOVER_PREVIEW_WINDOW_SETTLE_MS + 32);
      expect(window.style.transform).toBe("");
      expect(window.style.willChange).toBe("");
      expect(Number.parseFloat(window.style.top)).toBe(top + 12);
      expect(Number.parseFloat(window.style.left)).toBe(left + 35);
    });
  });

  it("reheats the force simulation when hover preview freeze is released", async () => {
    const element = makeElement();
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot({
      id: "element:alpha-element",
      kind: "element",
      label: "Alpha element",
      slug: element.slug,
      collection_ref: null,
      element_kind: "article",
      frontmatter_type: "article",
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    }));

    const { rerenderGraph } = renderGraph({
      loadedElements: [element],
      hoverPreviewFrozen: true,
    });

    await screen.findByRole("button", { name: "Alpha element" });
    await waitFor(() => {
      expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled();
    });
    graphMethodMocks.d3ReheatSimulation.mockClear();

    rerenderGraph({
      loadedElements: [element],
      hoverPreviewFrozen: false,
    });

    await waitFor(() => {
      expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalledTimes(1);
    });
  });

  it("closes a frozen element hover preview when the menu closes away from the node", async () => {
    const element = makeElement();
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot({
      id: "element:alpha-element",
      kind: "element",
      label: "Alpha element",
      slug: element.slug,
      collection_ref: null,
      element_kind: "article",
      frontmatter_type: "article",
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    }));
    commandMocks.getElement.mockResolvedValue(makeIndexedElement(element));

    const { rerenderGraph } = await renderGraphOnFakeClock({ loadedElements: [element] });
    const nodeButton = screen.getByRole("button", { name: "Alpha element" });

    hoverNode(nodeButton);
    await settle();
    expect(preview()).toBeInTheDocument();

    rerenderGraph({ loadedElements: [element], hoverPreviewFrozen: true });
    fireEvent.mouseLeave(nodeButton);
    fireEvent.pointerMove(window, { clientX: 500, clientY: 500 });
    expect(preview()).toBeInTheDocument();

    rerenderGraph({ loadedElements: [element], hoverPreviewFrozen: false });
    await settle();

    expect(preview()).not.toBeInTheDocument();
  });

  it("renders the force graph only with the measured viewport size", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot({
      id: "collection:design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    }));

    renderGraph();

    const graph = await screen.findByTestId("force-graph");
    expect(graph).toHaveAttribute("data-width", "1234");
    expect(graph).toHaveAttribute("data-height", "777");
    expect(screen.queryByText(/nodes ·/)).not.toBeInTheDocument();
  });

  it("fits only after the configured simulation ticks instead of the pre-layout frame", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    expect(graphMethodMocks.zoomToFit).not.toHaveBeenCalled();

    const tick = screen.getByTestId("graph-engine-tick");
    for (let index = 0; index < 17; index += 1) fireEvent.click(tick);
    expect(graphMethodMocks.centerAt).not.toHaveBeenCalled();
    fireEvent.click(tick);

    // The whole graph (the mock's box is 200 by 100) is fitted once.
    expect(graphMethodMocks.centerAt).toHaveBeenCalledTimes(1);
    expect(graphMethodMocks.centerAt).toHaveBeenCalledWith(100, 50, 0);
    expect(graphMethodMocks.zoom).toHaveBeenCalledTimes(1);
  });

  it("keeps collection node left click as graph navigation", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot({
      id: "collection:design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    }));
    commandMocks.getElement.mockResolvedValue(null);

    const { onNavigateCollection } = renderGraph();

    fireEvent.click(await screen.findByRole("button", { name: "Design" }));

    expect(onNavigateCollection).toHaveBeenCalledWith("Design");
    expect(commandMocks.getElement).not.toHaveBeenCalled();
  });

  it("requests the library projection with the complete default option contract", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );

    renderGraph();

    await screen.findByRole("button", { name: "Alpha element" });
    expect(commandMocks.listGraphSnapshot).toHaveBeenCalledWith(
      {
        kind: "library",
        collection_ref: null,
      },
      {
        include_wikilinks: true,
        include_related_notes: true,
        materialize_large_library: false,
      },
    );
  });

  it("draws the opened collection exactly as hover draws it, with no outline of its own", async () => {
    const element = graphElementNode("alpha-element", "Alpha element");
    const collection: GraphNode = {
      id: "collection:Design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    };
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([element, collection]));

    const { rerenderGraph } = await renderGraphOnFakeClock();
    const pill = () => graphDataSpy.current?.nodes.find(
      (node) => node.id === "collection:Design",
    ) as MockGraphNode;

    const resting = paintPill(pill());
    hoverNode(screen.getByRole("button", { name: "Design" }));
    const hovered = paintPill(pill());
    expect(hovered.stroke).not.toBe(resting.stroke);

    fireEvent.mouseOut(screen.getByRole("button", { name: "Design" }));
    rerenderGraph({ currentCollection: "Design" });
    await settle();
    const opened = paintPill(pill());
    expect(opened.stroke).toBe(hovered.stroke);
    expect(opened.text).toBe(hovered.text);
    // A heavier line was the invented third look; the opened pill wears the
    // hover outline at hover weight.
    expect(opened.lineWidth).toBe(hovered.lineWidth);
  });

  it("recomputes zoom on every navigation instead of inheriting the previous screen's", async () => {
    const collection = (ref: string) => graphCollectionNode(ref);
    // The mock lays nodes out at 40px intervals, so a bigger collection has a
    // genuinely wider extent — the thing the zoom is supposed to answer to.
    const small = [graphElementNode("a-element", "An element"), collection("Small")];
    const large = [
      ...Array.from({ length: 60 }, (_, index) => graphElementNode(`c${index}`, `Element ${index}`)),
      collection("Small"),
      collection("Large"),
    ];

    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes(small));
    const { rerenderGraph } = renderGraph();
    await screen.findByRole("button", { name: "An element" });
    const tick = screen.getByTestId("graph-engine-tick");
    fireEvent.click(tick);

    rerenderGraph({ currentCollection: "Small" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    for (let index = 0; index < 20; index += 1) fireEvent.click(tick);
    const smallZoom = graphMethodMocks.zoom.mock.calls.at(-1)?.[0] as number;
    expect(smallZoom).toBeGreaterThan(0);

    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes(large));
    graphMethodMocks.zoom.mockReset();
    graphMethodMocks.d3ReheatSimulation.mockReset();
    rerenderGraph({ currentCollection: "Large" });
    await screen.findByRole("button", { name: "Element 59" });
    // The forces are installed inside an animation frame, and the camera plan
    // with them; ticking before that lands would measure the previous plan.
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    for (let index = 0; index < 20; index += 1) fireEvent.click(tick);

    const largeZoom = graphMethodMocks.zoom.mock.calls.at(-1)?.[0] as number;
    expect(largeZoom).toBeGreaterThan(0);
    // Wider content, smaller scale. Equal values would mean the camera kept
    // whatever the previous collection left behind.
    expect(largeZoom).toBeLessThan(smallZoom);
  });

  /// Width of the square an element paints, read from the path it traces. The element
  /// is drawn as a rounded rectangle now, so there is no `rect` call to watch.
  function drawnElementSize(zoom = 1): number {
    let minX = Infinity;
    let maxX = -Infinity;
    const seeX = (x: number) => {
      if (!Number.isFinite(x)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    };
    const context = {
      globalAlpha: 1, filter: "none", fillStyle: "", strokeStyle: "", lineWidth: 1,
      font: "", textAlign: "start", textBaseline: "alphabetic",
      save() {}, restore() {}, beginPath() {}, closePath() {}, clip() {},
      translate() {}, scale() {}, setLineDash() {}, fill() {}, stroke() {},
      fillText() {}, drawImage() {},
      measureText: () => ({ width: 40 }),
      moveTo: (x: number) => seeX(x),
      lineTo: (x: number) => seeX(x),
      arcTo: (x1: number, _y1: number, x2: number) => { seeX(x1); seeX(x2); },
      arc: (x: number) => seeX(x),
      rect: (x: number, _y: number, w: number) => { seeX(x); seeX(x + w); },
      fillRect: (x: number, _y: number, w: number) => { seeX(x); seeX(x + w); },
      strokeRect: (x: number, _y: number, w: number) => { seeX(x); seeX(x + w); },
    };
    const node = graphDataSpy.current?.nodes.find((n) => n.kind === "element");
    paintSpy.current?.(node as never, context as never, zoom);
    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return 0;
    return (maxX - minX) * zoom;
  }

  it("thickens the simulation while a node is under the hand", async () => {
    // Damping is what stops the layout swinging around a dragged element: at rest
    // a node keeps 64% of its speed per tick and overshoots, under the hand it
    // keeps 30% and settles.
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    // The canvas mounts before the snapshot, and only a node can be dragged.
    await screen.findByRole("button", { name: "Alpha element" });
    const atRest = screen.getByTestId("force-graph").getAttribute("data-velocity-decay");

    fireEvent.click(screen.getByTestId("graph-node-drag"));
    const dragging = screen.getByTestId("force-graph").getAttribute("data-velocity-decay");
    expect(Number(dragging)).toBeGreaterThan(Number(atRest));

    fireEvent.click(screen.getByTestId("graph-node-drag-end"));
    expect(screen.getByTestId("force-graph").getAttribute("data-velocity-decay")).toBe(atRest);
  });

  it("marks the view as panning only once the pointer actually moves", async () => {
    // macOS shows a closed hand while a view is dragged — Preview and Maps
    // both do — and the library marks the canvas only for node drags. Marking
    // on press rather than on movement would flash the cursor on every click.
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    const { container } = renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    const view = container.querySelector("[data-graph-view]") as HTMLElement;

    // Moving the pointer without holding anything is not panning.
    fireEvent.pointerMove(window);
    expect(view.hasAttribute("data-graph-panning")).toBe(false);

    fireEvent.pointerDown(view);
    expect(view.hasAttribute("data-graph-panning")).toBe(false);

    fireEvent.pointerMove(window);
    expect(view.hasAttribute("data-graph-panning")).toBe(true);

    fireEvent.pointerUp(window);
    expect(view.hasAttribute("data-graph-panning")).toBe(false);
  });

  it("revives the simulation only when it has actually stopped", async () => {
    // Reviving costs a full alpha of 1 — the same jolt as a first layout. While
    // the engine is still running the library's own alpha target already
    // carries the neighbours, and the jolt on top of it is what made the graph
    // thrash under the hand.
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    graphMethodMocks.d3ReheatSimulation.mockReset();

    // Engine running: dragging must not add anything.
    fireEvent.click(screen.getByTestId("graph-engine-tick"));
    fireEvent.click(screen.getByTestId("graph-node-drag"));
    expect(graphMethodMocks.d3ReheatSimulation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("graph-node-drag-end"));

    // Engine stopped: now it needs reviving, once.
    fireEvent.click(screen.getByTestId("graph-engine-stop"));
    fireEvent.click(screen.getByTestId("graph-node-drag"));
    fireEvent.click(screen.getByTestId("graph-node-drag"));
    expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalledTimes(1);
  });

  it("reheats once per drag, not on every movement", async () => {
    // The library already holds the engine at a low alpha target for the
    // length of a drag. Reheating on each mouse move put full energy into the
    // graph on every one of them, and the whole layout thrashed.
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    graphMethodMocks.d3ReheatSimulation.mockReset();
    fireEvent.click(screen.getByTestId("graph-engine-stop"));

    const drag = screen.getByTestId("graph-node-drag");
    fireEvent.click(drag);
    fireEvent.click(drag);
    fireEvent.click(drag);

    expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalledTimes(1);

    // A new drag revives it again only if it stopped again in between.
    fireEvent.click(screen.getByTestId("graph-node-drag-end"));
    fireEvent.click(screen.getByTestId("graph-engine-stop"));
    fireEvent.click(drag);
    expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalledTimes(2);
  });

  it("holds the element size still while a node is being dragged", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });

    fireEvent.click(screen.getByTestId("graph-node-drag"));
    const duringDrag = drawnElementSize();
    // Dragging reheats the simulation and the engine stops between mouse
    // moves; each stop used to resize every element on screen.
    fireEvent.click(screen.getByTestId("graph-engine-stop"));
    fireEvent.click(screen.getByTestId("graph-render-frame"));

    expect(drawnElementSize()).toBe(duringDrag);
  });

  it("sizes an element from the zoom alone, and from nothing else", async () => {
    // An element has a size in graph coordinates; the camera scales it. Nothing
    // about the layout enters — which is why opening a collection, a settling
    // simulation and a dragged node can no longer resize anything. Three
    // earlier models computed this from the graph and every defect of the last
    // three days lived in the machinery that kept them stable.
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes(
      Array.from({ length: 6 }, (_, index) => graphElementNode(`c${index}`, `Element ${index}`)),
    ));
    const { rerenderGraph } = renderGraph();
    await screen.findByRole("button", { name: "Element 5" });

    const atOpen = drawnElementSize(1);

    // Everything that used to move the size: ticks, an engine stop, a drag,
    // and a different collection entirely.
    const tick = screen.getByTestId("graph-engine-tick");
    for (let index = 0; index < 30; index += 1) fireEvent.click(tick);
    fireEvent.click(screen.getByTestId("graph-engine-stop"));
    fireEvent.click(screen.getByTestId("graph-node-drag"));
    fireEvent.click(screen.getByTestId("graph-node-drag-end"));
    expect(drawnElementSize(1)).toBe(atOpen);

    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes(
      Array.from({ length: 30 }, (_, index) => graphElementNode(`d${index}`, `Other ${index}`)),
    ));
    rerenderGraph({ currentCollection: "Design" });
    await screen.findByRole("button", { name: "Other 29" });

    expect(drawnElementSize(1)).toBe(atOpen);
    // And it does follow the zoom, proportionally — measured below the
    // ceiling, where the proportion is the only thing acting.
    expect(drawnElementSize(2) / atOpen).toBeCloseTo(2, 5);
  });

  it("holds the element size still while a node is being dragged", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });

    fireEvent.click(screen.getByTestId("graph-node-drag"));
    const duringDrag = drawnElementSize();
    // Dragging reheats the simulation and the engine stops between mouse
    // moves; each stop used to resize every element on screen.
    fireEvent.click(screen.getByTestId("graph-engine-stop"));
    fireEvent.click(screen.getByTestId("graph-render-frame"));

    expect(drawnElementSize()).toBe(duringDrag);
  });

  it("draws an element at the size the one source decides, never the bare constant", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });

    // Sizing lives in `graphNodeScreenSize` and is unit-tested there; what this
    // guards is that painting asks it rather than reaching for the constant,
    // which is how the hit area and the drawn square used to drift apart.
    const painted = drawnElementSize();
    expect(painted).toBeGreaterThanOrEqual(32);
    expect(painted).toBeLessThanOrEqual(100);
  });

  it("lights an element's frame on hover, in the same highlight the pills use", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    // Hovering an element also schedules its preview, which asks for the element.
    commandMocks.getElement.mockResolvedValue(null);
    await renderGraphOnFakeClock();
    const node = screen.getByRole("button", { name: "Alpha element" });

    const strokes = (): string[] => {
      const drawn: string[] = [];
      const context = {
        globalAlpha: 1, filter: "none", fillStyle: "", strokeStyle: "", lineWidth: 1,
        font: "", textAlign: "start", textBaseline: "alphabetic",
        save() {}, restore() {}, beginPath() {}, closePath() {}, clip() {},
        translate() {}, scale() {}, setLineDash() {}, fill() {}, fillText() {},
        moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, rect() {},
        fillRect() {}, strokeRect() {}, drawImage() {},
        measureText: () => ({ width: 40 }),
        stroke() { drawn.push(String(this.strokeStyle)); },
      };
      const node = graphDataSpy.current?.nodes.find((n) => n.id === "element:alpha-element");
      paintSpy.current?.(node as never, context as never, 1);
      return drawn;
    };

    // No picture is loaded here: the element stands on the chrome with the
    // line for a frame (09.10.2026), and the pointer lights that frame.
    const rest = strokes();
    expect(rest).toHaveLength(1);
    hoverNode(node);
    const hovered = strokes();
    expect(hovered).toHaveLength(1);
    expect(hovered[0]).not.toBe(rest[0]);
  });

  it("dims all but the attended collection, its elements and its membership lines, by the hover intent engine; an element dims nothing (16.10.2026)", async () => {
    // SPEC_GRAPH_VIEW.md, «Приглушение при наведении на коллекцию». The theme
    // probe resolves the line as a browser would: jsdom leaves `var()` as it is.
    const realComputedStyle = window.getComputedStyle.bind(window);
    const computedStyle = vi.spyOn(window, "getComputedStyle").mockImplementation((node, pseudo) => {
      const style = realComputedStyle(node, pseudo);
      return new Proxy(style, {
        get: (target, property) => (property === "borderTopColor"
          ? "oklch(0.9394 0 0)"
          : Reflect.get(target, property, target)),
      });
    });
    const collection = (name: string) => graphCollectionNode(name, 2);
    const membership = (name: string, slug: string): GraphLink => ({
      id: `membership:${name}:${slug}`,
      kind: "collection_membership",
      source: `collection:${name}`,
      target: `element:${slug}`,
      directed: false,
      count: 1,
      target_ref: null,
    });
    const links: GraphLink[] = [
      membership("Design", "a"),
      membership("Design", "b"),
      membership("Research", "c"),
      membership("Research", "a"),
      {
        id: "wikilink:a:b",
        kind: "wikilink",
        source: "element:a",
        target: "element:b",
        directed: true,
        count: 1,
        target_ref: "b",
      },
    ];
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes(
      [
        graphElementNode("a", "Element A"),
        graphElementNode("b", "Element B"),
        graphElementNode("c", "Element C"),
        collection("Design"),
        collection("Research"),
      ],
      { links, visible_links: links.length, total_links: links.length },
    ));
    commandMocks.getElement.mockResolvedValue(null);
    try {
      await renderGraphOnFakeClock();

      // The alpha a node's own paint ends at; the canvas underlay of a dimmed
      // node is painted before it, at full alpha.
      const alphaOf = (id: string): number => {
        let alpha = 1;
        const stack: number[] = [];
        const context = {
          globalAlpha: 1, filter: "none", fillStyle: "", strokeStyle: "", lineWidth: 1,
          font: "", textAlign: "start", textBaseline: "alphabetic",
          save() { stack.push(this.globalAlpha); },
          restore() { this.globalAlpha = stack.pop() ?? 1; },
          beginPath() {}, closePath() {}, clip() {}, translate() {}, scale() {},
          setLineDash() {}, fill() {}, fillText() {}, moveTo() {}, lineTo() {},
          arcTo() {}, arc() {}, rect() {}, fillRect() {}, strokeRect() {}, drawImage() {},
          measureText: () => ({ width: 40 }),
          stroke() { alpha = this.globalAlpha; },
        };
        const node = graphDataSpy.current?.nodes.find((candidate) => candidate.id === id);
        paintSpy.current?.(node as never, context as never, 1);
        return alpha;
      };
      const ids = ["collection:Design", "collection:Research", "element:a", "element:b", "element:c"];
      const canvas = () => screen.getByTestId("force-graph");
      const node = (name: string) => screen.getByRole("button", { name });
      // Off a node onto the empty canvas, which unhovers it.
      const leaveForCanvas = (name: string) => fireEvent.mouseLeave(node(name), { relatedTarget: canvas() });
      const alphas = () => Object.fromEntries(ids.map((id) => [id, alphaOf(id)]));
      const colorOf = (id: string) => linkColorSpy.current?.(links.find((link) => link.id === id)!);
      const lit = colorOf("membership:Design:a");
      // The layout's first reheat waits for a frame: let it pass before the
      // count that dimming must leave alone.
      await settle(16);
      const reheats = graphMethodMocks.d3ReheatSimulation.mock.calls.length;
      const atRest = alphas();
      expect(Object.values(atRest).every((alpha) => alpha === 1)).toBe(true);

      // The pointer moves along y = 10 over the graph, one step a frame.
      let pointerX = 0;
      // A hover report in the frames after a step of the pointer's own.
      const stepOnto = (name: string) => {
        pointerX += 1;
        fireEvent.pointerMove(canvas(), { clientX: pointerX, clientY: 10 });
        fireEvent.mouseEnter(node(name));
      };
      const step = async (dx: number) => {
        await settle(16);
        pointerX += dx;
        fireEvent.pointerMove(canvas(), { clientX: pointerX, clientY: 10 });
      };

      // The dimming answers the shared hover intent engine, not the raw hover
      // (SPEC_ELEMENT_STATES.md, С7; SPEC_GRAPH_VIEW.md, «Hover»).
      // A sweep straight across Design dims nothing, on the way or after.
      stepOnto("Design");
      for (let elapsed = 0; elapsed < HOVER_INTENT.dwellMs * 2; elapsed += 16) {
        await step(40);
        expect(alphas()).toEqual(atRest);
      }
      leaveForCanvas("Design");
      for (let elapsed = 0; elapsed < HOVER_INTENT.dwellMs; elapsed += 16) await step(40);
      await settle(HOVER_INTENT.warmMs * 2);
      expect(alphas()).toEqual(atRest);

      // A pointer resting on Design dims the rest after the engine's dwell,
      // not before.
      stepOnto("Design");
      await settle(HOVER_INTENT.dwellMs - 20);
      expect(alphas()).toEqual(atRest);
      await settle(40);
      const dimmed = alphas();
      expect(dimmed["collection:Design"]).toBe(1);
      expect(dimmed["element:a"]).toBe(1);
      expect(dimmed["element:b"]).toBe(1);
      // Collections never dim (16.10.2026).
      expect(dimmed["collection:Research"]).toBe(1);
      expect(dimmed["element:c"]).toBe(GRAPH_CONTEXT_OPACITY);
      expect(colorOf("membership:Design:a")).toBe(lit);
      expect(colorOf("membership:Design:b")).toBe(lit);
      // Strict: neither the wikilink between two of its elements nor a member's
      // line to another collection belongs to the hovered collection.
      expect(colorOf("wikilink:a:b")).not.toBe(lit);
      expect(colorOf("membership:Research:a")).not.toBe(lit);
      expect(colorOf("membership:Research:c")).toBe(colorOf("wikilink:a:b"));
      // Dimming is paint only: the layout is not woken.
      expect(graphMethodMocks.d3ReheatSimulation.mock.calls.length).toBe(reheats);

      // Once Design has answered, its neighbour Research takes over at once,
      // and so does Design again.
      leaveForCanvas("Design");
      stepOnto("Research");
      await settle(0);
      expect(alphaOf("collection:Research")).toBe(1);
      expect(alphaOf("element:c")).toBe(1);
      expect(alphaOf("element:b")).toBe(GRAPH_CONTEXT_OPACITY);
      expect(alphaOf("collection:Design")).toBe(1);
      leaveForCanvas("Research");
      stepOnto("Design");
      await settle(0);
      expect(alphas()).toEqual(dimmed);

      // A dragged node answers nothing: the dimming clears at once and
      // comes back after the dwell once the node is dropped (С7.8).
      fireEvent.click(screen.getByTestId("graph-node-drag"));
      await settle(0);
      expect(alphas()).toEqual(atRest);
      fireEvent.click(screen.getByTestId("graph-node-drag-end"));
      await settle(HOVER_INTENT.dwellMs + 20);
      expect(alphas()).toEqual(dimmed);

      // Leaving for the empty canvas clears it after the leave grace.
      leaveForCanvas("Design");
      await settle(HOVER_INTENT.leaveGraceMs - 20);
      expect(alphas()).toEqual(dimmed);
      await settle(40);
      expect(alphas()).toEqual(atRest);
      expect(colorOf("wikilink:a:b")).toBe(lit);

      // A selected element outside the hovered part dims like any other node.
      fireEvent.click(node("Element C"));
      stepOnto("Design");
      await settle(HOVER_INTENT.dwellMs + 20);
      expect(alphaOf("element:c")).toBe(GRAPH_CONTEXT_OPACITY);
      leaveForCanvas("Design");
      await settle(HOVER_INTENT.leaveGraceMs + 20);

      // An element dims nothing, however long the pointer rests on it.
      stepOnto("Element A");
      await settle(HOVER_INTENT.dwellMs * 2);
      expect(alphas()).toEqual(atRest);
      expect(colorOf("wikilink:a:b")).toBe(lit);
      expect(colorOf("membership:Research:c")).toBe(lit);
    } finally {
      computedStyle.mockRestore();
    }
  });

  it("draws no text under an element, selected or not", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    const button = await screen.findByRole("button", { name: "Alpha element" });
    fireEvent.click(button);

    const texts: string[] = [];
    const context = {
      globalAlpha: 1, filter: "none", fillStyle: "", strokeStyle: "", lineWidth: 1,
      font: "", textAlign: "start", textBaseline: "alphabetic",
      save() {}, restore() {}, beginPath() {}, rect() {}, moveTo() {}, lineTo() {},
      arcTo() {}, arc() {}, closePath() {}, clip() {}, translate() {}, scale() {},
      drawImage() {}, fillRect() {}, strokeRect() {}, setLineDash() {}, fill() {}, stroke() {},
      measureText: () => ({ width: 40 }),
      fillText: (value: string) => { texts.push(value); },
    };
    const node = graphDataSpy.current?.nodes.find((n) => n.id === "element:alpha-element");
    paintSpy.current?.(node as never, context as never, 1);

    // The selection outline says which node is selected; a caption repeated it a
    // second time, in text squeezed to 180px until it was unreadable.
    expect(texts).toEqual([]);
  });

  it("hands the canvas the same nodes when an identical snapshot arrives", async () => {
    // Regaining window focus refreshes the vault and the graph receives an
    // equal snapshot as a fresh object. The canvas restarts its simulation
    // whenever the node array changes identity, which is the twitch the user
    // saw on every switch back to the window.
    const element = graphElementNode("alpha-element", "Alpha element");
    commandMocks.listGraphSnapshot.mockImplementation(async () =>
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")));

    renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    const before = graphDataSpy.current?.nodes;

    // A refresh identical in content, exactly what a focus change produces.
    window.dispatchEvent(new Event("vault-refreshed"));
    await waitFor(() => expect(commandMocks.listGraphSnapshot).toHaveBeenCalledTimes(2));

    expect(graphDataSpy.current?.nodes).toBe(before);
    void element;
  });

  it("aims the centring force at the pinned collection, not at the origin", async () => {
    const element = graphElementNode("alpha-element", "Alpha element");
    const collection: GraphNode = {
      id: "collection:Design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    };
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([element, collection]));

    const { rerenderGraph } = renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    const tick = screen.getByTestId("graph-engine-tick");
    fireEvent.click(tick);
    const resting = graphDataSpy.current?.nodes.find((node) => node.id === "collection:Design");
    const restingX = resting?.x as number;
    const restingY = resting?.y as number;
    expect(restingX).not.toBe(0);

    rerenderGraph({ currentCollection: "Design" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    fireEvent.click(tick);

    // Anchored in one place and pulled toward another, the free nodes drift in
    // that direction for as long as the simulation runs.
    await waitFor(() => {
      expect(centerAimSpy.current.x).toBe(restingX);
      expect(centerAimSpy.current.y).toBe(restingY);
    });
  });

  it("keeps the centring force on the pinned collection after the hand moves it (25.11.2026)", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshotFromNodes([graphCollectionNode("Design"), graphCollectionNode("Lettering")]),
    );
    renderGraph({ currentCollection: "Design" });
    await screen.findByRole("button", { name: "Lettering" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    const tick = screen.getByTestId("graph-engine-tick");
    fireEvent.click(tick);
    const focus = graphDataSpy.current?.nodes.find((node) => node.id === "collection:Design");
    expect(focus?.fx).toBeDefined();

    // force-graph moves a pinned node under the hand and leaves it pinned
    // where it was let go.
    Object.assign(focus!, { x: 640, y: -210, fx: 640, fy: -210 });
    fireEvent.click(screen.getByTestId("graph-node-drag"));
    fireEvent.click(tick);
    fireEvent.click(screen.getByTestId("graph-node-drag-end"));
    fireEvent.click(tick);

    expect(centerAimSpy.current).toEqual({ x: 640, y: -210 });
  });

  it("pins the opened collection where it already stands and never teleports it", async () => {
    const element = graphElementNode("alpha-element", "Alpha element");
    const collection: GraphNode = {
      id: "collection:Design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    };
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([element, collection]));

    const { rerenderGraph } = renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    // One tick is what gives the nodes their resting places; without it there
    // is nothing to pin to, and the old code invented the origin instead.
    fireEvent.click(screen.getByTestId("graph-engine-tick"));

    const resting = graphDataSpy.current?.nodes.find((node) => node.id === "collection:Design");
    const restingX = resting?.x as number;
    const restingY = resting?.y as number;
    expect(Number.isFinite(restingX)).toBe(true);

    rerenderGraph({ currentCollection: "Design" });
    await waitFor(() => {
      const focused = graphDataSpy.current?.nodes.find((node) => node.id === "collection:Design");
      expect(focused?.fx).toBe(restingX);
      expect(focused?.fy).toBe(restingY);
    });
  });

  it("moves the camera once to the opened collection instead of refitting the graph", async () => {
    const element = graphElementNode("alpha-element", "Alpha element");
    const collection: GraphNode = {
      id: "collection:Design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    };
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([element, collection]));

    const { rerenderGraph } = renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    const tick = screen.getByTestId("graph-engine-tick");
    fireEvent.click(tick);
    const resting = graphDataSpy.current?.nodes.find((node) => node.id === "collection:Design");
    const restingX = resting?.x as number;
    const restingY = resting?.y as number;

    graphMethodMocks.zoomToFit.mockReset();
    graphMethodMocks.centerAt.mockReset();
    rerenderGraph({ currentCollection: "Design" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());

    for (let index = 0; index < 25; index += 1) fireEvent.click(tick);

    expect(graphMethodMocks.centerAt).toHaveBeenCalledWith(restingX, restingY, 0);
    expect(graphMethodMocks.centerAt).toHaveBeenCalledTimes(1);
    // Two cameras on one navigation is what made the graph look like it flew
    // apart: the fit rescaled the view while the glide was still running.
    expect(graphMethodMocks.zoomToFit).not.toHaveBeenCalled();
  });

  it("derives current-route scope from the active collection without a mode switch", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph({ currentCollection: "Design" });

    await waitFor(() => {
      expect(commandMocks.listGraphSnapshot).toHaveBeenCalledWith(
        {
          kind: "current_route",
          collection_ref: "Design",
        },
        expect.any(Object),
      );
    });
  });

  it("renders no graph-local search, scope selector, settings trigger or Unresolved option", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });

    expect(screen.queryByRole("searchbox", { name: "Search graph" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Graph filters" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Route" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Library" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ego" })).not.toBeInTheDocument();
    expect(screen.queryByText("Unresolved")).not.toBeInTheDocument();
  });

  it("reloads the projection when the settings owner passes new graph preferences", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    const { rerenderGraph } = renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });

    rerenderGraph({
      graphPreferences: {
        include_wikilinks: false,
        include_related_notes: true,
      },
    });

    await waitFor(() => {
      expect(commandMocks.listGraphSnapshot).toHaveBeenLastCalledWith(
        expect.any(Object),
        expect.objectContaining({ include_wikilinks: false }),
      );
    });
  });

  it("always asks for collections, whatever an older preference object still holds (Панель графа)", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    // Saved before 11.10.2026, when collections had a switch.
    const legacy = { include_collections: false, include_wikilinks: true, include_related_notes: true };

    renderGraph({ graphPreferences: legacy });
    await screen.findByRole("button", { name: "Alpha element" });

    const options = commandMocks.listGraphSnapshot.mock.lastCall?.[1];
    expect(options).toEqual({
      include_wikilinks: true,
      include_related_notes: true,
      materialize_large_library: false,
    });
    expect(options).not.toHaveProperty("include_collections");
  });

  it("asks for the graph again as soon as a switch in the Display panel changes (Панель графа)", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(
      makeSnapshot(graphElementNode("alpha-element", "Alpha element")),
    );
    // How App wires them: the page's preferences go straight into the graph.
    function GraphWithPanel() {
      const graphPreferences = useGraphPreferences();
      return (
        <>
          <GraphDisplayMenu />
          <GraphView
            vaultPath="/vault"
            loadedElements={[]}
            thumbVersions={new Map()}
            graphPreferences={graphPreferences}
            onOpenElement={vi.fn()}
            onOpenElementMenu={vi.fn()}
            onNavigateCollection={vi.fn()}
            onRenameCollection={vi.fn()}
            onDeleteCollection={vi.fn()}
          />
        </>
      );
    }
    try {
      render(<GraphWithPanel />);
      await screen.findByRole("button", { name: "Alpha element" });
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Display options" }));

      await user.click(screen.getByRole("menuitemcheckbox", { name: "Wikilinks" }));
      await waitFor(() => {
        expect(commandMocks.listGraphSnapshot).toHaveBeenLastCalledWith(
          expect.any(Object),
          { include_wikilinks: false, include_related_notes: true, materialize_large_library: false },
        );
      });

      await user.click(screen.getByRole("menuitemcheckbox", { name: "Related notes" }));
      await waitFor(() => {
        expect(commandMocks.listGraphSnapshot).toHaveBeenLastCalledWith(
          expect.any(Object),
          { include_wikilinks: false, include_related_notes: false, materialize_large_library: false },
        );
      });
    } finally {
      localStorage.clear();
      reloadGraphPreferences();
    }
  });

  describe("new lines over the same nodes (Панель графа, ГП4)", () => {
    const design: GraphNode = {
      id: "collection:Design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    };
    const nodes = () => [graphElementNode("alpha-element", "Alpha element"), graphElementNode("beta-element", "Beta element"), design];
    const membership: GraphLink = {
      id: "collection_membership|collection:Design|element:alpha-element",
      kind: "collection_membership",
      source: "collection:Design",
      target: "element:alpha-element",
      directed: false,
      count: 1,
      target_ref: "Design",
    };
    const wikilink = (source: string, target: string): GraphLink => ({
      id: `wikilink|element:${source}|element:${target}`,
      kind: "wikilink",
      source: `element:${source}`,
      target: `element:${target}`,
      directed: true,
      count: 1,
      target_ref: target,
    });
    const snapshotWith = (links: GraphLink[]) => makeSnapshotFromNodes(
      nodes(),
      { links, visible_links: links.length, total_links: links.length },
    );
    const lines = () => (graphDataSpy.current as unknown as { links: GraphLink[] }).links.map((link) => link.id);
    const positions = () => Object.fromEntries(
      (graphDataSpy.current?.nodes ?? []).map((node) => [node.id, [node.x, node.y]]),
    );
    const ticks = (count: number) => {
      const tick = screen.getByTestId("graph-engine-tick");
      for (let index = 0; index < count; index += 1) fireEvent.click(tick);
    };

    it("switching a kind off takes its lines away and leaves the layout and the camera where they are", async () => {
      commandMocks.listGraphSnapshot.mockImplementation(async (_scope, options) => snapshotWith(
        options.include_wikilinks ? [membership, wikilink("alpha-element", "beta-element")] : [membership],
      ));
      const { rerenderGraph } = renderGraph();
      await screen.findByRole("button", { name: "Alpha element" });
      await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
      // The first layout spends its camera plan and comes to rest.
      ticks(25);
      fireEvent.click(screen.getByTestId("graph-engine-stop"));
      const atRest = positions();
      graphMethodMocks.d3ReheatSimulation.mockClear();
      graphMethodMocks.centerAt.mockClear();
      graphMethodMocks.zoom.mockClear();

      rerenderGraph({ graphPreferences: { include_wikilinks: false, include_related_notes: true } });
      await waitFor(() => expect(lines()).toEqual([membership.id]));
      // The canvas reheats on new data by itself; it is told to stop before
      // the first tick, and nothing else wakes the simulation.
      expect(screen.getByTestId("force-graph")).toHaveAttribute("data-cooldown-ticks", "0");
      expect(positions()).toEqual(atRest);
      ticks(25);
      expect(graphMethodMocks.d3ReheatSimulation).not.toHaveBeenCalled();
      expect(graphMethodMocks.centerAt).not.toHaveBeenCalled();
      expect(graphMethodMocks.zoom).not.toHaveBeenCalled();

      // Once the engine has stopped, a drag runs the simulation as always.
      fireEvent.click(screen.getByTestId("graph-engine-stop"));
      expect(screen.getByTestId("force-graph")).toHaveAttribute("data-cooldown-ticks", "Infinity");

      rerenderGraph({ graphPreferences: { include_wikilinks: true, include_related_notes: true } });
      await waitFor(() => expect(lines()).toEqual([membership.id, wikilink("alpha-element", "beta-element").id]));
      expect(screen.getByTestId("force-graph")).toHaveAttribute("data-cooldown-ticks", "0");
      expect(graphMethodMocks.d3ReheatSimulation).not.toHaveBeenCalled();
    });

    it("lets a layout still settling run on when new lines arrive", async () => {
      commandMocks.listGraphSnapshot.mockImplementation(async (_scope, options) => snapshotWith(
        options.include_wikilinks ? [membership, wikilink("alpha-element", "beta-element")] : [membership],
      ));
      const { rerenderGraph } = renderGraph();
      await screen.findByRole("button", { name: "Alpha element" });
      ticks(3);

      rerenderGraph({ graphPreferences: { include_wikilinks: false, include_related_notes: true } });
      await waitFor(() => expect(lines()).toEqual([membership.id]));
      expect(screen.getByTestId("force-graph")).toHaveAttribute("data-cooldown-ticks", "Infinity");
    });

    it("hands over the same number of different lines", async () => {
      commandMocks.listGraphSnapshot.mockResolvedValue(snapshotWith([membership, wikilink("alpha-element", "beta-element")]));
      renderGraph();
      await screen.findByRole("button", { name: "Alpha element" });
      await waitFor(() => expect(lines()).toContain(wikilink("alpha-element", "beta-element").id));

      // A note now links the other way round: as many lines, not the same ones.
      commandMocks.listGraphSnapshot.mockResolvedValue(snapshotWith([membership, wikilink("beta-element", "alpha-element")]));
      act(() => {
        window.dispatchEvent(new Event("vault-refreshed"));
      });
      await waitFor(() => expect(lines()).toEqual([membership.id, wikilink("beta-element", "alpha-element").id]));
    });
  });

  it("has no keyboard surface: the graph is pointer-only", async () => {
    // Selection, opening and panning are cursor gestures. A keyboard surface
    // here would promise arrows that the contract deliberately does not offer.
    const alpha = makeElement({ slug: "alpha-element", title: "Alpha element" });
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
      graphElementNode(alpha.slug, "Alpha element", { x: 100, y: 100 }),
    ]));
    renderGraph({ loadedElements: [alpha] });
    await screen.findByRole("button", { name: "Alpha element" });

    expect(document.querySelector("[data-graph-keyboard-surface]")).toBeNull();
    expect(document.querySelector("[aria-label='Graph canvas'][tabindex]")).toBeNull();
  });

  it("offers explicit full materialization only when the backend says it is available", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([], {
      truncated: true,
      truncation_reason: "large_library",
      can_materialize_full: true,
      total_nodes: 2_000,
    }));
    renderGraph();
    const showAll = await screen.findByRole("button", { name: "Show all" });

    fireEvent.click(showAll);

    await waitFor(() => {
      expect(commandMocks.listGraphSnapshot).toHaveBeenLastCalledWith(
        expect.any(Object),
        expect.objectContaining({ materialize_large_library: true }),
      );
    });
  });

  it("centers an externally selected node only after Detail closes and only when offscreen", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot(
      graphElementNode("alpha-element", "Alpha element", { x: 2_000, y: 100 }),
    ));
    const { rerenderGraph } = renderGraph({
      selectedSlug: "alpha-element",
      detailOpen: true,
    });
    await screen.findByRole("button", { name: "Alpha element" });
    expect(graphMethodMocks.centerAt).not.toHaveBeenCalled();

    rerenderGraph({ selectedSlug: "alpha-element", detailOpen: false });

    await waitFor(() => {
      expect(graphMethodMocks.centerAt).toHaveBeenCalledWith(2_000, 100, 0);
    });
  });

  it("keeps the camera still when a gesture lands before the queued centring frame (В5.5)", async () => {
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot(
      graphElementNode("alpha-element", "Alpha element", { x: 2_000, y: 100 }),
    ));
    const { rerenderGraph } = renderGraph({ selectedSlug: "alpha-element", detailOpen: true });
    await screen.findByRole("button", { name: "Alpha element" });

    // Closing Detail queues the centring for the next frame; the person's
    // wheel arrives first and owns the camera from then on.
    rerenderGraph({ selectedSlug: "alpha-element", detailOpen: false });
    fireEvent.wheel(document.querySelector("[data-graph-view]")!);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(graphMethodMocks.centerAt).not.toHaveBeenCalled();
  });

  it("drops a centring that could not run yet once a gesture takes the camera (В5.5)", async () => {
    const graph = createRef<GraphViewHandle>();
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot(
      graphElementNode("alpha-element", "Alpha element", { x: 100, y: 100 }),
    ));
    const { rerenderGraph } = renderGraph({ ref: graph });
    await screen.findByRole("button", { name: "Alpha element" });

    // The node is not in the graph yet, so the request waits.
    act(() => graph.current?.centerOnNode("element:late-element"));
    fireEvent.pointerDown(document.querySelector("[data-graph-view]")!);

    // The node arrives after the gesture: nothing may move the view for it.
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
      graphElementNode("alpha-element", "Alpha element", { x: 100, y: 100 }),
      graphElementNode("late-element", "Late element", { x: 3_000, y: 100 }),
    ]));
    rerenderGraph({
      ref: graph,
      graphPreferences: {
        include_wikilinks: false,
        include_related_notes: true,
      },
    });
    await screen.findByRole("button", { name: "Late element" });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(graphMethodMocks.centerAt).not.toHaveBeenCalledWith(3_000, 100, 0);
  });

  // SPEC_MOTION_LEVELS.md, УД9, Г1, Г3: the Motion setting does not reach the
  // graph. Its camera and its dimming take the same time at every level, and
  // the system's "Reduce motion" lands both at once, as before the setting.
  describe("the Motion setting", () => {
    const dimCollection = (name: string): GraphNode => ({
      id: `collection:${name}`,
      kind: "collection",
      label: name,
      slug: null,
      collection_ref: name,
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    });

    /** The lengths of the glide back to the element as its full page closes. */
    async function cameraGlideMs(): Promise<number[]> {
      commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot(
        graphElementNode("alpha-element", "Alpha element", { x: 2_000, y: 100 }),
      ));
      const { rerenderGraph, unmount } = renderGraph({ selectedSlug: "alpha-element", detailOpen: true });
      await screen.findByRole("button", { name: "Alpha element" });
      motionSpies.cameraMs.length = 0;
      rerenderGraph({ selectedSlug: "alpha-element", detailOpen: false });
      await waitFor(() => expect(motionSpies.cameraMs.length).toBeGreaterThan(0));
      const lengths = [...motionSpies.cameraMs];
      unmount();
      return lengths;
    }

    /** The lengths of the dimming in and out over a hovered collection. */
    async function dimMs(): Promise<number[]> {
      const links: GraphLink[] = [{
        id: "membership:Design:a",
        kind: "collection_membership",
        source: "collection:Design",
        target: "element:a",
        directed: false,
        count: 1,
        target_ref: null,
      }];
      commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes(
        [graphElementNode("a", "Element A"), graphElementNode("b", "Element B"), dimCollection("Design")],
        { links, visible_links: links.length, total_links: links.length },
      ));
      commandMocks.getElement.mockResolvedValue(null);
      const { unmount } = await renderGraphOnFakeClock();
      motionSpies.dimMs.length = 0;
      const canvas = screen.getByTestId("force-graph");
      const design = screen.getByRole("button", { name: "Design" });
      // A pointer that crossed the canvas and rests on Design, as the dimming
      // test above brings it there.
      for (let x = 40; x <= 200; x += 40) {
        await settle(16);
        fireEvent.pointerMove(canvas, { clientX: x, clientY: 10 });
      }
      await settle(HOVER_INTENT.warmMs * 2);
      fireEvent.pointerMove(canvas, { clientX: 201, clientY: 10 });
      fireEvent.mouseEnter(design);
      await settle(HOVER_INTENT.dwellMs + 20);
      fireEvent.mouseLeave(design, { relatedTarget: canvas });
      await settle(HOVER_INTENT.leaveGraceMs + 20);
      const lengths = [...motionSpies.dimMs];
      unmount();
      vi.useRealTimers();
      return lengths;
    }

    it("glides the camera for the same time at every level, and at once under the system's flag", async () => {
      motionMocks.glide = true;
      try {
        const byLevel = [];
        for (const level of MOTION_LEVELS) {
          setMotionLevel(level);
          byLevel.push(await cameraGlideMs());
        }
        expect(byLevel[0]!.some((ms) => ms > 0)).toBe(true);
        expect(byLevel[1]).toEqual(byLevel[0]);
        expect(byLevel[2]).toEqual(byLevel[0]);
      } finally {
        motionMocks.glide = false;
      }
      for (const level of MOTION_LEVELS) {
        setMotionLevel(level);
        const lengths = await cameraGlideMs();
        expect(lengths.length).toBeGreaterThan(0);
        expect(lengths.every((ms) => ms === 0)).toBe(true);
      }
    });

    it("dims over the hover's fades at every level, and at once under the system's flag", async () => {
      motionMocks.glide = true;
      try {
        for (const level of MOTION_LEVELS) {
          setMotionLevel(level);
          expect(await dimMs()).toEqual([HOVER_INTENT.fadeInMs, HOVER_INTENT.fadeOutMs]);
        }
      } finally {
        motionMocks.glide = false;
      }
      for (const level of MOTION_LEVELS) {
        setMotionLevel(level);
        expect(await dimMs()).toEqual([0, 0]);
      }
    });
  });

  it("lets a gesture stop a camera glide where it is (А5.2)", async () => {
    motionMocks.glide = true;
    try {
      commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshot(
        graphElementNode("alpha-element", "Alpha element", { x: 2_000, y: 100 }),
      ));
      const { rerenderGraph } = renderGraph({ selectedSlug: "alpha-element", detailOpen: true });
      await screen.findByRole("button", { name: "Alpha element" });
      rerenderGraph({ selectedSlug: "alpha-element", detailOpen: false });
      await waitFor(() => expect(graphMethodMocks.centerAt).toHaveBeenCalled());

      fireEvent.wheel(document.querySelector("[data-graph-view]")!);
      const calls = graphMethodMocks.centerAt.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 600));

      expect(graphMethodMocks.centerAt.mock.calls.length).toBe(calls);
      expect(graphMethodMocks.centerAt).not.toHaveBeenCalledWith(2_000, 100, 0);
    } finally {
      motionMocks.glide = false;
    }
  });

  it("keeps the camera where a gesture left it when a later snapshot of the same route arrives (Г5.1)", async () => {
    const collection = (ref: string) => graphCollectionNode(ref);
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
      graphElementNode("alpha-element", "Alpha element"),
      collection("Design"),
    ]));
    const { rerenderGraph } = renderGraph({ currentCollection: "Design" });
    await screen.findByRole("button", { name: "Alpha element" });
    // The opened collection arms the glide to its pill; the person's wheel
    // takes the camera before the glide runs.
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    fireEvent.wheel(document.querySelector("[data-graph-view]")!);

    // A clipper save refreshes the vault: the same route, a different layout.
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
      graphElementNode("alpha-element", "Alpha element"),
      graphElementNode("saved-element", "Saved element"),
      collection("Design"),
    ]));
    graphMethodMocks.d3ReheatSimulation.mockReset();
    act(() => {
      window.dispatchEvent(new Event("vault-refreshed"));
    });
    await screen.findByRole("button", { name: "Saved element" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    const tick = screen.getByTestId("graph-engine-tick");
    for (let index = 0; index < 25; index += 1) fireEvent.click(tick);

    expect(graphMethodMocks.centerAt).not.toHaveBeenCalled();
    expect(graphMethodMocks.zoom).not.toHaveBeenCalled();

    // Another route is a new screen: its camera plan runs again.
    graphMethodMocks.d3ReheatSimulation.mockReset();
    rerenderGraph({ currentCollection: undefined });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    for (let index = 0; index < 25; index += 1) fireEvent.click(tick);

    expect(graphMethodMocks.centerAt).toHaveBeenCalledWith(100, 50, 0);
  });

  it("arms the camera again when the person returns to a route they had moved in (Г5.1)", async () => {
    const collection = (ref: string) => graphCollectionNode(ref);
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
      graphElementNode("alpha-element", "Alpha element"),
      collection("Design"),
    ]));
    const { rerenderGraph } = renderGraph();
    await screen.findByRole("button", { name: "Alpha element" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    fireEvent.wheel(document.querySelector("[data-graph-view]")!);

    graphMethodMocks.d3ReheatSimulation.mockReset();
    rerenderGraph({ currentCollection: "Design" });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    graphMethodMocks.d3ReheatSimulation.mockReset();
    graphMethodMocks.centerAt.mockReset();
    rerenderGraph({ currentCollection: undefined });
    await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
    const tick = screen.getByTestId("graph-engine-tick");
    for (let index = 0; index < 25; index += 1) fireEvent.click(tick);

    expect(graphMethodMocks.centerAt).toHaveBeenCalledWith(100, 50, 0);
  });

  // The stuck preview of 16.10.2026 (SPEC_GRAPH_VIEW.md, «Hover»;
  // SPEC_ELEMENT_STATES.md, С7.10). force-graph reads the node under the pointer
  // every frame at the last position its container heard (force-graph.mjs:
  // `pointerPos` is set by pointermove/pointerdown and never reset on leave;
  // `_animationCycle` calls `getObjUnderPointer`). So after the pointer leaves
  // the canvas, or an open element covers it, a node drifting under that old
  // point became hovered and opened its preview over the open element.
  it("closes the element preview when the pointer leaves the graph", async () => {
    const alpha = makeElement({ slug: "alpha-element", title: "Alpha element" });
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
      graphElementNode("alpha-element", "Alpha element"),
    ]));
    const { container } = await renderGraphOnFakeClock({ loadedElements: [alpha] });
    const alphaNode = screen.getByRole("button", { name: "Alpha element" });

    hoverNode(alphaNode);
    await settle();
    expect(preview()).toBeInTheDocument();

    // The pointer goes to the sidebar. The page fires pointerleave on the
    // graph's container; force-graph keeps its old point and reports no
    // hover change, so no onNodeHover(null) follows.
    fireEvent.pointerLeave(container.querySelector("[data-graph-view]")!);
    await settle(HOVER_INTENT.fadeOutMs + 32);

    expect(preview()).not.toBeInTheDocument();
  });

  it("opens no preview for a node drifting under the old pointer point while an element is open", async () => {
    const alpha = makeElement({ slug: "alpha-element", title: "Alpha element" });
    const beta = makeElement({ id: 2, slug: "beta-element", title: "Beta element" });
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
      graphElementNode("alpha-element", "Alpha element"),
      graphElementNode("beta-element", "Beta element"),
    ]));
    const { rerenderGraph } = renderGraph({ loadedElements: [alpha, beta] });
    const betaNode = await screen.findByRole("button", { name: "Beta element" });

    // An element opened over the graph (Detail, `absolute inset-0 z-10` in the
    // same <main>); the graph stays mounted under it.
    rerenderGraph({ loadedElements: [alpha, beta], detailOpen: true });
    // The layout moves (the open element was connected to a collection in the
    // sidebar, the simulation reheats): beta drifts under the old point.
    fireEvent.mouseEnter(betaNode);
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.querySelector("[data-graph-element-hover-preview]")).not.toBeInTheDocument();
  });

  it("stops hearing the pointer off the graph and under an open element, and forgets what it hovered", async () => {
    const collection: GraphNode = {
      id: "collection:Design",
      kind: "collection",
      label: "Design",
      slug: null,
      collection_ref: "Design",
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
    };
    commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes(
      [graphElementNode("alpha-element", "Alpha element"), collection],
    ));
    const { container, rerenderGraph } = await renderGraphOnFakeClock();
    const surface = container.querySelector("[data-graph-view]")!;
    const graph = () => screen.getByTestId("force-graph");
    const pill = () => graphDataSpy.current?.nodes.find(
      (node) => node.id === "collection:Design",
    ) as MockGraphNode;
    const resting = paintPill(pill());
    expect(graph()).toHaveAttribute("data-pointer-interaction", "true");

    // A hovered collection lights its pill; leaving the graph unlights it
    // (and with it the collection's dimming) although the library reports
    // nothing, and the library stops reading its stale point.
    hoverNode(screen.getByRole("button", { name: "Design" }));
    expect(paintPill(pill()).stroke).not.toBe(resting.stroke);
    fireEvent.pointerLeave(surface);
    expect(paintPill(pill()).stroke).toBe(resting.stroke);
    expect(graph()).toHaveAttribute("data-pointer-interaction", "false");

    // Back over the graph it listens again, and the same pill hovers again.
    fireEvent.pointerEnter(surface);
    expect(graph()).toHaveAttribute("data-pointer-interaction", "true");
    hoverNode(screen.getByRole("button", { name: "Design" }));
    expect(paintPill(pill()).stroke).not.toBe(resting.stroke);

    // An open element covers the graph: the same as the pointer leaving.
    rerenderGraph({ detailOpen: true });
    expect(paintPill(pill()).stroke).toBe(resting.stroke);
    expect(graph()).toHaveAttribute("data-pointer-interaction", "false");
    rerenderGraph({ detailOpen: false });
    expect(graph()).toHaveAttribute("data-pointer-interaction", "true");
  });

  // SPEC_GRAPH_VIEW.md, «Меню коллекции и переименование на месте»: the
  // sidebar row's menu on a pill, and Rename on the pill itself.
  describe("a collection the graph on screen does not hold (SPEC_GRAPH_VIEW.md, ВК1–ВК8)", () => {
    // Everything holds Design, Typography and Fonts; Design's graph holds
    // Design and Lettering; Typography's holds Typography and Fonts. The
    // position table remembers Typography and Fonts from Everything, so the
    // table alone cannot tell they are no longer on screen.
    const snapshots: Record<string, GraphNode[]> = {
      __library__: ["Design", "Typography", "Fonts"].map((ref) => graphCollectionNode(ref)),
      Design: ["Design", "Lettering"].map((ref) => graphCollectionNode(ref)),
      Typography: ["Typography", "Fonts"].map((ref) => graphCollectionNode(ref)),
    };
    const canvasNode = (id: string) => graphDataSpy.current?.nodes.find((node) => node.id === id);
    const nextFrame = () => act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    /** Everything, then Design, each laid out by one tick; the camera's
     *  centre then stands at (333, -77), away from every node. */
    async function openDesignFromEverything(props: Partial<Parameters<typeof GraphView>[0]> = {}) {
      commandMocks.listGraphSnapshot.mockImplementation(async (scope) => makeSnapshotFromNodes(
        snapshots[scope.collection_ref ?? "__library__"]!,
        { current_collection: scope.collection_ref },
      ));
      const view = renderGraph(props);
      await screen.findByRole("button", { name: "Typography" });
      const tick = screen.getByTestId("graph-engine-tick");
      fireEvent.click(tick);
      const remembered = { ...canvasNode("collection:Typography") } as { x: number; y: number };
      const rememberedFonts = { ...canvasNode("collection:Fonts") } as { x: number; y: number };
      view.rerenderGraph({ currentCollection: "Design" });
      await screen.findByRole("button", { name: "Lettering" });
      await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
      for (let index = 0; index < 25; index += 1) fireEvent.click(tick);
      // Every effect of the route and its snapshot has landed, the forces'
      // frame too, before the counts start.
      await nextFrame();
      Object.assign(cameraCentreSpy, { x: 333, y: -77 });
      graphMethodMocks.centerAt.mockReset();
      graphMethodMocks.zoom.mockReset();
      graphMethodMocks.d3ReheatSimulation.mockReset();
      return { view, tick, remembered, rememberedFonts };
    }

    async function openTypography(
      view: ReturnType<typeof renderGraph>,
      tick: HTMLElement,
      props: Partial<Parameters<typeof GraphView>[0]> = {},
    ) {
      view.rerenderGraph({ currentCollection: "Typography", ...props });
      await screen.findByRole("button", { name: "Fonts" });
      await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
      const first = { ...canvasNode("collection:Typography") };
      const firstFonts = { ...canvasNode("collection:Fonts") };
      for (let index = 0; index < 25; index += 1) fireEvent.click(tick);
      return { first, firstFonts };
    }

    it("pins it in the middle of the frame, its neighbours enter around it, and the camera only scales (Center)", async () => {
      const { view, tick, rememberedFonts } = await openDesignFromEverything();

      const { first, firstFonts } = await openTypography(view, tick);

      expect(first).toMatchObject({ x: 333, y: -77, fx: 333, fy: -77 });
      // Remembered from Everything and not on screen: it enters anew, on the
      // spiral's first step beside the focus, not at its old place (ВК5).
      expect(firstFonts).toMatchObject({ x: 333 + 26, y: -77 });
      expect(firstFonts.x).not.toBe(rememberedFonts.x);
      // The glide goes where the camera already stands: only the scale moves.
      expect(graphMethodMocks.centerAt).toHaveBeenCalledExactlyOnceWith(333, -77, 0);
      expect(graphMethodMocks.zoom).toHaveBeenCalledTimes(1);
    });

    it("pins one the graph on screen holds where it stands, whatever the way (ВК2)", async () => {
      commandMocks.listGraphSnapshot.mockImplementation(async (scope) => makeSnapshotFromNodes(
        snapshots[scope.collection_ref ?? "__library__"]!,
        { current_collection: scope.collection_ref },
      ));
      const view = renderGraph();
      await screen.findByRole("button", { name: "Typography" });
      fireEvent.click(screen.getByTestId("graph-engine-tick"));
      const resting = { ...canvasNode("collection:Design") } as { x: number; y: number };
      Object.assign(cameraCentreSpy, { x: 333, y: -77 });

      view.rerenderGraph({ currentCollection: "Design" });
      await screen.findByRole("button", { name: "Lettering" });

      expect(canvasNode("collection:Design")).toMatchObject({
        x: resting.x, y: resting.y, fx: resting.x, fy: resting.y,
      });
    });

    it("keeps the way before the decision under Pan to it (ВК6)", async () => {
      const { view, tick, remembered, rememberedFonts } = await openDesignFromEverything({ collectionEntry: "pan" });

      const { first, firstFonts } = await openTypography(view, tick);

      expect(first).toMatchObject({ x: remembered.x, y: remembered.y, fx: remembered.x, fy: remembered.y });
      expect(firstFonts).toMatchObject({ x: rememberedFonts.x, y: rememberedFonts.y });
      expect(graphMethodMocks.centerAt).toHaveBeenCalledExactlyOnceWith(remembered.x, remembered.y, 0);
    });

    it("rebuilds nothing on screen when the way changes (ВК7)", async () => {
      const { view, tick } = await openDesignFromEverything();
      const shown = graphDataSpy.current;

      view.rerenderGraph({ currentCollection: "Design", collectionEntry: "pan" });
      await nextFrame();

      expect(graphDataSpy.current).toBe(shown);
      expect(graphMethodMocks.d3ReheatSimulation).not.toHaveBeenCalled();
      // The new way is read at the next switch.
      const { first } = await openTypography(view, tick, { collectionEntry: "pan" });
      expect(first.fx).not.toBe(333);
    });

    it("stands in the middle of the canvas on the graph's first opening on a collection (ВК8)", async () => {
      commandMocks.listGraphSnapshot.mockImplementation(async (scope) => makeSnapshotFromNodes(
        snapshots[scope.collection_ref ?? "__library__"]!,
        { current_collection: scope.collection_ref },
      ));

      renderGraph({ currentCollection: "Typography" });
      await screen.findByRole("button", { name: "Fonts" });

      expect(canvasNode("collection:Typography")).toMatchObject({ x: 0, y: 0, fx: 0, fy: 0 });
    });
  });

  describe("the collection's menu and its rename on the pill", () => {
    const pill = (ref: string, position: { x?: number; y?: number } = {}): MockGraphNode => ({
      id: `collection:${ref}`,
      kind: "collection",
      label: ref,
      slug: null,
      collection_ref: ref,
      element_kind: null,
      frontmatter_type: null,
      thumbnail: null,
      preview_manifest: null,
      degree: 1,
      ...position,
    });
    const canvasNode = (id: string) => graphDataSpy.current?.nodes.find((node) => node.id === id);
    const field = () => document.querySelector<HTMLInputElement>("[data-graph-collection-name-input]");
    const anchor = () => document.querySelector<HTMLElement>("[data-graph-collection-name-anchor]");

    async function renderWithPill(props: Partial<Parameters<typeof GraphView>[0]> = {}) {
      commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
        graphElementNode("alpha-element", "Alpha element"),
        pill("Design"),
      ]));
      const view = renderGraph(props);
      await screen.findByRole("button", { name: "Design" });
      return view;
    }

    async function openRename() {
      fireEvent.contextMenu(screen.getByRole("button", { name: "Design" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
      await waitFor(() => expect(field()).not.toBeNull());
      return field()!;
    }

    it("opens the sidebar row's menu at the pointer on a right click on a pill", async () => {
      const { onOpenElementMenu } = await renderWithPill();

      fireEvent.contextMenu(screen.getByRole("button", { name: "Design" }));

      const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
      expect(items).toEqual(["Rename", "Reveal in Finder", "Delete"]);
      // The menu's corner stands on the point of the right click.
      expect(document.querySelector('[style*="left: 144px"][style*="top: 188px"]')).not.toBeNull();
      await waitFor(() => expect(commandMocks.collectionPagePath).toHaveBeenCalledWith("Design"));
      expect(onOpenElementMenu).not.toHaveBeenCalled();
    });

    it("reveals the collection's page and deletes it through the sidebar's commands", async () => {
      commandMocks.collectionPagePath.mockResolvedValue("/vault/Collections/Design.md");
      const { onDeleteCollection } = await renderWithPill();

      fireEvent.contextMenu(screen.getByRole("button", { name: "Design" }));
      const reveal = await screen.findByRole("menuitem", { name: "Reveal in Finder" });
      await waitFor(() => expect(reveal).not.toHaveAttribute("data-disabled"));
      fireEvent.click(reveal);
      await waitFor(() => expect(revealItemInDir).toHaveBeenCalledWith("/vault/Collections/Design.md"));
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

      fireEvent.contextMenu(screen.getByRole("button", { name: "Design" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
      const question = await screen.findByRole("alertdialog");
      expect(question).toHaveTextContent("Delete collection?");
      expect(question).toHaveTextContent("“Design”");
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(onDeleteCollection).toHaveBeenCalledWith("Design");
    });

    it("reveals the page of the pill it was opened for, whatever answer comes late", async () => {
      vi.mocked(revealItemInDir).mockClear();
      const answers = new Map<string, (path: string | null) => void>();
      commandMocks.collectionPagePath.mockImplementation((tag) => new Promise((resolve) => {
        answers.set(tag, resolve);
      }));
      commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
        pill("Design"),
        pill("Research"),
      ]));
      renderGraph();

      fireEvent.contextMenu(await screen.findByRole("button", { name: "Design" }));
      await screen.findByRole("menu");
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      fireEvent.contextMenu(screen.getByRole("button", { name: "Research" }));
      const reveal = await screen.findByRole("menuitem", { name: "Reveal in Finder" });
      await waitFor(() => expect(answers.has("Research")).toBe(true));

      await act(async () => answers.get("Research")!("/vault/Collections/Research.md"));
      await act(async () => answers.get("Design")!("/vault/Collections/Design.md"));
      await waitFor(() => expect(reveal).not.toHaveAttribute("data-disabled"));
      fireEvent.click(reveal);

      await waitFor(() => expect(revealItemInDir).toHaveBeenCalledWith("/vault/Collections/Research.md"));
      expect(revealItemInDir).not.toHaveBeenCalledWith("/vault/Collections/Design.md");
    });

    it("asks the menu panel for the pill's menu at the point and renames on its choice", async () => {
      const { MENU_MODE_STORAGE_KEY } = await import("@/lib/menuMode");
      const { MENU_PANEL_TO_SOURCE_EVENT } = await import("@/lib/menuPanelProtocol");
      const { resetMenuPanelSourceForTests } = await import("@/lib/menuPanelSource");
      const { collectionRowSpec } = await import("@/lib/collectionRowMenu");
      vi.mocked(invoke).mockImplementation(async (command) => (
        command === "menu_panel_close" ? { closed: true, key_returned: true } : null
      ));
      window.localStorage.setItem(MENU_MODE_STORAGE_KEY, "window");
      resetMenuPanelSourceForTests(true);
      try {
        await renderWithPill();
        fireEvent.contextMenu(screen.getByRole("button", { name: "Design" }));

        const opened = vi.mocked(invoke).mock.calls
          .filter(([command]) => command === "menu_panel_open")
          .map(([, args]) => args) as Array<{ request: { anchor: unknown; spec: unknown } }>;
        expect(opened).toHaveLength(1);
        expect(opened[0]!.request.anchor).toEqual({ x: 144, y: 188, width: 0, height: 0 });
        expect(opened[0]!.request.spec).toEqual(collectionRowSpec({ pageFound: false }));
        expect(screen.queryByRole("menu")).toBeNull();

        act(() => {
          const payload = { menu: 1, seq: 1, body: { kind: "action", request: 1, action: { kind: "run", id: "rename" } } };
          window.dispatchEvent(new CustomEvent(MENU_PANEL_TO_SOURCE_EVENT, { detail: { event: MENU_PANEL_TO_SOURCE_EVENT, payload } }));
        });
        await waitFor(() => expect(field()).toHaveValue("Design"));
      } finally {
        window.localStorage.removeItem(MENU_MODE_STORAGE_KEY);
        resetMenuPanelSourceForTests();
        vi.mocked(invoke).mockReset();
      }
    });

    it("puts a field with the whole name selected on the pill and saves Enter by the same command", async () => {
      const { onRenameCollection } = await renderWithPill();
      const input = await openRename();

      expect(input).toHaveValue("Design");
      expect(input).toHaveFocus();
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, "Design".length]);
      // The field stands in the pill's place: the canvas draws no pill under it.
      expect(paintPill(canvasNode("collection:Design") as MockGraphNode).stroke).toBe("");
      const loads = commandMocks.listGraphSnapshot.mock.calls.length;

      fireEvent.change(input, { target: { value: "Design 2" } });
      fireEvent.keyDown(input, { key: "Enter" });

      await waitFor(() => expect(onRenameCollection).toHaveBeenCalledWith("Design", "Design 2"));
      await waitFor(() => expect(field()).toBeNull());
      await waitFor(() => expect(commandMocks.listGraphSnapshot.mock.calls.length).toBeGreaterThan(loads));
    });

    it("shakes a refused name with its reason under it, keeps the field, and Escape keeps the old name", async () => {
      const { onRenameCollection } = await renderWithPill();
      onRenameCollection.mockRejectedValue(new Error("A collection named “Research” already exists"));
      const input = await openRename();

      fireEvent.change(input, { target: { value: "Research" } });
      fireEvent.keyDown(input, { key: "Enter" });

      await waitFor(() => expect(input).toHaveAttribute("data-name-refused"));
      expect(await screen.findAllByText("A collection named “Research” already exists")).not.toHaveLength(0);
      // After the shake the field stays with the typed name, to be fixed.
      await waitFor(() => expect(input).not.toHaveAttribute("data-name-refused"));
      expect(field()).toBe(input);
      expect(input).toHaveValue("Research");

      fireEvent.keyDown(input, { key: "Escape" });
      await waitFor(() => expect(field()).toBeNull());
      expect(onRenameCollection).toHaveBeenCalledTimes(1);
      expect(paintPill(canvasNode("collection:Design") as MockGraphNode).stroke).not.toBe("");
    });

    it("keeps the reason under the pill after a name refused as the field was left", async () => {
      const { onRenameCollection } = await renderWithPill();
      onRenameCollection.mockRejectedValue(new Error("Refused"));
      const input = await openRename();

      fireEvent.change(input, { target: { value: "Research" } });
      fireEvent.blur(input);

      await waitFor(() => expect(field()).toBeNull());
      expect(anchor()).not.toBeNull();
      expect(document.querySelector("[data-graph-collection-name-notice]")).toHaveTextContent("Refused");
    });

    it("keeps the field on its pill as the camera zooms and moves", async () => {
      await renderWithPill();
      await openRename();
      const node = canvasNode("collection:Design") as { x: number; y: number };

      expect(anchor()!.style.transform).toBe(`translate(${node.x}px, ${node.y}px) translate(-50%, -50%)`);

      Object.assign(cameraSpy, { k: 2, x: 30, y: -12 });
      fireEvent.click(screen.getByTestId("graph-render-frame"));

      expect(anchor()!.style.transform).toBe(
        `translate(${node.x * 2 + 30}px, ${node.y * 2 - 12}px) translate(-50%, -50%)`,
      );
    });

    it("holds the pill still while its field is open and frees it once the field closes", async () => {
      await renderWithPill();
      const input = await openRename();
      const node = canvasNode("collection:Design")!;

      expect(node.fx).toBe(node.x);
      expect(node.fy).toBe(node.y);

      fireEvent.keyDown(input, { key: "Escape" });
      await waitFor(() => expect(field()).toBeNull());
      expect(node.fx).toBeUndefined();
      expect(node.fy).toBeUndefined();
    });

    it("keeps the camera and the pill's place when the opened collection is renamed on its pill", async () => {
      const view = await renderWithPill({ currentCollection: "Design" });
      // The layout records where the pill stands; the person's wheel holds
      // the camera.
      await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
      fireEvent.click(screen.getByTestId("graph-engine-tick"));
      fireEvent.wheel(document.querySelector("[data-graph-view]")!);
      const before = canvasNode("collection:Design") as { x: number; y: number };
      const place = { x: before.x, y: before.y };

      const input = await openRename();
      commandMocks.listGraphSnapshot.mockResolvedValue(makeSnapshotFromNodes([
        graphElementNode("alpha-element", "Alpha element"),
        pill("Design 2"),
      ]));
      fireEvent.change(input, { target: { value: "Design 2" } });
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(view.onRenameCollection).toHaveBeenCalledWith("Design", "Design 2"));
      // App takes the route to the new name.
      graphMethodMocks.d3ReheatSimulation.mockReset();
      graphMethodMocks.centerAt.mockReset();
      view.rerenderGraph({ currentCollection: "Design 2" });
      await screen.findByRole("button", { name: "Design 2" });
      await waitFor(() => expect(graphMethodMocks.d3ReheatSimulation).toHaveBeenCalled());
      const tick = screen.getByTestId("graph-engine-tick");
      for (let index = 0; index < 25; index += 1) fireEvent.click(tick);

      expect(graphMethodMocks.centerAt).not.toHaveBeenCalled();
      expect(graphMethodMocks.zoom).not.toHaveBeenCalled();
      const after = canvasNode("collection:Design 2") as { x: number; y: number };
      expect({ x: after.x, y: after.y }).toEqual(place);
    });
  });
});
