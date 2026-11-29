import React from "react";
import ReactDOM from "react-dom/client";
import { installControlCharGuard } from "@/lib/controlCharGuard";
import { followMenuPanel } from "@/lib/menuPanelSource";
import { installMotionInput } from "@/lib/motionInput";
import { applyStoredAppearance } from "./appearance";
import { TabBarApp } from "./TabBarApp";
import "@/styles/global.css";
import "./tabbar.css";
import { installPageStyleNonce } from "@/lib/pageStyleNonce";

// Libraries that insert a `<style>` carry the page's nonce, or the CSP
// refuses it (ARCHITECTURE.md, 078).
installPageStyleNonce();

// The bar is its own page: it applies the stored look itself before the first
// render, as the settings window does.
applyStoredAppearance();
// What a key opened lands at once (SPEC_MOTION_LEVELS.md, УД4).
installMotionInput();
// Arrow keys in a child page can type stray control characters (В80).
installControlCharGuard();

const rootNode = document.getElementById("root");
if (!rootNode) {
  throw new Error("Root element not found. Check tabbar.html for div#root.");
}

ReactDOM.createRoot(rootNode).render(
  <React.StrictMode>
    <TabBarApp />
  </React.StrictMode>,
);

// The bar's menus open in the menu panel when the menu mode is `window`
// (SPEC_MENU_WINDOW.md, МО22, group Е): this page is a source of menus like
// a tab's.
followMenuPanel();
