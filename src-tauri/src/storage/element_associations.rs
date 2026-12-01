//! Element associations in the index: the derived columns of every element, the
//! author an extracted element inherits, and the groups the open element shows.
//!
//! Nothing here touches a note: the columns are derived from the indexed
//! element and rebuilt with the index. Rows change only through
//! `storage::index` (`upsert_element_inner`, `remove_element`, `rename_slug`),
//! which call [`write_row_keys`] and [`refresh_inherited_authors`] inside
//! their own savepoint.
//!
//! Contract: SPEC_ELEMENT_ASSOCIATIONS.md

use std::collections::{HashSet, VecDeque};

use anyhow::{Context, Result};
use mine_core::links::{note_name_key, obsidian_target_name_keys, LinkIndex, LinkResolution, LinkSyntax};
use rusqlite::{params, types::Value, Connection, OptionalExtension};
use serde::Serialize;

use crate::domain::element::{parse_markdown_document, ElementFile, DateTime};
use crate::domain::element_association::{
    address_key, author_key, author_label, element_association_keys, extraction_source_name,
    is_extracted_element, site_key,
};
use crate::domain::vault::VaultLayout;
use crate::storage::db;
use crate::storage::element_queries::{grid_row_columns_sql, light_element_from_row, FeedOrder};
use crate::storage::index::{parse_related_notes_json, LightElement, LIGHT_ELEMENT_BODY_PREVIEW_CHARS};
use crate::storage::projection::{read_projection_snapshot, ProjectionRevision};

/// Version of the association rules the columns were derived by. Raise it
/// with every change to normalization, the platform list or inheritance:
/// [`backfill_association_index`] derives older rows again.
pub const ASSOCIATION_INDEX_VERSION: i64 = 1;
/// Rows a group of the open element shows: all of them up to the search's bound.
/// Past it the newest stay; the author's others are in the author's feed.
pub const ELEMENT_ASSOCIATION_MAX_ROWS: usize = 200;
/// Steps an inherited author is followed back through extracted elements.
pub const ASSOCIATION_SOURCE_CHAIN_MAX_STEPS: usize = 8;
/// The order of the open element's association groups, top to bottom. An element is
/// shown once, in the first group it belongs to.
pub const ELEMENT_ASSOCIATION_ORDER: [ElementAssociationKind; 3] = [
    ElementAssociationKind::Address,
    ElementAssociationKind::Author,
    ElementAssociationKind::Site,
];

const CHANNEL_ELEMENT_KIND: &str = "channel";

/// One rule relating two elements.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ElementAssociationKind {
    Address,
    Author,
    Site,
}

/// The elements related to the open element by one rule.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct ElementAssociationGroup {
    pub kind: ElementAssociationKind,
    /// The author as written on the open element (own or inherited), the site,
    /// or the address key.
    pub label: String,
    /// Elements of the group after every exclusion, newest first: all of them,
    /// at most [`ELEMENT_ASSOCIATION_MAX_ROWS`].
    pub elements: Vec<LightElement>,
}

/// The open element's association groups under one projection revision.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct ElementAssociations {
    pub generation: ProjectionRevision,
    pub slug: String,
    /// In [`ELEMENT_ASSOCIATION_ORDER`]; a group with no elements is left out.
    pub groups: Vec<ElementAssociationGroup>,
}

/// The association author of one row, before and after a write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AuthorChange {
    pub before: Option<String>,
    pub after: Option<String>,
}

impl AuthorChange {
    /// Whether the elements extracted from this one may inherit another author.
    pub fn changed(&self) -> bool {
        self.before != self.after
    }
}

/// Write the association columns of the row `element_id` from its element, then
/// its association author (own, or inherited along its sources).
pub(crate) fn write_row_keys(conn: &Connection, element_id: i64, element: &ElementFile) -> Result<AuthorChange> {
    let keys = element_association_keys(element);
    let before = association_author_of(conn, element_id)?;
    conn.execute(
        "UPDATE elements
            SET note_name = ?2,
                extraction_source_name = ?3,
                association_site = ?4,
                association_address = ?5,
                association_index_version = ?6
          WHERE id = ?1",
        params![
            element_id,
            keys.note_name,
            keys.extraction_source_name,
            keys.site,
            keys.address,
            ASSOCIATION_INDEX_VERSION,
        ],
    )
    .context("failed to write element association keys")?;
    let after = write_association_author(conn, element_id)?;
    Ok(AuthorChange { before, after })
}

/// Recompute the inherited author of every extracted element without its own
/// author whose source may be one of the notes named `names`, and of the
/// elements extracted from those whose author changed. Returns the rows written.
pub(crate) fn refresh_inherited_authors(conn: &Connection, names: &[String]) -> Result<usize> {
    let mut queue: VecDeque<String> = names.iter().cloned().collect();
    let mut seen_names = HashSet::new();
    let mut visited = HashSet::new();
    let mut written = 0;
    while let Some(name) = queue.pop_front() {
        if !seen_names.insert(name.clone()) {
            continue;
        }
        for (id, own_author, note_name) in elements_extracted_from(conn, &name)? {
            if own_author.as_deref().and_then(author_label).is_some() || !visited.insert(id) {
                continue;
            }
            let before = association_author_of(conn, id)?;
            let after = write_association_author(conn, id)?;
            if before != after {
                written += 1;
                if let Some(note_name) = note_name {
                    queue.push_back(note_name);
                }
            }
        }
    }
    Ok(written)
}

/// The `note_name` column of `slug`, read before a row goes or moves.
pub(crate) fn note_name_of(conn: &Connection, slug: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT note_name FROM elements WHERE slug = ?1", [slug], |row| {
            row.get::<_, Option<String>>(0)
        })
        .optional()
        .context("failed to read note name")?
        .flatten())
}

