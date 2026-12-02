//! SPEC_NOTE_BODY_CONTENT.md, МТ9 and МТ11.9: the conversion of notes on
//! temporary spaces (МТ-Т6–МТ-T9, МТ-Т19).

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::time::UNIX_EPOCH;

use super::*;
use crate::storage::{db, search_engine, thumbnails};

const YOUTUBE_URL: &str = "url: https://www.youtube.com/watch?v=E_Mqf-Guuik\n";
const YOUTUBE_LINE: &str = "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)";
const SAVED_AT: &str = "saved_at: 2026-11-30T10:00:00\n";

/// The time every note of a test space was last changed: long before the
/// quiet minute of МТ9.5, and unlike the time of any write a test makes.
fn long_ago() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_700_000_000)
}

/// A space with its derived store beside it and its index, as the app holds
/// it.
struct Space {
    _dir: tempfile::TempDir,
    vault: VaultLayout,
    conn: Connection,
}

impl Space {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        std::fs::create_dir_all(root.join("Media")).unwrap();
        let vault = VaultLayout::with_derived_root(root, dir.path().join("vaults/space-id"));
        std::fs::create_dir_all(vault.thumbs_dir()).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        Self { _dir: dir, vault, conn }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.vault.root().join(format!("{name}.md"))
    }

    /// A note of exactly these bytes, last changed long ago.
    fn raw(&self, name: &str, text: &str) -> &Self {
        let path = self.path(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        set_modified(&path, long_ago()).unwrap();
        self
    }

    /// A note Mine saved: `properties`, then `saved_at`, then `body`.
    fn note(&self, name: &str, properties: &str, body: &str) -> &Self {
        self.raw(name, &format!("---\n{properties}{SAVED_AT}---\n{body}"))
    }

    fn picture(&self, path: &str) -> &Self {
        let path = self.vault.root().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        image::RgbImage::from_pixel(96, 64, image::Rgb([120, 180, 200]))
            .save_with_format(path, image::ImageFormat::Jpeg)
            .unwrap();
        self
    }

    fn file(&self, path: &str, bytes: &[u8]) -> &Self {
        std::fs::write(self.vault.root().join(path), bytes).unwrap();
        self
    }

    fn text(&self, name: &str) -> String {
        std::fs::read_to_string(self.path(name)).unwrap()
    }

    fn modified(&self, name: &str) -> SystemTime {
        std::fs::metadata(self.path(name)).unwrap().modified().unwrap()
    }

    /// The pass over the space that brings the index to its files.
    fn index(&self) -> reconcile::ReconcileReport {
        reconcile::reconcile_vault(&self.conn, &self.vault).unwrap()
    }

    /// The index, every preview, every thumbnail and the search documents,
    /// as an open space has them.
    fn settle(&self) -> &Self {
        self.index();
        derived_preview::reconcile_all_previews(&self.conn, &self.vault).unwrap();
        for slug in self.slugs() {
            let element = index::get_element(&self.conn, &slug).unwrap().unwrap().to_domain_element().unwrap();
            if thumbnails::element_has_renderable_source(&element) {
                thumbnails::generate_for_element(&element, &self.vault);
                index::sync_thumb_metadata(&self.conn, &slug, &self.vault.thumb_path(&slug), Some(self.vault.root()))
                    .unwrap();
            }
        }
        search_engine::sync_search_documents(&self.conn).unwrap();
        self
    }

    fn slugs(&self) -> Vec<String> {
        self.conn
            .prepare("SELECT slug FROM elements ORDER BY slug")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn convert(&self) -> PassReport {
        convert_queue(&self.conn, &self.vault, &ConversionChecks::outside_the_app()).unwrap()
    }

    fn column(&self, slug: &str, column: &str) -> Option<String> {
        self.conn
            .query_row(
                &format!("SELECT CAST({column} AS TEXT) FROM elements WHERE slug = ?1"),
                [slug],
                |row| row.get(0),
            )
            .unwrap()
    }

    /// What must not move with the form of a note (МТ9.12, 2). The path of
    /// the media file is that of a media element: an element with its own
    /// text has no primary media file in the current form (МТ2.3).
    fn reading(&self, slug: &str) -> Vec<Option<String>> {
        let mut reading = ["id", "element_kind", "frontmatter_type", "preview_manifest", "feed_playback", "width", "height"]
            .map(|column| self.column(slug, column))
            .to_vec();
        if self.column(slug, "element_kind").as_deref() == Some("media") {
            reading.push(self.column(slug, "media_file"));
        }
        reading
    }

    /// The state of every preview with the manifest it was made by.
    fn preview_states(&self) -> Vec<(String, String, Option<String>)> {
        self.conn
            .prepare("SELECT slug, preview_state, preview_manifest FROM elements ORDER BY slug")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    /// Every chunk of the search documents and every vector, by row.
    fn search_rows(&self) -> Vec<String> {
        let rows = |sql: &str| -> Vec<String> {
            self.conn
                .prepare(sql)
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        let mut all = rows(
            "SELECT id || '|' || element_id || '|' || field || '|' || chunk_index || '|' || text_hash || '|' || updated_at
             FROM search_chunks ORDER BY id",
        );
        all.extend(rows(
            "SELECT chunk_id || '|' || model_id || '|' || text_hash || '|' || hex(vector) FROM search_embeddings ORDER BY chunk_id",
        ));
        all
    }
}

/// Every file below `root` with its bytes and the time of its last change.
fn tree(root: &Path) -> BTreeMap<PathBuf, (Vec<u8>, SystemTime)> {
    let mut files = BTreeMap::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                folders.push(path);
            } else {
                let modified = entry.metadata().unwrap().modified().unwrap();
                files.insert(path.strip_prefix(root).unwrap().to_path_buf(), (std::fs::read(&path).unwrap(), modified));
            }
        }
    }
    files
}

fn left<'r>(report: &'r PassReport, slug: &str) -> &'r Left {
    report
        .left
        .iter()
        .find(|(left_slug, _)| left_slug == slug)
        .map(|(_, left)| left)
        .unwrap_or_else(|| panic!("{slug} was not left: {report:?}"))
}

fn converted_slugs(report: &PassReport) -> Vec<&str> {
    report.converted.iter().map(|converted| converted.slug.as_str()).collect()
}

