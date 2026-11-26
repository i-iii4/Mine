// Pending clipper uploads.
//
// Large screenshot payloads arrive over the native-host HTTP upload server.
// They must not be written directly into the source vault before the matching
// save_element commit succeeds, otherwise a crash between upload and markdown
// creation leaves untracked media in the user's vault.

use anyhow::{anyhow, Context, Result};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::domain::vault::VaultLayout;
use crate::storage::files;
use crate::storage::media_refs;
use crate::storage::save_operations::sha256_file;

const PENDING_UPLOADS_DIR: &str = "pending_uploads";
const MANIFEST_FILE: &str = "manifest.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingUploadManifest {
    pub upload_id: String,
    pub original_filename: String,
    pub payload_filename: String,
    pub content_type: Option<String>,
    pub size: u64,
    pub created_at: String,
    #[serde(default)]
    pub vault_binding: Option<String>,
    #[serde(default)]
    pub finalization: Option<UploadFinalization>,
    #[serde(default)]
    pub committed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadFinalization {
    pub filename: String,
    pub sha256: String,
    pub published: bool,
}

#[derive(Debug, Clone)]
pub struct FinalizedPendingUpload {
    pub filename: String,
}

pub fn pending_uploads_dir(vault: &VaultLayout) -> PathBuf {
    vault.derived_root().join(PENDING_UPLOADS_DIR)
}

pub fn pending_upload_dir(vault: &VaultLayout, upload_id: &str) -> Result<PathBuf> {
    validate_upload_id(upload_id)?;
    Ok(pending_uploads_dir(vault).join(upload_id))
}

pub fn write_pending_upload(
    vault: &VaultLayout,
    requested_filename: &str,
    content_type: Option<String>,
    body: &[u8],
) -> Result<PendingUploadManifest> {
    write_pending_upload_from(vault, requested_filename, content_type, &mut &body[..], u64::MAX)
}

/// An upload body longer than the limit of its kind: a screenshot or a file
/// the browser already had (SPEC_CLIPPER.md, «Upload Server (HTTP)», Б1).
#[derive(Debug, thiserror::Error)]
#[error("upload exceeds {limit} bytes")]
pub struct UploadTooLarge {
    pub limit: u64,
}

impl UploadTooLarge {
    /// The limit `error` was refused for, when it is this refusal.
    pub fn find(error: &anyhow::Error) -> Option<&Self> {
        error.chain().find_map(|cause| {
            cause.downcast_ref::<Self>().or_else(|| {
                cause
                    .downcast_ref::<std::io::Error>()
                    .and_then(|io| io.get_ref())
                    .and_then(|inner| inner.downcast_ref::<Self>())
            })
        })
    }
}

/// A body that fails with [`UploadTooLarge`] once more than `limit` bytes
/// came, so a too long upload stops while it streams.
struct LimitedBody<'a> {
    inner: &'a mut dyn std::io::Read,
    limit: u64,
    read: u64,
}

impl std::io::Read for LimitedBody<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let count = self.inner.read(buf)?;
        self.read += count as u64;
        if self.read > self.limit {
            return Err(std::io::Error::other(UploadTooLarge { limit: self.limit }));
        }
        Ok(count)
    }
}

/// [`write_pending_upload`] for a body read as it arrives, at most `limit`
/// bytes. A longer body leaves nothing behind and fails with
/// [`UploadTooLarge`].
pub fn write_pending_upload_from(
    vault: &VaultLayout,
    requested_filename: &str,
    content_type: Option<String>,
    body: &mut dyn std::io::Read,
    limit: u64,
) -> Result<PendingUploadManifest> {
    let vault_binding = crate::storage::save_operations::binding_id(vault)?;
    let base_dir = pending_uploads_dir(vault);
    std::fs::create_dir_all(&base_dir)
        .with_context(|| format!("failed to create pending upload dir {}", base_dir.display()))?;

    let payload_filename = sanitize_payload_filename(requested_filename)?;
    let upload_id = allocate_upload_id(&base_dir)?;
    let dir = base_dir.join(&upload_id);
    std::fs::create_dir(&dir)
        .with_context(|| format!("failed to create pending upload {}", dir.display()))?;

    let payload_path = dir.join(&payload_filename);
    let mut limited = LimitedBody { inner: body, limit, read: 0 };
    let size = match files::write_new_atomically_from(&payload_path, &mut limited) {
        Ok(size) => size,
        Err(error) => {
            // Nothing was published in the folder made just now: it goes
            // with the failed body (an empty folder only).
            let _ = std::fs::remove_dir(&dir);
            return Err(error
                .context(format!("failed to write pending payload {}", payload_path.display())));
        }
    };

    let manifest = PendingUploadManifest {
        upload_id,
        original_filename: requested_filename.to_string(),
        payload_filename,
        content_type,
        size,
        created_at: crate::util::now_iso8601(),
        vault_binding: Some(vault_binding),
        finalization: None,
        committed: false,
    };
    write_manifest(&dir, &manifest)?;
    Ok(manifest)
}