/// Give a renamed row the name of its new path.
pub(crate) fn write_note_name(conn: &Connection, slug: &str) -> Result<Option<String>> {
    let name = note_name_key(slug);
    conn.execute(
        "UPDATE elements SET note_name = ?2 WHERE slug = ?1",
        params![slug, name],
    )
    .context("failed to write note name")?;
    Ok(name)
}

/// Derive the association columns of rows indexed by older rules, then the
/// author of every derived row and of every extracted element. Idempotent:
/// a second run finds nothing to do. Returns the rows derived.
///
/// The index holds everything except `Mine Source Media`, so a note is read
/// only when its element links a related note without naming an extraction in
/// `source`; a note that cannot be read keeps its older version and is tried
/// again on the next pass.
pub fn backfill_association_index(conn: &Connection, vault: &VaultLayout) -> Result<usize> {
    struct Pending {
        id: i64,
        slug: String,
        element_kind: String,
        url: Option<String>,
        source: Option<String>,
        related_notes: Vec<String>,
    }
    let pending = {
        let mut stmt = conn.prepare(
            "SELECT id, slug, element_kind, url, source, related_notes
               FROM elements
              WHERE association_index_version IS NULL OR association_index_version < ?1",
        )?;
        let rows = stmt.query_map([ASSOCIATION_INDEX_VERSION], |row| {
            Ok(Pending {
                id: row.get(0)?,
                slug: row.get(1)?,
                element_kind: row.get(2)?,
                url: row.get(3)?,
                source: row.get(4)?,
                related_notes: parse_related_notes_json(row.get(5)?),
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    if pending.is_empty() {
        return Ok(0);
    }

    // The notes are read before the transaction: the write lock is not held
    // while a note is read, nor while it comes down from iCloud
    // (SPEC_STORAGE.md, «Прагмы»).
    let fallback_saved_at = DateTime::new("1970-01-01T00:00:00Z")?;
    let decided: Vec<(Pending, bool)> = pending
        .into_iter()
        .filter_map(|row| {
            let is_element = row.element_kind != CHANNEL_ELEMENT_KIND;
            let extracted = if !is_element || row.related_notes.is_empty() {
                false
            } else if is_extracted_element(row.source.as_deref(), false) {
                true
            } else {
                source_media_of(vault, &row.slug, &fallback_saved_at)?
            };
            Some((row, extracted))
        })
        .collect();
    // A pass whose every row waits for its note reads before it writes.
    let tx = db::write_transaction(conn)?;
    let mut derived = Vec::with_capacity(decided.len());
    for (row, extracted) in decided {
        let is_element = row.element_kind != CHANNEL_ELEMENT_KIND;
        let first_related = row.related_notes.first();
        let url = row.url.as_deref().filter(|_| is_element);
        tx.execute(
            "UPDATE elements
                SET note_name = ?2,
                    extraction_source_name = ?3,
                    association_site = ?4,
                    association_address = ?5,
                    association_index_version = ?6
              WHERE id = ?1",
            params![
                row.id,
                note_name_key(&row.slug),
                first_related
                    .filter(|_| extracted)
                    .map(String::as_str)
                    .and_then(extraction_source_name),
                url.and_then(site_key),
                url.and_then(address_key),
                ASSOCIATION_INDEX_VERSION,
            ],
        )
        .with_context(|| format!("failed to derive association keys for {}", row.slug))?;
        derived.push(row.id);
    }

    // Every name is in place now, so sources resolve; extracted elements
    // indexed earlier are derived again in case their source was not.
    let extracted: Vec<i64> = {
        let mut stmt = tx.prepare("SELECT id FROM elements WHERE extraction_source_name IS NOT NULL")?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut authored = HashSet::new();
    for id in derived.iter().chain(&extracted) {
        if authored.insert(*id) {
            write_association_author(&tx, *id)?;
        }
    }
    tx.commit().context("failed to commit association backfill")?;
    Ok(derived.len())
}

/// Read the open element's association groups under one projection snapshot.
pub fn read_element_associations(
    conn: &Connection,
    slug: &str,
    exclude_slugs: &[String],
) -> Result<ElementAssociations> {
    read_projection_snapshot(conn, |conn, generation| {
        Ok(ElementAssociations {
            generation,
            slug: slug.to_string(),
            groups: association_groups(conn, slug, exclude_slugs)?,
        })
    })
}

// ─── Inheritance ────────────────────────────────────────────────────────────

/// What following a source needs of a row.
struct ChainRow {
    id: i64,
    slug: String,
    element_kind: String,
    author: Option<String>,
    related_notes: Option<String>,
    extraction_source_name: Option<String>,
}

const CHAIN_ROW_COLUMNS: &str =
    "id, slug, element_kind, author, related_notes, extraction_source_name";

fn chain_row_from(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChainRow> {
    Ok(ChainRow {
        id: row.get(0)?,
        slug: row.get(1)?,
        element_kind: row.get(2)?,
        author: row.get(3)?,
        related_notes: row.get(4)?,
        extraction_source_name: row.get(5)?,
    })
}

fn association_author_of(conn: &Connection, element_id: i64) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT association_author FROM elements WHERE id = ?1",
            [element_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .context("failed to read association author")?
        .flatten())
}

/// Write the association author of `element_id` and return it.
fn write_association_author(conn: &Connection, element_id: i64) -> Result<Option<String>> {
    let row = conn
        .query_row(
            &format!("SELECT {CHAIN_ROW_COLUMNS} FROM elements WHERE id = ?1"),
            [element_id],
            chain_row_from,
        )
        .optional()
        .context("failed to read an element for its association author")?;
    let author = match row {
        Some(row) => association_author(conn, row)?,
        None => None,
    };
    conn.execute(
        "UPDATE elements SET association_author = ?2, association_author_key = ?3
          WHERE id = ?1
            AND (association_author IS NOT ?2 OR association_author_key IS NOT ?3)",
        params![element_id, author, author.as_deref().and_then(author_key)],
    )
    .context("failed to write association author")?;
    Ok(author)
}

/// The author of an element for associations: its own, else the first own author
/// along its sources, at most [`ASSOCIATION_SOURCE_CHAIN_MAX_STEPS`] away.
/// The chain is walked every time instead of reading a source's stored
/// inherited author: a stored value could survive a cycle that removed it.
fn association_author(conn: &Connection, start: ChainRow) -> Result<Option<String>> {
    if start.element_kind == CHANNEL_ELEMENT_KIND {
        return Ok(None);
    }
    let mut visited = HashSet::new();
    let mut current = start;
    let mut steps = 0;
    loop {
        if let Some(label) = current.author.as_deref().and_then(author_label) {
            return Ok(Some(label));
        }
        if current.extraction_source_name.is_none()
            || steps == ASSOCIATION_SOURCE_CHAIN_MAX_STEPS
            || !visited.insert(current.id)
        {
            return Ok(None);
        }
        let Some(source) = resolve_source(conn, &current)? else {
            return Ok(None);
        };
        steps += 1;
        current = source;
    }
}

/// The element `row` was extracted from: its first related note, resolved by
/// Obsidian rules among the notes the link can name (equal to resolving among
/// every note, `links::obsidian_target_name_keys`). Missing, ambiguous, the
/// element itself or a collection is no source.
fn resolve_source(conn: &Connection, row: &ChainRow) -> Result<Option<ChainRow>> {
    let Some(target) = parse_related_notes_json(row.related_notes.clone()).into_iter().next() else {
        return Ok(None);
    };
    let names = obsidian_target_name_keys(&target);
    if names.is_empty() {
        return Ok(None);
    }
    let candidates = {
        let mut stmt = conn.prepare(&format!(
            "SELECT {CHAIN_ROW_COLUMNS} FROM elements
              WHERE note_name IN (SELECT value FROM json_each(?1))"
        ))?;
        let rows = stmt.query_map([serde_json::to_string(&names)?], chain_row_from)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let index = LinkIndex::new(candidates.iter().map(|candidate| format!("{}.md", candidate.slug)));
    let LinkResolution::Resolved(path) =
        index.resolve(&format!("{}.md", row.slug), &target, LinkSyntax::Obsidian)
    else {
        return Ok(None);
    };
    Ok(candidates.into_iter().find(|candidate| {
        format!("{}.md", candidate.slug) == path
            && candidate.id != row.id
            && candidate.element_kind != CHANNEL_ELEMENT_KIND
    }))
}

/// An extracted element found by its source name: its id, own author and name.
type ExtractedElement = (i64, Option<String>, Option<String>);

/// Extracted elements whose source link may name the note `name`.
fn elements_extracted_from(conn: &Connection, name: &str) -> Result<Vec<ExtractedElement>> {
    // A link names the note `name` by its stem, or names a note called
    // `name` without its `.md` when the name itself ends in `.md`.
    let mut names = vec![name.to_string()];
    if let Some(stem) = name.strip_suffix(".md").filter(|stem| !stem.is_empty()) {
        names.push(stem.to_string());
    }
    let mut stmt = conn.prepare(
        "SELECT id, author, note_name FROM elements
          WHERE extraction_source_name IN (SELECT value FROM json_each(?1))
            AND element_kind != 'channel'",
    )?;
    let rows = stmt.query_map([serde_json::to_string(&names)?], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Whether the note of `slug` carries `Mine Source Media`, or `None` when it
/// cannot be read now.
fn source_media_of(vault: &VaultLayout, slug: &str, fallback_saved_at: &DateTime) -> Option<bool> {
    let path = vault.element_path(slug);
    let content = match crate::storage::cloud_files::read_to_string(&path) {
        Ok(content) => content,
        Err(error) => {
            log::warn!("association backfill: failed to read {}: {error}", path.display());
            return None;
        }
    };
    match parse_markdown_document(slug, &content, fallback_saved_at.clone()) {
        Ok(parsed) => Some(parsed.element.frontmatter.source_media.is_some()),
        Err(error) => {
            log::warn!("association backfill: failed to parse {}: {error}", path.display());
            None
        }
    }
}

// ─── Reading ────────────────────────────────────────────────────────────────

/// The open element's own keys.
struct OpenElement {
    id: i64,
    element_kind: String,
    author: Option<String>,
    author_key: Option<String>,
    site: Option<String>,
    address: Option<String>,
}

/// One group the open element belongs to: which rows it holds and how to leave
/// them out of later groups.
struct GroupRule {
    kind: ElementAssociationKind,
    label: String,
    value: String,
}

impl GroupRule {
    /// Rows of this group; `?{n}` is its value.
    fn member_sql(&self, n: usize) -> String {
        match self.kind {
            ElementAssociationKind::Address => format!("b.association_address = ?{n}"),
            ElementAssociationKind::Author => format!("b.association_author_key = ?{n}"),
            ElementAssociationKind::Site => {
                format!("b.association_site = ?{n} AND b.association_author_key IS NULL")
            }
        }
    }

    /// Rows outside this group, `NULL`-safe.
    fn outside_sql(&self, n: usize) -> String {
        match self.kind {
            ElementAssociationKind::Address => format!("b.association_address IS NOT ?{n}"),
            ElementAssociationKind::Author => format!("b.association_author_key IS NOT ?{n}"),
            ElementAssociationKind::Site => {
                format!("NOT (b.association_site IS ?{n} AND b.association_author_key IS NULL)")
            }
        }
    }
}

/// The query of one group and its values: the group's rows outside every
/// earlier group, newest first.
/// `?1` body preview length, `?2` open element id, `?3` excluded slugs as JSON,
/// `?4` row limit, `?5` this group's value, `?6` on earlier groups' values.
fn group_query(
    rule: &GroupRule,
    earlier: &[GroupRule],
    open_id: i64,
    exclude: &str,
) -> Result<(String, Vec<Value>)> {
    let mut conditions = vec![rule.member_sql(5)];
    let mut values: Vec<Value> = vec![
        Value::Integer(LIGHT_ELEMENT_BODY_PREVIEW_CHARS),
        Value::Integer(open_id),
        Value::Text(exclude.to_string()),
        Value::Integer(i64::try_from(ELEMENT_ASSOCIATION_MAX_ROWS)?),
        Value::Text(rule.value.clone()),
    ];
    for group in earlier {
        values.push(Value::Text(group.value.clone()));
        conditions.push(group.outside_sql(values.len()));
    }
    let sql = format!(
        "SELECT {columns}
           FROM elements b
          WHERE b.element_kind != 'channel'
            AND b.id != ?2
            AND b.slug NOT IN (SELECT value FROM json_each(?3))
            AND {conditions}
          ORDER BY {order}
          LIMIT ?4",
        columns = grid_row_columns_sql("b"),
        conditions = conditions.join(" AND "),
        order = FeedOrder::Newest.order_by("b."),
    );
    Ok((sql, values))
}

fn association_groups(
    conn: &Connection,
    slug: &str,
    exclude_slugs: &[String],
) -> Result<Vec<ElementAssociationGroup>> {
    let open = conn
        .query_row(
            "SELECT id, element_kind, association_author, association_author_key,
                    association_site, association_address
               FROM elements WHERE slug = ?1",
            [slug],
            |row| {
                Ok(OpenElement {
                    id: row.get(0)?,
                    element_kind: row.get(1)?,
                    author: row.get(2)?,
                    author_key: row.get(3)?,
                    site: row.get(4)?,
                    address: row.get(5)?,
                })
            },
        )
        .optional()
        .context("failed to read the open element's association keys")?;
    let Some(open) = open else {
        return Ok(Vec::new());
    };
    if open.element_kind == CHANNEL_ELEMENT_KIND {
        return Ok(Vec::new());
    }

    let rules: Vec<GroupRule> = ELEMENT_ASSOCIATION_ORDER
        .iter()
        .filter_map(|kind| match kind {
            ElementAssociationKind::Address => open.address.clone().map(|address| GroupRule {
                kind: *kind,
                label: address.clone(),
                value: address,
            }),
            ElementAssociationKind::Author => open.author_key.clone().map(|key| GroupRule {
                kind: *kind,
                label: open.author.clone().unwrap_or_else(|| key.clone()),
                value: key,
            }),
            // Symmetric: only an element without an author has a site group.
            ElementAssociationKind::Site => match (&open.author_key, &open.site) {
                (None, Some(site)) => Some(GroupRule {
                    kind: *kind,
                    label: site.clone(),
                    value: site.clone(),
                }),
                _ => None,
            },
        })
        .collect();

    let exclude = serde_json::to_string(exclude_slugs)?;
    let mut groups = Vec::new();
    for (position, rule) in rules.iter().enumerate() {
        let (sql, values) = group_query(rule, &rules[..position], open.id, &exclude)?;
        let mut stmt = conn.prepare(&sql)?;
        let elements = stmt
            .query_map(rusqlite::params_from_iter(values), light_element_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .with_context(|| format!("failed to read the {:?} group of {slug}", rule.kind))?;
        if elements.is_empty() {
            continue;
        }
        groups.push(ElementAssociationGroup {
            kind: rule.kind,
            label: rule.label.clone(),
            elements,
        });
    }
    Ok(groups)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::{FrontmatterType, Frontmatter};
    use crate::domain::element_association::INLINE_MEDIA_EXTRACTION_SOURCE;
    use crate::domain::windows::TabLocation;
    use crate::storage::element_queries::{author_feed_sql, list_grid_elements_in_order};
    use crate::storage::projection::current_generation;
    use crate::storage::{db, index};

    struct AssociationCandidate<'a> {
        slug: &'a str,
        author: Option<&'a str>,
        url: Option<&'a str>,
        saved_at: &'a str,
        source_link: Option<&'a str>,
        kind: FrontmatterType,
    }

    impl<'a> AssociationCandidate<'a> {
        fn new(slug: &'a str) -> Self {
            AssociationCandidate {
                slug,
                author: None,
                url: None,
                saved_at: "2026-01-01T00:00:00Z",
                source_link: None,
                kind: FrontmatterType::Article,
            }
        }
        fn author(mut self, author: &'a str) -> Self {
            self.author = Some(author);
            self
        }
        fn url(mut self, url: &'a str) -> Self {
            self.url = Some(url);
            self
        }
        fn at(mut self, saved_at: &'a str) -> Self {
            self.saved_at = saved_at;
            self
        }
        /// Extracted from the note `link` names.
        fn from(mut self, link: &'a str) -> Self {
            self.source_link = Some(link);
            self
        }
        fn collection(mut self) -> Self {
            self.kind = FrontmatterType::Channel;
            self
        }
        fn element(&self) -> ElementFile {
            ElementFile {
                slug: self.slug.to_string(),
                frontmatter: Frontmatter {
                    frontmatter_type: self.kind,
                    title: None,
                    description: None,
                    url: self.url.map(str::to_string),
                    file: None,
                    thumbnail: None,
                    video_covers: Vec::new(),
                    tags: Vec::new(),
                    related_notes: self.source_link.map(str::to_string).into_iter().collect(),
                    source_media: None,
                    saved_at: DateTime::new(self.saved_at).unwrap(),
                    source: self
                        .source_link
                        .map(|_| INLINE_MEDIA_EXTRACTION_SOURCE.to_string()),
                    width: None,
                    height: None,
                    author: self.author.map(str::to_string),
                    position: None,
                    color: None,
                    icon: None,
                },
                body: "text".to_string(),
            }
        }
        fn write(self, conn: &Connection) {
            index::upsert_element(conn, &self.element(), None).unwrap();
        }
    }

    type GroupView = (ElementAssociationKind, String, Vec<String>);

    fn author_of(conn: &Connection, slug: &str) -> Option<String> {
        conn.query_row(
            "SELECT association_author FROM elements WHERE slug = ?1",
            [slug],
            |row| row.get(0),
        )
        .unwrap()
    }

    fn groups(conn: &Connection, slug: &str) -> Vec<GroupView> {
        groups_with(conn, slug, &[])
    }

    fn groups_with(conn: &Connection, slug: &str, exclude: &[&str]) -> Vec<GroupView> {
        let exclude: Vec<String> = exclude.iter().map(|slug| slug.to_string()).collect();
        read_element_associations(conn, slug, &exclude)
            .unwrap()
            .groups
            .into_iter()
            .map(|group| {
                (
                    group.kind,
                    group.label,
                    group.elements.into_iter().map(|element| element.slug).collect(),
                )
            })
            .collect()
    }

    fn view(kind: ElementAssociationKind, label: &str, slugs: &[&str]) -> GroupView {
        (
            kind,
            label.to_string(),
            slugs.iter().map(|slug| slug.to_string()).collect(),
        )
    }

    // ─── Keys and inheritance ───────────────────────────────────────────

    #[test]
    fn a_written_element_carries_its_keys() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Post")
            .author(" @Kotecinho ")
            .url("https://www.mek.gallery/item?utm_source=x")
            .write(&conn);
        type Row = (
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<i64>,
        );
        let row: Row = conn
            .query_row(
                "SELECT note_name, association_author, association_author_key, association_site,
                        association_address, association_index_version
                   FROM elements WHERE slug = 'Elements/Post'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
            )
            .unwrap();
        assert_eq!(
            row,
            (
                Some("Post".into()),
                Some("@Kotecinho".into()),
                Some("@kotecinho".into()),
                Some("mek.gallery".into()),
                Some("https://mek.gallery/item".into()),
                Some(ASSOCIATION_INDEX_VERSION),
            )
        );
    }

    #[test]
    fn an_extracted_element_takes_the_author_of_its_source() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Notebook").author("@kotecinho").write(&conn);
        AssociationCandidate::new("Elements/Notebook (image 1)").from("Notebook").write(&conn);
        AssociationCandidate::new("Elements/Own").author("@someone").from("Notebook").write(&conn);

        assert_eq!(author_of(&conn, "Elements/Notebook (image 1)").as_deref(), Some("@kotecinho"));
        assert_eq!(author_of(&conn, "Elements/Own").as_deref(), Some("@someone"));
    }

    #[test]
    fn a_missing_ambiguous_or_own_source_gives_no_author() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Twin").author("@a").write(&conn);
        AssociationCandidate::new("Archive/Twin").author("@b").write(&conn);
        AssociationCandidate::new("Elements/From twin").from("Twin").write(&conn);
        AssociationCandidate::new("Elements/From nothing").from("Nothing").write(&conn);
        AssociationCandidate::new("Elements/Self").author("").from("Self").write(&conn);
        AssociationCandidate::new("Collections/Ideas").author("@c").collection().write(&conn);
        AssociationCandidate::new("Elements/From collection").from("Ideas").write(&conn);

        for slug in ["Elements/From twin", "Elements/From nothing", "Elements/Self", "Elements/From collection"] {
            assert_eq!(author_of(&conn, slug), None, "{slug}");
        }
    }

    #[test]
    fn a_chain_of_extractions_reaches_the_first_own_author() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Root").author("@root").write(&conn);
        AssociationCandidate::new("Elements/Middle").from("Root").write(&conn);
        AssociationCandidate::new("Elements/Leaf").from("Middle").write(&conn);
        assert_eq!(author_of(&conn, "Elements/Leaf").as_deref(), Some("@root"));
    }

    #[test]
    fn a_chain_longer_than_the_limit_gives_no_author() {
        let conn = db::open_memory().unwrap();
        let steps = ASSOCIATION_SOURCE_CHAIN_MAX_STEPS + 1;
        let slugs: Vec<String> = (0..=steps).map(|step| format!("Elements/c{step}")).collect();
        let links: Vec<String> = (0..=steps).map(|step| format!("c{step}")).collect();
        AssociationCandidate::new(&slugs[0]).author("@root").write(&conn);
        for step in 1..=steps {
            AssociationCandidate::new(&slugs[step]).from(&links[step - 1]).write(&conn);
        }
        assert_eq!(
            author_of(&conn, &slugs[ASSOCIATION_SOURCE_CHAIN_MAX_STEPS]).as_deref(),
            Some("@root")
        );
        assert_eq!(author_of(&conn, &slugs[steps]), None);
    }

    #[test]
    fn an_author_removed_inside_a_cycle_does_not_stay() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/A").author("@x").from("B").write(&conn);
        AssociationCandidate::new("Elements/B").from("A").write(&conn);
        assert_eq!(author_of(&conn, "Elements/B").as_deref(), Some("@x"));

        AssociationCandidate::new("Elements/A").from("B").write(&conn);
        assert_eq!(author_of(&conn, "Elements/A"), None);
        assert_eq!(author_of(&conn, "Elements/B"), None);
    }

    #[test]
    fn a_new_author_of_the_source_reaches_every_element_extracted_from_it() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Root").author("@old").write(&conn);
        AssociationCandidate::new("Elements/Middle").from("Root").write(&conn);
        AssociationCandidate::new("Elements/Leaf").from("Middle").write(&conn);

        AssociationCandidate::new("Elements/Root").author("@New").write(&conn);
        assert_eq!(author_of(&conn, "Elements/Middle").as_deref(), Some("@New"));
        assert_eq!(author_of(&conn, "Elements/Leaf").as_deref(), Some("@New"));

        AssociationCandidate::new("Elements/Root").write(&conn);
        assert_eq!(author_of(&conn, "Elements/Leaf"), None);
    }

    #[test]
    fn a_source_written_after_its_extraction_still_gives_its_author() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Piece").from("Source").write(&conn);
        assert_eq!(author_of(&conn, "Elements/Piece"), None);
        AssociationCandidate::new("Elements/Source").author("@late").write(&conn);
        assert_eq!(author_of(&conn, "Elements/Piece").as_deref(), Some("@late"));
    }

    #[test]
    fn deleting_a_source_clears_or_moves_the_inherited_author() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Source").author("@a").write(&conn);
        AssociationCandidate::new("Elements/Piece").from("Source").write(&conn);
        index::remove_element(&conn, "Elements/Source").unwrap();
        assert_eq!(author_of(&conn, "Elements/Piece"), None);

        // Two notes named alike: the bare link is ambiguous until one goes.
        AssociationCandidate::new("Elements/Twin").author("@kept").write(&conn);
        AssociationCandidate::new("Archive/Twin").author("@gone").write(&conn);
        AssociationCandidate::new("Elements/From twin").from("Twin").write(&conn);
        assert_eq!(author_of(&conn, "Elements/From twin"), None);
        index::remove_element(&conn, "Archive/Twin").unwrap();
        assert_eq!(author_of(&conn, "Elements/From twin").as_deref(), Some("@kept"));
    }

    #[test]
    fn a_new_note_of_the_same_name_makes_the_source_ambiguous() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Source").author("@a").write(&conn);
        AssociationCandidate::new("Elements/Piece").from("Source").write(&conn);
        AssociationCandidate::new("Archive/Source").author("@b").write(&conn);
        assert_eq!(author_of(&conn, "Elements/Piece"), None);
    }

    #[test]
    fn renaming_a_source_follows_its_links() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Source").author("@a").write(&conn);
        AssociationCandidate::new("Elements/Piece").from("Source").write(&conn);

        index::rename_slug(&conn, "Elements/Source", "Elements/Renamed").unwrap();
        assert_eq!(author_of(&conn, "Elements/Piece"), None);
        // The in-app rename rewrites the link; the rewritten element follows.
        AssociationCandidate::new("Elements/Piece").from("Renamed").write(&conn);
        assert_eq!(author_of(&conn, "Elements/Piece").as_deref(), Some("@a"));

        // A note taking the old name back becomes the source again.
        AssociationCandidate::new("Elements/Other").from("Source").write(&conn);
        assert_eq!(author_of(&conn, "Elements/Other"), None);
        index::rename_slug(&conn, "Elements/Renamed", "Elements/Source").unwrap();
        assert_eq!(author_of(&conn, "Elements/Other").as_deref(), Some("@a"));
    }

    #[test]
    fn an_inherited_author_written_alone_advances_the_projection() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Source").author("@a").write(&conn);
        AssociationCandidate::new("Elements/Piece").from("Source").write(&conn);
        conn.execute("UPDATE elements SET author = '@b' WHERE slug = 'Elements/Source'", [])
            .unwrap();
        let before = current_generation(&conn).unwrap();
        assert_eq!(refresh_inherited_authors(&conn, &["Source".to_string()]).unwrap(), 1);
        assert!(current_generation(&conn).unwrap() > before);
        assert_eq!(author_of(&conn, "Elements/Piece").as_deref(), Some("@b"));
    }

    #[test]
    fn the_backfill_derives_older_rows_once() {
        let dir = tempfile::TempDir::new().unwrap();
        let vault =
            VaultLayout::with_derived_root(dir.path().join("vault"), dir.path().join("derived"));
        std::fs::create_dir_all(vault.root().join("Elements")).unwrap();
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Source").author("@a").url("https://www.a.com/x#top").write(&conn);
        // A media element made from an open element: `source` is empty, only the
        // note's `Mine Source Media` says it was extracted.
        let mut media_element = AssociationCandidate::new("Elements/Photo").element();
        media_element.frontmatter.related_notes = vec!["Source".into()];
        index::upsert_element(&conn, &media_element, None).unwrap();
        std::fs::write(
            vault.element_path("Elements/Photo"),
            "---\nMine Related Notes:\n  - \"[[Source]]\"\nMine Source Media: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01T00:00:00Z\n---\n",
        )
        .unwrap();
        conn.execute_batch(
            "UPDATE elements SET note_name = NULL, extraction_source_name = NULL,
                    association_author = NULL, association_author_key = NULL,
                    association_site = NULL, association_address = NULL,
                    association_index_version = NULL",
        )
        .unwrap();

        assert_eq!(backfill_association_index(&conn, &vault).unwrap(), 2);
        assert_eq!(author_of(&conn, "Elements/Photo").as_deref(), Some("@a"));
        let address: Option<String> = conn
            .query_row(
                "SELECT association_address FROM elements WHERE slug = 'Elements/Source'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(address.as_deref(), Some("https://a.com/x"));
        assert_eq!(backfill_association_index(&conn, &vault).unwrap(), 0);
    }

    /// SPEC_STORAGE.md, «Прагмы»; SPEC_CLOUD_STORAGE.md: the backfill reads
    /// the notes it needs before its transaction, so another writer of the
    /// index does not wait while a note comes down from iCloud. The read used
    /// to happen inside the transaction, after its first write.
    #[test]
    fn the_backfill_holds_no_write_while_a_note_comes_down() {
        use crate::storage::cloud_files::test_seam;
        let dir = tempfile::TempDir::new().unwrap();
        let vault =
            VaultLayout::with_derived_root(dir.path().join("vault"), dir.path().join("derived"));
        std::fs::create_dir_all(vault.root().join("Elements")).unwrap();
        let index = dir.path().join("index.db");
        let conn = db::open_or_create(&index).unwrap();
        // A row that needs no note comes first: its write begins the
        // transaction before the note below is read.
        AssociationCandidate::new("Elements/Plain").write(&conn);
        let mut media_element = AssociationCandidate::new("Elements/Photo").element();
        media_element.frontmatter.related_notes = vec!["Plain".into()];
        index::upsert_element(&conn, &media_element, None).unwrap();
        let note = vault.element_path("Elements/Photo");
        std::fs::write(
            &note,
            "---\nMine Related Notes:\n  - \"[[Plain]]\"\nMine Source Media: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01T00:00:00Z\n---\n",
        )
        .unwrap();
        conn.execute_batch("UPDATE elements SET association_index_version = NULL").unwrap();
        let other = db::open_or_create(&index).unwrap();
        other.busy_timeout(std::time::Duration::ZERO).unwrap();
        test_seam::mark_offloaded(&note);
        let hold = test_seam::hold_reads_of(&note);

        let backfill = std::thread::spawn({
            let index = index.clone();
            let vault = vault.clone();
            move || {
                let conn = db::open_or_create(&index).unwrap();
                backfill_association_index(&conn, &vault)
            }
        });
        assert!(hold.reached_within(std::time::Duration::from_secs(10)), "the backfill reads the note");
        let written = other.execute_batch(db::busy_index::ANOTHER_WRITE);
        drop(hold);

        assert!(written.is_ok(), "another writer waited for a note to come down: {written:?}");
        assert_eq!(backfill.join().unwrap().unwrap(), 2);
        assert_eq!(author_of(&conn, "Elements/Photo"), author_of(&conn, "Elements/Plain"));
    }

    // ─── Groups of the open element ────────────────────────────────────────

    #[test]
    fn the_open_element_sees_the_same_address_then_the_same_author() {
        let conn = db::open_memory().unwrap();
        let post = "https://x.com/kotecinho/status/1";
        let fragment = format!("{post}#m");
        AssociationCandidate::new("Elements/Open").author("@kotecinho").url(post).at("2026-01-05T00:00:00Z").write(&conn);
        AssociationCandidate::new("Elements/Piece").author("@Kotecinho").url(&fragment).at("2026-01-04T00:00:00Z").write(&conn);
        AssociationCandidate::new("Elements/Other post")
            .author("@kotecinho")
            .url("https://x.com/kotecinho/status/2")
            .at("2026-01-03T00:00:00Z")
            .write(&conn);
        AssociationCandidate::new("Elements/No address").author("@kotecinho").at("2026-01-02T00:00:00Z").write(&conn);
        AssociationCandidate::new("Elements/Stranger").author("@other").url("https://x.com/other/status/3").write(&conn);

        assert_eq!(
            groups(&conn, "Elements/Open"),
            vec![
                view(ElementAssociationKind::Address, post, &["Elements/Piece"]),
                view(ElementAssociationKind::Author, "@kotecinho", &["Elements/Other post", "Elements/No address"]),
            ]
        );
        // Without an address the author group keeps elements without one.
        assert_eq!(
            groups(&conn, "Elements/No address"),
            vec![view(
                ElementAssociationKind::Author,
                "@kotecinho",
                &["Elements/Open", "Elements/Piece", "Elements/Other post"],
            )]
        );
    }

    #[test]
    fn related_notes_the_element_itself_and_collections_stay_out() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Open").author("@a").write(&conn);
        AssociationCandidate::new("Elements/Related").author("@a").write(&conn);
        AssociationCandidate::new("Elements/Kept").author("@a").write(&conn);
        AssociationCandidate::new("Collections/A").author("@a").collection().write(&conn);
        assert_eq!(
            groups_with(&conn, "Elements/Open", &["Elements/Related"]),
            vec![view(ElementAssociationKind::Author, "@a", &["Elements/Kept"])]
        );
    }

    #[test]
    fn a_site_groups_only_elements_without_an_author() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Open").url("https://www.niklasrosen.se/a").write(&conn);
        AssociationCandidate::new("Elements/Page").url("https://niklasrosen.se/b").write(&conn);
        AssociationCandidate::new("Elements/Authored").author("@niklas").url("https://niklasrosen.se/c").write(&conn);
        AssociationCandidate::new("Elements/Same").url("https://niklasrosen.se/a#x").write(&conn);
        AssociationCandidate::new("Elements/Platform").url("https://x.com/a").write(&conn);
        AssociationCandidate::new("Elements/Platform 2").url("https://x.com/b").write(&conn);

        assert_eq!(
            groups(&conn, "Elements/Open"),
            vec![
                view(ElementAssociationKind::Address, "https://niklasrosen.se/a", &["Elements/Same"]),
                view(ElementAssociationKind::Site, "niklasrosen.se", &["Elements/Page"]),
            ]
        );
        assert!(groups(&conn, "Elements/Authored").is_empty());
        assert!(groups(&conn, "Elements/Platform").is_empty());
    }

    #[test]
    fn a_group_shows_all_its_rows_newest_first_up_to_its_bound() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Open").url("https://door.link/").at("2026-02-01T00:00:00Z").write(&conn);
        let save = |step: usize| {
            let slug = format!("Elements/Save {step}");
            let date = format!("2026-01-01T{:02}:{:02}:00Z", step / 60, step % 60);
            AssociationCandidate::new(&slug).url("https://door.link").at(&date).write(&conn);
        };
        for step in 1..=8 {
            save(step);
        }
        assert_eq!(
            groups(&conn, "Elements/Open")[0].2,
            (1..=8).rev().map(|step| format!("Elements/Save {step}")).collect::<Vec<_>>()
        );

        // Past the bound the newest stay and the oldest is left out.
        for step in 9..=ELEMENT_ASSOCIATION_MAX_ROWS + 1 {
            save(step);
        }
        let bounded = &groups(&conn, "Elements/Open")[0].2;
        assert_eq!(bounded.len(), ELEMENT_ASSOCIATION_MAX_ROWS);
        assert_eq!(bounded[0], format!("Elements/Save {}", ELEMENT_ASSOCIATION_MAX_ROWS + 1));
        assert_eq!(bounded[ELEMENT_ASSOCIATION_MAX_ROWS - 1], "Elements/Save 2");
    }

    #[test]
    fn elements_without_keys_and_unknown_elements_have_no_groups() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/Bare").write(&conn);
        AssociationCandidate::new("Elements/Bare 2").write(&conn);
        assert!(groups(&conn, "Elements/Bare").is_empty());
        assert!(groups(&conn, "Elements/Unknown").is_empty());
    }

    // ─── The author's feed ──────────────────────────────────────────────

    #[test]
    fn the_author_feed_reads_every_element_of_the_author_in_feed_order() {
        let conn = db::open_memory().unwrap();
        AssociationCandidate::new("Elements/One").author("@Kotecinho").at("2026-01-01T00:00:00Z").write(&conn);
        AssociationCandidate::new("Elements/Two").author("@kotecinho").at("2026-01-02T00:00:00Z").write(&conn);
        AssociationCandidate::new("Elements/Piece").from("Two").at("2026-01-03T00:00:00Z").write(&conn);
        AssociationCandidate::new("Elements/Other").author("@other").write(&conn);
        let location = TabLocation::Author { author: "@KOTECINHO".into() };
        let slugs = |order, limit| {
            let (elements, has_more) =
                list_grid_elements_in_order(&conn, &location, None, limit, order).unwrap();
            (elements.into_iter().map(|element| element.slug).collect::<Vec<_>>(), has_more)
        };
        assert_eq!(slugs(FeedOrder::Newest, 10).0, ["Elements/Piece", "Elements/Two", "Elements/One"]);
        assert_eq!(
            slugs(FeedOrder::Oldest, 2),
            (vec!["Elements/One".to_string(), "Elements/Two".to_string()], true)
        );
        let empty = TabLocation::Author { author: "  ".into() };
        assert!(list_grid_elements_in_order(&conn, &empty, None, 10, FeedOrder::Newest)
            .unwrap()
            .0
            .is_empty());
    }

    #[test]
    fn groups_and_the_author_feed_read_through_their_indexes() {
        let conn = db::open_memory().unwrap();
        for step in 0..50 {
            let slug = format!("Elements/Element {step}");
            let author = format!("@author{}", step % 5);
            let url = format!("https://site{}.com/page{}", step % 7, step % 11);
            AssociationCandidate::new(&slug).author(&author).url(&url).write(&conn);
        }
        let plan = |sql: &str| -> String {
            let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
            let values = vec![Value::Null; stmt.parameter_count()];
            stmt.query_map(rusqlite::params_from_iter(values), |row| row.get::<_, String>(3))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap()
                .join("\n")
        };
        // The author's feed reads through the index of its own order
        // (SPEC_STORAGE.md, «Страница ленты по ключу»).
        let feed = plan(&author_feed_sql(FeedOrder::Newest));
        assert!(feed.contains("idx_elements_author_feed_newest"), "{feed}");

        let rule = |kind, value: &str| GroupRule { kind, label: value.into(), value: value.into() };
        let cases = [
            (rule(ElementAssociationKind::Address, "x"), vec![], "idx_elements_association_address"),
            // An author's group is his elements in the feed's order: the index
            // of the author's feed holds exactly that.
            (
                rule(ElementAssociationKind::Author, "x"),
                vec![rule(ElementAssociationKind::Address, "y")],
                "idx_elements_author_feed_newest",
            ),
            (rule(ElementAssociationKind::Site, "x"), vec![], "idx_elements_association_site"),
        ];
        for (current, earlier, index) in cases {
            let (sql, _) = group_query(&current, &earlier, 1, "[]").unwrap();
            let group = plan(&sql);
            assert!(group.contains(index), "{index}: {group}");
            assert!(!group.lines().any(|line| line.trim() == "SCAN b"), "{group}");
        }
    }
}
