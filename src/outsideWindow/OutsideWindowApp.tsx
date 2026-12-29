// The outside window's page (SPEC_OUTSIDE_WINDOW.md, НО1, НО6): it draws the
// hover preview window of a showing a source page opened outside its app
// window, with the same component the source draws it with inside.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { HoverPreviewWindowSurface } from "@/components/HoverPreviewWindow";
import { DragView, dragViewSize, type DragHand } from "@/components/DragView";
import { DragElementStackPreview, ReadOnlyElementPreview } from "@/components/FeedElement";
import { CollectionHoverPreview, type CollectionPreviewContent } from "@/components/CollectionHoverPreview";
import { readFeedPeekSource } from "@/lib/elementPeekSource";
import { reloadFeedDisplay } from "@/lib/feedDisplay";
import { HOVER_PREVIEW_WINDOW_WIDTH_PX } from "@/lib/hoverPreviewPresenter";
import { OUTSIDE_TO_PAGE_EVENT, reportOutsideWindow } from "@/lib/outsideWindowCommands";
import { listenPage } from "@/lib/pageEvents";
import { SETTINGS_CHANGED_EVENT, adoptSettingsChange, type SettingsChangedPayload } from "@/lib/settingsChanged";
import { applyMenuPanelAppearance } from "@/menuPanel/appearance";
import type { OutsideCollection, OutsideLook, OutsidePageMessage, OutsidePageReport, PreviewContent } from "@/types";
import { DragGrowthPicture, type GrowthSource } from "./DragGrowthPicture";
import { OutsidePreviewPage, type OutsideDrag } from "./outsidePreviewPage";

const LOG = "Outside window";

function logFailure(what: string, error: unknown): void {
  console.error(`${LOG}: ${what}:`, error);
}

function tellBackend(report: OutsidePageReport): void {
  reportOutsideWindow(report).catch((error: unknown) => logFailure(`the report ${report.kind} did not reach the backend`, error));
}

/** The backend's collection as the window's content (С7.12). */
export function collectionContent(collection: OutsideCollection): CollectionPreviewContent {
  return {
    kind: "collection",
    rowKey: collection.row_key,
    name: collection.name,
    count: collection.count,
    elements: collection.elements.map((tile) => ({
      slug: tile.slug ?? undefined,
      url: tile.url,
      text: tile.text,
      hasThumb: tile.has_thumb,
    })),
    placeholders: collection.placeholders,
  };
}

/** What a showing's window holds, drawn as the source draws it. */
export function OutsideContent({ content, look }: { content: PreviewContent; look: OutsideLook }) {
  if (content.kind === "collection") {
    return <CollectionHoverPreview content={collectionContent(content.collection)} width={HOVER_PREVIEW_WINDOW_WIDTH_PX} />;
  }
  return (
    <ReadOnlyElementPreview
      element={content.element}
      vaultPath={look.vault_path}
      thumbsRootPath={look.thumbs_root_path ?? undefined}
      thumbVersion={content.thumb_version ?? undefined}
      width={HOVER_PREVIEW_WINDOW_WIDTH_PX}
    />
  );
}

/** Until every picture in `node` is decoded; one that has no file is drawn by
 *  its page without it too. There is no term here: the backend leaves the
 *  drawing to the page when this one is late (`DRAG_VIEW_DEADLINE` in
 *  src-tauri/src/tabs/drag.rs), and an element that lost its picture on the
 *  way would be a jump. */
function decoded(node: HTMLElement): Promise<unknown> {
  return Promise.allSettled(Array.from(node.querySelectorAll("img"), (image) => (
    typeof image.decode === "function" ? image.decode() : undefined
  )));
}

/** The dragged element as its page lifted it, held by the same point (ПК1): the
 *  window moves with the pointer, the cursor's tip stays where the backend's
 *  frame has it. It is seen once its pictures are in, over the page's own; the
 *  page then stops drawing, and only the backend's first look begins to move it
 *  (ПК2; SPEC_DRAG_ACTIONS.md, ДП12). */
