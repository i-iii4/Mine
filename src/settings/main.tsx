import React from "react";
import ReactDOM from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { applyTheme, getStoredTheme } from "@/lib/themeMode";
import { installMotionLevel } from "@/lib/motion";
import { installMotionInput } from "@/lib/motionInput";
import { applyElementRadius, getStoredElementRadius } from "@/lib/elementRadius";
import { installReduceTransparency } from "@/lib/reduceTransparency";
import { applyDensity, getStoredDensity } from "@/lib/density";
import {
  applyContentFont,
  applyInterfaceFont,
  getStoredContentFont,
  getStoredInterfaceFont,
} from "@/lib/fontChoice";
import { SettingsApp } from "./SettingsApp";
import "@/styles/global.css";
import "@/styles/glassMenu.css";
import { hydrateCommandOverrides, watchCommandOverrides } from "@/lib/shortcutOverrides";
import { answerSwipeQuestion } from "@/lib/horizontalScroller";
import { followMenuPanel } from "@/lib/menuPanelSource";
import { installPageStyleNonce } from "@/lib/pageStyleNonce";

// Libraries that insert a `<style>` carry the page's nonce, or the CSP
// refuses it (ARCHITECTURE.md, 078).
installPageStyleNonce();

// The settings window applies the stored theme itself — it cannot rely on the
// main window having done so for this webview.
applyTheme(getStoredTheme());
// The motion level before the first frame (SPEC_MOTION_LEVELS.md, НС5).
installMotionLevel();
// What a key opened lands at once (SPEC_MOTION_LEVELS.md, УД4).
installMotionInput();
applyElementRadius(getStoredElementRadius());
// «Reduce transparency» of the system, as every page has it (SPEC_GLASS_MENUS.md, ГМ6).
installReduceTransparency();
applyDensity(getStoredDensity());
applyInterfaceFont(getStoredInterfaceFont());
applyContentFont(getStoredContentFont());

// The two-finger swipe asks the page what stands under the pointer
// (SPEC_NARROW_WINDOW.md, У17).
answerSwipeQuestion();

const rootNode = document.getElementById("root");
if (!rootNode) {
  throw new Error("Root element not found. Check settings.html for div#root.");
}

ReactDOM.createRoot(rootNode).render(
  <React.StrictMode>
    <TooltipProvider>
      <SettingsApp />
    </TooltipProvider>
  </React.StrictMode>,
);

void hydrateCommandOverrides();
watchCommandOverrides();

// The window's menus open in the menu panel when the menu mode is `window`
// (SPEC_MENU_WINDOW.md, МО22, group Д): this page is a source of menus like
// a tab's.
followMenuPanel();
