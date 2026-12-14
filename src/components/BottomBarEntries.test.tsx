import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import type { KeyboardPlace } from "@/lib/barCommands";
import { BottomBarEntries } from "./BottomBarEntries";

const noop = () => undefined;

/** The page around the bar: counts its own renders. */
function Page({ renders }: { renders: { count: number } }) {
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
          hiddenBarEntries={new Set()}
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
});
