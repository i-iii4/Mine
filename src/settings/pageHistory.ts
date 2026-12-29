// The pages the settings window went through, for the arrows before the
// page's name, which work as the tab bar's do (SPEC_TABS.md, В81): going to a
// page drops the ones ahead. The history lives as long as the window.

import { createContext, useState } from "react";
import type { SettingsNavPage } from "./settingsIndex";

interface Visited {
  current: SettingsNavPage;
  /** The pages each way, the nearest first. */
  behind: readonly SettingsNavPage[];
  ahead: readonly SettingsNavPage[];
}

/** What the arrows do; null where there is nowhere to go. */
export interface PageSteps {
  back: (() => void) | null;
  forward: (() => void) | null;
}

export const PageStepsContext = createContext<PageSteps>({ back: null, forward: null });

export function samePage(a: SettingsNavPage, b: SettingsNavPage): boolean {
  return a.kind === b.kind && (a.kind !== "space" || a.key === (b as typeof a).key);
}

/** Goes to `way[at]`: what was passed on the way lies the other way now. */
function walk(way: readonly SettingsNavPage[], at: number, from: SettingsNavPage, other: readonly SettingsNavPage[]) {
  return { way: way.slice(at + 1), other: [...way.slice(0, at).reverse(), from, ...other] };
}

export function usePageHistory(initial: () => SettingsNavPage) {
  const [visited, setVisited] = useState<Visited>(() => ({ current: initial(), behind: [], ahead: [] }));
  const { current, behind, ahead } = visited;

  return {
    chosen: current,
    visit: (page: SettingsNavPage) => setVisited((now) => (
      samePage(now.current, page) ? now : { current: page, behind: [now.current, ...now.behind], ahead: [] }
    )),
    /** The nearest page each way that `exists`, past the ones that would show
     *  `shown` again: a space that left the list has no page to go to. */
    steps: (shown: SettingsNavPage | null, exists: (page: SettingsNavPage) => boolean): PageSteps => {
      const leads = (page: SettingsNavPage) => exists(page) && !(shown && samePage(page, shown));
      const back = behind.find(leads);
      const forward = ahead.find(leads);
      return {
        back: back ? () => {
          const { way, other } = walk(behind, behind.indexOf(back), current, ahead);
          setVisited({ current: back, behind: way, ahead: other });
        } : null,
        forward: forward ? () => {
          const { way, other } = walk(ahead, ahead.indexOf(forward), current, behind);
          setVisited({ current: forward, behind: other, ahead: way });
        } : null,
      };
    },
  };
}
