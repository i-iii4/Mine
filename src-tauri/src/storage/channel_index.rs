use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeSet;

use crate::domain::element::{parse_markdown_document, ElementFile, FrontmatterType, DateTime};
use crate::domain::channel::Channel;
use mine_core::domain::collection_order::{self as order_rule, CollectionFacts, OrderFile};
use crate::domain::vault::VaultLayout;
use crate::storage::{files, media_refs};

pub fn upsert_channel(conn: &Connection, channel: &Channel) -> Result<i64> {
    upsert_channel_with_source(conn, channel, None)
}

/// Persist collection metadata and its exact source page when known.
pub fn upsert_channel_with_source(
    conn: &Connection,
    channel: &Channel,
    source_slug: Option<&str>,
) -> Result<i64> {
    // `position` is the place in the shown order: never the channel's own
    // value, always the order's (SPEC_COLLECTION_ORDER.md, КП11).
    conn.execute(
        "INSERT INTO channels (tag, source_slug, title, description, color, icon, position, created_at, legacy_position, page_saved_at)
         VALUES (?1, ?2, ?1, ?3, ?4, ?5, 0, ?6, ?7, ?8)
         ON CONFLICT(tag) DO UPDATE SET
            source_slug = COALESCE(excluded.source_slug, channels.source_slug),
            title = excluded.title,
            description = excluded.description,
            color = excluded.color,
            icon = excluded.icon,
            legacy_position = excluded.legacy_position,
            page_saved_at = excluded.page_saved_at",
        params![
            channel.tag,
            source_slug,
            channel.description,
            channel.color,
            channel.icon,
            channel.created_at.as_str(),
            channel.legacy_position,
            channel.page_saved_at.as_ref().map(DateTime::as_str),
        ],
    )?;
    let id: i64 = conn.query_row(
        "SELECT id FROM channels WHERE tag = ?1",
        [&channel.tag],
        |row| row.get(0),
    )?;
    place_collections(conn)?;
    Ok(id)
}

pub fn upsert_channel_from_element(conn: &Connection, element: &ElementFile, facts: &PageOrderFacts) -> Result<i64> {
    let collection_ref = crate::domain::collection::collection_ref_from_slug(&element.slug);
    upsert_channel_from_element_with_ref(conn, element, &collection_ref, facts)
}

/// The page's own `saved_at` and `position`, as its file holds them, for a
/// collection page indexed from `content` (SPEC_COLLECTION_ORDER.md, КП11).
/// A page whose properties have no `saved_at` keeps `None`: the element's
/// `saved_at` then is the file's time, which no other device shares.
#[must_use]
pub fn page_order_facts(element: &ElementFile, content: &str) -> PageOrderFacts {
    PageOrderFacts {
        saved_at: mine_core::domain::element::written_saved_at(content),
        legacy_position: element.frontmatter.position,
    }
}

/// What the order of collections reads from a page (КП4, КП11).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PageOrderFacts {
    pub saved_at: Option<DateTime>,
    pub legacy_position: Option<i64>,
}

/// Resolve the page's target against all same-named collection documents on
/// disk before indexing an individual watcher or command write.
pub fn upsert_channel_from_element_in_vault(
    conn: &Connection,
    vault: &VaultLayout,
    element: &ElementFile,
    facts: &PageOrderFacts,
) -> Result<i64> {
    let short = crate::domain::collection::collection_ref_from_slug(&element.slug);
    let candidates = media_refs::collection_document_candidates(vault, &short)?;
    let mut collection_slugs = BTreeSet::new();
    let mut pages = Vec::new();
    for path in candidates {
        let (slug, content) = files::read_element_file(vault, &path)?;
        let parsed = parse_markdown_document(&slug, &content, element.frontmatter.saved_at.clone())?;
        if parsed.element.frontmatter.frontmatter_type == FrontmatterType::Channel {
            collection_slugs.insert(slug);
            let facts = page_order_facts(&parsed.element, &content);
            pages.push((parsed.element, facts));
        }
    }
    collection_slugs.insert(element.slug.clone());
    let link_index = media_refs::build_link_index(vault.root());
    let collection_ref = link_index
        .shortest_link(&format!("{}.md", element.slug), true)
        .unwrap_or_else(|| element.slug.clone());
    if collection_slugs.len() > 1 {
        for (page, page_facts) in &pages {
            if page.slug != element.slug {
                let sibling_ref = link_index
                    .shortest_link(&format!("{}.md", page.slug), true)
                    .unwrap_or_else(|| page.slug.clone());
                upsert_channel_from_element_with_ref(conn, page, &sibling_ref, page_facts)?;
            }
        }
        if !collection_slugs.contains(&short) {
            remove_channel(conn, &short)?;
        }
    }
    upsert_channel_from_element_with_ref(conn, element, &collection_ref, facts)
}

