import { useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import {
  applyTheme,
  getStoredTheme,
  THEME_STORAGE_KEY,
  type ThemeMode,
} from "@/lib/themeMode";
import {
  BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY,
  getStoredBottomActionBarHidden,
} from "@/lib/bottomActionBarVisibility";
import {
  ELEMENT_RADIUS_OPTIONS,
  ELEMENT_RADIUS_STORAGE_KEY,
  applyElementRadius,
  getStoredElementRadius,
  type ElementRadius,
} from "@/lib/elementRadius";
import {
  broadcastSettingsChange,
} from "@/lib/settingsChanged";
import {
  chooseMotionLevel,
  MOTION_LEVEL_STORAGE_KEY,
  MOTION_LEVELS,
  useMotionLevel,
  type MotionLevel,
} from "@/lib/motion";
import { chooseMenuMode, menuMode } from "@/lib/menuMode";
import {
  chooseTopRowMaterial,
  getStoredTopRowMaterial,
  topRowGlassSupported,
} from "@/lib/topRowMaterial";
import { SettingRow } from "./SettingRow";

const THEME_OPTIONS = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

// What the Motion pill calls each level (SPEC_MOTION_LEVELS.md, НС1).
const MOTION_LABELS: Record<MotionLevel, string> = {
  full: "Full",
  minimal: "Minimal",
  off: "Off",
};

// The pill is keyed by strings; the radius stays numeric everywhere else.
const ELEMENT_RADIUS_CONTROL_OPTIONS = ELEMENT_RADIUS_OPTIONS.map((value) => ({
  value: String(value),
  label: value === 0 ? "Square" : String(value),
}));

export function AppearanceSection() {
  const [theme, setTheme] = useState<ThemeMode>(getStoredTheme);
  const [bottomActionBarHidden, setBottomActionBarHidden] = useState(
    getStoredBottomActionBarHidden,
  );
  const [elementRadius, setElementRadius] = useState<ElementRadius>(getStoredElementRadius);
  // On means the menus' own window, off the page (SPEC_MENU_WINDOW.md, МО33).
  const [menusBeyondEdges, setMenusBeyondEdges] = useState(() => menuMode() === "window");
  // On means the glass row, where this WebKit can draw it
  // (SPEC_GLASS_ROW.md, СР13, СР14).
  const [glassSupported] = useState(topRowGlassSupported);
  const [topRowGlass, setTopRowGlass] = useState(
    () => glassSupported && getStoredTopRowMaterial() === "glass",
  );
  // The level in force, the system's choice included, heard as it changes
  // (НС1, НС3).
  const motion = useMotionLevel();

  const handleThemeChange = (next: string) => {
    const mode = THEME_OPTIONS.find((option) => option.value === next)?.value;
    if (!mode) return;
    setTheme(mode);
    applyTheme(mode);
    broadcastSettingsChange(THEME_STORAGE_KEY);
  };

  // A pick is always stored, the system's own level too (НС2), and reaches
  // every page (НС4).
  const handleMotionChange = (next: string) => {
    const level = MOTION_LEVELS.find((candidate) => candidate === next);
    if (!level) return;
    chooseMotionLevel(level);
    broadcastSettingsChange(MOTION_LEVEL_STORAGE_KEY);
  };

  const handleBottomChange = (checked: boolean) => {
    setBottomActionBarHidden(checked);
    localStorage.setItem(BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY, checked ? "true" : "false");
    broadcastSettingsChange(BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY);
  };

  const handleMenusBeyondEdgesChange = (checked: boolean) => {
    setMenusBeyondEdges(checked);
    chooseMenuMode(checked ? "window" : "web");
  };

  const handleTopRowGlassChange = (checked: boolean) => {
    setTopRowGlass(checked);
    chooseTopRowMaterial(checked ? "glass" : "solid");
  };

  const handleElementRadiusChange = (raw: string) => {
    const value = Number(raw) as ElementRadius;
    setElementRadius(value);
    applyElementRadius(value);
    broadcastSettingsChange(ELEMENT_RADIUS_STORAGE_KEY);
  };

  return (
    <section className="flex flex-col gap-s3">
      <h1 className="text-base font-semibold">Appearance</h1>

      <SettingRow label="Theme">
        <Tabs value={theme} onValueChange={handleThemeChange} className="gap-0">
          <TabsList variant="chrome" size="panel" aria-label="Theme">
            {THEME_OPTIONS.map((option) => (
              <TabsTrigger key={option.value} value={option.value}>{option.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </SettingRow>

      <SettingRow label="Motion">
        <Tabs value={motion} onValueChange={handleMotionChange} className="gap-0">
          <TabsList variant="chrome" size="panel" aria-label="Motion">
            {MOTION_LEVELS.map((level) => (
              <TabsTrigger key={level} value={level}>{MOTION_LABELS[level]}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </SettingRow>

      <SettingRow
        label="Element corners"
        caption="Corner radius of elements and their images, in pixels"
      >
        <Tabs value={String(elementRadius)} onValueChange={handleElementRadiusChange} className="gap-0">
          <TabsList variant="chrome" size="panel" aria-label="Element corners">
            {ELEMENT_RADIUS_CONTROL_OPTIONS.map((option) => (
              <TabsTrigger key={option.value} value={option.value}>{option.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </SettingRow>

      <SettingRow
        label="Blur content under the top row"
        caption="The feed and the sidebar scroll under the row, as under a macOS toolbar"
      >
        <Checkbox
          aria-label="Blur content under the top row"
          checked={topRowGlass}
          disabled={!glassSupported}
          onCheckedChange={(checked) => handleTopRowGlassChange(checked === true)}
        />
      </SettingRow>

      <SettingRow
        label="Hide bottom menu"
        caption="Move the bottom action bar controls into the top chrome"
      >
        <Checkbox
          aria-label="Hide bottom menu"
          checked={bottomActionBarHidden}
          onCheckedChange={(checked) => handleBottomChange(checked === true)}
        />
      </SettingRow>

      <SettingRow
        label="Menus beyond window edges"
        caption="Menus can open past the edges of the Mine window"
      >
        <Checkbox
          aria-label="Menus beyond window edges"
          checked={menusBeyondEdges}
          onCheckedChange={(checked) => handleMenusBeyondEdgesChange(checked === true)}
        />
      </SettingRow>
    </section>
  );
}
