use anyhow::{Context, Result};
use mine_core::links::{LinkIndex, LinkResolution, LinkSyntax};
#[cfg(test)]
use rusqlite::params;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

use crate::domain::element::{FrontmatterType, ElementKind};
use crate::storage::{index, projection};

pub const FULL_LIBRARY_NODE_LIMIT: usize = 1_000;
pub const EXPLICIT_LARGE_LIBRARY_LIMIT: usize = 5_000;
pub const MATERIALIZED_ELEMENT_LIMIT: usize = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum GraphNodeKind {
    Element,
    Collection,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum GraphLinkKind {
    CollectionMembership,
    Wikilink,
    RelatedNote,
}

impl GraphLinkKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::CollectionMembership => "collection_membership",
            Self::Wikilink => "wikilink",
            Self::RelatedNote => "related_note",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum GraphScopeKind {
    CurrentRoute,
    #[default]
    Library,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct GraphScope {
    pub kind: GraphScopeKind,
    pub collection_ref: Option<String>,
}

impl Default for GraphScope {
    fn default() -> Self {
        Self {
            kind: GraphScopeKind::Library,
            collection_ref: None,
        }
    }
}

/// What a graph request may vary. Collection nodes and membership edges are
/// the graph's skeleton and always present: there is no option to hide them
/// (SPEC_GRAPH_VIEW.md, «Панель графа», 11.10.2026). A request from an older
/// page that still names `include_collections` is read without it, because
/// unknown fields are ignored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct GraphOptions {
    /// Body wikilinks between elements, and from an element to a collection page.
    pub include_wikilinks: bool,
    /// Related-note provenance links recorded by Mine.
    pub include_related_notes: bool,
    pub materialize_large_library: bool,
}

impl Default for GraphOptions {
    fn default() -> Self {
        Self {
            include_wikilinks: true,
            include_related_notes: true,
            materialize_large_library: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum GraphTruncationReason {
    LargeLibrary,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct GraphNode {
    pub id: String,
    pub kind: GraphNodeKind,
    pub label: String,
    pub slug: Option<String>,
    pub collection_ref: Option<String>,
    pub element_kind: Option<ElementKind>,
    pub frontmatter_type: Option<FrontmatterType>,
    pub thumbnail: Option<String>,
    pub preview_manifest: Option<String>,
    pub degree: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct GraphLink {
    pub id: String,
    pub kind: GraphLinkKind,
    pub source: String,
    pub target: String,
    pub directed: bool,
    pub count: usize,
    pub target_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct GraphSnapshot {
    pub generation: projection::ProjectionRevision,
    pub nodes: Vec<GraphNode>,
    pub links: Vec<GraphLink>,
    pub total_elements: usize,
    pub total_collections: usize,
    pub current_collection: Option<String>,
    pub truncated: bool,
    pub truncation_reason: Option<GraphTruncationReason>,
    pub can_materialize_full: bool,
    pub visible_nodes: usize,
    pub visible_links: usize,
    pub total_nodes: usize,
    pub total_links: usize,
}

#[derive(Debug)]
struct ElementRow {
    slug: String,
    frontmatter_type: String,
    element_kind: String,
    title: Option<String>,
    display_title: Option<String>,
    fallback_label: String,
    thumbnail: Option<String>,
    preview_manifest: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct EdgeKey {
    kind: GraphLinkKind,
    source: String,
    target: String,
}

#[derive(Debug, Default)]
struct GraphModel {
    nodes: BTreeMap<String, GraphNode>,
    links: BTreeMap<EdgeKey, GraphLink>,
    element_order: Vec<String>,
    element_slugs: BTreeSet<String>,
    collection_refs: BTreeSet<String>,
    adjacency: BTreeMap<String, BTreeSet<String>>,
}

pub fn graph_snapshot(
    conn: &Connection,
    scope: &GraphScope,
    options: &GraphOptions,
) -> Result<GraphSnapshot> {
    projection::read_projection_snapshot(conn, |conn, generation| {
        build_graph_snapshot(conn, scope, options, generation)
    })
}

fn build_graph_snapshot(
    conn: &Connection,
    scope: &GraphScope,
    options: &GraphOptions,
    generation: projection::ProjectionRevision,
) -> Result<GraphSnapshot> {
    let model = build_graph_model(conn, options)?;
    let total_nodes = model.nodes.len();
    let total_links = model.links.len();
    let library_element_count = model.element_slugs.len();
    let (mut selected, mut truncated) = select_scope(&model, scope, options);
    let explicit_full_library = options.materialize_large_library
        && library_element_count <= EXPLICIT_LARGE_LIBRARY_LIMIT
        && matches!(
            scope.kind,
            GraphScopeKind::Library | GraphScopeKind::CurrentRoute
        )
        && scope
            .collection_ref
            .as_deref()
            .map(str::trim)
            .map_or(true, str::is_empty);

    if !explicit_full_library && selected_element_count(&model, &selected) > MATERIALIZED_ELEMENT_LIMIT {
        cap_selected_elements(&model, &mut selected, MATERIALIZED_ELEMENT_LIMIT);
        truncated = true;
    }

    let mut links = model
        .links
        .values()
        .filter(|link| selected.contains(&link.source) && selected.contains(&link.target))
        .cloned()
        .collect::<Vec<_>>();
    links.sort_by(|left, right| left.id.cmp(&right.id));

    let mut degree = BTreeMap::<String, usize>::new();
    for link in &links {
        *degree.entry(link.source.clone()).or_default() += 1;
        *degree.entry(link.target.clone()).or_default() += 1;
    }
    let mut nodes = selected
        .iter()
        .filter_map(|node_id| model.nodes.get(node_id).cloned())
        .map(|mut node| {
            node.degree = degree.get(&node.id).copied().unwrap_or(0);
            node
        })
        .collect::<Vec<_>>();
    nodes.sort_by(|left, right| left.id.cmp(&right.id));

    let total_elements = nodes
        .iter()
        .filter(|node| node.kind == GraphNodeKind::Element)
        .count();
    let total_collections = nodes
        .iter()
        .filter(|node| node.kind == GraphNodeKind::Collection)
        .count();
    let visible_nodes = nodes.len();
    let visible_links = links.len();
    let large_library = library_element_count > FULL_LIBRARY_NODE_LIMIT;

    Ok(GraphSnapshot {
        generation,
        nodes,
        links,
        total_elements,
        total_collections,
        current_collection: scope
            .collection_ref
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned),
        truncated,
        truncation_reason: (truncated && large_library)
            .then_some(GraphTruncationReason::LargeLibrary),
        can_materialize_full: large_library && library_element_count <= EXPLICIT_LARGE_LIBRARY_LIMIT,
        visible_nodes,
        visible_links,
        total_nodes,
        total_links,
    })
}

fn build_graph_model(conn: &Connection, options: &GraphOptions) -> Result<GraphModel> {
    let mut path_stmt = conn.prepare("SELECT slug FROM elements")?;
    let paths = path_stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?
        .into_iter()
        .map(|slug| format!("{slug}.md"))
        .collect::<Vec<_>>();
    let link_index = LinkIndex::new(paths);
    let mut collection_sources = BTreeMap::new();
    let mut collection_stmt =
        conn.prepare("SELECT source_slug, tag FROM channels WHERE source_slug IS NOT NULL")?;
    for row in collection_stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })? {
        let (slug, tag) = row?;
        collection_sources.insert(slug, tag);
    }
    let elements = load_elements(conn)?;
    let mut model = GraphModel::default();
    for element in elements {
        let element_kind = ElementKind::from_str(&element.element_kind)
            .with_context(|| format!("invalid graph element_kind for {}", element.slug))?;
        let frontmatter_type = FrontmatterType::from_str(&element.frontmatter_type)
            .with_context(|| format!("invalid graph frontmatter_type for {}", element.slug))?;
        let id = element_node_id(&element.slug);
        model.element_order.push(id.clone());
        model.element_slugs.insert(element.slug.clone());
        model.nodes.insert(
            id.clone(),
            GraphNode {
                id,
                kind: GraphNodeKind::Element,
                label: element_label(&element),
                slug: Some(element.slug),
                collection_ref: None,
                element_kind: Some(element_kind),
                frontmatter_type: Some(frontmatter_type),
                thumbnail: element.thumbnail,
                preview_manifest: element.preview_manifest,
                degree: 0,
            },
        );
    }

    // Collections are always drawn (SPEC_GRAPH_VIEW.md, «Панель графа»).
    // Collection nodes come from the pages alone, and a membership edge only
    // reaches one of them: a link whose name has no page makes neither node
    // nor edge (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К9).
    for channel in index::list_channels(conn)? {
        model.collection_refs.insert(channel.tag.clone());
        insert_collection_node(&mut model.nodes, &channel.tag);
    }
    for (slug, collection_ref) in load_memberships(conn)? {
        if !model.element_slugs.contains(&slug) {
            continue;
        }
        insert_or_increment_edge(
            &mut model.links,
            GraphLinkKind::CollectionMembership,
            collection_node_id(&collection_ref),
            element_node_id(&slug),
            false,
            Some(collection_ref),
        );
    }

    if options.include_wikilinks {
        for (source, target_ref) in load_reference_links(conn, GraphLinkKind::Wikilink)? {
            insert_reference_edge(
                &mut model,
                &link_index,
                &collection_sources,
                GraphLinkKind::Wikilink,
                source,
                target_ref,
            );
        }
    }
    if options.include_related_notes {
        for (source, target_ref) in load_reference_links(conn, GraphLinkKind::RelatedNote)? {
            insert_reference_edge(
                &mut model,
                &link_index,
                &collection_sources,
                GraphLinkKind::RelatedNote,
                source,
                target_ref,
            );
        }
    }
    model.adjacency = build_adjacency(&model.links);
    Ok(model)
}

fn insert_reference_edge(
    model: &mut GraphModel,
    link_index: &LinkIndex,
    collection_sources: &BTreeMap<String, String>,
    kind: GraphLinkKind,
    source_slug: String,
    target_ref: String,
) {
    if !model.element_slugs.contains(&source_slug) {
        return;
    }
    let LinkResolution::Resolved(target_path) = link_index.resolve(
        &format!("{source_slug}.md"),
        &target_ref,
        LinkSyntax::Obsidian,
    ) else {
        return;
    };
    let Some(target_slug) = target_path.strip_suffix(".md") else {
        return;
    };
    if target_slug == source_slug {
        return;
    }

    let target = if model.element_slugs.contains(target_slug) {
        element_node_id(target_slug)
    } else if collection_sources
        .get(target_slug)
        .is_some_and(|reference| model.collection_refs.contains(reference))
    {
        collection_node_id(&collection_sources[target_slug])
    } else {
        return;
    };

    insert_or_increment_edge(
        &mut model.links,
        kind,
        element_node_id(&source_slug),
        target,
        true,
        Some(target_ref),
    );
}

fn insert_or_increment_edge(
    links: &mut BTreeMap<EdgeKey, GraphLink>,
    kind: GraphLinkKind,
    source: String,
    target: String,
    directed: bool,
    target_ref: Option<String>,
) {
    let key = EdgeKey {
        kind,
        source: source.clone(),
        target: target.clone(),
    };
    if let Some(existing) = links.get_mut(&key) {
        existing.count = existing.count.saturating_add(1);
        return;
    }
    links.insert(
        key,
        GraphLink {
            id: format!("{}|{}|{}", kind.as_str(), source, target),
            kind,
            source,
            target,
            directed,
            count: 1,
            target_ref,
        },
    );
}

fn select_scope(
    model: &GraphModel,
    scope: &GraphScope,
    options: &GraphOptions,
) -> (BTreeSet<String>, bool) {
    match scope.kind {
        GraphScopeKind::CurrentRoute => {
            let collection = scope
                .collection_ref
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            collection.map_or_else(
                || select_library_scope(model, options),
                |collection_ref| (select_current_route(model, collection_ref), false),
            )
        }
        GraphScopeKind::Library => select_library_scope(model, options),
    }
}

fn select_library_scope(model: &GraphModel, options: &GraphOptions) -> (BTreeSet<String>, bool) {
    let element_count = model.element_slugs.len();
    let full_allowed = element_count <= FULL_LIBRARY_NODE_LIMIT
        || (options.materialize_large_library && element_count <= EXPLICIT_LARGE_LIBRARY_LIMIT);
    if full_allowed {
        return (model.nodes.keys().cloned().collect(), false);
    }

    let selected = model
        .nodes
        .values()
        .filter(|node| node.kind == GraphNodeKind::Collection)
        .map(|node| node.id.clone())
        .collect::<BTreeSet<_>>();
    (selected, true)
}

fn select_current_route(model: &GraphModel, collection_ref: &str) -> BTreeSet<String> {
    let collection_id = collection_node_id(collection_ref);
    let mut selected = BTreeSet::from([collection_id.clone()]);
    let members = model
        .links
        .values()
        .filter(|link| {
            link.kind == GraphLinkKind::CollectionMembership && link.source == collection_id
        })
        .map(|link| link.target.clone())
        .collect::<BTreeSet<_>>();
    selected.extend(members.iter().cloned());
    expand_neighbors(model, &mut selected, &members);

    let selected_elements = selected
        .iter()
        .filter(|node_id| {
            model
                .nodes
                .get(*node_id)
                .is_some_and(|node| node.kind == GraphNodeKind::Element)
        })
        .cloned()
        .collect::<BTreeSet<_>>();
    for link in model.links.values() {
        if link.kind == GraphLinkKind::CollectionMembership && selected_elements.contains(&link.target)
        {
            selected.insert(link.source.clone());
        }
    }
    selected
}

fn expand_neighbors(model: &GraphModel, selected: &mut BTreeSet<String>, seeds: &BTreeSet<String>) {
    for seed in seeds {
        selected.extend(neighbors(model, seed));
    }
}

fn neighbors(model: &GraphModel, node_id: &str) -> Vec<String> {
    model
        .adjacency
        .get(node_id)
        .map(|neighbors| neighbors.iter().cloned().collect())
        .unwrap_or_default()
}

fn build_adjacency(links: &BTreeMap<EdgeKey, GraphLink>) -> BTreeMap<String, BTreeSet<String>> {
    let mut adjacency = BTreeMap::<String, BTreeSet<String>>::new();
    for link in links.values() {
        adjacency
            .entry(link.source.clone())
            .or_default()
            .insert(link.target.clone());
        adjacency
            .entry(link.target.clone())
            .or_default()
            .insert(link.source.clone());
    }
    adjacency
}

fn cap_selected_elements(model: &GraphModel, selected: &mut BTreeSet<String>, limit: usize) {
    let keep = model
        .element_order
        .iter()
        .filter(|node_id| selected.contains(*node_id))
        .take(limit)
        .cloned()
        .collect::<BTreeSet<_>>();
    selected.retain(|node_id| {
        model.nodes.get(node_id).map_or(true, |node| {
            node.kind != GraphNodeKind::Element || keep.contains(node_id)
        })
    });
}

fn selected_element_count(model: &GraphModel, selected: &BTreeSet<String>) -> usize {
    selected
        .iter()
        .filter(|node_id| {
            model
                .nodes
                .get(*node_id)
                .is_some_and(|node| node.kind == GraphNodeKind::Element)
        })
        .count()
}

fn load_elements(conn: &Connection) -> Result<Vec<ElementRow>> {
    let mut stmt = conn.prepare(
        "SELECT b.slug, b.frontmatter_type, b.element_kind, b.title, b.display_title,
                COALESCE(b.fallback_label, b.slug), b.thumbnail,
                CASE WHEN b.preview_state = 'ready' THEN b.preview_manifest END
         FROM elements b
         WHERE b.element_kind != 'channel'
         ORDER BY b.saved_at DESC, b.slug ASC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ElementRow {
                slug: row.get(0)?,
                frontmatter_type: row.get(1)?,
                element_kind: row.get(2)?,
                title: row.get(3)?,
                display_title: row.get(4)?,
                fallback_label: row.get(5)?,
                thumbnail: row.get(6)?,
                preview_manifest: row.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Every element's memberships as `(slug, collection)`: members only, through
/// the one membership condition of the index
/// ([`crate::storage::element_queries::collection_membership_join_sql`]).
fn load_memberships(conn: &Connection) -> Result<Vec<(String, String)>> {
    let membership = crate::storage::element_queries::collection_membership_join_sql("bt", "page");
    let mut stmt = conn.prepare(&format!(
        "SELECT b.slug, page.tag
         FROM element_tags bt
         {membership}
         JOIN elements b ON b.id = bt.element_id
         WHERE b.element_kind != 'channel'
         ORDER BY page.tag ASC, b.slug ASC"
    ))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn load_reference_links(conn: &Connection, kind: GraphLinkKind) -> Result<Vec<(String, String)>> {
    let table = match kind {
        GraphLinkKind::Wikilink => "wikilinks",
        GraphLinkKind::RelatedNote => "related_note_links",
        GraphLinkKind::CollectionMembership => return Ok(Vec::new()),
    };
    let sql = format!(
        "SELECT source.slug, link.target_slug
         FROM {table} link
         JOIN elements source ON source.id = link.source_id
         WHERE source.element_kind != 'channel'
         ORDER BY source.slug ASC, link.target_slug ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn insert_collection_node(nodes: &mut BTreeMap<String, GraphNode>, collection_ref: &str) {
    let id = collection_node_id(collection_ref);
    nodes.entry(id.clone()).or_insert_with(|| GraphNode {
        id,
        kind: GraphNodeKind::Collection,
        label: collection_label(collection_ref),
        slug: None,
        collection_ref: Some(collection_ref.to_string()),
        element_kind: None,
        frontmatter_type: None,
        thumbnail: None,
        preview_manifest: None,
        degree: 0,
    });
}

fn element_node_id(slug: &str) -> String {
    format!("element:{slug}")
}

fn collection_node_id(collection_ref: &str) -> String {
    format!("collection:{collection_ref}")
}

fn element_label(element: &ElementRow) -> String {
    element.display_title
        .as_deref()
        .or(element.title.as_deref())
        .unwrap_or(&element.fallback_label)
        .trim()
        .to_string()
}

fn collection_label(collection_ref: &str) -> String {
    collection_ref
        .rsplit('/')
        .next()
        .unwrap_or(collection_ref)
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::{ElementFile, FrontmatterType, DateTime, Frontmatter};
    use crate::storage::{db, index};

    fn options() -> GraphOptions {
        GraphOptions::default()
    }

    fn library_scope() -> GraphScope {
        GraphScope::default()
    }

    fn element(slug: &str, body: &str, related: &[&str]) -> ElementFile {
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                title: Some(slug.to_string()),
                description: None,
                url: None,
                file: None,
                thumbnail: None,
                tags: Vec::new(),
                related_notes: related.iter().map(|value| (*value).to_string()).collect(),
                source_media: None,
                saved_at: DateTime::new("2026-01-01T00:00:00Z").unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: body.to_string(),
        }
    }

    fn insert_element(conn: &Connection, slug: &str, body: &str, related: &[&str]) {
        index::upsert_element(conn, &element(slug, body, related), None).unwrap();
    }

    fn attach(conn: &Connection, slug: &str, tag: &str) {
        let element_id: i64 = conn
            .query_row("SELECT id FROM elements WHERE slug = ?1", [slug], |row| {
                row.get(0)
            })
            .unwrap();
        conn.execute(
            "INSERT INTO element_tags (element_id, tag) VALUES (?1, ?2)",
            params![element_id, tag],
        )
        .unwrap();
    }

    fn seed_collection(conn: &Connection, tag: &str) {
        conn.execute(
            "INSERT INTO channels (tag, title, position, created_at)
             VALUES (?1, ?1, 0, '2026-01-01T00:00:00Z')",
            [tag],
        )
        .unwrap();
    }

    #[test]
    fn snapshot_returns_element_collection_and_membership() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "first", "", &[]);
        seed_collection(&conn, "Design");
        attach(&conn, "first", "Design");

        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert_eq!(
            snapshot.generation,
            projection::current_generation(&conn).unwrap()
        );
        assert!(snapshot.nodes.iter().any(|node| node.id == "element:first"));
        assert!(snapshot
            .nodes
            .iter()
            .any(|node| node.id == "collection:Design"));
        assert_eq!(snapshot.links[0].kind, GraphLinkKind::CollectionMembership);
        assert!(!snapshot.links[0].directed);
    }

    /// К9 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): a link whose name has no
    /// collection page makes neither a collection node nor an edge; the page
    /// appearing makes both.
    #[test]
    fn a_link_without_a_collection_page_is_neither_node_nor_edge() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "first", "", &[]);
        seed_collection(&conn, "Design");
        attach(&conn, "first", "Design");
        attach(&conn, "first", "Pageless");
        let collection_ids = |snapshot: &GraphSnapshot| {
            snapshot
                .nodes
                .iter()
                .filter(|node| node.kind == GraphNodeKind::Collection)
                .map(|node| node.id.clone())
                .collect::<Vec<_>>()
        };
        let membership_targets = |snapshot: &GraphSnapshot| {
            snapshot
                .links
                .iter()
                .filter(|link| link.kind == GraphLinkKind::CollectionMembership)
                .map(|link| link.source.clone())
                .collect::<Vec<_>>()
        };

        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert_eq!(collection_ids(&snapshot), vec!["collection:Design"]);
        assert_eq!(membership_targets(&snapshot), vec!["collection:Design"]);

        seed_collection(&conn, "Pageless");
        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert_eq!(
            collection_ids(&snapshot),
            vec!["collection:Design", "collection:Pageless"]
        );
        assert_eq!(
            membership_targets(&snapshot),
            vec!["collection:Design", "collection:Pageless"]
        );
    }

    #[test]
    fn body_wikilink_becomes_directed_element_edge() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "source", "See [[target]]", &[]);
        insert_element(&conn, "target", "", &[]);

        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        let link = snapshot
            .links
            .iter()
            .find(|link| link.kind == GraphLinkKind::Wikilink)
            .unwrap();
        assert_eq!(link.source, "element:source");
        assert_eq!(link.target, "element:target");
        assert!(link.directed);
    }

    #[test]
    fn short_wikilink_reaches_nested_note_in_graph_and_detail_both_directions() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "Elements/Source", "See [[Peer]]", &[]);
        insert_element(&conn, "Notes/Peer", "", &[]);

        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert!(snapshot
            .links
            .iter()
            .any(|link| link.kind == GraphLinkKind::Wikilink
                && link.source == "element:Elements/Source"
                && link.target == "element:Notes/Peer"));
        assert_eq!(
            index::get_element(&conn, "Elements/Source")
                .unwrap()
                .unwrap()
                .related_notes,
            vec!["Notes/Peer"]
        );
        assert_eq!(
            index::get_element(&conn, "Notes/Peer")
                .unwrap()
                .unwrap()
                .related_notes,
            vec!["Elements/Source"]
        );
        assert_eq!(
            crate::storage::element_queries::resolve_note_link(&conn, "Elements/Source", "Peer#Heading")
                .unwrap()
                .as_deref(),
            Some("Notes/Peer")
        );
    }

    #[test]
    fn duplicate_short_name_needs_explicit_target() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "Elements/Source", "See [[Peer]]", &[]);
        insert_element(&conn, "A/Peer", "", &[]);
        insert_element(&conn, "B/Peer", "", &[]);
        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert!(!snapshot
            .links
            .iter()
            .any(|link| link.kind == GraphLinkKind::Wikilink));
        assert!(index::get_element(&conn, "Elements/Source")
            .unwrap()
            .unwrap()
            .related_notes
            .is_empty());
        assert_eq!(crate::storage::element_queries::resolve_note_link(&conn, "Elements/Source", "Peer").unwrap(), None);
    }

    #[test]
    fn wikilink_to_collection_document_reaches_collection_node() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "Elements/Source", "See [[Design]]", &[]);
        let mut page = element("Collections/Design", "", &[]);
        page.frontmatter.frontmatter_type = FrontmatterType::Channel;
        index::upsert_element(&conn, &page, None).unwrap();
        conn.execute(
            "INSERT INTO channels (tag, source_slug, title, position, created_at)
             VALUES ('Design', 'Collections/Design', 'Design', 0, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();

        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert!(snapshot
            .links
            .iter()
            .any(|link| link.kind == GraphLinkKind::Wikilink
                && link.source == "element:Elements/Source"
                && link.target == "collection:Design"));
    }

    /// Collections have no switch (SPEC_GRAPH_VIEW.md, «Панель графа»): a
    /// request from an older page that still asks to hide them is read
    /// without that field and gets them all the same.
    #[test]
    fn a_stale_request_to_hide_collections_still_gets_them() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "first", "", &[]);
        seed_collection(&conn, "Design");
        attach(&conn, "first", "Design");

        let stale: GraphOptions = serde_json::from_value(serde_json::json!({
            "include_collections": false,
            "include_wikilinks": true,
            "include_related_notes": true,
            "materialize_large_library": false,
        }))
        .unwrap();
        assert_eq!(stale, options());

        let snapshot = graph_snapshot(&conn, &library_scope(), &stale).unwrap();
        assert!(snapshot
            .nodes
            .iter()
            .any(|node| node.id == "collection:Design"));
        assert!(snapshot
            .links
            .iter()
            .any(|link| link.kind == GraphLinkKind::CollectionMembership
                && link.source == "collection:Design"
                && link.target == "element:first"));
    }

    /// The panel's switches take away only the extra links between elements:
    /// every element, every collection and every membership edge stays.
    #[test]
    fn switching_extra_links_off_keeps_collections_and_elements() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "source", "See [[target]]", &["origin"]);
        insert_element(&conn, "target", "", &[]);
        insert_element(&conn, "origin", "", &[]);
        seed_collection(&conn, "Design");
        attach(&conn, "source", "Design");
        let read = |options: &GraphOptions| {
            let snapshot = graph_snapshot(&conn, &library_scope(), options).unwrap();
            let nodes = snapshot
                .nodes
                .iter()
                .map(|node| node.id.clone())
                .collect::<BTreeSet<_>>();
            let kinds = snapshot
                .links
                .iter()
                .map(|link| link.kind)
                .collect::<BTreeSet<_>>();
            (nodes, kinds)
        };
        let every_node = ["element:origin", "element:source", "element:target", "collection:Design"]
            .map(str::to_string)
            .into_iter()
            .collect::<BTreeSet<_>>();

        let (nodes, kinds) = read(&options());
        assert_eq!(nodes, every_node);
        assert_eq!(
            kinds,
            BTreeSet::from([
                GraphLinkKind::CollectionMembership,
                GraphLinkKind::Wikilink,
                GraphLinkKind::RelatedNote,
            ])
        );

        let (nodes, kinds) = read(&GraphOptions {
            include_wikilinks: false,
            ..options()
        });
        assert_eq!(nodes, every_node);
        assert!(!kinds.contains(&GraphLinkKind::Wikilink));
        assert!(kinds.contains(&GraphLinkKind::CollectionMembership));
        assert!(kinds.contains(&GraphLinkKind::RelatedNote));

        let (nodes, kinds) = read(&GraphOptions {
            include_related_notes: false,
            ..options()
        });
        assert_eq!(nodes, every_node);
        assert!(!kinds.contains(&GraphLinkKind::RelatedNote));
        assert!(kinds.contains(&GraphLinkKind::CollectionMembership));
        assert!(kinds.contains(&GraphLinkKind::Wikilink));

        let (nodes, kinds) = read(&GraphOptions {
            include_wikilinks: false,
            include_related_notes: false,
            ..options()
        });
        assert_eq!(nodes, every_node);
        assert_eq!(kinds, BTreeSet::from([GraphLinkKind::CollectionMembership]));
    }

    #[test]
    fn related_note_fragment_resolves_to_base_slug() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "extract", "", &["source#^block-id"]);
        insert_element(&conn, "source", "", &[]);

        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        let link = snapshot
            .links
            .iter()
            .find(|link| link.kind == GraphLinkKind::RelatedNote)
            .unwrap();
        assert_eq!(link.target, "element:source");
        assert_eq!(link.target_ref.as_deref(), Some("source#^block-id"));
    }

    #[test]
    fn missing_targets_are_omitted_with_their_edges() {
        let conn = db::open_memory().unwrap();
        insert_element(
            &conn,
            "source",
            "See [[missing]] and ![[existing #1.jpg|Preview]]",
            &["also-missing#^fragment"],
        );

        let snapshot = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert_eq!(
            snapshot
                .nodes
                .iter()
                .map(|node| node.id.as_str())
                .collect::<Vec<_>>(),
            vec!["element:source"]
        );
        assert!(snapshot.links.is_empty());
    }

    #[test]
    fn current_route_includes_members_and_one_hop_neighbors() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "member", "[[neighbor]]", &[]);
        insert_element(&conn, "neighbor", "", &[]);
        insert_element(&conn, "outside", "", &[]);
        seed_collection(&conn, "Design");
        seed_collection(&conn, "Research");
        attach(&conn, "member", "Design");
        attach(&conn, "neighbor", "Research");

        let scope = GraphScope {
            kind: GraphScopeKind::CurrentRoute,
            collection_ref: Some("Design".to_string()),
            ..GraphScope::default()
        };
        let snapshot = graph_snapshot(&conn, &scope, &options()).unwrap();
        let ids = snapshot
            .nodes
            .iter()
            .map(|node| node.id.as_str())
            .collect::<BTreeSet<_>>();
        assert!(ids.contains("element:member"));
        assert!(ids.contains("element:neighbor"));
        assert!(ids.contains("collection:Research"));
        assert!(!ids.contains("element:outside"));
    }

    #[test]
    fn duplicate_edge_increments_count() {
        let mut links = BTreeMap::new();
        for target_ref in ["b#first", "b#second"] {
            insert_or_increment_edge(
                &mut links,
                GraphLinkKind::Wikilink,
                "element:a".to_string(),
                "element:b".to_string(),
                true,
                Some(target_ref.to_string()),
            );
        }
        assert_eq!(links.len(), 1);
        let link = links.values().next().unwrap();
        assert_eq!(link.count, 2);
        assert_eq!(link.target_ref.as_deref(), Some("b#first"));
    }

    #[test]
    fn large_library_is_truncated_until_explicit_materialization() {
        let conn = db::open_memory().unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for index in 0..=FULL_LIBRARY_NODE_LIMIT {
            tx.execute(
                "INSERT INTO elements (
                    slug, frontmatter_type, element_kind, title, fallback_label, saved_at, body,
                    graph_link_index_version
                 ) VALUES (?1, 'article', 'article', ?1, ?1, '2026-01-01T00:00:00Z', '', ?2)",
                params![format!("note-{index:04}"), db::GRAPH_LINK_INDEX_VERSION],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        seed_collection(&conn, "Design");

        let overview = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert!(overview.truncated);
        assert_eq!(
            overview.truncation_reason,
            Some(GraphTruncationReason::LargeLibrary)
        );
        assert_eq!(overview.total_elements, 0);
        assert_eq!(overview.total_nodes, FULL_LIBRARY_NODE_LIMIT + 2);
        assert!(overview.can_materialize_full);

        let mut explicit = options();
        explicit.materialize_large_library = true;
        let full = graph_snapshot(&conn, &library_scope(), &explicit).unwrap();
        assert!(!full.truncated);
        assert_eq!(full.total_elements, FULL_LIBRARY_NODE_LIMIT + 1);
    }

    #[test]
    fn preview_manifest_is_visible_only_when_ready() {
        let conn = db::open_memory().unwrap();
        insert_element(&conn, "preview", "", &[]);
        conn.execute(
            "UPDATE elements
             SET preview_manifest = '{\"kind\":\"image\",\"primary_preview_path\":\"preview.jpg\",\"width\":1,\"height\":1,\"tiles\":[],\"overflow_count\":0}',
                 preview_state = 'stale'
             WHERE slug = 'preview'",
            [],
        )
        .unwrap();
        let stale = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert_eq!(stale.nodes[0].preview_manifest, None);
        conn.execute(
            "UPDATE elements SET preview_state = 'ready' WHERE slug = 'preview'",
            [],
        )
        .unwrap();
        let ready = graph_snapshot(&conn, &library_scope(), &options()).unwrap();
        assert!(ready.nodes[0].preview_manifest.is_some());
    }
}