pub fn load_pending_upload(vault: &VaultLayout, upload_id: &str) -> Result<PendingUploadManifest> {
    let dir = pending_upload_dir(vault, upload_id)?;
    let manifest_path = dir.join(MANIFEST_FILE);
    reject_symlink(&dir)?;
    reject_symlink(&manifest_path)?;
    let raw = std::fs::read_to_string(&manifest_path)
        .with_context(|| format!("failed to read pending upload {}", manifest_path.display()))?;
    let manifest: PendingUploadManifest = serde_json::from_str(&raw)
        .with_context(|| format!("failed to parse pending upload {}", manifest_path.display()))?;
    if manifest.upload_id != upload_id
        || sanitize_payload_filename(&manifest.payload_filename)? != manifest.payload_filename
    {
        return Err(anyhow!("pending upload manifest identity/path mismatch"));
    }
    if manifest.vault_binding.as_deref().is_some_and(|binding| {
        !crate::storage::save_operations::binding_id(vault).is_ok_and(|current| current == binding)
    }) {
        return Err(anyhow!("pending upload belongs to another folder binding"));
    }
    if let Some(finalization) = &manifest.finalization {
        if sanitize_payload_filename(&finalization.filename)? != finalization.filename {
            return Err(anyhow!("invalid finalized upload path"));
        }
    }
    Ok(manifest)
}

fn reject_symlink(path: &Path) -> Result<()> {
    if std::fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(anyhow!("refusing upload symlink: {}", path.display()));
    }
    Ok(())
}

fn lock_upload(dir: &Path) -> Result<std::fs::File> {
    reject_symlink(dir)?;
    let path = dir.join(".lock");
    if std::fs::symlink_metadata(&path).is_ok() {
        reject_symlink(&path)?;
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    file.lock_exclusive()?;
    Ok(file)
}

pub fn finalize_pending_upload(
    vault: &VaultLayout,
    upload_id: &str,
    final_stem: &str,
) -> Result<FinalizedPendingUpload> {
    let dir = pending_upload_dir(vault, upload_id)?;
    let _lock = lock_upload(&dir)?;
    let mut manifest = load_pending_upload(vault, upload_id)?;
    if manifest.vault_binding.is_none() {
        return Err(anyhow!(
            "legacy pending upload binding is unknown; staging retained"
        ));
    }
    if let Some(finalization) = &manifest.finalization {
        let dest = vault.new_media_path(&finalization.filename);
        files::validate_vault_write_target(vault, &dest)?;
        if !sha256_file(&dest).is_ok_and(|hash| hash == finalization.sha256) {
            return Err(anyhow!("pending upload publication outcome is unknown"));
        }
        std::fs::File::open(&dest)?.sync_all()?;
        files::sync_parent_directory(&dest)?;
        let filename = finalization.filename.clone();
        manifest.finalization.as_mut().unwrap().published = true;
        write_manifest(&dir, &manifest)?;
        return Ok(FinalizedPendingUpload { filename });
    }
    let payload_path = dir.join(&manifest.payload_filename);
    reject_symlink(&payload_path)?;
    if !payload_path.is_file() {
        return Err(anyhow!(
            "pending upload payload not found: {}",
            payload_path.display()
        ));
    }

    // Names are deduplicated against the whole vault, but the file is written
    // into the configured media folder: the frontmatter reference is a bare
    // name either way, exactly like an Obsidian wikilink.
    let filename = dedupe_final_filename(vault, &manifest.payload_filename, final_stem)?;
    let dest = vault.new_media_path(&filename);
    files::validate_vault_write_target(vault, &dest)?;
    manifest.finalization = Some(UploadFinalization {
        filename: filename.clone(),
        sha256: sha256_file(&payload_path)?,
        published: false,
    });
    // The exact destination and hash survive a crash or a lost acknowledgement.
    write_manifest(&dir, &manifest)?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("failed to create media directory: {}", parent.display()))?;
    }
    copy_create_new(&payload_path, &dest)
        .with_context(|| format!("failed to copy pending upload to {}", dest.display()))?;
    manifest.finalization.as_mut().unwrap().published = true;
    write_manifest(&dir, &manifest)?;

    Ok(FinalizedPendingUpload { filename })
}

