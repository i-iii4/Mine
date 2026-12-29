import { afterEach, describe, expect, it } from "vitest";
import { detailPeekMediaFrames, findPeekSource, readFeedPeekSource } from "./elementPeekSource";
import { registerPeekGraphSource, type PeekRect } from "./elementPeek";

function place(node: Element, rect: PeekRect) {
  node.getBoundingClientRect = () => new DOMRect(rect.x, rect.y, rect.width, rect.height);
}

function picture(rect: PeekRect, loaded = true): HTMLImageElement {
  const image = document.createElement("img");
  Object.defineProperty(image, "complete", { value: loaded });
  Object.defineProperty(image, "naturalWidth", { value: loaded ? 600 : 0 });
  Object.defineProperty(image, "naturalHeight", { value: loaded ? 400 : 0 });
  place(image, rect);
  return image;
}

const SLOT: PeekRect = { x: 100, y: 50, width: 201, height: 201 };

/** A feed element with a four-tile gallery (FeedElement.tsx, `GalleryTiles`): tiles
 *  100 px square, 1 px seams, in the order of `sources`. */
function galleryElement(sources: readonly string[], options: { lift?: PeekRect; unloaded?: string } = {}) {
  const frame = document.createElement("div");
  frame.setAttribute("data-feed-element-frame", "");
  place(frame, { x: 99, y: 49, width: 203, height: 260 });
  const slot = document.createElement("div");
  slot.setAttribute("data-element-media-clip", "");
  place(slot, SLOT);
  const lift = document.createElement("div");
  lift.setAttribute("data-element-lift", "window");
  place(lift, options.lift ?? SLOT);
  const grid = document.createElement("div");
  grid.style.backgroundColor = "rgb(10, 20, 30)";
  place(grid, SLOT);
  const tiles = sources.map((source, index) => {
    const tile = document.createElement("div");
    tile.setAttribute("data-element-media-tile", "");
    tile.dataset.elementMediaSource = source;
    const box = { x: SLOT.x + (index % 2) * 101, y: SLOT.y + Math.floor(index / 2) * 101, width: 100, height: 100 };
    place(tile, box);
    tile.append(picture(box, source !== options.unloaded));
    grid.append(tile);
    return tile;
  });
  lift.append(grid);
  slot.append(lift);
  frame.append(slot);
  document.body.append(frame);
  return { frame, tiles };
}

afterEach(() => {
  document.body.replaceChildren();
});

const SOURCES = ["Media/a.jpg", "Media/b.jpg", "Media/c.jpg", "Media/d.jpg"];

describe("a gallery element as the window's source (SPEC_ELEMENT_PEEK.md, О10, п. 3)", () => {
  it("gives every tile on its own, by its file, cropped as the tile crops it, and no single picture", () => {
    const { frame, tiles } = galleryElement(SOURCES);
    const source = readFeedPeekSource(frame);
    expect(source.media).toBeNull();
    const gallery = source.gallery!;
    expect(gallery.clip).toEqual(SLOT);
    expect(gallery.seams).toBe("rgb(10, 20, 30)");
    expect(gallery.tiles.map((tile) => tile.source)).toEqual(SOURCES);
    const last = gallery.tiles[3]!;
    expect(last.clip).toEqual({ x: 201, y: 151, width: 100, height: 100 });
    // A 3:2 picture covering a square tile: as tall as it, wider by half.
    expect(last.image).toEqual({ x: 176, y: 151, width: 150, height: 100 });
    expect([last.naturalWidth, last.naturalHeight]).toEqual([600, 400]);
    // A copy of the tile's own picture to carry, shown at once.
    expect(last.picture).not.toBe(tiles[3]!.querySelector("img"));
    expect([last.picture.loading, last.picture.decoding]).toEqual(["eager", "sync"]);
  });

  it("gives each tile its halves of the seams it borders, none on the gallery's outer sides", () => {
    const { frame } = galleryElement(SOURCES);
    const tiles = readFeedPeekSource(frame).gallery!.tiles;
    expect(tiles.map((tile) => tile.edges)).toEqual([
      [{ side: "right", width: 0.5, across: [1] }, { side: "bottom", width: 0.5, across: [2] }],
      [{ side: "left", width: 0.5, across: [0] }, { side: "bottom", width: 0.5, across: [3] }],
      [{ side: "right", width: 0.5, across: [3] }, { side: "top", width: 0.5, across: [0] }],
      [{ side: "left", width: 0.5, across: [2] }, { side: "top", width: 0.5, across: [1] }],
    ]);
  });

  it("leaves out a tile whose picture is not drawn yet", () => {
    const { frame } = galleryElement(SOURCES, { unloaded: "Media/b.jpg" });
    expect(readFeedPeekSource(frame).gallery?.tiles.map((tile) => tile.source)).toEqual(["Media/a.jpg", "Media/c.jpg", "Media/d.jpg"]);
  });

  it("keeps to the part a lifted element shows (С8), and leaves out a tile it hides whole", () => {
    const lift = { x: SLOT.x, y: SLOT.y, width: SLOT.width, height: 140 };
    const shown = readFeedPeekSource(galleryElement(SOURCES, { lift }).frame).gallery!;
    expect(shown.clip).toEqual(lift);
    expect(shown.tiles[2]?.clip).toEqual({ x: 100, y: 151, width: 100, height: 39 });
    // The lift hides the bottom row's lower part: no seam there; the seam
    // over it shows.
    expect(shown.tiles[2]?.edges).toEqual([{ side: "right", width: 0.5, across: [3] }, { side: "top", width: 0.5, across: [0] }]);
    const hidden = readFeedPeekSource(galleryElement(SOURCES, { lift: { ...lift, height: 90 } }).frame).gallery!;
    expect(hidden.tiles.map((tile) => tile.source)).toEqual(["Media/a.jpg", "Media/b.jpg"]);
  });
});

