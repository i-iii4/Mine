import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "./alert-dialog";

/// A press on the scrim of a window that asks is the window's Cancel
/// (DESIGN_SYSTEM.md, «Окна»; user's decision of 13.12.2026).
function Question({ onOpenChange, onDelete, busy = false }: {
  onOpenChange: (open: boolean) => void;
  onDelete: () => void;
  busy?: boolean;
}) {
  return (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogTitle>Delete element?</AlertDialogTitle>
        <AlertDialogDescription>The element goes to the Trash.</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDelete}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function scrim(): HTMLElement {
  const node = document.querySelector<HTMLElement>('[data-slot="alert-dialog-overlay"]');
  if (!node) throw new Error("the window has no scrim");
  return node;
}

describe("a press on the scrim of a window that asks", () => {
  it("is the window's Cancel: the window closes and the action does not run", () => {
    const onOpenChange = vi.fn();
    const onDelete = vi.fn();
    render(<Question onOpenChange={onOpenChange} onDelete={onDelete} />);
    fireEvent.pointerDown(scrim(), { button: 0 });
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("keeps the window open while Cancel is unavailable", () => {
    const onOpenChange = vi.fn();
    render(<Question onOpenChange={onOpenChange} onDelete={vi.fn()} busy />);
    fireEvent.pointerDown(scrim(), { button: 0 });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("answers the main button alone", () => {
    const onOpenChange = vi.fn();
    render(<Question onOpenChange={onOpenChange} onDelete={vi.fn()} />);
    fireEvent.pointerDown(scrim(), { button: 2 });
    fireEvent.pointerDown(scrim(), { button: 0, ctrlKey: true });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("leaves a press inside the window to the window", () => {
    const onOpenChange = vi.fn();
    render(<Question onOpenChange={onOpenChange} onDelete={vi.fn()} />);
    fireEvent.pointerDown(screen.getByText("Delete element?"), { button: 0 });
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
