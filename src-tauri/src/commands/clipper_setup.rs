// Installing the browser clipper without a terminal.
//
// The clipper needs two installed runtime parts: an extension in a stable
// Application Support directory and a native messaging host the browser may
// launch from one path that every build keeps. Both ship in the app bundle
// and are refreshed without touching a user's vault.
//
// See SPEC_ONBOARDING.md О5–О7.

use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::commands::state::CommandError;
use crate::storage::clipper_connection::DEV_EXTENSION_ID;
use crate::tool_process::{YTDLP_DIRECTORY, YTDLP_EXECUTABLE};

use crate::clipper_registration::{BrowserTarget, BROWSERS, HOST_NAME};
use crate::runtime_installation::{
    install_binary, install_lock as runtime_install_lock, probe_runtime_host,
    MANAGED_RUNTIME_DIRECTORY,
};
use crate::runtime_installation::{
    InstallDecision as RuntimeInstallDecision, PolicyError as RuntimePolicyError,
};
const RUNTIME_MANIFEST_SCHEMA_VERSION: u32 = 1;
const INTEGRITY_CHECK_INTERVAL_SECONDS: u64 = 7 * 24 * 60 * 60;
const RUNTIME_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeComponentManifest {
    sha256: String,
    bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeBuildManifest {
    schema_version: u32,
    build_profile: String,
    app_version: String,
    #[serde(default)]
    native_host_build_id: Option<String>,
    native_host: RuntimeComponentManifest,
    extension: RuntimeComponentManifest,
    ytdlp: Option<RuntimeComponentManifest>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeInstallMarker {
    manifest: RuntimeBuildManifest,
    verified_at_unix_seconds: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum RuntimeInstallStage {
    Prepared,
    HostActivated,
    ExtensionActivated,
    LegacyExtensionRetained,
    LegacyExtensionActivated,
    Registered,
    FilesVerified,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeInstallJournal {
    schema_version: u32,
    package_id: String,
    candidate: RuntimeBuildManifest,
    previous: Option<RuntimeInstallMarker>,
    /// Only a recognized, explicitly adopted stable legacy payload is replaced.
    #[serde(default)]
    legacy_extension_previous: Option<RuntimeComponentManifest>,
    stage: RuntimeInstallStage,
}

fn legacy_extension_path(parent: &Path) -> std::io::Result<PathBuf> {
    if parent.file_name() != Some(std::ffi::OsStr::new(MANAGED_RUNTIME_DIRECTORY)) {
        return Err(std::io::Error::other(
            "legacy activation requires the managed runtime owner",
        ));
    }
    let clipper = parent
        .parent()
        .ok_or_else(|| std::io::Error::other("runtime owner has no parent"))?;
    for path in [parent, clipper] {
        if std::fs::symlink_metadata(path)?.file_type().is_symlink() {
            return Err(std::io::Error::other(
                "legacy activation refuses a redirected runtime owner",
            ));
        }
    }
    Ok(clipper.join("extension"))
}

/// The worker wrapper of an extension build: it only imports `background.js`.
/// Must match `WORKER_WRAPPER_SOURCE` in `scripts/clipper-extension-payload.mjs`.
const WORKER_WRAPPER_SOURCE: &[u8] = b"importScripts(\"background.js\");\n";

/// Whether the manifest's worker is Mine's: `background.js` itself, as builds
/// before 13.10.2026 have it, or the build's own wrapper `worker-<version>.js`
/// that only imports it. Each build names its worker after its version, since
/// Chromium keeps a registered worker whose address did not change
/// (SPEC_CLIPPER.md, К4).
fn recognized_worker(root: &Path, manifest: &serde_json::Value) -> bool {
    let Some(worker) = manifest["background"]["service_worker"].as_str() else {
        return false;
    };
    if worker == "background.js" {
        return true;
    }
    let Some(version) = manifest["version"].as_str() else {
        return false;
    };
    let numeric = version
        .split('.')
        .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()));
    let path = root.join(worker);
    numeric
        && worker == format!("worker-{version}.js")
        && std::fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.file_type().is_file())
        && std::fs::read(&path).is_ok_and(|bytes| bytes == WORKER_WRAPPER_SOURCE)
}

fn recognized_extension(root: &Path, host_name: &str) -> bool {
    use base64::Engine;
    let Some(manifest) = std::fs::read(root.join("manifest.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    else {
        return false;
    };
    if manifest["manifest_version"] != 3
        || manifest["name"] != "Mine"
        || !recognized_worker(root, &manifest)
    {
        return false;
    }
    let Some(key) = manifest["key"]
        .as_str()
        .and_then(|key| base64::engine::general_purpose::STANDARD.decode(key).ok())
    else {
        return false;
    };
    let digest = Sha256::digest(key);
    let id: String = digest[..16]
        .iter()
        .flat_map(|byte| {
            [
                char::from(b'a' + (byte >> 4)),
                char::from(b'a' + (byte & 15)),
            ]
        })
        .collect();
    id == DEV_EXTENSION_ID
        && std::fs::read_to_string(root.join("background.js")).is_ok_and(|worker| {
            worker
                .lines()
                .any(|line| line.trim() == format!("const HOST_NAME = \"{host_name}\";"))
        })
}

fn plan_legacy_extension(
    parent: &Path,
    candidate: &RuntimeBuildManifest,
) -> std::io::Result<Option<RuntimeComponentManifest>> {
    // Other callers/tests may use isolated owners, but cannot adopt arbitrary paths.
    if parent.file_name() != Some(std::ffi::OsStr::new(MANAGED_RUNTIME_DIRECTORY)) {
        return Ok(None);
    }
    let destination = legacy_extension_path(parent)?;
    match std::fs::symlink_metadata(&destination) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
        Ok(metadata) if !metadata.is_dir() => {
            return Err(std::io::Error::other(
                "foreign legacy extension path preserved",
            ))
        }
        Ok(_) => {}
    }
    let actual = extension_manifest(&destination)
        .ok_or_else(|| std::io::Error::other("unverifiable legacy extension preserved"))?;
    let previously_adopted = read_runtime_journal(parent)?.is_some_and(|journal| {
        journal.legacy_extension_previous.is_some() && journal.candidate.extension == actual
    }) || written_by_mine(parent, &actual);
    let recognized = recognized_extension(&destination, "com.localarena.clipper")
        || (previously_adopted && recognized_extension(&destination, HOST_NAME));
    if !recognized {
        return Err(std::io::Error::other(
            "unrecognized legacy extension payload preserved",
        ));
    }
    let bytes = serde_json::to_vec(candidate).map_err(std::io::Error::other)?;
    let source = parent
        .join("packages")
        .join(format!("{:x}", Sha256::digest(bytes)))
        .join("extension");
    if !recognized_extension(&source, HOST_NAME) {
        return Err(std::io::Error::other(
            "candidate extension cannot preserve the fixed browser identity",
        ));
    }
    Ok(Some(actual))
}

/// What Mine last wrote into the adopted `clipper/extension`, kept beside the
/// install journal: the journal of the next installation replaces the one
/// that adopted the folder, and an installation that could be neither
/// finished nor rolled back sets its journal aside (SPEC_DEEP_AUDIT.md,
/// Е4.10).
const ADOPTED_EXTENSION_RECORD: &str = "adopted-extension.json";

fn record_adopted_extension(parent: &Path, written: &RuntimeComponentManifest) -> std::io::Result<()> {
    write_runtime_json(&parent.join(ADOPTED_EXTENSION_RECORD), written)
}

/// Whether the adopted folder holds exactly what Mine wrote there: the
/// payload its record names, or the extension of a Mine package, which only
/// Mine copies there. Before 13.10.2026 only the latest install journal
/// proved it, and once that journal was gone every self-repair refused the
/// folder (SPEC_DEEP_AUDIT.md, Е4.10).
fn written_by_mine(parent: &Path, actual: &RuntimeComponentManifest) -> bool {
    let recorded = std::fs::read(parent.join(ADOPTED_EXTENSION_RECORD))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<RuntimeComponentManifest>(&bytes).ok());
    if recorded.as_ref() == Some(actual) {
        return true;
    }
    let Ok(packages) = std::fs::read_dir(parent.join("packages")) else {
        return false;
    };
    packages.flatten().any(|package| {
        let extension = package.path().join("extension");
        extension.join("manifest.json").is_file()
            && extension_manifest(&extension).as_ref() == Some(actual)
    })
}

fn activate_legacy_extension(
    parent: &Path,
    journal: &mut RuntimeInstallJournal,
    checkpoint: &mut impl FnMut(RuntimeInstallStage) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let Some(previous) = journal.legacy_extension_previous.clone() else {
        return Ok(());
    };
    let destination = legacy_extension_path(parent)?;
    let source = parent
        .join("packages")
        .join(&journal.package_id)
        .join("extension");
    if !recognized_extension(&source, HOST_NAME) {
        return Err(std::io::Error::other(
            "legacy activation candidate identity mismatch",
        ));
    }
    let actual = extension_manifest(&destination)
        .ok_or_else(|| std::io::Error::other("legacy activation target disappeared or changed"))?;
    let retained = destination
        .parent()
        .unwrap()
        .join("retained")
        .join(format!("extension-{}", previous.sha256));
    if actual == previous {
        retain_extension(&destination)?;
    } else if actual != journal.candidate.extension {
        return Err(std::io::Error::other(
            "legacy activation target changed; foreign contents preserved",
        ));
    }
    if extension_manifest(&retained).as_ref() != Some(&previous) {
        return Err(std::io::Error::other(
            "legacy activation backup is missing or damaged; target preserved",
        ));
    }
    checkpoint(RuntimeInstallStage::LegacyExtensionRetained)?;
    if actual != journal.candidate.extension {
        install_extension_directory_checked(&source, &destination, Some(&previous))?;
    }
    if extension_manifest(&destination).as_ref() != Some(&journal.candidate.extension) {
        return Err(std::io::Error::other(
            "legacy stable payload readback failed",
        ));
    }
    record_adopted_extension(parent, &journal.candidate.extension)?;
    // Injection here covers a crash after the exchange but before journal advance.
    checkpoint(RuntimeInstallStage::LegacyExtensionActivated)?;
    journal.stage = RuntimeInstallStage::LegacyExtensionActivated;
    write_runtime_json(&parent.join("install-journal.json"), journal)
}

fn restore_legacy_extension(parent: &Path, journal: &RuntimeInstallJournal) -> std::io::Result<()> {
    let Some(previous) = &journal.legacy_extension_previous else {
        return Ok(());
    };
    let destination = legacy_extension_path(parent)?;
    let actual = extension_manifest(&destination)
        .ok_or_else(|| std::io::Error::other("legacy rollback target changed"))?;
    if actual == *previous {
        return Ok(());
    }
    if actual != journal.candidate.extension {
        return Err(std::io::Error::other(
            "legacy rollback refuses changed contents",
        ));
    }
    let retained = destination
        .parent()
        .unwrap()
        .join("retained")
        .join(format!("extension-{}", previous.sha256));
    if extension_manifest(&retained).as_ref() != Some(previous) {
        return Err(std::io::Error::other(
            "legacy rollback backup failed verification",
        ));
    }
    install_extension_directory_checked(&retained, &destination, Some(&journal.candidate.extension))?;
    record_adopted_extension(parent, previous)
}

fn write_runtime_json<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    let bytes = serde_json::to_vec_pretty(value).map_err(std::io::Error::other)?;
    crate::storage::files::write_atomically(path, &bytes).map_err(std::io::Error::other)
}

fn read_runtime_journal(parent: &Path) -> std::io::Result<Option<RuntimeInstallJournal>> {
    let bytes = match std::fs::read(parent.join("install-journal.json")) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let journal: RuntimeInstallJournal = serde_json::from_slice(&bytes).map_err(|error| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("unknown or damaged install journal preserved: {error}"),
        )
    })?;
    if journal.schema_version != RUNTIME_MANIFEST_SCHEMA_VERSION
        || journal.candidate.schema_version != RUNTIME_MANIFEST_SCHEMA_VERSION
        || journal.package_id.len() != 64
        || !journal
            .package_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "unknown install journal format preserved",
        ));
    }
    let expected_id = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&journal.candidate).map_err(std::io::Error::other)?)
    );
    if journal.package_id != expected_id {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "install journal package identity differs from its manifest and was preserved",
        ));
    }
    Ok(Some(journal))
}

fn runtime_package_matches(parent: &Path, manifest: &RuntimeBuildManifest) -> bool {
    file_manifest(&parent.join("native-host")).as_ref() == Some(&manifest.native_host)
        && executable_with_size(&parent.join("native-host"), manifest.native_host.bytes)
        && extension_manifest(&parent.join("extension")).as_ref() == Some(&manifest.extension)
        && manifest
            .ytdlp
            .as_ref()
            .is_none_or(|expected| ytdlp_matches(&parent.join(YTDLP_DIRECTORY), expected))
}

fn flush_payload_tree(root: &Path) -> std::io::Result<()> {
    let mut directories = std::collections::BTreeSet::new();
    for relative in payload_files(root)? {
        let path = root.join(relative);
        std::fs::File::open(&path)?.sync_all()?;
        let mut parent = path.parent();
        while let Some(directory) = parent {
            if !directory.starts_with(root) {
                break;
            }
            directories.insert(directory.to_path_buf());
            parent = directory.parent();
        }
    }
    for directory in directories.into_iter().rev() {
        std::fs::File::open(directory)?.sync_all()?;
    }
    Ok(())
}

/// The helper browsers launch, at one path for every build: `native-host` in
/// the installation owner `parent`, with its `yt-dlp` beside it. macOS keeps
/// the privacy permissions of a bare executable by its path and code
/// requirement, so a path per package made every update a new program that
/// asked for Desktop and iCloud Drive again, and the clipper waited for the
/// answer (SPEC_ONBOARDING.md, О5, «Постоянный путь помощника»). Packages
/// stay the verified sources this path is installed and rolled back from.
fn registered_helper(parent: &Path) -> PathBuf {
    parent.join("native-host")
}

/// The name of the immutable package that holds `manifest`'s runtime.
fn runtime_package_id(manifest: &RuntimeBuildManifest) -> std::io::Result<String> {
    let bytes = serde_json::to_vec(manifest).map_err(std::io::Error::other)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn prepare_runtime_package(
    parent: &Path,
    manifest: &RuntimeBuildManifest,
    host_source: &Path,
    extension_source: &Path,
    video_source: Option<&Path>,
) -> std::io::Result<String> {
    let package_id = runtime_package_id(manifest)?;
    let packages = parent.join("packages");
    std::fs::create_dir_all(&packages)?;
    let destination = packages.join(&package_id);
    let existing = std::fs::symlink_metadata(&destination).is_ok();
    if existing && runtime_package_matches(&destination, manifest) {
        return Ok(package_id);
    }
    let staged = tempfile::Builder::new()
        .prefix(".preparing-")
        .tempdir_in(&packages)?;
    install_binary(host_source, &staged.path().join("native-host"))?;
    std::fs::create_dir(staged.path().join("extension"))?;
    copy_payload_tree(extension_source, &staged.path().join("extension"))?;
    flush_payload_tree(&staged.path().join("extension"))?;
    if manifest.ytdlp.is_some() {
        let source = video_source.ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "the runtime manifest requires a missing yt-dlp component",
            )
        })?;
        // The unpacked yt-dlp directory (SPEC_ONBOARDING.md, О8.1).
        let staged_ytdlp = staged.path().join(YTDLP_DIRECTORY);
        std::fs::create_dir(&staged_ytdlp)?;
        copy_payload_tree(source, &staged_ytdlp)?;
        flush_payload_tree(&staged_ytdlp)?;
    }
    write_runtime_json(&staged.path().join("manifest.json"), manifest)?;
    if !runtime_package_matches(staged.path(), manifest) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "runtime package bytes do not match the bundled manifest",
        ));
    }
    std::fs::File::open(staged.path())?.sync_all()?;
    if existing {
        // A package of this id holds exactly this manifest, and the bundle has
        // just been verified to match it. A package that no longer does
        // (changed bytes, a lost executable bit) is replaced in one step, so
        // the path browsers launch never goes missing, and its damaged copy is
        // set aside (SPEC_AUDIT_FIXES.md, Б3.6; SPEC_ONBOARDING.md, О5).
        atomic_swap_directories(staged.path(), &destination)?;
        let damaged = staged.keep();
        if let Err(error) = quarantine_package(parent, &damaged, &package_id) {
            // The package is whole again; the damaged copy stays under its
            // `.preparing-` name, which no installation reads.
            log::warn!("damaged clipper package {package_id} left at {}: {error}", damaged.display());
        }
    } else {
        std::fs::rename(staged.path(), &destination)?;
    }
    std::fs::File::open(&packages)?.sync_all()?;
    Ok(package_id)
}

/// Keep a damaged package out of the way for diagnosis: one copy per package
/// id, so a helper damaged again and again cannot fill the disk.
fn quarantine_package(parent: &Path, damaged: &Path, package_id: &str) -> std::io::Result<()> {
    let quarantine = parent.join("quarantine");
    std::fs::create_dir_all(&quarantine)?;
    let target = quarantine.join(package_id);
    match std::fs::symlink_metadata(&target) {
        // An older damaged copy of the same package: the newer one says more.
        Ok(metadata) if metadata.is_dir() => std::fs::remove_dir_all(&target)?,
        Ok(_) => std::fs::remove_file(&target)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    std::fs::rename(damaged, &target)?;
    std::fs::File::open(&quarantine)?.sync_all()
}

fn apply_runtime_journal(
    parent: &Path,
    journal: &mut RuntimeInstallJournal,
    mut register: impl FnMut(&Path) -> std::io::Result<()>,
    mut checkpoint: impl FnMut(RuntimeInstallStage) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let package = parent.join("packages").join(&journal.package_id);
    if !runtime_package_matches(&package, &journal.candidate) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "pending runtime package failed verification; working resources and journal preserved",
        ));
    }
    // Replaying every step is deliberate: a process can stop after an atomic
    // resource replacement and before publishing the next journal stage.
    checkpoint(RuntimeInstallStage::Prepared)?;
    // The helper browsers launch keeps one path across builds: its file is
    // replaced by one rename, and a process still running the old file keeps
    // its inode (SPEC_ONBOARDING.md, О5, «Постоянный путь помощника»).
    let host = registered_helper(parent);
    if !installed_binary_matches(&package.join("native-host"), &host) {
        install_binary(&package.join("native-host"), &host)?;
    }
    if let Some(expected) = journal.candidate.ytdlp.as_ref() {
        if !ytdlp_matches(&parent.join(YTDLP_DIRECTORY), expected) {
            install_ytdlp_directory(&package.join(YTDLP_DIRECTORY), parent)?;
            // The helper runs this copy, beside itself: its slow first start
            // is Mine's, not the clipper's.
            warm_ytdlp(parent);
        }
    }
    journal.stage = RuntimeInstallStage::HostActivated;
    write_runtime_json(&parent.join("install-journal.json"), journal)?;
    checkpoint(journal.stage)?;
    if !installed_extension_matches(&package.join("extension"), &parent.join("extension")) {
        install_extension_directory(&package.join("extension"), &parent.join("extension"))?;
    }
    journal.stage = RuntimeInstallStage::ExtensionActivated;
    write_runtime_json(&parent.join("install-journal.json"), journal)?;
    checkpoint(journal.stage)?;
    activate_legacy_extension(parent, journal, &mut checkpoint)?;
    register(&host)?;
    journal.stage = RuntimeInstallStage::Registered;
    write_runtime_json(&parent.join("install-journal.json"), journal)?;
    checkpoint(journal.stage)?;
    if journal.legacy_extension_previous.is_some()
        && extension_manifest(&legacy_extension_path(parent)?).as_ref()
            != Some(&journal.candidate.extension)
    {
        return Err(std::io::Error::other(
            "legacy extension changed before installation verification",
        ));
    }
    if !runtime_package_matches(parent, &journal.candidate) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "runtime activation bytes could not be verified; journal retained",
        ));
    }
    // This attests files only. A live extension/host handshake proves activation.
    write_runtime_json(
        &parent.join("runtime-install.json"),
        &RuntimeInstallMarker {
            manifest: journal.candidate.clone(),
            verified_at_unix_seconds: unix_seconds_now(),
        },
    )?;
    journal.stage = RuntimeInstallStage::FilesVerified;
    write_runtime_json(&parent.join("install-journal.json"), journal)?;
    checkpoint(journal.stage)?;
    Ok(())
}

