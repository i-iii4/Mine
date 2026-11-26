// The menu panel draws in the app's look: the stored theme, motion level,
// fonts, element radius and spacing, applied before the first render and again
// whenever the settings window changes one (src/lib/settingsChanged.ts).

import { applyElementRadius, getStoredElementRadius } from "@/lib/elementRadius";
import { applyDensity, getStoredDensity } from "@/lib/density";
import { applyContentFont, applyInterfaceFont, getStoredContentFont, getStoredInterfaceFont } from "@/lib/fontChoice";
import { installMotionLevel, reloadMotionLevel } from "@/lib/motion";
import { applyTheme, getStoredTheme } from "@/lib/themeMode";

let installed = false;

export function applyMenuPanelAppearance(): void {
  applyTheme(getStoredTheme());
  // The motion level before the first frame (SPEC_MOTION_LEVELS.md, НС5).
  if (installed) reloadMotionLevel();
  else installMotionLevel();
  installed = true;
  applyElementRadius(getStoredElementRadius());
  applyDensity(getStoredDensity());
  applyInterfaceFont(getStoredInterfaceFont());
  applyContentFont(getStoredContentFont());
}

/** The source window's dev button style (src/lib/buttonStyle.ts). */
export function applyMenuPanelButtons(style: string | null): void {
  if (style === null) document.documentElement.removeAttribute("data-buttons");
  else document.documentElement.setAttribute("data-buttons", style);
}
