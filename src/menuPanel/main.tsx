// Menu window (DESIGN_SYSTEM.md, «Меню в отдельном окне»): the page
// of the menu panel, the window the feed element's menu is drawn in when the
// menu mode is `window`. It applies the stored look itself, as the tab bar
// and the settings window do.

import React from "react";
import ReactDOM from "react-dom/client";
import { installMotionInput } from "@/lib/motionInput";
import { installControlCharGuard } from "@/lib/controlCharGuard";
import { installReduceTransparency } from "@/lib/reduceTransparency";
import { hydrateCommandOverrides, watchCommandOverrides } from "@/lib/shortcutOverrides";
import { applyMenuPanelAppearance } from "./appearance";
import { MenuPanelApp } from "./MenuPanelApp";
import "@/styles/global.css";
import "./menuPanel.css";
import { installPageStyleNonce } from "@/lib/pageStyleNonce";

// Libraries that insert a `<style>` carry the page's nonce, or the CSP
// refuses it (ARCHITECTURE.md, 078).
installPageStyleNonce();

applyMenuPanelAppearance();
// The system's Reduce transparency keeps the menus solid, as on the page
// (SPEC_GLASS_MENUS.md, ГМ6).
installReduceTransparency();
// What a key opened lands at once (SPEC_MOTION_LEVELS.md, УД4).
installMotionInput();
// The search field of Connect is a field of a child-less window, but the
// same guard keeps stray control characters out of it (SPEC_TABS.md, В80).
installControlCharGuard();
// The debug copy only: a menu's frame cost in the dev server's output
// (SPEC_GLASS_ROW.md, СР19).
if (import.meta.env.DEV) {
  void import("@/dev/frameCostProbe").then(({ installFrameCostProbe }) => installFrameCostProbe("menu-window"));
}

const rootNode = document.getElementById("root");
if (!rootNode) {
  throw new Error("Root element not found. Check menu-panel.html for div#root.");
}

ReactDOM.createRoot(rootNode).render(
  <React.StrictMode>
    <MenuPanelApp />
  </React.StrictMode>,
);

void hydrateCommandOverrides();
watchCommandOverrides();
