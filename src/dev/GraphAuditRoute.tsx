import { useCallback, useEffect, useMemo, useState } from "react";
import { GraphView } from "@/components/GraphView";
import type { GraphPreferences } from "@/lib/graphPreferences";
import type { GraphCollectionEntry } from "@/lib/graphCollectionEntry";
import type {
  GraphLink,
  GraphNode,
  GraphOptions,
  GraphScope,
  GraphSnapshot,
  LightElement,
} from "@/types";

declare global {
  interface Window {
    __MINE_GRAPH_AUDIT__?: {
      loadCount: number;
      mountedAtMs: number;
      lastScope: GraphScope | null;
      lastOptions: GraphOptions | null;
      activatedSlug: string | null;
      /** Renames the graph's collection menu saved, in order. */
      renamed: Array<{ from: string; to: string }>;
      /** Collections whose deletion was confirmed. */
      deleted: string[];
    };
  }
}

function freshGraphAudit(): NonNullable<Window["__MINE_GRAPH_AUDIT__"]> {
  return {
    loadCount: 0,
    mountedAtMs: performance.now(),
    lastScope: null,
    lastOptions: null,
    activatedSlug: null,
    renamed: [],
    deleted: [],
  };
}

const AUDIT_ELEMENT_COUNT = 48;
const AUDIT_COLLECTIONS = [
  "Design",
  "Typography",
  "Research",
  "Interfaces",
  "Archives",
  "Systems",
] as const;
const AUDIT_VAULT_PATH = "/tmp/mine-graph-audit";
const AUDIT_THUMBS_PATH = "/graph-audit/thumbs";
const AUDIT_GRAPH_PREFERENCES: GraphPreferences = {
  include_wikilinks: true,
  include_related_notes: true,
};
// Both extra kinds off, as the graph's panel turns them off (SPEC_GRAPH_VIEW.md,
// «Панель графа»): the audit checks the lines go and the layout stays.
const AUDIT_NO_EXTRA_LINKS: GraphPreferences = {
  include_wikilinks: false,
  include_related_notes: false,
};

function auditElement(index: number): LightElement {
  const slug = `graph-element-${index}`;
  return {
    id: 200_000 + index,
    slug,
    element_kind: index % 4 === 0 ? "media" : "article",
    frontmatter_type: index % 4 === 0 ? "image" : "article",
    title: `Graph audit element ${index + 1}`,
    content_heading: null,
    display_title: null,
    fallback_label: `Graph audit element ${index + 1}`,
    url: `https://example.test/graph/${index}`,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-07-10T00:00:00Z",
    width: 960,
    height: 960,
    author: index % 3 === 0 ? "Mine audit" : null,
    body: `Deterministic graph audit content ${index + 1}.`,
    preview_text: `Deterministic graph audit content ${index + 1}.`,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: JSON.stringify({
      kind: "image",
      primary_preview_path: `${slug}.preview-0.jpg`,
      width: 960,
      height: 960,
      tiles: [],
      overflow_count: 0,
    }),
    feed_playback: null,
    search_match: null,
  collections: [],
  };
}

function auditElementNode(element: LightElement): GraphNode {
  return {
    id: `element:${element.slug}`,
    kind: "element",
    label: element.title ?? element.slug,
    slug: element.slug,
    collection_ref: null,
    element_kind: element.element_kind,
    frontmatter_type: element.frontmatter_type,
    thumbnail: null,
    preview_manifest: element.preview_manifest,
    degree: 0,
  };
}

function auditCollectionNode(collection: string): GraphNode {
  return {
    id: `collection:${collection}`,
    kind: "collection",
    label: collection,
    slug: null,
    collection_ref: collection,
    element_kind: null,
    frontmatter_type: null,
    thumbnail: null,
    preview_manifest: null,
    degree: 0,
  };
}

/** Why a collection could not be called `name` (renamed from `tag`): the
 *  name of another collection is taken, as the backend's check says it. */
function auditNameRefusal(collections: readonly string[], tag: string, name: string): string | null {
  return name !== tag && collections.includes(name)
    ? `A collection named \u201c${name}\u201d already exists`
    : null;
}