/// Acquire an upload into operation-owned staging, without touching source.
/// The original binding and manifest remain authoritative until a source
/// receipt permits cleanup; a prior finalization is never silently rebound.
pub fn prepare_pending_upload(
    vault: &VaultLayout,
    staging: &VaultLayout,
    upload_id: &str,
    final_stem: &str,
) -> Result<FinalizedPendingUpload> {
    let dir = pending_upload_dir(vault, upload_id)?;
    let _lock = lock_upload(&dir)?;
    let mut manifest = load_pending_upload(vault, upload_id)?;
    if manifest.vault_binding.is_none() {
        return Err(anyhow!(
            "legacy pending upload binding is unknown; staging retained"
        ));
    }
    if manifest.finalization.is_some() {
        return Err(anyhow!(
            "upload already belongs to a publication; resume its operation"
        ));
    }
    let payload = dir.join(&manifest.payload_filename);
    reject_symlink(&payload)?;
    if !payload.is_file() || std::fs::metadata(&payload)?.len() != manifest.size {
        return Err(anyhow!("pending upload payload is missing or changed"));
    }
    let filename = dedupe_final_filename(vault, &manifest.payload_filename, final_stem)?;
    let target = staging.new_media_path(&filename);
    files::validate_vault_write_target(staging, &target)?;
    manifest.finalization = Some(UploadFinalization {
        filename: filename.clone(),
        sha256: sha256_file(&payload)?,
        published: false,
    });
    write_manifest(&dir, &manifest)?;
    copy_create_new(&payload, &target)?;
    if sha256_file(&target)? != manifest.finalization.as_ref().unwrap().sha256 {
        return Err(anyhow!(
            "pending payload changed during staging; material retained"
        ));
    }
    Ok(FinalizedPendingUpload { filename })
}

/// An upload copied into a Save's staging. It belongs to no publication yet:
/// [`record_upload_publication`] names the file once the plan knows its name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TakenUpload {
    pub sha256: String,
}

/// Copy a file from the browser into operation-owned staging at `target`
/// (SPEC_CLIPPER.md, «Один путь файла со страницы», Б9). An upload that already
/// belongs to a publication, of another folder or without its bytes is refused,
/// and the helper downloads the file instead.
pub fn take_pending_upload(vault: &VaultLayout, upload_id: &str, target: &Path) -> Result<TakenUpload> {
    let dir = pending_upload_dir(vault, upload_id)?;
    let _lock = lock_upload(&dir)?;
    let manifest = load_pending_upload(vault, upload_id)?;
    if manifest.vault_binding.is_none() {
        return Err(anyhow!("legacy pending upload binding is unknown; staging retained"));
    }
    if manifest.finalization.is_some() {
        return Err(anyhow!("upload already belongs to a publication"));
    }
    let payload = dir.join(&manifest.payload_filename);
    reject_symlink(&payload)?;
    if !payload.is_file() || std::fs::metadata(&payload)?.len() != manifest.size {
        return Err(anyhow!("pending upload payload is missing or changed"));
    }
    let sha256 = sha256_file(&payload)?;
    copy_create_new(&payload, target)?;
    if sha256_file(target)? != sha256 {
        return Err(anyhow!("pending payload changed during staging; material retained"));
    }
    Ok(TakenUpload { sha256 })
}

/// Name the published file of an upload before the plan is prepared: renaming a
/// file by its bytes or merging a repeat changes the name, and without the final
/// one [`mark_pending_upload_committed`] never finds the file and the bytes stay
/// for good (Б9).
pub fn record_upload_publication(
    vault: &VaultLayout,
    upload_id: &str,
    filename: &str,
    sha256: &str,
) -> Result<()> {
    let dir = pending_upload_dir(vault, upload_id)?;
    let _lock = lock_upload(&dir)?;
    let mut manifest = load_pending_upload(vault, upload_id)?;
    if manifest.finalization.as_ref().is_some_and(|entry| entry.published) {
        return Err(anyhow!("upload is already published"));
    }
    manifest.finalization = Some(UploadFinalization {
        filename: sanitize_payload_filename(filename)?,
        sha256: sha256.to_string(),
        published: false,
    });
    write_manifest(&dir, &manifest)
}

/// Remove an upload whose fate is known, under its lock. `true` when it went;
/// an upload that is not there is already gone.
fn remove_upload_if(
    vault: &VaultLayout,
    upload_id: &str,
    removable: impl FnOnce(&PendingUploadManifest) -> bool,
) -> Result<bool> {
    let dir = pending_upload_dir(vault, upload_id)?;
    if std::fs::symlink_metadata(&dir).is_err() {
        return Ok(false);
    }
    let _lock = lock_upload(&dir)?;
    let manifest = load_pending_upload(vault, upload_id)?;
    if !removable(&manifest) {
        return Ok(false);
    }
    std::fs::remove_dir_all(&dir)?;
    files::sync_parent_directory(&dir)?;
    Ok(true)
}

/// Remove an upload no Save has taken: the clipper closed before its Save, or
/// the Save did not need it (Б9). An upload with a `finalization` stays.
pub fn discard_pending_upload(vault: &VaultLayout, upload_id: &str) -> Result<bool> {
    remove_upload_if(vault, upload_id, |manifest| manifest.finalization.is_none())
}

