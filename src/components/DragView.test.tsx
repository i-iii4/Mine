import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { captionSize } from "@/lib/dragCaptionPlate";
import { PageDrag, type DragDrawer } from "@/lib/pageDrag";
import { DragView, PageDragView } from "./DragView";

it("moves what it drags only once the page is known to draw it, and keeps its box unseen while the outside window does (SPEC_OUTSIDE_WINDOW.md, ПК2)", () => {
  const drag = new PageDrag();
  const view = (drawer: DragDrawer) => <PageDragView drag={drag} drawer={drawer} lift={{ grab: { x: 100, y: 30 }, slack: { x: 9, y: 0 } }}>x</PageDragView>;
  document.elementsFromPoint = () => [];
  drag.begin({ cargo: { kind: "elements", connected: [], copy: false }, press: { x: 0, y: 0 }, feedTakes: false });
  window.dispatchEvent(new MouseEvent("pointermove", { clientX: 300, clientY: 300 }));
  const { rerender } = render(view("undecided"));
  const pose = () => document.querySelector<HTMLElement>("[data-drag-view-element]")!.style.transform;
  const caption = () => document.querySelector("[data-drag-caption][data-shown] [data-named]")?.textContent ?? null;
  // On its place in the feed, as far behind the hand as the drag began.
  expect([pose(), caption()]).toEqual(["translate(-9px, 0px) scale(1)", null]);
  expect(document.querySelector("[data-drag-view]")).toHaveAttribute("data-drag-held");
  rerender(view("page"));
  expect([pose(), caption()]).toEqual(["translate(96px, 26px) scale(1.25)", "Open in New Window"]);
  expect(document.querySelector("[data-drag-view]")).not.toHaveAttribute("data-drag-held");
  rerender(view("outside"));
  const box = document.querySelector("[data-drag-view]");
  expect(box).toHaveStyle({ visibility: "hidden" });
  expect(box).toHaveAttribute("data-drag-shown-outside");
  act(() => {
    drag.end();
  });
});

it("says one caption to a screen reader and counts its place by the widest of all, whatever it says (ДП9)", () => {
  const widths = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { width: (this.textContent ?? "").length * 7 } as DOMRect;
  });
  const view = (action: "connect" | "open_in_new_window") => (
    <DragView action={action} place={{ row: "below", beside: false }} lift={{ grab: { x: 4, y: 4 }, slack: { x: 0, y: 0 } }} held={false}>x</DragView>
  );
  const plate = () => document.querySelector<HTMLElement>("[data-drag-caption]")!;
  const heard = () => [...plate().querySelectorAll("[data-drag-caption-words]:not([aria-hidden])")].map((node) => node.textContent);
  const { rerender } = render(view("connect"));
  const [first, width] = [heard(), captionSize(plate()).width];
  rerender(view("open_in_new_window"));
  expect([first, heard()]).toEqual([["Connect"], ["Open in New Window"]]);
  expect([width, captionSize(plate()).width]).toEqual(["Open in New Window".length * 7, "Open in New Window".length * 7]);
  widths.mockRestore();
});