function auditLinks(elements: LightElement[], collections: readonly string[]): GraphLink[] {
  const links: GraphLink[] = [];
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index]!;
    const collection = collections[index % collections.length]!;
    links.push({
      id: `membership:${collection}:${element.slug}`,
      kind: "collection_membership",
      source: `collection:${collection}`,
      target: `element:${element.slug}`,
      directed: false,
      count: 1,
      target_ref: null,
    });
    const next = elements[(index + 1) % elements.length]!;
    links.push({
      id: `wikilink:${element.slug}:${next.slug}`,
      kind: "wikilink",
      source: `element:${element.slug}`,
      target: `element:${next.slug}`,
      directed: true,
      count: 1,
      target_ref: next.slug,
    });
    if (index % 3 === 0) {
      const related = elements[(index + 7) % elements.length]!;
      links.push({
        id: `related:${element.slug}:${related.slug}`,
        kind: "related_note",
        source: `element:${element.slug}`,
        target: `element:${related.slug}`,
        directed: true,
        count: 1,
        target_ref: `${related.slug}#audit`,
      });
    }
  }
  return links;
}

function graphAuditSnapshot(
  elements: LightElement[],
  collections: readonly string[],
  scope: GraphScope,
  options: GraphOptions,
): GraphSnapshot {
  const allNodes = [
    ...elements.map(auditElementNode),
    ...collections.map(auditCollectionNode),
  ];
  // Membership is always drawn, as the backend draws it (SPEC_GRAPH_VIEW.md,
  // «Панель графа»).
  const allLinks = auditLinks(elements, collections).filter((link) => {
    if (link.kind === "collection_membership") return true;
    if (link.kind === "wikilink") return options.include_wikilinks;
    return options.include_related_notes;
  });

  let selected = new Set(allNodes.map((node) => node.id));
  if (scope.kind === "current_route" && scope.collection_ref) {
    const collectionId = `collection:${scope.collection_ref}`;
    selected = new Set([collectionId]);
    for (const link of allLinks) {
      if (link.source === collectionId) selected.add(link.target);
    }
  }

  const links = allLinks.filter((link) => selected.has(link.source) && selected.has(link.target));
  const degrees = new Map<string, number>();
  for (const link of links) {
    degrees.set(link.source, (degrees.get(link.source) ?? 0) + 1);
    degrees.set(link.target, (degrees.get(link.target) ?? 0) + 1);
  }
  const nodes = allNodes
    .filter((node) => selected.has(node.id))
    .map((node) => ({ ...node, degree: degrees.get(node.id) ?? 0 }));
  const libraryScope = scope.kind === "library";

  return {
    generation: 1,
    nodes,
    links,
    total_elements: nodes.filter((node) => node.kind === "element").length,
    total_collections: nodes.filter((node) => node.kind === "collection").length,
    current_collection: scope.collection_ref,
    truncated: libraryScope,
    truncation_reason: libraryScope ? "large_library" : null,
    can_materialize_full: false,
    visible_nodes: nodes.length,
    visible_links: links.length,
    total_nodes: 8_000,
    total_links: 12_000,
  };
}

