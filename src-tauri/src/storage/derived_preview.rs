//! Existence-backed derived preview reconciliation.
//!
//! `preview_manifest` is a plan. Grid may consume it only while
//! `preview_state = ready`, the recorded source stamp matches, and every
//! referenced derived preview exists as a finished picture: JPEG or PNG, but
//! never the text placeholder (SPEC_THUMBNAILS.md, rule П7). Source media is
//! never a feed fallback.

use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};

use crate::domain::element::{parse_markdown_document, ElementFile, FrontmatterType, ElementKind, DateTime};
use crate::domain::vault::VaultLayout;
use crate::storage::index::{self, FeedPreviewKind, FeedPreviewManifest};
use crate::storage::preview_plan::{
    self, is_image_media, is_video_media, resolve_upgrade_media_with, PreviewMediaKind,
};
use crate::storage::thumbnails::PreviewReadiness;
use crate::storage::{files, media_dimensions, media_refs, thumbnails};

pub const PREVIEW_RECONCILE_BATCH_SIZE: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DerivedPreviewState {
    Missing,
    Stale,
    Ready,
    Failed,
}

impl DerivedPreviewState {
    /// The state as the index holds it in `preview_state`.
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Stale => "stale",
            Self::Ready => "ready",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewErrorKind {
    MissingSourceStamp,
    MissingSource,
    InvalidManifest,
    UnsafePreviewPath,
    BrowserDecodeRequired,
    /// The source file exists but its contents live in iCloud right now.
    ///
    /// Not a failure of the file or of Mine: the element simply cannot be drawn
    /// until the contents come back. Kept apart from every other kind so the
    /// interface can say so plainly. See SPEC_CLOUD_STORAGE.md Х6.
    ContentInCloud,
    /// The artifact is on disk and passes the readiness check, but its
    /// dimensions cannot be read out of it.
    ///
    /// Readiness looks at the first bytes only, so a truncated or corrupt file
    /// with an intact header counts as present. Without a kind of its own such
    /// a preview reported `ready` while carrying no geometry, and an element with
    /// no geometry silently falls back to a placeholder envelope — a defect
    /// that looks like a design decision. See SPEC_ELEMENT_MEDIA_GEOMETRY.md.
    UnreadableArtifact,
    Generation,
}

impl PreviewErrorKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::MissingSourceStamp => "missing_source_stamp",
            Self::MissingSource => "missing_source",
            Self::InvalidManifest => "invalid_manifest",
            Self::UnsafePreviewPath => "unsafe_preview_path",
            Self::BrowserDecodeRequired => "browser_decode_required",
            Self::ContentInCloud => "content_in_cloud",
            Self::UnreadableArtifact => "unreadable_artifact",
            Self::Generation => "generation",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PreviewFailure {
    pub slug: String,
    pub error_kind: PreviewErrorKind,
    pub retryable: bool,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct PreviewReconcileReport {
    pub checked: usize,
    pub ready: usize,
    pub regenerated: usize,
    pub changed_slugs: Vec<String>,
    pub failed: Vec<PreviewFailure>,
    pub cancelled: bool,
}

/// How far a full preview pass has come: elements whose preview this pass has
/// settled, out of every element it checks.
///
/// An element whose media is only in iCloud settles in the second pass, after its
/// download, so the count reaches `total` only when the last preview is built
/// (SPEC_ONBOARDING.md, О13).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PreviewPassProgress {
    pub processed: usize,
    pub total: usize,
}

#[derive(Debug, Clone)]
pub struct PreviewReconcileOutcome {
    pub slug: String,
    pub state: DerivedPreviewState,
    pub regenerated: bool,
    pub state_changed: bool,
    pub failure: Option<PreviewFailure>,
}

#[derive(Debug)]
struct PreviewRecord {
    manifest: Option<String>,
    state: String,
    source_stamp: Option<String>,
    frontmatter_type: FrontmatterType,
    element_kind: ElementKind,
    media_file: Option<String>,
    schema_version: i64,
}

pub fn reconcile_all_previews(
    conn: &Connection,
    vault: &VaultLayout,
) -> Result<PreviewReconcileReport> {
    reconcile_all_previews_while(conn, vault, &mut || true)
}

/// Reconcile the active vault while `should_continue` remains true. The
/// callback is checked between elements so switching vaults cancels obsolete
/// decode work without exposing partial files or stale UI events.
pub fn reconcile_all_previews_while(
    conn: &Connection,
    vault: &VaultLayout,
    should_continue: &mut dyn FnMut() -> bool,
) -> Result<PreviewReconcileReport> {
    reconcile_all_previews_with_progress(conn, vault, should_continue, &mut |_| {}, &mut |_| {})
}

/// Reconcile every element of the vault, reporting as it goes.
///
/// `on_batch` receives each finished batch, so its changed elements can be
/// published before the whole pass ends. `on_progress` receives `0 / total`
/// once the elements are counted, then the count after every element that settles;
/// the caller decides how often to pass it on. The count comes from the same
/// element list the pass walks: nothing is read twice to know the total.
pub fn reconcile_all_previews_with_progress(
    conn: &Connection,
    vault: &VaultLayout,
    should_continue: &mut dyn FnMut() -> bool,
    on_batch: &mut dyn FnMut(&PreviewReconcileReport),
    on_progress: &mut dyn FnMut(PreviewPassProgress),
) -> Result<PreviewReconcileReport> {
    index::backfill_missing_preview_manifest(conn)?;
    let mut stmt = conn.prepare(
        "SELECT slug
         FROM elements
         WHERE element_kind != 'channel'
         ORDER BY saved_at DESC",
    )?;
    let slugs = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);

    // One snapshot of the vault's file list serves every element of this call,
    // both passes included; resolving per element walked the whole vault for
    // each of them. A media file that appears while the pass runs is a
    // watcher event that reconciles the space and queues the elements showing
    // it for another preview pass, which reads them with a fresh snapshot.
    // iCloud keeps the names of files whose contents it holds, so fetching
    // them in the second pass does not change the list.
    let mut resolver = media_refs::MediaResolver::new(vault);

    let total = slugs.len();
    on_progress(PreviewPassProgress {
        processed: 0,
        total,
    });
    let mut processed = 0;
    let mut settle = || {
        processed += 1;
        on_progress(PreviewPassProgress { processed, total });
    };

    // Two passes (SPEC_CLOUD_STORAGE.md, Х1, Х6, Х16). The first never waits
    // for iCloud: an element whose media is only in the cloud is marked as such
    // at once, so the feed shows why it waits and the wait is counted. The
    // second fetches those files and builds their previews, as before.
    let mut report = PreviewReconcileReport::default();
    for batch in slugs.chunks(PREVIEW_RECONCILE_BATCH_SIZE) {
        let batch_report = reconcile_slugs(
            conn,
            &mut resolver,
            batch.iter().map(String::as_str),
            should_continue,
            CloudSources::Defer,
            &mut settle,
        )?;
        on_batch(&batch_report);
        merge_report(&mut report, batch_report);
        if report.cancelled {
            break;
        }
        std::thread::yield_now();
    }
    if !report.cancelled {
        let deferred = deferred_to_cloud(&report);
        forget_deferred(&mut report, &deferred);
        for batch in deferred.chunks(PREVIEW_RECONCILE_BATCH_SIZE) {
            let batch_report = reconcile_slugs(
                conn,
                &mut resolver,
                batch.iter().map(String::as_str),
                should_continue,
                CloudSources::Fetch,
                &mut settle,
            )?;
            on_batch(&batch_report);
            merge_report(&mut report, batch_report);
            if report.cancelled {
                break;
            }
        }
    }
    if !report.cancelled {
        cleanup_orphan_tile_previews(conn, vault)?;
    }
    Ok(report)
}

/// Whether a pass may wait for iCloud to deliver a source file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CloudSources {
    /// Mark the element as waiting for iCloud and move on.
    Defer,
    /// Read the file; the system downloads it first.
    Fetch,
}

/// Elements the first pass left waiting for iCloud.
fn deferred_to_cloud(report: &PreviewReconcileReport) -> Vec<String> {
    report
        .failed
        .iter()
        .filter(|failure| failure.error_kind == PreviewErrorKind::ContentInCloud)
        .map(|failure| failure.slug.clone())
        .collect()
}

/// The second pass reports these elements again; count each once.
fn forget_deferred(report: &mut PreviewReconcileReport, deferred: &[String]) {
    report
        .failed
        .retain(|failure| !deferred.contains(&failure.slug));
    report.checked -= deferred.len();
}

pub fn reconcile_preview_slugs<'a>(
    conn: &Connection,
    vault: &VaultLayout,
    slugs: impl IntoIterator<Item = &'a str>,
) -> Result<PreviewReconcileReport> {
    reconcile_preview_slugs_while(conn, vault, slugs, &mut || true)
}

pub fn reconcile_preview_slugs_while<'a>(
    conn: &Connection,
    vault: &VaultLayout,
    slugs: impl IntoIterator<Item = &'a str>,
    should_continue: &mut dyn FnMut() -> bool,
) -> Result<PreviewReconcileReport> {
    // One snapshot for the elements of this call; see
    // `reconcile_all_previews_with_progress` for why a snapshot is safe.
    let mut resolver = media_refs::MediaResolver::new(vault);
    reconcile_slugs(
        conn,
        &mut resolver,
        slugs,
        should_continue,
        CloudSources::Fetch,
        &mut || {},
    )
}

/// Reconcile `slugs` in order. `on_settled` runs once for every element whose
/// preview this call settles: built, ready, failed or gone. An element left
/// waiting for iCloud in a deferring pass is not settled yet; the pass that
/// fetches it settles it.
fn reconcile_slugs<'a>(
    conn: &Connection,
    resolver: &mut media_refs::MediaResolver<'_>,
    slugs: impl IntoIterator<Item = &'a str>,
    should_continue: &mut dyn FnMut() -> bool,
    cloud: CloudSources,
    on_settled: &mut dyn FnMut(),
) -> Result<PreviewReconcileReport> {
    let mut report = PreviewReconcileReport::default();
    let epoch = thumbnails::GeneratorEpoch::read(resolver.vault());
    for slug in slugs {
        if !should_continue() {
            report.cancelled = true;
            break;
        }
        let outcome = match reconcile_slug(conn, resolver, slug, cloud, epoch) {
            Ok(Some(outcome)) => outcome,
            Ok(None) => {
                on_settled();
                continue;
            }
            Err(error) => {
                report.checked += 1;
                report.failed.push(PreviewFailure {
                    slug: slug.to_string(),
                    error_kind: PreviewErrorKind::Generation,
                    retryable: true,
                    message: error.to_string(),
                });
                on_settled();
                continue;
            }
        };
        let waits_for_fetch = cloud == CloudSources::Defer
            && outcome
                .failure
                .as_ref()
                .is_some_and(|failure| failure.error_kind == PreviewErrorKind::ContentInCloud);
        if !waits_for_fetch {
            on_settled();
        }
        report.checked += 1;
        if outcome.state == DerivedPreviewState::Ready {
            report.ready += 1;
        }
        if outcome.regenerated {
            report.regenerated += 1;
        }
        if outcome.state_changed || outcome.regenerated {
            report.changed_slugs.push(outcome.slug.clone());
        }
        if let Some(failure) = outcome.failure {
            report.failed.push(failure);
        }
    }
    Ok(report)
}

pub fn reconcile_preview_for_slug(
    conn: &Connection,
    vault: &VaultLayout,
    slug: &str,
) -> Result<Option<PreviewReconcileOutcome>> {
    reconcile_slug(
        conn,
        &mut media_refs::MediaResolver::new(vault),
        slug,
        CloudSources::Fetch,
        thumbnails::GeneratorEpoch::read(vault),
    )
}

/// What [`refresh_written_element`] did to the pictures of an element.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WrittenElementPictures {
    /// A picture of the element or the state of its preview changed: whatever
    /// draws the element reads it again (`thumb:updated`).
    pub changed: bool,
    /// The element's thumbnail is its text placeholder.
    pub is_text: bool,
}

/// Make every picture of the element `slug` from the element as the index now
/// holds it, right after Mine wrote the element itself (SPEC_THUMBNAILS.md,
/// «Свои записи Mine»).
///
/// The watcher never hears of Mine's own writes (SPEC_EDITING.md, Л3.6, and
/// the paths a command suppresses), and the command projects the written
/// note with its source stamp (`reconcile::project_source_path`), so no
/// later pass finds anything to do: the pictures are made here or not at
/// all. The plan's artifacts, the feed's tiles and the primary preview with
/// its levels, are made anew when the stamp moved, as a pass over the space
/// would make them; the element's thumbnail follows, the text placeholder of a
/// element without pictures included; an element left with nothing to draw loses
/// the thumbnail it had.
///
/// `None` when the element is not in the index (a collection page, an element gone).
///
/// # Errors
///
/// When the index cannot be read or written, or holds a row that does not
/// read back.
pub fn refresh_written_element(
    conn: &Connection,
    vault: &VaultLayout,
    slug: &str,
) -> Result<Option<WrittenElementPictures>> {
    let Some(row) = index::get_element(conn, slug)? else {
        return Ok(None);
    };
    let element = row
        .to_domain_element()
        .with_context(|| format!("the index row of '{slug}' does not read back"))?;
    let plan = reconcile_preview_for_slug(conn, vault, slug)?;
    let mut changed = plan
        .as_ref()
        .is_some_and(|outcome| outcome.regenerated || outcome.state_changed);
    let thumb_path = vault.thumb_path(slug);
    if !thumbnails::element_has_renderable_source(&element) {
        if thumb_path.exists() {
            std::fs::remove_file(&thumb_path).with_context(|| {
                format!("the thumbnail of '{slug}', which has nothing to draw, stays")
            })?;
            thumbnails::remove_thumb_levels(vault, slug);
            changed = true;
        }
    } else if !thumbnails::is_thumb_fresh(&thumb_path, &vault.element_path(slug), &element, vault) {
        changed |= thumbnails::generate_for_element(&element, vault) != thumbnails::ThumbSource::None;
    } else {
        // SPEC_THUMBNAILS.md, «Уровни миниатюр».
        changed |= thumbnails::ensure_thumb_levels(vault, slug);
    }
    index::sync_thumb_metadata(conn, slug, &thumb_path, Some(vault.root()))?;
    Ok(Some(WrittenElementPictures {
        changed,
        is_text: thumbnails::preview_origin(&thumb_path)
            == Some(thumbnails::PreviewOrigin::TextPlaceholder),
    }))
}

