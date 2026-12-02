//! The conversion of notes on a copy of a real space
//! (SPEC_NOTE_BODY_CONTENT.md, МТ9.12) and the way back (МТ9.10).
//!
//! The check on a real copy is ignored in the usual runs: it works on the
//! folder `MINE_NOTE_FORMAT_SPACE` names, with a derived store of its own in
//! `MINE_NOTE_FORMAT_DERIVED`, never on the person's spaces or Mine's data.
//! The copy is outside iCloud: the check reads every file of it. The phases,
//! `MINE_NOTE_FORMAT_PHASE`, each a run of its own:
//!
//! - `index` builds the index, the previews, the thumbnails and the search
//!   documents of the copy, the way an open space has them;
//! - `survey` is the trial run: how many notes each change takes, which
//!   notes stay and why; nothing is written;
//! - `convert` takes a picture of the copy, converts the queue as the app
//!   does and checks the six points of МТ9.12 except the way back;
//! - `rollback` gives every converted note its earlier bytes and checks
//!   them against the journal.
//!
//! ```sh
//! MINE_NOTE_FORMAT_SPACE=… MINE_NOTE_FORMAT_DERIVED=… MINE_NOTE_FORMAT_PHASE=index \
//!   cargo test -p mine --test note_format_on_a_copy -- --ignored --nocapture
//! ```
//!
//! The same phases run in the usual runs on a space the test makes itself.
//!
//! The way back of a space the app converted needs the journal of that
//! space, which is in Mine's own data. The phase `rollback`, and only it,
//! takes that derived store when `MINE_NOTE_FORMAT_REAL_ROLLBACK=1` says it
//! is meant, with Mine not running.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mine_lib::domain::vault::VaultLayout;
use mine_lib::storage::note_format::{self, Change, ConversionChecks, Left, PassReport, Pictures, RollbackReport};
use mine_lib::storage::{db, derived_preview, index, reconcile, save_operations, search_engine, thumbnails};
use rusqlite::Connection;

/// A file as the check knows it: its bytes and the time of its last change.
type Files = BTreeMap<PathBuf, (Vec<u8>, SystemTime)>;

/// Every file below `root`, the service folders of the space left out.
fn files(root: &Path) -> Files {
    let mut found = Files::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).unwrap().flatten() {
            let path = entry.path();
            let metadata = std::fs::symlink_metadata(&path).unwrap();
            if metadata.is_dir() {
                folders.push(path);
            } else if metadata.is_file() {
                found.insert(
                    path.strip_prefix(root).unwrap().to_path_buf(),
                    (std::fs::read(&path).unwrap(), metadata.modified().unwrap()),
                );
            }
        }
    }
    found
}

/// The files that are not in both pictures with the same bytes and time.
fn changed<'f>(before: &'f Files, after: &'f Files) -> Vec<&'f PathBuf> {
    before
        .iter()
        .filter(|(path, file)| after.get(*path) != Some(*file))
        .map(|(path, _)| path)
        .chain(after.keys().filter(|path| !before.contains_key(*path)))
        .collect()
}

/// Whether the file at `path` of the folder of pictures is a picture of the
/// element `slug`: its thumbnail, a level of it or a preview.
fn is_picture_of(path: &Path, slug: &str) -> bool {
    path.to_string_lossy()
        .strip_prefix(slug)
        .is_some_and(|rest| rest.starts_with('.'))
}

/// The columns of a row that must not move with the form of a note.
const ROW_COLUMNS: [&str; 8] =
    ["id", "element_kind", "frontmatter_type", "preview_manifest", "feed_playback", "width", "height", "media_file"];

/// The sizes a preview manifest holds, without the paths it names: of the
/// element, of its preview, and of each tile and its preview.
fn manifest_sizes(raw: Option<&str>) -> String {
    let Some(manifest) = raw.and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok()) else {
        return "none".to_string();
    };
    let sizes = |value: &serde_json::Value| {
        format!(
            "{}x{} preview {}x{}",
            value["width"], value["height"], value["preview_width"], value["preview_height"]
        )
    };
    let tiles: Vec<String> = manifest["tiles"].as_array().into_iter().flatten().map(sizes).collect();
    format!("{} {}, tiles [{}]", manifest["kind"], sizes(&manifest), tiles.join("; "))
}