export function GraphAuditRoute() {
  const elements = useMemo(
    () => Array.from({ length: AUDIT_ELEMENT_COUNT }, (_, index) => auditElement(index)),
    [],
  );
  const thumbVersions = useMemo(() => new Map<string, number>(), []);
  const [currentCollection, setCurrentCollection] = useState<string | undefined>(undefined);
  const [activatedSlug, setActivatedSlug] = useState<string | null>(null);
  const [graphPreferences, setGraphPreferences] = useState(AUDIT_GRAPH_PREFERENCES);
  // Where a collection the graph on screen does not hold enters it, as the
  // Settings window chooses it (SPEC_GRAPH_VIEW.md, ВК1–ВК8).
  const [collectionEntry, setCollectionEntry] = useState<GraphCollectionEntry>("center");
  // The collections' names: a rename from a pill's menu changes them, as the
  // backend renames a page (SPEC_GRAPH_VIEW.md, «Меню коллекции и
  // переименование на месте»).
  const [collections, setCollections] = useState<readonly string[]>(AUDIT_COLLECTIONS);
  const extraLinksShown = graphPreferences.include_wikilinks;

  // Installed during render, not in a mount effect: child effects run before
  // parent effects, so GraphView's first snapshot load fires before a mount
  // effect here could create the counter — which is why every failure
  // diagnostic used to report `loadCount: 0` regardless of what actually
  // happened. A probe that lies in exactly the interesting case is worse than
  // no probe.
  useState(() => {
    window.__MINE_GRAPH_AUDIT__ = freshGraphAudit();
    return null;
  });

  const loadSnapshot = useCallback(async (scope: GraphScope, options: GraphOptions) => {
    // Lazily reinstalled rather than assumed: StrictMode mounts, cleans up and
    // remounts effects, and the cleanup below deletes the object installed at
    // render time — a load arriving after that cycle must still be counted.
    const audit = (window.__MINE_GRAPH_AUDIT__ ??= freshGraphAudit());
    audit.loadCount += 1;
    audit.lastScope = scope;
    audit.lastOptions = options;
    return graphAuditSnapshot(elements, collections, scope, options);
  }, [elements, collections]);

  const renameCollection = useCallback(async (tag: string, name: string) => {
    const refusal = auditNameRefusal(collections, tag, name);
    if (refusal !== null) throw new Error(refusal);
    setCollections((current) => current.map((collection) => (collection === tag ? name : collection)));
    window.__MINE_GRAPH_AUDIT__?.renamed.push({ from: tag, to: name });
    return name;
  }, [collections]);
  const checkCollectionName = useCallback(
    async (tag: string, name: string) => auditNameRefusal(collections, tag, name),
    [collections],
  );

  useEffect(() => {
    const requestedTheme = new URLSearchParams(window.location.search).get("theme");
    if (requestedTheme === "dark" || requestedTheme === "light") {
      document.documentElement.setAttribute("data-theme", requestedTheme);
    }
    return () => {
      delete window.__MINE_GRAPH_AUDIT__;
    };
  }, []);

  useEffect(() => {
    if (window.__MINE_GRAPH_AUDIT__) {
      window.__MINE_GRAPH_AUDIT__.activatedSlug = activatedSlug;
    }
  }, [activatedSlug]);

  return (
    <main
      className="relative h-screen w-screen overflow-hidden bg-background text-foreground"
      data-graph-audit-route=""
    >
      <GraphView
        currentCollection={currentCollection}
        vaultPath={AUDIT_VAULT_PATH}
        thumbsRootPath={AUDIT_THUMBS_PATH}
        loadedElements={elements}
        thumbVersions={thumbVersions}
        graphPreferences={graphPreferences}
        collectionEntry={collectionEntry}
        loadSnapshot={loadSnapshot}
        onOpenElement={(element) => setActivatedSlug(element.slug)}
        onOpenElementMenu={() => undefined}
        onNavigateCollection={(collectionRef) => setCurrentCollection(collectionRef)}
        onRenameCollection={renameCollection}
        onCheckCollectionName={checkCollectionName}
        onDeleteCollection={(tag) => window.__MINE_GRAPH_AUDIT__?.deleted.push(tag)}
      />
      <button
        type="button"
        className="absolute right-3 bottom-3 z-30 h-7 border bg-chrome px-2 text-sm text-foreground"
        data-graph-audit-route-switch=""
        onClick={() => setCurrentCollection((current) => current ? undefined : "Design")}
      >
        {currentCollection ? "Library audit" : "Collection audit"}
      </button>
      <button
        type="button"
        className="absolute right-3 bottom-12 z-30 h-7 border bg-chrome px-2 text-sm text-foreground"
        data-graph-audit-links=""
        onClick={() => setGraphPreferences(extraLinksShown ? AUDIT_NO_EXTRA_LINKS : AUDIT_GRAPH_PREFERENCES)}
      >
        {extraLinksShown ? "Hide extra links" : "Show extra links"}
      </button>
      {/* The next collection by name, as the sidebar or ⌘⌥↓ opens one: from
          Everything the first, from a collection the one after it. */}
      <button
        type="button"
        className="absolute right-3 bottom-21 z-30 h-7 border bg-chrome px-2 text-sm text-foreground"
        data-graph-audit-next-collection=""
        onClick={() => setCurrentCollection((current) => (
          collections[(current === undefined ? -1 : collections.indexOf(current)) + 1] ?? collections[0]
        ))}
      >
        Next collection
      </button>
      <button
        type="button"
        className="absolute right-3 bottom-30 z-30 h-7 border bg-chrome px-2 text-sm text-foreground"
        data-graph-audit-collection-entry={collectionEntry}
        onClick={() => setCollectionEntry((current) => (current === "center" ? "pan" : "center"))}
      >
        {collectionEntry === "center" ? "Enter: center" : "Enter: pan"}
      </button>
    </main>
  );
}
