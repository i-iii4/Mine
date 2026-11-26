// The collections an element's menu shows it in (SPEC_DEEP_AUDIT.md, Е6.12).
//
// From the first frame: the collections the feed knows for the element. While
// the menu is open, the element's file is read again, and what it says replaces
// them; a read that fails leaves them. Before 13.10.2026 the menu showed the
// element in no collection until the read answered, and a failed read was an
// unhandled rejection.

import { useEffect, useState } from "react";
import { getElement } from "@/lib/commands";
import type { IndexedElement, LightElement } from "@/types";

export function useElementMembership(element: LightElement | IndexedElement, active: boolean): string[] {
  const known = "tags" in element ? element.tags : element.collections;
  const [read, setRead] = useState<{ slug: string; tags: string[] } | null>(null);

  useEffect(() => {
    if (!active) return;
    let current = true;
    getElement(element.slug).then(
      (full) => {
        if (current && full) setRead({ slug: element.slug, tags: full.tags });
      },
      // The menu keeps what the feed knows; a change made from it reads the
      // file itself and reports its own failure.
      () => {
        if (current) setRead(null);
      },
    );
    return () => {
      current = false;
    };
  }, [active, element.slug]);

  return read !== null && read.slug === element.slug ? read.tags : known;
}
