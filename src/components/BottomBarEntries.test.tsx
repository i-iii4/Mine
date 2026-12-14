import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import type { KeyboardPlace } from "@/lib/barCommands";
import { createValueStore, sameEntries, type ValueStore } from "@/lib/valueStore";
import { BottomBarEntries } from "./BottomBarEntries";

const noop = () => undefined;

/** The page around the bar: counts its own renders. */
function Page({
  renders,
  hidden = createValueStore<ReadonlySet<string>>(new Set()),
}: {
  renders: { count: number };
  hidden?: ValueStore<ReadonlySet<string>>;
}) {
  renders.count += 1;
  const field = useRef<HTMLInputElement>(null);
  // ⇧⌘N acts anywhere but in a field (SPEC_KEYBOARD.md, «Global»).
  const newCollectionAction = (at: KeyboardPlace) => (at.target instanceof HTMLInputElement ? null : noop);
  return (
    <div>
      <input ref={field} aria-label="field" />
      <button type="button">elsewhere</button>
      <div data-bottom-action-bar="">
        <BottomBarEntries
          newCollectionAction={newCollectionAction}
          switchCollectionAvailable={() => false}
          elementMenuAction={() => null}
          sidebarOffers={{}}
          sidebarShown
          sidebarNarrow={false}
          hasSelection={false}
          hiddenBarEntries={hidden}
          onToggleSidebar={noop}
          onFindElements={noop}
          onOpenSettings={noop}
          onEntriesDrawn={noop}
        />
      </div>
    </div>
  );
}

describe("bottom bar entries", () => {
  it("follow the focus without rendering the page around them (SPEC_MENU_WINDOW.md, МО71а)", () => {
    const renders = { count: 0 };
    render(<Page renders={renders} />);
    const entry = () => document.querySelector('[data-bar-entry="new-collection"]');
    expect(entry()).not.toBeNull();
    const before = renders.count;

    act(() => screen.getByLabelText("field").focus());
    expect(entry()).toBeNull();
    act(() => screen.getByText("elsewhere").focus());
    expect(entry()).not.toBeNull();
    expect(renders.count).toBe(before);
  });

  // The page measures the bar after each drawing of its entries and keeps the
  // entries it has no room for; the open element's way to the full page
  // offered new entries and so rendered the whole page a second time in the
  // frame it ended in (PLAN.md, 51.128).
  it("hide the entries the bar has no room for without rendering the page around them", () => {
    const renders = { count: 0 };
    const hidden = createValueStore<ReadonlySet<string>>(new Set(), sameEntries);
    render(<Page renders={renders} hidden={hidden} />);
    const entry = () => document.querySelector<HTMLElement>('[data-bar-entry="settings"]');
    expect(entry()?.style.display).toBe("");
    const before = renders.count;

    act(() => hidden.set(new Set(["settings"])));
    expect(entry()?.style.display).toBe("none");
    act(() => hidden.set(new Set(["settings"])));
    act(() => hidden.set(new Set()));
    expect(entry()?.style.display).toBe("");
    expect(renders.count).toBe(before);
  });
});