/// Remove an upload of a Save that was rejected: nothing was published from it,
/// and a new Save goes the whole route again (Б9).
pub fn discard_rejected_upload(vault: &VaultLayout, upload_id: &str) -> Result<bool> {
    remove_upload_if(vault, upload_id, |manifest| {
        !manifest.committed && manifest.finalization.as_ref().is_none_or(|entry| !entry.published)
    })
}

/// After the commit of a Save: an upload it published gives up its bytes, one it
/// did not need goes (Б9).
pub fn release_committed_upload(vault: &VaultLayout, upload_id: &str) -> Result<()> {
    let dir = pending_upload_dir(vault, upload_id)?;
    if std::fs::symlink_metadata(&dir).is_err() {
        return Ok(());
    }
    let unused = load_pending_upload(vault, upload_id)?.finalization.is_none();
    if unused {
        discard_pending_upload(vault, upload_id)?;
        return Ok(());
    }
    mark_pending_upload_committed(vault, upload_id)
}

/// The type the browser answered with for this upload.
pub fn upload_content_type(vault: &VaultLayout, upload_id: &str) -> Option<String> {
    load_pending_upload(vault, upload_id).ok()?.content_type
}

/// Staging is retained on an early return or panic. Only a durable source
/// receipt authorizes removing its redundant payload, never ordinary Drop.
pub struct PendingUploadGuard<'a> {
    vault: &'a VaultLayout,
    upload_id: String,
}

impl<'a> PendingUploadGuard<'a> {
    pub fn new(vault: &'a VaultLayout, upload_id: String) -> Self {
        Self { vault, upload_id }
    }
    pub fn mark_committed(&self) -> Result<()> {
        mark_pending_upload_committed(self.vault, &self.upload_id)
    }
}

pub fn mark_pending_upload_committed(vault: &VaultLayout, upload_id: &str) -> Result<()> {
    let dir = pending_upload_dir(vault, upload_id)?;
    let _lock = lock_upload(&dir)?;
    let mut manifest = load_pending_upload(vault, upload_id)?;
    let finalization = manifest
        .finalization
        .as_ref()
        .ok_or_else(|| anyhow!("cannot clean an upload without known publication"))?;
    let dest = vault.new_media_path(&finalization.filename);
    files::validate_vault_write_target(vault, &dest)?;
    if sha256_file(&dest)? != finalization.sha256 {
        return Err(anyhow!("cannot clean an upload with changed source media"));
    }
    std::fs::File::open(&dest)?.sync_all()?;
    files::sync_parent_directory(&dest)?;
    manifest.finalization.as_mut().unwrap().published = true;
    manifest.committed = true;
    write_manifest(&dir, &manifest)?;
    remove_committed_payload(&dir, &manifest)?;
    Ok(())
}

fn remove_committed_payload(dir: &Path, manifest: &PendingUploadManifest) -> Result<bool> {
    if !manifest.committed {
        return Ok(false);
    }
    let finalization = manifest
        .finalization
        .as_ref()
        .filter(|entry| entry.published)
        .ok_or_else(|| anyhow!("committed upload lacks publication evidence"))?;
    let payload = dir.join(&manifest.payload_filename);
    match std::fs::symlink_metadata(&payload) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            return Err(anyhow!("refusing staged payload symlink"))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
        _ => {}
    }
    if sha256_file(&payload)? != finalization.sha256 {
        return Err(anyhow!(
            "staged payload changed after publication; retaining unknown bytes"
        ));
    }
    std::fs::remove_file(&payload)?;
    files::sync_parent_directory(&payload)?;
    Ok(true)
}

/// Retry redundant-payload cleanup after this delay; age alone proves nothing.
pub const STALE_UPLOAD_AGE: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// Remove only payloads already covered by a durable committed marker. Unknown
/// or legacy staging is retained regardless of age; compact receipts remain.
pub fn sweep_stale_pending_uploads(
    vault: &VaultLayout,
    max_age: std::time::Duration,
) -> Result<usize> {
    let root = pending_uploads_dir(vault);
    if !root.is_dir() {
        return Ok(0);
    }
    let now = std::time::SystemTime::now();
    let mut removed = 0usize;
    for entry in std::fs::read_dir(&root)
        .with_context(|| format!("failed to read pending uploads: {}", root.display()))?
    {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let Ok(age) = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .map(|modified| now.duration_since(modified).unwrap_or_default())
        else {
            continue;
        };
        if age < max_age {
            continue;
        }
        let Some(id) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Ok(_lock) = lock_upload(&entry.path()) else {
            continue;
        };
        let Ok(manifest) = load_pending_upload(vault, &id) else {
            continue;
        };
        if remove_committed_payload(&entry.path(), &manifest).unwrap_or(false) {
            removed += 1;
        }
    }
    Ok(removed)
}