function OutsideDragElement({ drag, page }: { drag: OutsideDrag; page: OutsidePreviewPage }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const hand = useRef<DragHand | null>(null);
  const [from, setFrom] = useState<GrowthSource | null>(null);
  const [ready, setReady] = useState(false);
  const { elements, width, grab, raised, thumb_versions: versions, look } = drag.stack;
  const thumbVersions = useMemo(() => {
    const known = new Map<string, number>();
    elements.forEach((element, index) => {
      const version = versions[index];
      if (version !== null && version !== undefined) known.set(element.slug, version);
    });
    return known;
  }, [elements, versions]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    let current = true;
    void decoded(node).then(() => {
      if (current) setReady(true);
    });
    return () => {
      current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => {
      if (ref.current) page.dragDrawn(drag.id, dragViewSize(ref.current));
    });
    return () => cancelAnimationFrame(frame);
  }, [drag.id, page, ready]);
  const { number, action, place } = drag.look;
  useLayoutEffect(() => {
    if (number === 0) return;
    const frame = requestAnimationFrame(() => page.dragLookDrawn(drag.id, number));
    return () => cancelAnimationFrame(frame);
  }, [drag.id, number, page]);
  // Let go to become a window (SPEC_DRAG_ACTIONS.md, ДП17): it is read where it
  // stands, before this frame is drawn, and the window's picture grows from it.
  const growth = drag.growth;
  const { tip } = drag;
  useLayoutEffect(() => {
    const held = ref.current;
    const shown = growth === null || from !== null ? null : hand.current?.letGo();
    if (!held || !shown) return;
    const front = held.querySelector<HTMLElement>("[data-feed-drag-stack-front]") ?? held.querySelector<HTMLElement>("[data-drag-view-element]");
    const frame = front?.querySelector<HTMLElement>("[data-element-preview]");
    if (!front || !frame) return;
    const { pose, speed } = shown;
    setFrom({
      held,
      front,
      frame,
      source: readFeedPeekSource(frame),
      start: { corner: { x: tip.x - grab.x + pose.x, y: tip.y - grab.y + pose.y }, scale: pose.scale, speed },
    });
  }, [from, grab.x, grab.y, growth, tip.x, tip.y]);
  // Let go anywhere else (ДП22): it goes from the pose on the screen, before
  // this frame is drawn.
  const { landing } = drag;
  useLayoutEffect(() => {
    if (landing !== null) void hand.current?.land(landing.into).then(() => page.endDrag(drag.id));
  }, [drag.id, landing, page]);
  const onGrowing = useCallback(() => page.dragGrowing(drag.id), [drag.id, page]);
  const onGrown = useCallback(() => page.dragGrown(drag.id), [drag.id, page]);
  const onFaded = useCallback(() => page.endDrag(drag.id), [drag.id, page]);
  return (
    <>
      <div
        className="pointer-events-none fixed"
        style={{ left: drag.tip.x - grab.x, top: drag.tip.y - grab.y, visibility: ready ? undefined : "hidden" }}
        data-outside-drag=""
      >
        <DragView ref={ref} hand={hand} action={action} place={place} lift={drag.stack} held={number === 0}>
          <DragElementStackPreview
            elements={elements}
            width={width}
            raised={raised}
            vaultPath={look.vault_path}
            thumbsRootPath={look.thumbs_root_path ?? undefined}
            thumbVersions={thumbVersions}
          />
        </DragView>
      </div>
      {growth && from && elements[0] && (
        <DragGrowthPicture element={elements[0]} from={from} to={growth.to} stage={growth.stage} onGrowing={onGrowing} onGrown={onGrown} onFaded={onFaded} />
      )}
    </>
  );
}

export function OutsideWindowApp({ tell = tellBackend }: { tell?: (report: OutsidePageReport) => void }) {
  const [page] = useState(() => new OutsidePreviewPage(tell));
  const session = useSyncExternalStore(page.subscribe, page.current, page.current);
  const drag = useSyncExternalStore(page.subscribe, page.drag, page.drag);

  useEffect(() => {
    const subscriptions = [
      listenPage<OutsidePageMessage>(OUTSIDE_TO_PAGE_EVENT, (event) => page.hear(event.payload)),
      listenPage<SettingsChangedPayload>(SETTINGS_CHANGED_EVENT, (event) => {
        adoptSettingsChange(event.payload);
        applyMenuPanelAppearance();
        reloadFeedDisplay();
      }),
    ];
    // Every subscription stands, and the page has drawn its rest, before the
    // backend hears it is ready and checks the window for clearness.
    void Promise.all(subscriptions).then(
      () => requestAnimationFrame(() => requestAnimationFrame(() => tell({ kind: "ready" }))),
      (error: unknown) => logFailure("the page could not listen", error),
    );
    return () => {
      for (const subscription of subscriptions) void subscription.then((unlisten) => unlisten(), () => undefined);
      page.dispose();
    };
  }, [page, tell]);

  const look = session?.look;
  const renderContent = useCallback(
    (content: PreviewContent) => (look ? <OutsideContent content={content} look={look} /> : null),
    [look],
  );

  if (drag) return <OutsideDragElement key={drag.id} drag={drag} page={page} />;
  if (!session) return null;
  return (
    <HoverPreviewWindowSurface
      key={session.id}
      controller={session.presenter}
      renderElement={renderContent}
      attribute="data-outside-preview"
    />
  );
}
