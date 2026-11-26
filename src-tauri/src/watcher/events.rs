// Events: vault file system event classification.
//
// Converts raw notify events into typed VaultEvents.
// Filters out hidden/service directories and non-file events.
//
// Contract: SPEC_INTEGRATION.md#watcher/events

use crate::domain::vault::VaultLayout;
use crate::storage::files;
use notify::event::{CreateKind, ModifyKind, RemoveKind};
use notify::EventKind;
use std::path::{Path, PathBuf};

// ─── Types ──────────────────────────────────────────────────────────────────

/// A classified file system event within the vault.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultEvent {
    /// A .md element file was created or modified.
    ElementChanged(PathBuf),
    /// A .md element file was deleted.
    ElementDeleted(PathBuf),
    /// A media file was created or modified.
    MediaChanged(PathBuf),
    /// A media file was deleted.
    MediaDeleted(PathBuf),
}

impl VaultEvent {
    pub fn path(&self) -> &Path {
        match self {
            Self::ElementChanged(path)
            | Self::ElementDeleted(path)
            | Self::MediaChanged(path)
            | Self::MediaDeleted(path) => path.as_path(),
        }
    }
}

// ─── Public API ─────────────────────────────────────────────────────────────

/// Classify a raw notify event into zero or more VaultEvents.
///
/// - Ignores paths inside hidden/service directories
/// - Ignores directories
/// - `.md` files produce Element events
/// - Other files produce Media events
/// - Create/Modify → Changed, Remove → Deleted
pub fn classify_notify_event(event: &notify::Event, vault: &VaultLayout) -> Vec<VaultEvent> {
    let mut result = Vec::new();

    let is_change = matches!(
        event.kind,
        EventKind::Create(CreateKind::File)
            | EventKind::Create(CreateKind::Any)
            | EventKind::Modify(ModifyKind::Data(_))
            | EventKind::Modify(ModifyKind::Any)
    );
    let is_delete = matches!(
        event.kind,
        EventKind::Remove(RemoveKind::File) | EventKind::Remove(RemoveKind::Any)
    );
    // A move reports a rename: moving a note to the Trash or out of the
    // space, and moving one in. Each path names a place the file left or
    // reached, often in separate events; the disk tells which (Ф7).
    let is_rename = matches!(event.kind, EventKind::Modify(ModifyKind::Name(_)));

    if !is_change && !is_delete && !is_rename {
        return result;
    }

    for path in &event.paths {
        if !is_in_vault(path, vault.root()) || no_note_can_name(path) {
            continue;
        }

        let is_md = path.extension().and_then(|e| e.to_str()) == Some("md");
        let is_change = if is_rename { path.exists() } else { is_change };

        let event = if is_md {
            if is_change {
                VaultEvent::ElementChanged(path.clone())
            } else {
                VaultEvent::ElementDeleted(path.clone())
            }
        } else if is_change {
            VaultEvent::MediaChanged(path.clone())
        } else {
            VaultEvent::MediaDeleted(path.clone())
        };

        result.push(event);
    }

    result
}

// ─── Private helpers ────────────────────────────────────────────────────────

/// Whether the file at `path` is one no note can name, so its change is
/// neither a note's nor a media file's (SPEC_DEEP_AUDIT.md, Е5.4): a hidden
/// file (Finder's `.DS_Store`, an iCloud placeholder `.x.icloud`), a temp file
/// Mine writes next to a file before it takes its place, and a note
/// extension in other letters (`.MD`), which neither Mine nor Obsidian reads
/// as a note. Each of them used to run a full reconciliation of the space
/// as a media change.
fn no_note_can_name(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let extension = path.extension().and_then(|extension| extension.to_str());
    let note = extension == Some("md");
    let other_case_note =
        extension.is_some_and(|extension| !note && extension.eq_ignore_ascii_case("md"));
    // A hidden `.md` is still a note to the scan (`files::scan_md_files`).
    (name.starts_with('.') && !note) || files::is_mine_temp_file_name(name) || other_case_note
}

