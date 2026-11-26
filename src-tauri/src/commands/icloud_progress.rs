//! The real download percentage for a file iCloud is bringing back.
//!
//! Disk state can only say "contents absent"; how much of the download has
//! arrived lives in the system's ubiquitous metadata, which the bundled Swift
//! helper reads (`native/icloud_progress_helper.swift`). This module owns
//! resolving an element's media reference to a vault path, refusing anything that
//! points outside the vault, and translating the helper's answer into a typed
//! result the interface can poll. See SPEC_CLOUD_STORAGE.md Х4, Х9.
//!
//! The same helper answers for a note the editor could not open because its
//! contents are in iCloud (`note_download_progress`, SPEC_EDITING.md, Л2.8;
//! SPEC_CLOUD_STORAGE.md, Х30): the open element polls it to show the percent
//! and to learn when the note has arrived.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::commands::state::{AppState, CommandError};
use crate::domain::vault::{validate_slug, VaultLayout};
use crate::storage::{cloud_files, icloud_downloads, media_refs};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum IcloudDownloadStatus {
    /// Contents are on this Mac; the percent is trivially 100.
    Current,
    /// The system is bringing the contents down right now.
    Downloading,
    /// Evicted and no download in flight.
    NotDownloaded,
    /// The file is not managed by iCloud at all.
    NotManaged,
    /// The metadata gave no answer within the helper's deadline. The caller
    /// keeps its numberless indicator — an honest "unknown" over a stale bar.
    Unknown,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct IcloudDownloadProgress {
    pub status: IcloudDownloadStatus,
    /// 0–100 when the metadata reports one. Never invented.
    pub percent: Option<f64>,
}

const UNKNOWN: IcloudDownloadProgress = IcloudDownloadProgress {
    status: IcloudDownloadStatus::Unknown,
    percent: None,
};

/// Poll the download state of an element's media file.
///
/// `media_ref` is whatever the element carries — a vault-relative path or a bare
/// basename — resolved with the same rules the asset protocol uses, so the
/// probe watches the same file the element paints.
#[tauri::command(async)]
pub fn icloud_download_progress(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    media_ref: String,
) -> Result<IcloudDownloadProgress, CommandError> {
    let vault_root = {
        let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
        vs.vault.root().to_path_buf()
    };

    let Some(path) = resolve_media_path(&vault_root, &media_ref) else {
        // A missing file has no download to report; the element's own
        // missing-media state covers it.
        return Ok(UNKNOWN);
    };

    probe_with_helper(&app, &path)
}

/// Run the bundled helper on `path` and read its answer.
fn probe_with_helper(app: &AppHandle, path: &Path) -> Result<IcloudDownloadProgress, CommandError> {
    let helper = bundled_helper(app, PROGRESS_HELPER)?;
    let output = Command::new(&helper).arg(path).output().map_err(|error| {
        CommandError::Internal(format!(
            "failed to run the iCloud progress helper at {}: {error}",
            helper.display()
        ))
    })?;
    if !output.status.success() {
        return Ok(UNKNOWN);
    }

    Ok(parse_helper_output(&output.stdout))
}

/// Where the download of a note whose contents were in iCloud stands
/// (SPEC_EDITING.md, Л2.8; SPEC_CLOUD_STORAGE.md, Х30).
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct NoteDownloadProgress {
    /// The note's contents are still in iCloud. `false` once they are on
    /// this Mac, and also when no note is at its place any more:
    /// `begin_note_edit` then says which.
    pub in_icloud: bool,
    /// 0–100 while the system publishes the download's progress. Never
    /// invented.
    pub percent: Option<f64>,
}

/// Poll the download of the note `slug`, whose contents were in iCloud when
/// the editor asked for it. The check of the contents reads only the file's
/// flags, as `begin_note_edit` does; the helper gives the percent.
#[tauri::command(async, rename_all = "snake_case")]
pub fn note_download_progress(
    webview: tauri::Webview,
    app: AppHandle,
    state: State<'_, AppState>,
    slug: String,
) -> Result<NoteDownloadProgress, CommandError> {
    let vault = state
        .space_for(webview.label())
        .ok_or(CommandError::NoVault)?
        .layout()?;
    note_download_state(&vault, &slug, |path| {
        probe_with_helper(&app, path).unwrap_or_else(|error| {
            // No helper, no percent: the note's own flags still tell when it
            // has arrived.
            log::debug!("the iCloud progress helper gave no answer: {error}");
            UNKNOWN
        })
    })
}

/// The download of the note `slug` of `vault`, with `probe` asking the system
/// about the file while its contents are in iCloud. A note the system no
/// longer brings down is asked for again: iCloud may have dropped the request
/// `begin_note_edit` made.
///
/// # Errors
///
/// `Internal` for a slug that names no note of the space.
pub(crate) fn note_download_state(
    vault: &VaultLayout,
    slug: &str,
    probe: impl FnOnce(&Path) -> IcloudDownloadProgress,
) -> Result<NoteDownloadProgress, CommandError> {
    validate_slug(slug).map_err(|error| {
        CommandError::Internal(format!("'{slug}' names no note of the space: {error}"))
    })?;
    let path = vault.element_path(slug);
    if !cloud_files::is_content_offloaded(&path) {
        return Ok(NoteDownloadProgress {
            in_icloud: false,
            percent: None,
        });
    }
    let progress = probe(&path);
    if progress.status == IcloudDownloadStatus::NotDownloaded {
        icloud_downloads::request_downloads([path.as_path()]);
    }
    Ok(NoteDownloadProgress {
        in_icloud: true,
        // A percent is the download's only while one is under way; the
        // file's flags, not the helper, say whether the contents are here.
        percent: (progress.status == IcloudDownloadStatus::Downloading)
            .then_some(progress.percent)
            .flatten(),
    })
}

/// Resolve a media reference to a real file inside the vault, or nothing.
///
/// The reference crosses the IPC boundary, so it is treated as untrusted:
/// no absolute paths, no `..`, and the resolved file must live under the
/// vault root even after the basename fallback.
fn resolve_media_path(vault_root: &std::path::Path, media_ref: &str) -> Option<PathBuf> {
    let trimmed = media_ref.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = std::path::Path::new(trimmed);
    if candidate.is_absolute()
        || candidate
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return None;
    }

    let direct = vault_root.join(candidate);
    let resolved = if direct.is_file() {
        direct
    } else {
        let file_name = candidate.file_name()?.to_str()?;
        media_refs::resolve_basename_under(vault_root, file_name)?
    };

    let canonical = resolved.canonicalize().ok()?;
    let canonical_root = vault_root.canonicalize().ok()?;
    canonical.starts_with(&canonical_root).then_some(canonical)
}