describe("the element's line under its media", () => {
  it("is the row its bottom edge stands on, and its colour, as the element has them", () => {
    const { frame } = galleryElement(SOURCES);
    const ring = document.createElement("span");
    ring.setAttribute("data-element-media-outline", "under-text");
    ring.style.border = "1px solid rgb(1, 2, 3)";
    place(ring, { x: 99, y: 250, width: 203, height: 2 });
    frame.append(ring);
    expect(readFeedPeekSource(frame).underline).toEqual({ y: 251, height: 1, colour: "rgb(1, 2, 3)" });
  });

  it("is none for an element with no picture to carry", () => {
    const frame = document.createElement("div");
    frame.innerHTML = `<span data-element-media-outline="under-text" style="border: 1px solid red"></span>`;
    document.body.append(frame);
    expect(readFeedPeekSource(frame).underline).toBeUndefined();
  });
});

describe("an element under the top row (О10, «Элемент под верхним рядом»)", () => {
  /** The right part from the row's top, and a feed or a graph from `top` on. */
  function rightPart(root: "data-grid-scroll" | "data-graph-view", top: number) {
    const area = document.createElement("div");
    place(area, { x: 0, y: 0, width: 1000, height: 800 });
    const view = document.createElement("div");
    view.setAttribute(root, "");
    place(view, { x: 0, y: top, width: 1000, height: 800 - top });
    document.body.append(area, view);
    return { area, view };
  }

  function inFeed(top: number, rect: PeekRect) {
    const { area, view } = rightPart("data-grid-scroll", top);
    const frame = document.createElement("div");
    frame.setAttribute("data-feed-element-frame", "");
    frame.dataset.elementSlug = "One";
    place(frame, rect);
    view.append(frame);
    return findPeekSource(area, "One");
  }

  it("says down to where the row covers it, the second row with the selection's commands included", () => {
    const rect = { x: 100, y: -50, width: 200, height: 300 };
    expect(inFeed(40, rect)).toMatchObject({ rect, coveredTo: 40 });
    document.body.replaceChildren();
    expect(inFeed(80, rect)).toMatchObject({ rect, coveredTo: 80 });
  });

  it("says nothing of an element the row covers no part of", () => {
    expect(inFeed(40, { x: 100, y: 40, width: 200, height: 300 })?.coveredTo).toBeUndefined();
  });

  it("has no place on screen for an element wholly under the row", () => {
    expect(inFeed(40, { x: 100, y: -260, width: 200, height: 300 })).toBeNull();
  });

  it("holds the graph's elements to the same row", () => {
    const { area } = rightPart("data-graph-view", 40);
    let y = 10;
    const unregister = registerPeekGraphSource(() => ({ rect: { x: 100, y, width: 60, height: 60 }, radius: 4, fill: "#fff", media: null }));
    expect(findPeekSource(area, "One")?.coveredTo).toBe(40);
    y = -30;
    expect(findPeekSource(area, "One")).toBeNull();
    unregister();
  });
});

describe("the open element's media frames", () => {
  it("are read in the article's order with the file each shows", () => {
    const content = document.createElement("div");
    content.innerHTML = `<div data-detail-article-column><div data-detail-image data-detail-media-source="Media/c.jpg"></div><p></p><div data-detail-video data-detail-media-source="Media/v.mp4"></div><div data-detail-image></div></div>`;
    expect(detailPeekMediaFrames(content).map((entry) => entry.source)).toEqual(["Media/c.jpg", "Media/v.mp4", null]);
  });
});