/// The notes of the person's space that the conversion changes, by kind
/// (SPEC_NOTE_BODY_CONTENT.md, «Настоящие заметки»), with notes it leaves.
fn space_of_notes_to_convert() -> Space {
    let space = Space::new();
    for name in ["shot", "page", "romina", "cover", "both", "post", "film"] {
        space.picture(&format!("Media/{name}.jpg"));
    }
    space
        .note("Picture", "url: https://example.com/shot\nfile: \"[[shot.jpg]]\"\n", "")
        .note("Link", "url: https://example.com/a\nfile: \"[[page.jpg]]\"\n", "# A page\n")
        .note(
            "Earlier link",
            "title: Romina Malta\nurl: https://romi.link\nfile: \"[[romina.jpg]]\"\nthumbnail: cover.jpg\n",
            "",
        )
        .note("Both", "file: \"[[both.jpg]]\"\n", "![[both.jpg]]\n")
        .note("Film", &format!("{YOUTUBE_URL}thumbnail: film.jpg\n"), "# Film\n\n**0:04** · words\n")
        .note("Post", "url: https://x.com/a/status/1\n", "Words of the post.\n\n![[post.jpg]]\n")
        .note("Words", "", "# Words\n\nOnly text.\n");
    space
}

// ─── МТ9.3: the queue ───────────────────────────────────────────────────────

#[test]
fn the_queue_is_the_notes_the_index_holds_in_the_earlier_form() {
    let space = space_of_notes_to_convert();
    space.index();
    assert_eq!(queue(&space.conn, &space.vault).unwrap(), ["Both", "Earlier link", "Film", "Link", "Picture"]);
    assert!(any_queued(&space.conn, &["Words".to_string(), "Film".to_string()]).unwrap());
    assert!(!any_queued(&space.conn, &["Words".to_string(), "Post".to_string(), "No such".to_string()]).unwrap());
}

/// МТ9.3, МТ8.2: the first opening after the index of schema 12. The
/// generation of schema 13 starts from a copy of that index, whose step
/// leaves every row out of the queue; the media backfill of version 10
/// judges the rows on a thread of its own, row by row, while the opening's
/// pass of the conversion reads the queue. On 02.12.2026 the installed Mine
/// read the queue when the backfill had judged 195 rows of 374, and 179
/// notes waited for the next opening. The queue a pass reads holds every
/// note of the earlier form, and one pass converts them all.
#[test]
fn the_first_pass_after_the_index_of_schema_12_converts_every_note_of_the_earlier_form() {
    let space = space_of_notes_to_convert();
    space.index();
    let Space { _dir, vault, conn } = space;
    drop(conn);

    // The index as a build of schema 12 and media version 9 left it in its
    // own generation: no row took its media file from the text, and no row
    // has the columns of schema 13.
    let generations = vault.derived_root().join("indexes");
    std::fs::rename(vault.index_generation_dir(), generations.join("schema-12-semantics-1")).unwrap();
    let previous = db::open_or_create(&generations.join("schema-12-semantics-1").join("index.db")).unwrap();
    previous
        .execute_batch(
            "UPDATE elements SET media_file = NULL WHERE media_file_origin = 'body';
             UPDATE elements SET media_index_version = 9;
             ALTER TABLE elements DROP COLUMN legacy_format;
             ALTER TABLE elements DROP COLUMN video_covers;
             ALTER TABLE elements DROP COLUMN media_file_origin;
             PRAGMA user_version = 12;
             PRAGMA wal_checkpoint(TRUNCATE);",
        )
        .unwrap();
    drop(previous);

    // The opening: the generation of schema 13 from the copy, then the pass
    // over the space, which finds every note as the index knows it.
    let (vault, conn, _) = db::open_vault_index(vault).unwrap();
    let opening = reconcile::reconcile_vault(&conn, &vault).unwrap();
    assert!(opening.upserted.is_empty(), "{:?}", opening.upserted);

    assert_eq!(queue(&conn, &vault).unwrap(), ["Both", "Earlier link", "Film", "Link", "Picture"]);
    let report = convert_queue(&conn, &vault, &ConversionChecks::outside_the_app()).unwrap();
    assert_eq!(converted_slugs(&report), ["Both", "Earlier link", "Film", "Link", "Picture"]);
    assert!(queue(&conn, &vault).unwrap().is_empty());
}

// ─── МТ9.2, МТ9.6: what is written ──────────────────────────────────────────

/// Only the `file` line and the embed change; every other byte of the note
/// and every other file of the space stay.
#[test]
fn a_converted_note_differs_by_the_file_line_and_the_embed_only() {
    let space = space_of_notes_to_convert();
    space.raw(
        "Mine and theirs",
        "---\r\n# kept comment\r\nrating: 5\r\nfile: \"[[shot.jpg]]\"\r\naliases:\r\n  - one\r\nsaved_at: 2026-11-30T10:00:00\r\n---\r\n# Title\r\n\r\nWords.\r\n",
    );
    space.index();
    let before = tree(space.vault.root());

    let report = space.convert();

    assert_eq!(report.converted.len(), 6);
    assert!(report.left.is_empty(), "{:?}", report.left);
    let properties = |text: &str| format!("---\n{text}{SAVED_AT}---\n");
    assert_eq!(
        space.text("Picture"),
        format!("{}![[shot.jpg]]\n", properties("url: https://example.com/shot\n"))
    );
    assert_eq!(
        space.text("Link"),
        format!("{}# A page\n\n![[page.jpg]]\n", properties("url: https://example.com/a\n"))
    );
    assert_eq!(
        space.text("Earlier link"),
        format!(
            "{}![[romina.jpg]]\n",
            properties("title: Romina Malta\nurl: https://romi.link\nthumbnail: cover.jpg\n")
        )
    );
    assert_eq!(space.text("Both"), format!("{}![[both.jpg]]\n", properties("")));
    assert_eq!(
        space.text("Film"),
        format!(
            "{}# Film\n\n{YOUTUBE_LINE}\n\n**0:04** · words\n",
            properties(&format!("{YOUTUBE_URL}thumbnail: film.jpg\n"))
        )
    );
    assert_eq!(
        space.text("Mine and theirs"),
        "---\r\n# kept comment\r\nrating: 5\r\naliases:\r\n  - one\r\nsaved_at: 2026-11-30T10:00:00\r\n---\r\n# Title\r\n\r\n![[shot.jpg]]\r\n\r\nWords.\r\n"
    );

    // Nothing else of the space moved: no other note, no media file.
    let after = tree(space.vault.root());
    assert_eq!(after.keys().collect::<Vec<_>>(), before.keys().collect::<Vec<_>>());
    let converted: Vec<PathBuf> = converted_slugs(&report).iter().map(|slug| PathBuf::from(format!("{slug}.md"))).collect();
    for (path, file) in &before {
        if !converted.contains(path) {
            assert_eq!(&after[path], file, "{}", path.display());
        }
    }

    let change = |slug: &str| report.converted.iter().find(|converted| converted.slug == slug).unwrap().change;
    assert_eq!(change("Picture"), Change { drops_file_property: true, embeds_file: true, adds_youtube_line: false });
    assert_eq!(change("Both"), Change { drops_file_property: true, embeds_file: false, adds_youtube_line: false });
    assert_eq!(change("Film"), Change { drops_file_property: false, embeds_file: false, adds_youtube_line: true });
}

