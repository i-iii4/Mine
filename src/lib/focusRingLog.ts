// The browser's focus ring, where it shows, written to Mine's log
// (DESIGN_SYSTEM.md, «Своя рамка фокуса у каждого элемента»; 21.11.2026).
// Every element that can take the focus has a focus look of its own, and
// `scripts/focus-ring-audit.mjs` holds the rule on the ways it knows. A ring
// the person still sees (a blue frame round an open card's article, 21.11.2026,
// not reproduced by the audit) comes by a way the audit does not know: the
// log names the element and what brought the ring, so the way can be found
// and played in the audit.
//
// WebKit draws the ring for a computed `outline-style: auto`. It turns
// `:focus-visible` on as the focus comes, or at a key pressed while the
// element holds it, so the page looks at both moments: the focus coming
// (`focusin`) and a key let go (`keyup`, once WebKit has handled the key).
// One reading of the focused element's style each time, nothing polled. An
// element is named once per focus. The line holds no text of the page: the
// tag, the role, the tab index, the names of the data attributes and the
// classes, of the element and of its two nearest ancestors with data
// attributes.

import { logFailure } from "./appLog";
import { lastInputIsKey } from "./motionInput";

/** The words that open the line in Mine.log. */
export const FOCUS_RING_LOG = "Browser focus ring";

const CLASS_CHARS = 80;

function describeOne(element: Element): string {
  const role = element.getAttribute("role");
  const tabIndex = element.getAttribute("tabindex");
  const data = [...element.attributes]
    .filter((attribute) => attribute.name.startsWith("data-"))
    .map((attribute) => `[${attribute.name}]`)
    .join("");
  const classes = (element.getAttribute("class") ?? "").trim().slice(0, CLASS_CHARS);
  return `${element.tagName.toLowerCase()}${role ? `[role=${role}]` : ""}${tabIndex !== null ? `[tabindex=${tabIndex}]` : ""}${data}${classes ? ` .${classes}` : ""}`;
}

/** The element and where it stands: its two nearest ancestors that carry
 *  data attributes. */
export function describeFocusElement(element: Element): string {
  const places: string[] = [];
  for (let parent = element.parentElement; parent && places.length < 2; parent = parent.parentElement) {
    if ([...parent.attributes].some((attribute) => attribute.name.startsWith("data-"))) places.push(describeOne(parent));
  }
  return [describeOne(element), ...places.map((place) => `in ${place}`)].join(" ");
}

function keyName(event: KeyboardEvent): string {
  // A named key (Shift, Escape, ArrowDown, F5) says itself; anything else,
  // an emoji of two UTF-16 units or a composed letter among them, could carry
  // what the person typed.
  return /^[A-Z][A-Za-z0-9]+$/.test(event.key) ? event.key : "a character key";
}

/**
 * Starts writing the browser's ring to the log, in `target`'s document.
 * Returns the function that stops.
 */
export function installFocusRingLog(target: Window = window): () => void {
  const doc = target.document;
  /** The element named last: once per focus. */
  let named: Element | null = null;

  const look = (element: Element, cause: string) => {
    if (element === named || element === doc.body || element === doc.documentElement) return;
    if (target.getComputedStyle(element).outlineStyle !== "auto") return;
    named = element;
    logFailure(FOCUS_RING_LOG, `${describeFocusElement(element)}, ${cause}`);
  };

  const onFocusIn = (event: FocusEvent) => {
    named = null;
    if (!(event.target instanceof Element)) return;
    const from = event.relatedTarget instanceof Element ? describeOne(event.relatedTarget) : "outside the page";
    look(event.target, `as the focus came from ${from}, the last input ${lastInputIsKey() ? "a key" : "the pointer"}`);
  };

  const onKeyUp = (event: KeyboardEvent) => {
    const focused = doc.activeElement;
    if (focused) look(focused, `after the key ${keyName(event)}`);
  };

  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("keyup", onKeyUp, true);
  return () => {
    doc.removeEventListener("focusin", onFocusIn, true);
    doc.removeEventListener("keyup", onKeyUp, true);
  };
}
