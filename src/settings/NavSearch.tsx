// The search over the settings window's navigation: a field that stays in
// sight, and what it finds in the navigation's place. The arrows walk the
// results from the field, Enter opens the lit one, Escape gives the
// navigation back.

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Keyboard, Search, Settings, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MenuIconSlot } from "@/components/ui/menu-icon-slot";
import { cn } from "@/lib/utils";
import { DissolvingScroll, OneLine } from "./SettingsPage";
import { searchSettings, type SearchResult, type SearchResults } from "./settingsIndex";
import type { Spaces } from "./useSpaces";

// The looks the navigation and what the search finds share.
/** A row: its name in the page's own text, the chosen one on the active
 *  plate. 28px and the 4 between rows make the 32px step the
 *  menus have, and System Settings' sidebar. */
export const NAV_ROW_CLASSES =
  "flex h-7 w-full shrink-0 items-center gap-s2 rounded-1 px-plate text-left font-sans text-base "
  + "focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ring";
/** The name over rows: smaller and in the second step, so it is read as no
 *  row. */
export const NAV_HEADING_CLASSES = "flex h-7 min-w-0 shrink-0 items-center px-plate text-sm text-muted-foreground";
export const NAV_GROUP_CLASSES = "flex shrink-0 flex-col gap-s1";

/** The icon of a page of the app, on the magnifier's edge. A row without one
 *  starts there with its name, as a menu's group without icons does. */
export function NavIcon({ kind }: { kind?: string }) {
  const Icon = kind === "general" ? Settings : kind === "shortcuts" ? Keyboard : null;
  return Icon && <MenuIconSlot><Icon className="size-[13px] text-muted-foreground" /></MenuIconSlot>;
}

function ResultRow({
  id,
  result,
  lit,
  onChoose,
}: {
  id: string;
  result: SearchResult;
  lit: boolean;
  onChoose: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (lit) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [lit]);
  return (
    <div
      ref={row}
      id={id}
      role="option"
      aria-selected={lit}
      // The keyboard stays in the field.
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onChoose}
      className={cn(NAV_ROW_CLASSES, lit && "state-active", result.unavailable ? "text-tertiary-foreground" : "text-foreground")}
    >
      <NavIcon kind={result.setting === undefined ? result.page.kind : undefined} />
      <OneLine dissolve text={result.label} />
      {result.unavailable && <span className="sr-only">, unavailable</span>}
    </div>
  );
}

export function NavSearch({
  list,
  onChoose,
  children,
}: {
  list: Spaces;
  onChoose: (result: SearchResult) => void;
  /** The navigation, in sight while nothing is typed. */
  children: ReactNode;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [lit, setLit] = useState(0);
  const { spaces } = list;
  const found = useMemo((): SearchResults | null => searchSettings(query, spaces ?? []), [query, spaces]);
  const flat = found ? [...found.pages, ...found.groups.flatMap(({ results }) => results)] : [];
  const litIndex = Math.min(lit, flat.length - 1);
  const optionId = (index: number) => `${id}-${index}`;

  const search = (next: string) => {
    setQuery(next);
    setLit(0);
  };
  const choose = (index: number) => {
    const result = flat[index];
    if (!result) return;
    setLit(index);
    onChoose(result);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0 && flat.length > 0) setLit(Math.max(0, Math.min(flat.length - 1, litIndex + step)));
    else if (event.key === "Enter") choose(litIndex);
    else if (event.key === "Escape" && query !== "") search("");
    else return;
    event.preventDefault();
  };

  const row = (result: SearchResult, index: number) => (
    <ResultRow
      key={`${result.setting ?? ""}:${"key" in result.page ? result.page.key : result.page.kind}`}
      id={optionId(index)}
      result={result}
      lit={index === litIndex}
      onChoose={() => choose(index)}
    />
  );
  // Where each group begins among all the results.
  let before = found?.pages.length ?? 0;

  return (
    <>
      <div className="shrink-0 px-s2 pb-s1 pt-s2">
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-s2 top-[7.5px] size-[13px] text-muted-foreground" />
          <Input
            ref={field}
            role="combobox"
            aria-label="Search settings"
            aria-autocomplete="list"
            aria-expanded={found !== null}
            aria-controls={found ? id : undefined}
            aria-activedescendant={litIndex >= 0 ? optionId(litIndex) : undefined}
            placeholder="Search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => search(event.target.value)}
            onKeyDown={onKeyDown}
            // The caret alone tells the focus, as in every search field of the
            // app: the frame stays as it was. As tall as a row below it.
            className={cn("h-7 bg-transparent pl-7 focus-visible:border-input", query === "" ? "pr-2" : "pr-8")}
          />
          {query !== "" && (
            <Button
              variant="chrome"
              size="chrome-icon"
              aria-label="Clear search"
              // The plate stands 2px off the field's edge on its three sides.
              className="absolute inset-y-0 right-0.5 h-auto!"
              onClick={() => {
                search("");
                field.current?.focus();
              }}
            >
              <X />
            </Button>
          )}
        </div>
      </div>
      {found === null ? children : flat.length === 0 ? (
        <div className="px-s2"><p role="status" className={cn(NAV_ROW_CLASSES, "text-muted-foreground")}>No results</p></div>
      ) : (
        <DissolvingScroll id={id} role="listbox" aria-label="Search results" className="flex scroll-py-s2 flex-col gap-s3 px-s2 pb-s2">
          {found.pages.length > 0 && <div className={NAV_GROUP_CLASSES}>{found.pages.map(row)}</div>}
          {found.groups.map(({ heading, results }) => {
            const first = before;
            before += results.length;
            return (
              <div key={heading} role="group" aria-labelledby={`${id}-${heading}`} className={NAV_GROUP_CLASSES}>
                <p id={`${id}-${heading}`} className={NAV_HEADING_CLASSES}><OneLine dissolve text={heading} /></p>
                {results.map((result, index) => row(result, first + index))}
              </div>
            );
          })}
        </DissolvingScroll>
      )}
    </>
  );
}
