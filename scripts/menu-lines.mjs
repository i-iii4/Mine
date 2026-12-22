// The lines of a menu, found by what is drawn (SPEC_GLASS_MENUS.md, ГМ9):
// every border, strip and cast hairline inside a menu's surface, whatever
// component drew it and whatever it calls itself. The frame of a button or
// of a field is that control's, not the menu's.
//
// Runs in the page: an audit puts its text there with `addInitScript`.

/** Every line inside the menu surface `surface`: what drew it, its colour
 *  and its box. */
export function menuLines(surface) {
  const CONTROL = "button, input, textarea, svg";
  /** A strip this thin is a line, not a plate. */
  const LINE_PX = 2;
  /** A strip shorter than this is a mark: a caret, a dot. */
  const LEAST_LENGTH_PX = 8;
  const seen = (color) => {
    const canvas = (menuLines.canvas ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true }));
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    return canvas.getImageData(0, 0, 1, 1).data[3] > 0;
  };
  const lines = [];
  for (const node of surface.querySelectorAll("*")) {
    if (node.closest(CONTROL) !== null) continue;
    const { x, y, width, height } = node.getBoundingClientRect();
    if (width === 0 || height === 0) continue;
    for (const part of [null, "::before", "::after"]) {
      const style = getComputedStyle(node, part);
      if (style.display === "none" || style.visibility === "hidden" || (part !== null && style.content === "none")) continue;
      const name = `${node.tagName.toLowerCase()}${part ?? ""} "${node.getAttribute("class") ?? ""}"`;
      for (const side of ["Top", "Right", "Bottom", "Left"]) {
        const color = style[`border${side}Color`];
        if (parseFloat(style[`border${side}Width`]) > 0 && seen(color)) {
          lines.push({ by: `${name}, its ${side.toLowerCase()} border`, color, x, y: side === "Bottom" ? y + height : y, right: x + width });
        }
      }
      if (parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== "none" && seen(style.outlineColor)) {
        lines.push({ by: `${name}, its outline`, color: style.outlineColor, x, y, right: x + width });
      }
      for (const color of style.boxShadow.match(/(?:rgba?|color|oklab|oklch)\([^)]*\)/g) ?? []) {
        if (seen(color)) lines.push({ by: `${name}, its shadow`, color, x, y, right: x + width });
      }
      const [wide, high] = part === null ? [width, height] : [parseFloat(style.width), parseFloat(style.height)];
      if (Math.min(wide, high) > LINE_PX || Math.max(wide, high) < LEAST_LENGTH_PX) continue;
      const painted = style.backgroundImage !== "none" ? style.backgroundImage : seen(style.backgroundColor) ? style.backgroundColor : null;
      if (painted !== null) lines.push({ by: `${name}, a strip`, color: painted, x, y: y + high / 2, right: x + wide });
    }
  }
  return lines;
}