// ─── МТ-Т6: the previews ────────────────────────────────────────────────────

/// The requirement of the person: no preview is made again. After the
/// conversion every preview and thumbnail is the same file, byte for byte
/// and by its time, the preview pass and the thumbnail check find nothing
/// to do, and the search rewrites no document and no vector.
#[test]
fn a_converted_note_keeps_its_previews_its_thumbnail_and_its_search_document() {
    let space = space_of_notes_to_convert();
    space.settle();
    let slugs = space.slugs();
    let pictures_before = tree(&space.vault.thumbs_dir());
    assert!(pictures_before.len() >= 10, "the previews are on disk: {}", pictures_before.len());
    let states_before = space.preview_states();
    assert!(states_before.iter().all(|(_, state, _)| state == "ready"), "{states_before:?}");
    let readings_before: Vec<_> = slugs.iter().map(|slug| space.reading(slug)).collect();
    let search_before = space.search_rows();
    assert!(!search_before.is_empty());

    let report = space.convert();

    assert_eq!(converted_slugs(&report), ["Both", "Earlier link", "Film", "Link", "Picture"]);
    assert_eq!(space.column("Picture", "media_file_origin").as_deref(), Some("body"));
    for converted in &report.converted {
        assert_eq!(converted.pictures, Pictures::Kept, "{}", converted.slug);
        assert!(converted.time_kept, "{}", converted.slug);
    }
    // The pictures are the same files.
    assert_eq!(tree(&space.vault.thumbs_dir()), pictures_before);
    // The rows read as before, their previews ready by the same manifests.
    assert_eq!(space.preview_states(), states_before);
    assert_eq!(slugs.iter().map(|slug| space.reading(slug)).collect::<Vec<_>>(), readings_before);
    assert!(queue(&space.conn, &space.vault).unwrap().is_empty());

    // The pass over the space reads no note: the index holds the stamp of
    // each written file.
    let pass = space.index();
    assert_eq!((pass.content_reads, pass.upserted.len(), pass.dependency_changed.len()), (0, 0, 0));
    // The preview pass makes nothing and changes no state.
    let previews = derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(previews.regenerated, 0);
    assert!(previews.changed_slugs.is_empty(), "{:?}", previews.changed_slugs);
    assert!(previews.failed.is_empty());
    assert_eq!(space.preview_states(), states_before);
    // The thumbnail check finds every thumbnail fresh.
    for slug in &slugs {
        let element = index::get_element(&space.conn, slug).unwrap().unwrap().to_domain_element().unwrap();
        if thumbnails::element_has_renderable_source(&element) {
            assert!(
                thumbnails::is_thumb_fresh(&space.vault.thumb_path(slug), &space.vault.element_path(slug), &element, &space.vault),
                "{slug}"
            );
        }
    }
    assert_eq!(tree(&space.vault.thumbs_dir()), pictures_before);
    // The search compares the documents once and rewrites none.
    assert_eq!(search_engine::sync_search_documents(&space.conn).unwrap(), 0);
    assert_eq!(space.search_rows(), search_before);

    // МТ9.9: a second pass has nothing to do.
    let again = space.convert();
    assert!(again.converted.is_empty() && again.left.is_empty(), "{again:?}");
}

/// The pass over the space the app runs goes through the history of files
/// first, which names every note that changed since it last looked. The
/// conversion lets the history take up the notes it wrote, so the pass
/// after reads none of them and no preview is looked at again.
#[test]
fn the_pass_of_the_app_after_a_conversion_reads_no_converted_note() {
    let space = space_of_notes_to_convert();
    let runtime_pass = || reconcile::reconcile_runtime_vault_with_progress(&space.conn, &space.vault, &|_, _| {}).unwrap();
    runtime_pass();
    space.settle();
    let states_before = space.preview_states();

    assert_eq!(space.convert().converted.len(), 5);

    let pass = runtime_pass();
    assert_eq!((pass.content_reads, pass.upserted.len(), pass.dependency_changed.len()), (0, 0, 0));
    assert_eq!(space.preview_states(), states_before);

    // The same after the way back.
    assert_eq!(roll_back(&space.conn, &space.vault).unwrap().restored.len(), 5);
    let pass = runtime_pass();
    assert_eq!((pass.content_reads, pass.upserted.len()), (0, 0));
    assert_eq!(space.preview_states(), states_before);
}