fn reconcile_slug(
    conn: &Connection,
    resolver: &mut media_refs::MediaResolver<'_>,
    slug: &str,
    cloud: CloudSources,
    epoch: thumbnails::GeneratorEpoch,
) -> Result<Option<PreviewReconcileOutcome>> {
    let vault = resolver.vault();
    let Some(record) = load_preview_record(conn, slug)? else {
        return Ok(None);
    };
    let source_stamp = conn
        .query_row(
            "SELECT source_stamp FROM source_index_state WHERE slug = ?1",
            [slug],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    let Some(source_stamp) = source_stamp else {
        return mark_non_ready(
            conn,
            slug,
            &record,
            DerivedPreviewState::Stale,
            None,
            PreviewErrorKind::MissingSourceStamp,
            true,
            "source stamp is not indexed yet",
        )
        .map(Some);
    };
    if record.schema_version != index::PREVIEW_SCHEMA_VERSION {
        return mark_non_ready(
            conn,
            slug,
            &record,
            DerivedPreviewState::Stale,
            Some(&source_stamp),
            PreviewErrorKind::InvalidManifest,
            true,
            format!(
                "preview schema {} is stale; expected {}",
                record.schema_version,
                index::PREVIEW_SCHEMA_VERSION
            ),
        )
        .map(Some);
    }
    let Some(raw_manifest) = record.manifest.as_deref() else {
        return mark_non_ready(
            conn,
            slug,
            &record,
            DerivedPreviewState::Missing,
            Some(&source_stamp),
            PreviewErrorKind::InvalidManifest,
            true,
            "preview manifest is missing",
        )
        .map(Some);
    };
    let manifest = match serde_json::from_str::<FeedPreviewManifest>(raw_manifest) {
        Ok(manifest) => manifest,
        Err(error) => {
            return mark_non_ready(
                conn,
                slug,
                &record,
                DerivedPreviewState::Failed,
                Some(&source_stamp),
                PreviewErrorKind::InvalidManifest,
                false,
                format!("invalid preview manifest: {error}"),
            )
            .map(Some);
        }
    };
    if !manifest_matches_element_kind(
        record.frontmatter_type,
        record.element_kind,
        record.media_file.as_deref(),
        manifest.kind,
    ) {
        return mark_non_ready(
            conn,
            slug,
            &record,
            DerivedPreviewState::Failed,
            Some(&source_stamp),
            PreviewErrorKind::InvalidManifest,
            false,
            format!(
                "preview kind '{}' is incompatible with element kind '{}'",
                manifest.kind.as_str(),
                record.element_kind.as_str()
            ),
        )
        .map(Some);
    }
    let expected = match expected_preview_paths(vault, &manifest) {
        Ok(expected) => expected,
        Err(error) => {
            return mark_non_ready(
                conn,
                slug,
                &record,
                DerivedPreviewState::Failed,
                Some(&source_stamp),
                PreviewErrorKind::UnsafePreviewPath,
                false,
                error.to_string(),
            )
            .map(Some);
        }
    };
    if !index::preview_paths_are_of(&manifest, slug) {
        // The plan names pictures by another slug: a rename before 12.12.2026
        // left it so. It is carried to this slug with the files it names,
        // and the element is read again (SPEC_THUMBNAILS.md, П13).
        let moved = index::rekey_preview_paths(conn, slug)?;
        if moved.is_empty() {
            return Err(inputs_changed(slug));
        }
        for (from, to) in &moved {
            if !preview_belongs_to_another_element(conn, from)? {
                files::move_preview_file(vault, from, to);
            }
        }
        return reconcile_slug(conn, resolver, slug, cloud, epoch);
    }
    // A missing preview_source_stamp is a legacy baseline, not evidence that
    // source content changed. Existing valid derived files may be adopted and
    // stamped without decoding the entire vault again. Once a stamp exists, a
    // mismatch is a real dependency change and every affected artifact must be
    // regenerated.
    let source_changed = record
        .source_stamp
        .as_deref()
        .is_some_and(|stamp| stamp != source_stamp);
    let readiness = |path: &Path| thumbnails::preview_readiness(path, epoch);
    if !source_changed
        && expected
            .iter()
            .all(|path| readiness(path) == PreviewReadiness::Finished)
    {
        // Nothing to generate, but the artifacts are on disk and therefore
        // measurable. This is where previews written before the manifest
        // carried artifact geometry get their dimensions: they reach this
        // branch and no other, because their source has not changed since.
        return publish_ready(conn, vault, slug, &record, &source_stamp, false)
            .map(Some);
    }

    if expected.is_empty() {
        // No artifacts to measure (text previews); the shared path degrades to
        // a plain state write by construction.
        return publish_ready(conn, vault, slug, &record, &source_stamp, false)
            .map(Some);
    }

    let element = match read_source_element(vault, slug) {
        Ok(element) => element,
        Err(error) => {
            return mark_non_ready(
                conn,
                slug,
                &record,
                DerivedPreviewState::Failed,
                Some(&source_stamp),
                PreviewErrorKind::MissingSource,
                true,
                error.to_string(),
            )
            .map(Some);
        }
    };

    // Outdated artifacts of an unchanged source keep an element that was drawn
    // drawn while they are rebuilt (SPEC_THUMBNAILS.md, П8). They never make a
    // element drawn that was not: a placeholder written before the placeholder
    // record existed reads as an outdated picture, and the feed would paint
    // that text as the element's media.
    let keeps_drawn = !source_changed && record_was_drawn(&record);
    let all_drawable = |expected: &[PathBuf]| {
        expected.iter().all(|path| {
            matches!(
                readiness(path),
                PreviewReadiness::Finished | PreviewReadiness::Outdated
            )
        })
    };
    if keeps_drawn
        && all_drawable(&expected)
        && source_waiting_for_cloud(resolver, slug, &element, &manifest, false, epoch)?.is_some()
    {
        // An outdated preview does not make iCloud download its source: it
        // stays on screen and is rebuilt by a pass that finds the source local.
        return publish_ready(conn, vault, slug, &record, &source_stamp, false)
            .map(Some);
    }

    if cloud == CloudSources::Defer {
        if let Some((reference, path)) =
            source_waiting_for_cloud(resolver, slug, &element, &manifest, source_changed, epoch)?
        {
            // Asked for at once, side by side with every other element of the
            // pass, so the fetching pass that follows waits less, and so the
            // file comes down even when a read here may not bring it
            // (SPEC_CLOUD_STORAGE.md, Х24, «Отказ чтения»).
            crate::storage::icloud_downloads::request_downloads([path.as_path()]);
            record_cloud_wait(vault, slug);
            return mark_non_ready(
                conn,
                slug,
                &record,
                DerivedPreviewState::Failed,
                Some(&source_stamp),
                PreviewErrorKind::ContentInCloud,
                true,
                format!("media contents are in iCloud: {reference}"),
            )
            .map(Some);
        }
    }

    let mut regenerated = false;
    let mut generation_failure = None;
    let primary_disk_path = manifest
        .primary_preview_path
        .as_deref()
        .map(|path| preview_disk_path(vault, path))
        .transpose()?;
    if let Some(primary_path) = manifest.primary_preview_path.as_deref() {
        let primary = preview_disk_path(vault, primary_path)?;
        let primary_readiness = readiness(&primary);
        if source_changed || primary_readiness != PreviewReadiness::Finished {
            let source = if !source_changed && primary_readiness == PreviewReadiness::Outdated {
                // The outdated picture stays until a finished one replaces it.
                let upgrade = index::get_pending_thumb_upgrade_element(conn, slug)?.and_then(
                    |pending| resolve_upgrade_media_with(resolver, pending.upgrade_input()),
                );
                thumbnails::rebuild_outdated_with_resolver(&element, resolver, upgrade.as_ref())
            } else {
                thumbnails::generate_for_element_with_resolver(&element, resolver)
            };
            regenerated |= matches!(
                source,
                thumbnails::ThumbSource::Image | thumbnails::ThumbSource::Video
            );
            if readiness(&primary) != PreviewReadiness::Finished {
                // Distinguish "the file is not there" from "we cannot decode
                // it here". Reporting a missing file as a decoding problem sent
                // the reader looking for a format issue that does not exist.
                // See SPEC_VAULT_LIFECYCLE.md П23.
                generation_failure = Some(match primary_source_state(resolver, &element) {
                    PrimarySourceState::Missing(reference) => (
                        PreviewErrorKind::MissingSource,
                        format!("media file is missing from the vault: {reference}"),
                    ),
                    PrimarySourceState::InCloud(reference, _) => {
                        record_cloud_wait(vault, slug);
                        (
                            PreviewErrorKind::ContentInCloud,
                            format!("media contents are in iCloud: {reference}"),
                        )
                    }
                    PrimarySourceState::Present => (
                        PreviewErrorKind::BrowserDecodeRequired,
                        "primary preview requires browser decoding".to_string(),
                    ),
                });
            }
        }
    }

    for (tile_index, tile) in manifest.tiles.iter().enumerate() {
        let Some(preview_path) = tile.preview_path.as_deref() else {
            generation_failure.get_or_insert((
                PreviewErrorKind::InvalidManifest,
                format!("tile '{}' has no derived preview path", tile.source_path),
            ));
            continue;
        };
        let destination = preview_disk_path(vault, preview_path)?;
        let tile_readiness = readiness(&destination);
        if !source_changed && tile_readiness == PreviewReadiness::Finished {
            continue;
        }
        let can_copy_primary = tile_index == 0
            && !source_changed
            && manifest.kind != FeedPreviewKind::Composite
            && generation_failure.is_none()
            && primary_disk_path
                .as_deref()
                .is_some_and(|primary| readiness(primary) == PreviewReadiness::Finished);
        if can_copy_primary {
            let primary = primary_disk_path
                .as_deref()
                .expect("ready primary path was checked above");
            match std::fs::read(primary)
                .with_context(|| format!("failed to read primary preview: {}", primary.display()))
                .and_then(|bytes| thumbnails::write_preview_bytes(&destination, &bytes))
            {
                Ok(()) => {
                    regenerated = true;
                    continue;
                }
                Err(error) => {
                    log::warn!(
                        "failed to materialize first preview tile for {slug}, falling back to source decode: {error:#}"
                    );
                }
            }
        }
        let Some(source) = resolver.resolve_indexed_media(slug, &tile.source_path) else {
            generation_failure.get_or_insert((
                PreviewErrorKind::MissingSource,
                format!("preview source is missing: {}", tile.source_path),
            ));
            continue;
        };
        let tile_kind = if is_video_media(&tile.source_path) {
            PreviewMediaKind::Video
        } else {
            PreviewMediaKind::Image
        };
        if !source_changed
            && tile_readiness == PreviewReadiness::Outdated
            && thumbnails::browser_rebuilds(&source, tile_kind)
        {
            // The browser queue rebuilds this tile; the outdated one stays
            // drawn until then (П8).
            generation_failure.get_or_insert((
                PreviewErrorKind::BrowserDecodeRequired,
                format!("outdated preview waits for the browser: {}", tile.source_path),
            ));
            continue;
        }
        let generated = if is_video_media(&tile.source_path) {
            thumbnails::generate_video_thumbnail(
                &source,
                &destination,
                thumbnails::DEFAULT_MAX_SIZE,
            )
        } else if is_image_media(&tile.source_path) && thumbnails::is_rust_decodable(&source) {
            thumbnails::generate_thumbnail(&source, &destination, thumbnails::DEFAULT_MAX_SIZE)
        } else if crate::storage::cloud_files::is_content_offloaded(&source) {
            // Its head could not be read: the contents are in iCloud, and
            // what format they are says nothing yet.
            generation_failure.get_or_insert(tile_in_cloud(vault, slug, &tile.source_path));
            continue;
        } else {
            generation_failure.get_or_insert((
                PreviewErrorKind::BrowserDecodeRequired,
                format!(
                    "preview source requires browser decoding: {}",
                    tile.source_path
                ),
            ));
            continue;
        };
        match generated {
            Ok(_) => regenerated = true,
            Err(_) if crate::storage::cloud_files::is_content_offloaded(&source) => {
                generation_failure.get_or_insert(tile_in_cloud(vault, slug, &tile.source_path));
            }
            Err(error) => {
                generation_failure.get_or_insert((
                    PreviewErrorKind::Generation,
                    format!("failed to generate '{}': {error:#}", tile.source_path),
                ));
            }
        }
    }

    let all_ready = expected
        .iter()
        .all(|path| readiness(path) == PreviewReadiness::Finished);
    if all_ready && (!source_changed || generation_failure.is_none()) {
        return publish_ready(conn, vault, slug, &record, &source_stamp, regenerated)
            .map(Some);
    }
    if keeps_drawn && all_drawable(&expected) {
        // Some artifacts are still outdated, waiting for the browser or for a
        // decode that failed; the element goes on showing them.
        return publish_ready(conn, vault, slug, &record, &source_stamp, regenerated)
            .map(Some);
    }

    let (kind, message) = generation_failure.unwrap_or((
        PreviewErrorKind::Generation,
        "one or more derived previews are missing".to_string(),
    ));
    mark_non_ready(
        conn,
        slug,
        &record,
        DerivedPreviewState::Failed,
        Some(&source_stamp),
        kind,
        true,
        message,
    )
    .map(|mut outcome| {
        outcome.regenerated = regenerated;
        Some(outcome)
    })
}

/// The failure of a tile whose source a fetching pass could not read because
/// its contents are still in iCloud: iCloud refused the read (`EDEADLK`) or
/// has not delivered the file. The element waits as `content_in_cloud`, with the
/// wait counted (Х16), not as a file that cannot be decoded
/// (SPEC_CLOUD_STORAGE.md, «Отказ чтения»).
fn tile_in_cloud(vault: &VaultLayout, slug: &str, source: &str) -> (PreviewErrorKind, String) {
    record_cloud_wait(vault, slug);
    (
        PreviewErrorKind::ContentInCloud,
        format!("media contents are in iCloud: {source}"),
    )
}

/// Whether the preview file `path`, as a plan names it, is the picture of an
/// element the index holds: `<slug>.jpg` or `<slug>.preview-N.jpg`. Such a file
/// stays where it is when another element's plan is carried off it.
fn preview_belongs_to_another_element(conn: &Connection, path: &str) -> Result<bool> {
    let Some(stem) = path.strip_suffix(".jpg") else {
        return Ok(false);
    };
    let slug = match stem.rsplit_once(".preview-") {
        Some((slug, ordinal)) if ordinal.parse::<usize>().is_ok() => slug,
        _ => stem,
    };
    Ok(conn
        .query_row("SELECT 1 FROM elements WHERE slug = ?1", [slug], |_| Ok(()))
        .optional()?
        .is_some())
}

/// Whether the feed draws this row's preview: the same rule as
/// `element_queries::grid_row_columns_sql`, `ready`, or `stale` with the stamp of
/// an artifact already on disk.
fn record_was_drawn(record: &PreviewRecord) -> bool {
    record.state == DerivedPreviewState::Ready.as_str()
        || (record.state == DerivedPreviewState::Stale.as_str() && record.source_stamp.is_some())
}

fn load_preview_record(conn: &Connection, slug: &str) -> Result<Option<PreviewRecord>> {
    conn.query_row(
        "SELECT preview_manifest, preview_state, preview_source_stamp, frontmatter_type, element_kind, media_file, preview_schema_version
         FROM elements WHERE slug = ?1",
        [slug],
        |row| {
            Ok(PreviewRecord {
                manifest: row.get(0)?,
                state: row.get(1)?,
                source_stamp: row.get(2)?,
                frontmatter_type: index::parse_frontmatter_type_row(row, 3)?,
                element_kind: index::parse_element_kind_row(row, 4)?,
                media_file: row.get(5)?,
                schema_version: row.get(6)?,
            })
        },
    )
    .optional()
    .map_err(Into::into)
}

fn manifest_matches_element_kind(
    frontmatter_type: FrontmatterType,
    element_kind: ElementKind,
    media_file: Option<&str>,
    preview_kind: FeedPreviewKind,
) -> bool {
    match element_kind {
        ElementKind::Media => {
            let visual_media = matches!(frontmatter_type, FrontmatterType::Image | FrontmatterType::Video)
                || media_file
                    .is_some_and(|source| is_image_media(source) || is_video_media(source));
            preview_kind != FeedPreviewKind::Text || !visual_media
        }
        ElementKind::Article => true,
        ElementKind::Link => matches!(preview_kind, FeedPreviewKind::Text | FeedPreviewKind::Image),
        ElementKind::Channel => preview_kind == FeedPreviewKind::Text,
    }
}

/// Run `publish`, the last step of a pass over the element `slug`, on the
/// manifest the index holds now (SPEC_STORAGE.md, «Публикация сверяет план,
/// а не байты манифеста»).
///
/// A pass reads the element's plan in `record`, makes its pictures, which takes
/// as long as decoding takes, and only then publishes. Meanwhile whoever
/// rewrote the element's thumbnail stamps its size into the same manifest on
/// another thread (`index::sync_thumb_metadata`: the watcher's preview queue,
/// the thumbnail sweep, `save_thumb`). A size is no input of the pass:
/// `publish` gets the manifest as stored, sizes stamped meanwhile included,
/// and is refused only when that manifest no longer names the pictures the
/// pass read. Until 15.11.2026 the manifest was compared byte for byte with
/// the one read before the pictures were made, so the stamp of the watcher's
/// thumbnail refused the publish of the pass the same event had queued.
///
/// The read of the stored manifest, its comparison and the writes of
/// `publish` are one write transaction of the index: no other writer comes
/// between them.
fn publish_on_stored_manifest<T>(
    conn: &Connection,
    slug: &str,
    record: &PreviewRecord,
    publish: impl FnOnce(Option<&str>) -> Result<T>,
) -> Result<T> {
    #[cfg(test)]
    publish_hooks::run(slug);
    in_write_transaction(conn, || {
        let stored = stored_manifest_of_read_plan(conn, slug, record)?;
        publish(stored.as_deref())
    })
}

/// Run `work` as one write transaction of the index. `BEGIN IMMEDIATE` takes
/// the index's write lock before the first read, so what `work` reads is what
/// it writes over; a failed `work` leaves nothing written. Inside a
/// transaction the caller opened, `work` is a part of that transaction.
fn in_write_transaction<T>(conn: &Connection, work: impl FnOnce() -> Result<T>) -> Result<T> {
    if !conn.is_autocommit() {
        return work();
    }
    let transaction =
        rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
            .context("failed to begin the publish of a preview")?;
    let value = work()?;
    transaction
        .commit()
        .context("failed to commit the publish of a preview")?;
    Ok(value)
}

/// The manifest of the element `slug` as the index holds it now, when it names
/// the same pictures as the manifest the pass read in `record`
/// (`index::picture_plans_differ`): the same bytes, or the same plan with
/// other sizes measured into it.
///
/// # Errors
///
/// When the element left the index, or its manifest names other pictures now:
/// what the pass made is not what the index asks for any more.
fn stored_manifest_of_read_plan(
    conn: &Connection,
    slug: &str,
    record: &PreviewRecord,
) -> Result<Option<String>> {
    let stored = conn
        .query_row(
            "SELECT preview_manifest FROM elements WHERE slug = ?1",
            [slug],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?;
    let Some(stored) = stored else {
        anyhow::bail!("preview owner disappeared while publishing: {slug}");
    };
    let read = record.manifest.as_deref();
    let same_pictures = stored.as_deref() == read
        || (stored
            .as_deref()
            .is_some_and(|raw| serde_json::from_str::<FeedPreviewManifest>(raw).is_ok())
            && !index::picture_plans_differ(read, stored.as_deref()));
    if !same_pictures {
        return Err(inputs_changed(slug));
    }
    Ok(stored)
}

/// The refusal of a publish whose inputs moved since the pass read them: the
/// plan or the source stamp. The pass that the change queued publishes.
fn inputs_changed(slug: &str) -> anyhow::Error {
    anyhow::anyhow!("preview inputs changed while publishing: {slug}")
}

/// What a pass publishes of an element whose preview is not ready.
struct NonReady<'a> {
    state: DerivedPreviewState,
    source_stamp: Option<&'a str>,
    error_kind: PreviewErrorKind,
    retryable: bool,
    message: String,
}

#[allow(clippy::too_many_arguments)]
fn mark_non_ready(
    conn: &Connection,
    slug: &str,
    record: &PreviewRecord,
    state: DerivedPreviewState,
    source_stamp: Option<&str>,
    error_kind: PreviewErrorKind,
    retryable: bool,
    message: impl Into<String>,
) -> Result<PreviewReconcileOutcome> {
    let non_ready = NonReady {
        state,
        source_stamp,
        error_kind,
        retryable,
        message: message.into(),
    };
    publish_on_stored_manifest(conn, slug, record, |stored| {
        write_non_ready(conn, slug, record, stored, non_ready)
    })
}

/// Write `non_ready` as the state of the element `slug`, whose stored manifest
/// is `stored`: the body of a publish (`publish_on_stored_manifest`).
fn write_non_ready(
    conn: &Connection,
    slug: &str,
    record: &PreviewRecord,
    stored: Option<&str>,
    non_ready: NonReady<'_>,
) -> Result<PreviewReconcileOutcome> {
    let NonReady {
        state,
        source_stamp,
        error_kind,
        retryable,
        message,
    } = non_ready;
    let changed = update_preview_state(
        conn,
        slug,
        state,
        source_stamp,
        Some(error_kind.as_str()),
        stored,
    )?;
    Ok(PreviewReconcileOutcome {
        slug: slug.to_string(),
        state,
        regenerated: false,
        state_changed: changed || record.state != state.as_str(),
        failure: Some(PreviewFailure {
            slug: slug.to_string(),
            error_kind,
            retryable,
            message,
        }),
    })
}

fn update_preview_state(
    conn: &Connection,
    slug: &str,
    state: DerivedPreviewState,
    source_stamp: Option<&str>,
    error_kind: Option<&str>,
    expected_manifest: Option<&str>,
) -> Result<bool> {
    let changed = conn.execute(
        "UPDATE elements
         SET preview_state = ?2,
             preview_source_stamp = ?3,
             preview_error_kind = ?4
         WHERE slug = ?1
           AND preview_manifest IS ?5
           AND (?3 IS NULL OR EXISTS (
             SELECT 1 FROM source_index_state source
             WHERE source.slug = elements.slug AND source.source_stamp = ?3
           ))
           AND (preview_state IS NOT ?2
             OR preview_source_stamp IS NOT ?3
             OR preview_error_kind IS NOT ?4)",
        params![
            slug,
            state.as_str(),
            source_stamp,
            error_kind,
            expected_manifest
        ],
    )?;
    if changed > 0 {
        return Ok(true);
    }

    let current = conn
        .query_row(
            "SELECT b.preview_state, b.preview_source_stamp, b.preview_error_kind,
                    b.preview_manifest, source.source_stamp
             FROM elements b
             LEFT JOIN source_index_state source ON source.slug = b.slug
             WHERE b.slug = ?1",
            [slug],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((current_state, current_preview_stamp, current_error, manifest, indexed_stamp)) =
        current
    else {
        anyhow::bail!("preview owner disappeared while publishing: {slug}");
    };
    if current_state == state.as_str()
        && current_preview_stamp.as_deref() == source_stamp
        && current_error.as_deref() == error_kind
        && manifest.as_deref() == expected_manifest
        && (source_stamp.is_none() || indexed_stamp.as_deref() == source_stamp)
    {
        return Ok(false);
    }
    Err(inputs_changed(slug))
}

fn expected_preview_paths(
    vault: &VaultLayout,
    manifest: &FeedPreviewManifest,
) -> Result<Vec<PathBuf>> {
    let mut paths = BTreeSet::new();
    if let Some(path) = manifest.primary_preview_path.as_deref() {
        paths.insert(preview_disk_path(vault, path)?);
    }
    for tile in &manifest.tiles {
        let path = tile
            .preview_path
            .as_deref()
            .ok_or_else(|| anyhow::anyhow!("tile '{}' has no preview_path", tile.source_path))?;
        paths.insert(preview_disk_path(vault, path)?);
    }
    Ok(paths.into_iter().collect())
}

fn preview_disk_path(vault: &VaultLayout, relative: &str) -> Result<PathBuf> {
    let path = Path::new(relative);
    anyhow::ensure!(
        !path.is_absolute(),
        "preview path must be relative: {relative}"
    );
    anyhow::ensure!(
        path.components()
            .all(|component| matches!(component, Component::Normal(_))),
        "preview path contains unsafe components: {relative}"
    );
    Ok(vault.thumbs_dir().join(path))
}

/// The standing record behind the Keep Downloaded recommendation (Х16): one
/// wait per element per session. Best effort: failing to count must not fail
/// the reconcile.
fn record_cloud_wait(vault: &VaultLayout, slug: &str) {
    if let Err(error) = crate::storage::cloud_waits::record_wait(vault.derived_root(), slug) {
        log::warn!("failed to record a cloud wait for {slug}: {error:#}");
    }
}

/// A source this pass would have to read whose contents are only in iCloud:
/// the element's own media, or a tile source, among the previews that still
/// need building. Checked by allocation, never by reading (Х3).
fn source_waiting_for_cloud(
    resolver: &mut media_refs::MediaResolver<'_>,
    slug: &str,
    element: &ElementFile,
    manifest: &FeedPreviewManifest,
    source_changed: bool,
    epoch: thumbnails::GeneratorEpoch,
) -> Result<Option<(String, PathBuf)>> {
    let needs = |resolver: &mut media_refs::MediaResolver<'_>, relative: &str| -> Result<bool> {
        let path = preview_disk_path(resolver.vault(), relative)?;
        Ok(source_changed || !thumbnails::is_finished_picture(&path, epoch))
    };
    if let Some(primary) = manifest.primary_preview_path.as_deref() {
        if needs(resolver, primary)? {
            if let PrimarySourceState::InCloud(reference, path) = primary_source_state(resolver, element) {
                return Ok(Some((reference, path)));
            }
        }
    }
    for tile in &manifest.tiles {
        let Some(preview) = tile.preview_path.as_deref() else {
            continue;
        };
        if !needs(resolver, preview)? {
            continue;
        }
        if let Some(source) = resolver.resolve_indexed_media(slug, &tile.source_path) {
            if crate::storage::cloud_files::is_content_offloaded(&source) {
                return Ok(Some((tile.source_path.clone(), source)));
            }
        }
    }
    Ok(None)
}

enum PrimarySourceState {
    /// No owned media, or the file is on disk with contents available.
    Present,
    /// The file is not in the vault at all.
    Missing(String),
    /// The file exists, but iCloud is holding its contents.
    InCloud(String, PathBuf),
}

/// Why an element's own media could not be turned into a preview.
///
/// Three outcomes that used to be reported as one: a deleted file, contents
/// parked in iCloud, and a format this build cannot decode all sent the reader
/// looking for the wrong problem.
///
/// The element's own media is its primary media file, named by the `file`
/// property or by the only embed of its text (SPEC_NOTE_BODY_CONTENT.md,
/// МТ2.1). The primary preview of an element without one is made from its
/// poster or from the media of its body (a post, an article): media of
/// either kind in iCloud is `InCloud` too. Until 17.11.2026 only the media
/// file was asked, and a post whose video iCloud held was reported as a
/// picture the browser must decode, without the `In iCloud` mark.
fn primary_source_state(
    resolver: &mut media_refs::MediaResolver<'_>,
    element: &ElementFile,
) -> PrimarySourceState {
    if let Some((primary, path)) = crate::storage::primary_media::resolve_of(resolver, element) {
        let Some(path) = path else {
            return PrimarySourceState::Missing(primary.reference);
        };
        if crate::storage::cloud_files::is_content_offloaded(&path) {
            return PrimarySourceState::InCloud(primary.reference, path);
        }
        return PrimarySourceState::Present;
    }
    match preview_plan::first_preview_source_in_cloud(element, resolver) {
        Some((reference, path)) => PrimarySourceState::InCloud(reference, path),
        None => PrimarySourceState::Present,
    }
}

/// Persist a manifest that now carries artifact geometry.
///
/// Guarded by the manifest it replaces, so a concurrent writer that changed the
/// plan wins and this pass leaves the row alone.
/// Measure every existing preview artifact and publish the result, returning
/// the manifest that is now current for this element.
///
/// The returned value is what the caller must pass to `update_preview_state`,
/// which takes the manifest as an optimistic-locking condition rather than a
/// value: publishing a rewritten manifest through it would look like a stale
/// worker and be rejected. If another writer changed the manifest first, this
/// pass keeps the old one and the next reconcile stamps it.
/// The one way an element becomes `ready`.
///
/// Reconciliation reaches "everything this element needs exists" from three
/// places — the fast path, the no-artifacts path, and the path after
/// generation — and every one of them must do the same four things: measure
/// the artifacts, refuse an element whose artifacts cannot be measured, write the
/// state, and report the outcome. While these lived as three near-copies they
/// agreed by discipline, and the unmeasured-manifest defect was exactly the
/// discipline slipping: one copy measured, another did not. A copy cannot
/// drift from itself.
fn publish_ready(
    conn: &Connection,
    vault: &VaultLayout,
    slug: &str,
    record: &PreviewRecord,
    source_stamp: &str,
    regenerated: bool,
) -> Result<PreviewReconcileOutcome> {
    publish_on_stored_manifest(conn, slug, record, |stored| {
        let stamp = stamp_stored_dimensions(conn, vault, slug, stored)?;
        if stamp.unmeasurable {
            return write_non_ready(
                conn,
                slug,
                record,
                Some(&stamp.manifest),
                NonReady {
                    state: DerivedPreviewState::Failed,
                    source_stamp: Some(source_stamp),
                    error_kind: PreviewErrorKind::UnreadableArtifact,
                    retryable: true,
                    message: "preview artifact exists but its dimensions cannot be read"
                        .to_string(),
                },
            )
            .map(|mut outcome| {
                outcome.regenerated = regenerated;
                outcome
            });
        }
        let changed = update_preview_state(
            conn,
            slug,
            DerivedPreviewState::Ready,
            Some(source_stamp),
            None,
            Some(&stamp.manifest),
        )?;
        Ok(PreviewReconcileOutcome {
            slug: slug.to_string(),
            state: DerivedPreviewState::Ready,
            regenerated,
            state_changed: changed,
            failure: None,
        })
    })
}

struct StampOutcome {
    /// The manifest now stored for this element.
    manifest: String,
    /// An artifact exists but could not be measured, so this element's geometry
    /// stays unknown however many times the sweep runs.
    unmeasurable: bool,
}

/// Measure the artifacts of the element `slug` into its manifest `stored`, the
/// one the index holds now: a part of a publish
/// (`publish_on_stored_manifest`), under its write transaction.
fn stamp_stored_dimensions(
    conn: &Connection,
    vault: &VaultLayout,
    slug: &str,
    stored: Option<&str>,
) -> Result<StampOutcome> {
    let stored =
        stored.with_context(|| format!("the preview manifest of '{slug}' left the index"))?;
    let manifest = serde_json::from_str::<FeedPreviewManifest>(stored)
        .with_context(|| format!("the stored preview manifest of '{slug}' does not read back"))?;
    // Every publish measures, even a manifest that already carries geometry:
    // an artifact is rewritten in place by this pass and by the thumbnail
    // sweep alike, and a size kept from the file it replaced shaped a 16:9
    // video as a square (SPEC_ELEMENT_MEDIA_GEOMETRY.md). Measuring reads each
    // artifact's header only, about 20 µs warm.
    let Some(stamped) = stamp_preview_dimensions(vault, &manifest)? else {
        // Nothing changed. Where geometry is still missing, every artifact
        // was opened and none gave up its size: the files are present but
        // unusable. Reporting `ready` there is what turned a broken artifact
        // into an element that merely looked oddly shaped.
        return Ok(StampOutcome {
            manifest: stored.to_string(),
            unmeasurable: manifest_needs_dimensions(&manifest),
        });
    };

    let unmeasurable = serde_json::from_str::<FeedPreviewManifest>(&stamped)
        .map(|parsed| manifest_needs_dimensions(&parsed))
        .unwrap_or(false);
    if !store_stamped_manifest(conn, slug, Some(stored), &stamped)? {
        return Err(inputs_changed(slug));
    }
    Ok(StampOutcome {
        manifest: stamped,
        unmeasurable,
    })
}

/// Whether any artifact this manifest describes is still unmeasured.
fn manifest_needs_dimensions(manifest: &FeedPreviewManifest) -> bool {
    if manifest.primary_preview_path.is_some() && manifest.preview_dimensions().is_none() {
        return true;
    }
    manifest
        .tiles
        .iter()
        .any(|tile| tile.preview_path.is_some() && tile.preview_dimensions().is_none())
}

fn store_stamped_manifest(
    conn: &Connection,
    slug: &str,
    expected_manifest: Option<&str>,
    stamped_manifest: &str,
) -> Result<bool> {
    let changed = conn.execute(
        "UPDATE elements
         SET preview_manifest = ?3
         WHERE slug = ?1 AND preview_manifest IS ?2",
        params![slug, expected_manifest, stamped_manifest],
    )?;
    Ok(changed > 0)
}

/// Record the geometry of every existing preview artifact in the manifest.
///
/// The feed lays elements out from the artifact it paints, so the artifact's own
/// size is the authority; see `SPEC_ELEMENT_MEDIA_GEOMETRY.md`. Returns the
/// re-serialized manifest when anything changed, and `None` when it already
/// matched — so an unchanged manifest is not rewritten on every reconcile.
fn stamp_preview_dimensions(
    vault: &VaultLayout,
    manifest: &FeedPreviewManifest,
) -> Result<Option<String>> {
    let mut stamped = manifest.clone();
    let mut changed = false;

    if let Some(primary) = stamped.primary_preview_path.as_deref() {
        let path = preview_disk_path(vault, primary)?;
        if let Some(dims) = media_dimensions::extract_preview_dimensions(&path) {
            if stamped.preview_width != Some(dims.width)
                || stamped.preview_height != Some(dims.height)
            {
                stamped.preview_width = Some(dims.width);
                stamped.preview_height = Some(dims.height);
                changed = true;
            }
        }
    }

    for tile in &mut stamped.tiles {
        let Some(preview_path) = tile.preview_path.as_deref() else {
            continue;
        };
        let path = preview_disk_path(vault, preview_path)?;
        let Some(dims) = media_dimensions::extract_preview_dimensions(&path) else {
            continue;
        };
        if tile.preview_width != Some(dims.width) || tile.preview_height != Some(dims.height) {
            tile.preview_width = Some(dims.width);
            tile.preview_height = Some(dims.height);
            changed = true;
        }
    }

    if !changed {
        return Ok(None);
    }
    serde_json::to_string(&stamped)
        .map(Some)
        .context("failed to serialize preview manifest with artifact dimensions")
}

fn read_source_element(vault: &VaultLayout, slug: &str) -> Result<ElementFile> {
    let path = vault.element_path(slug);
    let (read_slug, content) = files::read_element_file(vault, &path)
        .with_context(|| format!("failed to read preview source: {}", path.display()))?;
    parse_markdown_document(&read_slug, &content, file_saved_at(&path))
        .map(|parsed| parsed.element)
        .map_err(|error| anyhow::anyhow!("failed to parse preview source: {error}"))
}

fn file_saved_at(path: &Path) -> DateTime {
    let time = std::fs::metadata(path)
        .ok()
        .and_then(|metadata| metadata.created().ok().or_else(|| metadata.modified().ok()))
        .unwrap_or_else(std::time::SystemTime::now);
    DateTime::new(&crate::util::system_time_to_iso8601(time))
        .unwrap_or_else(|_| DateTime::new("1970-01-01T00:00:00Z").unwrap())
}

fn cleanup_orphan_tile_previews(conn: &Connection, vault: &VaultLayout) -> Result<()> {
    // Orphans are judged against the index, which only reflects the space
    // while its folder is there (SPEC_VAULT_LIFECYCLE.md, П29).
    crate::storage::root_guard::ensure_root_present(vault)?;
    let mut expected = BTreeSet::new();
    let mut stmt =
        conn.prepare("SELECT preview_manifest FROM elements WHERE preview_manifest IS NOT NULL")?;
    for raw in stmt.query_map([], |row| row.get::<_, String>(0))? {
        let Ok(manifest) = serde_json::from_str::<FeedPreviewManifest>(&raw?) else {
            continue;
        };
        for tile in manifest.tiles {
            if let Some(path) = tile.preview_path {
                if let Ok(path) = preview_disk_path(vault, &path) {
                    expected.insert(path);
                }
            }
        }
    }
    drop(stmt);
    remove_orphan_tiles_in_dir(&vault.thumbs_dir(), &expected)?;
    Ok(())
}

fn remove_orphan_tiles_in_dir(dir: &Path, expected: &BTreeSet<PathBuf>) -> Result<()> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(());
    };
    for entry in entries {
        let path = entry?.path();
        if path.is_dir() {
            remove_orphan_tiles_in_dir(&path, expected)?;
            continue;
        }
        let is_tile = path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.contains(".preview-") && name.ends_with(".jpg"));
        if is_tile && !expected.contains(&path) {
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(())
}

