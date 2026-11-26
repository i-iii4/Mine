// The buttons of a search or Related notes row (SPEC_MOTION_LEVELS.md, Л7):
// they answer the pointer on the hover answers' tokens, so Minimal keeps
// their 150/100 ms and Off lands them at once through those tokens.
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { lightElement } from "@/test/elements";
import { ElementRowActions } from "./ElementRowActions";
import { TooltipProvider } from "./ui/tooltip";

function row(visible: boolean) {
  return render(
    <TooltipProvider>
      <ElementRowActions
        element={lightElement({ slug: "Elements/One" })}
        vaultPath="/vault"
        tags={[]}
        visible={visible}
        onToggleTag={vi.fn()}
        onCreateAndAssign={vi.fn()}
        onRequestRename={vi.fn()}
        onRequestDelete={vi.fn()}
        onMenuOpenChange={vi.fn()}
        onMenuCloseAutoFocus={vi.fn()}
      />
    </TooltipProvider>,
  );
}

describe("a row's buttons on the motion levels (Л7)", () => {
  it("fade in on Отклик's enter time and out on its exit time, the response curve", () => {
    const shown = row(true).container.querySelector("[data-element-row-actions]");
    expect(shown).toHaveClass("transition-opacity", "duration-(--motion-enter)", "ease-(--motion-ease)");
    const hidden = row(false).container.querySelector("[data-element-row-actions]");
    expect(hidden).toHaveClass("transition-opacity", "duration-(--motion-exit)", "ease-(--motion-ease)");
  });
});