/// A note the index drew from other pictures than the written note is drawn
/// from is an ordinary write: its pictures are made again, the pictures of
/// every other note stay.
#[test]
fn a_note_drawn_from_other_pictures_is_made_again_alone() {
    let space = Space::new();
    space
        .picture("Media/one.jpg")
        .picture("Media/two.jpg")
        .picture("Media/other.jpg")
        .note("One", "file: \"[[one.jpg]]\"\n", "")
        .note("Two", "file: \"[[two.jpg]]\"\n", "");
    space.settle();
    // The plan the index holds of `Two` names another picture: as if the
    // preview had been planned by another reading of the note.
    let manifest = space.column("Two", "preview_manifest").unwrap();
    assert!(manifest.contains("Media/two.jpg"));
    space
        .conn
        .execute(
            "UPDATE elements SET preview_manifest = ?1 WHERE slug = 'Two'",
            [manifest.replace("Media/two.jpg", "Media/other.jpg")],
        )
        .unwrap();
    let pictures_before = tree(&space.vault.thumbs_dir());

    let report = space.convert();

    let of = |slug: &str| report.converted.iter().find(|converted| converted.slug == slug).unwrap().clone();
    assert_eq!((of("One").pictures, of("One").time_kept), (Pictures::Kept, true));
    assert_eq!((of("Two").pictures, of("Two").time_kept), (Pictures::ToMake, false));
    assert_eq!(space.modified("One"), long_ago());
    assert_ne!(space.modified("Two"), long_ago());
    assert_eq!(space.column("Two", "preview_state").as_deref(), Some("ready"));
    assert!(space.column("Two", "preview_manifest").unwrap().contains("Media/two.jpg"));
    let pictures_after = tree(&space.vault.thumbs_dir());
    for (path, picture) in &pictures_before {
        let of_two = path.to_string_lossy().contains("Two");
        assert_eq!(pictures_after.get(path) != Some(picture), of_two, "{}", path.display());
    }
    // Both the index and the previews are settled.
    assert_eq!(space.index().content_reads, 0);
    assert_eq!(derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap().regenerated, 0);
}

/// A preview that was not ready is not declared ready: it is made the usual
/// way, and the note keeps its time.
#[test]
fn a_preview_that_was_not_ready_is_made_the_usual_way() {
    let space = Space::new();
    space.picture("Media/one.jpg").note("One", "file: \"[[one.jpg]]\"\n", "");
    space.index();
    assert_ne!(space.column("One", "preview_state").as_deref(), Some("ready"));

    let report = space.convert();

    assert_eq!(report.converted[0].pictures, Pictures::ToMake);
    assert!(report.converted[0].time_kept);
    assert_eq!(space.column("One", "preview_state").as_deref(), Some("ready"));
    assert_eq!(derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap().regenerated, 0);
}

// ─── МТ-Т7: iCloud, the quiet minute, outside changes, failures, the time ───

/// «Mine не ждёт iCloud»: a note whose contents are in iCloud is not read,
/// the pass asks for all such notes in one request and goes on; once a note
/// arrived, the next pass converts it. No media file is asked for.
#[test]
fn a_note_in_icloud_is_not_read_and_is_asked_for_once() {
    let space = Space::new();
    for name in ["here", "away", "far"] {
        space.picture(&format!("Media/{name}.jpg"));
    }
    space
        .note("Here", "file: \"[[here.jpg]]\"\n", "")
        .note("Away", "file: \"[[away.jpg]]\"\n", "")
        .note("Far", "file: \"[[far.jpg]]\"\n", "");
    space.settle();
    let (away, far) = (space.path("Away"), space.path("Far"));
    let texts = (space.text("Away"), space.text("Far"));
    cloud_files::test_seam::mark_offloaded(&away);
    cloud_files::test_seam::mark_offloaded(&far);
    cloud_files::test_seam::mark_offloaded(&space.vault.root().join("Media/here.jpg"));
    let requests: RefCell<Vec<Vec<PathBuf>>> = RefCell::new(Vec::new());
    let checks = ConversionChecks {
        unsaved_edit: &|_| false,
        request_downloads: &|paths| requests.borrow_mut().push(paths.to_vec()),
    };
    files::take_note_reads();

    let report = convert_queue(&space.conn, &space.vault, &checks).unwrap();

    assert_eq!(converted_slugs(&report), ["Here"]);
    assert_eq!((left(&report, "Away"), left(&report, "Far")), (&Left::InCloud, &Left::InCloud));
    assert_eq!(report.asked_from_icloud, 2);
    // One request, for the two notes and for nothing else.
    assert_eq!(*requests.borrow(), [vec![away.clone(), far.clone()]]);
    let read = files::take_note_reads();
    assert!(!read.contains(&away) && !read.contains(&far), "{read:?}");
    assert_eq!(cloud_files::test_seam::reads_of(&away) + cloud_files::test_seam::reads_of(&far), 0);
    // The media file in iCloud was neither read nor asked for.
    assert_eq!(cloud_files::test_seam::reads_of(&space.vault.root().join("Media/here.jpg")), 0);
    cloud_files::test_seam::mark_downloaded(&space.vault.root().join("Media/here.jpg"));

    // `Away` arrived: the next pass converts it and asks for `Far` again.
    cloud_files::test_seam::mark_downloaded(&away);
    let report = convert_queue(&space.conn, &space.vault, &checks).unwrap();
    assert_eq!(converted_slugs(&report), ["Away"]);
    assert_eq!(requests.borrow().last().unwrap(), &vec![far.clone()]);
    assert_ne!(std::fs::read_to_string(&away).unwrap(), texts.0);
    cloud_files::test_seam::mark_downloaded(&far);
    assert_eq!(std::fs::read_to_string(&far).unwrap(), texts.1);
}

#[test]
fn a_note_changed_less_than_a_minute_ago_waits() {
    let space = Space::new();
    space.picture("Media/one.jpg").note("One", "file: \"[[one.jpg]]\"\n", "");
    space.index();
    let text = space.text("One");
    let now = SystemTime::now();

    set_modified(&space.path("One"), now - Duration::from_secs(NOTE_FORMAT_QUIET_SECONDS - 5)).unwrap();
    let report = space.convert();
    assert_eq!(left(&report, "One"), &Left::ChangedRecently);
    assert!(left(&report, "One").waits());
    assert_eq!(space.text("One"), text);

    set_modified(&space.path("One"), now - Duration::from_secs(NOTE_FORMAT_QUIET_SECONDS + 5)).unwrap();
    assert_eq!(converted_slugs(&space.convert()), ["One"]);

    // The rule itself, at its edges.
    let at = |seconds: u64| UNIX_EPOCH + Duration::from_secs(seconds);
    assert!(!quiet_since(at(1000), at(1000 + NOTE_FORMAT_QUIET_SECONDS - 1)));
    assert!(quiet_since(at(1000), at(1000 + NOTE_FORMAT_QUIET_SECONDS)));
    assert!(!quiet_since(at(2000), at(1000)));
}