fn merge_report(target: &mut PreviewReconcileReport, source: PreviewReconcileReport) {
    target.checked += source.checked;
    target.ready += source.ready;
    target.regenerated += source.regenerated;
    target.changed_slugs.extend(source.changed_slugs);
    target.failed.extend(source.failed);
    target.cancelled |= source.cancelled;
}

/// A step a test puts between the pictures a pass made and their publish:
/// the place where another writer of the manifest lands in the application
/// (SPEC_STORAGE.md, «Публикация сверяет план, а не байты манифеста»). The
/// step belongs to the thread that set it, the thread of the pass under
/// test, and runs once.
#[cfg(test)]
pub(crate) mod publish_hooks {
    use std::cell::RefCell;

    type Step = Box<dyn FnOnce(&str)>;

    thread_local! {
        static BEFORE_NEXT_PUBLISH: RefCell<Option<Step>> = const { RefCell::new(None) };
    }

    /// Run `step` with the element's slug right before the next publish of a
    /// pass on this thread.
    pub(crate) fn before_next_publish(step: impl FnOnce(&str) + 'static) {
        BEFORE_NEXT_PUBLISH.with(|slot| *slot.borrow_mut() = Some(Box::new(step)));
    }

    pub(super) fn run(slug: &str) {
        // Taken out first: the step may run a publish of its own.
        let step = BEFORE_NEXT_PUBLISH.with(|slot| slot.borrow_mut().take());
        if let Some(step) = step {
            step(slug);
        }
    }
}

