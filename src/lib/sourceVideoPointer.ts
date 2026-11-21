// Whether the pointer is over a source video frame of this page, for the
// shell (SPEC_MEDIA_ASSET_ACTIONS.md, «Меню видео источника»).
//
// The source video plays in a frame of another origin: a right click in it
// never reaches the page. WebKit's own hit testing knows where the pointer
// is, and tells the page by the frame element's `pointerover` and
// `pointerout`: as the pointer moves, and as the page changes under a still
// pointer (an overlay shows over the frame or goes, the frame moves by a
// transform). So whatever covers or clips the frame is already counted. A
// right click the page itself receives is on the page, never in a frame of
// it, whatever the last report said. WebKit delivers these reports to the
// shell before it asks the shell to open the menu (probe of 21.11.2026).

import { reportSourceVideoPointer } from "./commands";

/** The frame under the pointer, if any. */
let hovered: Element | null = null;
/** What the shell holds, as sent; `null` after a failed report, so the next
 *  one goes whatever it says. */
let sent: boolean | null = null;

function tell(over: boolean) {
  if (over === sent) return;
  sent = over;
  reportSourceVideoPointer(over).catch((error: unknown) => {
    sent = null;
    console.error("Could not report the pointer over the source video:", error);
  });
}

/** Report the pointer over `frame`, the source video's frame element, while
 *  it is on the page; the returned function takes it off. */
export function trackSourceVideoFrame(frame: Element): () => void {
  const enter = () => {
    hovered = frame;
    tell(true);
  };
  const leave = () => {
    if (hovered !== frame) return;
    hovered = null;
    tell(false);
  };
  frame.addEventListener("pointerover", enter);
  frame.addEventListener("pointerout", leave);
  return () => {
    frame.removeEventListener("pointerover", enter);
    frame.removeEventListener("pointerout", leave);
    leave();
  };
}

/** The `contextmenu` the page replays for a right click the shell reported
 *  in a frame is no click on the page. */
let replaying = false;

/** Open the source video's menu on `surface` at the point of a right click
 *  the shell reported inside its frame, as the click itself would. */
export function replaySourceVideoContextMenu(surface: Element, x: number, y: number) {
  replaying = true;
  try {
    surface.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 2,
    }));
  } finally {
    replaying = false;
  }
}

document.addEventListener("contextmenu", () => {
  if (replaying) return;
  hovered = null;
  tell(false);
}, { capture: true });

// A document made again (a reload of the tab) starts with no frame under the
// pointer, whatever the document before it reported.
tell(false);