/// The executable name of the download progress helper.
pub(crate) const PROGRESS_HELPER: &str = "icloud-progress-helper";

/// A bundled Swift helper by its executable name. Helpers travel as bundle
/// resources, like yt-dlp; in development they sit in `binaries/` where the
/// build script put them.
pub(crate) fn bundled_helper(app: &AppHandle, name: &str) -> Result<PathBuf, CommandError> {
    let mut candidates = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("binaries").join(name));
        candidates.push(resource_dir.join(name));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries").join(name));
    candidates
        .into_iter()
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| {
            CommandError::Internal(format!(
                "the helper {name} is not in any of its runtime locations"
            ))
        })
}

fn parse_helper_output(stdout: &[u8]) -> IcloudDownloadProgress {
    #[derive(serde::Deserialize)]
    struct HelperOutput {
        status: String,
        // Swift's JSONEncoder omits nil fields entirely rather than writing
        // null, so absence must parse as "no percent".
        #[serde(default)]
        percent: Option<f64>,
    }
    let Ok(parsed) = serde_json::from_slice::<HelperOutput>(stdout) else {
        return UNKNOWN;
    };
    let status = match parsed.status.as_str() {
        "current" => IcloudDownloadStatus::Current,
        "downloading" => IcloudDownloadStatus::Downloading,
        "not_downloaded" => IcloudDownloadStatus::NotDownloaded,
        "not_managed" => IcloudDownloadStatus::NotManaged,
        _ => IcloudDownloadStatus::Unknown,
    };
    IcloudDownloadProgress {
        status,
        percent: parsed.percent.map(|p| p.clamp(0.0, 100.0)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_output_maps_statuses_and_clamps_percent() {
        let parsed = parse_helper_output(br#"{"status":"downloading","percent":41.7}"#);
        assert_eq!(parsed.status, IcloudDownloadStatus::Downloading);
        assert_eq!(parsed.percent, Some(41.7));

        let clamped = parse_helper_output(br#"{"status":"downloading","percent":250.0}"#);
        assert_eq!(clamped.percent, Some(100.0));

        let unknown = parse_helper_output(b"not json at all");
        assert_eq!(unknown.status, IcloudDownloadStatus::Unknown);
        assert_eq!(unknown.percent, None);

        let alien = parse_helper_output(br#"{"status":"weird","percent":null}"#);
        assert_eq!(alien.status, IcloudDownloadStatus::Unknown);

        // Swift omits nil fields; absence is "no percent", not a parse error.
        let omitted = parse_helper_output(br#"{"status":"not_managed"}"#);
        assert_eq!(omitted.status, IcloudDownloadStatus::NotManaged);
        assert_eq!(omitted.percent, None);
    }

    fn downloading(percent: Option<f64>) -> IcloudDownloadProgress {
        IcloudDownloadProgress {
            status: IcloudDownloadStatus::Downloading,
            percent,
        }
    }

    /// Л2.8, Х30: while the note's contents are in iCloud the answer says so
    /// with the percent the system published, and once they are on this Mac
    /// it says they arrived without asking the helper.
    #[test]
    fn a_note_in_icloud_is_reported_until_its_contents_arrive() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let path = vault.element_path("Note");
        std::fs::write(&path, "# Note\n").unwrap();
        cloud_files::test_seam::mark_offloaded(&path);

        let waiting = note_download_state(&vault, "Note", |_| downloading(Some(41.0))).unwrap();
        assert_eq!(
            waiting,
            NoteDownloadProgress {
                in_icloud: true,
                percent: Some(41.0)
            }
        );

        let quiet = note_download_state(&vault, "Note", |_| downloading(None)).unwrap();
        assert_eq!(
            quiet,
            NoteDownloadProgress {
                in_icloud: true,
                percent: None
            }
        );

        cloud_files::test_seam::mark_downloaded(&path);
        let arrived = note_download_state(&vault, "Note", |_| {
            panic!("the helper is not asked about a note on this Mac")
        })
        .unwrap();
        assert_eq!(
            arrived,
            NoteDownloadProgress {
                in_icloud: false,
                percent: None
            }
        );
    }

    /// Х4: a percent only stands for a download under way; a helper that
    /// calls the file current while its flags say the contents are absent
    /// gives no number.
    #[test]
    fn only_a_download_under_way_gives_a_note_a_percent() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let path = vault.element_path("Note");
        std::fs::write(&path, "# Note\n").unwrap();
        cloud_files::test_seam::mark_offloaded(&path);

        for status in [
            IcloudDownloadStatus::Current,
            IcloudDownloadStatus::NotDownloaded,
            IcloudDownloadStatus::NotManaged,
            IcloudDownloadStatus::Unknown,
        ] {
            let answer = note_download_state(&vault, "Note", |_| IcloudDownloadProgress {
                status,
                percent: Some(100.0),
            })
            .unwrap();
            assert_eq!(
                answer,
                NoteDownloadProgress {
                    in_icloud: true,
                    percent: None
                },
                "{status:?}"
            );
        }
        cloud_files::test_seam::mark_downloaded(&path);
    }

    /// A note gone from its place is not in iCloud: the editor asks
    /// `begin_note_edit`, which says it is gone. A slug that leaves the space
    /// is refused.
    #[test]
    fn a_gone_note_is_no_longer_waited_for_and_a_foreign_slug_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let gone = note_download_state(&vault, "Gone", |_| panic!("no helper for a missing note"))
            .unwrap();
        assert_eq!(
            gone,
            NoteDownloadProgress {
                in_icloud: false,
                percent: None
            }
        );
        assert!(note_download_state(&vault, "../Outside", |_| UNKNOWN).is_err());
    }

    #[test]
    fn media_ref_cannot_leave_the_vault() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("Media")).unwrap();
        std::fs::write(root.join("Media").join("photo.jpg"), b"x").unwrap();

        // A bare basename resolves through the same fallback the assets use.
        let resolved = resolve_media_path(root, "photo.jpg").expect("basename resolves");
        assert!(resolved.ends_with("Media/photo.jpg"));

        // A relative path resolves directly.
        assert!(resolve_media_path(root, "Media/photo.jpg").is_some());

        // Escapes and absolute paths do not resolve at all.
        assert!(resolve_media_path(root, "../photo.jpg").is_none());
        assert!(resolve_media_path(root, "/etc/passwd").is_none());
        assert!(resolve_media_path(root, "").is_none());
        assert!(resolve_media_path(root, "Media/../../photo.jpg").is_none());
    }
}