/// Pictures of one colour and what the feed draws of an element, for the tests
/// of the commands that write elements (SPEC_THUMBNAILS.md, «Свои записи Mine»).
#[cfg(test)]
pub(crate) mod fixtures {
    use std::path::Path;

    use rusqlite::Connection;

    use crate::domain::vault::VaultLayout;
    use crate::storage::element_queries;
    use crate::storage::index::FeedPreviewManifest;

    /// The colours the fixtures paint, told apart by their strongest channel.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum Colour {
        Red,
        Green,
        Blue,
    }

    impl Colour {
        fn rgb(self) -> [u8; 3] {
            match self {
                Self::Red => [220, 20, 20],
                Self::Green => [20, 200, 20],
                Self::Blue => [20, 20, 220],
            }
        }
    }

    /// Write a JPEG of one colour at `path`.
    pub(crate) fn picture(path: &Path, colour: Colour) {
        std::fs::create_dir_all(path.parent().expect("a picture lies in a folder"))
            .expect("the folder of a picture is made");
        image::RgbImage::from_pixel(96, 64, image::Rgb(colour.rgb()))
            .save(path)
            .expect("a picture of one colour is written");
    }

    /// The colour in the middle of the picture at `path`.
    pub(crate) fn colour_of(path: &Path) -> Colour {
        let picture = image::open(path)
            .unwrap_or_else(|error| panic!("{} does not open: {error}", path.display()))
            .to_rgb8();
        let [red, green, blue] = picture
            .get_pixel(picture.width() / 2, picture.height() / 2)
            .0;
        if red > green && red > blue {
            Colour::Red
        } else if green > blue {
            Colour::Green
        } else {
            Colour::Blue
        }
    }

    /// The tiles the feed draws for the element `slug`, as the feed reads its
    /// row: each tile's source and the colour of the picture it paints.
    /// Empty when the feed draws no plan for the element.
    pub(crate) fn drawn_tiles(
        conn: &Connection,
        vault: &VaultLayout,
        slug: &str,
    ) -> Vec<(String, Colour)> {
        let rows = element_queries::grid_rows_by_slug(conn, &[slug.to_string()])
            .expect("the feed reads the element's row");
        let Some(raw) = rows.first().and_then(|row| row.preview_manifest.as_deref()) else {
            return Vec::new();
        };
        let manifest: FeedPreviewManifest =
            serde_json::from_str(raw).expect("the drawn manifest reads back");
        manifest
            .tiles
            .iter()
            .map(|tile| {
                let preview = tile
                    .preview_path
                    .as_deref()
                    .expect("every drawn tile names its derived picture");
                (
                    tile.source_path.clone(),
                    colour_of(&vault.thumbs_dir().join(preview)),
                )
            })
            .collect()
    }

    /// The preview state of the element `slug` in the index.
    pub(crate) fn preview_state(conn: &Connection, slug: &str) -> String {
        conn.query_row(
            "SELECT preview_state FROM elements WHERE slug = ?1",
            [slug],
            |row| row.get(0),
        )
        .expect("the element has a row")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::{FrontmatterType, Frontmatter};
    use crate::storage::index::FeedPreviewKind;
    use crate::storage::{db, index, reconcile};

    fn setup() -> (tempfile::TempDir, VaultLayout, Connection) {
        let source = tempfile::tempdir().unwrap();
        let derived = source.path().join(".local-derived");
        let vault = VaultLayout::with_derived_root(source.path().to_path_buf(), derived);
        std::fs::create_dir_all(vault.thumbs_dir()).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        (source, vault, conn)
    }

    fn image_element(slug: &str, file: &str) -> ElementFile {
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::Image,
                title: None,
                description: None,
                url: None,
                file: Some(file.to_string()),
                thumbnail: None,
                video_covers: Vec::new(),
                tags: Vec::new(),
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new("2026-07-10T00:00:00Z").unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: String::new(),
        }
    }

    fn text_element(slug: &str) -> ElementFile {
        let mut element = image_element(slug, "unused.txt");
        element.frontmatter.frontmatter_type = FrontmatterType::Article;
        element.frontmatter.file = None;
        element.body = format!("# {slug}\n\nPreview body");
        element
    }

    fn link_element(slug: &str) -> ElementFile {
        let mut element = image_element(slug, "unused.txt");
        element.frontmatter.frontmatter_type = FrontmatterType::Link;
        element.frontmatter.file = None;
        element.frontmatter.url = Some("https://example.com".to_string());
        element.body.clear();
        element
    }

    /// SPEC_CLOUD_STORAGE.md, Х6 and Х16: the first pass marks an element whose
    /// media is only in iCloud at once and counts the wait; building its
    /// preview, which downloads the file, comes after every other element.
    #[test]
    fn an_element_waiting_for_icloud_is_marked_before_anything_is_downloaded() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Space");
        std::fs::create_dir_all(&root).unwrap();
        let vault = VaultLayout::with_derived_root(root.clone(), tmp.path().join("derived"));
        std::fs::create_dir_all(vault.thumbs_dir()).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        crate::storage::cloud_waits::begin_session(vault.derived_root(), "2026-09-29T12:00:00Z")
            .unwrap();
        // iCloud keeps the name and size and frees the contents
        // (`SF_DATALESS`, which only the kernel sets). The picture's real
        // contents stay on disk: what the passes report follows the seam, not
        // a file of zeros that no pass could decode.
        image::RgbImage::from_pixel(32, 24, image::Rgb([10, 20, 30]))
            .save_with_format(root.join("cloud.jpg"), image::ImageFormat::Jpeg)
            .unwrap();
        crate::storage::cloud_files::test_seam::mark_offloaded(&root.join("cloud.jpg"));
        files::write_element_file(&vault, &image_element("Cloud", "cloud.jpg")).unwrap();
        files::write_element_file(&vault, &text_element("Local")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        // Each count is recorded with the number of batches published by then.
        let batches = std::cell::RefCell::new(Vec::new());
        let mut counts = Vec::new();
        let report = reconcile_all_previews_with_progress(
            &conn,
            &vault,
            &mut || true,
            &mut |batch| batches.borrow_mut().push(batch.clone()),
            &mut |progress| counts.push((progress.processed, batches.borrow().len())),
        )
        .unwrap();
        let batches = batches.into_inner();

        // The local element settles in the first pass; the cloud element only once
        // the second pass has fetched it, so the count never claims a preview
        // that is still waiting for its download.
        assert_eq!(counts, vec![(0, 0), (1, 0), (2, 1)]);
        let first = &batches[0];
        assert_eq!(first.checked, 2);
        assert_eq!(first.ready, 1, "the local element is ready in the first pass");
        assert!(first.failed.iter().any(|failure| failure.slug == "Cloud"
            && failure.error_kind == PreviewErrorKind::ContentInCloud));
        assert!(first.changed_slugs.contains(&"Cloud".to_string()));
        // The second pass fetched the cloud element and built its preview, and
        // the element is counted once.
        assert_eq!(batches.len(), 2);
        assert_eq!(batches[1].checked, 1);
        assert_eq!(batches[1].ready, 1, "the fetched element got its preview");
        assert_eq!(report.checked, 2);
        assert!(
            report.failed.iter().all(|failure| failure.slug != "Cloud"),
            "{:?}",
            report.failed
        );
        let waits = crate::storage::cloud_waits::load(vault.derived_root());
        assert_eq!(waits.sessions.last().unwrap().slugs, vec!["Cloud".to_string()]);
    }

    /// «Отказ чтения» (SPEC_CLOUD_STORAGE.md): a full pass over a space where
    /// iCloud refuses the reads of a picture and of a post's video
    /// (`EDEADLK`) settles every element, so its count reaches the total and
    /// the «Preparing previews» notice goes. Both elements wait as
    /// `content_in_cloud`, with the `In iCloud` mark, and no text stands for
    /// their media. The next full pass finds nothing to do: nothing is
    /// written again and no element is announced as changed. Until 17.11.2026
    /// the post was reported as media the browser must decode, its text was
    /// written as its preview on every pass, and each pass handed the
    /// browser the same refused files again.
    #[test]
    fn a_full_pass_over_media_icloud_refuses_settles_every_element_once() {
        use crate::storage::cloud_files::test_seam;
        let (_source, vault, conn) = setup();
        let root = vault.root().to_path_buf();
        image::RgbImage::from_pixel(32, 24, image::Rgb([10, 20, 30]))
            .save_with_format(root.join("cloud.jpg"), image::ImageFormat::Jpeg)
            .unwrap();
        std::fs::write(root.join("clip.mp4"), b"the video").unwrap();
        files::write_element_file(&vault, &image_element("Picture", "cloud.jpg")).unwrap();
        std::fs::write(
            root.join("Post.md"),
            "---\ntype: article\nsaved_at: 2026-07-10T00:00:00Z\n---\n# Post\n\n![[clip.mp4]]\n",
        )
        .unwrap();
        files::write_element_file(&vault, &text_element("Local")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        test_seam::refuse_reads_of(&root.join("cloud.jpg"));
        test_seam::refuse_reads_of(&root.join("clip.mp4"));

        let mut counts = Vec::new();
        let first = reconcile_all_previews_with_progress(
            &conn,
            &vault,
            &mut || true,
            &mut |_| {},
            &mut |progress| counts.push(progress),
        )
        .unwrap();

        let last = counts.last().copied().expect("the pass counted its elements");
        assert_eq!((last.processed, last.total), (3, 3), "{counts:?}");
        for slug in ["Picture", "Post"] {
            let failure = first
                .failed
                .iter()
                .find(|failure| failure.slug == slug)
                .unwrap_or_else(|| panic!("{slug} is not waiting: {first:?}"));
            assert_eq!(failure.error_kind, PreviewErrorKind::ContentInCloud, "{failure:?}");
            let light = crate::storage::element_queries::list_elements_light(&conn).unwrap();
            assert!(light.iter().any(|element| element.slug == slug && element.content_in_cloud));
            assert!(!vault.thumb_path(slug).exists(), "a text placeholder stands for {slug}'s media");
        }

        let second = reconcile_all_previews(&conn, &vault).unwrap();
        assert!(second.changed_slugs.is_empty(), "{second:?}");
        assert_eq!(second.regenerated, 0, "{second:?}");
        assert_eq!(second.failed.len(), 2, "{second:?}");
    }

    /// The preview pass that follows the first index resolves the media of
    /// every element it builds. Resolving per element walked the whole space for
    /// each of them; the pass walks it once.
    #[test]
    fn the_preview_pass_walks_the_space_once_however_many_elements_it_builds() {
        const ELEMENTS: usize = 5;
        let (_source, vault, conn) = setup();
        std::fs::create_dir_all(vault.root().join("Elements")).unwrap();
        std::fs::create_dir_all(vault.root().join("Media")).unwrap();
        for index in 0..ELEMENTS {
            let image = image::RgbImage::from_pixel(32, 24, image::Rgb([10, 20, 30]));
            image
                .save(vault.root().join(format!("Media/photo-{index}.png")))
                .unwrap();
            let element = image_element(&format!("Elements/Element {index}"), &format!("photo-{index}.png"));
            files::write_element_file(&vault, &element).unwrap();
        }
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let before = media_refs::link_index_builds();
        let report = reconcile_all_previews(&conn, &vault).unwrap();
        let walks = media_refs::link_index_builds() - before;

        assert_eq!(report.ready, ELEMENTS, "{report:?}");
        assert_eq!(report.regenerated, ELEMENTS, "{report:?}");
        assert_eq!(walks, 1, "one walk for the pass, not one per element");
    }

    #[test]
    fn full_reconcile_publishes_bounded_progress_batches() {
        let (_source, vault, conn) = setup();
        for index in 0..30 {
            files::write_element_file(&vault, &text_element(&format!("Note {index:02}"))).unwrap();
        }
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mut batch_sizes = Vec::new();
        let report = reconcile_all_previews_with_progress(
            &conn,
            &vault,
            &mut || true,
            &mut |batch| batch_sizes.push(batch.checked),
            &mut |_| {},
        )
        .unwrap();

        assert_eq!(batch_sizes, vec![PREVIEW_RECONCILE_BATCH_SIZE, 6]);
        assert_eq!(report.checked, 30);
        assert_eq!(report.ready, 30);
        assert!(!report.cancelled);
    }

    /// SPEC_ONBOARDING.md, О13: a full pass counts its elements out loud, from
    /// `0 / total` before the first element to `total / total` after the last,
    /// one step per element, with the total the pass itself walks.
    #[test]
    fn full_reconcile_counts_every_element_against_the_elements_it_checks() {
        const ELEMENTS: usize = 30;
        let (_source, vault, conn) = setup();
        for index in 0..ELEMENTS {
            files::write_element_file(&vault, &text_element(&format!("Note {index:02}"))).unwrap();
        }
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mut counts = Vec::new();
        reconcile_all_previews_with_progress(
            &conn,
            &vault,
            &mut || true,
            &mut |_| {},
            &mut |progress| counts.push(progress),
        )
        .unwrap();

        let expected = (0..=ELEMENTS)
            .map(|processed| PreviewPassProgress {
                processed,
                total: ELEMENTS,
            })
            .collect::<Vec<_>>();
        assert_eq!(counts, expected);
    }

    /// A cancelled pass stops counting with the element it stopped before: it
    /// never reports a total it did not reach.
    #[test]
    fn a_cancelled_pass_stops_counting_where_it_stopped() {
        let (_source, vault, conn) = setup();
        for index in 0..5 {
            files::write_element_file(&vault, &text_element(&format!("Note {index}"))).unwrap();
        }
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mut allowed = 3;
        let mut counts = Vec::new();
        let report = reconcile_all_previews_with_progress(
            &conn,
            &vault,
            &mut || {
                if allowed == 0 {
                    return false;
                }
                allowed -= 1;
                true
            },
            &mut |_| {},
            &mut |progress| counts.push(progress.processed),
        )
        .unwrap();

        assert!(report.cancelled);
        assert_eq!(counts, vec![0, 1, 2, 3]);
    }

    /// A screenshot with transparent corners produces a PNG artifact by rule
    /// П6. Readiness used to be "the file is JPEG", so such an element was parked
    /// in `failed / browser_decode_required`, the grid withheld its manifest,
    /// and the feed painted the element as its own file name instead of the
    /// picture.
    #[test]
    fn a_transparent_picture_is_ready_even_though_its_artifact_is_png() {
        let (_source, vault, conn) = setup();
        let element = image_element("Shot", "shot.png");
        let transparent = image::RgbaImage::from_pixel(48, 32, image::Rgba([10, 20, 30, 0]));
        transparent.save(vault.root().join("shot.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Shot")
            .unwrap()
            .unwrap();

        assert_eq!(outcome.state, DerivedPreviewState::Ready, "{outcome:?}");
        assert!(matches!(
            thumbnails::thumb_disk_state(&vault.thumb_path("Shot")),
            thumbnails::ThumbDiskState::Png
        ));
        let (state, error_kind): (String, Option<String>) = conn
            .query_row(
                "SELECT preview_state, preview_error_kind FROM elements WHERE slug = 'Shot'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(state, "ready");
        assert_eq!(error_kind, None);
    }

    #[test]
    fn missing_cache_is_regenerated_and_marked_ready() {
        let (_source, vault, conn) = setup();
        let element = image_element("Photo", "photo.png");
        let image = image::RgbImage::from_pixel(32, 24, image::Rgb([10, 20, 30]));
        image.save(vault.root().join("photo.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Photo")
            .unwrap()
            .unwrap();

        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(vault.thumb_path("Photo").exists());
        assert!(vault.thumbs_dir().join("Photo.preview-1.jpg").exists());
        let state: String = conn
            .query_row(
                "SELECT preview_state FROM elements WHERE slug = 'Photo'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state, "ready");
    }

    #[test]
    fn metadata_only_link_is_ready_without_bitmap_artifact() {
        let (_source, vault, conn) = setup();
        let element = link_element("AI 2027");
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "AI 2027")
            .unwrap()
            .unwrap();
        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(!vault.thumb_path("AI 2027").exists());

        let (element_kind, manifest): (String, String) = conn
            .query_row(
                "SELECT element_kind, preview_manifest FROM elements WHERE slug = 'AI 2027'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(element_kind, "link");
        assert_eq!(
            serde_json::from_str::<FeedPreviewManifest>(&manifest)
                .unwrap()
                .kind,
            FeedPreviewKind::Text
        );
    }

    #[test]
    fn media_row_rejects_text_manifest_even_when_placeholder_exists() {
        let (_source, vault, conn) = setup();
        let element = image_element("Broken media", "missing.png");
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        let text_manifest = serde_json::to_string(&FeedPreviewManifest {
            kind: FeedPreviewKind::Text,
            primary_preview_path: None,
            width: None,
            height: None,
            preview_width: None,
            preview_height: None,
            tiles: Vec::new(),
            overflow_count: 0,
        })
        .unwrap();
        conn.execute(
            "UPDATE elements
             SET preview_manifest = ?1,
                 preview_state = 'ready',
                 preview_schema_version = ?2
             WHERE slug = 'Broken media'",
            params![text_manifest, index::PREVIEW_SCHEMA_VERSION],
        )
        .unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Broken media")
            .unwrap()
            .unwrap();
        assert_eq!(outcome.state, DerivedPreviewState::Failed);
        assert_eq!(
            outcome.failure.unwrap().error_kind,
            PreviewErrorKind::InvalidManifest
        );
    }

    #[test]
    fn nonvisual_file_accepts_text_manifest_without_bitmap_artifact() {
        let (_source, vault, conn) = setup();
        let mut element = image_element("Document", "document.pdf");
        element.frontmatter.frontmatter_type = FrontmatterType::File;
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Document")
            .unwrap()
            .unwrap();
        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(outcome.failure.is_none());
        assert!(!vault.thumb_path("Document").exists());
    }

    #[test]
    fn changed_dependency_stamp_replaces_ready_preview() {
        let (_source, vault, conn) = setup();
        let element = image_element("Photo", "photo.png");
        let first = image::RgbImage::from_pixel(32, 24, image::Rgb([10, 20, 30]));
        first.save(vault.root().join("photo.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Photo").unwrap();
        let before = std::fs::read(vault.thumbs_dir().join("Photo.preview-1.jpg")).unwrap();

        let second = image::RgbImage::from_pixel(48, 24, image::Rgb([220, 40, 10]));
        second.save(vault.root().join("photo.png")).unwrap();
        use std::io::Write as _;
        std::fs::OpenOptions::new()
            .append(true)
            .open(vault.root().join("photo.png"))
            .unwrap()
            .write_all(b"source-stamp-size-change")
            .unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Photo").unwrap();
        let after = std::fs::read(vault.thumbs_dir().join("Photo.preview-1.jpg")).unwrap();

        assert_ne!(before, after);
    }

    #[test]
    fn unsupported_image_stays_failed_until_browser_writes_every_asset() {
        let (_source, vault, conn) = setup();
        let element = image_element("Modern", "modern.avif");
        std::fs::write(
            vault.root().join("modern.avif"),
            b"\x00\x00\x00\x1cftypavif-not-decodable",
        )
        .unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Modern")
            .unwrap()
            .unwrap();

        assert_eq!(outcome.state, DerivedPreviewState::Failed);
        assert_eq!(
            outcome.failure.unwrap().error_kind,
            PreviewErrorKind::BrowserDecodeRequired
        );

        let decoded = image::RgbImage::from_pixel(32, 24, image::Rgb([90, 120, 180]));
        decoded.save(vault.thumb_path("Modern")).unwrap();
        decoded
            .save(vault.thumbs_dir().join("Modern.preview-1.jpg"))
            .unwrap();

        let ready = reconcile_preview_for_slug(&conn, &vault, "Modern")
            .unwrap()
            .unwrap();
        assert_eq!(ready.state, DerivedPreviewState::Ready);
        assert!(ready.failure.is_none());
    }

    /// An AVIF with transparency, saved under `.png`, is a picture only the
    /// browser decodes, and the browser keeps its alpha by writing PNG (rule
    /// П6). Readiness used to ask the source whether Rust decodes it, so a PNG
    /// over undecodable media counted as a text placeholder: the browser's
    /// picture was overwritten by the placeholder again and the element stayed
    /// empty, queued on every launch.
    #[test]
    fn a_transparent_picture_from_the_browser_is_ready() {
        let (_source, vault, conn) = setup();
        let element = image_element("Logo", "logo.png");
        std::fs::write(
            vault.root().join("logo.png"),
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf",
        )
        .unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let waiting = reconcile_preview_for_slug(&conn, &vault, "Logo")
            .unwrap()
            .unwrap();
        assert_eq!(waiting.state, DerivedPreviewState::Failed);
        assert_eq!(
            waiting.failure.unwrap().error_kind,
            PreviewErrorKind::BrowserDecodeRequired
        );

        let picture = image::RgbaImage::from_fn(32, 24, |x, _| {
            image::Rgba([200, 40, 90, if x < 16 { 0 } else { 255 }])
        });
        for path in [
            vault.thumb_path("Logo"),
            vault.thumbs_dir().join("Logo.preview-1.jpg"),
        ] {
            picture
                .save_with_format(&path, image::ImageFormat::Png)
                .unwrap();
        }

        let ready = reconcile_preview_for_slug(&conn, &vault, "Logo")
            .unwrap()
            .unwrap();
        assert_eq!(ready.state, DerivedPreviewState::Ready, "{ready:?}");
        assert!(ready.failure.is_none());
    }

    /// Every file of the preview cache, as an earlier generator version left
    /// it: the marker names version 7 and each file is an hour old. Then this
    /// generator adopts the cache, as opening the space does.
    fn adopt_after_version_7(vault: &VaultLayout) {
        std::fs::write(vault.thumbs_dir().join(".format-version"), "7").unwrap();
        let mut stack = vec![vault.thumbs_dir()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else {
                    std::fs::File::options()
                        .write(true)
                        .open(&path)
                        .unwrap()
                        .set_modified(
                            std::time::SystemTime::now() - std::time::Duration::from_secs(3600),
                        )
                        .unwrap();
                }
            }
        }
        assert!(thumbnails::adopt_generator_version(vault).unwrap());
    }

    fn readiness_of(vault: &VaultLayout, path: &Path) -> PreviewReadiness {
        thumbnails::preview_readiness(path, thumbnails::GeneratorEpoch::read(vault))
    }

    /// SPEC_THUMBNAILS.md, П8: a new generator version deletes no preview.
    /// The old picture stays on screen, does not count as finished, and the
    /// next pass replaces it with a rebuilt one.
    #[test]
    fn a_version_change_rebuilds_an_outdated_preview_in_place() {
        let (_source, vault, conn) = setup();
        image::RgbImage::from_pixel(64, 48, image::Rgb([10, 120, 200]))
            .save(vault.root().join("photo.png"))
            .unwrap();
        files::write_element_file(&vault, &image_element("Photo", "photo.png")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        let first = reconcile_preview_for_slug(&conn, &vault, "Photo").unwrap().unwrap();
        assert_eq!(first.state, DerivedPreviewState::Ready);
        let primary = vault.thumb_path("Photo");

        adopt_after_version_7(&vault);

        assert!(primary.is_file(), "the version change deletes nothing");
        assert_eq!(readiness_of(&vault, &primary), PreviewReadiness::Outdated);
        let (manifest, state): (Option<String>, String) = conn
            .query_row(
                "SELECT preview_manifest, preview_state FROM elements WHERE slug = 'Photo'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(manifest.is_some());
        assert_eq!(state, "ready", "the old preview is still drawn");

        let rebuilt = reconcile_preview_for_slug(&conn, &vault, "Photo").unwrap().unwrap();

        assert_eq!(rebuilt.state, DerivedPreviewState::Ready, "{rebuilt:?}");
        assert!(rebuilt.regenerated, "an outdated preview is not ready to keep");
        assert_eq!(readiness_of(&vault, &primary), PreviewReadiness::Finished);
        for tile in std::fs::read_dir(vault.thumbs_dir()).unwrap().flatten() {
            let path = tile.path();
            if path.to_string_lossy().contains(".preview-") {
                assert_eq!(readiness_of(&vault, &path), PreviewReadiness::Finished);
            }
        }
    }

    /// The browser's own picture of an AVIF outlives a version change on
    /// screen: no text placeholder is written over it, the element stays drawn,
    /// and only the browser's new picture replaces it.
    #[test]
    fn an_outdated_browser_picture_stays_drawn_until_the_browser_replaces_it() {
        let (_source, vault, conn) = setup();
        std::fs::write(
            vault.root().join("logo.png"),
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf",
        )
        .unwrap();
        files::write_element_file(&vault, &image_element("Logo", "logo.png")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Logo").unwrap();
        let picture = image::RgbaImage::from_fn(32, 24, |x, _| {
            image::Rgba([200, 40, 90, if x < 16 { 0 } else { 255 }])
        });
        let artifacts = [
            vault.thumb_path("Logo"),
            vault.thumbs_dir().join("Logo.preview-1.jpg"),
        ];
        for path in &artifacts {
            picture.save_with_format(path, image::ImageFormat::Png).unwrap();
        }
        let drawn = reconcile_preview_for_slug(&conn, &vault, "Logo").unwrap().unwrap();
        assert_eq!(drawn.state, DerivedPreviewState::Ready);
        let before = std::fs::read(&artifacts[0]).unwrap();

        adopt_after_version_7(&vault);
        let kept = reconcile_preview_for_slug(&conn, &vault, "Logo").unwrap().unwrap();

        assert_eq!(kept.state, DerivedPreviewState::Ready, "{kept:?}");
        assert_eq!(std::fs::read(&artifacts[0]).unwrap(), before, "no placeholder over it");
        for path in &artifacts {
            assert_eq!(readiness_of(&vault, path), PreviewReadiness::Outdated);
        }

        // The browser writes its new pictures.
        for path in &artifacts {
            files::write_atomically(path, &std::fs::read(path).unwrap()).unwrap();
        }
        let replaced = reconcile_preview_for_slug(&conn, &vault, "Logo").unwrap().unwrap();
        assert_eq!(replaced.state, DerivedPreviewState::Ready);
        for path in &artifacts {
            assert_eq!(readiness_of(&vault, path), PreviewReadiness::Finished);
        }
    }

    /// An outdated file never makes an element drawn that was not: a placeholder
    /// from before the placeholder record reads as a picture, and the feed
    /// would paint that text as the element's media.
    #[test]
    fn an_outdated_file_does_not_make_a_failed_element_drawn() {
        let (_source, vault, conn) = setup();
        std::fs::write(
            vault.root().join("modern.avif"),
            b"\x00\x00\x00\x1cftypavif-not-decodable",
        )
        .unwrap();
        files::write_element_file(&vault, &image_element("Modern", "modern.avif")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        // Version 7 wrote recordless placeholders and left the element failed.
        let ink = image::RgbaImage::from_pixel(32, 24, image::Rgba([80, 80, 80, 0]));
        for path in [
            vault.thumb_path("Modern"),
            vault.thumbs_dir().join("Modern.preview-1.jpg"),
        ] {
            ink.save_with_format(&path, image::ImageFormat::Png).unwrap();
        }
        conn.execute(
            "UPDATE elements SET preview_state = 'failed' WHERE slug = 'Modern'",
            [],
        )
        .unwrap();

        adopt_after_version_7(&vault);
        let outcome = reconcile_preview_for_slug(&conn, &vault, "Modern").unwrap().unwrap();

        assert_eq!(outcome.state, DerivedPreviewState::Failed);
        assert_eq!(
            outcome.failure.unwrap().error_kind,
            PreviewErrorKind::BrowserDecodeRequired
        );
    }

    #[test]
    fn legacy_primary_preview_materializes_single_tile_without_source_decode() {
        let (_source, vault, conn) = setup();
        let element = image_element("Modern", "modern.avif");
        std::fs::write(
            vault.root().join("modern.avif"),
            b"\x00\x00\x00\x1cftypavif-not-decodable",
        )
        .unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let decoded = image::RgbImage::from_pixel(32, 24, image::Rgb([90, 120, 180]));
        decoded.save(vault.thumb_path("Modern")).unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Modern")
            .unwrap()
            .unwrap();

        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(outcome.failure.is_none());
        let tile = vault.thumbs_dir().join("Modern.preview-1.jpg");
        assert!(tile.exists());
        assert_eq!(
            std::fs::read(vault.thumb_path("Modern")).unwrap(),
            std::fs::read(tile).unwrap()
        );
    }

    #[test]
    fn text_manifest_is_ready_without_cache_files() {
        let (_source, vault, conn) = setup();
        let mut element = image_element("Text", "unused.txt");
        element.frontmatter.frontmatter_type = FrontmatterType::Article;
        element.frontmatter.file = None;
        element.body = "Plain text note".to_string();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Text")
            .unwrap()
            .unwrap();

        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(!vault.thumb_path("Text").exists());
    }

    #[test]
    fn active_vault_cancellation_stops_before_the_next_element() {
        let (_source, vault, conn) = setup();
        for slug in ["First", "Second"] {
            let mut element = image_element(slug, "unused.txt");
            element.frontmatter.frontmatter_type = FrontmatterType::Article;
            element.frontmatter.file = None;
            element.body = format!("Plain text note {slug}");
            files::write_element_file(&vault, &element).unwrap();
        }
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let mut checks = 0;
        let report = reconcile_preview_slugs_while(&conn, &vault, ["First", "Second"], &mut || {
            checks += 1;
            checks == 1
        })
        .unwrap();

        assert!(report.cancelled);
        assert_eq!(report.checked, 1);
        let first: String = conn
            .query_row(
                "SELECT preview_state FROM elements WHERE slug = 'First'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let second: String = conn
            .query_row(
                "SELECT preview_state FROM elements WHERE slug = 'Second'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(first, "ready");
        assert_eq!(second, "stale");
    }

    #[test]
    fn ready_manifest_becomes_failed_when_derived_tile_is_deleted() {
        let (_source, vault, conn) = setup();
        let element = image_element("Photo", "photo.png");
        let image = image::RgbImage::from_pixel(32, 24, image::Rgb([10, 20, 30]));
        image.save(vault.root().join("photo.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Photo").unwrap();
        std::fs::remove_file(vault.thumbs_dir().join("Photo.preview-1.jpg")).unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Photo")
            .unwrap()
            .unwrap();

        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(outcome.regenerated);
    }

    /// SPEC_THUMBNAILS.md, П13: a rename before 12.12.2026 moved the
    /// thumbnail and left the plan and the tiles under the old name; the
    /// element stayed `failed / browser_decode_required` through every pass.
    /// The pass over the space carries the plan and the files to the element's
    /// name and makes nothing again.
    #[test]
    fn a_plan_left_under_the_old_name_is_carried_to_the_element_by_the_pass() {
        let (_source, vault, conn) = setup();
        for name in ["one.png", "two.png"] {
            image::RgbImage::from_pixel(64, 48, image::Rgb([10, 20, 30]))
                .save(vault.root().join(name))
                .unwrap();
        }
        let mut element = image_element("New", "one.png");
        element.frontmatter.file = None;
        element.body = "![[one.png]]\n\n![[two.png]]\n".to_string();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert_eq!(reconcile_all_previews(&conn, &vault).unwrap().ready, 1);
        // What the rename left: the thumbnail under the new name, the tiles
        // and the plan under the old one.
        for tile in ["preview-1.jpg", "preview-2.jpg"] {
            std::fs::rename(
                vault.thumbs_dir().join(format!("New.{tile}")),
                vault.thumbs_dir().join(format!("Old.{tile}")),
            )
            .unwrap();
        }
        conn.execute(
            "UPDATE elements
             SET preview_manifest = replace(preview_manifest, '\"New.', '\"Old.'),
                 preview_state = 'failed', preview_error_kind = 'browser_decode_required'
             WHERE slug = 'New'",
            [],
        )
        .unwrap();
        let written = |name: &str| std::fs::metadata(vault.thumbs_dir().join(name)).unwrap().modified().unwrap();
        let before = [written("New.jpg"), written("Old.preview-1.jpg"), written("Old.preview-2.jpg")];

        let report = reconcile_all_previews(&conn, &vault).unwrap();

        assert_eq!((report.ready, report.regenerated), (1, 0), "{:?}", report.failed);
        assert_eq!(stored_state(&conn, "New"), ("ready".to_string(), None));
        let manifest = stored_manifest(&conn, "New");
        assert_eq!(manifest.primary_preview_path.as_deref(), Some("New.jpg"));
        assert_eq!(
            manifest.tiles.iter().map(|tile| tile.preview_path.as_deref()).collect::<Vec<_>>(),
            [Some("New.preview-1.jpg"), Some("New.preview-2.jpg")],
        );
        let after = [written("New.jpg"), written("New.preview-1.jpg"), written("New.preview-2.jpg")];
        assert_eq!(before, after, "the files moved, none was written anew");
    }

    #[test]
    fn manifest_paths_cannot_escape_derived_cache() {
        let (_source, vault, conn) = setup();
        let element = image_element("Photo", "photo.png");
        std::fs::write(vault.root().join("photo.png"), b"not-used").unwrap();
        files::write_element_file(&vault, &element).unwrap();
        index::upsert_element(&conn, &element, Some(vault.root())).unwrap();
        conn.execute(
            "UPDATE elements SET preview_manifest = ?2 WHERE slug = ?1",
            params![
                "Photo",
                r#"{"kind":"image","primary_preview_path":"../escape.jpg","width":1,"height":1,"tiles":[],"overflow_count":0}"#
            ],
        )
        .unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        conn.execute(
            "UPDATE elements SET preview_manifest = ?2 WHERE slug = ?1",
            params![
                "Photo",
                r#"{"kind":"image","primary_preview_path":"../escape.jpg","width":1,"height":1,"tiles":[],"overflow_count":0}"#
            ],
        )
        .unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Photo")
            .unwrap()
            .unwrap();

        assert_eq!(outcome.state, DerivedPreviewState::Failed);
        assert!(!vault.derived_root().join("escape.jpg").exists());
    }

    #[test]
    fn a_vanished_media_file_is_reported_as_missing_not_as_a_format_problem() {
        let (_source, vault, conn) = setup();
        let element = image_element("Gone", "gone.png");
        image::RgbImage::from_pixel(8, 8, image::Rgb([1, 2, 3]))
            .save(vault.root().join("gone.png"))
            .unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Gone").unwrap();

        // The user deletes the image in Finder but keeps the element.
        std::fs::remove_file(vault.root().join("gone.png")).unwrap();
        std::fs::remove_file(vault.thumb_path("Gone")).ok();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        let outcome = reconcile_preview_for_slug(&conn, &vault, "Gone")
            .unwrap()
            .expect("a failing preview reports an outcome");

        let failure = outcome.failure.expect("missing media must fail the preview");
        assert_eq!(failure.error_kind, PreviewErrorKind::MissingSource);
        assert!(
            failure.message.contains("gone.png"),
            "the message must name the file: {}",
            failure.message
        );
    }

    #[test]
    fn ready_preview_records_artifact_dimensions_not_source_dimensions() {
        let (_source, vault, conn) = setup();
        let element = image_element("Tall", "tall.png");
        // Larger than DEFAULT_MAX_SIZE on the long side, so the artifact is
        // downscaled and its pixel size cannot equal the source's.
        let image = image::RgbImage::from_pixel(500, 1000, image::Rgb([10, 20, 30]));
        image.save(vault.root().join("tall.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Tall").unwrap();

        let raw: String = conn
            .query_row(
                "SELECT preview_manifest FROM elements WHERE slug = 'Tall'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let manifest: FeedPreviewManifest = serde_json::from_str(&raw).unwrap();

        let preview = manifest
            .preview_dimensions()
            .expect("ready preview must record artifact geometry");
        assert_eq!(
            (preview.width, preview.height),
            (320, 640),
            "artifact geometry must be the downscaled size actually written to disk"
        );
        // Same shape, different scale: geometry is equivalent, pixel budgets are not.
        assert_eq!((manifest.width, manifest.height), (Some(500), Some(1000)));

        let tile = manifest.tiles.first().expect("single media tile");
        let tile_preview = tile
            .preview_dimensions()
            .expect("tile must record artifact geometry");
        assert_eq!((tile_preview.width, tile_preview.height), (320, 640));
    }

    /// A preview written before the manifest carried artifact geometry.
    ///
    /// This is the whole installed base at the moment the field is introduced:
    /// artifacts on disk, source untouched, manifest silent about geometry. It
    /// reaches only the "nothing to generate" branch, so if that branch does
    /// not measure, the dimensions never arrive — and an element with no
    /// proportion falls back to a fixed height, which reads as a square.
    #[test]
    fn ready_preview_written_before_dimensions_existed_is_measured() {
        let (_source, vault, conn) = setup();
        let element = image_element("Legacy", "legacy.png");
        let image = image::RgbImage::from_pixel(500, 1000, image::Rgb([10, 20, 30]));
        image.save(vault.root().join("legacy.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Legacy").unwrap();

        let read_manifest = |conn: &Connection| -> FeedPreviewManifest {
            let raw: String = conn
                .query_row(
                    "SELECT preview_manifest FROM elements WHERE slug = 'Legacy'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            serde_json::from_str(&raw).unwrap()
        };

        // Roll the manifest back to what an older version wrote, leaving the
        // artifacts and the source stamp exactly as they are.
        let mut legacy = read_manifest(&conn);
        legacy.preview_width = None;
        legacy.preview_height = None;
        for tile in &mut legacy.tiles {
            tile.preview_width = None;
            tile.preview_height = None;
        }
        conn.execute(
            "UPDATE elements SET preview_manifest = ?2 WHERE slug = ?1",
            params!["Legacy", serde_json::to_string(&legacy).unwrap()],
        )
        .unwrap();
        assert!(manifest_needs_dimensions(&read_manifest(&conn)));

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Legacy")
            .unwrap()
            .expect("the element is known");
        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(
            !outcome.regenerated,
            "measuring an existing artifact must not redecode it"
        );

        let stamped = read_manifest(&conn);
        let preview = stamped
            .preview_dimensions()
            .expect("a ready preview must know the geometry of the artifact it paints");
        assert_eq!((preview.width, preview.height), (320, 640));
        let tile = stamped.tiles.first().expect("single media tile");
        let tile_preview = tile
            .preview_dimensions()
            .expect("every tile must know its artifact geometry");
        assert_eq!((tile_preview.width, tile_preview.height), (320, 640));

        // And the settled manifest is left alone on the next pass.
        assert!(!manifest_needs_dimensions(&stamped));
    }

    /// An artifact rewritten in place after its size was recorded.
    ///
    /// An element saved before its cover arrived got a 480x480 text preview; the
    /// poster that replaced it at the same path is 16:9, and the manifest kept
    /// 480x480, so the element stayed square. The next pass must carry the size
    /// of the file now on disk.
    #[test]
    fn ready_preview_rewritten_in_place_is_measured_again() {
        let (_source, vault, conn) = setup();
        let element = image_element("Rewritten", "rewritten.png");
        let image = image::RgbImage::from_pixel(1000, 500, image::Rgb([10, 20, 30]));
        image.save(vault.root().join("rewritten.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Rewritten").unwrap();

        let read_manifest = |conn: &Connection| -> FeedPreviewManifest {
            let raw: String = conn
                .query_row(
                    "SELECT preview_manifest FROM elements WHERE slug = 'Rewritten'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            serde_json::from_str(&raw).unwrap()
        };
        let mut stale = read_manifest(&conn);
        assert_eq!(stale.preview_dimensions().map(|d| (d.width, d.height)), Some((640, 320)));

        // The size an earlier artifact at the same paths had.
        stale.preview_width = Some(480);
        stale.preview_height = Some(480);
        for tile in &mut stale.tiles {
            tile.preview_width = Some(480);
            tile.preview_height = Some(480);
        }
        conn.execute(
            "UPDATE elements SET preview_manifest = ?2 WHERE slug = ?1",
            params!["Rewritten", serde_json::to_string(&stale).unwrap()],
        )
        .unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Rewritten")
            .unwrap()
            .expect("the element is known");
        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(!outcome.regenerated, "measuring must not redecode the artifact");

        let measured = read_manifest(&conn);
        assert_eq!(measured.preview_dimensions().map(|d| (d.width, d.height)), Some((640, 320)));
        let tile = measured.tiles.first().expect("single media tile");
        assert_eq!(tile.preview_dimensions().map(|d| (d.width, d.height)), Some((640, 320)));
    }

    /// An artifact that passes the readiness check and yields no geometry.
    ///
    /// Readiness reads the first bytes only, so a file with an intact JPEG
    /// header and garbage behind it counts as present. Before this had a kind
    /// of its own, such an element reported `ready` while carrying no dimensions,
    /// and an element with no dimensions quietly takes a placeholder envelope —
    /// which looks like a layout decision rather than a broken file.
    #[test]
    fn artifact_that_cannot_be_measured_is_reported_not_called_ready() {
        let (_source, vault, conn) = setup();
        let element = image_element("Corrupt", "corrupt.png");
        let image = image::RgbImage::from_pixel(500, 1000, image::Rgb([10, 20, 30]));
        image.save(vault.root().join("corrupt.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        reconcile_preview_for_slug(&conn, &vault, "Corrupt").unwrap();

        // Overwrite every artifact with a file that starts and ends as a
        // JPEG does, with nothing usable between, and forget the geometry
        // the first pass recorded. A file cut short is another matter: it is
        // no preview and is built again (SPEC_THUMBNAILS.md, П10).
        let raw: String = conn
            .query_row(
                "SELECT preview_manifest FROM elements WHERE slug = 'Corrupt'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let mut manifest: FeedPreviewManifest = serde_json::from_str(&raw).unwrap();
        manifest.preview_width = None;
        manifest.preview_height = None;
        for tile in &mut manifest.tiles {
            tile.preview_width = None;
            tile.preview_height = None;
        }
        let mut artifacts: Vec<String> = manifest
            .tiles
            .iter()
            .filter_map(|tile| tile.preview_path.clone())
            .collect();
        if let Some(primary) = manifest.primary_preview_path.clone() {
            artifacts.push(primary);
        }
        assert!(!artifacts.is_empty(), "the fixture must have artifacts");
        for relative in &artifacts {
            let path = vault.thumbs_dir().join(relative);
            std::fs::write(&path, b"\xff\xd8\xffnot really a jpeg at all\xff\xd9").unwrap();
            assert!(
                thumbnails::is_finished_picture(&path, thumbnails::GeneratorEpoch::AllCurrent),
                "the readiness check must still accept this file — that is the point"
            );
        }
        conn.execute(
            "UPDATE elements SET preview_manifest = ?2 WHERE slug = ?1",
            params!["Corrupt", serde_json::to_string(&manifest).unwrap()],
        )
        .unwrap();

        let outcome = reconcile_preview_for_slug(&conn, &vault, "Corrupt")
            .unwrap()
            .expect("the element is known");

        assert_eq!(outcome.state, DerivedPreviewState::Failed);
        let failure = outcome.failure.expect("an unmeasurable artifact is reported");
        assert_eq!(failure.error_kind, PreviewErrorKind::UnreadableArtifact);
        // Distinct from the kinds that describe the source rather than the
        // artifact, so the interface can say which of them happened.
        assert_ne!(failure.error_kind, PreviewErrorKind::MissingSource);
        assert_ne!(failure.error_kind, PreviewErrorKind::ContentInCloud);

        let (state, kind): (String, Option<String>) = conn
            .query_row(
                "SELECT preview_state, preview_error_kind FROM elements WHERE slug = 'Corrupt'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(state, "failed");
        assert_eq!(kind.as_deref(), Some("unreadable_artifact"));

        // And the element sees it by name: the state rides the wire as its own
        // flag, distinct from "contents in iCloud".
        let light = crate::storage::element_queries::list_elements_light(&conn).unwrap();
        let element = light.iter().find(|b| b.slug == "Corrupt").unwrap();
        assert!(element.preview_unreadable);
        assert!(!element.content_in_cloud);
    }

    /// The preview files of the element `slug`: its primary and its tiles.
    fn preview_files(conn: &Connection, vault: &VaultLayout, slug: &str) -> Vec<PathBuf> {
        let raw: String = conn
            .query_row(
                "SELECT preview_manifest FROM elements WHERE slug = ?1",
                [slug],
                |row| row.get(0),
            )
            .unwrap();
        let manifest: FeedPreviewManifest = serde_json::from_str(&raw).unwrap();
        expected_preview_paths(vault, &manifest).unwrap()
    }

    /// SPEC_THUMBNAILS.md, П10: files of the preview cache are not waited
    /// onto the disk, so a power loss may leave one as `damaged` makes it of
    /// its whole bytes. The next pass over the space builds every such file
    /// again, whichever of the element's files were damaged, and the element stays
    /// ready.
    fn assert_damaged_preview_files_are_built_again(damaged: impl Fn(&[u8]) -> Vec<u8>) {
        let (_source, vault, conn) = setup();
        image::RgbImage::from_pixel(500, 1000, image::Rgb([10, 20, 30]))
            .save(vault.root().join("photo.png"))
            .unwrap();
        files::write_element_file(&vault, &image_element("Photo", "photo.png")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert_eq!(reconcile_all_previews(&conn, &vault).unwrap().ready, 1);
        let previews = preview_files(&conn, &vault, "Photo");
        assert_eq!(previews.len(), 2, "a primary preview and a tile: {previews:?}");
        let whole: Vec<Vec<u8>> = previews
            .iter()
            .map(|path| std::fs::read(path).unwrap())
            .collect();

        for cut in [vec![0, 1], vec![0], vec![1]] {
            for &file in &cut {
                let bytes = damaged(&whole[file]);
                assert_ne!(bytes, whole[file], "the file is damaged");
                std::fs::write(&previews[file], bytes).unwrap();
            }

            let report = reconcile_all_previews(&conn, &vault).unwrap();

            assert_eq!((report.ready, report.regenerated), (1, 1), "{cut:?}: {report:?}");
            assert!(report.failed.is_empty(), "{cut:?}: {report:?}");
            for (path, bytes) in previews.iter().zip(&whole) {
                assert_eq!(&std::fs::read(path).unwrap(), bytes, "{cut:?}: {}", path.display());
            }
            let (state, kind): (String, Option<String>) = conn
                .query_row(
                    "SELECT preview_state, preview_error_kind FROM elements WHERE slug = 'Photo'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert_eq!((state.as_str(), kind), ("ready", None), "{cut:?}");
        }
        let settled = reconcile_all_previews(&conn, &vault).unwrap();
        assert_eq!((settled.ready, settled.regenerated), (1, 0), "{settled:?}");
    }

    /// 64×36 H.264 High with B-frames, dark for its 3 seconds: the kind of
    /// video whose frame openh264 never gave (SPEC_THUMBNAILS.md, «Кадр видео
    /// строит AVFoundation»).
    const DARK_H264_HIGH: &[u8] = include_bytes!("fixtures/dark-h264-high.mp4");

    /// The state a failed video frame left until 29.11.2026: the text
    /// placeholder where the frame belongs, no tile, and the wait for the
    /// browser in the index. The next ordinary pass over the space makes the
    /// frame of that element alone; the finished previews of another element
    /// with the same kind of video are not made again.
    #[test]
    fn a_placeholder_of_a_failed_video_frame_gets_the_frame_and_finished_previews_stay() {
        let (_source, vault, conn) = setup();
        for slug in ["Night", "Evening"] {
            std::fs::write(vault.root().join(format!("{slug} (video 1).mp4")), DARK_H264_HIGH).unwrap();
            let mut element = image_element(slug, "unused.txt");
            element.frontmatter.frontmatter_type = FrontmatterType::Article;
            element.frontmatter.file = None;
            element.body = format!("{slug}\n\n![[{slug} (video 1).mp4]]\n");
            files::write_element_file(&vault, &element).unwrap();
        }
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        let first = reconcile_all_previews(&conn, &vault).unwrap();
        assert_eq!(first.ready, 2, "{first:?}");

        let night = preview_files(&conn, &vault, "Night");
        assert_eq!(night.len(), 2, "a primary preview and a tile: {night:?}");
        thumbnails::generate_text_thumbnail(Some("Night"), "Night", &night[0]).unwrap();
        thumbnails::generate_thumb_levels(&vault, "Night");
        std::fs::remove_file(&night[1]).unwrap();
        conn.execute(
            "UPDATE elements SET preview_state = 'failed', preview_error_kind = 'browser_decode_required'
             WHERE slug = 'Night'",
            [],
        )
        .unwrap();
        let mut evening = preview_files(&conn, &vault, "Evening");
        evening.extend(
            crate::domain::vault::ThumbLevel::ALL
                .into_iter()
                .map(|level| vault.thumb_level_path("Evening", level)),
        );
        let evening_before: Vec<(Vec<u8>, std::time::SystemTime)> = evening
            .iter()
            .map(|path| (std::fs::read(path).unwrap(), std::fs::metadata(path).unwrap().modified().unwrap()))
            .collect();

        let report = reconcile_all_previews(&conn, &vault).unwrap();

        assert_eq!((report.ready, report.regenerated), (2, 1), "{report:?}");
        assert_eq!(report.changed_slugs, ["Night"], "{report:?}");
        for path in &night {
            assert_eq!(
                thumbnails::preview_origin(path),
                Some(thumbnails::PreviewOrigin::Picture),
                "{}",
                path.display()
            );
        }
        assert_eq!(
            thumbnails::preview_origin(&vault.thumb_level_path("Night", crate::domain::vault::ThumbLevel::Micro)),
            Some(thumbnails::PreviewOrigin::Picture),
            "the levels follow the frame"
        );
        assert_eq!(stored_state(&conn, "Night"), ("ready".to_string(), None));
        for (path, before) in evening.iter().zip(&evening_before) {
            let after = (std::fs::read(path).unwrap(), std::fs::metadata(path).unwrap().modified().unwrap());
            assert_eq!(&after, before, "{} is not made again", path.display());
        }
    }

    #[test]
    fn an_emptied_preview_file_is_built_again_by_the_next_pass() {
        assert_damaged_preview_files_are_built_again(|_| Vec::new());
    }

    /// Cut inside the header, where its size no longer reads (until
    /// 15.11.2026 such an element was `unreadable_artifact` on every pass), in
    /// the middle, where the header is whole, and one byte short.
    #[test]
    fn a_preview_file_cut_short_is_built_again_by_the_next_pass() {
        assert_damaged_preview_files_are_built_again(|whole| whole[..20].to_vec());
        assert_damaged_preview_files_are_built_again(|whole| whole[..whole.len() / 2].to_vec());
        assert_damaged_preview_files_are_built_again(|whole| whole[..whole.len() - 1].to_vec());
    }

    /// A file of its full length whose last bytes never reached the disk:
    /// the length says nothing, the end of the file does.
    #[test]
    fn a_preview_file_of_full_length_with_a_lost_end_is_built_again_by_the_next_pass() {
        let without_last = |lost: usize| {
            move |whole: &[u8]| {
                let mut bytes = whole.to_vec();
                let kept = bytes.len() - lost.min(bytes.len());
                bytes[kept..].fill(0);
                bytes
            }
        };
        assert_damaged_preview_files_are_built_again(without_last(2));
        assert_damaged_preview_files_are_built_again(without_last(64));
        assert_damaged_preview_files_are_built_again(without_last(usize::MAX));
    }

    /// The set of the pass's limit (AUDIT_PERFORMANCE.md, Б5): 2 000 picture
    /// elements, each with a small picture of its own and a caption.
    const TIMED_ELEMENTS: usize = 2_000;
    /// Б5: the first preview pass of a space, an element.
    const PASS_LIMIT_AN_ELEMENT: std::time::Duration = std::time::Duration::from_millis(10);

    /// Б5: the first preview pass of a space, which builds the thumbnail,
    /// its levels and the tile of every element, takes no longer than
    /// `PASS_LIMIT_AN_ELEMENT` an element. The limit is an optimised build's: a speed
    /// test, run by `test:rust-speed` alone (ARCHITECTURE.md, «Тесты скорости
    /// Rust»). Until 15.11.2026 every file of the cache waited for the disk,
    /// 34 ms an element.
    #[test]
    #[ignore = "asserts a speed limit of an optimised build: bun run test:rust-speed"]
    fn a_preview_pass_of_2_000_elements_answers_within_its_limit() {
        let (_source, vault, conn) = setup();
        for folder in ["Elements", "Media"] {
            std::fs::create_dir_all(vault.root().join(folder)).unwrap();
        }
        let caption = "Подпись к картинке: город на реке и дома вдоль набережной. ".repeat(5);
        for element in 0..TIMED_ELEMENTS {
            let shade = u8::try_from(element % 200).unwrap();
            image::RgbImage::from_pixel(64, 48, image::Rgb([shade, 120, 200 - shade]))
                .save(vault.root().join(format!("Media/photo-{element:04}.jpg")))
                .unwrap();
            std::fs::write(
                vault.root().join(format!("Elements/Element {element:04}.md")),
                format!(
                    "---\ntype: image\nfile: \"[[photo-{element:04}.jpg]]\"\nsaved_at: 2026-07-10T00:00:00Z\n---\n{caption}\n"
                ),
            )
            .unwrap();
        }
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let started = std::time::Instant::now();
        let report = reconcile_all_previews(&conn, &vault).unwrap();
        let pass = started.elapsed();
        assert_eq!(
            (report.ready, report.regenerated, report.failed.len()),
            (TIMED_ELEMENTS, TIMED_ELEMENTS, 0),
            "{:?}",
            report.failed.first()
        );
        let an_element = pass / u32::try_from(TIMED_ELEMENTS).unwrap();
        let started = std::time::Instant::now();
        let settled = reconcile_all_previews(&conn, &vault).unwrap();
        let nothing_to_build = started.elapsed();
        assert_eq!((settled.ready, settled.regenerated), (TIMED_ELEMENTS, 0));
        eprintln!(
            "preview pass, {TIMED_ELEMENTS} elements: {pass:?}, {an_element:?} an element, limit {PASS_LIMIT_AN_ELEMENT:?} an element; a pass with nothing to build: {nothing_to_build:?}, asserted",
        );
        assert!(
            an_element <= PASS_LIMIT_AN_ELEMENT,
            "preview pass {an_element:?} an element over {PASS_LIMIT_AN_ELEMENT:?} ({pass:?} for {TIMED_ELEMENTS} elements)"
        );
    }

    /// What another writer of the manifest does once it rewrote the element's
    /// thumbnail (the watcher's preview queue, the thumbnail sweep,
    /// `save_thumb`): on a connection of its own it writes the thumbnail's
    /// size into the manifest.
    fn stamp_thumbnail_as_another_writer(vault: &VaultLayout, slug: &str) {
        let other = db::open_or_create(&vault.index_db_path()).unwrap();
        assert!(
            index::sync_thumb_metadata(&other, slug, &vault.thumb_path(slug), Some(vault.root()))
                .unwrap(),
            "the other writer has a thumbnail to stamp"
        );
    }

    fn stored_manifest(conn: &Connection, slug: &str) -> FeedPreviewManifest {
        let raw: String = conn
            .query_row(
                "SELECT preview_manifest FROM elements WHERE slug = ?1",
                [slug],
                |row| row.get(0),
            )
            .unwrap();
        serde_json::from_str(&raw).unwrap()
    }

    fn stored_state(conn: &Connection, slug: &str) -> (String, Option<String>) {
        conn.query_row(
            "SELECT preview_state, preview_error_kind FROM elements WHERE slug = ?1",
            [slug],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    }

    /// The size of every file the manifest names is the size the manifest
    /// holds for it.
    fn assert_manifest_holds_the_sizes_on_disk(conn: &Connection, vault: &VaultLayout, slug: &str) {
        let manifest = stored_manifest(conn, slug);
        let on_disk = |relative: &str| {
            let dimensions = image::image_dimensions(vault.thumbs_dir().join(relative)).unwrap();
            (Some(dimensions.0), Some(dimensions.1))
        };
        let primary = manifest.primary_preview_path.as_deref().unwrap();
        assert_eq!(
            (manifest.preview_width, manifest.preview_height),
            on_disk(primary),
            "{primary}"
        );
        assert!(!manifest.tiles.is_empty());
        for tile in &manifest.tiles {
            let path = tile.preview_path.as_deref().unwrap();
            assert_eq!((tile.preview_width, tile.preview_height), on_disk(path), "{path}");
        }
    }

    /// SPEC_STORAGE.md, «Публикация сверяет план, а не байты манифеста»: a
    /// size another writer stamps into the manifest after the pass read it
    /// and before the pass publishes is no changed input. The pass publishes
    /// `ready`, and the manifest holds the size of every file on disk. Until
    /// 15.11.2026 the pass refused: «preview inputs changed while
    /// publishing», and the element stayed `stale` with its pictures made.
    #[test]
    fn a_size_stamped_while_the_pass_made_its_pictures_does_not_refuse_the_publish() {
        let (_source, vault, conn) = setup();
        image::RgbImage::from_pixel(500, 1000, image::Rgb([10, 20, 30]))
            .save(vault.root().join("photo.png"))
            .unwrap();
        files::write_element_file(&vault, &image_element("Photo", "photo.png")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        let read = stored_manifest(&conn, "Photo");
        assert_eq!((read.preview_width, read.preview_height), (None, None));

        let stamped_meanwhile = std::rc::Rc::new(std::cell::Cell::new(false));
        let stamped = std::rc::Rc::clone(&stamped_meanwhile);
        let writer_vault = vault.clone();
        publish_hooks::before_next_publish(move |slug| {
            stamp_thumbnail_as_another_writer(&writer_vault, slug);
            let stored = stored_manifest(
                &db::open_or_create(&writer_vault.index_db_path()).unwrap(),
                slug,
            );
            stamped.set(stored.preview_width.is_some() && stored.tiles[0].preview_width.is_none());
        });
        let outcome = reconcile_preview_for_slug(&conn, &vault, "Photo")
            .unwrap()
            .unwrap();

        assert!(
            stamped_meanwhile.get(),
            "the other writer stamped the thumbnail's size before the publish"
        );
        assert_eq!(outcome.state, DerivedPreviewState::Ready);
        assert!(outcome.regenerated && outcome.state_changed);
        assert_eq!(stored_state(&conn, "Photo"), ("ready".to_string(), None));
        assert_manifest_holds_the_sizes_on_disk(&conn, &vault, "Photo");
    }

    /// The same for an element the pass cannot make ready: the kind of the wait
    /// is published over a manifest another writer stamped meanwhile. The
    /// picture is one only the browser decodes, and the other writer stamps
    /// the size of the text placeholder that stands at the thumbnail's place.
    #[test]
    fn a_size_stamped_meanwhile_does_not_refuse_the_publish_of_a_wait() {
        let (_source, vault, conn) = setup();
        std::fs::write(
            vault.root().join("modern.avif"),
            b"\x00\x00\x00\x1cftypavif-not-decodable",
        )
        .unwrap();
        files::write_element_file(&vault, &image_element("Modern", "modern.avif")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        let read = stored_manifest(&conn, "Modern");
        assert_eq!((read.preview_width, read.preview_height), (None, None));

        let writer_vault = vault.clone();
        publish_hooks::before_next_publish(move |slug| {
            stamp_thumbnail_as_another_writer(&writer_vault, slug);
        });
        let outcome = reconcile_preview_for_slug(&conn, &vault, "Modern")
            .unwrap()
            .unwrap();

        let stamped = stored_manifest(&conn, "Modern");
        assert!(
            stamped.preview_width.is_some() && stamped.preview_height.is_some(),
            "the other writer stamped the placeholder's size before the publish"
        );
        assert_eq!(outcome.state, DerivedPreviewState::Failed);
        assert_eq!(
            stored_state(&conn, "Modern"),
            ("failed".to_string(), Some("browser_decode_required".to_string()))
        );
    }

    /// A plan that changed while the pass made its pictures still refuses
    /// the publish: the pictures of the pass are not the pictures the index
    /// names now, and the element keeps the state the change gave it.
    #[test]
    fn a_plan_changed_while_the_pass_made_its_pictures_refuses_the_publish() {
        let (_source, vault, conn) = setup();
        image::RgbImage::from_pixel(64, 48, image::Rgb([10, 20, 30]))
            .save(vault.root().join("photo.png"))
            .unwrap();
        files::write_element_file(&vault, &image_element("Photo", "photo.png")).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let writer_vault = vault.clone();
        publish_hooks::before_next_publish(move |slug| {
            let other = db::open_or_create(&writer_vault.index_db_path()).unwrap();
            let moved = other
                .execute(
                    "UPDATE elements
                     SET preview_manifest = replace(preview_manifest, 'Photo.preview-1.jpg', 'Photo.preview-2.jpg')
                     WHERE slug = ?1",
                    [slug],
                )
                .unwrap();
            assert_eq!(moved, 1);
        });
        let refused = reconcile_preview_for_slug(&conn, &vault, "Photo").unwrap_err();

        assert_eq!(
            refused.to_string(),
            "preview inputs changed while publishing: Photo"
        );
        assert_eq!(stored_state(&conn, "Photo"), ("stale".to_string(), None));
        let stored = stored_manifest(&conn, "Photo");
        assert_eq!(
            stored.tiles[0].preview_path.as_deref(),
            Some("Photo.preview-2.jpg")
        );
        assert_eq!(
            (stored.tiles[0].preview_width, stored.tiles[0].preview_height),
            (None, None),
            "a refused publish writes nothing"
        );
    }

    #[test]
    fn stale_worker_cannot_publish_ready_after_manifest_changes() {
        let (_source, vault, conn) = setup();
        let element = image_element("Photo", "photo.png");
        let image = image::RgbImage::from_pixel(16, 16, image::Rgb([10, 20, 30]));
        image.save(vault.root().join("photo.png")).unwrap();
        files::write_element_file(&vault, &element).unwrap();
        reconcile::reconcile_vault(&conn, &vault).unwrap();

        let old_manifest: String = conn
            .query_row(
                "SELECT preview_manifest FROM elements WHERE slug = 'Photo'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let source_stamp: String = conn
            .query_row(
                "SELECT source_stamp FROM source_index_state WHERE slug = 'Photo'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        conn.execute(
            "UPDATE elements
             SET preview_manifest = replace(preview_manifest, 'Photo.preview-1.jpg', 'Photo.preview-2.jpg'),
                 preview_state = 'stale'
             WHERE slug = 'Photo'",
            [],
        )
        .unwrap();

        let publish = update_preview_state(
            &conn,
            "Photo",
            DerivedPreviewState::Ready,
            Some(&source_stamp),
            None,
            Some(&old_manifest),
        );
        assert!(publish.is_err());
        let state: String = conn
            .query_row(
                "SELECT preview_state FROM elements WHERE slug = 'Photo'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state, "stale");
    }

    #[test]
    fn planned_manifest_uses_derived_paths_for_every_tile() {
        let (_source, vault, conn) = setup();
        let mut element = image_element("Gallery", "unused.txt");
        element.frontmatter.frontmatter_type = FrontmatterType::Article;
        element.frontmatter.file = None;
        element.body = "![[a.jpg]]\n\n![[b.jpg]]".to_string();
        std::fs::write(vault.root().join("a.jpg"), b"a").unwrap();
        std::fs::write(vault.root().join("b.jpg"), b"b").unwrap();
        index::upsert_element(&conn, &element, Some(vault.root())).unwrap();
        let raw: String = conn
            .query_row(
                "SELECT preview_manifest FROM elements WHERE slug = 'Gallery'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let manifest: FeedPreviewManifest = serde_json::from_str(&raw).unwrap();

        assert_eq!(manifest.kind, FeedPreviewKind::Composite);
        assert_eq!(
            manifest
                .tiles
                .iter()
                .filter_map(|tile| tile.preview_path.as_deref())
                .collect::<Vec<_>>(),
            vec!["Gallery.preview-1.jpg", "Gallery.preview-2.jpg"]
        );
    }
}
