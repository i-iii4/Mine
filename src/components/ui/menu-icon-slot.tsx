import type { ReactNode } from "react";

// The place of an icon before a menu row's label, one size in every row of a
// group. A group of rows without icons has no such place: its labels start
// at the row's edge (DESIGN_SYSTEM.md, «Состав меню»).
export function MenuIconSlot({ children }: { children?: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-[13px] shrink-0 items-center justify-center"
      data-menu-icon-slot=""
    >
      {children}
    </span>
  );
}
