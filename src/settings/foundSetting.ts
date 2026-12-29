// The setting the search led to: it comes into view and stands lit until the
// person goes on, so the eye finds it on the page.

import { createContext, useContext, useEffect, useRef, type RefObject } from "react";

/** One choice of a result; choosing the same one again is another. */
export interface FoundSetting {
  setting: string;
}

export const FoundSettingContext = createContext<FoundSetting | null>(null);

/** Whether the search led to `setting`, and the ref of what it brings into
 *  view. A row that comes later than its page, once its data is read, comes
 *  into view then. */
export function useFoundSetting<T extends HTMLElement>(setting: string | undefined): {
  ref: RefObject<T | null>;
  found: boolean;
} {
  const ref = useRef<T>(null);
  const target = useContext(FoundSettingContext);
  const mine = target !== null && target.setting === setting ? target : null;
  useEffect(() => {
    if (mine) ref.current?.scrollIntoView?.({ block: "center" });
  }, [mine]);
  return { ref, found: mine !== null };
}
