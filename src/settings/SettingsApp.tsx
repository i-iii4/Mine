// The settings window (SPEC_SETTINGS_WINDOW.md; made anew by the user's
// request of 29.12.2026), in the form of the Mac's own: the navigation on the
// left from the window's top edge, with the traffic lights in it, and the page
// chosen there on the right. A page is the app's, General or Shortcuts, or one
// space's.

import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ELEMENT_VIEW_STORAGE_KEY, reloadElementView } from "@/lib/elementView";
import { useNativeWindowChromeSurface } from "@/lib/nativeWindowChromeSurface";
import {
  adoptSettingsChange,
  SETTINGS_CHANGED_EVENT,
  type SettingsChangedPayload,
} from "@/lib/settingsChanged";
import { FoundSettingContext, type FoundSetting } from "./foundSetting";
import { GeneralPage } from "./GeneralPage";
import { PageStepsContext, usePageHistory } from "./pageHistory";
import { SettingsNav } from "./SettingsNav";
import type { SettingsNavPage } from "./settingsIndex";
import { ShortcutsPage } from "./ShortcutsPage";
import { SpacePage } from "./SpacePage";
import { spaceKey, useSpaces } from "./useSpaces";

const GENERAL: SettingsNavPage = { kind: "general" };
const SHORTCUTS: SettingsNavPage = { kind: "shortcuts" };

/** ⌘/ asks for this page; everything else opens the window on General. */
const SHORTCUTS_SECTION = "shortcuts";

function initialPage(): SettingsNavPage {
  return new URLSearchParams(window.location.search).get("section") === SHORTCUTS_SECTION ? SHORTCUTS : GENERAL;
}

export function SettingsApp() {
  const { chosen, visit, steps } = usePageHistory(initialPage);
  const [found, setFound] = useState<FoundSetting | null>(null);
  const list = useSpaces();
  const { spaces, reload } = list;

  const latestVisit = useRef(visit);
  useEffect(() => { latestVisit.current = visit; });

  // An already-open window is told of ⌘/, since its URL was decided when it
  // was created.
  useEffect(() => {
    const unlisten = listen<string>("settings-section", (event) => {
      if (event.payload === SHORTCUTS_SECTION) latestVisit.current(SHORTCUTS);
    });
    return () => { void unlisten.then((stop) => stop()); };
  }, []);

  // The view elements open in is chosen by the open element's own buttons too
  // (SPEC_ELEMENT_PEEK.md, О9): the value the tab stored is adopted and read
  // again, so the page shows what the tab does.
  useEffect(() => {
    const unlisten = listen<SettingsChangedPayload>(SETTINGS_CHANGED_EVENT, (event) => {
      if (event.payload.key !== ELEMENT_VIEW_STORAGE_KEY) return;
      adoptSettingsChange(event.payload);
      reloadElementView();
    });
    return () => { void unlisten.then((stop) => stop()); };
  }, []);

  // The setting the search led to stays lit until the person's next press.
  useEffect(() => {
    if (found === null) return;
    const goOn = () => setFound(null);
    window.addEventListener("pointerdown", goOn, true);
    window.addEventListener("keydown", goOn, true);
    return () => {
      window.removeEventListener("pointerdown", goOn, true);
      window.removeEventListener("keydown", goOn, true);
    };
  }, [found]);

  // The native window's background follows the chrome token, as every
  // window's does.
  useNativeWindowChromeSurface("--chrome");

  const space = chosen.kind === "space" ? spaces?.find((candidate) => spaceKey(candidate) === chosen.key) : undefined;
  // The page of a space that left the list gives way to the first one's.
  const left = chosen.kind === "space" && spaces !== null && space === undefined;
  const shown = left ? spaces[0] : space;
  const page: SettingsNavPage | null = chosen.kind !== "space" ? chosen
    : shown ? { kind: "space", key: spaceKey(shown) } : left ? GENERAL : null;

  const listed = (visited: SettingsNavPage) =>
    visited.kind !== "space" || spaces?.some((candidate) => spaceKey(candidate) === visited.key) === true;

  const choose = (next: SettingsNavPage) => {
    visit(next);
    // A folder may have come back or gone since the list was read.
    if (next.kind === "space") void reload();
  };

  return (
    <div data-settings-window="" className="flex h-screen w-screen text-foreground">
      <SettingsNav
        page={page}
        list={list}
        onChoose={choose}
        onFind={(result) => {
          choose(result.page);
          setFound(result.setting === undefined ? null : { setting: result.setting });
        }}
      />
      {/* The navigation is glass over what lies under the window
          (SPEC_GLASS_MENUS.md, ГМ11); the page is not. */}
      <div className="flex min-w-0 flex-1 bg-background">
        <FoundSettingContext value={found}>
          <PageStepsContext value={steps(page, listed)}>
            {page?.kind === "general" && <GeneralPage />}
            {page?.kind === "shortcuts" && <ShortcutsPage />}
            {page?.kind === "space" && shown && (
              <SpacePage
                key={spaceKey(shown)}
                space={shown}
                isOpen={shown.vault_id !== null && list.openIds.has(shown.vault_id)}
                onRename={list.rename}
                onRemove={(path) => void list.remove(path)}
              />
            )}
          </PageStepsContext>
        </FoundSettingContext>
      </div>
    </div>
  );
}