/// Index a collection page under its resolved Obsidian target. The caller
/// supplies a path-qualified target when the filename is shared by two pages.
pub fn upsert_channel_from_element_with_ref(
    conn: &Connection,
    element: &ElementFile,
    collection_ref: &str,
    facts: &PageOrderFacts,
) -> Result<i64> {
    let mut channel = Channel::new(collection_ref, element.frontmatter.saved_at.clone())
        .map_err(|error| anyhow::anyhow!("invalid channel from element: {error}"))?;
    channel.description = element.frontmatter.description.clone();
    channel.color = element.frontmatter.color.clone();
    channel.icon = element.frontmatter.icon.clone();
    channel.legacy_position = facts.legacy_position;
    channel.page_saved_at = facts.saved_at.clone();

    upsert_channel_with_source(conn, &channel, Some(&element.slug))
}

/// Exact collection document slug stored for a channel projection.
pub fn channel_source_slug(conn: &Connection, tag: &str) -> Result<Option<String>> {
    let mut stmt = conn.prepare("SELECT source_slug FROM channels WHERE tag = ?1")?;
    let source = stmt.query_row([tag], |row| row.get(0)).optional()?;
    Ok(source.flatten())
}

/// The collection whose page is the note `slug`, as the index holds it.
pub fn channel_tag_of_page(conn: &Connection, slug: &str) -> Result<Option<String>> {
    let tag = conn
        .query_row("SELECT tag FROM channels WHERE source_slug = ?1", [slug], |row| row.get(0))
        .optional()?;
    Ok(tag)
}

/// A collection page moved from `old_slug` to `new_slug`, and the file
/// identity of this Mac confirmed it (SPEC_IDENTITY_ROBUSTNESS.md): the
/// collection keeps its place under its new name
/// (SPEC_COLLECTION_ORDER.md, КП8). `old_tag` is the collection the old page
/// was, read before the move reached the index.
pub fn collection_page_moved(conn: &Connection, old_tag: Option<&str>, new_slug: &str) -> Result<()> {
    let (Some(old_tag), Some(new_tag)) = (old_tag, channel_tag_of_page(conn, new_slug)?) else {
        return Ok(());
    };
    record_collection_rename(conn, old_tag, &new_tag)
}

/// Where the index last saw each collection's page: the collection ref to the
/// page's slug (`source_slug`, or the ref itself for a row from before that
/// column). Only where to look: the row outlives a page removed while no
/// watcher saw it, and a collection is its page, the file
/// (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
pub fn channel_page_slugs(conn: &Connection) -> Result<std::collections::HashMap<String, String>> {
    let mut stmt = conn.prepare("SELECT tag, COALESCE(source_slug, tag) FROM channels")?;
    let slugs = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(slugs)
}