/// «Чужая правка не затирается»: a note changed on disk between the read of
/// the conversion and its write keeps the other bytes.
#[test]
fn a_note_changed_between_the_read_and_the_write_is_not_overwritten() {
    let space = Space::new();
    space.picture("Media/one.jpg").note("One", "file: \"[[one.jpg]]\"\n", "");
    space.index();
    let theirs = format!("---\nfile: \"[[one.jpg]]\"\n{SAVED_AT}---\nTyped in Obsidian meanwhile.\n");
    let written = theirs.clone();
    note_write::hooks::after_next_read(move |path| std::fs::write(path, &written).unwrap());

    let report = space.convert();

    assert_eq!(left(&report, "One"), &Left::ChangedMeanwhile);
    assert!(report.converted.is_empty());
    assert_eq!(space.text("One"), theirs);
    // The index still holds the note as it was read before: the pass over
    // the space takes the outside change, and the queue goes on from it.
    space.index();
    set_modified(&space.path("One"), long_ago()).unwrap();
    space.index();
    assert_eq!(converted_slugs(&space.convert()), ["One"]);
    assert_eq!(
        space.text("One"),
        format!("---\n{SAVED_AT}---\n![[one.jpg]]\n\nTyped in Obsidian meanwhile.\n")
    );
}

/// A write whose index step fails leaves the note and the index as they
/// were; the next pass converts the note.
#[test]
fn a_failed_index_step_leaves_the_note_and_the_index_as_they_were() {
    let space = Space::new();
    space.picture("Media/one.jpg").note("One", "file: \"[[one.jpg]]\"\n", "");
    space.settle();
    let (text, reading) = (space.text("One"), space.reading("One"));
    hooks::fail_next_index();

    let report = space.convert();

    assert!(matches!(left(&report, "One"), Left::Failed(_)), "{report:?}");
    assert_eq!(space.text("One"), text);
    assert_eq!(space.modified("One"), long_ago());
    assert_eq!(space.reading("One"), reading);
    assert_eq!(queue(&space.conn, &space.vault).unwrap(), ["One"]);
    assert_eq!(space.index().content_reads, 0);

    assert_eq!(converted_slugs(&space.convert()), ["One"]);
}

/// МТ9.9: Mine stopped after the file was published and before the index
/// took it. The file on disk is the converted note with the earlier time;
/// the next pass over the space sees another size, reads the note, and the
/// preview of this one element is made again. The conversion has nothing
/// left to do.
#[test]
fn a_write_the_index_never_took_is_finished_by_the_next_pass_over_the_space() {
    let space = Space::new();
    space
        .picture("Media/one.jpg")
        .picture("Media/two.jpg")
        .note("One", "file: \"[[one.jpg]]\"\n", "")
        .note("Two", "file: \"[[two.jpg]]\"\n", "");
    space.settle();
    // The file as the write leaves it before its index step.
    let converted = convert_note_format("One", &space.text("One")).unwrap().unwrap();
    std::fs::write(space.path("One"), &converted).unwrap();
    set_modified(&space.path("One"), long_ago()).unwrap();
    assert_eq!(queue(&space.conn, &space.vault).unwrap(), ["One", "Two"]);

    // Before the pass over the space the conversion finds the file ahead of
    // the index and leaves it.
    let checks = ConversionChecks::outside_the_app();
    let mut pass = Pass::new(&space.vault, &checks);
    let hold = element_folder::hold_shared(&space.vault).unwrap();
    assert_eq!(pass.convert(&hold, &space.conn, "One"), Err(&Left::AlreadyConverted));
    drop(hold);
    assert_eq!(space.text("One"), converted);

    let pass = space.index();
    assert_eq!(pass.upserted, ["One"]);
    assert_eq!(queue(&space.conn, &space.vault).unwrap(), ["Two"]);
    let previews = derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(previews.changed_slugs, ["One"]);
    assert_eq!(space.column("One", "preview_state").as_deref(), Some("ready"));
    assert_eq!(space.column("One", "media_file").as_deref(), Some("Media/one.jpg"));
}

/// МТ9.7: the note keeps the time of its last change. When the conversion
/// leaves the size of the file as it was, the time is new: the size and the
/// time are all a reader knows a change by.
#[test]
fn the_time_of_the_note_is_kept_unless_its_size_is_the_same() {
    let space = Space::new();
    space
        .picture("Media/a.jpg")
        // `file: a.jpg\n` leaves, `\n![[a.jpg]]\n` enters: twelve bytes each.
        .raw("Same size", &format!("---\nfile: a.jpg\n{SAVED_AT}---\n# T\n"))
        .raw("Other size", &format!("---\nfile: a.jpg\n{SAVED_AT}---\n"));
    space.settle();
    let size = |name: &str| std::fs::metadata(space.path(name)).unwrap().len();
    let sizes = (size("Same size"), size("Other size"));
    let started = SystemTime::now() - Duration::from_secs(2);

    let report = space.convert();

    assert_eq!(space.text("Same size"), format!("---\n{SAVED_AT}---\n# T\n\n![[a.jpg]]\n"));
    assert_eq!((size("Same size"), size("Other size")), (sizes.0, sizes.1 - 1));
    assert_eq!(space.modified("Other size"), long_ago());
    assert!(space.modified("Same size") >= started);
    let kept = |slug: &str| report.converted.iter().find(|converted| converted.slug == slug).unwrap().time_kept;
    assert!(kept("Other size") && !kept("Same size"));
    // Either way the index holds the file as it is.
    assert_eq!(space.index().content_reads, 0);
}

// ─── МТ-Т8: the notes that are left ─────────────────────────────────────────

