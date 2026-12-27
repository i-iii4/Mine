import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The top row's surface (global.css, «The top row's surface»;
// DESIGN_SYSTEM.md, «Поверхность ряда»): one rule paints its parts and lines.

it("the page paints no part or line of its row itself: no zone or line class stands in App.tsx's rows", () => {
  const app = readFileSync("src/App.tsx", "utf8");
  expect(app).not.toMatch(/["'` ]bg-(chrome|sidebar|border)["'` ]/);
  expect(app).not.toMatch(/border-sidebar-border|border-r /);
  // The row's parts: the row while the space opens and its pane, the
  // search's surface, the sidebar's segment while it is empty, the row,
  // the feed's pane, the row over the feed.
  expect(app.match(/data-top-row-surface=/g)?.length).toBe(7);
  // The row's lines: the search's line and the sidebar's edge in both rows.
  expect(app.match(/data-top-row-line=/g)?.length).toBe(3);
  const switcher = readFileSync("src/components/VaultSwitcher.tsx", "utf8");
  expect(switcher).toContain('data-top-row-surface={isTopChrome ? "" : undefined}');
});