#[cfg(test)]
fn install_runtime_from_sources(
    parent: &Path,
    candidate: RuntimeBuildManifest,
    host: &Path,
    extension: &Path,
    video: Option<&Path>,
    register: impl FnMut(&Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    install_runtime_from_sources_with_probe(
        parent,
        candidate,
        host,
        extension,
        video,
        register,
        |_, _| Ok(()),
    )
    .map(|_| ())
}

fn install_runtime_from_sources_with_probe(
    parent: &Path,
    candidate: RuntimeBuildManifest,
    host: &Path,
    extension: &Path,
    video: Option<&Path>,
    mut register: impl FnMut(&Path) -> std::io::Result<()>,
    mut probe: impl FnMut(&Path, &RuntimeBuildManifest) -> std::io::Result<()>,
) -> std::io::Result<ActiveRuntime> {
    let _writer = crate::storage::source_mutation::begin_write().map_err(std::io::Error::other)?;
    let _lock = runtime_install_lock(parent)?;
    let abandoned = settle_unfinished_install(parent, &mut register, &mut probe)?;
    let active = install_or_reuse_runtime(
        parent,
        candidate,
        host,
        extension,
        video,
        &mut register,
        &mut probe,
    )?;
    if let Some(abandoned) = abandoned.filter(|package_id| *package_id != active.package) {
        // Browsers now launch the repaired runtime; the package the
        // interrupted installation left is kept aside for diagnosis.
        let damaged = parent.join("packages").join(&abandoned);
        if std::fs::symlink_metadata(&damaged).is_ok() {
            if let Err(error) = quarantine_package(parent, &damaged, &abandoned) {
                log::warn!("damaged clipper package {abandoned} left in place: {error}");
            }
        }
    }
    prune_runtime_packages(parent);
    Ok(active)
}

/// Remove the helper packages and retained copies that are neither the
/// current runtime nor the previous verified one (SPEC_DEEP_AUDIT.md, Н14,
/// Е4.7): until 13.10.2026 every build stayed, 3.2 GB on one Mac. Runs
/// under the installation lock, only after a verified installation whose
/// journal names the runtime the marker does; anything else is left. The
/// CLI's packages in the same folder (`cli-manifest.json`) and unknown
/// folders stay. Browsers launch the registered helper outside the packages;
/// a helper one of them still runs from a package of an installation before
/// 14.10.2026 answers its next request with `host_replaced`: the
/// registrations name another file (SPEC_CLIPPER.md, К4).
fn prune_runtime_packages(parent: &Path) {
    let current = match std::fs::read(parent.join("runtime-install.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<RuntimeInstallMarker>(&bytes).ok())
    {
        Some(marker) => marker.manifest,
        None => return,
    };
    let Ok(Some(journal)) = read_runtime_journal(parent) else {
        return;
    };
    if journal.stage != RuntimeInstallStage::FilesVerified || journal.candidate != current {
        return;
    }
    let previous = journal.previous.map(|marker| marker.manifest);
    let package_id = |manifest: &RuntimeBuildManifest| {
        serde_json::to_vec(manifest).map(|bytes| format!("{:x}", Sha256::digest(bytes)))
    };
    let mut kept = vec![journal.package_id.clone()];
    for manifest in std::iter::once(&current).chain(previous.iter()) {
        match package_id(manifest) {
            Ok(id) => kept.push(id),
            Err(_) => return,
        }
    }
    let remove = |path: &Path| match std::fs::remove_dir_all(path).or_else(|_| std::fs::remove_file(path)) {
        Ok(()) => log::info!("removed retired clipper runtime {}", path.display()),
        Err(error) => log::warn!("retired clipper runtime {} stays: {error}", path.display()),
    };

    if let Ok(packages) = std::fs::read_dir(parent.join("packages")) {
        for entry in packages.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let abandoned_preparation =
                name.starts_with(".preparing-") && !name.starts_with(".preparing-cli-");
            let helper_package = path.join("native-host").is_file() && path.join("manifest.json").is_file();
            if !kept.contains(&name) && (abandoned_preparation || helper_package) {
                remove(&path);
            }
        }
    }

    // The copies retained before each replacement: those of the kept
    // runtimes stay, with the adopted folder's previous payload.
    let kept_hosts: Vec<&str> = std::iter::once(&current)
        .chain(previous.iter())
        .map(|manifest| manifest.native_host.sha256.as_str())
        .collect();
    let mut kept_extensions: Vec<&str> = std::iter::once(&current)
        .chain(previous.iter())
        .map(|manifest| manifest.extension.sha256.as_str())
        .collect();
    if let Some(legacy) = &journal.legacy_extension_previous {
        kept_extensions.push(legacy.sha256.as_str());
    }
    let retained_folders = [parent.join("retained"), parent.parent().map_or_else(PathBuf::new, |clipper| clipper.join("retained"))];
    for folder in retained_folders.iter().filter(|folder| !folder.as_os_str().is_empty()) {
        let Ok(entries) = std::fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let stays = if let Some(sha) = name.strip_prefix("native-host-") {
                kept_hosts.contains(&sha)
            } else if let Some(sha) = name.strip_prefix("extension-") {
                kept_extensions.contains(&sha)
            } else {
                // A single-file `yt-dlp` an older installation retained, or
                // a copy whose retention never finished.
                !(name.starts_with("yt-dlp-") || name.starts_with(".retaining-"))
            };
            if !stays {
                remove(&entry.path());
            }
        }
    }
}

/// Finish or undo an installation a previous run left unfinished. Returns the
/// package of an unfinished installation that could be neither finished nor
/// rolled back, which the installation from the bundle then replaces.
///
/// A package that still verifies and starts is activated. Otherwise the last
/// verified runtime is restored, and the call fails so the caller learns
/// the candidate was refused. Without one (a first installation, or a
/// previous package damaged as well) the bundle is the only source to repair
/// from: the failed journal is kept as a record and set aside, and the
/// caller installs from the bundle, instead of refusing the same way on
/// every self-repair pass until someone deletes the journal by hand
/// (`SPEC_ONBOARDING.md`, О5; `SPEC_AUDIT_FIXES.md`, В2.4).
fn settle_unfinished_install(
    parent: &Path,
    register: &mut impl FnMut(&Path) -> std::io::Result<()>,
    probe: &mut impl FnMut(&Path, &RuntimeBuildManifest) -> std::io::Result<()>,
) -> std::io::Result<Option<String>> {
    let Some(mut journal) = read_runtime_journal(parent)? else {
        return Ok(None);
    };
    if journal.stage == RuntimeInstallStage::FilesVerified {
        return Ok(None);
    }
    let package = parent.join("packages").join(&journal.package_id);
    if runtime_package_matches(&package, &journal.candidate)
        && probe(&package.join("native-host"), &journal.candidate).is_ok()
    {
        apply_runtime_journal(parent, &mut journal, &mut *register, |_| Ok(()))?;
        return Ok(None);
    }
    let failed_record = parent.join(format!("failed-install-{}.json", journal.package_id));
    if let Some(previous) = verified_previous(parent, &journal, probe)? {
        write_runtime_json(&failed_record, &journal)?;
        restore_legacy_extension(parent, &journal)?;
        // The rollback puts the last verified helper back at the registered
        // path before it renews the registrations; source documents and
        // operation journals never roll back.
        let mut rollback = RuntimeInstallJournal {
            schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
            legacy_extension_previous: journal
                .legacy_extension_previous
                .clone()
                .filter(|extension| *extension == previous.candidate.extension),
            ..previous
        };
        write_runtime_json(&parent.join("install-journal.json"), &rollback)?;
        apply_runtime_journal(parent, &mut rollback, &mut *register, |_| Ok(()))?;
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "pending runtime package failed verification; the previous verified runtime was restored and the failed journal was preserved"));
    }
    write_runtime_json(&failed_record, &journal)?;
    restore_legacy_extension(parent, &journal)?;
    std::fs::remove_file(parent.join("install-journal.json"))?;
    std::fs::File::open(parent)?.sync_all()?;
    log::warn!(
        "unfinished clipper installation {} failed verification with no verified runtime to restore; reinstalling from the bundle",
        journal.package_id
    );
    Ok(Some(journal.package_id))
}

/// The runtime an unfinished installation replaced, as a journal that
/// reactivates it, when its package still verifies and starts.
fn verified_previous(
    parent: &Path,
    journal: &RuntimeInstallJournal,
    probe: &mut impl FnMut(&Path, &RuntimeBuildManifest) -> std::io::Result<()>,
) -> std::io::Result<Option<RuntimeInstallJournal>> {
    let Some(previous) = &journal.previous else {
        return Ok(None);
    };
    let package_id = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&previous.manifest).map_err(std::io::Error::other)?)
    );
    let package = parent.join("packages").join(&package_id);
    if !runtime_package_matches(&package, &previous.manifest)
        || probe(&package.join("native-host"), &previous.manifest).is_err()
    {
        return Ok(None);
    }
    Ok(Some(RuntimeInstallJournal {
        schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
        package_id,
        candidate: previous.manifest.clone(),
        previous: None,
        legacy_extension_previous: None,
        stage: RuntimeInstallStage::Prepared,
    }))
}

/// Install `candidate` from the bundle, or keep a newer installed runtime.
/// Returns the package browsers launch afterwards and how it came to be.
fn install_or_reuse_runtime(
    parent: &Path,
    candidate: RuntimeBuildManifest,
    host: &Path,
    extension: &Path,
    video: Option<&Path>,
    register: &mut impl FnMut(&Path) -> std::io::Result<()>,
    probe: &mut impl FnMut(&Path, &RuntimeBuildManifest) -> std::io::Result<()>,
) -> std::io::Result<ActiveRuntime> {
    let marker = match std::fs::read(parent.join("runtime-install.json")) {
        Ok(bytes) => Some(
            serde_json::from_slice::<RuntimeInstallMarker>(&bytes).map_err(|error| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("unknown runtime marker preserved: {error}"),
                )
            })?,
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    let decision = runtime_install_decision(marker.as_ref(), &candidate)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    if decision == RuntimeInstallDecision::ReuseNewer {
        let installed = marker
            .as_ref()
            .ok_or_else(|| std::io::Error::other("runtime marker disappeared"))?;
        if !runtime_package_matches(parent, &installed.manifest) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "the newer runtime failed verification and was preserved without downgrade",
            ));
        }
        let package_id = runtime_package_id(&installed.manifest)?;
        let package = parent.join("packages").join(&package_id);
        if !runtime_package_matches(&package, &installed.manifest) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "the newer immutable runtime package is unavailable and was not downgraded",
            ));
        }
        probe(&registered_helper(parent), &installed.manifest)?;
        let legacy_extension_previous = plan_legacy_extension(parent, &installed.manifest)?;
        if legacy_extension_previous.is_some() {
            let mut journal = RuntimeInstallJournal {
                schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
                package_id: package_id.clone(),
                candidate: installed.manifest.clone(),
                previous: marker.clone(),
                legacy_extension_previous,
                stage: RuntimeInstallStage::Prepared,
            };
            write_runtime_json(&parent.join("install-journal.json"), &journal)?;
            apply_runtime_journal(parent, &mut journal, &mut *register, |_| Ok(()))?;
        } else {
            register(&registered_helper(parent))?;
        }
        return Ok(ActiveRuntime {
            package: package_id,
            change: RuntimeChange::KeptNewer,
        });
    }
    let change = match &marker {
        Some(installed) if installed.manifest == candidate => RuntimeChange::Reverified,
        Some(installed) => RuntimeChange::Installed {
            replaced: Some(runtime_package_id(&installed.manifest)?),
        },
        None => RuntimeChange::Installed { replaced: None },
    };
    let package_id = prepare_runtime_package(parent, &candidate, host, extension, video)?;
    probe(
        &parent
            .join("packages")
            .join(&package_id)
            .join("native-host"),
        &candidate,
    )?;
    let legacy_extension_previous = plan_legacy_extension(parent, &candidate)?;
    let mut journal = RuntimeInstallJournal {
        schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
        package_id: package_id.clone(),
        candidate,
        previous: marker,
        legacy_extension_previous,
        stage: RuntimeInstallStage::Prepared,
    };
    write_runtime_json(&parent.join("install-journal.json"), &journal)?;
    apply_runtime_journal(parent, &mut journal, &mut *register, |_| Ok(()))?;
    Ok(ActiveRuntime {
        package: package_id,
        change,
    })
}

fn verify_candidate_launch(host: &Path, manifest: &RuntimeBuildManifest) -> std::io::Result<()> {
    let expected = manifest.native_host_build_id.as_deref().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "candidate package has no declared helper build identity",
        )
    })?;
    probe_runtime_host(
        host,
        &manifest.app_version,
        Some(expected),
        RUNTIME_PROBE_TIMEOUT,
    )
    .map(|_| ())
}

/// How long the first start of a freshly installed `yt-dlp` may take.
const YTDLP_WARM_DEADLINE: std::time::Duration = std::time::Duration::from_secs(120);

/// Start the `yt-dlp` in `parent` once, so its slow first start is Mine's,
/// not the clipper's (SPEC_ONBOARDING.md, О8.1). Measured 07.10.2026: the first
/// `--version` of a freshly written copy took 14 s, every later one 0.2 s,
/// from any process; the first start writes nothing into the directory. The
/// outcome is logged only: a tool that will not start is reported to the
/// clipper by the helper's own check (SPEC_CLIPPER.md, 3d, В5), and the
/// helper is installed either way.
fn warm_ytdlp(parent: &Path) {
    let running = crate::tool_process::RunningTools::new();
    let started = std::time::Instant::now();
    match crate::tool_process::run_with_deadline(
        std::process::Command::new(crate::tool_process::ytdlp_in(parent)).arg("--version"),
        YTDLP_WARM_DEADLINE,
        &running,
    ) {
        Ok(output) => log::info!(
            "clipper yt-dlp {} started in {} ms",
            output.stdout.trim(),
            started.elapsed().as_millis()
        ),
        Err(failure) => log::warn!("clipper yt-dlp did not start: {failure}"),
    }
}

/// Explicit developer inputs share the shipped application's installation policy.
pub struct DevelopmentRuntimeInputs {
    /// The compiled helper, supplied by the developer build command.
    pub native_host: PathBuf,
    /// The complete built browser payload, never a source checkout fragment.
    pub extension: PathBuf,
    /// Optional unpacked `yt-dlp` directory; when supplied, its tree is part of
    /// the package (SPEC_ONBOARDING.md, О8.1).
    pub ytdlp: Option<PathBuf>,
    /// App support root; source vaults are never accepted as installer targets.
    pub app_data_dir: PathBuf,
    /// Semantic app version; development replacement is explicit in this API.
    pub app_version: String,
}

/// File installation evidence; live browser activation is a separate handshake.
#[derive(Debug, Serialize)]
pub struct DevelopmentRuntimeReport {
    /// The helper path browsers are registered with, the same for every build.
    pub host_path: PathBuf,
    /// Stable managed developer payload path.
    pub extension_path: PathBuf,
    /// Actual installed semantic version after the no-downgrade decision.
    pub app_version: String,
    /// Installation does not itself attest a running browser component.
    pub activation_verified: bool,
}