/// «Чужие заметки не трогаются»: a note Mine did not save keeps its `file`
/// property, whatever it names; so does a note of Mine whose `file` names no
/// file of the space, and a collection page.
#[test]
fn a_note_that_is_not_mines_to_convert_stays_byte_for_byte() {
    let space = Space::new();
    space
        .picture("Media/a.jpg")
        .file("Media/report.pdf", b"%PDF-1.4")
        // A note of the person in an Obsidian vault: no `saved_at`.
        .raw("Theirs", "---\nfile: report.pdf\nstatus: draft\n---\nNotes on the report.\n")
        .raw("Theirs with a picture", "---\nfile: \"[[a.jpg]]\"\n---\n")
        // Notes Mine saved whose `file` is not a file of the space.
        .note("Lost", "file: \"[[lost.jpg]]\"\n", "")
        .note("Budget", "file: budget 2026\n", "Numbers.\n")
        .note("Names a note", "file: \"[[Theirs.md]]\"\n", "")
        // A collection page.
        .raw("Collection", &format!("---\ntype: channel\nfile: \"[[a.jpg]]\"\n{SAVED_AT}---\n"))
        .raw("No properties", "file: a.jpg\n");
    space.index();
    let before = tree(space.vault.root());

    let report = space.convert();

    assert!(report.converted.is_empty(), "{:?}", report.converted);
    assert_eq!(tree(space.vault.root()), before);
    for name in ["Theirs", "Theirs with a picture"] {
        assert_eq!(left(&report, name), &Left::Refused(NoteFormatRefusal::NotAnElement), "{name}");
    }
    assert!(matches!(left(&report, "Lost"), Left::FileMissing { reference } if reference == "lost.jpg"));
    assert!(matches!(left(&report, "Budget"), Left::FileMissing { .. }));
    assert!(matches!(left(&report, "Names a note"), Left::FileIsNote { .. } | Left::FileMissing { .. }));
    // The collection page and the note without properties are not queued.
    assert_eq!(report.left.len(), 5, "{:?}", report.left);
    assert!(report.left.iter().all(|(_, left)| !left.waits()));
    // No copy of earlier bytes was made for a note that was not written.
    assert!(read_journal(&space.vault).unwrap().is_empty());
}

/// МТ9.4: the converted note has to name the very file `file` named. The
/// property and an embed are resolved by different rules: a path from the
/// note's folder names a file in the property, and as an embed it names none
/// while another file of the name is in the space. Such a note stays.
#[test]
fn a_note_whose_embed_would_not_name_the_file_of_the_property_stays() {
    let space = Space::new();
    space
        .picture("Elements/a.jpg")
        .picture("Media/a.jpg")
        .note("Elements/Beside", "file: ./a.jpg\n", "")
        // The same name without a namesake: both rules find the one file.
        .picture("Elements/b.jpg")
        .note("Elements/Alone", "file: ./b.jpg\n", "");
    space.index();
    let text = space.text("Elements/Beside");
    assert_eq!(space.column("Elements/Beside", "media_file").as_deref(), Some("Elements/a.jpg"));

    let report = space.convert();

    assert_eq!(converted_slugs(&report), ["Elements/Alone"]);
    assert_eq!(
        left(&report, "Elements/Beside"),
        &Left::EmbedNamesAnotherFile { reference: "./a.jpg".into() }
    );
    assert!(!left(&report, "Elements/Beside").waits());
    assert_eq!(space.text("Elements/Beside"), text);
    assert_eq!(space.column("Elements/Alone", "media_file").as_deref(), Some("Elements/b.jpg"));
}

#[test]
fn two_spellings_of_one_name_are_one_file() {
    let space = Space::new();
    space.picture("Media/a.jpg").picture("Media/b.jpg");
    let root = space.vault.root();
    assert!(same_file(&root.join("Media/a.jpg"), &root.join("Media/../Media/a.jpg")));
    assert!(!same_file(&root.join("Media/a.jpg"), &root.join("Media/b.jpg")));
    assert!(!same_file(&root.join("Media/a.jpg"), &root.join("Media/none.jpg")));
}

/// МТ9.5: a note an unfinished Save of the clipper names waits; once the
/// Save is done, the note is converted.
#[test]
fn a_note_an_unfinished_save_of_the_clipper_names_waits() {
    let space = Space::new();
    space
        .picture("Media/one.jpg")
        .picture("Media/two.jpg")
        .note("One", "file: \"[[one.jpg]]\"\n", "")
        .note("Two", "file: \"[[two.jpg]]\"\n", "");
    space.index();
    let binding = save_operations::binding_id(&space.vault).unwrap();
    let journal = space.vault.derived_root().parent().unwrap().join("operations/v1").join(&binding);
    std::fs::create_dir_all(&journal).unwrap();
    let record = |phase: serde_json::Value| {
        serde_json::to_vec(&serde_json::json!({
            "version": 1, "operation_id": "op-1", "binding_id": binding, "fingerprint": "f",
            "reserved_name": null, "phase": phase,
        }))
        .unwrap()
    };
    let artifact = serde_json::json!({ "relative_path": "One.md", "sha256": "0" });
    std::fs::write(
        journal.join("op-1.json"),
        record(serde_json::json!({ "phase": "publishing", "markdown": artifact, "media": [], "response": {} })),
    )
    .unwrap();

    let report = space.convert();
    assert_eq!(converted_slugs(&report), ["Two"]);
    assert_eq!(left(&report, "One"), &Left::UnfinishedSave { operation_id: "op-1".into() });
    assert!(left(&report, "One").waits());

    std::fs::write(journal.join("op-1.json"), record(serde_json::json!({ "phase": "committed", "response": {} }))).unwrap();
    assert_eq!(converted_slugs(&space.convert()), ["One"]);
}