pub fn upload_id_from_legacy_filename(value: &str) -> Option<&str> {
    value.strip_prefix("pending:")
}

fn validate_upload_id(upload_id: &str) -> Result<()> {
    if upload_id.len() != 32 || !upload_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(anyhow!("invalid pending upload id"));
    }
    Ok(())
}

fn allocate_upload_id(base_dir: &Path) -> Result<String> {
    for _ in 0..16 {
        let upload_id = random_hex_16();
        if !base_dir.join(&upload_id).exists() {
            return Ok(upload_id);
        }
    }
    Err(anyhow!("failed to allocate pending upload id"))
}

fn random_hex_16() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        bytes[..16].copy_from_slice(&nanos.to_le_bytes());
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sanitize_payload_filename(requested: &str) -> Result<String> {
    let normalized = requested.replace('\\', "/");
    let file_name = Path::new(&normalized)
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .ok_or_else(|| anyhow!("invalid upload filename"))?;

    if file_name.starts_with('.')
        || file_name == MANIFEST_FILE
        || file_name.contains('/')
        || file_name.contains('\\')
    {
        return Err(anyhow!("invalid upload filename"));
    }
    if file_name.contains('\0') {
        return Err(anyhow!("invalid upload filename"));
    }
    Ok(file_name.to_string())
}

/// A free file name for the finalized media.
///
/// Collisions are checked across the whole vault, not just the destination
/// folder: references are bare names resolved by basename, so two files with
/// the same name in different folders would make every link to them ambiguous.
fn dedupe_final_filename(vault: &VaultLayout, uploaded: &str, final_stem: &str) -> Result<String> {
    let sanitized = sanitize_payload_filename(uploaded)?;
    let ext = Path::new(&sanitized)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let build_name = |stem: &str| -> String {
        if ext.is_empty() {
            stem.to_string()
        } else {
            format!("{stem}.{ext}")
        }
    };

    let mut candidate = build_name(final_stem);
    let mut counter: u32 = 2;
    while media_exists_in_vault(vault, &candidate) {
        candidate = build_name(&format!("{final_stem} ({counter})"));
        counter = counter
            .checked_add(1)
            .ok_or_else(|| anyhow!("ran out of collision suffixes"))?;
    }
    Ok(candidate)
}

/// Whether a committed media file is present anywhere in the vault.
///
/// Tries the direct path first — the common case for flat vaults — then falls
/// back to a basename lookup, which is how every other reader resolves media.
fn media_exists_in_vault(vault: &VaultLayout, file_name: &str) -> bool {
    if vault.root().join(file_name).exists() {
        return true;
    }
    media_refs::resolve_basename_under(vault.root(), file_name).is_some()
}

fn write_manifest(dir: &Path, manifest: &PendingUploadManifest) -> Result<()> {
    let manifest_path = dir.join(MANIFEST_FILE);
    let raw = serde_json::to_vec_pretty(manifest)?;
    files::write_atomically(&manifest_path, &raw).with_context(|| {
        format!(
            "failed to write pending manifest {}",
            manifest_path.display()
        )
    })
}