/// Developer installation errors preserve working packages and pending journals.
#[derive(Debug, thiserror::Error)]
pub enum RuntimeInstallationError {
    /// A source component could not be fingerprinted before preparation.
    #[error("runtime component cannot be read: {0}")]
    MissingComponent(PathBuf),
    /// An installation or registration step could not be completed safely.
    #[error("runtime installation did not complete: {0}")]
    Installation(#[from] std::io::Error),
}

/// Install an explicitly requested developer build without launching the app UI.
/// Uses the same lock, immutable package, durable journal and registration as Mine.
pub fn install_development_runtime(
    inputs: DevelopmentRuntimeInputs,
) -> Result<DevelopmentRuntimeReport, RuntimeInstallationError> {
    let identity = probe_runtime_host(
        &inputs.native_host,
        &inputs.app_version,
        None,
        RUNTIME_PROBE_TIMEOUT,
    )?;
    let candidate = RuntimeBuildManifest {
        schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
        build_profile: "debug".into(),
        app_version: inputs.app_version,
        native_host_build_id: Some(identity.build_id),
        native_host: file_manifest(&inputs.native_host).ok_or_else(|| {
            RuntimeInstallationError::MissingComponent(inputs.native_host.clone())
        })?,
        extension: extension_manifest(&inputs.extension)
            .ok_or_else(|| RuntimeInstallationError::MissingComponent(inputs.extension.clone()))?,
        ytdlp: inputs
            .ytdlp
            .as_ref()
            .map(|path| {
                ytdlp_manifest(path)
                    .ok_or_else(|| RuntimeInstallationError::MissingComponent(path.clone()))
            })
            .transpose()?,
    };
    let parent = inputs
        .app_data_dir
        .join("clipper")
        .join(MANAGED_RUNTIME_DIRECTORY);
    install_runtime_from_sources_with_probe(
        &parent,
        candidate,
        &inputs.native_host,
        &inputs.extension,
        inputs.ytdlp.as_deref(),
        |host| {
            register_browser_manifests(host)
                .map_err(|error| std::io::Error::other(error.to_string()))
        },
        verify_candidate_launch,
    )?;
    let marker: RuntimeInstallMarker =
        serde_json::from_slice(&std::fs::read(parent.join("runtime-install.json"))?)
            .map_err(std::io::Error::other)?;
    Ok(DevelopmentRuntimeReport {
        host_path: registered_helper(&parent),
        extension_path: parent.join("extension"),
        app_version: marker.manifest.app_version,
        activation_verified: false,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeMaintenanceMode {
    FastRegistration,
    VerifiedInstallation,
}

impl RuntimeMaintenanceMode {
    pub fn as_trace_label(self) -> &'static str {
        match self {
            Self::FastRegistration => "fast_registration",
            Self::VerifiedInstallation => "verified_installation",
        }
    }
}

/// The runtime browsers launch after a maintenance pass, and what the pass
/// did to get there: Mine's log names it for every pass (SPEC_ONBOARDING.md,
/// О5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveRuntime {
    /// The package the browser registrations name.
    pub package: String,
    pub change: RuntimeChange,
}

/// What a maintenance pass changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeChange {
    /// This build's runtime was in place and its helper starts; only the
    /// browser registrations were renewed.
    InPlace,
    /// This build's package and extension copies were installed over the
    /// runtime of the package `replaced`, or where there was none.
    Installed { replaced: Option<String> },
    /// This build's runtime was installed already; its files were written
    /// and verified again (a part was missing, or the weekly check was due).
    Reverified,
    /// An installed runtime newer than this build's stays: no downgrade.
    KeptNewer,
}

impl ActiveRuntime {
    pub fn mode(&self) -> RuntimeMaintenanceMode {
        match self.change {
            RuntimeChange::InPlace => RuntimeMaintenanceMode::FastRegistration,
            _ => RuntimeMaintenanceMode::VerifiedInstallation,
        }
    }

    /// The pass in a few words, for one line of Mine's log.
    pub fn describe(&self) -> String {
        let package = &self.package;
        match &self.change {
            RuntimeChange::InPlace => {
                format!("this build's helper package {package} is installed and starts; browsers registered")
            }
            RuntimeChange::Installed { replaced: Some(replaced) } => format!(
                "installed this build's helper package {package} with its extension copies, replacing {replaced}"
            ),
            RuntimeChange::Installed { replaced: None } => {
                format!("installed this build's helper package {package} with its extension copies")
            }
            RuntimeChange::Reverified => format!(
                "this build's helper package {package} was installed already; its files were written and verified again"
            ),
            RuntimeChange::KeptNewer => {
                format!("kept the newer installed helper package {package}; this build's is older")
            }
        }
    }
}

fn unix_seconds_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs())
}

/// Compare actual bytes, not only app version or a stale installation stamp.
fn file_fingerprint(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    Some(format!("{:x}", hash.finalize()))
}

fn file_manifest(path: &Path) -> Option<RuntimeComponentManifest> {
    Some(RuntimeComponentManifest {
        sha256: file_fingerprint(path)?,
        bytes: std::fs::metadata(path).ok()?.len(),
    })
}

fn installed_binary_matches(source: &Path, destination: &Path) -> bool {
    let Some(expected) = file_fingerprint(source) else {
        return false;
    };
    if file_fingerprint(destination).as_deref() != Some(expected.as_str()) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(destination)
            .is_ok_and(|metadata| metadata.permissions().mode() & 0o100 != 0)
    }
    #[cfg(not(unix))]
    true
}

/// The files of a payload tree, the extension or the unpacked `yt-dlp`, in
/// path order. A symlink anywhere refuses the tree.
fn payload_files(root: &Path) -> std::io::Result<Vec<PathBuf>> {
    if !std::fs::symlink_metadata(root)?.is_dir() {
        return Err(std::io::Error::other(
            "payload root must be a real directory",
        ));
    }
    fn collect(root: &Path, directory: &Path, files: &mut Vec<PathBuf>) -> std::io::Result<()> {
        let mut entries = std::fs::read_dir(directory)?.collect::<Result<Vec<_>, _>>()?;
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let file_type = entry.file_type()?;
            if file_type.is_symlink() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "runtime payload contains a symlink: {}",
                        entry.path().display()
                    ),
                ));
            }
            if file_type.is_dir() {
                collect(root, &entry.path(), files)?;
            } else if file_type.is_file() {
                let relative = entry
                    .path()
                    .strip_prefix(root)
                    .map_err(std::io::Error::other)?
                    .to_path_buf();
                files.push(relative);
            }
        }
        Ok(())
    }

    let mut files = Vec::new();
    collect(root, root, &mut files)?;
    Ok(files)
}

/// Digest of a payload tree: every file's path, length and bytes, in path
/// order; `None` without the file the tree cannot work without. The build
/// hashes the same way (`scripts/build-clipper-runtime-manifest.mjs`).
fn tree_fingerprint(root: &Path, required: &str) -> Option<String> {
    let files = payload_files(root).ok()?;
    if files.is_empty() || !files.iter().any(|path| path == Path::new(required)) {
        return None;
    }
    let mut hash = Sha256::new();
    for relative in files {
        let bytes = std::fs::read(root.join(&relative)).ok()?;
        hash.update(relative.to_string_lossy().as_bytes());
        hash.update([0]);
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(bytes);
    }
    Some(format!("{:x}", hash.finalize()))
}

fn tree_manifest(root: &Path, required: &str) -> Option<RuntimeComponentManifest> {
    let files = payload_files(root).ok()?;
    let bytes = files.iter().try_fold(0u64, |total, relative| {
        std::fs::metadata(root.join(relative))
            .ok()
            .and_then(|metadata| total.checked_add(metadata.len()))
    })?;
    Some(RuntimeComponentManifest {
        sha256: tree_fingerprint(root, required)?,
        bytes,
    })
}

fn extension_fingerprint(root: &Path) -> Option<String> {
    tree_fingerprint(root, "manifest.json")
}

fn extension_manifest(root: &Path) -> Option<RuntimeComponentManifest> {
    tree_manifest(root, "manifest.json")
}

/// The unpacked `yt-dlp` directory: its launcher is the file it needs
/// (SPEC_ONBOARDING.md, О8.1).
fn ytdlp_manifest(root: &Path) -> Option<RuntimeComponentManifest> {
    tree_manifest(root, YTDLP_EXECUTABLE)
}

/// The `yt-dlp` directory holds exactly the bundle's tree and its launcher can
/// be started.
fn ytdlp_matches(root: &Path, expected: &RuntimeComponentManifest) -> bool {
    ytdlp_manifest(root).as_ref() == Some(expected) && launcher_is_executable(root)
}

fn launcher_is_executable(root: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(root.join(YTDLP_EXECUTABLE)) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.is_file() && metadata.permissions().mode() & 0o100 != 0
    }
    #[cfg(not(unix))]
    metadata.is_file()
}

/// The files of a tree with their lengths: what the periodic upkeep compares,
/// cheaply, against the bundle. Bytes are compared when a package is
/// installed (SPEC_ONBOARDING.md, О5, О8.1).
fn tree_shape(root: &Path) -> Option<Vec<(PathBuf, u64)>> {
    payload_files(root)
        .ok()?
        .into_iter()
        .map(|relative| {
            let length = std::fs::metadata(root.join(&relative)).ok()?.len();
            Some((relative, length))
        })
        .collect()
}

/// Install the unpacked `yt-dlp` beside the managed helper in one step: a
/// staged copy is verified, then swapped in, so the path the helper reads
/// never holds half a tree. A single-file `yt-dlp` an older installation left
/// beside it is removed: it is the build that unpacks at run time.
fn install_ytdlp_directory(source: &Path, parent: &Path) -> std::io::Result<()> {
    let destination = parent.join(YTDLP_DIRECTORY);
    let transaction = tempfile::Builder::new()
        .prefix(".yt-dlp-")
        .tempdir_in(parent)?;
    let staged = transaction.path().join("new");
    std::fs::create_dir(&staged)?;
    copy_payload_tree(source, &staged)?;
    flush_payload_tree(&staged)?;
    if tree_fingerprint(&staged, YTDLP_EXECUTABLE) != tree_fingerprint(source, YTDLP_EXECUTABLE)
        || !launcher_is_executable(&staged)
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "staged yt-dlp differs from the bundle",
        ));
    }
    match std::fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_dir() => atomic_swap_directories(&staged, &destination)?,
        Ok(_) => {
            std::fs::remove_file(&destination)?;
            std::fs::rename(&staged, &destination)?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::rename(&staged, &destination)?;
        }
        Err(error) => return Err(error),
    }
    let legacy = parent.join(YTDLP_EXECUTABLE);
    if std::fs::symlink_metadata(&legacy).is_ok_and(|metadata| metadata.is_file()) {
        std::fs::remove_file(&legacy)?;
    }
    std::fs::File::open(parent)?.sync_all()
}

fn installed_extension_matches(source: &Path, destination: &Path) -> bool {
    extension_fingerprint(source).is_some_and(|expected| {
        extension_fingerprint(destination).as_deref() == Some(expected.as_str())
    })
}

fn copy_payload_tree(source: &Path, destination: &Path) -> std::io::Result<()> {
    for relative in payload_files(source)? {
        let target = destination.join(&relative);
        let parent = target
            .parent()
            .ok_or_else(|| std::io::Error::other("extension file has no parent"))?;
        std::fs::create_dir_all(parent)?;
        std::fs::copy(source.join(relative), target)?;
    }
    Ok(())
}

fn install_extension_directory(source: &Path, destination: &Path) -> std::io::Result<()> {
    install_extension_directory_checked(source, destination, None)
}

fn install_extension_directory_checked(
    source: &Path,
    destination: &Path,
    expected_previous: Option<&RuntimeComponentManifest>,
) -> std::io::Result<()> {
    let parent = destination
        .parent()
        .ok_or_else(|| std::io::Error::other("extension directory has no parent"))?;
    std::fs::create_dir_all(parent)?;
    if destination.exists() {
        retain_extension(destination)?;
    }
    let transaction = tempfile::Builder::new()
        .prefix(".clipper-extension-")
        .tempdir_in(parent)?;
    let staged = transaction.path().join("new");
    std::fs::create_dir(&staged)?;
    copy_payload_tree(source, &staged)?;
    flush_payload_tree(&staged)?;
    if !installed_extension_matches(source, &staged) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "staged extension payload differs from the bundle",
        ));
    }
    if expected_previous
        .is_some_and(|expected| extension_manifest(destination).as_ref() != Some(expected))
    {
        return Err(std::io::Error::other(
            "legacy extension changed before atomic activation",
        ));
    }
    if destination.exists() {
        atomic_swap_directories(&staged, destination)?;
        if expected_previous
            .is_some_and(|expected| extension_manifest(&staged).as_ref() != Some(expected))
        {
            // An old installer does not participate in our lock. Restore an
            // unexpected exchanged tree if possible, otherwise retain both.
            if installed_extension_matches(source, destination) {
                if let Err(error) = atomic_swap_directories(&staged, destination) {
                    let _ = transaction.keep();
                    return Err(error);
                }
                std::fs::File::open(parent)?.sync_all()?;
            } else {
                let _ = transaction.keep();
            }
            return Err(std::io::Error::other(
                "concurrent legacy replacement preserved; activation refused",
            ));
        }
    } else {
        std::fs::rename(&staged, destination)?;
    }
    std::fs::File::open(parent)?.sync_all()?;
    Ok(())
}

/// Exchange two existing directories in one step: `destination` gets the
/// staged tree, and the staged path keeps the one it replaced.
#[cfg(target_os = "macos")]
fn atomic_swap_directories(staged: &Path, destination: &Path) -> std::io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    const RENAME_SWAP: u32 = 0x0000_0002;
    unsafe extern "C" {
        fn renamex_np(
            from: *const std::ffi::c_char,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> std::ffi::c_int;
    }
    let from =
        std::ffi::CString::new(staged.as_os_str().as_bytes()).map_err(std::io::Error::other)?;
    let to = std::ffi::CString::new(destination.as_os_str().as_bytes())
        .map_err(std::io::Error::other)?;
    // Both C strings are NUL terminated and live across the call. Darwin's
    // RENAME_SWAP exchanges existing directories atomically, retaining the old
    // tree at the staged path; the separately verified retained copy survives.
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), RENAME_SWAP) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn atomic_swap_directories(_staged: &Path, _destination: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "atomic managed runtime activation is supported on macOS",
    ))
}

fn retain_extension(destination: &Path) -> std::io::Result<()> {
    let fingerprint = extension_fingerprint(destination).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "installed extension cannot be verified for retention",
        )
    })?;
    let parent = destination
        .parent()
        .ok_or_else(|| std::io::Error::other("extension directory has no parent"))?;
    let retained = parent
        .join("retained")
        .join(format!("extension-{fingerprint}"));
    if retained.exists() {
        if installed_extension_matches(destination, &retained) {
            return Ok(());
        }
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "retained extension has changed",
        ));
    }
    let retention_root = retained
        .parent()
        .ok_or_else(|| std::io::Error::other("retention directory has no parent"))?;
    std::fs::create_dir_all(retention_root)?;
    let staged = tempfile::Builder::new()
        .prefix(".retaining-")
        .tempdir_in(retention_root)?;
    copy_payload_tree(destination, staged.path())?;
    flush_payload_tree(staged.path())?;
    if !installed_extension_matches(destination, staged.path()) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "retained extension verification failed",
        ));
    }
    std::fs::rename(staged.path(), &retained)?;
    std::fs::File::open(
        retained
            .parent()
            .ok_or_else(|| std::io::Error::other("retention directory has no parent"))?,
    )?
    .sync_all()?;
    Ok(())
}

fn runtime_install_decision(
    installed: Option<&RuntimeInstallMarker>,
    candidate: &RuntimeBuildManifest,
) -> Result<RuntimeInstallDecision, RuntimePolicyError> {
    crate::runtime_installation::install_decision(
        installed.map(|value| {
            (
                value.manifest.schema_version,
                value.manifest.app_version.as_str(),
            )
        }),
        &candidate.app_version,
        installed.is_some_and(|value| {
            // Profile describes how installation was requested, not different
            // payload bytes. Keep every version, schema and component field.
            let mut identity = value.manifest.clone();
            identity.build_profile.clone_from(&candidate.build_profile);
            identity == *candidate
        }),
        is_development_profile(&candidate.build_profile),
    )
}

/// Development builds, `tauri dev` (`debug`) and local ad-hoc bundles
/// (`local`), may replace an installed runtime of the same version; public
/// packages (`release`) may not (SPEC_DISTRIBUTION.md, D8).
fn is_development_profile(profile: &str) -> bool {
    matches!(profile, "debug" | "local")
}

fn bundled_host_path() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("native-host")))
        .filter(|path| path.is_file())
}

/// The bundle's unpacked `yt-dlp` directory (SPEC_ONBOARDING.md, О8.1).
fn bundled_ytdlp_path(executable: &Path) -> Option<PathBuf> {
    let resources = executable.parent()?.parent()?.join("Resources");
    Some(resources.join("binaries").join(YTDLP_DIRECTORY))
        .filter(|directory| directory.join(YTDLP_EXECUTABLE).is_file())
}

fn bundled_extension_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .resource_dir()
        .ok()
        .map(|resources| resources.join("clipper-extension"))
        .filter(|path| path.join("manifest.json").is_file())
}

fn host_manifest(destination: &Path) -> serde_json::Value {
    serde_json::json!({
        "name": HOST_NAME,
        "description": "Mine web clipper native messaging host",
        "path": destination.to_string_lossy(),
        "type": "stdio",
        "allowed_origins": [format!("chrome-extension://{DEV_EXTENSION_ID}/")],
    })
}

fn manifest_is_registered(path: &Path, destination: &Path) -> bool {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .is_some_and(|value| value == host_manifest(destination))
}

/// The helper browsers are registered with ([`registered_helper`]).
fn host_binary_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::Internal(format!("no app data dir: {e}")))?
        .join("clipper");
    Ok(registered_helper(&dir.join(MANAGED_RUNTIME_DIRECTORY)))
}

fn installed_extension_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    Ok(host_binary_path(app)?
        .parent()
        .ok_or_else(|| CommandError::Internal("clipper directory has no parent".into()))?
        .join("extension"))
}

fn runtime_build_manifest_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .resource_dir()
        .ok()
        .map(|resources| resources.join("clipper-runtime-manifest.json"))
        .filter(|path| path.is_file())
}

fn runtime_build_manifest(app: &AppHandle) -> Result<RuntimeBuildManifest, CommandError> {
    if let Some(path) = runtime_build_manifest_path(app) {
        let bundled = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<RuntimeBuildManifest>(&bytes).ok());
        if let Some(manifest) = bundled {
            // A release binary carries a public package or a local ad-hoc
            // build sealed as `local` (SPEC_DISTRIBUTION.md, D8).
            let profile_matches = if cfg!(debug_assertions) {
                manifest.build_profile == "debug"
            } else {
                matches!(manifest.build_profile.as_str(), "release" | "local")
            };
            let current = manifest.schema_version == RUNTIME_MANIFEST_SCHEMA_VERSION
                && profile_matches
                && manifest.app_version == app.package_info().version.to_string()
                && manifest.native_host_build_id.is_some();
            if current {
                return Ok(manifest);
            }
        }
        if !cfg!(debug_assertions) {
            return Err(CommandError::Internal(
                "clipper runtime manifest is invalid or differs from the app".into(),
            ));
        }
        log::info!("using development clipper manifest fallback");
    }
    if !cfg!(debug_assertions) {
        return Err(CommandError::Internal(
            "release clipper runtime manifest is missing; developer fallback is not permitted"
                .into(),
        ));
    }

    // `tauri dev` has no bundle hook. It may hash after first paint, but never
    // on the startup critical path. Production bundles always ship the file.
    let native_host_path = bundled_host_path().ok_or_else(|| {
        CommandError::Internal("clipper host is missing from the app bundle".into())
    })?;
    let extension_path = bundled_extension_path(app).ok_or_else(|| {
        CommandError::Internal("clipper extension is missing from the app bundle".into())
    })?;
    let executable = std::env::current_exe()
        .map_err(|error| CommandError::Internal(format!("no current executable: {error}")))?;
    let identity = probe_runtime_host(
        &native_host_path,
        &app.package_info().version.to_string(),
        None,
        RUNTIME_PROBE_TIMEOUT,
    )
    .map_err(|error| CommandError::Internal(format!("development helper probe failed: {error}")))?;
    Ok(RuntimeBuildManifest {
        schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
        build_profile: "debug".into(),
        app_version: app.package_info().version.to_string(),
        native_host_build_id: Some(identity.build_id),
        native_host: file_manifest(&native_host_path).ok_or_else(|| {
            CommandError::Internal("failed to fingerprint bundled clipper host".into())
        })?,
        extension: extension_manifest(&extension_path).ok_or_else(|| {
            CommandError::Internal("failed to fingerprint bundled clipper extension".into())
        })?,
        ytdlp: bundled_ytdlp_path(&executable).and_then(|path| ytdlp_manifest(&path)),
    })
}