/// МТ9.5: an unsaved edit in a tab, an unresolved iCloud conflict and a file
/// Mine may not write each hold their note, and only it.
#[test]
fn an_unsaved_edit_a_conflict_and_a_locked_file_each_hold_their_note() {
    use std::os::unix::fs::PermissionsExt;
    let space = Space::new();
    for name in ["Edited", "Conflict", "Locked", "Free"] {
        space
            .picture(&format!("Media/{name}.jpg"))
            .note(name, &format!("file: \"[[{name}.jpg]]\"\n"), "");
    }
    space.index();
    let before = tree(space.vault.root());
    space
        .conn
        .execute("INSERT INTO vault_conflicts (path, detected_at) VALUES ('Conflict.md', '2026-12-01T00:00:00Z')", [])
        .unwrap();
    std::fs::set_permissions(space.path("Locked"), std::fs::Permissions::from_mode(0o444)).unwrap();
    let checks = ConversionChecks {
        unsaved_edit: &|slug| slug == "Edited",
        request_downloads: &|_| panic!("no note is in iCloud"),
    };

    let report = convert_queue(&space.conn, &space.vault, &checks).unwrap();

    assert_eq!(converted_slugs(&report), ["Free"]);
    assert_eq!(left(&report, "Edited"), &Left::UnsavedEdit);
    assert_eq!(left(&report, "Conflict"), &Left::Conflict);
    assert_eq!(left(&report, "Locked"), &Left::ReadOnly);
    assert!(report.left.iter().all(|(_, left)| left.waits()));
    let after = tree(space.vault.root());
    for name in ["Edited.md", "Conflict.md", "Locked.md"] {
        assert_eq!(after[Path::new(name)], before[Path::new(name)], "{name}");
    }
    assert_eq!(report.left_by_reason().values().sum::<usize>(), 3);

    // Each reason gone, the next pass converts the three.
    space.conn.execute("DELETE FROM vault_conflicts", []).unwrap();
    std::fs::set_permissions(space.path("Locked"), std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(converted_slugs(&space.convert()), ["Conflict", "Edited", "Locked"]);
}

/// МТ9.12: the trial run says what a pass would do and does none of it.
#[test]
fn a_trial_run_writes_nothing_and_asks_icloud_for_nothing() {
    let space = space_of_notes_to_convert();
    space.note("Lost", "file: \"[[lost.jpg]]\"\n", "");
    space.index();
    cloud_files::test_seam::mark_offloaded(&space.path("Link"));
    let before = tree(space.vault.root());
    let checks = ConversionChecks {
        unsaved_edit: &|_| false,
        request_downloads: &|_| panic!("a trial run asks iCloud for nothing"),
    };

    let survey = survey_queue(&space.conn, &space.vault, &checks).unwrap();
    cloud_files::test_seam::mark_downloaded(&space.path("Link"));

    assert_eq!(tree(space.vault.root()), before);
    assert!(!copies_dir(&space.vault).exists());
    let outcome: BTreeMap<&str, Result<Change, &'static str>> = survey
        .iter()
        .map(|(slug, outcome)| (slug.as_str(), outcome.as_ref().map(|change| *change).map_err(Left::name)))
        .collect();
    assert_eq!(outcome.len(), 6);
    assert_eq!(outcome["Link"], Err("in iCloud"));
    assert_eq!(outcome["Lost"], Err("file missing"));
    assert_eq!(outcome["Film"], Ok(Change { drops_file_property: false, embeds_file: false, adds_youtube_line: true }));
    assert_eq!(outcome["Picture"], Ok(Change { drops_file_property: true, embeds_file: true, adds_youtube_line: false }));
    assert_eq!(queue(&space.conn, &space.vault).unwrap().len(), 6);
}

/// A space whose folder is gone ends the pass at its first note: nothing is
/// read, written or asked for, and the rest of the queue is not gone through.
#[test]
fn a_space_whose_folder_is_gone_ends_the_pass() {
    let space = Space::new();
    space
        .picture("Media/one.jpg")
        .note("One", "file: \"[[one.jpg]]\"\n", "")
        .note("Two", "file: \"[[one.jpg]]\"\n", "");
    space.index();
    let away = space.vault.root().with_file_name("Away");
    std::fs::rename(space.vault.root(), &away).unwrap();

    let report = space.convert();

    assert!(report.converted.is_empty());
    assert_eq!(report.left.len(), 1, "{:?}", report.left);
    assert_eq!(left(&report, "One"), &Left::RootUnavailable);
    assert!(Left::RootUnavailable.ends_the_pass() && Left::WritesClosed.ends_the_pass());
    assert!(!Left::ChangedRecently.ends_the_pass());
    assert!(!copies_dir(&space.vault).exists());
}

// ─── МТ-Т9: the copies of earlier bytes and the way back ────────────────────

/// «Откат возможен»: the earlier bytes of each converted note are on this
/// Mac before the note is written, the journal names them, and the way back
/// returns every note byte for byte with its time and its previews.
#[test]
fn the_earlier_bytes_are_kept_and_the_way_back_returns_them() {
    let space = space_of_notes_to_convert();
    space.settle();
    let notes_before = tree(space.vault.root());
    let pictures_before = tree(&space.vault.thumbs_dir());
    let states_before = space.preview_states();
    let readings_before: Vec<_> = space.slugs().iter().map(|slug| space.reading(slug)).collect();

    let report = space.convert();
    assert_eq!(report.converted.len(), 5);

    // One line and one copy a note; the copy is named by the hash of the
    // earlier bytes and holds them.
    let journal = read_journal(&space.vault).unwrap();
    assert_eq!(journal.len(), 5);
    for line in &journal {
        let earlier = &notes_before[Path::new(&line.path)].0;
        assert_eq!(line.before, save_operations::sha256_bytes(earlier), "{}", line.path);
        assert_eq!(&std::fs::read(copies_dir(&space.vault).join(format!("{}.md", line.before))).unwrap(), earlier);
        let now = std::fs::read(space.vault.root().join(&line.path)).unwrap();
        assert_eq!(line.after, save_operations::sha256_bytes(&now), "{}", line.path);
        assert!(line.at.ends_with('Z'), "{}", line.at);
    }

    let back = roll_back(&space.conn, &space.vault).unwrap();

    assert_eq!(back.restored, ["Both.md", "Earlier link.md", "Film.md", "Link.md", "Picture.md"]);
    assert_eq!(
        (back.already_original.len(), back.changed_since.len(), back.gone.len(), back.in_cloud.len(), back.failed.len()),
        (0, 0, 0, 0, 0)
    );
    // Every file of the space is what it was, by its bytes and its time.
    assert_eq!(tree(space.vault.root()), notes_before);
    // So are the pictures, and the rows read as they did.
    assert_eq!(tree(&space.vault.thumbs_dir()), pictures_before);
    assert_eq!(space.preview_states(), states_before);
    assert_eq!(space.slugs().iter().map(|slug| space.reading(slug)).collect::<Vec<_>>(), readings_before);
    assert_eq!(queue(&space.conn, &space.vault).unwrap().len(), 5);
    assert_eq!(space.index().content_reads, 0);

    // The way back gone twice changes nothing.
    let again = roll_back(&space.conn, &space.vault).unwrap();
    assert!(again.restored.is_empty());
    assert_eq!(again.already_original.len(), 5);
    assert_eq!(tree(space.vault.root()), notes_before);
}

/// A note changed after its conversion is not given back: it is left as it
/// is and named. So is a note that is gone, and a note in iCloud is not read.
#[test]
fn a_note_changed_after_its_conversion_is_not_given_back() {
    let space = Space::new();
    for name in ["Kept", "Edited", "Deleted", "Away"] {
        space
            .picture(&format!("Media/{name}.jpg"))
            .note(name, &format!("file: \"[[{name}.jpg]]\"\n"), "");
    }
    space.index();
    let earlier = space.text("Kept");
    assert_eq!(space.convert().converted.len(), 4);
    let edited = format!("{}\nA line written after the conversion.\n", space.text("Edited"));
    std::fs::write(space.path("Edited"), &edited).unwrap();
    std::fs::remove_file(space.path("Deleted")).unwrap();
    let away = space.text("Away");
    cloud_files::test_seam::mark_offloaded(&space.path("Away"));

    let back = roll_back(&space.conn, &space.vault).unwrap();
    let reads_of_away = cloud_files::test_seam::reads_of(&space.path("Away"));
    cloud_files::test_seam::mark_downloaded(&space.path("Away"));

    assert_eq!(back.restored, ["Kept.md"]);
    assert_eq!(back.changed_since, ["Edited.md"]);
    assert_eq!(back.gone, ["Deleted.md"]);
    assert_eq!(back.in_cloud, ["Away.md"]);
    assert!(back.failed.is_empty(), "{:?}", back.failed);
    assert_eq!(space.text("Kept"), earlier);
    assert_eq!(space.text("Edited"), edited);
    assert_eq!(space.text("Away"), away);
    assert_eq!(reads_of_away, 0);
}

/// A copy that does not hold the bytes it is named by gives nothing back.
#[test]
fn a_damaged_copy_gives_nothing_back() {
    let space = Space::new();
    space.picture("Media/one.jpg").note("One", "file: \"[[one.jpg]]\"\n", "");
    space.index();
    space.convert();
    let converted = space.text("One");
    let line = read_journal(&space.vault).unwrap().remove(0);
    std::fs::write(copies_dir(&space.vault).join(format!("{}.md", line.before)), "other bytes").unwrap();

    let back = roll_back(&space.conn, &space.vault).unwrap();

    assert!(back.restored.is_empty());
    assert_eq!(back.failed.len(), 1);
    assert_eq!(space.text("One"), converted);
}

/// A note converted, written again in the earlier form by an earlier Mine
/// and converted again: the way back returns the bytes from before the last
/// conversion.
#[test]
fn the_way_back_returns_the_bytes_from_before_the_last_conversion() {
    let space = Space::new();
    space.picture("Media/one.jpg").note("One", "file: \"[[one.jpg]]\"\n", "");
    space.index();
    space.convert();
    let second = format!("---\nfile: \"[[one.jpg]]\"\nauthor: someone\n{SAVED_AT}---\n");
    space.raw("One", &second);
    space.index();
    assert_eq!(converted_slugs(&space.convert()), ["One"]);
    assert_eq!(read_journal(&space.vault).unwrap().len(), 2);

    assert_eq!(roll_back(&space.conn, &space.vault).unwrap().restored, ["One.md"]);
    assert_eq!(space.text("One"), second);
}

// ─── МТ-Т19: the line of a YouTube video ────────────────────────────────────

/// МТ11.9: a note saved from a YouTube page gets the line of its video under
/// the heading; its properties stay byte for byte and no preview is made. A
/// note whose video is downloaded and an article with videos in its text are
/// not converted.
#[test]
fn a_note_saved_from_a_youtube_page_gets_the_line_of_its_video() {
    let space = Space::new();
    let properties = format!("{YOUTUBE_URL}thumbnail: film.jpg\nauthor: \"@studio\"\n");
    let downloaded = format!("---\n{properties}{SAVED_AT}---\n# Film\n\n![[film.mp4]]\n\nWords.\n");
    let article = format!("---\nurl: https://example.com/article\n{SAVED_AT}---\n# Article\n\n{YOUTUBE_LINE}\n\nText.\n");
    space
        .picture("Media/film.jpg")
        .file("Media/film.mp4", b"not a real mp4")
        .note("Film", &properties, "# Film\n\n**0:04** · words\n")
        .raw("Downloaded", &downloaded)
        .raw("Article", &article);
    space.settle();
    assert_eq!(queue(&space.conn, &space.vault).unwrap(), ["Film"]);
    let pictures_before = tree(&space.vault.thumbs_dir());
    let states_before = space.preview_states();
    let reading = space.reading("Film");

    let report = space.convert();

    assert_eq!(converted_slugs(&report), ["Film"]);
    assert_eq!(report.converted[0].pictures, Pictures::Kept);
    assert_eq!(
        space.text("Film"),
        format!("---\n{properties}{SAVED_AT}---\n# Film\n\n{YOUTUBE_LINE}\n\n**0:04** · words\n")
    );
    assert_eq!(space.modified("Film"), long_ago());
    assert_eq!((space.text("Downloaded"), space.text("Article")), (downloaded, article));
    assert_eq!(tree(&space.vault.thumbs_dir()), pictures_before);
    assert_eq!(space.preview_states(), states_before);
    assert_eq!(space.reading("Film"), reading);
    assert_eq!(derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap().regenerated, 0);

    let again = space.convert();
    assert!(again.converted.is_empty() && again.left.is_empty(), "{again:?}");
}

/// A note that needs both changes gets the line of the video above the
/// embed of its file (МТ9.2).
#[test]
fn the_line_of_the_video_stands_above_the_embed_of_the_file() {
    let space = Space::new();
    space
        .picture("Media/shot.jpg")
        .note("Clip", &format!("{YOUTUBE_URL}file: \"[[shot.jpg]]\"\n"), "# Clip\n");
    space.index();

    let report = space.convert();

    assert_eq!(
        report.converted[0].change,
        Change { drops_file_property: true, embeds_file: true, adds_youtube_line: true }
    );
    assert_eq!(
        space.text("Clip"),
        format!("---\n{YOUTUBE_URL}{SAVED_AT}---\n# Clip\n\n{YOUTUBE_LINE}\n\n![[shot.jpg]]\n")
    );
}

// ─── The switch ─────────────────────────────────────────────────────────────

/// The built app converts the notes of the earlier form: the switch is on
/// since part Ч9, and the app's pass asks it first
/// (`every_pass_of_the_app_stands_behind_the_one_switch`). Turning it off is
/// a decision, written down with its reason, not a side effect.
#[test]
fn the_conversion_is_on_in_the_built_app() {
    let switch = NOTE_FORMAT_CONVERSION_ENABLED;
    assert!(switch);
}
