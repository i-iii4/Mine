/**
 * Sets every `style` attribute under `root` again through the CSSOM. The app's
 * CSP carries a nonce (ARCHITECTURE.md, 078), and with a nonce WebKit applies
 * no `style` attribute the HTML parser meets: the attribute stays in the
 * markup, its rules do not. Styles set through `element.style` are not
 * checked, so this gives them back.
 */
export function applyMarkupStyles(root: Element): void {
  for (const node of root.querySelectorAll<HTMLElement | SVGElement>("[style]")) {
    const text = node.getAttribute("style") ?? "";
    node.style.cssText = text;
  }
}