/// The columns in which two readings of one row differ, each with the
/// length of its value before and after; the sizes of a manifest are told
/// too. No value is printed: a value may hold the text of a note.
fn differing_columns(before: &[Option<String>], after: &[Option<String>]) -> String {
    let length = |value: &Option<String>| value.as_ref().map_or("null".to_string(), |value| value.len().to_string());
    ROW_COLUMNS
        .iter()
        .zip(before.iter().zip(after))
        .filter(|(_, (before, after))| before != after)
        .map(|(column, (before, after))| {
            if *column == "preview_manifest" {
                format!(
                    "{column} ({} → {} bytes; sizes {} → {})",
                    length(before),
                    length(after),
                    manifest_sizes(before.as_deref()),
                    manifest_sizes(after.as_deref())
                )
            } else {
                format!("{column} ({} → {} bytes)", length(before), length(after))
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// What must not move with the form of a note (МТ9.12, 2), by slug.
fn rows(conn: &Connection) -> BTreeMap<String, Vec<Option<String>>> {
    let columns = ROW_COLUMNS;
    let select = columns.map(|column| format!("CAST({column} AS TEXT)")).join(", ");
    let mut statement = conn.prepare(&format!("SELECT slug, {select} FROM elements")).unwrap();
    statement
        .query_map([], |row| {
            let slug: String = row.get(0)?;
            let values = (1..=columns.len()).map(|column| row.get(column)).collect::<rusqlite::Result<Vec<_>>>()?;
            Ok((slug, values))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// The state of every preview, by slug.
fn preview_states(conn: &Connection) -> BTreeMap<String, String> {
    conn.prepare("SELECT slug, preview_state FROM elements")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// Every chunk of the search documents and every vector, by row.
fn search_rows(conn: &Connection) -> Vec<String> {
    let read = |sql: &str| -> Vec<String> {
        conn.prepare(sql)
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    let mut all = read(
        "SELECT id || '|' || element_id || '|' || field || '|' || chunk_index || '|' || text_hash || '|' || updated_at
         FROM search_chunks ORDER BY id",
    );
    all.extend(read(
        "SELECT chunk_id || '|' || model_id || '|' || text_hash || '|' || hex(vector) FROM search_embeddings ORDER BY chunk_id",
    ));
    all
}

/// The elements whose thumbnail the thumbnail pass would make again.
fn stale_thumbnails(conn: &Connection, vault: &VaultLayout) -> Vec<String> {
    let mut stale = Vec::new();
    for slug in rows(conn).into_keys() {
        let Some(element) = index::get_element(conn, &slug).unwrap().and_then(|row| row.to_domain_element().ok()) else {
            continue;
        };
        if thumbnails::element_has_renderable_source(&element)
            && !thumbnails::is_thumb_fresh(&vault.thumb_path(&slug), &vault.element_path(&slug), &element, vault)
        {
            stale.push(slug);
        }
    }
    stale
}

/// The lines of `text`, each with how many times it stands there.
fn line_counts(text: &str) -> BTreeMap<&str, usize> {
    let mut counts = BTreeMap::new();
    for line in text.lines() {
        *counts.entry(line).or_default() += 1;
    }
    counts
}

/// МТ9.12, 1: a converted note differs from the original by the `file` line
/// that left and by embeds, with their blank lines, that entered. Every
/// other line stands as often as it did.
fn differs_by_the_file_line_and_embeds_only(before: &str, after: &str) -> Result<(), String> {
    let (before_lines, after_lines) = (line_counts(before), line_counts(after));
    for (line, count) in &before_lines {
        let now = after_lines.get(line).copied().unwrap_or(0);
        if now < *count && !(line.starts_with("file:") || line.trim().is_empty()) {
            return Err(format!("the line {line:?} left"));
        }
    }
    for (line, count) in &after_lines {
        let was = before_lines.get(line).copied().unwrap_or(0);
        let entered = line.trim().is_empty() || (line.starts_with("![") && (line.ends_with("]]") || line.ends_with(')')));
        if was < *count && !entered {
            return Err(format!("the line {line:?} entered"));
        }
    }
    let left = before_lines.keys().filter(|line| line.starts_with("file:")).count();
    let stayed = after_lines.keys().filter(|line| line.starts_with("file:")).count();
    if stayed >= left && left > 0 {
        return Err("the `file` line stayed".to_string());
    }
    Ok(())
}

// ─── The phases ─────────────────────────────────────────────────────────────

/// Bring the derived store of the copy to what an open space has: the
/// index, every preview, every thumbnail, the search documents.
fn index_phase(conn: &Connection, vault: &VaultLayout) {
    let started = std::time::Instant::now();
    let report = reconcile::reconcile_runtime_vault_with_progress(conn, vault, &|_, _| {}).unwrap();
    println!(
        "indexed in {:?}: {} notes, {} read, {} errors; {} rows",
        started.elapsed(),
        report.inventory_markdown,
        report.content_reads,
        report.errors.len(),
        rows(conn).len()
    );
    let started = std::time::Instant::now();
    let previews = derived_preview::reconcile_all_previews(conn, vault).unwrap();
    println!(
        "previews in {:?}: checked {} ready {} made {} failed {}",
        started.elapsed(),
        previews.checked,
        previews.ready,
        previews.regenerated,
        previews.failed.len()
    );
    let stale = stale_thumbnails(conn, vault);
    for slug in &stale {
        let element = index::get_element(conn, slug).unwrap().unwrap().to_domain_element().unwrap();
        thumbnails::generate_for_element(&element, vault);
        index::sync_thumb_metadata(conn, slug, &vault.thumb_path(slug), Some(vault.root())).unwrap();
    }
    println!("thumbnails made: {}; still stale: {}", stale.len(), stale_thumbnails(conn, vault).len());
    println!("search chunks written: {}", search_engine::warm_search_index(conn, None).unwrap());
    println!("queue of the conversion: {}", note_format::queue(conn, vault).unwrap().len());
}

/// The trial run: what a pass would do, with nothing written.
fn survey_phase(conn: &Connection, vault: &VaultLayout) -> Vec<(String, Result<Change, Left>)> {
    let survey = note_format::survey_queue(conn, vault, &ConversionChecks::outside_the_app()).unwrap();
    let mut changes: BTreeMap<&str, usize> = BTreeMap::new();
    let mut stays: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for (slug, outcome) in &survey {
        match outcome {
            Ok(change) => {
                let case = match (change.drops_file_property, change.embeds_file, change.adds_youtube_line) {
                    (true, true, false) => "`file` becomes an embed",
                    (true, false, false) => "`file` leaves, the text embeds the file already",
                    (false, _, true) => "the line of the YouTube video enters",
                    (true, true, true) => "`file` becomes an embed and the line of the video enters",
                    (true, false, true) => "`file` leaves and the line of the video enters",
                    (false, _, false) => "nothing changes",
                };
                *changes.entry(case).or_default() += 1;
            }
            Err(left) => stays.entry(left.name()).or_default().push(format!("{slug}: {left}")),
        }
    }
    println!("trial run: {} notes in the queue", survey.len());
    for (case, count) in &changes {
        println!("  would convert, {case}: {count}");
    }
    for (reason, notes) in &stays {
        println!("  would stay, {reason}: {}", notes.len());
        for note in notes {
            println!("    {note}");
        }
    }
    survey
}

/// Convert the queue as the app does and check points 1–5 of МТ9.12.
fn convert_phase(conn: &Connection, vault: &VaultLayout) -> PassReport {
    let files_before = files(vault.root());
    let rows_before = rows(conn);
    let states_before = preview_states(conn);
    let pictures_before = files(&vault.thumbs_dir());
    let search_before = search_rows(conn);
    let stale_before: BTreeSet<String> = stale_thumbnails(conn, vault).into_iter().collect();

    let started = std::time::Instant::now();
    let report = note_format::convert_queue(conn, vault, &ConversionChecks::outside_the_app()).unwrap();
    println!(
        "converted {} notes in {:?}; left {:?}; asked from iCloud {}",
        report.converted.len(),
        started.elapsed(),
        report.left_by_reason(),
        report.asked_from_icloud
    );
    for (slug, left) in &report.left {
        println!("  stays: {slug}: {left}");
    }
    // The pictures right after the conversion: what the conversion itself
    // did to them.
    let pictures_after = files(&vault.thumbs_dir());
    let converted: BTreeMap<PathBuf, &note_format::Converted> = report
        .converted
        .iter()
        .map(|converted| (PathBuf::from(format!("{}.md", converted.slug)), converted))
        .collect();
    let to_make: BTreeSet<&str> = report
        .converted
        .iter()
        .filter(|converted| converted.pictures == Pictures::ToMake)
        .map(|converted| converted.slug.as_str())
        .collect();

    // 1. Only the converted notes changed, each by its `file` line and its
    //    embeds; every other file of the space is byte for byte what it was.
    let files_after = files(vault.root());
    let mut differences = Vec::new();
    for (path, (bytes, modified)) in &files_before {
        let Some((now, modified_now)) = files_after.get(path) else {
            differences.push(format!("gone: {}", path.display()));
            continue;
        };
        match converted.get(path) {
            None if now != bytes || modified_now != modified => differences.push(format!("changed: {}", path.display())),
            None => {}
            Some(note) => {
                let (before, after) = (String::from_utf8_lossy(bytes), String::from_utf8_lossy(now));
                if let Err(why) = differs_by_the_file_line_and_embeds_only(&before, &after) {
                    differences.push(format!("{}: {why}", path.display()));
                }
                if (modified_now == modified) != note.time_kept {
                    differences.push(format!("{}: the time is not what the report says", path.display()));
                }
            }
        }
    }
    differences.extend(
        files_after
            .keys()
            .filter(|path| !files_before.contains_key(*path))
            .map(|path| format!("new: {}", path.display())),
    );
    let new_times = report.converted.iter().filter(|converted| !converted.time_kept).count();
    println!("1. files: {} before, {} after, {} differences; notes with a new time: {new_times}", files_before.len(), files_after.len(), differences.len());
    for difference in &differences {
        println!("     {difference}");
    }

    // 2. The rows: as many, with the ids they had; a converted row reads as
    //    it did. A converted element with its own text has no primary media
    //    file in the current form (МТ2.3); such rows are named.
    let rows_after = rows(conn);
    let mut row_differences = Vec::new();
    let mut lost_media_file = Vec::new();
    for (slug, before) in &rows_before {
        let Some(after) = rows_after.get(slug) else {
            row_differences.push(format!("gone: {slug}"));
            continue;
        };
        let (last, is_media) = (before.len() - 1, before[1].as_deref() == Some("media"));
        if before[..last] != after[..last] || (is_media && before[last] != after[last]) {
            row_differences.push(format!("reads differently: {slug}: {}", differing_columns(before, after)));
        } else if before[last] != after[last] {
            lost_media_file.push(slug.clone());
        }
    }
    println!(
        "2. index rows: {} before, {} after, {} read differently; rows with their own text that name no primary media file now: {}",
        rows_before.len(),
        rows_after.len(),
        row_differences.len(),
        lost_media_file.len()
    );
    for line in row_differences.iter().chain(&lost_media_file) {
        println!("     {line}");
    }

    // 3. The previews: the pass after the conversion makes none, and the
    //    pictures are the files they were, but for the notes whose preview
    //    could not be kept, named here. No thumbnail went stale.
    let previews = derived_preview::reconcile_all_previews(conn, vault).unwrap();
    let changed_pictures = changed(&pictures_before, &pictures_after);
    let foreign_pictures: Vec<&&PathBuf> = changed_pictures
        .iter()
        .filter(|path| !to_make.iter().any(|slug| is_picture_of(path, slug)))
        .collect();
    let states_after = preview_states(conn);
    let state_changes: Vec<&String> = states_before
        .iter()
        .filter(|(slug, state)| states_after.get(*slug) != Some(*state) && !to_make.contains(slug.as_str()))
        .map(|(slug, _)| slug)
        .collect();
    let newly_stale: Vec<String> = stale_thumbnails(conn, vault)
        .into_iter()
        .filter(|slug| !stale_before.contains(slug))
        .collect();
    println!(
        "3. previews: the pass after made {} again and changed {}; pictures changed {} (of notes made anew: {}); states changed {}; thumbnails gone stale {}; previews made anew for {:?}",
        previews.regenerated,
        previews.changed_slugs.len(),
        changed_pictures.len(),
        changed_pictures.len() - foreign_pictures.len(),
        state_changes.len(),
        newly_stale.len(),
        to_make
    );

    // 4. The search: no document is rewritten, the chunks and the vectors
    //    are the rows they were.
    let rewritten = search_engine::warm_search_index(conn, None).unwrap();
    let search_same = search_rows(conn) == search_before;
    println!("4. search: chunks rewritten {rewritten}; chunks and vectors unchanged: {search_same}");

    // 5. The index holds every written file, and a second pass converts
    //    nothing.
    let pass = reconcile::reconcile_runtime_vault_with_progress(conn, vault, &|_, _| {}).unwrap();
    let again = note_format::convert_queue(conn, vault, &ConversionChecks::outside_the_app()).unwrap();
    println!(
        "5. the pass over the space after: {} notes read; the second conversion: {} converted",
        pass.content_reads,
        again.converted.len()
    );

    assert!(differences.is_empty(), "{differences:?}");
    assert_eq!(rows_before.len(), rows_after.len());
    assert!(row_differences.is_empty(), "{row_differences:?}");
    assert_eq!((previews.regenerated, previews.changed_slugs.len()), (0, 0), "{:?}", previews.changed_slugs);
    assert!(foreign_pictures.is_empty(), "{foreign_pictures:?}");
    assert!(state_changes.is_empty(), "{state_changes:?}");
    assert!(newly_stale.is_empty(), "{newly_stale:?}");
    assert_eq!(rewritten, 0);
    assert!(search_same);
    assert_eq!((pass.content_reads, again.converted.len()), (0, 0));
    report
}

/// МТ9.12, 6: give every converted note its earlier bytes, and check each
/// against the hash the journal holds of them.
fn rollback_phase(conn: &Connection, vault: &VaultLayout) -> RollbackReport {
    let journal = note_format::read_journal(vault).unwrap();
    let report = note_format::roll_back(conn, vault).unwrap();
    println!(
        "way back: {} lines in the journal; restored {}, already original {}, changed since {}, gone {}, in iCloud {}, failed {}",
        journal.len(),
        report.restored.len(),
        report.already_original.len(),
        report.changed_since.len(),
        report.gone.len(),
        report.in_cloud.len(),
        report.failed.len()
    );
    for path in &report.changed_since {
        println!("  changed since its conversion, left as it is: {path}");
    }
    for (path, why) in &report.failed {
        println!("  not given back: {path}: {why}");
    }
    for path in report.restored.iter().chain(&report.already_original) {
        let now = save_operations::sha256_bytes(&std::fs::read(vault.root().join(path)).unwrap());
        assert!(
            journal.iter().any(|line| &line.path == path && line.before == now),
            "{path} holds bytes the journal does not know as its earlier ones"
        );
    }
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    report
}

// ─── The check on a copy of a real space ────────────────────────────────────

fn is_mines_own_data(path: &Path) -> bool {
    path.to_string_lossy().contains("Library/Application Support/com.mine.app")
}

#[test]
#[ignore = "runs on a copy of a real space named by MINE_NOTE_FORMAT_SPACE"]
fn convert_the_notes_of_a_copy() {
    let root = PathBuf::from(std::env::var("MINE_NOTE_FORMAT_SPACE").expect("MINE_NOTE_FORMAT_SPACE"));
    let derived = PathBuf::from(std::env::var("MINE_NOTE_FORMAT_DERIVED").expect("MINE_NOTE_FORMAT_DERIVED"));
    let phase = std::env::var("MINE_NOTE_FORMAT_PHASE").unwrap_or_default();
    let real_rollback = phase == "rollback" && std::env::var("MINE_NOTE_FORMAT_REAL_ROLLBACK").is_ok_and(|value| value == "1");
    assert!(
        !is_mines_own_data(&derived) || real_rollback,
        "the derived store of the check is its own; only the way back takes Mine's, with MINE_NOTE_FORMAT_REAL_ROLLBACK=1"
    );
    let vault = VaultLayout::with_derived_root(root, derived);
    std::fs::create_dir_all(vault.derived_root()).unwrap();
    // A copy of a derived store keeps the index generation Mine selected.
    let vault = db::existing_selected_index(&vault).unwrap().unwrap_or(vault);
    let vault = match mine_lib::storage::files::load_vault_write_layout(&vault) {
        Ok(layout) => vault.with_write_layout(layout),
        Err(_) => vault,
    };
    let conn = db::open_or_create(&vault.index_db_path()).unwrap();
    match phase.as_str() {
        "index" => index_phase(&conn, &vault),
        "survey" => {
            survey_phase(&conn, &vault);
        }
        "convert" => {
            convert_phase(&conn, &vault);
        }
        "rollback" => {
            rollback_phase(&conn, &vault);
        }
        other => panic!("MINE_NOTE_FORMAT_PHASE is index, survey, convert or rollback, not {other:?}"),
    }
}

// ─── The same phases on a space the test makes ──────────────────────────────

fn long_ago() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_700_000_000)
}

fn write_note(root: &Path, name: &str, text: &str) {
    let path = root.join(format!("{name}.md"));
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, text).unwrap();
    std::fs::File::options().write(true).open(&path).unwrap().set_modified(long_ago()).unwrap();
}

fn write_picture(root: &Path, path: &str) {
    let path = root.join(path);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    image::RgbImage::from_pixel(96, 64, image::Rgb([120, 180, 200]))
        .save_with_format(path, image::ImageFormat::Jpeg)
        .unwrap();
}

/// The phases of the check, in their order, on a space with the kinds of
/// notes of the person's space: the check itself passes, the trial run
/// counts what the conversion then does, and the way back returns every
/// file byte for byte.
#[test]
fn the_check_passes_on_a_space_it_makes() {
    let dir = tempfile::tempdir().unwrap();
    let vault = VaultLayout::with_derived_root(dir.path().join("Space"), dir.path().join("vaults/space-id"));
    let root = vault.root();
    for name in ["shot", "page", "romina", "cover", "both", "post", "film", "words"] {
        write_picture(root, &format!("Media/{name}.jpg"));
    }
    let saved = "saved_at: 2026-11-30T10:00:00\n";
    let note = |name: &str, properties: &str, body: &str| {
        write_note(root, name, &format!("---\n{properties}{saved}---\n{body}"));
    };
    note("Elements/Picture", "url: https://example.com/shot\nfile: \"[[shot.jpg]]\"\n", "");
    note("Elements/Link", "url: https://example.com/a\nfile: \"[[page.jpg]]\"\n", "# A page\n");
    note("Elements/Earlier link", "title: Romina Malta\nurl: https://romi.link\nfile: \"[[romina.jpg]]\"\nthumbnail: cover.jpg\n", "");
    note("Elements/Both", "file: \"[[both.jpg]]\"\n", "![[both.jpg]]\n");
    note("Elements/With words", "file: \"[[words.jpg]]\"\n", "Words of its own.\n");
    note(
        "Elements/Film",
        "url: https://www.youtube.com/watch?v=E_Mqf-Guuik\nthumbnail: film.jpg\n",
        "# Film\n\n**0:04** · words\n",
    );
    note("Elements/Post", "url: https://x.com/a/status/1\n", "Words of the post.\n\n![[post.jpg]]\n");
    note("Elements/Lost", "file: \"[[lost.jpg]]\"\n", "");
    write_note(root, "Theirs", "---\nfile: report.pdf\nstatus: draft\n---\nNotes on the report.\n");
    write_note(root, "Collections/Интерфейсы", &format!("---\ntype: channel\n{saved}---\n"));
    std::fs::create_dir_all(vault.thumbs_dir()).unwrap();
    let conn = db::open_or_create(&vault.index_db_path()).unwrap();

    index_phase(&conn, &vault);
    let originals = files(root);
    let pictures = files(&vault.thumbs_dir());

    let survey = survey_phase(&conn, &vault);
    assert_eq!(files(root), originals);
    let would_convert: BTreeSet<&str> = survey.iter().filter(|(_, outcome)| outcome.is_ok()).map(|(slug, _)| slug.as_str()).collect();
    let would_stay: BTreeMap<&str, &str> = survey
        .iter()
        .filter_map(|(slug, outcome)| outcome.as_ref().err().map(|left| (slug.as_str(), left.name())))
        .collect();
    assert_eq!(
        would_stay,
        BTreeMap::from([("Elements/Lost", "file missing"), ("Theirs", "not converted by the core")])
    );

    let report = convert_phase(&conn, &vault);
    let converted: BTreeSet<&str> = report.converted.iter().map(|converted| converted.slug.as_str()).collect();
    assert_eq!(converted, would_convert);
    assert_eq!(converted.len(), 6);
    assert_eq!(
        std::fs::read_to_string(root.join("Elements/Link.md")).unwrap(),
        format!("---\nurl: https://example.com/a\n{saved}---\n# A page\n\n![[page.jpg]]\n")
    );
    // The notes that were not Mine's to convert are what they were.
    let after = files(root);
    for path in ["Theirs.md", "Elements/Lost.md", "Elements/Post.md", "Collections/Интерфейсы.md"] {
        assert_eq!(after[Path::new(path)], originals[Path::new(path)], "{path}");
    }

    let back = rollback_phase(&conn, &vault);
    assert_eq!(back.restored.len(), 6);
    assert!(back.changed_since.is_empty() && back.gone.is_empty());
    // МТ9.12, 6: every file of the space is the original, byte for byte and
    // by its time, and so is every picture.
    assert_eq!(files(root), originals);
    // The text placeholder of the note whose file is lost is written by
    // every preview pass, whatever the conversion does.
    let of_converted = |pictures: Files| -> Files {
        pictures.into_iter().filter(|(path, _)| !is_picture_of(path, "Elements/Lost")).collect()
    };
    assert_eq!(changed(&of_converted(pictures), &of_converted(files(&vault.thumbs_dir()))), Vec::<&PathBuf>::new());
}

/// The check of point 1 tells a note that lost anything but its `file` line
/// or gained anything but an embed.
#[test]
fn the_check_of_a_converted_note_sees_any_other_change() {
    let before = "---\nurl: https://example.com\nfile: \"[[a.jpg]]\"\nsaved_at: 2026-11-30T10:00:00\n---\n# Title\n\nText\n";
    let after = "---\nurl: https://example.com\nsaved_at: 2026-11-30T10:00:00\n---\n# Title\n\n![[a.jpg]]\n\nText\n";
    assert_eq!(differs_by_the_file_line_and_embeds_only(before, after), Ok(()));
    assert_eq!(
        differs_by_the_file_line_and_embeds_only(before, &after.replace("# Title", "# Title\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)")),
        Ok(())
    );
    // Point 2 names the columns that moved and no value of them.
    let row = |manifest: &str, width: &str| -> Vec<Option<String>> {
        let mut row = vec![None; ROW_COLUMNS.len()];
        row[3] = Some(manifest.to_string());
        row[5] = Some(width.to_string());
        row
    };
    let manifest = |preview: &str| {
        format!(r#"{{"kind":"image","width":10,"height":20,"preview_width":{preview},"preview_height":{preview},"tiles":[]}}"#)
    };
    assert_eq!(
        differing_columns(&row(&manifest("null"), "10"), &row(&manifest("480"), "10")),
        "preview_manifest (93 → 91 bytes; sizes \"image\" 10x20 preview nullxnull, tiles [] → \"image\" 10x20 preview 480x480, tiles [])"
    );
    assert_eq!(differing_columns(&row("m", "10"), &row("m", "640")), "width (2 → 3 bytes)");
    assert_eq!(differing_columns(&row("m", "10"), &row("m", "10")), "");
    for broken in [
        after.replace("url: https://example.com\n", ""),
        after.replace("Text", "Text\nmore"),
        after.replace("saved_at: 2026-11-30T10:00:00", "saved_at: 2026-12-01T10:00:00"),
        before.to_string(),
        after.replace("![[a.jpg]]", "[[a.jpg]]"),
    ] {
        assert!(differs_by_the_file_line_and_embeds_only(before, &broken).is_err(), "{broken}");
    }
}
