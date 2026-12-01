//! Atomic route-facing snapshots of the rebuildable SQLite projection.
//!
//! Contract: SPEC_STORAGE.md#storageprojection--committed-generation-contract

use anyhow::{Context, Result};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::storage::index::{self, LightElement};

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, specta::Type,
)]
#[serde(transparent)]
#[specta(transparent)]
pub struct ProjectionRevision(pub u64);

impl std::fmt::Display for ProjectionRevision {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(formatter)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct GridSnapshot {
    pub generation: ProjectionRevision,
    pub elements: Vec<LightElement>,
    pub total_elements: usize,
    pub has_more: bool,
}

/// The named elements as the feed of a place holds them now: what a page that
/// knows which elements changed reads instead of the whole feed
/// (SPEC_STORAGE.md, «Частичное чтение ленты»).
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct FeedPatch {
    pub path: String,
    pub generation: ProjectionRevision,
    /// The named elements that stand in the feed within the page's range, in
    /// feed order. A named element that is not here left the page's list.
    pub rows: Vec<crate::storage::element_queries::FeedPatchRow>,
    pub total_elements: usize,
    /// Whether the feed holds elements after the page's range.
    pub has_more: bool,
    /// The page's last element is not in the feed, so its range cannot be told:
    /// the page reads the feed in full.
    pub range_lost: bool,
}

/// Read the elements `elements` of the feed of `location`, their places, the
/// revision and the totals under one snapshot. `end` is the last element the
/// page holds that is not among `elements`; `None` when it holds the whole feed.
pub fn read_feed_patch(
    conn: &Connection,
    path: String,
    location: &crate::domain::windows::TabLocation,
    order: crate::storage::element_queries::FeedOrder,
    elements: &[i64],
    end: Option<i64>,
) -> Result<FeedPatch> {
    read_projection_snapshot(conn, |conn, generation| {
        let patch =
            crate::storage::element_queries::feed_patch_rows(conn, location, order, elements, end)?;
        Ok(FeedPatch {
            path,
            generation,
            rows: patch.rows,
            total_elements: index::count_grid_elements(conn)?,
            has_more: patch.has_more,
            range_lost: patch.range_lost,
        })
    })
}

/// Return the persisted identity of the currently committed projection.
pub fn current_generation(conn: &Connection) -> Result<ProjectionRevision> {
    let value: i64 = conn
        .query_row(
            "SELECT generation FROM projection_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .context("failed to read projection generation")?;
    Ok(ProjectionRevision(
        u64::try_from(value).context("projection generation is negative")?,
    ))
}

/// Read one route-facing projection under a single SQLite snapshot.
///
/// The caller owns the DTO shape; this module owns the revision/read atomicity
/// shared by Grid, taxonomy, sidebar previews and Graph.
pub fn read_projection_snapshot<T>(
    conn: &Connection,
    read: impl FnOnce(&Connection, ProjectionRevision) -> Result<T>,
) -> Result<T> {
    conn.execute_batch("SAVEPOINT read_projection_snapshot")
        .context("failed to begin projection snapshot")?;
    let result = (|| -> Result<T> {
        let revision = current_generation(conn)?;
        read(conn, revision)
    })();

    match result {
        Ok(snapshot) => {
            conn.execute_batch("RELEASE SAVEPOINT read_projection_snapshot")
                .context("failed to release projection snapshot")?;
            Ok(snapshot)
        }
        Err(error) => {
            let rollback = conn.execute_batch(
                "ROLLBACK TO SAVEPOINT read_projection_snapshot;
                 RELEASE SAVEPOINT read_projection_snapshot;",
            );
            match rollback {
                Ok(()) => Err(error),
                Err(rollback_error) => Err(error.context(format!(
                    "projection snapshot rollback also failed: {rollback_error}"
                ))),
            }
        }
    }
}

/// Read one coherent route snapshot. The savepoint establishes one SQLite
/// snapshot for generation, rows and totals, and remains nestable for tests and
/// search paths that already own a transaction.
pub fn read_grid_snapshot(
    conn: &Connection,
    location: &crate::domain::windows::TabLocation,
    after: Option<&crate::storage::element_queries::FeedPageToken>,
    limit: usize,
    order: crate::storage::element_queries::FeedOrder,
) -> Result<GridSnapshot> {
    read_projection_snapshot(conn, |conn, generation| {
        let total_elements = index::count_grid_elements(conn)?;
        let (elements, has_more) = crate::storage::element_queries::list_feed_page(
            conn,
            location,
            after,
            limit,
            order,
            total_elements,
        )?;
        Ok(GridSnapshot {
            generation,
            elements,
            total_elements,
            has_more,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::{ElementFile, FrontmatterType, DateTime, Frontmatter};
    use crate::storage::{db, index};

    fn element(slug: &str) -> ElementFile {
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Article,
                title: None,
                description: None,
                url: None,
                file: None,
                thumbnail: None,
                video_covers: Vec::new(),
                tags: Vec::new(),
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-07-11T00:00:00Z").unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: "Readable body".to_string(),
        }
    }

    #[test]
    fn element_and_preview_writes_advance_the_persisted_generation() {
        let conn = db::open_memory().unwrap();
        assert_eq!(current_generation(&conn).unwrap(), ProjectionRevision(0));

        index::upsert_element(&conn, &element("one"), None).unwrap();
        let after_insert = current_generation(&conn).unwrap();
        assert!(after_insert > ProjectionRevision(0));

        conn.execute(
            "UPDATE elements SET preview_state = 'ready' WHERE slug = 'one'",
            [],
        )
        .unwrap();
        let after_preview = current_generation(&conn).unwrap();
        assert!(after_preview > after_insert);

        index::remove_element(&conn, "one").unwrap();
        assert!(current_generation(&conn).unwrap() > after_preview);
    }

    /// The partial read of an element whose preview became ready gives the row a
    /// full read gives, at the newer revision; an element that is gone is not
    /// answered.
    #[test]
    fn feed_patch_matches_the_feed_and_tracks_readiness() {
        use crate::domain::windows::TabLocation;
        use crate::storage::element_queries::FeedOrder;

        let conn = db::open_memory().unwrap();
        index::upsert_element(&conn, &element("one"), None).unwrap();
        index::upsert_element(&conn, &element("other"), None).unwrap();
        let one: i64 = conn
            .query_row("SELECT id FROM elements WHERE slug = 'one'", [], |row| row.get(0))
            .unwrap();
        let elements = [one, one, 9_999];
        let read = |conn: &Connection| {
            read_feed_patch(conn, "/vault".into(), &TabLocation::Everything, FeedOrder::Newest, &elements, None)
                .unwrap()
        };
        let before = read(&conn);
        assert_eq!(before.rows.len(), 1);
        assert!(before.rows[0].element.preview_manifest.is_none());
        conn.execute("UPDATE elements SET preview_state = 'ready', preview_manifest = '{}' WHERE slug = 'one'", []).unwrap();
        let after = read(&conn);
        assert!(after.generation > before.generation);
        assert_eq!(after.path, "/vault");
        assert_eq!(after.total_elements, 2);
        let full = read_grid_snapshot(&conn, &TabLocation::Everything, None, 20, FeedOrder::Newest).unwrap();
        assert_eq!(&after.rows[0].element, full.elements.iter().find(|row| row.slug == "one").unwrap());
        assert_eq!(after.rows[0].element.preview_manifest.as_deref(), Some("{}"));
        index::remove_element(&conn, "one").unwrap();
        assert!(read(&conn).rows.is_empty());
    }

    #[test]
    fn grid_snapshot_carries_the_committed_generation() {
        let conn = db::open_memory().unwrap();
        index::upsert_element(&conn, &element("one"), None).unwrap();

        let snapshot = read_grid_snapshot(&conn, &crate::domain::windows::TabLocation::Everything, None, 20, crate::storage::element_queries::FeedOrder::Newest).unwrap();

        assert_eq!(snapshot.generation, current_generation(&conn).unwrap());
        assert_eq!(snapshot.total_elements, 1);
        assert_eq!(snapshot.elements[0].slug, "one");
        assert!(!snapshot.has_more);
    }

    #[test]
    fn shared_snapshot_helper_keeps_revision_and_rows_on_one_sqlite_view() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("projection.db");
        let writer = db::open_or_create(&db_path).unwrap();
        index::upsert_element(&writer, &element("one"), None).unwrap();
        drop(writer);

        let reader = db::open_read_only(&db_path).unwrap();
        let (read_started_tx, read_started_rx) = std::sync::mpsc::channel();
        let (write_done_tx, write_done_rx) = std::sync::mpsc::channel();
        let writer_path = db_path.clone();
        let writer_thread = std::thread::spawn(move || {
            read_started_rx.recv().unwrap();
            let writer = db::open_or_create(&writer_path).unwrap();
            index::upsert_element(&writer, &element("two"), None).unwrap();
            write_done_tx.send(()).unwrap();
        });

        let (revision, before, after) = read_projection_snapshot(&reader, |conn, revision| {
            let before = index::count_grid_elements(conn)?;
            read_started_tx.send(()).unwrap();
            write_done_rx.recv().unwrap();
            let after = index::count_grid_elements(conn)?;
            Ok((revision, before, after))
        })
        .unwrap();
        writer_thread.join().unwrap();

        assert_eq!((before, after), (1, 1));
        let latest = db::open_read_only(&db_path).unwrap();
        assert!(current_generation(&latest).unwrap() > revision);
        assert_eq!(index::count_grid_elements(&latest).unwrap(), 2);
    }
}
