// The settings of the whole app. Each choice is applied on this page, kept in
// its own key and announced to every other page.

import { useState } from "react";
import {
  BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY,
  getStoredBottomActionBarHidden,
} from "@/lib/bottomActionBarVisibility";
import { applyDensity, DENSITY_STEPS, DENSITY_STORAGE_KEY, useDensity } from "@/lib/density";
import {
  applyElementRadius,
  ELEMENT_RADIUS_OPTIONS,
  ELEMENT_RADIUS_STORAGE_KEY,
  getStoredElementRadius,
  type ElementRadius,
} from "@/lib/elementRadius";
import { chooseMotionLevel, MOTION_LEVEL_STORAGE_KEY, useMotionLevel, type MotionLevel } from "@/lib/motion";
import {
  ELEMENT_VIEW_STORAGE_KEY,
  PEEK_WIDTH_STORAGE_KEY,
  setElementView,
  setPeekWidth,
  useElementView,
  usePeekWidth,
  type ElementView,
  type PeekWidth,
} from "@/lib/elementView";
import { broadcastSettingsChange } from "@/lib/settingsChanged";
import { applyTheme, getStoredTheme, THEME_STORAGE_KEY, type ThemeMode } from "@/lib/themeMode";
import {
  setToolbarButtons,
  TOOLBAR_BUTTONS,
  TOOLBAR_BUTTONS_LABELS,
  TOOLBAR_BUTTONS_STORAGE_KEY,
  useToolbarButtons,
  type ToolbarButtons,
} from "@/lib/toolbarButtons";
import { SettingsGroup, SettingsPage } from "./SettingsPage";
import { UpdatesGroup } from "./UpdatesGroup";
import { ChoiceRow, SwitchRow, type ChoiceOption } from "./ValueControls";

const THEMES: readonly ChoiceOption<ThemeMode>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const MOTIONS: readonly ChoiceOption<MotionLevel>[] = [
  { value: "full", label: "Full" },
  { value: "minimal", label: "Minimal" },
  { value: "off", label: "Off" },
];

const TOOLBAR_LOOKS: readonly ChoiceOption<ToolbarButtons>[] =
  TOOLBAR_BUTTONS.map((value) => ({ value, label: TOOLBAR_BUTTONS_LABELS[value] }));

const SPACINGS = DENSITY_STEPS.map((value) => ({ value, label: String(value) }));

const CORNERS: readonly ChoiceOption<ElementRadius>[] =
  ELEMENT_RADIUS_OPTIONS.map((value) => ({ value, label: value === 0 ? "Square" : "Round" }));

/** How an element opens, and how wide its Peek window is (SPEC_ELEMENT_PEEK.md,
 *  О1, О3). */
const VIEWS: readonly ChoiceOption<ElementView>[] = [
  { value: "full", label: "Full page" },
  { value: "peek", label: "Peek" },
];

const PEEK_WIDTHS: readonly ChoiceOption<PeekWidth>[] = [
  { value: "fit", label: "Fit element" },
  { value: "fill", label: "Fill" },
];

export function GeneralPage() {
  const [theme, setTheme] = useState<ThemeMode>(getStoredTheme);
  const [bottomBarHidden, setBottomBarHidden] = useState(getStoredBottomActionBarHidden);
  const [corners, setCorners] = useState<ElementRadius>(getStoredElementRadius);
  // The level in force, the system's choice included, heard as it changes
  // (SPEC_MOTION_LEVELS.md, НС1, НС3).
  const motion = useMotionLevel();
  const toolbarButtons = useToolbarButtons();
  const spacing = useDensity();
  // Heard as it changes: the open element's own buttons choose it too (О9).
  const view = useElementView();
  const peekWidth = usePeekWidth();

  return (
    <SettingsPage title="General">
      <SettingsGroup heading="Appearance">
        <ChoiceRow setting="theme" options={THEMES} value={theme} onChoose={(next) => {
          setTheme(next);
          applyTheme(next);
          broadcastSettingsChange(THEME_STORAGE_KEY);
        }} />
        {/* A pick is always stored, the system's own level too (НС2). */}
        <ChoiceRow setting="motion" options={MOTIONS} value={motion} onChoose={(next) => {
          chooseMotionLevel(next);
          broadcastSettingsChange(MOTION_LEVEL_STORAGE_KEY);
        }} />
        <ChoiceRow setting="toolbarButtons" options={TOOLBAR_LOOKS} value={toolbarButtons} onChoose={(next) => {
          setToolbarButtons(next);
          broadcastSettingsChange(TOOLBAR_BUTTONS_STORAGE_KEY);
        }} />
        <SwitchRow setting="bottomBar" on={!bottomBarHidden} onChange={(shown) => {
          setBottomBarHidden(!shown);
          localStorage.setItem(BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY, shown ? "false" : "true");
          broadcastSettingsChange(BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY);
        }} />
      </SettingsGroup>

      <SettingsGroup heading="Grid">
        <ChoiceRow setting="spacing" options={SPACINGS} value={spacing} onChoose={(next) => {
          applyDensity(next);
          broadcastSettingsChange(DENSITY_STORAGE_KEY);
        }} />
        <ChoiceRow setting="corners" options={CORNERS} value={corners} onChoose={(next) => {
          setCorners(next);
          applyElementRadius(next);
          broadcastSettingsChange(ELEMENT_RADIUS_STORAGE_KEY);
        }} />
        <ChoiceRow setting="openIn" options={VIEWS} value={view} onChoose={(next) => {
          setElementView(next);
          broadcastSettingsChange(ELEMENT_VIEW_STORAGE_KEY);
        }} />
        {view === "peek" && (
          <ChoiceRow setting="peekWidth" options={PEEK_WIDTHS} value={peekWidth} onChoose={(next) => {
            setPeekWidth(next);
            broadcastSettingsChange(PEEK_WIDTH_STORAGE_KEY);
          }} />
        )}
      </SettingsGroup>

      <UpdatesGroup />
    </SettingsPage>
  );
}