fn copy_create_new(src: &Path, dest: &Path) -> Result<()> {
    files::copy_new_atomically(src, dest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn sc2_pending_preparation_copies_only_into_journal_staging_and_keeps_binding() {
        let dir = tempfile::tempdir().unwrap();
        let vault =
            vault_for(&dir).with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
        let staging = VaultLayout::new(dir.path().join("operations/capture.staging"))
            .with_write_layout(vault.write_layout().clone());
        std::fs::create_dir_all(staging.root()).unwrap();
        let upload = write_pending_upload(&vault, "shot.png", None, b"original bytes").unwrap();
        let prepared =
            prepare_pending_upload(&vault, &staging, &upload.upload_id, "Capture").unwrap();
        assert_eq!(prepared.filename, "Capture.png");
        assert!(!vault.new_media_path(&prepared.filename).exists());
        assert_eq!(
            std::fs::read(staging.new_media_path(&prepared.filename)).unwrap(),
            b"original bytes"
        );
        let manifest = load_pending_upload(&vault, &upload.upload_id).unwrap();
        assert!(!manifest.finalization.unwrap().published);
        assert!(!manifest.committed);
        assert!(prepare_pending_upload(&vault, &staging, &upload.upload_id, "Different").is_err());
        // Once in the prepared plan, source publication no longer needs the
        // HTTP-upload cache: copy from durable journal-owned material.
        std::fs::remove_file(
            pending_upload_dir(&vault, &upload.upload_id)
                .unwrap()
                .join("shot.png"),
        )
        .unwrap();
        files::copy_new_atomically(
            &staging.new_media_path(&prepared.filename),
            &vault.new_media_path(&prepared.filename),
        )
        .unwrap();
        assert_eq!(
            std::fs::read(vault.new_media_path(&prepared.filename)).unwrap(),
            b"original bytes"
        );
    }

    /// Б1: a body within its limit is kept byte for byte; one byte more is
    /// refused while it streams and leaves no upload behind.
    #[test]
    fn a_streamed_upload_keeps_its_limit() {
        let dir = tempfile::tempdir().unwrap();
        let vault = vault_for(&dir);
        let bytes = vec![7u8; 4096];

        let kept = write_pending_upload_from(&vault, "a.jpg", None, &mut &bytes[..], 4096).unwrap();
        assert_eq!(kept.size, 4096);
        let payload = pending_upload_dir(&vault, &kept.upload_id).unwrap().join(&kept.payload_filename);
        assert_eq!(std::fs::read(payload).unwrap(), bytes);

        let error = write_pending_upload_from(&vault, "b.jpg", None, &mut &bytes[..], 4095).unwrap_err();
        assert_eq!(UploadTooLarge::find(&error).map(|refusal| refusal.limit), Some(4095));
        let uploads: Vec<_> = std::fs::read_dir(pending_uploads_dir(&vault)).unwrap().flatten().collect();
        assert_eq!(uploads.len(), 1, "a refused body left an upload behind");
    }

    fn vault_for(dir: &TempDir) -> VaultLayout {
        let vault =
            VaultLayout::with_derived_root(dir.path().join("vault"), dir.path().join("derived"));
        std::fs::create_dir_all(vault.root()).unwrap();
        vault
    }

    #[test]
    fn pending_upload_is_bound_to_folder_even_when_copied_vaults_share_derived_id() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let copied = VaultLayout::with_derived_root(
            dir.path().join("copy"),
            vault.derived_root().to_path_buf(),
        );
        std::fs::create_dir(copied.root()).unwrap();
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"original upload").unwrap();
        assert!(load_pending_upload(&copied, &upload.upload_id).is_err());
        assert!(finalize_pending_upload(&copied, &upload.upload_id, "Element").is_err());
        assert!(std::fs::read_dir(copied.root()).unwrap().next().is_none());
        let staged = pending_upload_dir(&vault, &upload.upload_id).unwrap();
        assert_eq!(
            std::fs::read(staged.join("shot.jpg")).unwrap(),
            b"original upload"
        );
        let mut old = load_pending_upload(&vault, &upload.upload_id).unwrap();
        old.vault_binding = None;
        write_manifest(&staged, &old).unwrap();
        assert!(finalize_pending_upload(&vault, &upload.upload_id, "Element").is_err());
        assert_eq!(
            sweep_stale_pending_uploads(&vault, std::time::Duration::ZERO).unwrap(),
            0
        );
        assert_eq!(
            std::fs::read(staged.join("shot.jpg")).unwrap(),
            b"original upload"
        );
    }

    #[test]
    fn sc0_n2_repeated_finalization_reuses_verified_publication() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let upload =
            write_pending_upload(&vault, "shot.jpg", None, b"SC0 pending payload").unwrap();
        let first = finalize_pending_upload(&vault, &upload.upload_id, "Door").unwrap();
        let repeated = finalize_pending_upload(&vault, &upload.upload_id, "Door").unwrap();
        assert_eq!(first.filename, "Door.jpg");
        assert_eq!(repeated.filename, first.filename);
        assert!(!vault.new_media_path("Door (2).jpg").exists());
        let manifest = load_pending_upload(&vault, &upload.upload_id).unwrap();
        assert!(manifest.finalization.as_ref().unwrap().published);
        assert!(pending_upload_dir(&vault, &upload.upload_id)
            .unwrap()
            .join(&manifest.payload_filename)
            .exists());
        eprintln!("SC0 N2 regression: same upload ID reuses Door.jpg; finalized receipt and staging retained");
    }

    #[test]
    fn pending_upload_does_not_write_source_vault_until_finalize() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"bytes").unwrap();
        assert!(!vault.new_media_path("shot.jpg").exists());
        finalize_pending_upload(&vault, &upload.upload_id, "Element").unwrap();
        assert_eq!(
            std::fs::read(vault.new_media_path("Element.jpg")).unwrap(),
            b"bytes"
        );
    }

    #[test]
    fn explicit_commit_removes_payload_but_retains_compact_receipt() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"bytes").unwrap();
        finalize_pending_upload(&vault, &upload.upload_id, "Element").unwrap();
        let staged = pending_upload_dir(&vault, &upload.upload_id).unwrap();
        PendingUploadGuard::new(&vault, upload.upload_id.clone())
            .mark_committed()
            .unwrap();
        assert!(staged.join(MANIFEST_FILE).exists());
        assert!(!staged.join("shot.jpg").exists());
        assert!(
            load_pending_upload(&vault, &upload.upload_id)
                .unwrap()
                .committed
        );
        assert_eq!(
            finalize_pending_upload(&vault, &upload.upload_id, "Element")
                .unwrap()
                .filename,
            "Element.jpg"
        );
    }

    #[test]
    fn failed_save_and_ttl_keep_unknown_staging() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"bytes").unwrap();
        {
            let _guard = PendingUploadGuard::new(&vault, upload.upload_id.clone());
        }
        assert_eq!(
            sweep_stale_pending_uploads(&vault, std::time::Duration::ZERO).unwrap(),
            0
        );
        let staged = pending_upload_dir(&vault, &upload.upload_id).unwrap();
        assert_eq!(std::fs::read(staged.join("shot.jpg")).unwrap(), b"bytes");
        assert!(mark_pending_upload_committed(&vault, &upload.upload_id).is_err());
    }

    #[test]
    fn sweep_cleans_only_proven_redundant_payload_and_keeps_receipts() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        assert_eq!(
            sweep_stale_pending_uploads(&vault, std::time::Duration::ZERO).unwrap(),
            0
        );
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"bytes").unwrap();
        finalize_pending_upload(&vault, &upload.upload_id, "Element").unwrap();
        // State reconstruction: commit marker was persisted, process stopped
        // before redundant payload removal. This is not a process kill test.
        let staged = pending_upload_dir(&vault, &upload.upload_id).unwrap();
        let mut manifest = load_pending_upload(&vault, &upload.upload_id).unwrap();
        manifest.committed = true;
        write_manifest(&staged, &manifest).unwrap();
        assert_eq!(
            sweep_stale_pending_uploads(&vault, std::time::Duration::ZERO).unwrap(),
            1
        );
        assert_eq!(
            sweep_stale_pending_uploads(&vault, std::time::Duration::ZERO).unwrap(),
            0
        );
        assert!(staged.join(MANIFEST_FILE).exists());
        assert!(!staged.join("shot.jpg").exists());
    }

    #[test]
    fn sweep_does_not_delete_changed_staging_even_with_commit_marker() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"bytes").unwrap();
        finalize_pending_upload(&vault, &upload.upload_id, "Element").unwrap();
        let staged = pending_upload_dir(&vault, &upload.upload_id).unwrap();
        let mut manifest = load_pending_upload(&vault, &upload.upload_id).unwrap();
        manifest.committed = true;
        write_manifest(&staged, &manifest).unwrap();
        std::fs::write(staged.join("shot.jpg"), b"unrecognized bytes").unwrap();
        assert_eq!(
            sweep_stale_pending_uploads(&vault, std::time::Duration::ZERO).unwrap(),
            0
        );
        assert_eq!(
            std::fs::read(staged.join("shot.jpg")).unwrap(),
            b"unrecognized bytes"
        );
    }

    #[test]
    fn changed_or_missing_published_media_is_unknown_and_never_republished() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"bytes").unwrap();
        finalize_pending_upload(&vault, &upload.upload_id, "Element").unwrap();
        std::fs::write(vault.new_media_path("Element.jpg"), b"user changed").unwrap();
        assert!(finalize_pending_upload(&vault, &upload.upload_id, "Element").is_err());
        assert!(mark_pending_upload_committed(&vault, &upload.upload_id).is_err());
        assert_eq!(
            std::fs::read(vault.new_media_path("Element.jpg")).unwrap(),
            b"user changed"
        );
        std::fs::remove_file(vault.new_media_path("Element.jpg")).unwrap();
        assert!(finalize_pending_upload(&vault, &upload.upload_id, "Element").is_err());
        assert!(!vault.new_media_path("Element (2).jpg").exists());
        assert!(pending_upload_dir(&vault, &upload.upload_id)
            .unwrap()
            .join("shot.jpg")
            .exists());
    }

    /// Б9: an upload is copied into staging without belonging to a publication
    /// until the plan names its file.
    #[test]
    fn a_taken_upload_belongs_to_no_publication_until_it_is_named() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let staging = dir.path().join("staging");
        std::fs::create_dir(&staging).unwrap();
        let upload = write_pending_upload(&vault, "a.jpg", Some("image/jpeg".into()), b"bytes").unwrap();

        let taken = take_pending_upload(&vault, &upload.upload_id, &staging.join("one.jpg")).unwrap();
        take_pending_upload(&vault, &upload.upload_id, &staging.join("two.jpg")).unwrap();

        assert_eq!(std::fs::read(staging.join("one.jpg")).unwrap(), b"bytes");
        assert!(load_pending_upload(&vault, &upload.upload_id).unwrap().finalization.is_none());
        assert_eq!(upload_content_type(&vault, &upload.upload_id).as_deref(), Some("image/jpeg"));

        record_upload_publication(&vault, &upload.upload_id, "Final (image 1).jpg", &taken.sha256).unwrap();
        assert!(take_pending_upload(&vault, &upload.upload_id, &staging.join("three.jpg")).is_err());
        std::fs::write(vault.new_media_path("Final (image 1).jpg"), b"bytes").unwrap();
        release_committed_upload(&vault, &upload.upload_id).unwrap();
        let manifest = load_pending_upload(&vault, &upload.upload_id).unwrap();
        assert!(manifest.committed);
        assert!(!pending_upload_dir(&vault, &upload.upload_id).unwrap().join("a.jpg").exists());
    }

    /// Б9: an upload of another folder is refused and stays with its folder.
    #[test]
    fn an_upload_of_another_folder_cannot_be_taken_or_discarded() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let copied = VaultLayout::with_derived_root(dir.path().join("copy"), vault.derived_root().to_path_buf());
        std::fs::create_dir(copied.root()).unwrap();
        let upload = write_pending_upload(&vault, "a.jpg", None, b"bytes").unwrap();
        assert!(take_pending_upload(&copied, &upload.upload_id, &dir.path().join("t.jpg")).is_err());
        assert!(discard_pending_upload(&copied, &upload.upload_id).is_err());
        assert!(pending_upload_dir(&vault, &upload.upload_id).unwrap().exists());
    }

    /// Б9: only what no publication took is discarded; a rejected Save gives up
    /// what it named, and a published or committed upload is never removed.
    #[test]
    fn a_discard_keeps_what_belongs_to_a_publication() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let free = write_pending_upload(&vault, "a.jpg", None, b"bytes").unwrap();
        assert!(discard_pending_upload(&vault, &free.upload_id).unwrap());
        assert!(!pending_upload_dir(&vault, &free.upload_id).unwrap().exists());
        assert!(!discard_pending_upload(&vault, &free.upload_id).unwrap(), "an upload already gone");

        let named = write_pending_upload(&vault, "b.jpg", None, b"bytes").unwrap();
        record_upload_publication(&vault, &named.upload_id, "B.jpg", "hash").unwrap();
        assert!(!discard_pending_upload(&vault, &named.upload_id).unwrap());
        assert!(pending_upload_dir(&vault, &named.upload_id).unwrap().exists());
        assert!(discard_rejected_upload(&vault, &named.upload_id).unwrap());
        assert!(!pending_upload_dir(&vault, &named.upload_id).unwrap().exists());

        let published = write_pending_upload(&vault, "c.jpg", None, b"bytes").unwrap();
        finalize_pending_upload(&vault, &published.upload_id, "C").unwrap();
        assert!(!discard_rejected_upload(&vault, &published.upload_id).unwrap());
        assert!(pending_upload_dir(&vault, &published.upload_id).unwrap().exists());
    }

    /// Б9: an upload the Save did not need goes at the commit (a poster of a
    /// video that was saved), and an invalid id is refused.
    #[test]
    fn an_unused_upload_goes_at_the_commit() {
        let dir = TempDir::new().unwrap();
        let vault = vault_for(&dir);
        let unused = write_pending_upload(&vault, "p.jpg", None, b"bytes").unwrap();
        release_committed_upload(&vault, &unused.upload_id).unwrap();
        assert!(!pending_upload_dir(&vault, &unused.upload_id).unwrap().exists());
        release_committed_upload(&vault, &unused.upload_id).unwrap();
        assert!(discard_pending_upload(&vault, "../../etc").is_err());
    }

    #[test]
    fn pending_upload_finalization_dedupes_source_vault_collisions() {
        let dir = TempDir::new().unwrap();
        let vault =
            vault_for(&dir).with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
        std::fs::create_dir_all(vault.media_dir()).unwrap();
        std::fs::write(vault.new_media_path("Door.jpg"), b"existing").unwrap();
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"new").unwrap();
        assert_eq!(
            finalize_pending_upload(&vault, &upload.upload_id, "Door")
                .unwrap()
                .filename,
            "Door (2).jpg"
        );
        assert_eq!(
            std::fs::read(vault.new_media_path("Door.jpg")).unwrap(),
            b"existing"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_payload_or_media_directory_cannot_escape_vault() {
        let dir = TempDir::new().unwrap();
        let vault =
            vault_for(&dir).with_write_layout(crate::domain::vault::VaultWriteLayout::standard());
        let outside = dir.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, vault.media_dir()).unwrap();
        let upload = write_pending_upload(&vault, "shot.jpg", None, b"bytes").unwrap();
        assert!(finalize_pending_upload(&vault, &upload.upload_id, "Element").is_err());
        assert_eq!(std::fs::read_dir(outside).unwrap().count(), 0);
    }
}