fn read_runtime_marker_file(path: &Path) -> Result<Option<RuntimeInstallMarker>, CommandError> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|error| {
            CommandError::Internal(format!(
                "runtime marker is unreadable or unknown and has been preserved: {error}"
            ))
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(CommandError::Internal(format!(
            "runtime marker could not be read: {error}"
        ))),
    }
}

fn executable_with_size(path: &Path, expected_bytes: u64) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() || metadata.len() != expected_bytes {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o100 != 0
    }
    #[cfg(not(unix))]
    true
}

fn runtime_components_present(parent: &Path, manifest: &RuntimeBuildManifest) -> bool {
    let host = parent.join("native-host");
    if !executable_with_size(&host, manifest.native_host.bytes) {
        return false;
    }
    let extension = parent.join("extension");
    let extension_bytes = payload_files(&extension).ok().and_then(|files| {
        files.iter().try_fold(0u64, |total, relative| {
            std::fs::metadata(extension.join(relative))
                .ok()
                .and_then(|metadata| total.checked_add(metadata.len()))
        })
    });
    if !extension.join("manifest.json").is_file()
        || extension_bytes != Some(manifest.extension.bytes)
    {
        return false;
    }
    manifest.ytdlp.as_ref().is_none_or(|component| {
        host.parent().is_some_and(|parent| {
            let directory = parent.join(YTDLP_DIRECTORY);
            launcher_is_executable(&directory)
                && tree_shape(&directory)
                    .is_some_and(|files| files.iter().map(|(_, length)| length).sum::<u64>() == component.bytes)
        })
    })
}

fn marker_allows_fast_registration(
    marker: Option<&RuntimeInstallMarker>,
    manifest: &RuntimeBuildManifest,
    now: u64,
) -> bool {
    marker.is_some_and(|marker| {
        marker.manifest == *manifest
            && now.saturating_sub(marker.verified_at_unix_seconds)
                <= INTEGRITY_CHECK_INTERVAL_SECONDS
    })
}

use crate::clipper_registration::library_dir;

fn manifest_path(browser: &BrowserTarget) -> Option<PathBuf> {
    Some(crate::clipper_registration::manifest_path(&library_dir()?, browser))
}

/// Whether a browser is installed, judged by its data directory's parent.
fn browser_detected(browser: &BrowserTarget) -> bool {
    let Some(library) = library_dir() else {
        return false;
    };
    let dir = library.join(browser.manifest_dir);
    // The NativeMessagingHosts directory may not exist yet even when the
    // browser does, so check the level above it.
    dir.parent().is_some_and(Path::exists)
}

fn register_browser_manifests(destination: &Path) -> Result<(), CommandError> {
    let manifest = host_manifest(destination);
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|e| CommandError::Internal(format!("failed to build manifest: {e}")))?;

    let mut registration_errors = Vec::new();
    for browser in BROWSERS {
        if !browser_detected(browser) {
            continue;
        }
        let Some(path) = manifest_path(browser) else {
            continue;
        };
        if let Some(dir) = path.parent() {
            if let Err(e) = std::fs::create_dir_all(dir) {
                registration_errors.push(format!("{}: {e}", browser.label));
                continue;
            }
        }
        if !manifest_is_registered(&path, destination) {
            if let Err(e) = crate::storage::files::write_atomically(&path, &manifest_bytes) {
                registration_errors.push(format!("{}: {e:#}", browser.label));
            }
        }
    }
    if registration_errors.is_empty() {
        Ok(())
    } else {
        Err(CommandError::Internal(format!(
            "helper installed; browser registration failed: {}",
            registration_errors.join("; ")
        )))
    }
}

/// Where a maintenance pass takes this build's runtime from and where it
/// keeps the installed one (SPEC_ONBOARDING.md, О5).
struct RuntimeSite {
    /// This build's runtime manifest.
    manifest: RuntimeBuildManifest,
    bundled_host: PathBuf,
    bundled_extension: PathBuf,
    /// The bundle's unpacked `yt-dlp`, when this build carries one.
    bundled_ytdlp: Option<PathBuf>,
    /// The installation owner, `clipper/managed-v1`.
    parent: PathBuf,
}

fn runtime_site(app: &AppHandle) -> Result<RuntimeSite, CommandError> {
    // Tauri bundles every binary target of this crate next to the app
    // executable, so the host is already inside the .app and installing it is
    // a copy. Declaring it as a bundle resource instead would make the build
    // script depend on its own output.
    let manifest = runtime_build_manifest(app)?;
    let bundled_host = bundled_host_path().ok_or_else(|| {
        CommandError::Internal("clipper host is missing from the app bundle".into())
    })?;
    let bundled_extension = bundled_extension_path(app).ok_or_else(|| {
        CommandError::Internal("clipper extension is missing from the app bundle".into())
    })?;
    let parent = host_binary_path(app)?
        .parent()
        .ok_or_else(|| CommandError::Internal("clipper directory has no parent".into()))?
        .to_path_buf();
    Ok(RuntimeSite {
        manifest,
        bundled_host,
        bundled_extension,
        bundled_ytdlp: std::env::current_exe()
            .ok()
            .and_then(|exe| bundled_ytdlp_path(&exe)),
        parent,
    })
}

/// Register the helper `host` with every browser found on this Mac.
fn register_browsers(host: &Path) -> std::io::Result<()> {
    register_browser_manifests(host).map_err(|error| std::io::Error::other(error.to_string()))
}

/// Maintain the installed clipper after first paint. A current installation
/// reads its marker and metadata, then probes the registered immutable helper.
/// Full byte verification runs on changes, missing parts and the weekly pass.
pub fn maintain_installed_runtime(app: &AppHandle) -> Result<ActiveRuntime, CommandError> {
    maintain_runtime(&runtime_site(app)?, register_browsers, verify_candidate_launch)
}

/// [`maintain_installed_runtime`] at `site`, registering with `register` and
/// starting helpers with `probe`.
fn maintain_runtime(
    site: &RuntimeSite,
    mut register: impl FnMut(&Path) -> std::io::Result<()>,
    mut probe: impl FnMut(&Path, &RuntimeBuildManifest) -> std::io::Result<()>,
) -> Result<ActiveRuntime, CommandError> {
    let parent = site.parent.as_path();
    let manifest = &site.manifest;
    let marker = read_runtime_marker_file(&parent.join("runtime-install.json"))?;
    let pending = read_runtime_journal(parent)
        .map_err(|error| CommandError::Internal(error.to_string()))?
        .is_some_and(|journal| journal.stage != RuntimeInstallStage::FilesVerified);
    if marker_allows_fast_registration(marker.as_ref(), manifest, unix_seconds_now())
        && runtime_components_present(parent, manifest)
        && !pending
        && parent
            .parent()
            .is_none_or(|clipper| std::fs::symlink_metadata(clipper.join("extension")).is_err())
    {
        let _writer = crate::storage::source_mutation::begin_write()
            .map_err(|error| CommandError::Internal(error.to_string()))?;
        let _lock = runtime_install_lock(parent).map_err(|error| {
            CommandError::Internal(format!(
                "another runtime installation is active or its lock is unavailable: {error}"
            ))
        })?;
        // The marker names this build's manifest, installed at the path the
        // browsers are registered with.
        let package = runtime_package_id(manifest)
            .map_err(|error| CommandError::Internal(error.to_string()))?;
        let registered = registered_helper(parent);
        match probe(&registered, manifest) {
            Ok(()) => {
                register(&registered).map_err(|error| CommandError::Internal(error.to_string()))?;
                prune_runtime_packages(parent);
                return Ok(ActiveRuntime {
                    package,
                    change: RuntimeChange::InPlace,
                });
            }
            // The registered helper no longer starts: it is damaged.
            // The verified installation below rebuilds it from the bundle
            // (SPEC_AUDIT_FIXES.md, Б3.6); the locks are released first.
            Err(error) => log::warn!("installed helper launch probe failed, repairing: {error}"),
        }
    }

    install_runtime(site, register, probe)
}

/// Install this build's runtime at `site` (see [`install_clipper_runtime`]).
fn install_runtime(
    site: &RuntimeSite,
    register: impl FnMut(&Path) -> std::io::Result<()>,
    probe: impl FnMut(&Path, &RuntimeBuildManifest) -> std::io::Result<()>,
) -> Result<ActiveRuntime, CommandError> {
    std::fs::create_dir_all(&site.parent)
        .map_err(|e| CommandError::Internal(format!("failed to create clipper directory: {e}")))?;
    install_runtime_from_sources_with_probe(
        &site.parent,
        site.manifest.clone(),
        &site.bundled_host,
        &site.bundled_extension,
        site.bundled_ytdlp.as_deref(),
        register,
        probe,
    )
    .map_err(|error| {
        CommandError::Internal(format!("runtime installation remains recoverable: {error}"))
    })
}

/// What the periodic upkeep compares: the bundle against what browsers use.
struct RuntimeUpkeepPaths {
    bundled_host: PathBuf,
    bundled_extension: PathBuf,
    /// The helper the browser manifests name ([`registered_helper`]).
    installed_host: PathBuf,
    /// Every extension copy browsers may load ([`upkeep_extension_copies`]).
    installed_extensions: Vec<PathBuf>,
    /// The bundle's unpacked `yt-dlp`, when this build carries one.
    bundled_ytdlp: Option<PathBuf>,
    /// Manifests of the browsers found on this Mac, installed or not yet.
    browser_manifests: Vec<PathBuf>,
}

/// Whether browsers run exactly this build's helper and extension: the bytes
/// match the bundle, and every browser found names the helper (SPEC_ONBOARDING.md, О5).
/// The `yt-dlp` beside the registered helper must hold the bundle's files at
/// their lengths with a launcher that can start; its bytes, 80 MB, are compared
/// when its package is installed, not every 5 minutes (О8.1).
fn runtime_matches_bundle(paths: &RuntimeUpkeepPaths) -> bool {
    installed_binary_matches(&paths.bundled_host, &paths.installed_host)
        && paths
            .installed_extensions
            .iter()
            .all(|copy| installed_extension_matches(&paths.bundled_extension, copy))
        && paths.bundled_ytdlp.as_ref().is_none_or(|bundled| {
            let installed = paths
                .installed_host
                .parent()
                .map(|parent| parent.join(YTDLP_DIRECTORY));
            installed.is_some_and(|installed| {
                launcher_is_executable(&installed)
                    && tree_shape(bundled).is_some_and(|shape| tree_shape(&installed) == Some(shape))
            })
        })
        && paths
            .browser_manifests
            .iter()
            .all(|manifest| manifest_is_registered(manifest, &paths.installed_host))
}

/// The extension copies the upkeep compares with the bundle, given the
/// managed copy `managed`: the managed one, and the Mine extension adopted
/// from before managed packages (`clipper/extension`) when it is there. An
/// existing Load unpacked keeps loading the adopted copy, and the helper
/// reports the build both copies name (SPEC_DEEP_AUDIT.md, Е4.11). A folder
/// there that is not a Mine extension is not Mine's to repair.
fn upkeep_extension_copies(managed: &Path) -> Vec<PathBuf> {
    let mut copies = vec![managed.to_path_buf()];
    let adopted = managed
        .parent()
        .and_then(Path::parent)
        .map(|clipper| clipper.join("extension"));
    if let Some(adopted) = adopted.filter(|folder| crate::runtime_installation::is_mine_extension(folder)) {
        copies.push(adopted);
    }
    copies
}

