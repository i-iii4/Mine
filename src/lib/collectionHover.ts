// Which collections a hovered element is in, and which elements a hovered collection
// holds (SPEC_ELEMENT_STATES.md, С3 and С4).
//
// The pointer moves across elements and rows far faster than React should
// re-render the app, so the state lives in a tiny external store. An element or a
// sidebar row subscribes with a selector that returns one boolean, and only the
// ones whose answer changes render again.

import { useSyncExternalStore } from "react";
import type { ElementCollection } from "@/types";

/** Row key of the Everything row: every element is in it. */
export const EVERYTHING_ROW_KEY = "all";

const TAG_ROW_PREFIX = "tag:";

let tagsByElement = new Map<number, ReadonlySet<string>>();
let elementsByTag = new Map<string, ReadonlySet<number>>();
let hoveredElementId: number | null = null;
let hoveredRowKey: string | null = null;
const listeners = new Set<() => void>();

/** An element of the feed selection: the id keys memberships, the slug keys commands. */
export interface SelectedElement {
  id: number;
  slug: string;
}

/**
 * The feed selection as the sidebar sees it (SPEC_ELEMENT_STATES.md, С6): how many
 * selected elements each collection holds. Rebuilt only when the selection or the
 * memberships change, so a subscriber gets the same object until then.
 */
export interface ElementSelectionSummary {
  slugs: readonly string[];
  total: number;
  connectedByTag: ReadonlyMap<string, number>;
}

let selectedElements: readonly SelectedElement[] = [];
let selectionSummary: ElementSelectionSummary | null = null;

function rebuildSelectionSummary() {
  if (selectedElements.length === 0) {
    selectionSummary = null;
    return;
  }
  const connectedByTag = new Map<string, number>();
  for (const { id } of selectedElements) {
    for (const tag of tagsByElement.get(id) ?? []) {
      connectedByTag.set(tag, (connectedByTag.get(tag) ?? 0) + 1);
    }
  }
  selectionSummary = {
    slugs: selectedElements.map((element) => element.slug),
    total: selectedElements.length,
    connectedByTag,
  };
}

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Replace the membership pairs; they arrive with every taxonomy snapshot. */
export function setCollectionMemberships(pairs: readonly ElementCollection[]): void {
  const byElement = new Map<number, Set<string>>();
  const byTag = new Map<string, Set<number>>();
  for (const { element_id: elementId, tag } of pairs) {
    let tags = byElement.get(elementId);
    if (!tags) byElement.set(elementId, (tags = new Set()));
    tags.add(tag);
    let elements = byTag.get(tag);
    if (!elements) byTag.set(tag, (elements = new Set()));
    elements.add(elementId);
  }
  tagsByElement = byElement;
  elementsByTag = byTag;
  rebuildSelectionSummary();
  emit();
}

/** The elements selected in the feed; an empty list ends the selection. */
export function setSelectedElements(elements: readonly SelectedElement[]): void {
  const same =
    elements.length === selectedElements.length &&
    elements.every((element, index) => element.id === selectedElements[index]?.id);
  if (same) return;
  selectedElements = [...elements];
  rebuildSelectionSummary();
  emit();
}

/**
 * Connect or disconnect every selected element to a collection in the answers at
 * once, before the files change; the next taxonomy snapshot confirms it.
 */
export function applySelectionMembership(tag: string, connected: boolean): void {
  if (selectedElements.length === 0) return;
  const byElement = new Map(tagsByElement);
  const tagElements = new Set(elementsByTag.get(tag) ?? []);
  for (const { id } of selectedElements) {
    const tags = new Set(byElement.get(id) ?? []);
    if (connected) {
      tags.add(tag);
      tagElements.add(id);
    } else {
      tags.delete(tag);
      tagElements.delete(id);
    }
    byElement.set(id, tags);
  }
  const byTag = new Map(elementsByTag);
  byTag.set(tag, tagElements);
  tagsByElement = byElement;
  elementsByTag = byTag;
  rebuildSelectionSummary();
  emit();
}

/**
 * The element the pointer or the keyboard is attending to, or `null`. Pointer
 * answers arrive already calmed by the hover-intent engine (С7); the keyboard
 * sets its focused element directly.
 */
export function setHoveredElement(elementId: number | null): void {
  if (hoveredElementId === elementId) return;
  hoveredElementId = elementId;
  emit();
}

/** The sidebar row the pointer is attending to (`all` or `tag:<collection>`), or `null`. */
export function setHoveredCollectionRow(rowKey: string | null): void {
  const key = rowKey === EVERYTHING_ROW_KEY || rowKey?.startsWith(TAG_ROW_PREFIX) ? rowKey : null;
  if (hoveredRowKey === key) return;
  hoveredRowKey = key;
  emit();
}

/**
 * Whether a hovered collection row holds this element (С3). Everything holds every
 * element, so lighting the whole feed would say nothing: it lights none.
 */
export function isElementLitByCollection(elementId: number): boolean {
  if (hoveredRowKey === null || hoveredRowKey === EVERYTHING_ROW_KEY) return false;
  return elementsByTag.get(hoveredRowKey.slice(TAG_ROW_PREFIX.length))?.has(elementId) === true;
}

/** Whether the hovered element is in this row's collection (С4). */
export function isRowConnectedToHoveredElement(rowKey: string): boolean {
  if (hoveredElementId === null) return false;
  if (rowKey === EVERYTHING_ROW_KEY) return true;
  if (!rowKey.startsWith(TAG_ROW_PREFIX)) return false;
  return tagsByElement.get(hoveredElementId)?.has(rowKey.slice(TAG_ROW_PREFIX.length)) === true;
}

/** The feed selection as the sidebar sees it, or `null` without a selection (С6). */
export function getElementSelectionSummary(): ElementSelectionSummary | null {
  return selectionSummary;
}

export function useElementSelectionSummary(): ElementSelectionSummary | null {
  return useSyncExternalStore(subscribe, getElementSelectionSummary);
}

export function useElementLitByCollection(elementId: number): boolean {
  return useSyncExternalStore(subscribe, () => isElementLitByCollection(elementId));
}

export function useRowConnectedToHoveredElement(rowKey: string): boolean {
  return useSyncExternalStore(subscribe, () => isRowConnectedToHoveredElement(rowKey));
}

/** Test support: forget everything. */
export function resetCollectionHover(): void {
  tagsByElement = new Map();
  elementsByTag = new Map();
  hoveredElementId = null;
  hoveredRowKey = null;
  selectedElements = [];
  selectionSummary = null;
  emit();
}
