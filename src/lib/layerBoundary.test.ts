import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/// Menus, tooltips and dialogs mount as children of <body> after the app's
/// root. The root must never be body's last child: WebKit watches body's last
/// child for the page's `:last-child` rules, and a layer taking that place
/// from the root restyled the root's whole subtree, 15-25 ms in the first
/// frame of a menu on the open element's page (SPEC_MENU_WINDOW.md, МО71а).
/// Every page of the app puts the boundary right after its root.
describe("layer boundary", () => {
  const shells = ["index.html", "settings.html", "tabbar.html", "menu-panel.html", "outside-window.html"];

  it("stands right after the root in every page of the app, hidden", () => {
    for (const shell of shells) {
      const html = readFileSync(shell, "utf8").replace(/<!--[\s\S]*?-->/g, "");
      expect(html, `${shell} has no boundary right after its root`).toMatch(
        /<div id="root"><\/div>\s*<div data-layer-boundary hidden><\/div>/,
      );
    }
  });
});