/// Check that a path is inside the vault and outside ignored service dirs.
fn is_in_vault(path: &Path, root: &Path) -> bool {
    if !path.starts_with(root) {
        return false;
    }
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    for ancestor in relative.ancestors().skip(1) {
        if ancestor.as_os_str().is_empty() {
            continue;
        }
        if files::is_ignored_vault_dir(ancestor) {
            return false;
        }
    }
    relative
        .parent()
        .map(|parent| {
            parent.components().all(|component| match component {
                std::path::Component::Normal(part) => !part.to_str().is_some_and(|name| {
                    name.starts_with('.')
                        || matches!(name, "node_modules" | "target" | "__pycache__")
                }),
                _ => true,
            })
        })
        .unwrap_or(true)
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, ModifyKind, RemoveKind};

    fn vault() -> VaultLayout {
        VaultLayout::new(PathBuf::from("/vault"))
    }

    fn make_event(kind: EventKind, paths: Vec<PathBuf>) -> notify::Event {
        notify::Event {
            kind,
            paths,
            attrs: Default::default(),
        }
    }

    /// Е5.4: files no note can name raise no event: each of them used to run
    /// a full reconciliation of the space as a media change. Finder's
    /// `.DS_Store`, another hidden file, Mine's own temp file next to a note
    /// it writes, and a `.MD` file, which neither Mine nor Obsidian reads as
    /// a note.
    #[test]
    fn files_no_note_names_raise_no_event() {
        for path in [
            "/vault/.DS_Store",
            "/vault/Elements/.DS_Store",
            "/vault/Media/.photo.jpg.icloud",
            "/vault/Elements/Note.md.tmp.4242.1760350000000000000.0",
            "/vault/Media/photo.jpg.tmp.4242.1760350000000000000.7",
            "/vault/Elements/Old Notes.MD",
        ] {
            for kind in [
                EventKind::Create(CreateKind::File),
                EventKind::Modify(ModifyKind::Data(DataChange::Content)),
                EventKind::Remove(RemoveKind::File),
            ] {
                let event = make_event(kind, vec![PathBuf::from(path)]);
                assert!(classify_notify_event(&event, &vault()).is_empty(), "{path} {kind:?}");
            }
        }
    }

    // ── ElementChanged ─────────────────────────────────────────────────────

    #[test]
    fn md_create_produces_element_changed() {
        let event = make_event(
            EventKind::Create(CreateKind::File),
            vec![PathBuf::from("/vault/note.md")],
        );
        let result = classify_notify_event(&event, &vault());
        assert_eq!(
            result,
            vec![VaultEvent::ElementChanged(PathBuf::from("/vault/note.md"))]
        );
    }

    #[test]
    fn md_modify_produces_element_changed() {
        let event = make_event(
            EventKind::Modify(ModifyKind::Data(DataChange::Content)),
            vec![PathBuf::from("/vault/note.md")],
        );
        let result = classify_notify_event(&event, &vault());
        assert_eq!(
            result,
            vec![VaultEvent::ElementChanged(PathBuf::from("/vault/note.md"))]
        );
    }

    // ── ElementDeleted ─────────────────────────────────────────────────────

    #[test]
    fn md_remove_produces_element_deleted() {
        let event = make_event(
            EventKind::Remove(RemoveKind::File),
            vec![PathBuf::from("/vault/note.md")],
        );
        let result = classify_notify_event(&event, &vault());
        assert_eq!(
            result,
            vec![VaultEvent::ElementDeleted(PathBuf::from("/vault/note.md"))]
        );
    }

    // ── MediaChanged / MediaDeleted ──────────────────────────────────────

    #[test]
    fn image_create_produces_media_changed() {
        let event = make_event(
            EventKind::Create(CreateKind::File),
            vec![PathBuf::from("/vault/photo.jpg")],
        );
        let result = classify_notify_event(&event, &vault());
        assert_eq!(
            result,
            vec![VaultEvent::MediaChanged(PathBuf::from("/vault/photo.jpg"))]
        );
    }

    #[test]
    fn image_remove_produces_media_deleted() {
        let event = make_event(
            EventKind::Remove(RemoveKind::File),
            vec![PathBuf::from("/vault/photo.jpg")],
        );
        let result = classify_notify_event(&event, &vault());
        assert_eq!(
            result,
            vec![VaultEvent::MediaDeleted(PathBuf::from("/vault/photo.jpg"))]
        );
    }

    // ── Filtering ────────────────────────────────────────────────────────

    #[test]
    fn mine_metadata_dir_ignored() {
        let event = make_event(
            EventKind::Create(CreateKind::File),
            vec![PathBuf::from("/vault/.mine/vault-id")],
        );
        let result = classify_notify_event(&event, &vault());
        assert!(result.is_empty());
    }

    #[test]
    fn subdirectory_markdown_is_indexed() {
        let event = make_event(
            EventKind::Create(CreateKind::File),
            vec![PathBuf::from("/vault/subdir/note.md")],
        );
        let result = classify_notify_event(&event, &vault());
        assert_eq!(
            result,
            vec![VaultEvent::ElementChanged(PathBuf::from(
                "/vault/subdir/note.md"
            ))]
        );
    }

    #[test]
    fn unrelated_event_kinds_ignored() {
        let event = make_event(
            EventKind::Access(notify::event::AccessKind::Read),
            vec![PathBuf::from("/vault/note.md")],
        );
        let result = classify_notify_event(&event, &vault());
        assert!(result.is_empty());
    }

    #[test]
    fn multiple_paths_in_one_event() {
        let event = make_event(
            EventKind::Create(CreateKind::File),
            vec![PathBuf::from("/vault/a.md"), PathBuf::from("/vault/b.jpg")],
        );
        let result = classify_notify_event(&event, &vault());
        assert_eq!(result.len(), 2);
        assert_eq!(
            result[0],
            VaultEvent::ElementChanged(PathBuf::from("/vault/a.md"))
        );
        assert_eq!(
            result[1],
            VaultEvent::MediaChanged(PathBuf::from("/vault/b.jpg"))
        );
    }

    #[test]
    fn a_rename_is_a_deletion_where_the_file_left_and_a_change_where_it_arrived() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let arrived = dir.path().join("Arrived.md");
        std::fs::write(&arrived, "text").unwrap();
        let left = dir.path().join("Left.md");
        let rename = |path: &Path| {
            make_event(
                EventKind::Modify(ModifyKind::Name(notify::event::RenameMode::Any)),
                vec![path.to_path_buf()],
            )
        };
        assert_eq!(
            classify_notify_event(&rename(&left), &vault),
            vec![VaultEvent::ElementDeleted(left)]
        );
        assert_eq!(
            classify_notify_event(&rename(&arrived), &vault),
            vec![VaultEvent::ElementChanged(arrived)]
        );
    }

    /// The operating system's own report of a note moved out of the space,
    /// as a move to the Trash is (А6.3): it must reach the index as a
    /// deletion.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_note_moved_out_of_the_space_is_reported_as_deleted() {
        use notify::Watcher;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let space = root.join("space");
        let outside = root.join("outside");
        std::fs::create_dir_all(&space).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let note = space.join("Note.md");
        std::fs::write(&note, "text").unwrap();
        let vault = VaultLayout::new(space.clone());
        let (tx, rx) = std::sync::mpsc::channel();
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if let Ok(event) = event {
                let _ = tx.send(event);
            }
        })
        .unwrap();
        watcher.watch(&space, notify::RecursiveMode::Recursive).unwrap();
        // FSEvents reports nothing until its stream runs. A probe file seen
        // in the stream says the watch is live, without guessing how long
        // that takes.
        let probe = space.join("probe.txt");
        let live_by = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let mut live = false;
        let mut attempt = 0_u32;
        while !live {
            assert!(std::time::Instant::now() < live_by, "the watch never went live");
            attempt += 1;
            std::fs::write(&probe, attempt.to_string()).unwrap();
            while let Ok(event) = rx.recv_timeout(std::time::Duration::from_millis(200)) {
                if event.paths.iter().any(|path| path == &probe) {
                    live = true;
                    break;
                }
            }
        }
        std::fs::rename(&note, outside.join("Note.md")).unwrap();

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut deleted = false;
        while !deleted {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            let Ok(event) = rx.recv_timeout(remaining) else { break };
            deleted = classify_notify_event(&event, &vault).contains(&VaultEvent::ElementDeleted(note.clone()));
        }
        assert!(deleted, "a note moved out of the space was not reported as deleted");
    }
}