pub fn list_channels(conn: &Connection) -> Result<Vec<Channel>> {
    let mut stmt = conn.prepare(
        "SELECT tag, description, color, icon, position, created_at, legacy_position, page_saved_at
         FROM channels ORDER BY position ASC, tag ASC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                (
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ),
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, Option<String>>(7)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut channels = Vec::new();
    for ((raw_tag, description, color, icon), position, created_at, legacy_position, page_saved_at) in rows {
        let date_time = DateTime::new(&created_at)
            .map_err(|error| anyhow::anyhow!("invalid datetime in channel: {error}"))?;
        let mut channel = Channel::new(&raw_tag, date_time)
            .map_err(|error| anyhow::anyhow!("invalid channel from db: {error}"))?;
        channel.description = description;
        channel.color = color;
        channel.icon = icon;
        channel.position = position;
        channel.legacy_position = legacy_position;
        channel.page_saved_at = page_saved_at.and_then(|raw| DateTime::new(&raw).ok());
        channels.push(channel);
    }

    channels.sort_by(|left, right| {
        left.position
            .cmp(&right.position)
            .then_with(|| left.tag.cmp(&right.tag))
    });
    Ok(channels)
}

// ─── The order of collections (SPEC_COLLECTION_ORDER.md, КП11) ─────────────

/// The facts the order reads from every collection row.
pub fn collection_facts(conn: &Connection) -> Result<Vec<CollectionFacts>> {
    let mut statement = conn.prepare("SELECT tag, page_saved_at, legacy_position FROM channels")?;
    let facts = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<i64>>(2)?,
            ))
        })?
        .map(|row| {
            row.map(|(name, saved_at, legacy_position)| CollectionFacts {
                name,
                saved_at: saved_at.and_then(|raw| DateTime::new(&raw).ok()),
                legacy_position,
            })
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(facts)
}

/// The order file the index last took (`None`: the space had no usable
/// one), with the renames this Mac saw that the file does not have yet.
pub fn stored_collection_order(conn: &Connection) -> Result<Option<OrderFile>> {
    let stored: Option<Vec<u8>> = conn
        .query_row(
            "SELECT order_file FROM collection_order_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    let Some(order) = stored.and_then(|bytes| order_rule::parse(&bytes).ok()) else {
        return Ok(None);
    };
    Ok(Some(
        pending_collection_renames(conn)?
            .iter()
            .fold(order, |order, (old, new)| order_rule::renamed(&order, old, new)),
    ))
}

/// Take `order`, the space's order file as read (`None` without a usable
/// one), and place every collection by it, in the caller's transaction. The
/// only writer of `channels.position`: `0` on top, without gaps.
pub fn apply_collection_order(conn: &Connection, order: Option<&OrderFile>) -> Result<()> {
    conn.execute(
        "INSERT INTO collection_order_state (singleton, order_file) VALUES (1, ?1)
         ON CONFLICT(singleton) DO UPDATE SET order_file = excluded.order_file",
        [order.map(order_rule::serialize)],
    )?;
    place_collections(conn)
}

/// A rename of a collection this Mac saw happen outside Mine
/// (SPEC_COLLECTION_ORDER.md, КП8): the collection keeps its place now, and
/// the next write of the file takes the rename in ([`pending_collection_renames`]).
pub fn record_collection_rename(conn: &Connection, old: &str, new: &str) -> Result<()> {
    if old == new {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO collection_order_renames (old_name, new_name) VALUES (?1, ?2)",
        params![old, new],
    )?;
    place_collections(conn)
}

/// The renames the order file has not taken yet, oldest first.
pub fn pending_collection_renames(conn: &Connection) -> Result<Vec<(String, String)>> {
    let mut statement =
        conn.prepare("SELECT old_name, new_name FROM collection_order_renames ORDER BY sequence")?;
    let renames = statement
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(renames)
}

/// The file took the renames: forget them.
pub fn clear_collection_renames(conn: &Connection) -> Result<()> {
    conn.execute("DELETE FROM collection_order_renames", [])?;
    Ok(())
}

/// Number every collection row by its place in the shown order. Rows whose
/// place did not change are not written, so the projection revision moves
/// only when the sidebar does.
fn place_collections(conn: &Connection) -> Result<()> {
    let facts = collection_facts(conn)?;
    let order = stored_collection_order(conn)?;
    let mut statement =
        conn.prepare("UPDATE channels SET position = ?1 WHERE tag = ?2 AND position IS NOT ?1")?;
    for (place, name) in order_rule::arrange(&facts, order.as_ref()).iter().enumerate() {
        statement.execute(params![i64::try_from(place).unwrap_or(i64::MAX), name])?;
    }
    Ok(())
}

/// Deletes channel rows whose collection is not backed by any live channel
/// document, returning the removed tags.
///
/// `live_refs` is the set of collection names derived from the channel
/// documents a reconciliation pass actually saw on disk. Anything else in the
/// table is a phantom — most often a row keyed by a folder-qualified slug from
/// before collections were identified by name. The per-file cleanup cannot
/// reach such rows: it fires when a file vanishes, and a row that never
/// matched any file outlives every vanishing.
pub fn sweep_channels_without_documents(
    conn: &Connection,
    live_refs: &std::collections::BTreeSet<String>,
) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT tag FROM channels")?;
    let tags = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut swept = Vec::new();
    for tag in tags {
        if live_refs.contains(&tag) {
            continue;
        }
        conn.execute("DELETE FROM channels WHERE tag = ?1", [&tag])?;
        swept.push(tag);
    }
    if !swept.is_empty() {
        place_collections(conn)?;
    }
    Ok(swept)
}