/// `None` when this build carries no helper or extension: there is nothing
/// to repair with.
fn runtime_upkeep_paths(app: &AppHandle) -> Result<Option<RuntimeUpkeepPaths>, CommandError> {
    let (Some(bundled_host), Some(bundled_extension)) =
        (bundled_host_path(), bundled_extension_path(app))
    else {
        return Ok(None);
    };
    Ok(Some(RuntimeUpkeepPaths {
        bundled_host,
        bundled_extension,
        installed_host: host_binary_path(app)?,
        installed_extensions: upkeep_extension_copies(&installed_extension_path(app)?),
        bundled_ytdlp: std::env::current_exe()
            .ok()
            .and_then(|exe| bundled_ytdlp_path(&exe)),
        browser_manifests: BROWSERS
            .iter()
            .filter(|browser| browser_detected(browser))
            .filter_map(manifest_path)
            .collect(),
    }))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeUpkeep {
    /// Browsers run this build's helper and extension.
    Current,
    /// Something differed from this build and was installed again.
    Repaired(ActiveRuntime),
    /// The build has no helper to install; upkeep stops.
    NotBundled,
}

/// Keep the browsers on this build's helper while Mine runs, not only at
/// launch: a browser installed later, a helper replaced or damaged, a failed
/// installation are all repaired without a button (SPEC_ONBOARDING.md, О5).
pub fn keep_runtime_current(app: &AppHandle) -> Result<RuntimeUpkeep, CommandError> {
    let Some(paths) = runtime_upkeep_paths(app)? else {
        return Ok(RuntimeUpkeep::NotBundled);
    };
    if runtime_matches_bundle(&paths) {
        return Ok(RuntimeUpkeep::Current);
    }
    install_clipper_runtime(app).map(RuntimeUpkeep::Repaired)
}

/// The folder a browser loads once with Load unpacked; Mine keeps its
/// contents current (SPEC_ONBOARDING.md, О16).
#[tauri::command]
pub fn clipper_extension_folder(app: AppHandle) -> Result<String, CommandError> {
    Ok(installed_extension_path(&app)?.to_string_lossy().into_owned())
}

/// Install the host binary and register it with every browser found.
///
/// Idempotent: running it again refreshes the binary and the manifests, which
/// is exactly what an app update needs. A browser that is not installed is
/// skipped rather than reported as a failure.
pub fn install_clipper_runtime(app: &AppHandle) -> Result<ActiveRuntime, CommandError> {
    install_runtime(&runtime_site(app)?, register_browsers, verify_candidate_launch)
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn executable(path: &Path, bytes: &[u8]) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn extension_payload(root: &Path, script: &str) {
        std::fs::create_dir_all(root).unwrap();
        std::fs::write(root.join("manifest.json"), br#"{"name":"Mine"}"#).unwrap();
        std::fs::write(root.join("background.js"), script).unwrap();
    }

    /// A Mac where browsers run exactly this build's helper and extension.
    fn current_runtime(root: &Path) -> RuntimeUpkeepPaths {
        let paths = RuntimeUpkeepPaths {
            bundled_host: root.join("Mine.app/native-host"),
            bundled_extension: root.join("Mine.app/clipper-extension"),
            installed_host: root.join("clipper/managed-v1/native-host"),
            installed_extensions: vec![root.join("clipper/managed-v1/extension")],
            // A build without `yt-dlp`; the tool's own upkeep is tested below.
            bundled_ytdlp: None,
            browser_manifests: vec![root.join("Chrome/NativeMessagingHosts/com.mine.host.json")],
        };
        for host in [&paths.bundled_host, &paths.installed_host] {
            executable(host, b"THIS BUILD");
        }
        extension_payload(&paths.bundled_extension, "current()");
        extension_payload(&paths.installed_extensions[0], "current()");
        let manifest = &paths.browser_manifests[0];
        std::fs::create_dir_all(manifest.parent().unwrap()).unwrap();
        std::fs::write(
            manifest,
            serde_json::to_vec_pretty(&host_manifest(&paths.installed_host)).unwrap(),
        )
        .unwrap();
        paths
    }

    #[test]
    fn upkeep_leaves_a_current_runtime_alone() {
        let temp = TempDir::new().unwrap();
        assert!(runtime_matches_bundle(&current_runtime(temp.path())));
    }

    #[test]
    fn upkeep_repairs_a_helper_replaced_while_mine_runs() {
        // The case of 30.09.2026: a separately built helper was installed on
        // top of the one this build had registered.
        let temp = TempDir::new().unwrap();
        let paths = current_runtime(temp.path());
        executable(&paths.installed_host, b"ANOTHER BUILD");
        assert!(!runtime_matches_bundle(&paths));
    }

    /// 46.16: a registration of a helper inside a package, as installations
    /// before 14.10.2026 wrote it, is repaired to the one stable path.
    #[test]
    fn upkeep_moves_a_registration_of_a_package_to_the_stable_helper() {
        let temp = TempDir::new().unwrap();
        let paths = current_runtime(temp.path());
        let package = temp.path().join("clipper/managed-v1/packages/old/native-host");
        executable(&package, b"THIS BUILD");
        std::fs::write(
            &paths.browser_manifests[0],
            serde_json::to_vec_pretty(&host_manifest(&package)).unwrap(),
        )
        .unwrap();
        assert!(!runtime_matches_bundle(&paths));
    }

    #[test]
    fn upkeep_registers_a_browser_installed_while_mine_runs() {
        let temp = TempDir::new().unwrap();
        let mut paths = current_runtime(temp.path());
        paths
            .browser_manifests
            .push(temp.path().join("Arc/NativeMessagingHosts/com.mine.host.json"));
        assert!(!runtime_matches_bundle(&paths));
    }

    #[test]
    fn upkeep_repairs_a_stale_extension_copy_or_a_foreign_registration() {
        let temp = TempDir::new().unwrap();
        let paths = current_runtime(temp.path());
        extension_payload(&paths.installed_extensions[0], "older()");
        assert!(!runtime_matches_bundle(&paths));

        let paths = current_runtime(temp.path());
        std::fs::write(
            &paths.browser_manifests[0],
            serde_json::to_vec_pretty(&host_manifest(&temp.path().join("elsewhere/native-host")))
                .unwrap(),
        )
        .unwrap();
        assert!(!runtime_matches_bundle(&paths));
    }

    /// Е4.11: the copy an existing Load unpacked keeps loading
    /// (`clipper/extension`) is checked as the managed one is: a stale copy
    /// there is repaired. Before 13.10.2026 the upkeep looked at the managed
    /// copy only, while the helper reported the build of the adopted one.
    #[test]
    fn upkeep_checks_the_adopted_extension_copy_browsers_load() {
        let temp = TempDir::new().unwrap();
        let mut paths = current_runtime(temp.path());
        let managed = temp.path().join("clipper/managed-v1/extension");
        let adopted = temp.path().join("clipper/extension");
        extension_payload(&adopted, "older()");
        paths.installed_extensions = upkeep_extension_copies(&managed);
        assert!(!runtime_matches_bundle(&paths), "a stale adopted copy went unnoticed");

        extension_payload(&adopted, "current()");
        assert!(runtime_matches_bundle(&paths));
        std::fs::remove_dir_all(&adopted).unwrap();
        paths.installed_extensions = upkeep_extension_copies(&managed);
        assert!(runtime_matches_bundle(&paths), "a Mac without the adopted copy needs none");
    }

    #[test]
    fn helper_probe_is_bounded_and_rejects_wrong_identity_before_installation() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new().unwrap();
        let host = tmp.path().join("probe-helper");
        let identity = crate::runtime_protocol::RuntimeProbe {
            schema_version: 1,
            version: "1.2.3".into(),
            build_id: "a".repeat(64),
            commit: "test".into(),
            save_protocols: vec![2],
        };
        let write = |body: &str| {
            std::fs::write(&host, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&host, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        write(&format!(
            "printf '%s' '{}'",
            serde_json::to_string(&identity).unwrap()
        ));
        assert_eq!(
            probe_runtime_host(
                &host,
                "1.2.3",
                Some(&identity.build_id),
                std::time::Duration::from_secs(1)
            )
            .unwrap()
            .build_id,
            identity.build_id
        );
        assert!(
            probe_runtime_host(&host, "2.0.0", None, std::time::Duration::from_secs(1)).is_err()
        );
        assert!(probe_runtime_host(
            &host,
            "1.2.3",
            Some(&"b".repeat(64)),
            std::time::Duration::from_secs(1)
        )
        .is_err());
        write("exit 7");
        assert!(
            probe_runtime_host(&host, "1.2.3", None, std::time::Duration::from_secs(1)).is_err()
        );
        write("printf '%s' 'malformed'");
        assert!(
            probe_runtime_host(&host, "1.2.3", None, std::time::Duration::from_secs(1)).is_err()
        );
        write("while :; do :; done");
        assert_eq!(
            probe_runtime_host(&host, "1.2.3", None, std::time::Duration::from_millis(30))
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::TimedOut
        );
    }

    #[test]
    fn failed_candidate_launch_preserves_installed_marker_and_registration() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed-v1");
        let (old, old_manifest) = runtime_fixture(tmp.path(), "old", "1.0.0");
        install_runtime_from_sources(
            &parent,
            old_manifest,
            &old.join("native-host"),
            &old.join("extension"),
            Some(&old.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        let marker = std::fs::read(parent.join("runtime-install.json")).unwrap();
        let journal = std::fs::read(parent.join("install-journal.json")).unwrap();
        let binary = std::fs::read(parent.join("native-host")).unwrap();
        let (new, candidate) = runtime_fixture(tmp.path(), "new", "2.0.0");
        let mut registrations = 0;
        assert!(install_runtime_from_sources_with_probe(
            &parent,
            candidate,
            &new.join("native-host"),
            &new.join("extension"),
            Some(&new.join(YTDLP_DIRECTORY)),
            |_| {
                registrations += 1;
                Ok(())
            },
            |_, _| Err(std::io::Error::other("launch rejected"))
        )
        .is_err());
        assert_eq!(registrations, 0);
        assert_eq!(
            std::fs::read(parent.join("runtime-install.json")).unwrap(),
            marker
        );
        assert_eq!(
            std::fs::read(parent.join("install-journal.json")).unwrap(),
            journal
        );
        assert_eq!(std::fs::read(parent.join("native-host")).unwrap(), binary);
    }

    #[test]
    fn fingerprint_changes_when_the_bundled_host_is_rebuilt() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("native-host");
        std::fs::write(&path, b"first build").unwrap();
        let first = file_fingerprint(&path).unwrap();

        // Content changes matter even if version and file length are unchanged.
        std::fs::write(&path, b"a considerably longer second build").unwrap();
        let second = file_fingerprint(&path).unwrap();

        assert_ne!(first, second);
    }

    #[test]
    fn fingerprint_is_stable_for_an_untouched_file() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("native-host");
        std::fs::write(&path, b"build").unwrap();

        assert_eq!(file_fingerprint(&path), file_fingerprint(&path));
    }

    #[test]
    fn fingerprint_is_absent_for_a_missing_file() {
        let tmp = TempDir::new().unwrap();
        assert!(file_fingerprint(&tmp.path().join("nothing")).is_none());
    }

    fn manifest(version: &str) -> RuntimeBuildManifest {
        RuntimeBuildManifest {
            schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
            build_profile: "release".into(),
            app_version: version.into(),
            native_host_build_id: Some("a".repeat(64)),
            native_host: RuntimeComponentManifest {
                sha256: "host".into(),
                bytes: 10,
            },
            extension: RuntimeComponentManifest {
                sha256: "extension".into(),
                bytes: 20,
            },
            ytdlp: Some(RuntimeComponentManifest {
                sha256: "video".into(),
                bytes: 30,
            }),
        }
    }

    fn runtime_fixture(root: &Path, name: &str, version: &str) -> (PathBuf, RuntimeBuildManifest) {
        let source = root.join(name);
        std::fs::create_dir_all(source.join("extension/dist")).unwrap();
        std::fs::write(source.join("native-host"), format!("host {name}")).unwrap();
        // The unpacked yt-dlp: its launcher and its Python (SPEC_ONBOARDING.md, О8.1).
        std::fs::create_dir_all(source.join(YTDLP_DIRECTORY).join("_internal")).unwrap();
        std::fs::write(source.join(YTDLP_DIRECTORY).join(YTDLP_EXECUTABLE), format!("video {name}")).unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                source.join(YTDLP_DIRECTORY).join(YTDLP_EXECUTABLE),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
        }
        std::fs::write(source.join(YTDLP_DIRECTORY).join("_internal/Python"), format!("python {name}")).unwrap();
        std::fs::write(
            source.join("extension/manifest.json"),
            format!("manifest {name}"),
        )
        .unwrap();
        std::fs::write(
            source.join("extension/dist/widget.js"),
            format!("widget {name}"),
        )
        .unwrap();
        let manifest = RuntimeBuildManifest {
            schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
            build_profile: "release".into(),
            app_version: version.into(),
            native_host_build_id: Some("a".repeat(64)),
            native_host: file_manifest(&source.join("native-host")).unwrap(),
            extension: extension_manifest(&source.join("extension")).unwrap(),
            ytdlp: ytdlp_manifest(&source.join(YTDLP_DIRECTORY)),
        };
        (source, manifest)
    }

    fn browser_payload(root: &Path, host: &str, label: &str) -> RuntimeComponentManifest {
        std::fs::create_dir_all(root.join("dist")).unwrap();
        std::fs::write(
            root.join("manifest.json"),
            include_str!("../../../extension/manifest.json"),
        )
        .unwrap();
        std::fs::write(
            root.join("background.js"),
            format!("const HOST_NAME = \"{host}\";\n// {label}\n"),
        )
        .unwrap();
        std::fs::write(root.join("dist/popup.js"), label).unwrap();
        extension_manifest(root).unwrap()
    }

    #[test]
    fn legacy_activation_recovers_at_every_step_retaining_original_payload_and_old_host() {
        for stopped_at in [
            RuntimeInstallStage::Prepared,
            RuntimeInstallStage::HostActivated,
            RuntimeInstallStage::ExtensionActivated,
            RuntimeInstallStage::LegacyExtensionRetained,
            RuntimeInstallStage::LegacyExtensionActivated,
            RuntimeInstallStage::Registered,
            RuntimeInstallStage::FilesVerified,
        ] {
            let tmp = TempDir::new().unwrap();
            let parent = tmp.path().join("app/clipper/managed-v1");
            let legacy = parent.parent().unwrap().join("extension");
            let original =
                browser_payload(&legacy, "com.localarena.clipper", "original loaded payload");
            let old_host = parent.parent().unwrap().join("native-host");
            let old_registration = tmp.path().join("com.localarena.clipper.json");
            let pending_operation = parent.parent().unwrap().join("pending-save.json");
            for path in [&old_host, &old_registration, &pending_operation] {
                std::fs::write(path, b"keep exactly").unwrap();
            }
            let (source, mut candidate) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
            candidate.extension =
                browser_payload(&source.join("extension"), HOST_NAME, "verified replacement");
            let package_id = prepare_runtime_package(
                &parent,
                &candidate,
                &source.join("native-host"),
                &source.join("extension"),
                Some(&source.join(YTDLP_DIRECTORY)),
            )
            .unwrap();
            let mut journal = RuntimeInstallJournal {
                schema_version: 1,
                package_id,
                candidate: candidate.clone(),
                previous: None,
                legacy_extension_previous: plan_legacy_extension(&parent, &candidate).unwrap(),
                stage: RuntimeInstallStage::Prepared,
            };
            write_runtime_json(&parent.join("install-journal.json"), &journal).unwrap();
            assert!(apply_runtime_journal(
                &parent,
                &mut journal,
                |_| Ok(()),
                |stage| {
                    if stage == stopped_at {
                        Err(std::io::Error::other("injected crash"))
                    } else {
                        Ok(())
                    }
                }
            )
            .is_err());
            // Both sides of the atomic exchange leave a complete directory.
            let visible = extension_manifest(&legacy).unwrap();
            assert!(visible == original || visible == candidate.extension);
            let mut replay = read_runtime_journal(&parent).unwrap().unwrap();
            apply_runtime_journal(&parent, &mut replay, |_| Ok(()), |_| Ok(())).unwrap();
            assert_eq!(
                extension_manifest(&legacy),
                Some(candidate.extension.clone())
            );
            let retained = parent
                .parent()
                .unwrap()
                .join("retained")
                .join(format!("extension-{}", original.sha256));
            assert_eq!(extension_manifest(&retained), Some(original));
            assert!(recognized_extension(&legacy, HOST_NAME));
            for path in [&old_host, &old_registration, &pending_operation] {
                assert_eq!(std::fs::read(path).unwrap(), b"keep exactly");
            }
            // Shared maintenance can refresh the adopted directory repeatedly.
            assert_eq!(
                plan_legacy_extension(&parent, &candidate).unwrap(),
                Some(candidate.extension)
            );
        }
    }

    /// Stamp a payload the way the extension build does
    /// (`scripts/clipper-extension-payload.mjs`): its own version and the
    /// worker wrapper named after it.
    fn stamp_build(root: &Path, version: &str) -> RuntimeComponentManifest {
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&std::fs::read(root.join("manifest.json")).unwrap()).unwrap();
        if let Some(previous) = manifest["background"]["service_worker"].as_str() {
            if previous != "background.js" {
                std::fs::remove_file(root.join(previous)).unwrap();
            }
        }
        let worker = format!("worker-{version}.js");
        manifest["version"] = serde_json::json!(version);
        manifest["background"]["service_worker"] = serde_json::json!(worker);
        write_runtime_json(&root.join("manifest.json"), &manifest).unwrap();
        std::fs::write(root.join(&worker), WORKER_WRAPPER_SOURCE).unwrap();
        extension_manifest(root).unwrap()
    }

    #[test]
    fn recognized_extension_accepts_its_own_worker_wrapper_only() {
        const VERSION: &str = "2026.1013.1542.37123";
        let tmp = TempDir::new().unwrap();
        let earlier = tmp.path().join("earlier");
        browser_payload(&earlier, HOST_NAME, "build before the wrapper");
        assert!(recognized_extension(&earlier, HOST_NAME));
        let stamped = tmp.path().join("stamped");
        browser_payload(&stamped, HOST_NAME, "build");
        stamp_build(&stamped, VERSION);
        assert!(recognized_extension(&stamped, HOST_NAME));
        assert!(!recognized_extension(&stamped, "com.localarena.clipper"));
        stamp_build(&stamped, "2026.1013.1542.37124");
        assert!(recognized_extension(&stamped, HOST_NAME));

        let wrapper = format!("worker-{VERSION}.js");
        for damage in ["content", "missing", "symlink", "version", "name", "path"] {
            let root = tmp.path().join(damage);
            browser_payload(&root, HOST_NAME, "build");
            stamp_build(&root, VERSION);
            let manifest_path = root.join("manifest.json");
            let mut manifest: serde_json::Value =
                serde_json::from_slice(&std::fs::read(&manifest_path).unwrap()).unwrap();
            match damage {
                "content" => {
                    std::fs::write(root.join(&wrapper), "importScripts(\"foreign.js\");\n").unwrap();
                }
                "missing" => std::fs::remove_file(root.join(&wrapper)).unwrap(),
                "symlink" => {
                    let elsewhere = tmp.path().join(format!("{damage}-wrapper.js"));
                    std::fs::write(&elsewhere, WORKER_WRAPPER_SOURCE).unwrap();
                    std::fs::remove_file(root.join(&wrapper)).unwrap();
                    std::os::unix::fs::symlink(&elsewhere, root.join(&wrapper)).unwrap();
                }
                "version" => manifest["version"] = serde_json::json!("2026.1013.1542.37124"),
                "name" => {
                    std::fs::write(root.join("foreign.js"), WORKER_WRAPPER_SOURCE).unwrap();
                    manifest["background"]["service_worker"] = serde_json::json!("foreign.js");
                }
                "path" => {
                    std::fs::create_dir_all(root.join("worker-1/..")).unwrap();
                    std::fs::write(root.join("worker-1/../2.js"), WORKER_WRAPPER_SOURCE).unwrap();
                    manifest["version"] = serde_json::json!("1/../2");
                    manifest["background"]["service_worker"] = serde_json::json!("worker-1/../2.js");
                }
                _ => unreachable!(),
            }
            write_runtime_json(&manifest_path, &manifest).unwrap();
            assert!(!recognized_extension(&root, HOST_NAME), "{damage}");
        }
    }

    #[test]
    fn legacy_activation_installs_a_stamped_payload() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("app/clipper/managed-v1");
        let legacy = parent.parent().unwrap().join("extension");
        let original = browser_payload(&legacy, "com.localarena.clipper", "original");
        let (source, mut candidate) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        browser_payload(&source.join("extension"), HOST_NAME, "stamped replacement");
        candidate.extension = stamp_build(&source.join("extension"), "2026.1013.1542.37123");
        let package_id = prepare_runtime_package(
            &parent,
            &candidate,
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
        )
        .unwrap();
        let mut journal = RuntimeInstallJournal {
            schema_version: 1,
            package_id,
            candidate: candidate.clone(),
            previous: None,
            legacy_extension_previous: plan_legacy_extension(&parent, &candidate).unwrap(),
            stage: RuntimeInstallStage::Prepared,
        };
        assert_eq!(journal.legacy_extension_previous, Some(original));
        write_runtime_json(&parent.join("install-journal.json"), &journal).unwrap();
        apply_runtime_journal(&parent, &mut journal, |_| Ok(()), |_| Ok(())).unwrap();
        assert_eq!(extension_manifest(&legacy), Some(candidate.extension.clone()));
        assert!(recognized_extension(&legacy, HOST_NAME));
        // The next stamped build replaces the adopted, stamped directory.
        assert_eq!(
            plan_legacy_extension(&parent, &candidate).unwrap(),
            Some(candidate.extension)
        );
    }

    #[test]
    fn legacy_activation_refuses_unknown_payload_identity_and_redirected_paths() {
        for damage in [
            "id",
            "worker",
            "foreign",
            "root_symlink",
            "child_symlink",
            "owner_symlink",
        ] {
            let tmp = TempDir::new().unwrap();
            let parent = tmp.path().join("app/clipper/managed-v1");
            let legacy = parent.parent().unwrap().join("extension");
            browser_payload(&legacy, "com.localarena.clipper", "original");
            let (source, mut candidate) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
            candidate.extension =
                browser_payload(&source.join("extension"), HOST_NAME, "replacement");
            prepare_runtime_package(
                &parent,
                &candidate,
                &source.join("native-host"),
                &source.join("extension"),
                Some(&source.join(YTDLP_DIRECTORY)),
            )
            .unwrap();
            match damage {
                "id" => {
                    let mut manifest: serde_json::Value = serde_json::from_slice(
                        &std::fs::read(legacy.join("manifest.json")).unwrap(),
                    )
                    .unwrap();
                    manifest["key"] = serde_json::json!("YWJj");
                    write_runtime_json(&legacy.join("manifest.json"), &manifest).unwrap();
                }
                "worker" => {
                    std::fs::write(
                        legacy.join("background.js"),
                        "const HOST_NAME = \"foreign.host\";\n",
                    )
                    .unwrap();
                }
                "foreign" => {
                    browser_payload(&legacy, HOST_NAME, "not previously adopted");
                }
                "root_symlink" => {
                    let elsewhere = tmp.path().join("elsewhere");
                    std::fs::rename(&legacy, &elsewhere).unwrap();
                    std::os::unix::fs::symlink(&elsewhere, &legacy).unwrap();
                }
                "child_symlink" => {
                    std::os::unix::fs::symlink(
                        source.join("native-host"),
                        legacy.join("unexpected"),
                    )
                    .unwrap();
                }
                "owner_symlink" => {
                    let elsewhere = tmp.path().join("elsewhere");
                    std::fs::rename(&parent, &elsewhere).unwrap();
                    std::os::unix::fs::symlink(&elsewhere, &parent).unwrap();
                }
                _ => unreachable!(),
            }
            let before = std::fs::read(legacy.join("background.js")).unwrap();
            assert!(
                plan_legacy_extension(&parent, &candidate).is_err(),
                "{damage}"
            );
            assert_eq!(std::fs::read(legacy.join("background.js")).unwrap(), before);
            assert!(!parent.parent().unwrap().join("retained").exists());
        }
    }

    #[test]
    fn legacy_replay_preserves_foreign_changes_and_damaged_backup() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("app/clipper/managed-v1");
        let legacy = parent.parent().unwrap().join("extension");
        let original = browser_payload(&legacy, "com.localarena.clipper", "original");
        let (source, mut candidate) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        candidate.extension = browser_payload(&source.join("extension"), HOST_NAME, "replacement");
        let package_id = prepare_runtime_package(
            &parent,
            &candidate,
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
        )
        .unwrap();
        let mut journal = RuntimeInstallJournal {
            schema_version: 1,
            package_id,
            candidate: candidate.clone(),
            previous: None,
            legacy_extension_previous: Some(original.clone()),
            stage: RuntimeInstallStage::Prepared,
        };
        std::fs::write(legacy.join("dist/popup.js"), "foreign edit").unwrap();
        assert!(activate_legacy_extension(&parent, &mut journal, &mut |_| Ok(())).is_err());
        assert_eq!(
            std::fs::read_to_string(legacy.join("dist/popup.js")).unwrap(),
            "foreign edit"
        );
        browser_payload(&legacy, "com.localarena.clipper", "original");
        activate_legacy_extension(&parent, &mut journal, &mut |_| Ok(())).unwrap();
        let retained = parent
            .parent()
            .unwrap()
            .join("retained")
            .join(format!("extension-{}", original.sha256));
        std::fs::write(retained.join("dist/popup.js"), "damaged backup").unwrap();
        assert!(activate_legacy_extension(&parent, &mut journal, &mut |_| Ok(())).is_err());
        assert_eq!(extension_manifest(&legacy), Some(candidate.extension));
    }

    /// Е4.10: the adopted `clipper/extension` stays Mine's when the journal
    /// that adopted it is gone: an installation that could be neither
    /// finished nor rolled back sets its journal aside
    /// (`settle_unfinished_install`). Before 13.10.2026 only that journal
    /// proved the adoption, and every later self-repair refused the folder.
    #[test]
    fn an_adopted_extension_stays_mine_when_its_journal_is_gone() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("app/clipper/managed-v1");
        let legacy = parent.parent().unwrap().join("extension");
        browser_payload(&legacy, "com.localarena.clipper", "original");
        let (first, mut adopted) = runtime_fixture(tmp.path(), "first", "1.0.0");
        adopted.extension = browser_payload(&first.join("extension"), HOST_NAME, "first adopted build");
        install_runtime_from_sources(
            &parent,
            adopted.clone(),
            &first.join("native-host"),
            &first.join("extension"),
            Some(&first.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(extension_manifest(&legacy), Some(adopted.extension.clone()));
        std::fs::remove_file(parent.join("install-journal.json")).unwrap();

        let (next, mut candidate) = runtime_fixture(tmp.path(), "next", "1.1.0");
        candidate.extension = browser_payload(&next.join("extension"), HOST_NAME, "next build");
        install_runtime_from_sources(
            &parent,
            candidate.clone(),
            &next.join("native-host"),
            &next.join("extension"),
            Some(&next.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .expect("the adopted copy is Mine's and is updated");
        assert_eq!(extension_manifest(&legacy), Some(candidate.extension));
    }

    /// О5, 13.10.2026: a Mine of a new build was opened behind other
    /// windows. Its page painted no frame, nothing started the launch
    /// maintenance, and for hours browsers kept the previous build's helper
    /// and both extension copies, with no line in Mine's log. Here the
    /// previous build is installed as it was on that Mac: its package, the
    /// managed copy and the adopted `clipper/extension`, adopted before Mine
    /// kept a record of it. The new build launches and its page never
    /// paints: by the deadline its package and both copies are installed,
    /// browsers are registered with it, and the log has one line saying so.
    #[test]
    fn a_launch_whose_page_never_paints_installs_this_builds_runtime() {
        use crate::commands::startup::{
            arm_no_frame_deadline, launch_outcome_line, log_line, LaunchClaim, LaunchTrigger,
        };

        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("app/clipper/managed-v1");
        let adopted = parent.parent().unwrap().join("extension");
        browser_payload(&adopted, "com.localarena.clipper", "loaded before managed packages");
        // Local ad-hoc builds of one version, as `build:local-app` makes them.
        let local_build = |name: &str, label: &str| {
            let (source, mut manifest) = runtime_fixture(tmp.path(), name, "0.1.0");
            manifest.build_profile = "local".into();
            manifest.extension = browser_payload(&source.join("extension"), HOST_NAME, label);
            (source, manifest)
        };
        let (previous_source, previous) = local_build("previous", "previous build");
        install_runtime_from_sources(
            &parent,
            previous.clone(),
            &previous_source.join("native-host"),
            &previous_source.join("extension"),
            Some(&previous_source.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        std::fs::remove_file(parent.join(ADOPTED_EXTENSION_RECORD)).unwrap();
        assert_eq!(extension_manifest(&adopted), Some(previous.extension.clone()));

        let (next_source, next) = local_build("next", "next build");
        let site = RuntimeSite {
            manifest: next.clone(),
            bundled_host: next_source.join("native-host"),
            bundled_extension: next_source.join("extension"),
            bundled_ytdlp: Some(next_source.join(YTDLP_DIRECTORY)),
            parent: parent.clone(),
        };
        let claim: &'static LaunchClaim = Box::leak(Box::new(LaunchClaim::new()));
        let (sender, received) = std::sync::mpsc::channel();
        // The page never reports a frame: nothing claims the launch but the deadline.
        let waiting = arm_no_frame_deadline(claim, std::time::Duration::from_millis(20), move |trigger| {
            let capture = crate::test_log::capture();
            let mut registered = Vec::new();
            let outcome = maintain_runtime(
                &site,
                |host| {
                    registered.push(host.to_path_buf());
                    Ok(())
                },
                |_, _| Ok(()),
            );
            log_line(launch_outcome_line(trigger, &outcome));
            sender.send((trigger, outcome, registered, capture.lines())).unwrap();
        })
        .unwrap();
        let (trigger, outcome, registered, lines) = received
            .recv_timeout(std::time::Duration::from_secs(30))
            .expect("a launch whose page never paints started no clipper maintenance");
        waiting.join().unwrap();

        let next_package = runtime_package_id(&next).unwrap();
        let previous_package = runtime_package_id(&previous).unwrap();
        assert_eq!(trigger, LaunchTrigger::NoFrame);
        assert_eq!(
            outcome.unwrap(),
            ActiveRuntime {
                package: next_package.clone(),
                change: RuntimeChange::Installed {
                    replaced: Some(previous_package.clone())
                },
            }
        );
        let package = parent.join("packages").join(&next_package);
        assert_eq!(registered, vec![registered_helper(&parent)]);
        assert!(runtime_package_matches(&package, &next));
        let marker: RuntimeInstallMarker =
            serde_json::from_slice(&std::fs::read(parent.join("runtime-install.json")).unwrap()).unwrap();
        assert_eq!(marker.manifest, next);
        assert_eq!(
            std::fs::read(parent.join("native-host")).unwrap(),
            std::fs::read(next_source.join("native-host")).unwrap()
        );
        assert_eq!(extension_manifest(&parent.join("extension")), Some(next.extension.clone()));
        assert_eq!(extension_manifest(&adopted), Some(next.extension.clone()));
        let launch_lines: Vec<_> = lines
            .iter()
            .filter(|(_, line)| line.starts_with("clipper maintenance at launch"))
            .collect();
        assert_eq!(
            launch_lines,
            vec![&(
                log::Level::Info,
                format!(
                    "clipper maintenance at launch (no frame within 15 s): installed this build's helper package {next_package} with its extension copies, replacing {previous_package}"
                )
            )]
        );
    }

    /// Е4.7, Н14: maintenance keeps the helper packages of the current and
    /// the previous verified runtime and removes the rest, with their
    /// retained copies and abandoned preparations. The CLI's packages in the
    /// same folder are the CLI's and stay.
    #[test]
    fn maintenance_keeps_the_current_and_previous_packages_only() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("app/clipper/managed-v1");
        let package_of = |manifest: &RuntimeBuildManifest| {
            format!("{:x}", Sha256::digest(serde_json::to_vec(manifest).unwrap()))
        };
        let mut installed = Vec::new();
        for version in ["1.0.0", "1.1.0", "1.2.0", "1.3.0"] {
            let (source, manifest) = runtime_fixture(tmp.path(), &format!("build-{version}"), version);
            install_runtime_from_sources(
                &parent,
                manifest.clone(),
                &source.join("native-host"),
                &source.join("extension"),
                Some(&source.join(YTDLP_DIRECTORY)),
                |_| Ok(()),
            )
            .unwrap();
            installed.push(manifest);
        }
        let packages = parent.join("packages");
        let cli = packages.join("c".repeat(64));
        std::fs::create_dir_all(&cli).unwrap();
        std::fs::write(cli.join("cli-manifest.json"), "{}").unwrap();
        std::fs::write(cli.join("mine-cli"), "cli").unwrap();
        std::fs::create_dir_all(packages.join(".preparing-abandoned")).unwrap();
        let (source, last) = runtime_fixture(tmp.path(), "build-1.4.0", "1.4.0");
        install_runtime_from_sources(
            &parent,
            last.clone(),
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();

        let mut left: Vec<String> = std::fs::read_dir(&packages)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        let mut expected = vec![package_of(&last), package_of(&installed[3]), "c".repeat(64)];
        expected.sort();
        assert_eq!(left, expected);
        let retained: Vec<String> = std::fs::read_dir(parent.join("retained"))
            .map(|entries| {
                entries
                    .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        let kept_hosts = [&last.native_host.sha256, &installed[3].native_host.sha256];
        let kept_extensions = [&last.extension.sha256, &installed[3].extension.sha256];
        for name in &retained {
            assert!(
                kept_hosts.iter().any(|sha| *name == format!("native-host-{sha}"))
                    || kept_extensions.iter().any(|sha| *name == format!("extension-{sha}")),
                "{name} outlived its runtime"
            );
        }
    }

    #[test]
    fn legacy_activation_reuses_newer_runtime_without_downgrading_browser_payload() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("app/clipper/managed-v1");
        let (new, mut newest) = runtime_fixture(tmp.path(), "new", "2.0.0");
        newest.extension = browser_payload(&new.join("extension"), HOST_NAME, "newest");
        install_runtime_from_sources(
            &parent,
            newest.clone(),
            &new.join("native-host"),
            &new.join("extension"),
            Some(&new.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        let legacy = parent.parent().unwrap().join("extension");
        let original = browser_payload(&legacy, "com.localarena.clipper", "original");
        let (old, mut older) = runtime_fixture(tmp.path(), "old", "1.0.0");
        older.extension = browser_payload(&old.join("extension"), HOST_NAME, "older");
        install_runtime_from_sources(
            &parent,
            older,
            &old.join("native-host"),
            &old.join("extension"),
            Some(&old.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(extension_manifest(&legacy), Some(newest.extension));
        assert_eq!(
            extension_manifest(
                &parent
                    .parent()
                    .unwrap()
                    .join("retained")
                    .join(format!("extension-{}", original.sha256))
            ),
            Some(original)
        );
    }

    #[test]
    fn legacy_activation_rolls_back_from_verified_backup_when_pending_package_is_damaged() {
        for previously_adopted in [false, true] {
            let tmp = TempDir::new().unwrap();
            let parent = tmp.path().join("app/clipper/managed-v1");
            let legacy = parent.parent().unwrap().join("extension");
            if previously_adopted {
                browser_payload(&legacy, "com.localarena.clipper", "original");
            }
            let (old, mut previous_manifest) = runtime_fixture(tmp.path(), "old", "1.0.0");
            previous_manifest.extension =
                browser_payload(&old.join("extension"), HOST_NAME, "previous generation");
            install_runtime_from_sources(
                &parent,
                previous_manifest.clone(),
                &old.join("native-host"),
                &old.join("extension"),
                Some(&old.join(YTDLP_DIRECTORY)),
                |_| Ok(()),
            )
            .unwrap();
            if !previously_adopted {
                browser_payload(&legacy, "com.localarena.clipper", "original");
            }
            let original = extension_manifest(&legacy).unwrap();
            let previous: RuntimeInstallMarker = serde_json::from_slice(
                &std::fs::read(parent.join("runtime-install.json")).unwrap(),
            )
            .unwrap();
            let (source, mut candidate) = runtime_fixture(tmp.path(), "candidate", "2.0.0");
            candidate.extension =
                browser_payload(&source.join("extension"), HOST_NAME, "candidate generation");
            let package_id = prepare_runtime_package(
                &parent,
                &candidate,
                &source.join("native-host"),
                &source.join("extension"),
                Some(&source.join(YTDLP_DIRECTORY)),
            )
            .unwrap();
            let mut journal = RuntimeInstallJournal {
                schema_version: 1,
                package_id: package_id.clone(),
                candidate: candidate.clone(),
                previous: Some(previous),
                legacy_extension_previous: plan_legacy_extension(&parent, &candidate).unwrap(),
                stage: RuntimeInstallStage::Prepared,
            };
            write_runtime_json(&parent.join("install-journal.json"), &journal).unwrap();
            assert!(apply_runtime_journal(
                &parent,
                &mut journal,
                |_| Ok(()),
                |stage| {
                    if stage == RuntimeInstallStage::LegacyExtensionActivated {
                        Err(std::io::Error::other("crash after exchange"))
                    } else {
                        Ok(())
                    }
                }
            )
            .is_err());
            std::fs::write(
                parent
                    .join("packages")
                    .join(&package_id)
                    .join("native-host"),
                "damaged candidate",
            )
            .unwrap();
            assert!(install_runtime_from_sources(
                &parent,
                candidate,
                &source.join("native-host"),
                &source.join("extension"),
                Some(&source.join(YTDLP_DIRECTORY)),
                |_| Ok(())
            )
            .is_err());
            assert_eq!(extension_manifest(&legacy), Some(original.clone()));
            assert!(runtime_package_matches(&parent, &previous_manifest));
            assert_eq!(
                extension_manifest(
                    &parent
                        .parent()
                        .unwrap()
                        .join("retained")
                        .join(format!("extension-{}", original.sha256))
                ),
                Some(original)
            );
            assert!(parent
                .join(format!("failed-install-{package_id}.json"))
                .is_file());
        }
    }

    #[test]
    fn legacy_activation_rejects_candidate_identity_before_registration_or_stable_writes() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("app/clipper/managed-v1");
        let legacy = parent.parent().unwrap().join("extension");
        let original = browser_payload(&legacy, "com.localarena.clipper", "original");
        let (source, candidate) = runtime_fixture(tmp.path(), "foreign", "1.0.0");
        let mut registered = false;
        assert!(install_runtime_from_sources(
            &parent,
            candidate,
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
            |_| {
                registered = true;
                Ok(())
            }
        )
        .is_err());
        assert!(!registered);
        assert!(!parent.join("native-host").exists());
        assert!(!parent.join("install-journal.json").exists());
        assert_eq!(extension_manifest(&legacy), Some(original));
    }

    #[test]
    fn install_recovers_after_every_durable_step_without_touching_source_files() {
        for stopped_at in [
            RuntimeInstallStage::Prepared,
            RuntimeInstallStage::HostActivated,
            RuntimeInstallStage::ExtensionActivated,
            RuntimeInstallStage::Registered,
            RuntimeInstallStage::FilesVerified,
        ] {
            let tmp = TempDir::new().unwrap();
            let parent = tmp.path().join("app/clipper/managed-v1");
            let source_file = tmp.path().join("user-material.md");
            std::fs::write(
                &source_file,
                "# User material\nUnknown fields and media remain intact\n",
            )
            .unwrap();
            let original = file_fingerprint(&source_file);
            let registration = tmp.path().join("browser/com.mine.clipper.v1.json");
            let register = |host: &Path| write_runtime_json(&registration, &host_manifest(host));
            let (old, old_manifest) = runtime_fixture(tmp.path(), "old", "1.0.0");
            install_runtime_from_sources(
                &parent,
                old_manifest.clone(),
                &old.join("native-host"),
                &old.join("extension"),
                Some(&old.join(YTDLP_DIRECTORY)),
                register,
            )
            .unwrap();
            let previous: RuntimeInstallMarker = serde_json::from_slice(
                &std::fs::read(parent.join("runtime-install.json")).unwrap(),
            )
            .unwrap();
            let (new, candidate) = runtime_fixture(tmp.path(), "new", "1.1.0");
            let package_id = prepare_runtime_package(
                &parent,
                &candidate,
                &new.join("native-host"),
                &new.join("extension"),
                Some(&new.join(YTDLP_DIRECTORY)),
            )
            .unwrap();
            let mut journal = RuntimeInstallJournal {
                schema_version: 1,
                package_id,
                candidate: candidate.clone(),
                previous: Some(previous),
                legacy_extension_previous: None,
                stage: RuntimeInstallStage::Prepared,
            };
            write_runtime_json(&parent.join("install-journal.json"), &journal).unwrap();
            assert!(
                apply_runtime_journal(&parent, &mut journal, register, |stage| {
                    if stage == stopped_at {
                        Err(std::io::Error::other("injected process stop"))
                    } else {
                        Ok(())
                    }
                })
                .is_err()
            );
            // Browsers launch one path throughout: the previous helper until
            // the new one replaces it in one rename, never a partial file.
            assert!(manifest_is_registered(&registration, &registered_helper(&parent)));
            let at_path = std::fs::read(registered_helper(&parent)).unwrap();
            if stopped_at == RuntimeInstallStage::Prepared {
                assert_eq!(at_path, std::fs::read(old.join("native-host")).unwrap());
            } else {
                assert_eq!(at_path, std::fs::read(new.join("native-host")).unwrap());
            }
            let mut recovered = read_runtime_journal(&parent).unwrap().unwrap();
            apply_runtime_journal(&parent, &mut recovered, register, |_| Ok(())).unwrap();
            assert!(runtime_package_matches(&parent, &candidate));
            assert_eq!(recovered.stage, RuntimeInstallStage::FilesVerified);
            assert_eq!(recovered.previous.as_ref().unwrap().manifest, old_manifest);
            assert_eq!(file_fingerprint(&source_file), original);
            assert!(manifest_is_registered(&registration, &registered_helper(&parent)));
            assert!(parent.join("packages").is_dir());
        }
    }

    #[test]
    fn registration_failure_keeps_pending_journal_until_recovery() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed");
        let (source, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        let error = install_runtime_from_sources(
            &parent,
            manifest.clone(),
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
            |_| Err(std::io::Error::other("browser directory denied")),
        );
        assert!(error.is_err());
        assert_eq!(
            read_runtime_journal(&parent).unwrap().unwrap().stage,
            RuntimeInstallStage::ExtensionActivated
        );
        install_runtime_from_sources(
            &parent,
            manifest.clone(),
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        assert!(runtime_package_matches(&parent, &manifest));
        assert_eq!(
            read_runtime_journal(&parent).unwrap().unwrap().stage,
            RuntimeInstallStage::FilesVerified
        );
    }

    #[test]
    fn unknown_install_journal_is_preserved_without_mutation() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed");
        std::fs::create_dir_all(&parent).unwrap();
        let path = parent.join("install-journal.json");
        std::fs::write(&path, b"{\"schema_version\": 99, \"future\": true}").unwrap();
        let before = std::fs::read(&path).unwrap();
        let (source, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        assert!(install_runtime_from_sources(
            &parent,
            manifest,
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
            |_| Ok(())
        )
        .is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert!(!parent.join("native-host").exists());
    }

    #[test]
    fn legacy_installer_paths_do_not_replace_managed_generation() {
        let tmp = TempDir::new().unwrap();
        let clipper = tmp.path().join("clipper");
        let parent = clipper.join(MANAGED_RUNTIME_DIRECTORY);
        let (source, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        install_runtime_from_sources(
            &parent,
            manifest.clone(),
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        std::fs::write(clipper.join("native-host"), b"legacy replacement").unwrap();
        std::fs::create_dir_all(clipper.join("extension")).unwrap();
        std::fs::write(
            clipper.join("extension/manifest.json"),
            b"legacy replacement",
        )
        .unwrap();
        let browser = tmp.path().join("browser");
        write_runtime_json(
            &browser.join(format!("{HOST_NAME}.json")),
            &host_manifest(&parent.join("native-host")),
        )
        .unwrap();
        std::fs::write(
            browser.join("com.localarena.clipper.json"),
            b"legacy registration",
        )
        .unwrap();
        assert!(runtime_package_matches(&parent, &manifest));
        assert!(manifest_is_registered(
            &browser.join(format!("{HOST_NAME}.json")),
            &parent.join("native-host")
        ));
    }

    #[test]
    fn explicit_development_install_replaces_same_version_at_the_one_registered_path() {
        use std::io::Read as _;
        use std::os::unix::fs::MetadataExt;
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed");
        let (old, mut old_manifest) = runtime_fixture(tmp.path(), "old-dev", "0.1.0");
        old_manifest.build_profile = "debug".into();
        let mut registrations = Vec::new();
        install_runtime_from_sources(
            &parent,
            old_manifest.clone(),
            &old.join("native-host"),
            &old.join("extension"),
            Some(&old.join(YTDLP_DIRECTORY)),
            |host| {
                registrations.push(host.to_path_buf());
                Ok(())
            },
        )
        .unwrap();
        let old_package_id = read_runtime_journal(&parent).unwrap().unwrap().package_id;
        let old_package = parent.join("packages").join(old_package_id);
        // A helper the browser started before the update holds its file.
        let mut running = std::fs::File::open(registered_helper(&parent)).unwrap();
        let running_inode = running.metadata().unwrap().ino();
        let (new, mut new_manifest) = runtime_fixture(tmp.path(), "new-dev", "0.1.0");
        new_manifest.build_profile = "debug".into();
        install_runtime_from_sources(
            &parent,
            new_manifest.clone(),
            &new.join("native-host"),
            &new.join("extension"),
            Some(&new.join(YTDLP_DIRECTORY)),
            |host| {
                registrations.push(host.to_path_buf());
                Ok(())
            },
        )
        .unwrap();
        assert!(runtime_package_matches(&parent, &new_manifest));
        assert!(runtime_package_matches(&old_package, &old_manifest));
        // Two builds, one path: macOS keeps the helper's permissions.
        assert_eq!(registrations, vec![registered_helper(&parent); 2]);
        assert_eq!(
            std::fs::read(registered_helper(&parent)).unwrap(),
            std::fs::read(new.join("native-host")).unwrap()
        );
        assert_ne!(
            std::fs::metadata(registered_helper(&parent)).unwrap().ino(),
            running_inode,
            "the new helper must arrive as a new file, which the running one notices"
        );
        let mut still_running = String::new();
        running.read_to_string(&mut still_running).unwrap();
        assert_eq!(still_running, "host old-dev");
        assert_eq!(
            std::fs::read(old_package.join(YTDLP_DIRECTORY).join(YTDLP_EXECUTABLE)).unwrap(),
            b"video old-dev"
        );
    }

    #[test]
    fn explicit_development_install_does_not_downgrade_newer_published_runtime() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed");
        let (published, published_manifest) = runtime_fixture(tmp.path(), "published", "1.0.0");
        install_runtime_from_sources(
            &parent,
            published_manifest.clone(),
            &published.join("native-host"),
            &published.join("extension"),
            Some(&published.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        let (dev, mut dev_manifest) = runtime_fixture(tmp.path(), "older-dev", "0.1.0");
        dev_manifest.build_profile = "debug".into();
        let mut registered = Vec::new();
        install_runtime_from_sources(
            &parent,
            dev_manifest,
            &dev.join("native-host"),
            &dev.join("extension"),
            Some(&dev.join(YTDLP_DIRECTORY)),
            |host| {
                registered.push(host.to_path_buf());
                Ok(())
            },
        )
        .unwrap();
        assert!(runtime_package_matches(&parent, &published_manifest));
        // The newer helper keeps the one path, and only it is registered there.
        assert_eq!(registered, vec![registered_helper(&parent)]);
        assert_eq!(
            std::fs::read(registered_helper(&parent)).unwrap(),
            std::fs::read(published.join("native-host")).unwrap()
        );
    }

    /// 46.16: an installation before 14.10.2026 registered the helper inside
    /// its package. The next pass of the same build, the fast one, registers
    /// the helper at the one path; a helper a browser still runs from the
    /// package learns that it was superseded and steps aside (К4); the old
    /// package stays until the usual cleanup.
    #[test]
    fn a_registration_inside_a_package_moves_to_the_stable_helper() {
        let tmp = TempDir::new().unwrap();
        let library = tmp.path().join("Library");
        let parent = tmp.path().join("app/clipper/managed-v1");
        let chrome = crate::clipper_registration::manifest_path(&library, &BROWSERS[0]);
        let register = |host: &Path| write_runtime_json(&chrome, &host_manifest(host));
        let (bundle, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        let site = RuntimeSite {
            manifest: manifest.clone(),
            bundled_host: bundle.join("native-host"),
            bundled_extension: bundle.join("extension"),
            bundled_ytdlp: Some(bundle.join(YTDLP_DIRECTORY)),
            parent: parent.clone(),
        };
        install_runtime(&site, register, |_, _| Ok(())).unwrap();
        let package_helper = parent
            .join("packages")
            .join(runtime_package_id(&manifest).unwrap())
            .join("native-host");
        // What an installation before 14.10.2026 left for the browser.
        register(&package_helper).unwrap();
        assert!(crate::clipper_registration::is_registered(&library, &package_helper));

        let pass = maintain_runtime(&site, register, |_, _| Ok(())).unwrap();

        assert_eq!(pass.change, RuntimeChange::InPlace);
        assert!(manifest_is_registered(&chrome, &registered_helper(&parent)));
        assert!(crate::clipper_registration::superseded(&library, &package_helper));
        assert!(!crate::clipper_registration::superseded(&library, &registered_helper(&parent)));
        assert!(package_helper.is_file());
    }

    #[test]
    fn prerelease_order_is_explicit_and_build_metadata_does_not_authorize_replacement() {
        let installed = RuntimeInstallMarker {
            manifest: manifest("1.0.0-beta.2"),
            verified_at_unix_seconds: 0,
        };
        assert_eq!(
            runtime_install_decision(Some(&installed), &manifest("1.0.0-beta.1")),
            Ok(RuntimeInstallDecision::ReuseNewer)
        );
        assert_eq!(
            runtime_install_decision(Some(&installed), &manifest("1.0.0")),
            Ok(RuntimeInstallDecision::Install)
        );
        let installed = RuntimeInstallMarker {
            manifest: manifest("1.0.0+published"),
            verified_at_unix_seconds: 0,
        };
        assert!(
            runtime_install_decision(Some(&installed), &manifest("1.0.0+replacement")).is_err()
        );
    }

    #[test]
    fn damaged_pending_package_restores_the_previous_verified_executor_and_keeps_failed_journal() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed");
        let registration = tmp.path().join("browser/host.json");
        let register = |host: &Path| write_runtime_json(&registration, &host_manifest(host));
        let (old, old_manifest) = runtime_fixture(tmp.path(), "old", "1.0.0");
        install_runtime_from_sources(
            &parent,
            old_manifest.clone(),
            &old.join("native-host"),
            &old.join("extension"),
            Some(&old.join(YTDLP_DIRECTORY)),
            register,
        )
        .unwrap();
        let previous: RuntimeInstallMarker =
            serde_json::from_slice(&std::fs::read(parent.join("runtime-install.json")).unwrap())
                .unwrap();
        let old_id = read_runtime_journal(&parent).unwrap().unwrap().package_id;
        let (new, candidate) = runtime_fixture(tmp.path(), "new", "1.1.0");
        let package_id = prepare_runtime_package(
            &parent,
            &candidate,
            &new.join("native-host"),
            &new.join("extension"),
            Some(&new.join(YTDLP_DIRECTORY)),
        )
        .unwrap();
        let mut journal = RuntimeInstallJournal {
            schema_version: 1,
            package_id: package_id.clone(),
            candidate: candidate.clone(),
            previous: Some(previous),
            legacy_extension_previous: None,
            stage: RuntimeInstallStage::Prepared,
        };
        write_runtime_json(&parent.join("install-journal.json"), &journal).unwrap();
        assert!(
            apply_runtime_journal(&parent, &mut journal, register, |stage| {
                if stage == RuntimeInstallStage::Registered {
                    Err(std::io::Error::other("process stopped"))
                } else {
                    Ok(())
                }
            })
            .is_err()
        );
        std::fs::write(
            parent
                .join("packages")
                .join(&package_id)
                .join("native-host"),
            b"corrupted",
        )
        .unwrap();
        let result = install_runtime_from_sources(
            &parent,
            candidate,
            &new.join("native-host"),
            &new.join("extension"),
            Some(&new.join(YTDLP_DIRECTORY)),
            register,
        );
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("previous verified runtime was restored"));
        assert!(runtime_package_matches(&parent, &old_manifest));
        assert!(runtime_package_matches(&parent.join("packages").join(old_id), &old_manifest));
        assert!(manifest_is_registered(&registration, &registered_helper(&parent)));
        assert!(parent
            .join(format!("failed-install-{package_id}.json"))
            .is_file());
        assert!(parent
            .join("packages")
            .join(package_id)
            .join("native-host")
            .is_file());
    }

    /// В2.4: the first installation stopped part way, and the package it
    /// was activating is damaged. There is no verified runtime to roll back
    /// to; the bundle is the one source to repair from, and the next
    /// installation must use it instead of refusing every time.
    #[test]
    fn an_interrupted_first_install_with_a_damaged_package_is_rebuilt_from_the_bundle() {
        for stopped_at in [
            RuntimeInstallStage::Prepared,
            RuntimeInstallStage::HostActivated,
            RuntimeInstallStage::ExtensionActivated,
            RuntimeInstallStage::Registered,
        ] {
            let tmp = TempDir::new().unwrap();
            let parent = tmp.path().join("managed");
            let registration = tmp.path().join("browser/host.json");
            let register = |host: &Path| write_runtime_json(&registration, &host_manifest(host));
            let (bundle, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
            let package_id = prepare_runtime_package(
                &parent,
                &manifest,
                &bundle.join("native-host"),
                &bundle.join("extension"),
                Some(&bundle.join(YTDLP_DIRECTORY)),
            )
            .unwrap();
            let mut journal = RuntimeInstallJournal {
                schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
                package_id: package_id.clone(),
                candidate: manifest.clone(),
                previous: None,
                legacy_extension_previous: None,
                stage: RuntimeInstallStage::Prepared,
            };
            write_runtime_json(&parent.join("install-journal.json"), &journal).unwrap();
            assert!(apply_runtime_journal(&parent, &mut journal, register, |stage| {
                if stage == stopped_at {
                    Err(std::io::Error::other("process stopped"))
                } else {
                    Ok(())
                }
            })
            .is_err());
            let package = parent.join("packages").join(&package_id);
            std::fs::write(package.join("native-host"), b"corrupted").unwrap();

            install_runtime_from_sources(
                &parent,
                manifest.clone(),
                &bundle.join("native-host"),
                &bundle.join("extension"),
                Some(&bundle.join(YTDLP_DIRECTORY)),
                register,
            )
            .unwrap_or_else(|error| panic!("{stopped_at:?}: {error}"));

            assert!(runtime_package_matches(&package, &manifest), "{stopped_at:?}");
            assert!(runtime_package_matches(&parent, &manifest), "{stopped_at:?}");
            assert!(
                installed_binary_matches(&bundle.join("native-host"), &parent.join("native-host")),
                "{stopped_at:?}"
            );
            assert!(
                manifest_is_registered(&registration, &registered_helper(&parent)),
                "{stopped_at:?}"
            );
            let settled = read_runtime_journal(&parent).unwrap().unwrap();
            assert_eq!(settled.stage, RuntimeInstallStage::FilesVerified, "{stopped_at:?}");
            assert_eq!(settled.package_id, package_id, "{stopped_at:?}");
            assert!(
                parent.join(format!("failed-install-{package_id}.json")).is_file(),
                "{stopped_at:?}"
            );
            assert_eq!(
                std::fs::read(parent.join("quarantine").join(&package_id).join("native-host"))
                    .unwrap(),
                b"corrupted",
                "{stopped_at:?}"
            );
        }
    }

    /// В2.4, after an app update: the interrupted first installation was of
    /// an older build. Its damaged package is set aside and this build's
    /// runtime installed.
    #[test]
    fn an_interrupted_install_of_an_older_build_gives_way_to_the_bundle() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed");
        let registration = tmp.path().join("browser/host.json");
        let register = |host: &Path| write_runtime_json(&registration, &host_manifest(host));
        let (old, old_manifest) = runtime_fixture(tmp.path(), "old", "1.0.0");
        let old_id = prepare_runtime_package(
            &parent,
            &old_manifest,
            &old.join("native-host"),
            &old.join("extension"),
            Some(&old.join(YTDLP_DIRECTORY)),
        )
        .unwrap();
        let journal = RuntimeInstallJournal {
            schema_version: RUNTIME_MANIFEST_SCHEMA_VERSION,
            package_id: old_id.clone(),
            candidate: old_manifest,
            previous: None,
            legacy_extension_previous: None,
            stage: RuntimeInstallStage::HostActivated,
        };
        write_runtime_json(&parent.join("install-journal.json"), &journal).unwrap();
        std::fs::write(parent.join("packages").join(&old_id).join(YTDLP_DIRECTORY).join(YTDLP_EXECUTABLE), b"truncated").unwrap();
        let (bundle, manifest) = runtime_fixture(tmp.path(), "bundle", "1.1.0");

        install_runtime_from_sources(
            &parent,
            manifest.clone(),
            &bundle.join("native-host"),
            &bundle.join("extension"),
            Some(&bundle.join(YTDLP_DIRECTORY)),
            register,
        )
        .unwrap();

        let settled = read_runtime_journal(&parent).unwrap().unwrap();
        assert_eq!(settled.stage, RuntimeInstallStage::FilesVerified);
        assert_eq!(settled.candidate, manifest);
        assert!(runtime_package_matches(&parent, &manifest));
        assert!(manifest_is_registered(&registration, &registered_helper(&parent)));
        assert!(!parent.join("packages").join(&old_id).exists());
        assert!(parent.join("quarantine").join(&old_id).join(YTDLP_DIRECTORY).join(YTDLP_EXECUTABLE).is_file());
        assert!(parent.join(format!("failed-install-{old_id}.json")).is_file());
    }

    /// Б3.6: the installed package, the source the registered helper is
    /// installed and rolled back from, is damaged, its bytes or its
    /// executable bit. Installing the same build repairs it from the bundle,
    /// the browsers keep launching the helper at its one path, and the
    /// damaged copy is set aside.
    #[test]
    fn a_damaged_installed_package_is_rebuilt_from_the_bundle() {
        use std::os::unix::fs::PermissionsExt;
        type Damage = fn(&Path);
        let damages: [(&str, Damage); 2] = [
            ("bytes", |host| std::fs::write(host, b"corrupted").unwrap()),
            ("executable bit", |host| {
                std::fs::set_permissions(host, std::fs::Permissions::from_mode(0o644)).unwrap();
            }),
        ];
        for (damage, apply) in damages {
            let tmp = TempDir::new().unwrap();
            let parent = tmp.path().join("managed");
            let registration = tmp.path().join("browser/host.json");
            let register = |host: &Path| write_runtime_json(&registration, &host_manifest(host));
            let (bundle, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
            let install = || {
                install_runtime_from_sources(
                    &parent,
                    manifest.clone(),
                    &bundle.join("native-host"),
                    &bundle.join("extension"),
                    Some(&bundle.join(YTDLP_DIRECTORY)),
                    register,
                )
            };
            install().unwrap();
            let package_id = read_runtime_journal(&parent).unwrap().unwrap().package_id;
            let package = parent.join("packages").join(&package_id);
            apply(&package.join("native-host"));
            assert!(!runtime_package_matches(&package, &manifest), "{damage}");

            install().unwrap_or_else(|error| panic!("{damage}: {error}"));

            assert!(runtime_package_matches(&package, &manifest), "{damage}");
            assert!(
                installed_binary_matches(&bundle.join("native-host"), &package.join("native-host")),
                "{damage}"
            );
            assert!(runtime_package_matches(&parent, &manifest), "{damage}");
            assert!(
                manifest_is_registered(&registration, &registered_helper(&parent)),
                "{damage}"
            );
            assert!(
                parent.join("quarantine").join(&package_id).join("native-host").is_file(),
                "{damage}"
            );
        }
    }

    /// 46.16: the helper browsers launch is damaged, its bytes or its
    /// executable bit. The installation of the same build puts the verified
    /// helper back at the same path, and the registration keeps naming it.
    #[test]
    fn a_damaged_registered_helper_is_replaced_at_its_path() {
        use std::os::unix::fs::PermissionsExt;
        type Damage = fn(&Path);
        let damages: [(&str, Damage); 2] = [
            ("bytes", |host| std::fs::write(host, b"corrupted").unwrap()),
            ("executable bit", |host| {
                std::fs::set_permissions(host, std::fs::Permissions::from_mode(0o644)).unwrap();
            }),
        ];
        for (damage, apply) in damages {
            let tmp = TempDir::new().unwrap();
            let parent = tmp.path().join("app/clipper/managed-v1");
            let registration = tmp.path().join("browser/host.json");
            let register = |host: &Path| write_runtime_json(&registration, &host_manifest(host));
            let (bundle, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
            let site = RuntimeSite {
                manifest: manifest.clone(),
                bundled_host: bundle.join("native-host"),
                bundled_extension: bundle.join("extension"),
                bundled_ytdlp: Some(bundle.join(YTDLP_DIRECTORY)),
                parent: parent.clone(),
            };
            install_runtime(&site, register, |_, _| Ok(())).unwrap();
            apply(&registered_helper(&parent));

            // The launch probe of the damaged helper fails; the pass repairs it.
            let repaired = maintain_runtime(&site, register, |host, _| {
                if executable_with_size(host, manifest.native_host.bytes)
                    && file_manifest(host).as_ref() == Some(&manifest.native_host)
                {
                    Ok(())
                } else {
                    Err(std::io::Error::other("the helper does not start"))
                }
            })
            .unwrap_or_else(|error| panic!("{damage}: {error}"));

            assert_eq!(repaired.change, RuntimeChange::Reverified, "{damage}");
            assert!(
                installed_binary_matches(&bundle.join("native-host"), &registered_helper(&parent)),
                "{damage}"
            );
            assert!(
                manifest_is_registered(&registration, &registered_helper(&parent)),
                "{damage}"
            );
        }
    }

    /// A package damaged again keeps one copy aside, not one per repair.
    #[test]
    fn a_package_damaged_twice_keeps_one_copy_aside() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed");
        let (bundle, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        let install = || {
            install_runtime_from_sources(
                &parent,
                manifest.clone(),
                &bundle.join("native-host"),
                &bundle.join("extension"),
                Some(&bundle.join(YTDLP_DIRECTORY)),
                |_| Ok(()),
            )
        };
        install().unwrap();
        let package_id = read_runtime_journal(&parent).unwrap().unwrap().package_id;
        let host = parent.join("packages").join(&package_id).join("native-host");
        for damage in [&b"first damage"[..], &b"second damage"[..]] {
            std::fs::write(&host, damage).unwrap();
            install().unwrap();
        }
        let quarantined: Vec<_> = std::fs::read_dir(parent.join("quarantine"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(quarantined, vec![std::ffi::OsString::from(&package_id)]);
        assert_eq!(
            std::fs::read(parent.join("quarantine").join(&package_id).join("native-host")).unwrap(),
            b"second damage"
        );
    }

    #[test]
    fn current_recent_marker_uses_metadata_only_fast_path() {
        let now = 10_000_000;
        let build = manifest("1.2.3");
        let marker = RuntimeInstallMarker {
            manifest: build.clone(),
            verified_at_unix_seconds: now - 60,
        };
        assert!(marker_allows_fast_registration(Some(&marker), &build, now));
    }

    #[test]
    fn app_update_requires_verified_installation() {
        let now = 10_000_000;
        let marker = RuntimeInstallMarker {
            manifest: manifest("1.2.2"),
            verified_at_unix_seconds: now - 60,
        };
        assert!(!marker_allows_fast_registration(
            Some(&marker),
            &manifest("1.2.3"),
            now
        ));
    }

    #[test]
    fn older_app_reuses_the_newer_runtime_without_downgrade() {
        let installed = RuntimeInstallMarker {
            manifest: manifest("1.3.0"),
            verified_at_unix_seconds: 0,
        };
        assert_eq!(
            runtime_install_decision(Some(&installed), &manifest("1.2.0")),
            Ok(RuntimeInstallDecision::ReuseNewer)
        );
    }

    #[test]
    fn release_version_cannot_be_reused_for_changed_bytes() {
        let installed = RuntimeInstallMarker {
            manifest: manifest("1.2.0"),
            verified_at_unix_seconds: 0,
        };
        let mut changed = manifest("1.2.0");
        changed.native_host.sha256 = "other-build".into();
        assert!(runtime_install_decision(Some(&installed), &changed).is_err());
        changed.build_profile = "debug".into();
        assert_eq!(
            runtime_install_decision(Some(&installed), &changed),
            Ok(RuntimeInstallDecision::Install)
        );
    }

    #[test]
    fn identical_runtime_content_is_accepted_across_development_and_release_profiles() {
        for (installed_profile, candidate_profile) in [("debug", "release"), ("release", "debug")] {
            let mut installed = RuntimeInstallMarker {
                manifest: manifest("1.2.0"),
                verified_at_unix_seconds: 0,
            };
            installed.manifest.build_profile = installed_profile.into();
            let mut candidate = installed.manifest.clone();
            candidate.build_profile = candidate_profile.into();
            assert_eq!(
                runtime_install_decision(Some(&installed), &candidate),
                Ok(RuntimeInstallDecision::Install)
            );
        }
    }

    #[test]
    fn a_local_build_replaces_another_build_of_the_same_version() {
        // The case of 30.09.2026: the installed helper came from a separate
        // development build, and the next local app build refused to put its
        // own in place, so the helper could never be repaired.
        let mut installed = RuntimeInstallMarker {
            manifest: manifest("0.1.0"),
            verified_at_unix_seconds: 0,
        };
        installed.manifest.build_profile = "debug".into();
        let mut candidate = manifest("0.1.0");
        candidate.build_profile = "local".into();
        candidate.native_host.sha256 = "next-local-build".into();
        assert_eq!(
            runtime_install_decision(Some(&installed), &candidate),
            Ok(RuntimeInstallDecision::Install)
        );
        // A public package of the same version still may not.
        candidate.build_profile = "release".into();
        assert!(runtime_install_decision(Some(&installed), &candidate).is_err());
    }

    #[test]
    fn release_rejects_changed_content_even_when_installed_profile_is_development() {
        let mut installed = RuntimeInstallMarker {
            manifest: manifest("1.2.0"),
            verified_at_unix_seconds: 0,
        };
        installed.manifest.build_profile = "debug".into();
        for field in [
            "host_hash",
            "host_bytes",
            "extension_hash",
            "extension_bytes",
            "video_hash",
            "video_bytes",
            "host_build_id",
        ] {
            let mut candidate = installed.manifest.clone();
            candidate.build_profile = "release".into();
            match field {
                "host_hash" => candidate.native_host.sha256 = "different".into(),
                "host_bytes" => candidate.native_host.bytes += 1,
                "extension_hash" => candidate.extension.sha256 = "different".into(),
                "extension_bytes" => candidate.extension.bytes += 1,
                "video_hash" => candidate.ytdlp.as_mut().unwrap().sha256 = "different".into(),
                "video_bytes" => candidate.ytdlp.as_mut().unwrap().bytes += 1,
                "host_build_id" => candidate.native_host_build_id = Some("different".into()),
                _ => unreachable!(),
            }
            assert!(
                matches!(
                    runtime_install_decision(Some(&installed), &candidate),
                    Err(RuntimePolicyError::ReleaseIdentityCollision(_))
                ),
                "{field}"
            );
        }
    }

    #[test]
    fn application_accepts_identical_development_payload_and_retains_its_package() {
        let tmp = TempDir::new().unwrap();
        let parent = tmp.path().join("managed");
        let (source, mut candidate) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        candidate.build_profile = "debug".into();
        install_runtime_from_sources(
            &parent,
            candidate.clone(),
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        let development_id = read_runtime_journal(&parent).unwrap().unwrap().package_id;
        candidate.build_profile = "release".into();
        install_runtime_from_sources(
            &parent,
            candidate.clone(),
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
            |_| Ok(()),
        )
        .unwrap();
        let marker: RuntimeInstallMarker =
            serde_json::from_slice(&std::fs::read(parent.join("runtime-install.json")).unwrap())
                .unwrap();
        assert_eq!(marker.manifest, candidate);
        assert!(runtime_package_matches(
            &parent.join("packages").join(development_id),
            &marker.manifest
        ));
        assert!(runtime_package_matches(&parent, &marker.manifest));
    }

    #[test]
    fn installers_serialize_and_release_the_lock_on_owner_exit() {
        let tmp = TempDir::new().unwrap();
        let owner = runtime_install_lock(tmp.path()).unwrap();
        assert!(runtime_install_lock(tmp.path()).is_err());
        drop(owner);
        assert!(runtime_install_lock(tmp.path()).is_ok());
    }

    #[test]
    fn unknown_marker_schema_and_unordered_versions_are_not_overwritten() {
        let mut installed = RuntimeInstallMarker {
            manifest: manifest("1.2.0"),
            verified_at_unix_seconds: 0,
        };
        installed.manifest.schema_version = 2;
        assert!(runtime_install_decision(Some(&installed), &manifest("1.3.0")).is_err());
        installed.manifest.schema_version = 1;
        installed.manifest.app_version = "experimental".into();
        assert!(runtime_install_decision(Some(&installed), &manifest("1.3.0")).is_err());
    }

    #[test]
    fn expired_marker_requires_bounded_integrity_pass() {
        let now = 10_000_000;
        let build = manifest("1.2.3");
        let marker = RuntimeInstallMarker {
            manifest: build.clone(),
            verified_at_unix_seconds: now - INTEGRITY_CHECK_INTERVAL_SECONDS - 1,
        };
        assert!(!marker_allows_fast_registration(Some(&marker), &build, now));
    }

    #[test]
    fn ytdlp_resolver_matches_the_unpacked_tauri_bundle_resource() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(
            config["bundle"]["resources"]["binaries/yt-dlp-onedir/"],
            serde_json::json!("binaries/yt-dlp-onedir/")
        );
        assert!(config["bundle"]["resources"]["binaries/yt-dlp"].is_null());
        assert_eq!(
            config["bundle"]["resources"]["../build/clipper-extension/"],
            serde_json::json!("clipper-extension/")
        );
        let tmp = TempDir::new().unwrap();
        let contents = tmp.path().join("Mine.app/Contents");
        std::fs::create_dir_all(contents.join("MacOS")).unwrap();
        let resource = contents.join("Resources/binaries/yt-dlp-onedir");
        std::fs::create_dir_all(&resource).unwrap();
        let executable = contents.join("MacOS/mine");
        std::fs::write(&executable, b"app").unwrap();
        std::fs::write(resource.join("yt-dlp"), b"unpacked launcher").unwrap();
        assert_eq!(bundled_ytdlp_path(&executable), Some(resource));
    }

    /// A one-file build is never taken from a bundle, in any layout an older
    /// build used: it unpacks its Python at every start (О8.1).
    #[test]
    fn ytdlp_resolver_never_takes_a_one_file_build() {
        let tmp = TempDir::new().unwrap();
        let contents = tmp.path().join("Mine.app/Contents");
        std::fs::create_dir_all(contents.join("Resources/binaries")).unwrap();
        std::fs::write(contents.join("Resources/binaries/yt-dlp"), b"one-file build").unwrap();
        std::fs::write(contents.join("Resources/yt-dlp"), b"legacy one-file build").unwrap();
        assert!(bundled_ytdlp_path(&contents.join("MacOS/mine")).is_none());
        // A directory without its launcher is not the tool either.
        std::fs::create_dir_all(contents.join("Resources/binaries/yt-dlp-onedir/_internal")).unwrap();
        assert!(bundled_ytdlp_path(&contents.join("MacOS/mine")).is_none());
    }

    #[test]
    fn installing_the_unpacked_ytdlp_replaces_a_one_file_build_beside_the_helper() {
        let tmp = TempDir::new().unwrap();
        let (source, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        let parent = tmp.path().join("managed");
        std::fs::create_dir_all(&parent).unwrap();
        std::fs::write(parent.join("yt-dlp"), b"one-file build of an older install").unwrap();

        install_ytdlp_directory(&source.join(YTDLP_DIRECTORY), &parent).unwrap();
        let installed = parent.join(YTDLP_DIRECTORY);
        assert!(ytdlp_matches(&installed, manifest.ytdlp.as_ref().unwrap()));
        assert!(!parent.join("yt-dlp").exists());

        // Installing again over a damaged tree swaps the whole tree back.
        std::fs::remove_file(installed.join("_internal/Python")).unwrap();
        assert!(!ytdlp_matches(&installed, manifest.ytdlp.as_ref().unwrap()));
        install_ytdlp_directory(&source.join(YTDLP_DIRECTORY), &parent).unwrap();
        assert!(ytdlp_matches(&installed, manifest.ytdlp.as_ref().unwrap()));
        let leftovers: Vec<_> = std::fs::read_dir(&parent)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .filter(|name| name.to_string_lossy().starts_with(".yt-dlp-"))
            .collect();
        assert!(leftovers.is_empty(), "staging left behind: {leftovers:?}");
    }

    /// О5, О8.1: the periodic upkeep sees a file gone from, or cut short in,
    /// the `yt-dlp` beside the helper browsers launch, and a launcher that
    /// lost its executable bit.
    #[test]
    fn upkeep_notices_a_damaged_ytdlp_beside_the_registered_helper() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new().unwrap();
        let (source, manifest) = runtime_fixture(tmp.path(), "bundle", "1.0.0");
        let parent = tmp.path().join("managed");
        let id = prepare_runtime_package(
            &parent,
            &manifest,
            &source.join("native-host"),
            &source.join("extension"),
            Some(&source.join(YTDLP_DIRECTORY)),
        )
        .unwrap();
        let package = parent.join("packages").join(id);
        std::fs::copy(source.join("native-host"), parent.join("native-host")).unwrap();
        std::fs::set_permissions(parent.join("native-host"), std::fs::Permissions::from_mode(0o755))
            .unwrap();
        install_ytdlp_directory(&package.join(YTDLP_DIRECTORY), &parent).unwrap();
        copy_payload_tree(&source.join("extension"), &parent.join("extension")).unwrap();
        let bundled_host = source.join("native-host");
        std::fs::set_permissions(&bundled_host, std::fs::Permissions::from_mode(0o755)).unwrap();
        let paths = RuntimeUpkeepPaths {
            bundled_host,
            bundled_extension: source.join("extension"),
            installed_host: parent.join("native-host"),
            installed_extensions: vec![parent.join("extension")],
            bundled_ytdlp: Some(source.join(YTDLP_DIRECTORY)),
            browser_manifests: vec![],
        };
        assert!(runtime_matches_bundle(&paths));

        let python = parent.join(YTDLP_DIRECTORY).join("_internal/Python");
        std::fs::write(&python, b"cut").unwrap();
        assert!(!runtime_matches_bundle(&paths), "a file cut short went unnoticed");
        std::fs::remove_file(&python).unwrap();
        assert!(!runtime_matches_bundle(&paths), "a missing file went unnoticed");
        std::fs::copy(source.join(YTDLP_DIRECTORY).join("_internal/Python"), &python).unwrap();
        assert!(runtime_matches_bundle(&paths));

        let launcher = parent.join(YTDLP_DIRECTORY).join(YTDLP_EXECUTABLE);
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!runtime_matches_bundle(&paths), "a launcher that cannot start went unnoticed");
    }

    #[test]
    fn extension_key_derives_the_registered_development_id() {
        use base64::Engine;
        let manifest: serde_json::Value =
            serde_json::from_str(include_str!("../../../extension/manifest.json")).unwrap();
        let key = base64::engine::general_purpose::STANDARD
            .decode(manifest["key"].as_str().unwrap())
            .unwrap();
        let hash = Sha256::digest(key);
        let id: String = hash[..16]
            .iter()
            .flat_map(|byte| {
                [
                    char::from(b'a' + (byte >> 4)),
                    char::from(b'a' + (byte & 15)),
                ]
            })
            .collect();
        assert_eq!(id, DEV_EXTENSION_ID);
    }

    #[test]
    fn registration_requires_the_exact_bundled_path_and_allowlist() {
        let tmp = TempDir::new().unwrap();
        let host = tmp.path().join("native-host");
        let path = tmp.path().join("manifest.json");
        let mut manifest = host_manifest(&host);
        std::fs::write(&path, serde_json::to_vec(&manifest).unwrap()).unwrap();
        assert!(manifest_is_registered(&path, &host));
        assert!(!manifest_is_registered(
            &path,
            &tmp.path().join("other-host")
        ));
        manifest["allowed_origins"] = serde_json::json!(["chrome-extension://*/"]);
        std::fs::write(&path, serde_json::to_vec(&manifest).unwrap()).unwrap();
        assert!(!manifest_is_registered(&path, &host));
    }

    #[test]
    fn binary_install_replaces_complete_bytes_without_mutating_existing_inode() {
        use std::io::Read;
        let tmp = TempDir::new().unwrap();
        let source = tmp.path().join("bundle");
        let destination = tmp.path().join("native-host");
        std::fs::write(&destination, b"old-running-binary").unwrap();
        let mut running = std::fs::File::open(&destination).unwrap();
        std::fs::write(&source, b"new-complete-binary").unwrap();
        install_binary(&source, &destination).unwrap();
        let mut old = String::new();
        running.read_to_string(&mut old).unwrap();
        assert_eq!(old, "old-running-binary");
        let retained = destination.parent().unwrap().join("retained").join(format!(
            "native-host-{:x}",
            Sha256::digest(b"old-running-binary")
        ));
        assert_eq!(std::fs::read(retained).unwrap(), b"old-running-binary");
        assert_eq!(std::fs::read(&destination).unwrap(), b"new-complete-binary");
        assert!(installed_binary_matches(&source, &destination));
    }

    #[test]
    fn missing_source_and_destination_do_not_match() {
        let tmp = TempDir::new().unwrap();
        assert!(!installed_binary_matches(
            &tmp.path().join("source"),
            &tmp.path().join("target")
        ));
    }

    #[test]
    fn extension_install_replaces_the_complete_directory_and_removes_stale_files() {
        let tmp = TempDir::new().unwrap();
        let source = tmp.path().join("bundle");
        let destination = tmp.path().join("installed/extension");
        std::fs::create_dir_all(source.join("dist")).unwrap();
        std::fs::create_dir_all(&destination).unwrap();
        std::fs::write(source.join("manifest.json"), b"bundle manifest").unwrap();
        std::fs::write(source.join("dist/popup.js"), b"bundle script").unwrap();
        std::fs::write(destination.join("manifest.json"), b"old manifest").unwrap();
        std::fs::write(destination.join("stale.js"), b"stale").unwrap();

        install_extension_directory(&source, &destination).unwrap();

        assert!(installed_extension_matches(&source, &destination));
        assert!(!destination.join("stale.js").exists());
        let retained: Vec<_> = std::fs::read_dir(destination.parent().unwrap().join("retained"))
            .unwrap()
            .collect();
        assert_eq!(retained.len(), 1);
        assert_eq!(
            std::fs::read(destination.join("dist/popup.js")).unwrap(),
            b"bundle script"
        );
    }

    #[cfg(unix)]
    #[test]
    fn extension_install_rejects_symlinks_from_the_bundle() {
        use std::os::unix::fs::symlink;

        let tmp = TempDir::new().unwrap();
        let source = tmp.path().join("bundle");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join("manifest.json"), b"manifest").unwrap();
        symlink(source.join("manifest.json"), source.join("linked.json")).unwrap();

        let error = install_extension_directory(&source, &tmp.path().join("installed/extension"))
            .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    }
}
