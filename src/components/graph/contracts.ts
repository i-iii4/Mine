import type { LinkObject, NodeObject } from "react-force-graph-2d";
import type { GraphLink, GraphNode } from "@/types";

export type GraphCanvasNode = GraphNode & NodeObject<GraphNode>;
export type PositionedGraphCanvasNode = GraphCanvasNode & { x: number; y: number };
export type GraphCanvasLink = Omit<GraphLink, "source" | "target"> &
  LinkObject<GraphCanvasNode, GraphLink> & {
    source: string | GraphCanvasNode;
    target: string | GraphCanvasNode;
  };

export type GraphCanvasData = {
  nodes: GraphCanvasNode[];
  links: GraphCanvasLink[];
};

/** An element's node as the preview window's trigger; its key is the node's id. */
export type GraphPreviewTarget = {
  key: string;
  slug: string;
};

export type GraphElementMenuPoint = {
  x: number;
  y: number;
};

export type GraphPalette = {
  linkDefault: string;
};

export type GraphCanvasTheme = GraphPalette & {
  /// `--chrome`: the collection pills, and an element with a text thumbnail or
  /// with no picture (09.10.2026).
  chromeFill: string;
  border: string;
  mutedText: string;
  foregroundText: string;
  hoverOutline: string;
  /// An element's edge, the buttons' (SPEC_COLOR_RULES.md, К10; user's decision
  /// of 22.10.2026): a step and a half of the quiet line off the element's face
  /// (`--chrome`), and under the pointer or selected the same step off the
  /// face with the state layer.
  elementOutline: string;
  elementHoverOutline: string;
  /// `--background`, the canvas under the graph: a dimmed node covers its
  /// footprint with it first, so nothing beneath shows through.
  canvasFill: string;
};

export interface GraphChargeForce {
  strength(accessor: (node: GraphCanvasNode) => number): GraphChargeForce;
  distanceMax(distance: number): GraphChargeForce;
}

export interface GraphCenterForce {
  strength(strength: number): GraphCenterForce;
  x(x: number): GraphCenterForce;
  y(y: number): GraphCenterForce;
}

export interface GraphLinkDistanceForce {
  distance(accessor: (link: GraphCanvasLink) => number): GraphLinkDistanceForce;
}

export interface GraphForce {
  (alpha: number): void;
  initialize?: (nodes: GraphCanvasNode[], ...args: unknown[]) => void;
}

export const ELEMENT_THUMBNAIL_SIZE = 32;
export const ELEMENT_COLLISION_RADIUS = 22;

// An element node grows with the zoom and stops here. Not a taste: the collision
// force holds element centres 2 * ELEMENT_COLLISION_RADIUS apart, so at the zoom
// where an element reaches 120 screen pixels its neighbours are exactly touching.
// 100 leaves a fifth of the size as air. See SPEC_GRAPH_VIEW.md, «Размер узла».
// An element's size in graph coordinates — the same system link lengths live in,
// which is what keeps the ratio between an element and the gap beside it constant
// at every zoom.
export const ELEMENT_GRAPH_SIZE = 40;

// Bounds on what that becomes on screen. Below the minimum an element would be
// unreadable, so it stops shrinking there — and from that point on the
// distances around it keep shrinking, so elements overlap. That is deliberate:
// seeing a whole library at once is worth more than keeping it uncluttered at
// the far end of the zoom.
export const GRAPH_NODE_MIN_PX = 32;
// 100, not more: the zoom thumbnail level is 256 px, which covers exactly this
// at double density. A larger ceiling upscales the picture instead of showing
// more of it.
export const GRAPH_NODE_MAX_PX = 100;

// How far out the camera may go. Low enough that any library fits on screen.
export const GRAPH_ZOOM_OUT_LIMIT = 0.05;





// Corner radius per pixel of growth above the floor size, capped at the radius
// the rest of the interface uses. Measured from the floor so that an element at 32
// pixels has square corners: a radius there is three physical pixels on a
// retina screen, which reads as a blurred edge, not as rounding.
export const GRAPH_ELEMENT_RADIUS_RATIO = 0.075;
// --radius-1 = 3px, the radius the design system gives elements. 5 is --radius-2,
// which belongs to other components; taking it made a fully approached element
// visibly rounder than an element anywhere else in the interface.
export const GRAPH_ELEMENT_RADIUS_MAX_PX = 3;


// How often the layout's actual spacing is remeasured, in engine ticks. It
// changes only as the simulation settles, so a per-frame pass would be waste.
export const SPACING_RECOMPUTE_TICKS = 15;

// Above this on-screen size the micro level has no detail left to give and the
// node switches to the zoom level. Only nodes in the frame ever cross it, so
// the heavy level stays out of the overview.
export const GRAPH_MICRO_LEVEL_MAX_PX = 32;

// How far outside the viewport a node still counts as worth the zoom level, so
// a small pan does not arrive at an empty square.
export const GRAPH_ZOOM_LEVEL_MARGIN_PX = 200;
export const COLLECTION_FONT_SIZE = 14;
export const COLLECTION_PAD_X = 12;
export const COLLECTION_HEIGHT = 28;
export const COLLECTION_LABEL_GAP = 2;
export const COLLECTION_LABEL_CLICK_SUPPRESS_MS = 400;
export const COLLECTION_LABEL_COLLISION_ITERATIONS = 6;
export const COLLECTION_COLLISION_RADIUS = 48;
export const GRAPH_PREVIEW_WIDTH = 240;
/**
 * How late force-graph can tell the node under a pointer that has stopped: it
 * reads a hidden canvas, redrawn at most this often while the graph moves
 * (`HOVER_CANVAS_THROTTLE_DELAY` in force-graph.mjs, which does not export it).
 */
export const GRAPH_HIT_CANVAS_REFRESH_MS = 800;
export const GRAPH_PREVIEW_GAP = 8;
export const GRAPH_PREVIEW_VIEWPORT_MARGIN = 16;
export const GRAPH_CENTER_MARGIN = 48;
export const GRAPH_CENTER_DURATION_MS = 400;
export const GRAPH_INITIAL_FIT_TICKS = 18;
// Where a node the previous snapshot did not have enters from: a phyllotaxis
// spiral around the focus, one ring step per entrant, at the golden angle.
export const GRAPH_ENTRY_SPREAD = 26;
export const GRAPH_ENTRY_ANGLE = Math.PI * (3 - Math.sqrt(5));

// Zoom is recomputed on every navigation, never inherited from the screen
// before it. The extent is read once the layout has taken shape and then
// allowed room to keep spreading, so the graph does not grow out of frame.
export const GRAPH_ZOOM_PADDING_PX = 56;
export const GRAPH_ZOOM_SPREAD_ALLOWANCE = 1.25;
export const GRAPH_ZOOM_MIN = 0.05;
export const GRAPH_ZOOM_MAX = 1.4;

// A snapshot moves the camera once: to the opened collection, or to a fit of
// the whole graph when nothing is opened. Never both.
export type GraphCameraPlan = { kind: "focus" | "fit" } | null;
export const GRAPH_INITIAL_FIT_DURATION_MS = 250;

export const GRAPH_PALETTE: Record<"light" | "dark", GraphPalette> = {
  dark: {
    linkDefault: "#282828",
  },
  light: {
    linkDefault: "#d8d8d8",
  },
};