pub fn remove_channel(conn: &Connection, tag: &str) -> Result<bool> {
    let count = conn.execute("DELETE FROM channels WHERE tag = ?1", [tag])?;
    if count > 0 {
        place_collections(conn)?;
    }
    Ok(count > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::parse_markdown_document;
    use crate::storage::db;

    #[test]
    fn path_qualified_collection_pages_keep_independent_rows() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let date = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        let pages = [("A/Design", "First"), ("B/Design", "Second")];
        for (slug, description) in pages {
            let source = format!("---\ntype: channel\ndescription: {description}\nsaved_at: 2026-01-01T00:00:00Z\n---\n");
            let path = vault.element_path(slug);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, &source).unwrap();
        }
        for (slug, description) in pages {
            let source = format!("---\ntype: channel\ndescription: {description}\nsaved_at: 2026-01-01T00:00:00Z\n---\n");
            let element = parse_markdown_document(slug, &source, date.clone())
                .unwrap()
                .element;
            upsert_channel_from_element_in_vault(&conn, &vault, &element, &PageOrderFacts::default()).unwrap();
        }
        let channels = list_channels(&conn).unwrap();
        assert_eq!(channels.len(), 2);
        assert_eq!(channels[0].tag, "A/Design");
        assert_eq!(channels[1].tag, "B/Design");
        assert_eq!(
            channel_source_slug(&conn, "A/Design").unwrap().as_deref(),
            Some("A/Design")
        );
        assert_eq!(
            channel_source_slug(&conn, "B/Design").unwrap().as_deref(),
            Some("B/Design")
        );
        assert_eq!(channels[0].description.as_deref(), Some("First"));
        assert_eq!(channels[1].description.as_deref(), Some("Second"));
    }

    #[test]
    fn adding_a_same_named_page_rekeys_the_existing_collection() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let date = DateTime::new("2026-01-01T00:00:00Z").unwrap();
        let source = "---\ntype: channel\nsaved_at: 2026-01-01T00:00:00Z\n---\n";
        let first = parse_markdown_document("A/Design", source, date.clone())
            .unwrap()
            .element;
        let second = parse_markdown_document("B/Design", source, date)
            .unwrap()
            .element;
        for element in [&first, &second] {
            let path = vault.element_path(&element.slug);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, source).unwrap();
            if element.slug == first.slug {
                upsert_channel_from_element_in_vault(&conn, &vault, element, &PageOrderFacts::default()).unwrap();
                assert_eq!(list_channels(&conn).unwrap()[0].tag, "Design");
            }
        }
        upsert_channel_from_element_in_vault(&conn, &vault, &second, &PageOrderFacts::default()).unwrap();
        let tags = list_channels(&conn)
            .unwrap()
            .into_iter()
            .map(|channel| channel.tag)
            .collect::<BTreeSet<_>>();
        assert_eq!(
            tags,
            BTreeSet::from(["A/Design".to_string(), "B/Design".to_string()])
        );
    }
}
