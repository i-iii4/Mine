function escapeCssAttributeValue(value: string): string {
  if (globalThis.CSS?.escape) {
    return globalThis.CSS.escape(value);
  }
  return value.replace(/["\\\n\r\f]/g, (char) => `\\${char}`);
}

export function elementSlugSelector(slug: string): string {
  return `[data-element-slug="${escapeCssAttributeValue(slug)}"]`;
}

export function findSlugNode(slug: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(elementSlugSelector(slug));
}
