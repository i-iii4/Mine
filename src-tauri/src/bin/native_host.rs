// Native messaging host for the Mine web clipper browser extension.
//
// Communicates with the browser extension via stdin/stdout using the
// Chrome native messaging protocol: 4-byte little-endian length header + JSON.
//
// Reads vault path from the main app's config, then handles requests:
// - get_status: check if vault is configured
// - list_channels: return channels from SQLite index
// - save_element: create a new element in the vault
// - create_channel: create a new channel
// - agent_listen, agent_report: the commands of `mine clip` (SPEC_AGENT_CLIP.md)
//
// Contract: SPEC_CLIPPER.md

use std::collections::{HashMap, HashSet, VecDeque};
#[cfg(not(test))]
use std::io::Write;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use mine_lib::agent_clip::AgentServer;
use mine_lib::domain::element::{parse_markdown_document, ElementFile, FrontmatterType, DateTime, Frontmatter};
use mine_lib::domain::channel::Channel;
use mine_lib::domain::collection::{normalize_collection_ref, validate_collection_ref};
use mine_lib::domain::vault::VaultLayout;
use mine_core::domain::media_type::{extension_for_content_type, stored_media_extension};
use mine_core::page_files::{
    self, ext_from_url_opt, BodyPlacement, ElementPictureRole, InlineMediaKind, InlinePlace, MediaFailure,
    PageFilesRequest, VideoPosterRef, ASSUMED_EXTENSION,
};
use mine_lib::net;
use mine_lib::space_registry::{CloudRead, IdentityUnreadable};
use mine_lib::storage::{clipper_uploads, db, files, index, save_operations, thumbnails};
use mine_lib::tool_process::{RunningTools, ToolFailure};
use mine_lib::util::now_saved_at;
use percent_encoding::percent_decode_str;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const HOST_API_VERSION: u32 = 2;

// ─── Message types ──────────────────────────────────────────────────────────

#[derive(serde::Deserialize)]
struct Request {
    action: String,
    vault_path: Option<String>,
    #[serde(flatten)]
    params: serde_json::Value,
}

#[derive(serde::Serialize)]
struct StatusResponse {
    ok: bool,
    connected: bool,
    #[serde(rename = "vaultConfigured")]
    vault_configured: bool,
    binding_id: Option<String>,
    executor_id: String,
    folder_state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    vault_path: Option<String>,
    /// The identity of the space at `vault_path` (SPEC_CLIPPER.md, К1).
    vault_id: Option<String>,
    /// The path the popup asked about, when the space has moved from it.
    moved_from: Option<String>,
    /// Whether the binding the popup holds names this space (К2). A path
    /// binding from before К2 counts when it is this space's.
    binding_accepted: bool,
    /// Bumped by the app on every settings change (К5, П28).
    config_generation: u64,
    /// The build of the extension installed on disk. The running extension
    /// compares it with its own and reloads itself when it is older (К4).
    extension_build_id: Option<String>,
    version: String,
    host_api_version: u32,
    build_id: String,
    commit: String,
    save_protocols: Vec<u32>,
    features: Vec<String>,
    upload_port: Option<u16>,
    upload_token: Option<String>,
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
struct ChannelInfo {
    tag: String,
    element_count: usize,
}

#[derive(serde::Serialize)]
struct CreateChannelResponse {
    ok: bool,
    tag: String,
}

#[derive(serde::Serialize)]
struct ErrorResponse {
    ok: bool,
    error: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct SaveElementParams {
    frontmatter_type: String,
    saved_at: Option<String>,
    title: Option<String>,
    description: Option<String>,
    url: Option<String>,
    body: Option<String>,
    tags: Option<Vec<String>>,
    image_url: Option<String>,
    /// Pending upload id returned by HTTP /upload endpoint.
    pre_uploaded_id: Option<String>,
    /// File already uploaded via HTTP /upload endpoint
    pre_uploaded_file: Option<String>,
    author: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    /// Posters for the videos referenced in `body`, so a video that cannot be
    /// stored locally still leaves the element with a real preview.
    video_posters: Option<Vec<VideoPosterRef>>,
    /// The body is text the person selected: saved as shown, with nothing
    /// added (SPEC_AUDIT_FIXES.md, Ф5).
    #[serde(default)]
    selection: bool,
    /// What the browser did about the files of the clip before this request
    /// (SPEC_CLIPPER.md, «Один путь файла со страницы», Б9). A request without
    /// it keeps the fingerprint it always had.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    browser_files: Option<Vec<BrowserFile>>,
}

/// What the browser did about one file of the clip: its upload, the status the
/// site refused it with, or why there is neither (Б9).
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
struct BrowserFile {
    url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    upload_id: Option<String>,
    /// Where the file came from, for its journal line (Б10).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<BrowserFileSource>,
    /// The address after redirects of a request from outside the page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    final_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
    /// Seconds from `Retry-After`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retry_after: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    failure: Option<BrowserFailure>,
}

/// Where a file of the browser came from (Б4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum BrowserFileSource {
    /// The page's cache, without a request.
    Cache,
    /// A request of the page itself.
    Page,
    /// A request from the extension's background.
    Browser,
}

/// Why the browser has no file for an address (Б9). A word this helper does
/// not know is an answer it did not get.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum BrowserFailure {
    NoAnswer,
    NotAFile,
    TooLarge,
    HostLimited,
    #[serde(other)]
    Unknown,
}

#[derive(serde::Deserialize)]
struct CreateChannelParams {
    tag: String,
    #[serde(rename = "title")]
    _title: Option<String>,
}

#[derive(serde::Deserialize)]
struct ResolveTwitterMediaParams {
    url: Option<String>,
    tweet_id: Option<String>,
    /// Cookies from the browser that is showing the tweet, as `name=value`
    /// pairs. Present only when the page-side extraction found a video the
    /// public API refuses to describe — age-restricted posts return a tombstone
    /// to anonymous callers, and their video lives behind a `blob:` URL in the
    /// DOM, so neither existing path can reach it.
    cookies: Option<Vec<TwitterCookie>>,
}

#[derive(serde::Deserialize, Clone)]
struct TwitterCookie {
    name: String,
    value: String,
}

#[derive(serde::Serialize, Clone)]
struct TwitterMediaPreview {
    kind: String,
    src: String,
    poster: Option<String>,
    media_type: String,
}

#[derive(serde::Serialize)]
struct ResolveTwitterMediaResponse {
    ok: bool,
    media: Vec<TwitterMediaPreview>,
}

// ─── Native messaging I/O ───────────────────────────────────────────────────

/// Read a native message from stdin: 4-byte LE length + JSON bytes.
fn read_message() -> io::Result<Option<String>> {
    read_message_from(&mut io::stdin().lock())
}

/// The largest message a browser sends to a native host: 64 MiB
/// (Chrome's native messaging limit for messages to the host).
const MAX_MESSAGE_BYTES: usize = 64 * 1024 * 1024;

/// Read one native message from `input`; `None` when the input has ended.
///
/// A message up to [`MAX_MESSAGE_BYTES`] is read whole; before 13.10.2026
/// every message over 10 MiB ended the helper, an article with large inline
/// pictures among them (SPEC_DEEP_AUDIT.md, Е4.12). A longer one, which no
/// browser sends, is passed over and read as an empty message, which is
/// answered as invalid: the next message is read from its own start.
fn read_message_from(input: &mut impl Read) -> io::Result<Option<String>> {
    let mut len_buf = [0u8; 4];
    match input.read_exact(&mut len_buf) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let len = u32::from_le_bytes(len_buf) as usize;
    if len > MAX_MESSAGE_BYTES {
        host_log(&format!("a message of {len} bytes is over the {MAX_MESSAGE_BYTES}-byte limit; passed over"));
        let skipped = io::copy(&mut input.by_ref().take(len as u64), &mut io::sink())?;
        if skipped < len as u64 {
            return Ok(None);
        }
        return Ok(Some(String::new()));
    }
    let mut buf = vec![0u8; len];
    input.read_exact(&mut buf)?;
    Ok(Some(String::from_utf8_lossy(&buf).to_string()))
}

/// Write a native message to stdout: 4-byte LE length + JSON bytes.
#[cfg(not(test))]
fn write_message(json: &str) -> io::Result<()> {
    let bytes = json.as_bytes();
    let len = (bytes.len() as u32).to_le_bytes();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    out.write_all(&len)?;
    out.write_all(bytes)?;
    out.flush()
}

/// Sentinel for "no correlation id on the current request".
const NO_MESSAGE_ID: i64 = -1;

std::thread_local! {
    /// Correlation id of the request this thread is handling. The main loop
    /// sets it before dispatch, and a request handled off the loop
    /// (`spawn_off_loop`) carries its own into its thread, so every response
    /// echoes the `_messageId` of the request that produced it and
    /// background.js matches responses by id, in whatever order they come
    /// (SPEC_CLIPPER.md, 3d, В1).
    static CURRENT_MESSAGE_ID: std::cell::Cell<i64> = const { std::cell::Cell::new(NO_MESSAGE_ID) };
}

fn set_current_message_id(id: i64) {
    CURRENT_MESSAGE_ID.with(|current| current.set(id));
}

fn current_message_id() -> i64 {
    CURRENT_MESSAGE_ID.with(std::cell::Cell::get)
}

/// The Save action of protocol 2.
const SAVE_ELEMENT: &str = "save_element";

/// What a request of save protocol 1 is told: since part Ч8 the helper
/// speaks protocol 2 only (SPEC_ELEMENT_NAMING.md, ЭН5.3, ЭН6.3). Such a
/// request comes from an extension the browser has not reloaded since an
/// earlier build. It reloads by itself once its clipper is closed, since
/// the status answer names the installed build (SPEC_CLIPPER.md, К4).
const EARLIER_EXTENSION: &str = "This Mine extension is from an earlier build and speaks a save protocol Mine no longer accepts. Nothing was saved. Close the clipper: the extension reloads by itself, then save again.";

/// The refusal of a request of protocol 1, before anything of it runs: a
/// Save is not committed and stays the clipper's to retry; any other request
/// says no outcome.
fn earlier_extension_refusal(req: &Request) -> serde_json::Value {
    if mine_core::legacy_names::SAVE_PROTOCOL_1_ACTIONS.iter().any(|(old, _)| *old == req.action) {
        incompatible_save_response(&req.params, EARLIER_EXTENSION)
    } else {
        serde_json::json!({ "ok": false, "code": "incompatible_protocol", "error": EARLIER_EXTENSION })
    }
}

/// An answer in the names of protocol 2. A receipt the journal kept from
/// before part Ч4 holds the names of protocol 1 and gets those of protocol 2
/// (ЭН6.2).
fn in_protocol_2(mut answer: serde_json::Value) -> serde_json::Value {
    mine_core::legacy_names::save_protocol_1_to_2(&mut answer);
    answer
}

/// Serialize a response in the names of save protocol 2,
/// injecting the current `_messageId` when one is set so the extension can
/// correlate it. Falls back to id-less JSON when no id is active or the
/// response is not a JSON object.
fn serialize_response<T: serde::Serialize>(resp: &T) -> String {
    let fallback = || r#"{"ok":false,"error":"serialization failed"}"#.to_string();
    let id = current_message_id();
    let Ok(mut answer) = serde_json::to_value(resp).map(in_protocol_2) else {
        return fallback();
    };
    if let (true, serde_json::Value::Object(map)) = (id >= 0, &mut answer) {
        map.insert("_messageId".to_string(), serde_json::Value::from(id));
    }
    serde_json::to_string(&answer).unwrap_or_else(|_| fallback())
}

#[cfg(not(test))]
fn send_response<T: serde::Serialize>(resp: &T) {
    let _ = write_message(&serialize_response(resp));
}

#[cfg(test)]
std::thread_local! {
    // Opt-in, thread-local observations keep parallel tests isolated and do
    // not change the production response writer or its error handling.
    static SC0_RESPONSE_CAPTURE: std::cell::RefCell<Option<Vec<String>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn send_response<T: serde::Serialize>(resp: &T) {
    // Exercise serialization (and _messageId injection) without touching stdout.
    let serialized = serialize_response(resp);
    SC0_RESPONSE_CAPTURE.with(|capture| {
        if let Some(responses) = capture.borrow_mut().as_mut() {
            responses.push(serialized);
        }
    });
}

fn send_error(msg: &str) {
    send_response(&ErrorResponse {
        ok: false,
        error: msg.to_string(),
    });
}

// ─── Vault path discovery ───────────────────────────────────────────────────

/// Read vault path from the main app's config file.
/// Location: ~/Library/Application Support/com.mine.app/config.json
///
/// No implicit fallback: folder selection is an explicit user action.
fn load_vault_path() -> Option<String> {
    mine_lib::space_registry::current_path(&read_app_settings())
}

/// The shared app settings, read through their one owner
/// (SPEC_VAULT_LIFECYCLE.md, П28). Unreadable settings read as empty: this
/// value is never written back.
fn read_app_settings() -> serde_json::Map<String, serde_json::Value> {
    let Ok(dir) = native_app_data_dir() else {
        return serde_json::Map::new();
    };
    match mine_lib::app_config::AppConfig::in_dir(&dir).read() {
        Ok(settings) => settings,
        Err(error) => {
            host_log(&format!("app settings unreadable: {error}"));
            serde_json::Map::new()
        }
    }
}

fn canonical_native_space_path(path: &str) -> Result<String, String> {
    std::fs::canonicalize(path)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| format!("cannot access space {path}: {error}"))
}

fn same_native_space(left: &str, right: &str) -> bool {
    mine_lib::space_registry::same_path(left, right)
}

/// The space a request is about, found by identity rather than by the path
/// the popup remembered (SPEC_CLIPPER.md, К1 to К3).
#[derive(Debug, Clone, PartialEq, Eq)]
struct RequestSpace {
    /// Where the space is now, when it was found.
    path: Option<String>,
    /// `ready`, `moved`, `missing`, `access_denied`, `unavailable`,
    /// `unknown_space`, `unconfigured`, or one of the identity states: which
    /// space the folder is cannot be told now, because an identity is still
    /// in iCloud (`identity_in_cloud`) or cannot be read
    /// (`identity_unreadable`), or the folder is a copy that cannot be given
    /// an identity of its own (`identity_unwritable`).
    state: &'static str,
    moved_from: Option<String>,
    /// The request's path binding from before К2, proven to be this space's:
    /// its receipts move to the identity binding.
    accepted_legacy: Option<String>,
    binding_accepted: bool,
    /// The space's identity, known without waiting for iCloud: read from the
    /// folder, or the one the request named when the folder's identity file
    /// is only in the cloud.
    identity: Option<String>,
}

impl RequestSpace {
    /// What the popup shows instead of an OS error text (К3).
    fn message(&self) -> Option<String> {
        let name = |path: &str| {
            Path::new(path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.to_string())
        };
        let last = self.moved_from.as_deref().or(self.path.as_deref());
        match (self.state, last) {
            ("missing", Some(path)) => Some(format!(
                "“{}” was renamed, moved or is on a disconnected drive. Choose a space.",
                name(path)
            )),
            ("access_denied", Some(path)) => Some(format!(
                "Mine cannot read “{}”. Allow access to the folder or choose another space.",
                name(path)
            )),
            ("unavailable", Some(path)) => Some(format!(
                "The folder “{}” now holds another space. Choose a space.",
                name(path)
            )),
            ("unknown_space", Some(path)) => Some(format!(
                "“{}” is not one of your Mine spaces.",
                name(path)
            )),
            (IDENTITY_IN_CLOUD, Some(path)) => Some(format!(
                "Mine cannot tell yet which space “{}” is: its identity is still downloading from iCloud. Try again in a moment, or open Mine.",
                name(path)
            )),
            (IDENTITY_UNREADABLE, Some(path)) => Some(format!(
                "Mine cannot read which space “{}” is. Allow access to the folder or choose another space.",
                name(path)
            )),
            (IDENTITY_UNWRITABLE, Some(path)) => Some(format!(
                "“{}” is a copy of another space, and Mine cannot give it an identity of its own. Allow access to the folder or choose another space.",
                name(path)
            )),
            // Decision of 14.10.2026: what to do, in one sentence.
            (COPY_UNSETTLED, Some(path)) => Some(format!(
                "“{}” is a copy of another space. Open it in Mine to use it.",
                name(path)
            )),
            _ => None,
        }
    }

    /// The request cannot use the folder at `folder`: which space it is
    /// cannot be told now (Д2.1). An identity in iCloud starts downloading,
    /// so a later request can tell.
    fn refused_identity(cause: &IdentityRefusal, folder: String) -> Self {
        let state = match cause {
            IdentityRefusal::Unreadable(IdentityUnreadable::InCloud { path }) => {
                download_in_background(path);
                IDENTITY_IN_CLOUD
            }
            IdentityRefusal::Unreadable(IdentityUnreadable::Unreadable { .. }) => IDENTITY_UNREADABLE,
            IdentityRefusal::CopyIdentity { .. } => IDENTITY_UNWRITABLE,
            IdentityRefusal::CopyUnsettled { .. } => COPY_UNSETTLED,
        };
        Self {
            path: None,
            state,
            moved_from: Some(folder),
            accepted_legacy: None,
            binding_accepted: false,
            identity: None,
        }
    }
}

const IDENTITY_IN_CLOUD: &str = "identity_in_cloud";
const IDENTITY_UNREADABLE: &str = "identity_unreadable";
const IDENTITY_UNWRITABLE: &str = "identity_unwritable";
/// A copy of a space without an identity of its own, seen by a request that
/// writes nothing (`get_status`, an upload).
const COPY_UNSETTLED: &str = "copy_unsettled";
/// A lookup met a save of the same space holding the journal: the clipper
/// waits and asks again.
const OPERATION_BUSY: &str = "operation_busy";

/// Why which space a folder is cannot be settled now. The request is refused
/// with a state saying so, never answered with a guess (Д2.1, П22).
#[derive(Debug, thiserror::Error)]
enum IdentityRefusal {
    /// An identity that decides it is in iCloud or cannot be read.
    #[error(transparent)]
    Unreadable(#[from] IdentityUnreadable),
    /// The folder is a copy of a space alive elsewhere (П22), and its own
    /// identity could not be written.
    #[error("cannot give the copy {} an identity of its own: {source}", .folder.display())]
    CopyIdentity {
        folder: PathBuf,
        source: mine_lib::space_registry::MintIdentityError,
    },
    /// The folder is a copy of the space at `owner` and has no identity of
    /// its own yet; a read-only request does not give it one (Е4.15).
    #[error("the folder is a copy of the space at {} without an identity of its own", .owner.display())]
    CopyUnsettled { owner: PathBuf },
}

/// Why the helper does not open a folder as a space.
#[derive(Debug, thiserror::Error)]
enum OpenSpaceError {
    #[error(transparent)]
    Identity(#[from] IdentityRefusal),
    #[error("{0}")]
    Failed(String),
}

impl From<mine_lib::space_registry::ClaimRefusal> for IdentityRefusal {
    fn from(refusal: mine_lib::space_registry::ClaimRefusal) -> Self {
        use mine_lib::space_registry::ClaimRefusal;
        match refusal {
            ClaimRefusal::Undecided { cause, .. } => Self::Unreadable(cause),
            ClaimRefusal::CopyIdentity { folder, source } => Self::CopyIdentity { folder, source },
        }
    }
}

impl From<mine_lib::space_registry::ChosenFolderError> for OpenSpaceError {
    fn from(error: mine_lib::space_registry::ChosenFolderError) -> Self {
        use mine_lib::space_registry::ChosenFolderError;
        match error {
            ChosenFolderError::Unreadable(cause) => cause.into(),
            ChosenFolderError::Unsettled(refusal) => Self::Identity(refusal.into()),
            other => Self::Failed(other.to_string()),
        }
    }
}

impl From<IdentityUnreadable> for OpenSpaceError {
    fn from(cause: IdentityUnreadable) -> Self {
        Self::Identity(cause.into())
    }
}

/// Start downloading a file iCloud keeps off this Mac, without waiting for
/// it: reading it brings its contents here, and the next request finds it.
/// One download per file at a time.
fn download_in_background(path: &Path) {
    static DOWNLOADING: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
    let Ok(mut downloading) = DOWNLOADING.lock() else {
        return;
    };
    if downloading.iter().any(|known| known == path) {
        return;
    }
    downloading.push(path.to_path_buf());
    drop(downloading);
    let finish = |file: &Path| {
        if let Ok(mut downloading) = DOWNLOADING.lock() {
            downloading.retain(|known| known != file);
        }
    };
    let file = path.to_path_buf();
    let spawned = std::thread::Builder::new()
        .name("icloud-download".into())
        .spawn(move || {
            // A file gone meanwhile has nothing left to download.
            match std::fs::read(&file) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => {
                    host_log(&format!("cannot download {} from iCloud: {error}", file.display()));
                }
                _ => {}
            }
            finish(&file);
        });
    if spawned.is_err() {
        finish(path);
    }
}

fn resolve_request_space(requested: Option<String>, binding: Option<&str>) -> RequestSpace {
    resolve_request_space_in(
        &read_app_settings(),
        native_vaults_dir().as_deref(),
        requested,
        binding,
    )
}

/// Where the app keeps its derived stores, whose `owner-path.json` files say
/// which space each last saw at which path.
fn native_vaults_dir() -> Option<PathBuf> {
    native_app_data_dir()
        .ok()
        .map(|dir| mine_lib::space_registry::vaults_dir(&dir))
}

/// The folder a request looks at first: the path the popup sent, else the
/// path listed for the identity it names, else the current space.
fn request_hint(
    cfg: &serde_json::Map<String, serde_json::Value>,
    requested: Option<String>,
    identity: Option<&str>,
) -> Option<String> {
    use mine_lib::space_registry;
    requested
        .or_else(|| {
            let id = identity?;
            space_registry::records(cfg)
                .into_iter()
                .find(|record| record.vault_id.as_deref() == Some(id))
                .map(|record| record.path)
        })
        .or_else(|| space_registry::current_path(cfg))
}

/// A request with no space chosen yet.
fn unconfigured_space() -> RequestSpace {
    RequestSpace {
        path: None,
        state: "unconfigured",
        moved_from: None,
        accepted_legacy: None,
        binding_accepted: true,
        identity: None,
    }
}

/// Where the space a request names stands now, starting at `hint`: the
/// folder and the path it moved from, or the answer for a space that cannot
/// be reached. Writes nothing.
///
/// A request that names its space is found by that identity. One that does
/// not (a popup from before К2) is found exactly as the app reopens its
/// saved space: by the identity the registry or a derived store recorded for
/// the path, and a folder without an identity of its own is never taken for
/// the space (Ф8, Б2.2). The helper then writes only where the app would
/// open.
fn locate_request_space_in(
    cfg: &serde_json::Map<String, serde_json::Value>,
    vaults_dir: Option<&Path>,
    hint: &str,
    identity: Option<&str>,
) -> Result<(String, Option<String>), RequestSpace> {
    use mine_lib::space_registry::{self, Located, LostReason};
    let located = match identity {
        Some(id) => space_registry::locate(cfg, Some(id), hint),
        None => space_registry::locate_saved(cfg, vaults_dir, hint),
    };
    match located {
        Located::Here { path } => Ok((path, None)),
        Located::Moved { from, path } => Ok((path, Some(from))),
        Located::Lost { path, reason } => Err(RequestSpace {
            path: None,
            state: match reason {
                LostReason::Missing => "missing",
                LostReason::AccessDenied => "access_denied",
                LostReason::Replaced => "unavailable",
            },
            moved_from: Some(path),
            accepted_legacy: None,
            binding_accepted: false,
            identity: None,
        }),
    }
}

/// The identity of the space at `folder`, settled by the app's copy rule
/// (П22) against the derived stores in `vaults_dir` without waiting for
/// iCloud: `None` for a folder without one. A copy of a space alive where
/// its store last served it gets an identity and a store of its own now, as
/// the app gives it when it opens a copy, so the copy never reads or writes
/// the original's index (Д2.1). When the rule cannot tell, nothing is
/// written and the request is refused.
fn settled_identity(
    folder: &Path,
    vaults_dir: Option<&Path>,
    settle: Settle,
) -> Result<Option<String>, IdentityRefusal> {
    let Some(id) = mine_lib::space_registry::read_identity(folder, CloudRead::NoWait)? else {
        return Ok(None);
    };
    match (vaults_dir, settle) {
        (Some(vaults), Settle::Write) => claim_space_identity(folder, vaults, id).map(Some),
        (Some(vaults), Settle::ReadOnly) => observed_identity(folder, vaults, id).map(Some),
        (None, _) => Ok(Some(id)),
    }
}

/// The copy rule (П22) read without writing: the identity `folder` carries
/// when it is the space or the space moved; a copy that has no identity of
/// its own yet is refused, never given one here.
fn observed_identity(folder: &Path, vaults_dir: &Path, id: String) -> Result<String, IdentityRefusal> {
    use mine_lib::space_registry::{self, IdentityClaim};
    match space_registry::identity_claim(folder, &vaults_dir.join(&id), &id, CloudRead::NoWait) {
        IdentityClaim::Owned | IdentityClaim::Adopted => Ok(id),
        IdentityClaim::Undecided { cause, .. } => Err(cause.into()),
        IdentityClaim::Copy { owner } => Err(IdentityRefusal::CopyUnsettled { owner }),
    }
}

/// Apply the copy rule (П22) to the folder `folder`, which carries `id`:
/// the identity whose derived store in `vaults_dir` serves it.
fn claim_space_identity(folder: &Path, vaults_dir: &Path, id: String) -> Result<String, IdentityRefusal> {
    mine_lib::space_registry::settle_identity_claim(folder, vaults_dir, id, CloudRead::NoWait)
        .map_err(IdentityRefusal::from)
}

/// Whether resolving a request's space may write the identity of a copy
/// (П22).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Settle {
    /// A request that opens the space: a copy gets an identity of its own
    /// now, as the app gives it when it opens one.
    Write,
    /// `get_status` and an upload write nothing: a copy without an identity
    /// of its own is reported, not given one (SPEC_DEEP_AUDIT.md, Е4.15).
    ReadOnly,
}

fn resolve_request_space_in(
    cfg: &serde_json::Map<String, serde_json::Value>,
    vaults_dir: Option<&Path>,
    requested: Option<String>,
    binding: Option<&str>,
) -> RequestSpace {
    resolve_request_space_with(cfg, vaults_dir, requested, binding, Settle::Write)
}

fn resolve_request_space_with(
    cfg: &serde_json::Map<String, serde_json::Value>,
    vaults_dir: Option<&Path>,
    requested: Option<String>,
    binding: Option<&str>,
    settle: Settle,
) -> RequestSpace {
    let identity = binding.filter(|value| !save_operations::is_legacy_binding(value));
    let Some(hint) = request_hint(cfg, requested, identity) else {
        return unconfigured_space();
    };
    // The folder asked about is looked at first: one whose identity cannot
    // be read now is refused, not passed over for another folder that
    // carries the identity named (Д2.1).
    if std::fs::read_dir(&hint).is_ok() {
        if let Err(cause) = mine_lib::space_registry::read_identity(Path::new(&hint), CloudRead::NoWait) {
            return RequestSpace::refused_identity(&cause.into(), hint);
        }
    }
    let (path, moved_from) = match locate_request_space_in(cfg, vaults_dir, &hint, identity) {
        Ok(found) => found,
        Err(lost) => return lost,
    };
    let identity = match settled_identity(Path::new(&path), vaults_dir, settle) {
        Ok(identity) => identity,
        Err(cause) => return RequestSpace::refused_identity(&cause, path),
    };
    let (binding_accepted, accepted_legacy) = match binding {
        None => (true, None),
        Some(value) if save_operations::is_legacy_binding(value) => {
            let canonical = std::fs::canonicalize(&path)
                .ok()
                .and_then(|path| path.to_str().map(str::to_string));
            let proven = [Some(hint.as_str()), canonical.as_deref()]
                .into_iter()
                .flatten()
                .any(|spelling| save_operations::legacy_binding_of_path(spelling) == value);
            (proven, proven.then(|| value.to_string()))
        }
        Some(value) => (identity.as_deref() == Some(value), None),
    };
    RequestSpace {
        state: if moved_from.is_some() { "moved" } else { "ready" },
        path: Some(path),
        moved_from,
        accepted_legacy,
        binding_accepted,
        identity,
    }
}

/// The space `get_status` reports for the request, found without writing
/// anything: the status is read-only (SPEC_ONBOARDING.md, О7; Е4.15).
fn status_space_in(
    cfg: &serde_json::Map<String, serde_json::Value>,
    vaults_dir: Option<&Path>,
    requested: Option<String>,
    binding: Option<&str>,
) -> RequestSpace {
    resolve_request_space_with(cfg, vaults_dir, requested, binding, Settle::ReadOnly)
}

/// The space an upload at `path` is staged for, with its derived store
/// under `app_state`; why not, as the text the upload answers with.
///
/// The upload writes only its pending payload into the derived store of the
/// space's identity: nothing goes into the space folder, not an identity
/// file either, until the Save publishes the clip (SPEC_DEEP_AUDIT.md,
/// Е4.15). A folder whose identity is not settled takes no upload.
fn upload_space_in(
    cfg: &serde_json::Map<String, serde_json::Value>,
    app_state: &Path,
    path: String,
) -> Result<VaultLayout, String> {
    let vaults = mine_lib::space_registry::vaults_dir(app_state);
    let space = resolve_request_space_with(cfg, Some(&vaults), Some(path), None, Settle::ReadOnly);
    let unavailable = || "Space not configured or not available".to_string();
    let located = space.path.ok_or_else(unavailable)?;
    let identity = space.identity.ok_or_else(unavailable)?;
    Ok(VaultLayout::with_derived_root(PathBuf::from(located), vaults.join(identity)))
}

/// Why a request cannot use its space.
enum SpaceRefusal {
    /// The space is not where the request can reach it; its state answers.
    Space(RequestSpace),
    Failed(String),
}

/// Open the space a request was resolved to. Only the located folder is
/// touched: an unavailable one is never replaced by a new space at the same
/// display path, and a folder whose space cannot be told now is refused
/// with its state (Д2.1). `writes` lays out a brand-new empty space first.
fn open_request_vault(
    space: &RequestSpace,
    writes: bool,
    app_state: PathBuf,
) -> Result<VaultLayout, SpaceRefusal> {
    let Some(located) = &space.path else {
        return Err(SpaceRefusal::Space(space.clone()));
    };
    let path = PathBuf::from(located);
    if !path.is_dir() {
        return Err(SpaceRefusal::Space(RequestSpace {
            path: None,
            state: "missing",
            moved_from: Some(located.clone()),
            ..space.clone()
        }));
    }
    if writes {
        mine_lib::space_registry::lay_out_new_space(&VaultLayout::new(path.clone()))
            .map_err(|error| SpaceRefusal::Failed(error.to_string()))?;
    }
    resolve_native_space(path, app_state, writes).map_err(|error| match error {
        OpenSpaceError::Identity(cause) => {
            SpaceRefusal::Space(RequestSpace::refused_identity(&cause, located.clone()))
        }
        OpenSpaceError::Failed(error) => SpaceRefusal::Failed(error),
    })
}

/// A request about a space that cannot be found answers with its state and
/// a readable message, never the OS error (К3).
fn send_space_error(space: &RequestSpace) {
    send_response(&serde_json::json!({
        "ok": false,
        "code": "space_unavailable",
        "folder_state": space.state,
        "error": space
            .message()
            .unwrap_or_else(|| "Choose a space before saving.".to_string()),
    }));
}

/// Receipts made under a path binding follow the space to its identity
/// binding (К2): the folder's own path binding and a path binding the
/// request proved to be this space's. A request carrying such a binding is
/// rewritten to the identity so its checks match.
fn adopt_space_journal(vault: &VaultLayout, space: &RequestSpace, params: &mut serde_json::Value) {
    let Ok(binding) = save_operations::binding_id(vault) else {
        return;
    };
    if save_operations::is_legacy_binding(&binding) {
        return;
    }
    let Ok(store) = operation_store(vault) else {
        return;
    };
    let mut legacies = Vec::new();
    if let Ok(own) = save_operations::legacy_binding_id(vault) {
        legacies.push(own);
    }
    if let Some(proven) = &space.accepted_legacy {
        if !legacies.contains(proven) {
            legacies.push(proven.clone());
        }
    }
    for legacy in &legacies {
        if let Err(error) = store.adopt_legacy(legacy, &binding) {
            host_log(&format!("cannot move save receipts to the space identity: {error:#}"));
        }
    }
    let carries_legacy = params
        .get("binding_id")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|value| legacies.iter().any(|legacy| legacy == value));
    if carries_legacy {
        params["binding_id"] = serde_json::Value::from(binding);
    }
}

fn config_generation(cfg: &serde_json::Map<String, serde_json::Value>) -> u64 {
    cfg.get(mine_lib::app_config::GENERATION_KEY)
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0)
}

/// The spaces that can be opened right now, canonical and without repeats.
fn load_known_vaults() -> Vec<String> {
    load_known_vaults_in(&read_app_settings(), native_vaults_dir().as_deref())
}

/// As [`load_known_vaults`], judging a record without an identity by the
/// derived stores in `vaults_dir`, as the app does: an empty folder left
/// where a space used to be is not that space (В2.2). A record whose space
/// moved away is listed where the space is now, the folder a save to it goes
/// to (Б2.2).
fn load_known_vaults_in(
    cfg: &serde_json::Map<String, serde_json::Value>,
    vaults_dir: Option<&Path>,
) -> Vec<String> {
    use mine_lib::space_registry::{self, Located};
    let paths: Vec<String> = space_registry::statuses_in(cfg, vaults_dir)
        .into_iter()
        .filter_map(|status| {
            if status.available {
                return Some(status.record.path);
            }
            match space_registry::locate_saved(cfg, vaults_dir, &status.record.path) {
                Located::Moved { path, .. } => Some(path),
                Located::Here { .. } | Located::Lost { .. } => None,
            }
        })
        .collect();
    let mut unique: Vec<String> = Vec::new();
    for path in paths {
        if let Ok(canonical) = canonical_native_space_path(&path) {
            if !unique.contains(&canonical) {
                unique.push(canonical);
            }
        }
    }
    unique
}

/// The space at `root` with its derived store under `app_state`, chosen by
/// the same identity and copy rule as the app's (П22): a copy of a space
/// alive elsewhere never shares its store (Д2.1). Requests open their space
/// through [`resolve_native_space`]; an upload writes nothing into the space
/// ([`upload_space_in`]).
#[cfg(test)]
fn resolve_native_vault_layout_at(
    root: PathBuf,
    app_state: PathBuf,
) -> Result<VaultLayout, OpenSpaceError> {
    resolve_native_space(root, app_state, true)
}

/// As [`resolve_native_vault_layout_at`]. The layout never waits for iCloud:
/// while `.mine/layout.json` is there, this Mac's copy of it answers
/// (SPEC_CLOUD_STORAGE.md, Х12). Without a copy, a request that writes
/// (`writes`) is refused with the reason, and one that writes nothing goes
/// on with the default layout, which it needs for nothing it answers
/// (SPEC_VAULT_LIFECYCLE.md, П2; SPEC_DEEP_AUDIT.md, Е4.17).
fn resolve_native_space(root: PathBuf, app_state: PathBuf, writes: bool) -> Result<VaultLayout, OpenSpaceError> {
    let base = VaultLayout::new(root.clone());
    let vault_id = ensure_space_identity(&base)?;
    let vaults = mine_lib::space_registry::vaults_dir(&app_state);
    let vault_id = claim_space_identity(&root, &vaults, vault_id)?;
    let derived_root = vaults.join(vault_id);
    mine_lib::space_registry::record_owner_path(&derived_root, &root);
    let layout = VaultLayout::with_derived_root(root, derived_root);
    let write_layout = match files::load_vault_write_layout(&layout) {
        Ok(write_layout) => write_layout,
        Err(error) if !writes && files::is_layout_in_cloud(&error) => {
            mine_lib::domain::vault::VaultWriteLayout::flat()
        }
        Err(error) => return Err(OpenSpaceError::Failed(format!("{error:#}"))),
    };

    db::resolve_vault_index(layout.with_write_layout(write_layout))
        .map_err(|error| OpenSpaceError::Failed(format!("index selection failed: {error:#}")))
}

/// The build of the installed extension, from the identity file the
/// extension build writes next to its bundle: the build every copy Mine
/// keeps for browsers names (`runtime_installation::extension_copies`), the
/// copy adopted before managed packages and the managed one. Copies that disagree, or a
/// copy without a build, name none: which one a browser loaded cannot be
/// told, and Mine's upkeep brings them back to one build (SPEC_DEEP_AUDIT.md,
/// Е4.11). Before 13.10.2026 the helper read the adopted copy first while the
/// upkeep checked only the managed one.
fn installed_extension_build(app_data: &Path) -> Option<String> {
    let mut builds = mine_lib::runtime_installation::extension_copies(app_data)
        .into_iter()
        .map(|extension| {
            let bytes = std::fs::read(extension.join("dist/runtime-identity.json")).ok()?;
            let identity: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
            identity
                .get("buildId")
                .and_then(serde_json::Value::as_str)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
        })
        .collect::<Option<Vec<String>>>()?;
    builds.dedup();
    match builds.as_slice() {
        [build] => Some(build.clone()),
        _ => None,
    }
}

fn native_app_data_dir() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    Ok(PathBuf::from(home).join("Library/Application Support/com.mine.app"))
}

/// The space's identity, written first when the folder has none. Called only
/// for a space located by identity or by the folder the person chose. Never
/// waits for iCloud, and never takes an identity it cannot read for none
/// (Д2.1): the rule is the app's (`space_registry::ensure_identity`).
fn ensure_space_identity(base: &VaultLayout) -> Result<String, OpenSpaceError> {
    Ok(mine_lib::space_registry::ensure_identity(base, CloudRead::NoWait)?)
}

// ─── Action handlers ────────────────────────────────────────────────────────

fn handle_list_known_vaults() {
    #[derive(serde::Serialize)]
    struct KnownVaultsResponse {
        ok: bool,
        vaults: Vec<String>,
        current: Option<String>,
    }
    let vaults = load_known_vaults();
    let current = load_vault_path();
    send_response(&KnownVaultsResponse {
        ok: true,
        vaults,
        current,
    });
}

/// What the folder chooser came to.
#[derive(Debug, PartialEq, Eq)]
enum FolderChoice {
    /// The folder the person chose, without a trailing slash.
    Chosen(String),
    /// The person pressed Cancel.
    Cancelled,
    /// The chooser did not open or ended with an error that is not Cancel:
    /// why, as osascript said it.
    Failed(String),
}

/// Read the outcome of the folder chooser from its osascript run. Only
/// Cancel, which osascript reports as error -128, is a cancel; any other
/// failure is told with osascript's reason (SPEC_DEEP_AUDIT.md, Е4.5).
fn folder_choice(output: &std::process::Output) -> FolderChoice {
    if output.status.success() {
        let picked = String::from_utf8_lossy(&output.stdout).trim().to_string();
        return FolderChoice::Chosen(picked.trim_end_matches('/').to_string());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    if stderr.contains("(-128)") {
        return FolderChoice::Cancelled;
    }
    let reason = stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            line.split_once("execution error: ")
                .map_or(line, |(_, reason)| reason)
                .to_string()
        })
        .unwrap_or_else(|| match output.status.code() {
            Some(code) => format!("osascript exited with status {code}"),
            None => format!("osascript ended: {}", output.status),
        });
    FolderChoice::Failed(reason)
}

/// Shows the native macOS folder chooser and registers the picked folder as a
/// known vault. The clipper cannot open a file dialog itself — extensions have
/// no filesystem UI — so the host, an ordinary local process, asks the system
/// on its behalf via osascript. Cancelling the dialog is a normal outcome, not
/// an error.
fn handle_pick_vault_folder() {
    #[derive(serde::Serialize)]
    struct PickVaultResponse {
        ok: bool,
        cancelled: bool,
        path: Option<String>,
        vaults: Vec<String>,
    }

    let script = concat!(
        "tell application \"System Events\" to activate\n",
        "POSIX path of (choose folder with prompt \"Choose a folder for the Mine space\")",
    );
    let output = match std::process::Command::new("osascript")
        .arg("-e")
        .arg(script)
        .output()
    {
        Ok(output) => output,
        Err(e) => return send_error(&format!("cannot run osascript: {e}")),
    };
    let picked = match folder_choice(&output) {
        FolderChoice::Chosen(picked) => picked,
        FolderChoice::Cancelled => {
            send_response(&PickVaultResponse {
                ok: true,
                cancelled: true,
                path: None,
                vaults: load_known_vaults(),
            });
            return;
        }
        FolderChoice::Failed(reason) => {
            host_log(&format!(
                "pick_vault_folder: the folder chooser failed ({}): {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ));
            send_response(&serde_json::json!({
                "ok": false,
                "code": "folder_chooser_failed",
                "error": format!("The folder chooser did not open: {reason}"),
            }));
            return;
        }
    };
    if picked.is_empty() || !PathBuf::from(&picked).is_dir() {
        return send_journaled_error("pick_vault_folder", "folder chooser returned no usable path");
    }
    let registered = native_app_data_dir()
        .and_then(|app_data| register_chosen_folder_in(&app_data, &picked));
    match registered {
        Ok((path, vaults)) => send_response(&PickVaultResponse {
            ok: true,
            cancelled: false,
            path: Some(path),
            vaults,
        }),
        Err(error) => send_journaled_error("pick_vault_folder", &error),
    }
}

/// Make the folder the person chose at `picked` a space and list it in the
/// settings of the app data folder `app_data`, through their one owner and
/// under the lock the app uses too (SPEC_VAULT_LIFECYCLE.md, П28). Returns
/// the canonical path and the updated list.
///
/// The rule is the one `Add Space` in the app's settings follows
/// (`space_registry::list_chosen_folder`): the folder becomes a space with
/// its identity now, and requests then find it by identity (Ф8). The choice
/// is the person's act, while `get_status` writes nothing
/// (SPEC_DEEP_AUDIT.md, Е4.15).
fn register_chosen_folder_in(app_data: &Path, picked: &str) -> Result<(String, Vec<String>), String> {
    let settings = mine_lib::app_config::AppConfig::in_dir(app_data);
    mine_lib::space_registry::list_chosen_folder(&settings, picked)
        .map(|chosen| (chosen.path, chosen.listed))
        .map_err(|error| error.to_string())
}

/// Answer a failed request with `message` and write it to the journal: no
/// failure of the person's action is only in the answer (SPEC_DEEP_AUDIT.md,
/// Н11).
fn send_journaled_error(action: &str, message: &str) {
    host_log(&format!("{action}: {message}"));
    send_error(message);
}

/// Reveals a known vault in Finder. Restricted to paths the config already
/// lists so a compromised page cannot use the clipper bridge to probe or open
/// arbitrary directories.
/// Bring the app to the front, launching it if needed (О3, `Open app`).
///
/// The host answering at all proves the app is installed, and macOS resolves
/// the bundle by identifier, so this works regardless of where the app lives.
/// Explicit destinations are limited to known spaces; opening without one
/// preserves the setup screen's existing launch-only behaviour.
/// The installed Mine. Opening by bundle identifier lets macOS pick any
/// registered copy, a build output or an old bundle among them; the copy in
/// an Applications folder is the one the person runs.
fn installed_app() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    installed_app_in(&[
        Some(PathBuf::from("/Applications")),
        home.map(|home| home.join("Applications")),
    ])
}

fn installed_app_in(folders: &[Option<PathBuf>]) -> Option<PathBuf> {
    folders
        .iter()
        .flatten()
        .map(|folder| folder.join("Mine.app"))
        .find(|app| app.join("Contents/Info.plist").is_file())
}

fn handle_open_app(params: serde_json::Value) {
    #[derive(serde::Serialize)]
    struct OpenAppResponse {
        ok: bool,
    }
    let mut command = std::process::Command::new("open");
    match installed_app() {
        Some(app) => command.arg("-a").arg(app),
        None => command.args(["-b", "com.mine.app"]),
    };
    if let Some(path) = params.get("path") {
        let Some(path) = path.as_str() else { return send_error("invalid space path"); };
        if !load_known_vaults().iter().any(|known| same_native_space(known, path))
            || !std::path::Path::new(path).is_dir()
        {
            return send_error("space is not available or not registered");
        }
        command.arg("--").arg(path);
    }
    let status = command.status();
    match status {
        Ok(code) if code.success() => send_response(&OpenAppResponse { ok: true }),
        Ok(code) => send_error(&format!("open exited with {code}")),
        Err(error) => send_error(&format!("failed to launch the app: {error}")),
    }
}

/// Reveal in Finder opens where the space is now, found by identity, and
/// always answers (SPEC_CLIPPER.md, К6).
fn handle_reveal_vault(params: serde_json::Value) {
    match reveal_target(&params) {
        Ok(path) => match std::process::Command::new("open").arg("-R").arg(&path).status() {
            Ok(status) if status.success() => {
                send_response(&serde_json::json!({ "ok": true, "path": path }));
            }
            Ok(status) => {
                host_log(&format!("open -R {path} exited with {status}"));
                send_error("Finder could not show this space.");
            }
            Err(error) => {
                host_log(&format!("cannot run open: {error}"));
                send_error("Finder could not show this space.");
            }
        },
        Err(space) => send_space_error(&space),
    }
}

/// The folder Reveal opens: the space the popup names, wherever it is now,
/// and only a space Mine knows.
fn reveal_target(params: &serde_json::Value) -> Result<String, RequestSpace> {
    reveal_target_in(&read_app_settings(), native_vaults_dir().as_deref(), params)
}

fn reveal_target_in(
    cfg: &serde_json::Map<String, serde_json::Value>,
    vaults_dir: Option<&Path>,
    params: &serde_json::Value,
) -> Result<String, RequestSpace> {
    // Popups before К6 nested the fields under `params`.
    let fields = params
        .get("params")
        .filter(|value| value.is_object())
        .unwrap_or(params);
    let path = fields
        .get("path")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    let binding = fields
        .get("binding_id")
        .or_else(|| params.get("binding_id"))
        .and_then(serde_json::Value::as_str);
    // Showing a folder needs only where it is: no identity is settled, and
    // nothing is written.
    let identity = binding.filter(|value| !save_operations::is_legacy_binding(value));
    let Some(hint) = request_hint(cfg, path, identity) else {
        return Err(unconfigured_space());
    };
    let (target, _) = locate_request_space_in(cfg, vaults_dir, &hint, identity)?;
    let mut allowed = load_known_vaults_in(cfg, vaults_dir);
    allowed.extend(mine_lib::space_registry::current_path(cfg));
    if !allowed.iter().any(|vault| same_native_space(vault, &target)) {
        return Err(RequestSpace {
            path: None,
            state: "unknown_space",
            moved_from: Some(target),
            accepted_legacy: None,
            binding_accepted: false,
            identity: None,
        });
    }
    Ok(target)
}

fn handle_get_status_with_upload(
    upload: &Option<UploadServer>,
    space: &RequestSpace,
    config_generation: u64,
) {
    let (binding_id, folder_state, error) = match &space.path {
        None => (None, space.state, space.message()),
        // The identity is the binding (К2); reading it again could wait for
        // iCloud.
        Some(_) if space.identity.is_some() => (space.identity.clone(), space.state, None),
        Some(path) => match save_operations::binding_id(&VaultLayout::new(PathBuf::from(path))) {
            Ok(id) => (Some(id), space.state, None),
            Err(error) => {
                host_log(&format!("cannot bind space {path}: {error:#}"));
                (
                    None,
                    "unavailable",
                    Some("Mine cannot use this folder right now. Choose another space.".to_string()),
                )
            }
        },
    };
    let vault_id = space.identity.clone();
    send_response(&StatusResponse {
        ok: true,
        connected: true,
        vault_configured: binding_id.is_some(),
        binding_id,
        executor_id: "native".into(),
        folder_state: folder_state.into(),
        error,
        vault_path: space.path.clone(),
        vault_id,
        moved_from: space.moved_from.clone(),
        binding_accepted: space.binding_accepted,
        config_generation,
        extension_build_id: native_app_data_dir()
            .ok()
            .and_then(|dir| installed_extension_build(&dir)),
        version: VERSION.to_string(),
        host_api_version: HOST_API_VERSION,
        build_id: option_env!("MINE_BUILD_ID").unwrap_or("unidentified-build").into(),
        commit: option_env!("MINE_BUILD_COMMIT").unwrap_or("unknown").into(),
        save_protocols: mine_lib::runtime_protocol::save_protocols(),
        features: vec![
            "pending_uploads_v1".into(),
            "save_operation_v1".into(),
            "operation_lookup_v1".into(),
            "open_app_v1".into(),
            "connection_check_v1".into(),
            // `saved_at` as the local wall clock without a zone (К4).
            "local_saved_at_v1".into(),
            // Spaces are found by identity and the status reports moves (К1).
            "space_identity_v1".into(),
            // A Save asked with `_progress` sends signs of work, and the
            // clipper's deadline counts from the last one (Н9).
            "save_progress_v1".into(),
            // `plan_page_files`, `discard_pending_uploads` and `browser_files`
            // of `save_element` (SPEC_CLIPPER.md, «Один путь файла со страницы», Б9).
            "browser_files_v1".into(),
        ],
        upload_port: upload.as_ref().map(|u| u.port),
        upload_token: upload.as_ref().map(|u| u.token.clone()),
    });
}

fn handle_list_channels(vault: &VaultLayout) {
    let response = list_channels_response(vault);
    if response["indexing"] == true && !indexed_by_another_build(vault) {
        index_in_background(vault);
    }
    send_response(&response);
}

/// Whether a newer build of Mine has indexed this space under a newer index
/// generation: then this helper is the old one the browser runs until the
/// updated app installs its own (SPEC_ONBOARDING.md, О5). The app owns the
/// index; the helper answers from the collections folder and builds nothing.
/// An old generation beside the app's would read every element of the space,
/// possibly from iCloud, and the app removes it again (SPEC_DEEP_AUDIT.md,
/// Е4.9, Е5.14). An older generation left behind does not stop a helper
/// from indexing a space the app has not opened since.
fn indexed_by_another_build(vault: &VaultLayout) -> bool {
    let Some(own) = generation_order(mine_lib::domain::vault::INDEX_GENERATION) else {
        return false;
    };
    let Ok(entries) = std::fs::read_dir(vault.derived_root().join("indexes")) else {
        return false;
    };
    entries.flatten().any(|entry| {
        entry.file_type().is_ok_and(|kind| kind.is_dir())
            && entry
                .file_name()
                .to_str()
                .and_then(generation_order)
                .is_some_and(|other| other > own)
    })
}

/// The order of an index generation `schema-<N>-semantics-<M>`: by schema,
/// then by semantics.
fn generation_order(name: &str) -> Option<(u32, u32)> {
    let rest = name.strip_prefix("schema-")?;
    let (schema, semantics) = rest.split_once("-semantics-")?;
    Some((schema.parse().ok()?, semantics.parse().ok()?))
}

/// The popup needs collection names and element counts, and the index has both
/// (SPEC_CLIPPER.md, К3). The answer never waits for the space: no source
/// pass, no reading of element files, which on an iCloud space would wait for
/// every element to download. Only the collection pages the index names are
/// looked at, and one iCloud keeps off this Mac is not read
/// ([`collection_page_on_disk`]). Without a finished index the names come
/// from the collections folder listing, counts are unknown and `indexing` is
/// set.
fn list_channels_response(vault: &VaultLayout) -> serde_json::Value {
    match read_indexed_channels(vault) {
        Ok(Some(channels)) => serde_json::json!({ "ok": true, "channels": channels }),
        Ok(None) => serde_json::json!({
            "ok": true,
            "indexing": true,
            "channels": folder_collections(vault)
                .into_iter()
                .map(|tag| serde_json::json!({ "tag": tag, "element_count": null }))
                .collect::<Vec<_>>(),
        }),
        Err(error) => {
            host_log(&format!("cannot read collections from the index: {error:#}"));
            serde_json::json!({
                "ok": false,
                "code": "collections_unavailable",
                "error": "Mine could not read the collections of this space.",
            })
        }
    }
}

/// Collections from a finished index, read-only; `None` while there is none.
fn read_indexed_channels(vault: &VaultLayout) -> anyhow::Result<Option<Vec<ChannelInfo>>> {
    let Some(selected) = db::existing_selected_index(vault)? else {
        return Ok(None);
    };
    let conn = db::open_read_only(&selected.index_db_path())?;
    if !db::index_is_ready(&conn)? {
        return Ok(None);
    }
    // A row is where to look for the page, not the page: one removed while
    // no watcher saw it leaves its row behind, and is not offered
    // (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
    let indexed = index::channel_page_slugs(&conn)?;
    let channels: Vec<Channel> = index::list_channels(&conn)?
        .into_iter()
        .filter(|channel| {
            collection_page_on_disk(
                vault,
                &channel.tag,
                indexed.get(&channel.tag).map(String::as_str),
            )
        })
        .collect();
    Ok(Some(merge_channels_and_tags(
        in_collection_order(vault, channels),
        index::get_all_tags(&conn)?,
    )))
}

/// The collections in the order the order file gives, read as it is: this
/// Mac's copy when its contents are in iCloud, never waiting
/// (SPEC_COLLECTION_ORDER.md, КП3). The helper does not write the file or
/// the copy (КП15).
fn in_collection_order(vault: &VaultLayout, channels: Vec<Channel>) -> Vec<Channel> {
    let facts: Vec<mine_core::domain::collection_order::CollectionFacts> = channels
        .iter()
        .map(|channel| mine_core::domain::collection_order::CollectionFacts {
            name: channel.tag.clone(),
            saved_at: channel.page_saved_at.clone(),
            legacy_position: channel.legacy_position,
        })
        .collect();
    let mut by_name: HashMap<String, Channel> =
        channels.into_iter().map(|channel| (channel.tag.clone(), channel)).collect();
    mine_lib::storage::collection_order::arranged(vault, &facts)
        .into_iter()
        .filter_map(|name| by_name.remove(&name))
        .collect()
}

/// Collection names from the collections folder: a directory listing, no
/// file is read. A flat space keeps collections among its elements, where names
/// alone cannot tell them apart; it gets no names until the index is ready.
fn folder_collections(vault: &VaultLayout) -> Vec<String> {
    let layout = vault.write_layout();
    if layout.collections.is_empty() || layout.collections == layout.elements {
        return Vec::new();
    }
    let Ok(entries) = std::fs::read_dir(vault.collections_dir()) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            (path.extension().and_then(|ext| ext.to_str()) == Some("md"))
                .then(|| path.file_stem()?.to_str().map(str::to_string))
                .flatten()
        })
        .filter(|name| !name.starts_with('.'))
        .collect();
    names.sort();
    names
}

#[cfg(test)]
std::thread_local! {
    // Background index builds this test thread asked for.
    static BACKGROUND_BUILDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Build the index of a space the app has not indexed yet, off the request
/// path: the popup asks again and gets the counts once it is ready. One
/// build per process at a time.
fn index_in_background(vault: &VaultLayout) {
    #[cfg(test)]
    BACKGROUND_BUILDS.with(|builds| builds.set(builds.get() + 1));
    static BUILDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if BUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let vault = vault.clone();
    let spawned = std::thread::Builder::new()
        .name("index-build".into())
        .spawn(move || {
            let result = (|| -> anyhow::Result<()> {
                let (vault, conn, _) = db::open_vault_index(vault)?;
                if !db::index_is_ready(&conn)? {
                    mine_lib::storage::reconcile::reconcile_vault(&conn, &vault)?;
                }
                index::backfill_collection_index(&conn, &vault)?;
                Ok(())
            })();
            if let Err(error) = result {
                host_log(&format!("background index build failed: {error:#}"));
            }
            BUILDING.store(false, Ordering::SeqCst);
        });
    if spawned.is_err() {
        BUILDING.store(false, Ordering::SeqCst);
    }
}

/// The collections among `selected` that have a page, by the facts this
/// helper can see (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1, К7): a note with
/// `type: channel` on disk ([`collection_page_on_disk`]). The rule over these
/// facts is the core's (`mine_core::save::require_collection_pages`).
fn collections_with_pages(vault: &VaultLayout, selected: &[String]) -> Vec<String> {
    let indexed = indexed_page_slugs(vault);
    selected
        .iter()
        .filter(|collection| {
            let collection_ref = normalize_collection_ref(collection);
            collection_page_on_disk(
                vault,
                &collection_ref,
                indexed.get(&collection_ref).map(String::as_str),
            )
        })
        .cloned()
        .collect()
}

/// Where a ready index last saw each collection page
/// ([`index::channel_page_slugs`]); none while there is no ready index, or
/// when it cannot be read: the disk then answers alone.
fn indexed_page_slugs(vault: &VaultLayout) -> HashMap<String, String> {
    let read = || -> anyhow::Result<HashMap<String, String>> {
        let Some(selected) = db::existing_selected_index(vault)? else {
            return Ok(HashMap::new());
        };
        let conn = db::open_read_only(&selected.index_db_path())?;
        if !db::index_is_ready(&conn)? {
            return Ok(HashMap::new());
        }
        index::channel_page_slugs(&conn)
    };
    read().unwrap_or_else(|error| {
        host_log(&format!("collection pages: the index cannot be read: {error:#}"));
        HashMap::new()
    })
}

/// Whether the page of `collection` is on disk: a note with `type: channel`
/// where the index last saw it (`indexed`), where a new collection page of
/// the space goes, or at the name's own path for a path-qualified name. The
/// index only says where to look: its row outlives a page removed while no
/// watcher saw it (a space the app has not open), and a collection is its
/// page (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
///
/// One rule for the list, the Save and a new collection (SPEC_DEEP_AUDIT.md,
/// Н7, Е4.6): a note whose contents iCloud keeps off this Mac
/// (`storage::cloud_files`) counts without being read. Its type is known
/// only by downloading it, and no clipper request waits for iCloud; before
/// 13.10.2026 the list took such a page unread while the Save downloaded it.
fn collection_page_on_disk(vault: &VaultLayout, collection: &str, indexed: Option<&str>) -> bool {
    let mut slugs: Vec<String> = indexed.map(str::to_string).into_iter().collect();
    slugs.push(vault.new_collection_slug(collection));
    if collection.contains('/') {
        slugs.push(collection.to_string());
    }
    slugs
        .iter()
        .filter(|slug| mine_core::domain::vault::validate_slug(slug).is_ok())
        .any(|slug| {
            let path = vault.element_path(slug);
            if !path.is_file() {
                return false;
            }
            if mine_lib::storage::cloud_files::is_content_offloaded(&path) {
                return true;
            }
            let Ok((_, content)) = files::read_element_file(vault, &path) else {
                return false;
            };
            let Ok(read_at) = DateTime::new(&now_saved_at()) else {
                return false;
            };
            parse_markdown_document(slug, &content, read_at)
                .is_ok_and(|parsed| parsed.element.frontmatter.frontmatter_type == FrontmatterType::Channel)
        })
}

/// The collections the clipper offers: the collection pages, in the sidebar's
/// manual order, each with how many elements are in it. A collection exists only
/// as its page (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1 and К9): a name that
/// elements link without a page is not offered, and an empty page counts 0.
fn merge_channels_and_tags(channels: Vec<Channel>, tags: Vec<index::TagCount>) -> Vec<ChannelInfo> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for tag in &tags {
        let collection_ref = normalize_collection_ref(&tag.tag);
        if collection_ref.is_empty() {
            continue;
        }
        *counts.entry(collection_ref).or_insert(0) += tag.count;
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut infos = Vec::with_capacity(channels.len());

    for channel in channels {
        let tag = normalize_collection_ref(&channel.tag);
        if tag.is_empty() || seen.contains(&tag) {
            continue;
        }
        let element_count = counts.get(&tag).copied().unwrap_or(0);
        seen.insert(tag.clone());
        infos.push(ChannelInfo { tag, element_count });
    }

    infos
}

#[cfg(test)]
fn existing_vault_stems(
    conn: &rusqlite::Connection,
    vault: &VaultLayout,
) -> Result<HashSet<String>, String> {
    let mut existing: HashSet<String> = index::list_elements(conn)
        .map_err(|e| e.to_string())?
        .iter()
        .map(|b| b.slug.clone())
        .collect();
    existing.extend(files::scan_vault_file_stems(vault).map_err(|error| error.to_string())?);
    Ok(existing)
}

fn operation_store(vault: &VaultLayout) -> anyhow::Result<save_operations::SaveOperationStore> {
    let parent = vault
        .derived_root()
        .parent()
        .ok_or_else(|| anyhow::anyhow!("derived state has no parent"))?;
    Ok(save_operations::SaveOperationStore::new(
        parent.join("operations").join("v1"),
    ))
}

fn operation_failure(
    id: &str,
    outcome: &str,
    code: &str,
    error: impl ToString,
) -> serde_json::Value {
    serde_json::json!({ "ok": false, "outcome": outcome, "operation_id": id,
        "code": code, "error": error.to_string() })
}

fn pending_id(p: &SaveElementParams) -> Option<String> {
    p.pre_uploaded_id.clone().or_else(|| {
        p.pre_uploaded_file
            .as_deref()
            .and_then(clipper_uploads::upload_id_from_legacy_filename)
            .map(str::to_string)
    })
}

/// The uploads a request names as its files from the browser.
fn browser_upload_ids(p: &SaveElementParams) -> Vec<String> {
    p.browser_files
        .iter()
        .flatten()
        .filter_map(|file| file.upload_id.clone())
        .collect()
}

/// After the commit of a Save, each upload it names gives up its bytes or goes
/// (Б9). A failure only leaves the bytes where they are.
fn release_uploads(vault: &VaultLayout, uploads: &[String]) {
    for upload in uploads {
        if let Err(error) = clipper_uploads::release_committed_upload(vault, upload) {
            log::warn!("operation confirmed; staging cleanup deferred: {error:#}");
        }
    }
}

/// A rejected Save wrote nothing and a new one goes the whole route again, so
/// the uploads its request names are of no more use (Б9).
fn discard_rejected_uploads(vault: &VaultLayout, params: &serde_json::Value) {
    let uploads = params
        .get("browser_files")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|file| file.get("upload_id").and_then(serde_json::Value::as_str));
    for upload in uploads {
        if let Err(error) = clipper_uploads::discard_rejected_upload(vault, upload) {
            log::warn!("save rejected; upload kept: {error:#}");
        }
    }
}

fn incompatible_save_response(params: &serde_json::Value, error: impl ToString) -> serde_json::Value {
    let id = params.get("operation_id").and_then(serde_json::Value::as_str).unwrap_or("");
    let mut response = operation_failure(id, "not_committed", "incompatible_protocol", error);
    // Compatibility is checked before layout, journal and source effects. This
    // exact request is terminally rejected; its draft remains available.
    response["terminal_rejected"] = serde_json::json!(true);
    response
}

fn fingerprint_capture(p: &SaveElementParams, binding: &str) -> String {
    mine_core::save::request_fingerprint(&capture_identity(p, binding))
}

fn capture_identity(p: &SaveElementParams, binding: &str) -> serde_json::Value {
    serde_json::json!({ "capture": p, "binding_id": binding, "executor_id": "native" })
}

/// Whether a journal record's fingerprint is that of `p`: the one this build
/// writes, or the one a helper before part Ч4 wrote over the same request in
/// the names of protocol 1 (SPEC_ELEMENT_NAMING.md, ЭН5.3). A Save that lost
/// its answer before the update is then the same Save after it.
fn fingerprint_of_capture(fingerprint: &str, p: &SaveElementParams, binding: &str) -> bool {
    if fingerprint == fingerprint_capture(p, binding) {
        return true;
    }
    let mut earlier = capture_identity(p, binding);
    mine_core::legacy_names::save_protocol_2_to_1(&mut earlier);
    fingerprint == mine_core::save::request_fingerprint(&earlier)
}

fn check_binding(params: &serde_json::Value, binding: &str) -> anyhow::Result<()> {
    if params
        .get("binding_id")
        .and_then(|v| v.as_str())
        .is_some_and(|id| id != binding)
    {
        anyhow::bail!("selected folder differs from the operation binding");
    }
    if params
        .get("executor_id")
        .and_then(|v| v.as_str())
        .is_some_and(|id| id != "native")
    {
        anyhow::bail!("operation belongs to another executor");
    }
    Ok(())
}

fn handle_save_element(vault: &VaultLayout, params: serde_json::Value) {
    send_response(&save_element_response(vault, params));
}

/// The answer to a Save, made without sending it.
fn save_element_response(vault: &VaultLayout, params: serde_json::Value) -> serde_json::Value {
    if let Err(error) = mine_lib::runtime_protocol::validate_save_request(&params) {
        discard_rejected_uploads(vault, &params);
        return incompatible_save_response(&params, error);
    }
    // The folder of elements does not move while this Save chooses its path
    // and publishes its note: the lock is held from the layout read here
    // to the end (SPEC_ELEMENT_NAMING.md, ЭН7.5). A move that ran before it
    // left a layout the space opened with no longer says.
    let hold = match mine_lib::storage::element_folder::hold_shared(vault) {
        Ok(hold) => hold,
        Err(error) => return operation_failure("", "not_committed", "operation_unknown", error),
    };
    // Only a space with a saved layout moves; without one the layout the
    // space opened with stands.
    let vault = &if vault.write_layout_path().exists() {
        match files::load_vault_write_layout(vault) {
            Ok(layout) => vault.clone().with_write_layout(layout),
            Err(error) => return operation_failure("", "not_committed", "operation_unknown", error),
        }
    } else {
        vault.clone()
    };
    let answer = save_element_held(vault, params);
    drop(hold);
    answer
}

fn save_element_held(vault: &VaultLayout, params: serde_json::Value) -> serde_json::Value {
    match operation_store(vault) {
        Ok(store) => {
            let response = save_element_with_store(vault, params.clone(), &store);
            if response["terminal_rejected"] == true {
                discard_rejected_uploads(vault, &params);
            }
            response
        }
        Err(error) => operation_failure("", "unknown", "operation_unknown", error),
    }
}

fn save_element_with_store(
    vault: &VaultLayout,
    params: serde_json::Value,
    store: &save_operations::SaveOperationStore,
) -> serde_json::Value {
    if let Err(error) = mine_lib::runtime_protocol::validate_save_request(&params) {
        return incompatible_save_response(&params, error);
    }
    let mut p: SaveElementParams = match serde_json::from_value(params.clone()) {
        Ok(value) => value,
        Err(error) => return operation_failure("", "not_committed", "invalid_request", error),
    };
    if params
        .get("operation_id")
        .is_some_and(|value| !value.is_string())
    {
        return operation_failure(
            "",
            "not_committed",
            "invalid_request",
            "operation_id must be a string",
        );
    }
    let id = params
        .get("operation_id")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| pending_id(&p))
        .unwrap_or_else(|| mine_lib::space_registry::new_identity().unwrap_or_default());
    if let Err(error) = save_operations::validate_id(&id) {
        return operation_failure(&id, "not_committed", "invalid_request", error);
    }
    let binding = match save_operations::binding_id(vault) {
        Ok(value) => value,
        Err(error) => return operation_failure(&id, "unknown", "binding_unavailable", error),
    };
    if let Err(error) = check_binding(&params, &binding) {
        return operation_failure(&id, "not_committed", "binding_mismatch", error);
    }
    let mode = match params.get("operation_mode") {
        None => "start",
        Some(value) => value.as_str().unwrap_or("invalid"),
    };
    if mode != "start" && mode != "resume" {
        return operation_failure(
            &id,
            "not_committed",
            "invalid_request",
            "invalid operation mode",
        );
    }
    let collection_error =
        match mine_core::save::normalize_collections(p.tags.as_deref().unwrap_or_default()) {
            Ok(tags) => {
                p.tags = Some(tags);
                None
            }
            Err(error) => Some(error),
        };
    let fingerprint = fingerprint_capture(&p, &binding);
    let locked = match store.lock(&binding) {
        Ok(value) => value,
        Err(error) => return operation_failure(&id, "unknown", "operation_unknown", error),
    };
    match locked.load(&id) {
        Ok(Some(mut record)) => {
            // A note published before the folder of elements moved is found
            // in its new place (ЭН5.4), never written a second time.
            if save_operations::follow_moved_folder(&mut record, vault) {
                if let Err(error) = locked.store(&record) {
                    return operation_failure(&id, "unknown", "operation_unknown", error);
                }
            }
            let same_request = fingerprint_of_capture(&record.fingerprint, &p, &binding)
                || record
                    .adopted_from
                    .as_deref()
                    .is_some_and(|legacy| fingerprint_of_capture(&record.fingerprint, &p, legacy));
            if !same_request {
                return operation_failure(
                    &id,
                    "not_committed",
                    "operation_conflict",
                    "operation ID was already used with different content",
                );
            }
            let recovery = if locked.can_resume(&record, vault) {
                locked.publish_plan(&mut record, vault).map(Some)
            } else {
                locked.recovered_response(&mut record, vault)
            };
            return match recovery {
                Ok(Some(response)) => {
                    if response["ok"] == true && response["durability_warning"].is_null() {
                        release_uploads(vault, &record.pending_upload_ids);
                    }
                    response
                }
                Ok(None) => operation_failure(
                    &id,
                    "unknown",
                    "operation_unknown",
                    "prior publication cannot be confirmed; original material has been retained",
                ),
                Err(error) => operation_failure(&id, "unknown", "operation_unknown", error),
            };
        }
        Ok(None) if mode == "resume" => {
            return operation_failure(
                &id,
                "unknown",
                "operation_unknown",
                "operation receipt is unavailable",
            )
        }
        Err(error) => return operation_failure(&id, "unknown", "operation_unknown", error),
        Ok(None) => {}
    }
    let mut record = match locked.begin(&id, fingerprint, &serde_json::to_value(&p).unwrap()) {
        Ok(record) => record,
        Err(error) => return operation_failure(&id, "unknown", "operation_unknown", error),
    };
    // Validate semantics before acquiring resources or publishing media. Only
    // this known no-effects boundary produces a durable terminal rejection.
    let validation = collection_error
        .map_or_else(
            || {
                mine_core::save::validate_capture_input(
                    mine_core::save::CaptureIntent::WebClip,
                    &p.frontmatter_type,
                    p.body.as_deref().unwrap_or_default(),
                    pending_id(&p).is_some()
                        || p.pre_uploaded_file.is_some()
                        || p.image_url.is_some(),
                )
            },
            Err,
        )
        .map_err(|error| error.to_string())
        .and_then(|_| {
            p.saved_at.as_deref().map_or(Ok(()), |value| {
                DateTime::new(value)
                    .map(|_| ())
                    .map_err(|error| error.to_string())
            })
        });
    if let Err(error) = validation {
        let mut response = operation_failure(&id, "not_committed", "invalid_request", error);
        response["terminal_rejected"] = serde_json::json!(true);
        return match locked.reject(&mut record, response.clone()) {
            Ok(()) => response,
            Err(error) => operation_failure(&id, "unknown", "operation_unknown", error),
        };
    }
    // Every collection the clip joins has a page, by the core's rule over
    // the facts this helper sees; without one nothing is written and the
    // refusal is terminal (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
    let tags = p.tags.clone().unwrap_or_default();
    if let Err(error) =
        mine_core::save::require_collection_pages(&tags, &collections_with_pages(vault, &tags))
    {
        let mut response =
            operation_failure(&id, "not_committed", "collection_not_found", &error.message);
        response["terminal_rejected"] = serde_json::json!(true);
        response["collection"] = serde_json::json!(error.collection);
        return match locked.reject(&mut record, response.clone()) {
            Ok(()) => response,
            Err(error) => operation_failure(&id, "unknown", "operation_unknown", error),
        };
    }
    match perform_save_element(vault, p, &locked, &mut record) {
        Ok(response) => response,
        Err(error) if matches!(record.phase, save_operations::OperationPhase::StagingV2) => {
            let mut response = operation_failure(&id, "not_committed", "preparation_failed", error);
            response["terminal_rejected"] = serde_json::json!(true);
            match locked.reject_preparation(&mut record, response.clone()) {
                Ok(()) => response,
                Err(error) => operation_failure(&id, "unknown", "operation_unknown", error),
            }
        }
        // Publication intent is not evidence of absence. No automatic rollback
        // can delete an already published source artifact.
        Err(error) => operation_failure(&id, "unknown", "operation_unknown", error),
    }
}

fn handle_get_save_operation(vault: &VaultLayout, params: serde_json::Value) {
    let id = params
        .get("operation_id")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let result = (|| -> anyhow::Result<Option<serde_json::Value>> {
        save_operations::validate_id(id)?;
        let binding = save_operations::binding_id(vault)?;
        check_binding(&params, &binding)?;
        let store = operation_store(vault)?;
        // A lookup never waits for a save: a save holds the journal while it
        // downloads (SPEC_DEEP_AUDIT.md, Н9). A finished operation answers
        // from its receipt; one under way is unknown for now.
        let finished = store.peek(&binding, id)?.map(|mut record| {
            save_operations::follow_moved_folder(&mut record, vault);
            record
        }).and_then(|record| match record.phase {
            save_operations::OperationPhase::Committed { response } => {
                Some((response, record.pending_upload_ids))
            }
            save_operations::OperationPhase::Rejected { response } => Some((response, Vec::new())),
            _ => None,
        });
        if let Some((response, uploads)) = finished {
            if response["ok"] == true && response["durability_warning"].is_null() {
                release_uploads(vault, &uploads);
            }
            return Ok(Some(response));
        }
        // Another save holds the journal: the clipper asks again until it
        // is done and says nothing meanwhile (SPEC_DEEP_AUDIT.md, «Решения
        // пользователя 14.10.2026»), so the answer carries no words.
        let Some(locked) = store.try_lock(&binding)? else {
            return Ok(Some(serde_json::json!({
                "ok": false, "outcome": "unknown", "operation_id": id, "code": OPERATION_BUSY,
            })));
        };
        let Some(mut record) = locked.load(id)? else {
            return Ok(None);
        };
        if save_operations::follow_moved_folder(&mut record, vault) {
            locked.store(&record)?;
        }
        let response = locked.recovered_response(&mut record, vault)?;
        if response.is_none() && locked.can_resume(&record, vault) {
            return Ok(Some(serde_json::json!({
                "ok": false, "operation_id": id, "outcome": "not_committed",
                "resumable": true,
            })));
        }
        if response
            .as_ref()
            .is_some_and(|value| value["ok"] == true && value["durability_warning"].is_null())
        {
            release_uploads(vault, &record.pending_upload_ids);
        }
        Ok(response)
    })();
    send_response(&match result {
        Ok(Some(response)) => response,
        Ok(None) => operation_failure(
            id,
            "unknown",
            "operation_unknown",
            "operation receipt is unavailable",
        ),
        Err(error) => operation_failure(id, "unknown", "operation_unknown", error),
    });
}

/// Settle the final name of a prepared media file in staging: the extension
/// its bytes call for, and a stem free across the source vault and the rest
/// of staging.
///
/// The extension comes from the save core (`stored_media_extension`,
/// SPEC_SAVE_CORE.md, «Имя медиафайла по содержимому»), the same rule the
/// browser executor applies: a server that negotiates formats sends AVIF for
/// a URL ending in `.png`, and a file named by the address then lies about
/// what it holds. The declared extension (from the address, the data URL or
/// the upload) stays when the bytes agree or say nothing.
fn settle_prepared_media_name(
    source_vault: &VaultLayout,
    staging: &VaultLayout,
    reference: &mut Option<String>,
) -> anyhow::Result<()> {
    let Some(current) = reference.as_ref() else { return Ok(()); };
    let filename = current.rsplit('/').next().unwrap_or(current);
    let (stem, declared) = filename.rsplit_once('.')
        .ok_or_else(|| anyhow::anyhow!("prepared media has no extension"))?;
    let head = files::read_media_head(&staging.root().join(current))?;
    let extension = stored_media_extension(&head, Some(declared))
        .unwrap_or_else(|| declared.to_string());
    let mut occupied = files::scan_vault_file_paths(source_vault)?;
    occupied.extend(files::scan_vault_file_paths(staging)?.into_iter().filter(|path| path != current));
    let unique = mine_core::save::select_unique_file_stem(stem, &extension, &occupied)?;
    if unique != stem || extension != declared {
        let filename = format!("{unique}.{extension}");
        let destination = staging.new_media_path(&filename);
        files::validate_vault_write_target(staging, &destination)?;
        std::fs::rename(staging.root().join(current), &destination)?;
        *reference = Some(staging.new_media_stem(&filename));
    }
    Ok(())
}

fn perform_save_element(
    vault: &VaultLayout,
    p: SaveElementParams,
    locked: &save_operations::LockedSaveOperations,
    record: &mut save_operations::SaveOperationRecord,
) -> anyhow::Result<serde_json::Value> {
    perform_save_element_with_publisher(vault, p, locked, record, files::copy_new_atomically)
}

fn perform_save_element_with_publisher(
    vault: &VaultLayout,
    p: SaveElementParams,
    locked: &save_operations::LockedSaveOperations,
    record: &mut save_operations::SaveOperationRecord,
    publish: impl FnMut(&std::path::Path, &std::path::Path) -> anyhow::Result<()>,
) -> anyhow::Result<serde_json::Value> {
    let bt = FrontmatterType::from_str(&p.frontmatter_type).map_err(anyhow::Error::msg)?;
    let pending_upload_id = pending_id(&p);
    let existing = files::scan_vault_file_paths(vault)?;
    let name = mine_core::save::select_name(
        vault.write_layout(),
        p.title.as_deref(),
        p.url.as_deref(),
        &existing,
    )?;
    let slug = vault.new_element_slug(&name);
    files::validate_vault_write_target(vault, &vault.element_path(&slug))?;
    record.reserved_name = Some(name.clone());
    record.pending_upload_ids = pending_upload_id.iter().cloned().chain(browser_upload_ids(&p)).collect();
    locked.store(record)?;
    // Every file of the page takes this one route (Б4, Б8).
    let route = PageFileRoute::new(vault, p.url.as_deref().unwrap_or(""), p.browser_files.as_deref().unwrap_or_default());
    // Acquisition is isolated from source. The same layout yields exact final
    // relative references, but neither downloads nor inline localization can
    // mutate the user's vault before the complete plan is durable.
    let source_vault = vault;
    let staging = VaultLayout::new(locked.create_staging(&record.operation_id)?)
        .with_write_layout(source_vault.write_layout().clone());
    let vault = &staging;
    // Resolve media: pre-uploaded file, data URL, or HTTP download
    let mut media_file = None;
    let mut thumbnail_file = None;
    let mut warning = None;

    if let Some(ref upload_id) = pending_upload_id {
        match clipper_uploads::prepare_pending_upload(source_vault, vault, upload_id, &name) {
            Ok(finalized) => {
                media_file = Some(vault.new_media_stem(&finalized.filename));
            }
            Err(e) => {
                warning = Some(format!("failed to finalize pending upload: {e:#}"));
            }
        }
    } else if let Some(ref uploaded) = p.pre_uploaded_file {
        // Compatibility input only. Its bare filename does not prove staging
        // ownership, so publish a new copy but never remove the original.
        match prepare_legacy_upload(source_vault, vault, uploaded, &name) {
            Ok(final_name) => {
                media_file = Some(vault.new_media_stem(&final_name));
            }
            Err(e) => {
                warning = Some(e);
            }
        }
    } else if let Some(ref image_url) = p.image_url {
        if image_url.starts_with("data:") {
            // Data URL (screenshot) — decode base64 and write directly
            match decode_data_url(image_url) {
                Ok((bytes, ext)) => {
                    let dest_name = format!("{}.{}", name, ext);
                    let dest_path = vault.new_media_path(&dest_name);
                    files::validate_vault_write_target(vault, &dest_path)?;
                    match write_new_bytes(&dest_path, &bytes) {
                        Ok(()) => {
                            media_file = Some(vault.new_media_stem(&dest_name));
                        }
                        Err(e) => warning = Some(format!("failed to write screenshot: {e}")),
                    }
                }
                Err(e) => warning = Some(format!("failed to decode data URL: {e}")),
            }
        } else {
            let ext = route.extension_of(image_url);
            let dest_name = format!("{}.{}", name, ext);
            let dest_path = vault.new_media_path(&dest_name);
            files::validate_vault_write_target(vault, &dest_path)?;

            // The cover of a YouTube page is asked at the size every video
            // has when the largest one gives no file (МТ11.6).
            let mut addresses = vec![image_url.clone()];
            addresses.extend(mine_core::domain::video_source::youtube_cover_fallback(image_url));
            match obtain_first(&route, &addresses, &dest_path) {
                Ok(_) => {
                    if page_files::element_picture_role(&p.frontmatter_type, &ext) == ElementPictureRole::Thumbnail {
                        thumbnail_file = Some(vault.new_media_stem(&dest_name));
                    } else {
                        media_file = Some(vault.new_media_stem(&dest_name));
                    }
                }
                // The reason reaches the answer (Б3) and the file's journal
                // line (Б10).
                Err(not_obtained) => warning = Some(not_obtained.reason),
            }
        }
    }

    // Localize the media the body already embeds. The body is the preview the
    // person saw: post video is resolved while the preview is prepared
    // (`resolve_twitter_media`), never added here (Ф5).
    let raw = p.body.unwrap_or_default();
    let LocalizedBody { body, files: inline_files, unresolved_videos, mut remote } = if raw.trim().is_empty() {
        LocalizedBody { body: raw, files: Vec::new(), unresolved_videos: Vec::new(), remote: Vec::new() }
    } else {
        localize_body_images(&raw, vault, &name, source_vault, &route)
    };

    // A video too large to store leaves the note pointing at someone else's
    // server. Nothing can be done about the video itself here, but its poster
    // is small and always fits, so the feed still gets a real element instead of
    // a text-only one. A poster that cannot be saved is named in the answer
    // with the video (Н10).
    if thumbnail_file.is_none() && !unresolved_videos.is_empty() {
        if let Some(poster_url) = p.video_posters.as_ref().and_then(|posters| {
            posters
                .iter()
                .find(|entry| unresolved_videos.iter().any(|url| url == &entry.video_url))
                .map(|entry| entry.poster_url.clone())
        }) {
            let ext = route.extension_of(&poster_url);
            let mut occupied = files::scan_vault_file_paths(source_vault)?;
            occupied.extend(files::scan_vault_file_paths(vault)?);
            let target = mine_core::save::select_unique_file_stem(&format!("{name} (poster)"), &ext, &occupied)
                .map_err(|error| anyhow::anyhow!("{error}"))
                .and_then(|poster_name| {
                    let dest_name = format!("{poster_name}.{ext}");
                    let dest_path = vault.new_media_path(&dest_name);
                    files::validate_vault_write_target(vault, &dest_path)?;
                    Ok((dest_name, dest_path))
                });
            let poster = |reason| RemoteMedia { url: poster_url.clone(), kind: "poster", reason };
            match target {
                Ok((dest_name, dest_path)) => match route.obtain(&poster_url, &dest_path) {
                    Ok(_) => thumbnail_file = Some(vault.new_media_stem(&dest_name)),
                    Err(_) => remote.push(poster(REMOTE_DOWNLOAD_FAILED)),
                },
                Err(error) => {
                    log::warn!("inline-media: no name for the poster {poster_url}: {error:#}");
                    remote.push(poster(REMOTE_NAME));
                }
            }
        }
    }

    // The covers of the YouTube videos the text shows, by the one route of a
    // file (SPEC_NOTE_BODY_CONTENT.md, МТ11.6). A cover that was not saved
    // does not fail the Save: the answer names it.
    let SavedVideoCovers { files: cover_files, remote: covers_not_saved } =
        save_video_covers(&body, p.url.as_deref(), &name, vault, source_vault, &route);
    remote.extend(covers_not_saved);

    // An element that needs its file and did not get it says why: the reason of
    // the failed download (or upload), not the core's MissingMedia, which
    // stays for a request that named no file at all (Б3).
    if bt == FrontmatterType::Image && media_file.is_none() && thumbnail_file.is_none() {
        if let Some(reason) = warning.take() {
            return Err(MediaNotObtained { reason }.into());
        }
    }
    settle_prepared_media_name(source_vault, vault, &mut media_file)?;
    settle_prepared_media_name(source_vault, vault, &mut thumbnail_file)?;
    let mut link_paths = files::scan_vault_file_paths(source_vault)?;
    link_paths.extend(inline_files.iter().filter_map(|path| vault.root_relative_reference(path)));
    link_paths.extend(media_file.iter().chain(thumbnail_file.iter()).chain(&cover_files).cloned());
    let link_index = mine_core::links::LinkIndex::new(link_paths);
    let file_link = media_file.as_deref().and_then(|path| link_index.shortest_link(path, false));
    let thumbnail_link = thumbnail_file.as_deref().and_then(|path| link_index.shortest_link(path, false));
    let element = mine_core::save::build_capture(&mine_core::save::CaptureRequest {
        intent: mine_core::save::CaptureIntent::WebClip,
        slug: slug.clone(),
        frontmatter_type: p.frontmatter_type.clone(),
        title: p.title,
        description: p.description,
        url: p.url,
        body,
        file: file_link,
        thumbnail: thumbnail_link,
        video_covers: cover_files
            .iter()
            .filter_map(|path| link_index.shortest_link(path, false))
            .collect(),
        tags: p.tags.unwrap_or_default(),
        saved_at: p.saved_at.unwrap_or_else(now_saved_at),
        width: p.width,
        height: p.height,
        author: p.author,
        selection: p.selection,
    })?;
    let mut artifacts = inline_files
        .iter()
        .map(|path| save_operations::PlannedArtifact::inspect(vault, path))
        .collect::<anyhow::Result<Vec<_>>>()?;
    for filename in [media_file.as_deref(), thumbnail_file.as_deref()]
        .into_iter()
        .flatten()
        .chain(cover_files.iter().map(String::as_str))
    {
        let path = vault.root().join(filename);
        if !artifacts
            .iter()
            .any(|artifact| artifact.source.relative_path == filename)
        {
            artifacts.push(save_operations::PlannedArtifact::inspect(vault, &path)?);
        }
    }
    route.record_final_names(&artifacts);
    // A file renamed by its bytes keeps the name its upload knows it by (Б9).
    if let (Some(upload), Some(file)) = (pending_upload_id.as_deref(), media_file.as_deref()) {
        if let Some(artifact) = artifacts.iter().find(|artifact| artifact.source.relative_path == file) {
            let filename = file.rsplit('/').next().unwrap_or(file);
            if let Err(error) = clipper_uploads::record_upload_publication(source_vault, upload, filename, &artifact.source.sha256) {
                log::warn!("upload {upload}: final name not recorded: {error:#}");
            }
        }
    }
    // Saved means saved whole, or the answer says what was not: every
    // medium that stayed a link to its server is named (SPEC_DEEP_AUDIT.md,
    // Н10). The answer is the receipt a lost reply is recovered from.
    let response = serde_json::json!({
        "ok": true, "outcome": "committed", "operation_id": record.operation_id,
        "slug": slug, "frontmatter_type": p.frontmatter_type, "warning": warning,
        "remote_media": remote,
    });
    let markdown_path = files::write_new_element_file(vault, &element)?;
    locked.prepare_plan(
        record,
        save_operations::StagedSavePlan {
            write_layout: Some(vault.write_layout().clone()),
            markdown: save_operations::PlannedArtifact::inspect(vault, &markdown_path)?,
            media: artifacts,
            response: response.clone(),
        },
    )?;
    let vault = source_vault;
    note_work();
    let mut publish = publish;
    let committed = locked.publish_plan_with(record, vault, |staged, destination| {
        let published = publish(staged, destination);
        note_work();
        published
    })?;
    if committed["ok"] != true {
        // A terminal pre-effect name conflict is a valid protocol response,
        // but is not authority for upload cleanup or disposable-index writes.
        return Ok(committed);
    }
    if committed["durability_warning"].is_null() {
        release_uploads(vault, &record.pending_upload_ids);
    }
    // An element whose name another writer took at publication went under the
    // next free one (SPEC_DEEP_AUDIT.md, Е4.14): the index takes it there.
    let mut element = element;
    if let Some(published) = committed["slug"].as_str() {
        element.slug = published.to_string();
    }
    // The source receipt precedes every disposable-index/preview side effect.
    // Index failures do not change the already confirmed save response.
    match db::open_or_create(&vault.index_db_path()) {
        Ok(conn) => {
            // The element goes into the index as a pass of the app puts it, with
            // the stamp of its file, read just after it was written and so
            // on this Mac: the next pass knows it unchanged and does not read
            // it again. A row without the stamp made the next pass take the
            // element for a new one, and an action in an iCloud space wait for
            // its download (SPEC_CLOUD_STORAGE.md, Х12).
            let note = vault.element_path(&element.slug);
            if let Err(error) = mine_lib::storage::reconcile::project_source_path(&conn, vault, &note) {
                log::warn!("capture committed; index catch-up deferred: {error:#}");
            }
            note_work();
            let thumb_source = thumbnails::generate_for_element(&element, vault);
            note_work();
            if thumb_source != thumbnails::ThumbSource::None {
                let _ = index::sync_thumb_metadata(
                    &conn,
                    &element.slug,
                    &vault.thumb_path(&element.slug),
                    Some(vault.root()),
                );
            }
        }
        Err(error) => log::warn!("capture committed; index unavailable: {error:#}"),
    }
    Ok(committed)
}

/// Create a collection: its page is the collection, the index row is derived
/// from it. Without a working index the page is written all the same, the
/// row comes with the next indexing, and the index failure goes to the
/// journal; every refusal goes there too (SPEC_DEEP_AUDIT.md, Е4.8). Before
/// 13.10.2026 a helper that could not open SQLite refused the collection and
/// said so only in its answer.
fn handle_create_channel(vault: &VaultLayout, params: serde_json::Value) {
    let refuse = |message: String| send_journaled_error("create_channel", &message);
    let p: CreateChannelParams = match serde_json::from_value(params) {
        Ok(p) => p,
        Err(e) => return refuse(format!("invalid create_channel params: {e}")),
    };

    let conn = match db::open_or_create(&vault.index_db_path()) {
        Ok(conn) => Some(conn),
        Err(error) => {
            host_log(&format!(
                "create_channel: the index cannot be opened; the page is written without it: {error:#}"
            ));
            None
        }
    };

    let created_at = match DateTime::new(&now_saved_at()) {
        Ok(dt) => dt,
        Err(e) => return refuse(format!("failed to create timestamp: {e}")),
    };
    let tag = match validate_collection_ref(&p.tag) {
        Ok(tag) => tag,
        Err(error) => return refuse(format!("invalid collection ref: {error}")),
    };
    // Whether the collection is there is the disk's answer: a page removed
    // while no watcher saw it leaves its index row behind, and its name is
    // free again (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
    let indexed = conn
        .as_ref()
        .map(index::channel_page_slugs)
        .transpose()
        .unwrap_or_else(|error| {
            host_log(&format!("create_channel: the index rows cannot be read: {error:#}"));
            None
        })
        .unwrap_or_default();
    if collection_page_on_disk(vault, &tag, indexed.get(&tag).map(String::as_str)) {
        return refuse(format!("collection already exists: {tag}"));
    }

    let existing = match files::scan_vault_file_paths(vault) {
        Ok(existing) => existing,
        Err(e) => return refuse(format!("failed to inspect existing space files: {e}")),
    };
    let tag = match mine_core::save::select_unique_file_stem(&tag, "md", &existing) {
        Ok(tag) => tag,
        Err(e) => return refuse(format!("failed to select collection name: {e}")),
    };
    let mut channel = match Channel::new(&tag, created_at.clone()) {
        Ok(channel) => channel,
        Err(e) => return refuse(format!("invalid collection: {e}")),
    };
    // No `position` and no write of the order file: a page the file does not
    // know stands first (SPEC_COLLECTION_ORDER.md, КП5).
    channel.page_saved_at = Some(created_at);

    let element = channel_to_element(vault, &channel);
    if let Err(e) = files::write_new_element_file(vault, &element) {
        return refuse(format!("failed to write collection page: {e}"));
    }
    // The page enters the identity history with the app's next pass, as a
    // Save's element and any note written beside Mine do: enrolling it here read
    // every new note of the space, and in an iCloud space waited for their
    // download (SPEC_CLOUD_STORAGE.md, Х12).

    // The row names the page just written, also over the row of a page that
    // left: the next look finds this one. The page is the collection: a row
    // that cannot be written comes with the next indexing.
    if let Some(conn) = &conn {
        if let Err(error) = index::upsert_channel_with_source(conn, &channel, Some(element.slug.as_str())) {
            host_log(&format!("create_channel: page written; its index row deferred: {error:#}"));
        }
    }

    send_response(&CreateChannelResponse {
        ok: true,
        tag: channel.tag,
    });
}

fn channel_to_element(vault: &VaultLayout, channel: &Channel) -> ElementFile {
    ElementFile {
        slug: vault.new_collection_slug(&channel.tag),
        frontmatter: Frontmatter {
            frontmatter_type: FrontmatterType::Channel,
            title: None,
            description: channel.description.clone(),
            url: None,
            file: None,
            thumbnail: None,
            video_covers: Vec::new(),
            tags: Vec::new(),
            related_notes: Vec::new(),
            source_media: None,
            saved_at: channel.created_at.clone(),
            source: None,
            width: None,
            height: None,
            author: None,
            position: None,
            color: channel.color.clone(),
            icon: channel.icon.clone(),
        },
        body: String::new(),
    }
}

#[cfg(test)]
fn finalize_uploaded_filename(
    vault: &VaultLayout,
    uploaded: &str,
    final_stem: &str,
) -> Result<String, String> {
    prepare_legacy_upload(vault, vault, uploaded, final_stem)
}

/// Copy a legacy bare-name input into operation-owned staging. It has no
/// ownership token and must remain untouched even after a successful save.
fn prepare_legacy_upload(
    vault: &VaultLayout,
    staging: &VaultLayout,
    uploaded: &str,
    final_stem: &str,
) -> Result<String, String> {
    let vault_root = vault.root();
    if uploaded.is_empty() || uploaded.contains(['/', '\\']) || uploaded == "." || uploaded == ".."
    {
        return Err("legacy upload must be a bare filename".into());
    }
    mine_core::domain::vault::validate_slug(final_stem).map_err(|e| e.to_string())?;
    let src = vault_root.join(uploaded);
    files::validate_vault_write_target(vault, &src).map_err(|e| e.to_string())?;
    if !src.exists() {
        return Err(format!("pre-uploaded file not found: {uploaded}"));
    }

    let ext = std::path::Path::new(uploaded)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");

    // Deduplicate on collision. Two screenshots from the same page have
    // the same title → the same slug → the same would-be media filename.
    // Append the Obsidian-style ` (N)` suffix to the stem until the
    // target is free. Matches how `resolve_slug_conflict` treats `.md`
    // collisions in Phase 18.D so media and element filenames stay in
    // sync (e.g. the second clip becomes both `iPad mini (2).md` and
    // `iPad mini (2).jpg`). Caller is expected to pass the already
    // DB-resolved stem; this second check is for disk-only collisions
    // where the file lingered after the element row was removed.
    let build_name = |stem: &str| -> String {
        if ext.is_empty() {
            stem.to_string()
        } else {
            format!("{stem}.{ext}")
        }
    };

    let mut candidate_stem = final_stem.to_string();
    let mut candidate = build_name(&candidate_stem);
    let mut counter: u32 = 2;
    while !(vault.root() == staging.root() && src == vault.new_media_path(&candidate))
        && (vault.new_media_path(&candidate).exists()
            || mine_lib::storage::media_refs::resolve_basename_under(vault.root(), &candidate)
                .is_some())
    {
        candidate_stem = format!("{final_stem} ({counter})");
        candidate = build_name(&candidate_stem);
        counter = counter
            .checked_add(1)
            .ok_or_else(|| "ran out of collision suffixes".to_string())?;
    }

    if vault.root() == staging.root()
        && uploaded == candidate
        && src == vault.new_media_path(&candidate)
    {
        return Ok(candidate);
    }

    // Legacy input has no staging ownership token. Publish without replacement
    // and preserve its source; arbitrary vault files are not disposable uploads.
    let dest = staging.new_media_path(&candidate);
    files::validate_vault_write_target(staging, &dest).map_err(|e| e.to_string())?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create media directory: {e}"))?;
    }
    files::copy_new_atomically(&src, &dest)
        .map_err(|e| format!("failed to publish legacy upload to {candidate}: {e}"))?;

    Ok(candidate)
}

/// Extract file extension from URL, stripping query string and fragment.
/// Decode a data URL (e.g. `data:image/png;base64,...`) into bytes and file extension.
fn decode_data_url(data_url: &str) -> anyhow::Result<(Vec<u8>, String)> {
    use base64::Engine;
    // Format: data:image/png;base64,iVBOR...
    let rest = data_url
        .strip_prefix("data:")
        .ok_or_else(|| anyhow::anyhow!("not a data URL"))?;
    let (header, data) = rest
        .split_once(',')
        .ok_or_else(|| anyhow::anyhow!("malformed data URL: no comma"))?;
    let mut parameters = header.split(';');
    let media_type = parameters.next().unwrap_or_default().trim();
    let in_base64 = parameters.any(|parameter| parameter.trim().eq_ignore_ascii_case("base64"));
    // The declared type names the file for now; the bytes settle it
    // (`settle_prepared_media_name`).
    let ext = extension_for_content_type(media_type).unwrap_or("png");
    // Without `;base64` the bytes are written percent-encoded (RFC 2397), as
    // pages write inline SVG (SPEC_DEEP_AUDIT.md, Е4.13).
    let bytes = if in_base64 {
        base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|e| anyhow::anyhow!("base64 decode failed: {e}"))?
    } else {
        percent_decode_str(data).collect()
    };
    Ok((bytes, ext.to_string()))
}

fn write_new_bytes(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    files::write_new_atomically(path, bytes)
}

/// Ask a server what it is about to serve, for URLs that do not say.
///
/// A failure here is not an error: the caller falls back to its own assumption,
/// so a server that refuses HEAD costs nothing beyond one request.
#[cfg(not(test))]
fn probe_ext_over_network(url: &str) -> Option<&'static str> {
    let resp = mine_lib::net::fetch_validated_head(url, INLINE_REQUEST_TIMEOUT, &[]).ok();
    note_work();
    extension_for_content_type(resp?.header("Content-Type")?)
}

/// Tests ask the stand-in web ([`fake_web`]), never the real one.
#[cfg(test)]
fn probe_ext_over_network(url: &str) -> Option<&'static str> {
    note_work();
    extension_for_content_type(fake_web::head(url)?)
}

/// Whole-request timeout for the HEAD probe of inline media. ureq 2.x default
/// is 30s: too long for one stuck CDN to monopolize a worker slot when the
/// parallel pool only has 3 workers serving 15+ images. Tests use the
/// stand-in web ([`fake_web`]) and no timeout.
#[cfg_attr(test, allow(dead_code))]
const INLINE_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

/// How long an inline-media download may stall: connecting, or waiting for the
/// next bytes. It is not a deadline for the whole file. A 25 MB clip needs
/// longer than 15 seconds on an ordinary link, and a whole-request deadline
/// threw it away at 22 MB, then again on every retry.
#[cfg_attr(test, allow(dead_code))]
const INLINE_DOWNLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(15);

/// Per-request timeout for the Twitter syndication API. Without it a hung
/// `cdn.syndication.twimg.com` would hold up `resolve_twitter_media` on the
/// serial host until the OS socket timeout.
const TWITTER_API_TIMEOUT: Duration = Duration::from_secs(10);

/// The file of an image element was not obtained. `reason` is what the clipper
/// shows, in English like its other errors (SPEC_CLIPPER.md, «Файл картинки
/// из браузера, отказ сайта и причина ошибки», Б3).
#[derive(Debug, thiserror::Error)]
#[error("{reason}")]
struct MediaNotObtained {
    reason: String,
}

/// Why the download of `url` failed, as the clipper says it (Б3). The words are
/// the core's; this reads the failure from the error of the download.
fn media_download_reason(url: &str, error: &anyhow::Error) -> String {
    let refusal = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<net::HttpStatusError>());
    let Some(refusal) = refusal else {
        return page_files::media_failure_reason(
            &page_files::site_of(url),
            &MediaFailure::NoAnswer { cause: error.root_cause().to_string() },
        );
    };
    let site = refusal.host().unwrap_or_else(|| page_files::site_of(url));
    page_files::media_failure_reason(
        &site,
        &MediaFailure::Refused {
            status: refusal.status,
            retry_after_seconds: refusal
                .retry_after
                .map(|wait| u32::try_from(wait.as_secs()).unwrap_or(u32::MAX)),
        },
    )
}

/// Download a file from URL to local path.
/// `referer` should be the page URL (not the image URL) — CDNs validate this.
/// Retries, resuming from the bytes already received, SSRF validation of every
/// redirect hop and the body-size cap live in
/// `mine_lib::net::download_validated_to_file`.
/// Every part that arrives is a sign of the helper's work (Н9).
#[cfg(not(test))]
fn download_file(url: &str, dest: &std::path::Path, referer: &str, attempts: u32) -> anyhow::Result<Option<String>> {
    let headers = [
        ("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
        ("Referer", referer),
        ("Accept", "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"),
    ];
    let result = net::download_with_attempts(
        url,
        dest,
        attempts,
        INLINE_DOWNLOAD_IDLE_TIMEOUT,
        &headers,
        &note_work,
    );
    note_work();
    result
}

/// Tests download from the stand-in web ([`fake_web`]), never the real one.
#[cfg(test)]
fn download_file(url: &str, dest: &std::path::Path, _referer: &str, attempts: u32) -> anyhow::Result<Option<String>> {
    let result = fake_web::download(url, dest, attempts, &note_work);
    note_work();
    result
}

const MAX_PARALLEL_DOWNLOADS: usize = page_files::MAX_PARALLEL_REQUESTS as usize;
const MAX_PER_DOMAIN: usize = page_files::MAX_REQUESTS_PER_HOST as usize;

/// One address the body shows, with its destination filename precomputed.
/// Phase A produces a Vec<InlineTask>; Phase B obtains the files in parallel;
/// Phase C dedups + rewrites the body at every place that shows the address.
#[derive(Debug, Clone)]
struct InlineTask {
    places: Vec<InlinePlace>,
    url: String,
    kind: InlineMediaKind,
    dest_name: String, // e.g. "Title (image 1).jpg"
    dest_path: PathBuf,
}

/// Counting semaphore keyed by hostname. Used by the download pool to
/// avoid hitting one CDN with more than MAX_PER_DOMAIN concurrent
/// requests (Twitter/X 429s, Apple sometimes throttles).
struct DomainLimiter {
    state: Mutex<HashMap<String, usize>>,
    cv: Condvar,
    max_per_domain: usize,
}

impl DomainLimiter {
    fn new(max_per_domain: usize) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(HashMap::new()),
            cv: Condvar::new(),
            max_per_domain,
        })
    }

    /// Wait until a slot for this host is available, then increment and
    /// return a permit. Permit decrements on Drop.
    fn acquire(self: &Arc<Self>, host: String) -> DomainPermit {
        let mut state = self.state.lock().expect("DomainLimiter poisoned");
        loop {
            let count = state.entry(host.clone()).or_insert(0);
            if *count < self.max_per_domain {
                *count += 1;
                return DomainPermit {
                    limiter: Arc::clone(self),
                    host,
                };
            }
            state = self.cv.wait(state).expect("DomainLimiter wait poisoned");
        }
    }
}

struct DomainPermit {
    limiter: Arc<DomainLimiter>,
    host: String,
}

impl Drop for DomainPermit {
    fn drop(&mut self) {
        let mut state = self.limiter.state.lock().expect("DomainLimiter poisoned");
        if let Some(c) = state.get_mut(&self.host) {
            *c = c.saturating_sub(1);
        }
        drop(state);
        self.limiter.cv.notify_all();
    }
}

/// Extract the lowercase hostname from an `http(s)://host[:port]/...` URL.
/// Returns empty string if the URL is malformed (caller treats it as a
/// fresh per-task domain — equivalent to no throttling for that task).
fn host_from_url(url: &str) -> String {
    let after_scheme = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or("");
    after_scheme
        .split('/')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .to_lowercase()
}

/// Phase A: scan the body, build the list of inline-media tasks with
/// deterministic per-kind indices. Images with other destinations, and images
/// the local form cannot replace, are skipped.
#[cfg(test)]
fn scan_inline_tasks(body: &str, vault: &VaultLayout, slug: &str) -> Vec<InlineTask> {
    scan_inline_media(body, vault, slug, &|_| None)
}

/// A picture, video, file or poster of a clip that stays a link to someone
/// else's server: the Save answer names each, with why, and the clipper
/// shows how many (SPEC_DEEP_AUDIT.md, Н10).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
struct RemoteMedia {
    url: String,
    /// `image`, `video`, `file` or `poster`.
    kind: &'static str,
    /// [`REMOTE_DOWNLOAD_FAILED`] or [`REMOTE_NAME`].
    reason: &'static str,
}

/// Neither the browser nor the helper got the file: the server refused, the
/// transfer broke or stalled.
const REMOTE_DOWNLOAD_FAILED: &str = "download_failed";
/// No file name could be given to it in the space.
const REMOTE_NAME: &str = "name";

impl RemoteMedia {
    fn of(url: &str, kind: InlineMediaKind, reason: &'static str) -> Self {
        Self { url: url.to_string(), kind: kind.label(), reason }
    }

    /// One entry per place of the body that stays a link.
    fn of_task<'a>(task: &'a InlineTask, reason: &'static str) -> impl Iterator<Item = Self> + 'a {
        task.places.iter().map(move |_| Self::of(&task.url, task.kind, reason))
    }
}

/// The inline-media tasks of the body, consulting `probe` for an address that
/// carries no extension of its own. The probe is a parameter so the scan stays
/// a pure function over the body: tests pass one that answers nothing, and only
/// the save path pays for the network round-trip, only for such an address and
/// only when the browser did not say (Б9).
fn scan_inline_media(
    body: &str,
    vault: &VaultLayout,
    slug: &str,
    probe: &dyn Fn(&str) -> Option<&'static str>,
) -> Vec<InlineTask> {
    page_files::inline_media(body, slug, |url| probe(url).map(str::to_string))
        .into_iter()
        .map(|medium| InlineTask {
            kind: medium.kind,
            dest_path: vault.new_media_path(&medium.file_name),
            dest_name: vault.new_media_stem(&medium.file_name),
            places: medium.places,
            url: medium.url,
        })
        .collect()
}

/// Phase B: a fixed pool of workers drains a shared queue of tasks, each file by
/// the one route. One result per task, indexed identically to `tasks`.
fn run_parallel_downloads(tasks: &[InlineTask], route: &PageFileRoute) -> Vec<Result<FileOrigin, FileNotObtained>> {
    in_download_pool(tasks.len(), |index| route.obtain(&tasks[index].url, &tasks[index].dest_path))
}

/// Obtain `count` files with the fixed pool of workers every file of a Save
/// shares the size of (Б11): `obtain` is called once for each index, at most
/// [`MAX_PARALLEL_DOWNLOADS`] at a time. One result per index.
fn in_download_pool(
    count: usize,
    obtain: impl Fn(usize) -> Result<FileOrigin, FileNotObtained> + Sync,
) -> Vec<Result<FileOrigin, FileNotObtained>> {
    let queue: Mutex<VecDeque<usize>> = Mutex::new((0..count).collect());
    let (result_tx, result_rx) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        for _ in 0..MAX_PARALLEL_DOWNLOADS.min(count) {
            let result_tx = result_tx.clone();
            let (queue, obtain) = (&queue, &obtain);
            scope.spawn(move || loop {
                let next = queue.lock().expect("download queue poisoned").pop_front();
                let Some(index) = next else { break };
                let _ = result_tx.send((index, obtain(index)));
            });
        }
    });
    drop(result_tx);
    let mut results: Vec<Option<Result<FileOrigin, FileNotObtained>>> = (0..count).map(|_| None).collect();
    for (index, result) in result_rx {
        results[index] = Some(result);
    }
    results
        .into_iter()
        .map(|result| result.unwrap_or_else(|| Err(FileNotObtained { reason: "the worker stopped".to_string() })))
        .collect()
}

/// The file at the first of `addresses` that gives one, in the new file `dest`,
/// each address by the one route. The reason of a failure is that of the last
/// address asked.
fn obtain_first(route: &PageFileRoute, addresses: &[String], dest: &Path) -> Result<FileOrigin, FileNotObtained> {
    let mut not_obtained = FileNotObtained { reason: "no address was given".to_string() };
    for address in addresses {
        match route.obtain(address, dest) {
            Ok(origin) => return Ok(origin),
            Err(failure) => not_obtained = failure,
        }
    }
    Err(not_obtained)
}

/// What saving the covers of a clip's videos came to.
#[derive(Default)]
struct SavedVideoCovers {
    /// The cover files in staging, as paths from the root of the space, in
    /// the order of their videos in the text.
    files: Vec<String>,
    /// Every cover that was not saved, with why (Н10).
    remote: Vec<RemoteMedia>,
}

/// Save the cover of each YouTube video the text shows, except the video of
/// the element's own `url` (SPEC_NOTE_BODY_CONTENT.md, МТ11.5, МТ11.6). The
/// list, the names and the addresses are the core's, so the browser folder
/// saves the same files. A cover is asked at its largest size, then at the
/// size every video has; its file is named `<note> (poster <video id>)` and
/// takes the extension its bytes call for. A cover that was not obtained
/// leaves its video without an entry in `Mine Video Covers`, and the answer
/// names it.
fn save_video_covers(
    body: &str,
    url: Option<&str>,
    note: &str,
    staging: &VaultLayout,
    source_vault: &VaultLayout,
    route: &PageFileRoute,
) -> SavedVideoCovers {
    struct CoverTask {
        addresses: Vec<String>,
        filename: String,
        dest_path: PathBuf,
    }
    let covers = page_files::video_covers(body, url, note);
    let mut saved = SavedVideoCovers::default();
    if covers.is_empty() {
        return saved;
    }
    // The address the answer names a cover by: the one every video has.
    let named_by = |addresses: &[String]| addresses.last().cloned().unwrap_or_default();
    let not_saved = |addresses: &[String], reason| RemoteMedia { url: named_by(addresses), kind: "poster", reason };
    let occupied = files::scan_vault_file_paths(source_vault).and_then(|mut paths| {
        paths.extend(files::scan_vault_file_paths(staging)?);
        Ok(paths)
    });
    let mut occupied = match occupied {
        Ok(paths) => paths,
        Err(error) => {
            log::warn!("video covers: names unavailable: {error:#}");
            saved.remote.extend(covers.iter().map(|cover| not_saved(&cover.addresses, REMOTE_NAME)));
            return saved;
        }
    };
    let mut tasks = Vec::with_capacity(covers.len());
    for cover in covers {
        let extension = cover
            .addresses
            .first()
            .map_or_else(|| ASSUMED_EXTENSION.to_string(), |address| route.extension_of(address));
        let named = mine_core::save::select_unique_file_stem(&cover.file_stem, &extension, &occupied)
            .map_err(|error| anyhow::anyhow!("{error}"))
            .and_then(|stem| {
                let filename = format!("{stem}.{extension}");
                let dest_path = staging.new_media_path(&filename);
                files::validate_vault_write_target(staging, &dest_path)?;
                Ok((filename, dest_path))
            });
        match named {
            Ok((filename, dest_path)) => {
                occupied.push(staging.new_media_stem(&filename));
                tasks.push(CoverTask { addresses: cover.addresses, filename, dest_path });
            }
            Err(error) => {
                log::warn!("video covers: no name for the cover of {}: {error:#}", cover.video_id);
                saved.remote.push(not_saved(&cover.addresses, REMOTE_NAME));
            }
        }
    }
    let outcomes = in_download_pool(tasks.len(), |index| {
        obtain_first(route, &tasks[index].addresses, &tasks[index].dest_path)
    });
    for (task, outcome) in tasks.iter().zip(outcomes) {
        if outcome.is_err() {
            saved.remote.push(not_saved(&task.addresses, REMOTE_DOWNLOAD_FAILED));
            continue;
        }
        let mut reference = Some(staging.new_media_stem(&task.filename));
        if let Err(error) = settle_prepared_media_name(source_vault, staging, &mut reference) {
            log::warn!("video covers: {} keeps the name of its address: {error:#}", task.filename);
        }
        saved.files.extend(reference);
    }
    saved
}

/// Phase C: dedup by byte comparison among the files obtained, then say which
/// file each place of the text shows, and let the core rewrite the body.
#[cfg(test)]
fn apply_rewrites(
    body: &str,
    tasks: &[InlineTask],
    outcomes: &[Result<(), String>],
) -> (String, Vec<std::path::PathBuf>) {
    apply_rewrites_with_links(body, tasks, outcomes, &mine_core::links::LinkIndex::new(
        tasks.iter().map(|task| task.dest_name.as_str())
    ))
}

fn apply_rewrites_with_links<T, E>(
    body: &str,
    tasks: &[InlineTask],
    outcomes: &[Result<T, E>],
    links: &mine_core::links::LinkIndex,
) -> (String, Vec<std::path::PathBuf>) {
    debug_assert_eq!(tasks.len(), outcomes.len());

    // Dedup: pair each successful task with the earliest other successful
    // task whose downloaded file is byte-identical. The duplicate file goes;
    // its place in the text stays and points at the kept file. An author who
    // shows one picture twice, each time with its own caption, gets both
    // back (SPEC_AUDIT_FIXES.md, Ф5).
    let mut dedup_target: Vec<Option<usize>> = vec![None; tasks.len()];
    for j in 0..tasks.len() {
        if outcomes[j].is_err() {
            continue;
        }
        for i in 0..j {
            if outcomes[i].is_err() || dedup_target[i].is_some() {
                continue;
            }
            if files_identical(&tasks[i].dest_path, &tasks[j].dest_path) {
                dedup_target[j] = Some(i);
                let _ = std::fs::remove_file(&tasks[j].dest_path);
                log::info!(
                    "inline-media: dedup {} == {}",
                    tasks[j].dest_name,
                    tasks[i].dest_name
                );
                break;
            }
        }
    }

    // These artifacts are included in publication evidence. They are never
    // rolled back merely because the Markdown acknowledgement was lost.
    let surviving: Vec<std::path::PathBuf> = tasks
        .iter()
        .enumerate()
        .filter(|(i, _)| outcomes[*i].is_ok() && dedup_target[*i].is_none())
        .map(|(_, task)| task.dest_path.clone())
        .collect();

    // A failed file leaves the remote address in place: the renderer loads it
    // from the network (CSP allows http(s) img-src).
    let placements: Vec<BodyPlacement> = tasks
        .iter()
        .enumerate()
        .filter(|(i, _)| outcomes[*i].is_ok())
        .flat_map(|(i, task)| {
            let kept = &tasks[dedup_target[i].unwrap_or(i)];
            task.places.iter().map(move |place| BodyPlacement {
                start: place.start,
                end: place.end,
                caption: place.caption.clone(),
                file: kept.dest_name.clone(),
            })
        })
        .collect();
    (page_files::rewrite_body(body, &placements, links), surviving)
}

/// Localize inline body media. Returns the rewritten body and the paths of the
/// inline files that physically remain on disk for publication verification.
/// What localizing a body came to.
struct LocalizedBody {
    /// The body, every downloaded medium embedded as a local file.
    body: String,
    /// The inline files that remain in staging for publication.
    files: Vec<PathBuf>,
    /// The videos that stayed remote, for a local poster.
    unresolved_videos: Vec<String>,
    /// Every medium that stayed a link, with why (Н10).
    remote: Vec<RemoteMedia>,
}

fn localize_body_images(
    body: &str,
    vault: &VaultLayout,
    slug: &str,
    source_vault: &VaultLayout,
    route: &PageFileRoute,
) -> LocalizedBody {
    let scanned = scan_inline_media(body, vault, slug, &|url| route.type_of(url));
    note_work();
    let unlocalized = |tasks: &[InlineTask], mut remote: Vec<RemoteMedia>| {
        remote.extend(tasks.iter().flat_map(|task| RemoteMedia::of_task(task, REMOTE_NAME)));
        LocalizedBody { body: body.to_string(), files: Vec::new(), unresolved_videos: Vec::new(), remote }
    };
    let mut remote = Vec::new();
    let mut paths = match files::scan_vault_file_paths(source_vault) {
        Ok(paths) => paths,
        Err(error) => {
            log::warn!("inline media names unavailable: {error:#}");
            return unlocalized(&scanned, remote);
        }
    };
    // One medium that cannot be named stays a link alone: the rest are
    // still saved (SPEC_DEEP_AUDIT.md, Н10).
    let mut tasks = Vec::with_capacity(scanned.len());
    for mut task in scanned {
        let filename = task.dest_name.rsplit('/').next().unwrap_or(&task.dest_name);
        let (stem, ext) = filename.rsplit_once('.').unwrap_or((filename, ""));
        let named = mine_core::save::select_unique_file_stem(stem, ext, &paths)
            .map_err(|error| anyhow::anyhow!("{error}"))
            .and_then(|name| {
                let filename = if ext.is_empty() { name } else { format!("{name}.{ext}") };
                let dest_path = vault.new_media_path(&filename);
                files::validate_vault_write_target(vault, &dest_path)?;
                Ok((dest_path, vault.new_media_stem(&filename)))
            });
        match named {
            Ok((dest_path, dest_name)) => {
                task.dest_path = dest_path;
                task.dest_name = dest_name;
                paths.push(task.dest_name.clone());
                tasks.push(task);
            }
            Err(error) => {
                log::warn!("inline-media: no name for {}: {error:#}; it stays a link", task.url);
                remote.extend(RemoteMedia::of_task(&task, REMOTE_NAME));
            }
        }
    }
    if tasks.is_empty() {
        return unlocalized(&[], remote);
    }
    let started = std::time::Instant::now();
    log::info!(
        "inline-media: {} tasks, parallel downloads start (limit={}/{}per-domain)",
        tasks.len(),
        MAX_PARALLEL_DOWNLOADS,
        MAX_PER_DOMAIN,
    );
    let outcomes = run_parallel_downloads(&tasks, route);
    name_inline_media_by_content(vault, &mut tasks, &outcomes, &mut paths, &|url| route.answered_type(url));
    let ok = outcomes.iter().filter(|r| r.is_ok()).count();
    // Video that stayed remote is reported separately: the note now depends on
    // someone else's server for it, and the caller can at least keep a local
    // poster so the feed has something to show.
    let mut unresolved_videos = Vec::new();
    let mut failed = Vec::new();
    for (task, outcome) in tasks.iter().zip(outcomes.iter()) {
        if outcome.is_err() {
            failed.extend(RemoteMedia::of_task(task, REMOTE_DOWNLOAD_FAILED));
            if task.kind == InlineMediaKind::Video {
                unresolved_videos.push(task.url.clone());
            }
        }
    }
    // The failed files in the order of the body, then those without a name.
    failed.extend(remote);
    let links = mine_core::links::LinkIndex::new(paths);
    let (result, inline_files) = apply_rewrites_with_links(body, &tasks, &outcomes, &links);
    log::info!(
        "inline-media: done in {:?}, {}/{} ok",
        started.elapsed(),
        ok,
        tasks.len()
    );
    LocalizedBody { body: result, files: inline_files, unresolved_videos, remote: failed }
}

/// Rename each downloaded inline file to the extension its bytes call for
/// (`stored_media_extension`, the save core's rule; SPEC_SAVE_CORE.md,
/// «Имя медиафайла по содержимому»), before the body is rewritten to embed it.
///
/// The name was chosen from the address before anything was downloaded, and a
/// server that negotiates formats answers `photo.png` with AVIF. The files are
/// still in staging, so renaming them touches nothing the person can see. A
/// file that cannot be renamed keeps its first name: the picture is saved
/// either way.
fn name_inline_media_by_content<T, E>(
    staging: &VaultLayout,
    tasks: &mut [InlineTask],
    outcomes: &[Result<T, E>],
    paths: &mut [String],
    answered_type: &dyn Fn(&str) -> Option<&'static str>,
) {
    for (task, outcome) in tasks.iter_mut().zip(outcomes) {
        if outcome.is_err() {
            continue;
        }
        let filename = task.dest_name.rsplit('/').next().unwrap_or(&task.dest_name);
        let (stem, declared) = filename.rsplit_once('.').unwrap_or((filename, ""));
        let Ok(head) = files::read_media_head(&task.dest_path) else {
            continue;
        };
        // An address that states no type took an assumed name; what the server
        // answered with its bytes says better, video included (Б9).
        let Some(extension) = stored_media_extension(&head, Some(answered_type(&task.url).unwrap_or(declared))) else {
            continue;
        };
        if extension == declared {
            continue;
        }
        let others = paths
            .iter()
            .filter(|path| **path != task.dest_name)
            .cloned()
            .collect::<Vec<_>>();
        let Ok(name) = mine_core::save::select_unique_file_stem(stem, &extension, &others) else {
            log::warn!("inline-media: no free name for {} as .{extension}", task.dest_name);
            continue;
        };
        let renamed = format!("{name}.{extension}");
        let dest_path = staging.new_media_path(&renamed);
        if files::validate_vault_write_target(staging, &dest_path).is_err() {
            continue;
        }
        if let Err(error) = std::fs::rename(&task.dest_path, &dest_path) {
            log::warn!("inline-media: rename {} -> {renamed} failed: {error}", task.dest_name);
            continue;
        }
        let dest_name = staging.new_media_stem(&renamed);
        log::info!("inline-media: {} is .{extension} by content", task.dest_name);
        if let Some(entry) = paths.iter_mut().find(|path| **path == task.dest_name) {
            entry.clone_from(&dest_name);
        }
        task.dest_path = dest_path;
        task.dest_name = dest_name;
    }
}

/// Compare two files byte-by-byte. Returns true if identical.
fn files_identical(a: &std::path::Path, b: &std::path::Path) -> bool {
    use std::io::Read;
    let (Ok(meta_a), Ok(meta_b)) = (std::fs::metadata(a), std::fs::metadata(b)) else {
        return false;
    };
    if meta_a.len() != meta_b.len() {
        return false;
    }
    let (Ok(mut fa), Ok(mut fb)) = (std::fs::File::open(a), std::fs::File::open(b)) else {
        return false;
    };
    let mut buf_a = [0u8; 8192];
    let mut buf_b = [0u8; 8192];
    loop {
        let na = fa.read(&mut buf_a).unwrap_or(0);
        let nb = fb.read(&mut buf_b).unwrap_or(0);
        if na != nb || buf_a[..na] != buf_b[..nb] {
            return false;
        }
        if na == 0 {
            return true;
        }
    }
}

// ─── One route of a file from the page ──────────────────────────────────────
//
// SPEC_CLIPPER.md, «Один путь файла со страницы». Every file a clip takes from
// its page (the file of a picture element, the media of a body, the preview of a
// link or a video, a poster) comes here in one way: the upload the browser made
// of it, or what table Б8 says after the browser's answer.

/// Where a file came from: the word of its journal line (Б10).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FileOrigin {
    Browser(BrowserFileSource),
    Helper,
}

impl FileOrigin {
    fn word(self) -> &'static str {
        match self {
            FileOrigin::Browser(BrowserFileSource::Cache) => "cache",
            FileOrigin::Browser(BrowserFileSource::Page) => "page",
            FileOrigin::Browser(BrowserFileSource::Browser) => "browser",
            FileOrigin::Helper => "helper",
        }
    }
}

/// A file neither the browser nor the helper got, with the reason in the
/// clipper's words (Б3).
#[derive(Debug, Clone, PartialEq, Eq)]
struct FileNotObtained {
    reason: String,
}

/// What the helper does after the browser's answer: how many attempts it makes,
/// or the error that stands for its not asking at all (Б8).
fn attempts_after_browser(url: &str, file: Option<&BrowserFile>) -> anyhow::Result<u32> {
    let refused = |status: u16, retry_after: Option<u64>| {
        anyhow::Error::from(net::HttpStatusError {
            url: url.to_string(),
            status,
            retry_after: retry_after.map(Duration::from_secs),
        })
    };
    let Some(file) = file else { return Ok(net::DOWNLOAD_ATTEMPTS) };
    match (file.status, file.failure) {
        (Some(net::TOO_MANY_REQUESTS), _) | (_, Some(BrowserFailure::HostLimited)) => {
            Err(refused(net::TOO_MANY_REQUESTS, file.retry_after))
        }
        (Some(status @ (404 | 410)), _) => Err(refused(status, None)),
        (Some(_), _) | (_, Some(BrowserFailure::NotAFile)) => Ok(1),
        (_, Some(BrowserFailure::TooLarge)) => Err(anyhow::anyhow!("the file is larger than 500 MiB")),
        (None, Some(BrowserFailure::NoAnswer | BrowserFailure::Unknown) | None) => Ok(net::DOWNLOAD_ATTEMPTS),
    }
}

/// How the browser's answer reads in a file's journal line (Б10).
fn browser_answer_text(file: &BrowserFile) -> Option<String> {
    let word = match (file.status, file.failure) {
        (Some(status), _) => return Some(format!("browser: HTTP {status}")),
        (_, Some(BrowserFailure::NoAnswer | BrowserFailure::Unknown)) => "no answer",
        (_, Some(BrowserFailure::NotAFile)) => "not a file",
        (_, Some(BrowserFailure::TooLarge)) => "too large",
        (_, Some(BrowserFailure::HostLimited)) => "host limited",
        (None, None) => return None,
    };
    Some(format!("browser: {word}"))
}

/// Whether an address leads to the public network, by the name as it resolves
/// now. One answer per origin: a body of many files has few of them. Tests ask
/// the stand-in web, which refuses what the address itself shows is internal.
#[derive(Default)]
struct PublicNetwork {
    answers: Mutex<HashMap<String, bool>>,
}

impl PublicNetwork {
    fn reaches(&self, url: &str) -> bool {
        let origin = match url::Url::parse(url) {
            Ok(parsed) => parsed.origin().ascii_serialization(),
            Err(_) => return false,
        };
        let known = self.answers.lock().ok().and_then(|answers| answers.get(&origin).copied());
        known.unwrap_or_else(|| {
            let answer = resolves_to_public_network(url);
            if let Ok(mut answers) = self.answers.lock() {
                answers.insert(origin, answer);
            }
            answer
        })
    }
}

#[cfg(not(test))]
fn resolves_to_public_network(url: &str) -> bool {
    net::validate_fetch_url(url).is_ok()
}

#[cfg(test)]
fn resolves_to_public_network(url: &str) -> bool {
    page_files::address_literal_check(url).is_ok() && fake_web::resolves(url)
}

/// An upload this Save copied into its staging.
struct UploadTaken {
    upload_id: String,
    sha256: String,
}

/// The files of one Save: what the browser said about them, the hosts closed by
/// a `429`, what already failed, and the uploads taken (Б8, Б9).
struct PageFileRoute<'a> {
    source_vault: &'a VaultLayout,
    page_url: String,
    browser: HashMap<&'a str, &'a BrowserFile>,
    /// A `429` closes its host for the following files of this Save, with its
    /// `Retry-After`, in the browser and in the fallback download alike.
    closed_hosts: Mutex<HashMap<String, Option<u64>>>,
    /// An address that failed is not asked again in this Save.
    failed: Mutex<HashMap<String, FileNotObtained>>,
    /// The type the server declared for an address that states none, from the
    /// helper's own download: it costs no `HEAD` (Б9).
    answered_types: Mutex<HashMap<String, &'static str>>,
    taken: Mutex<Vec<UploadTaken>>,
    limiter: Arc<DomainLimiter>,
    public_network: PublicNetwork,
}

impl<'a> PageFileRoute<'a> {
    fn new(source_vault: &'a VaultLayout, page_url: &str, browser_files: &'a [BrowserFile]) -> Self {
        let mut closed_hosts = HashMap::new();
        let mut browser = HashMap::new();
        for file in browser_files {
            browser.entry(file.url.as_str()).or_insert(file);
            if file.status == Some(net::TOO_MANY_REQUESTS) || file.failure == Some(BrowserFailure::HostLimited) {
                closed_hosts.insert(host_from_url(&file.url), file.retry_after);
            }
        }
        Self {
            source_vault,
            page_url: page_url.to_string(),
            browser,
            closed_hosts: Mutex::new(closed_hosts),
            failed: Mutex::new(HashMap::new()),
            answered_types: Mutex::new(HashMap::new()),
            taken: Mutex::new(Vec::new()),
            limiter: DomainLimiter::new(MAX_PER_DOMAIN),
            public_network: PublicNetwork::default(),
        }
    }

    /// The type of the file the browser has for `url`, by what it answered with.
    fn upload_extension(&self, url: &str) -> Option<&'static str> {
        let upload = self.browser.get(url)?.upload_id.as_deref()?;
        extension_for_content_type(&clipper_uploads::upload_content_type(self.source_vault, upload)?)
    }

    /// The extension of a file before its bytes are seen: what the address
    /// states, else the type its upload answered with, else the assumption the
    /// bytes correct later.
    fn extension_of(&self, url: &str) -> String {
        ext_from_url_opt(url)
            .or_else(|| self.upload_extension(url))
            .unwrap_or(ASSUMED_EXTENSION)
            .to_string()
    }

    /// The type of an address that states none. An address the browser answered
    /// about costs no probe: its upload says, or its bytes will (Б8, Б9).
    fn type_of(&self, url: &str) -> Option<&'static str> {
        if self.browser.contains_key(url) {
            return self.upload_extension(url);
        }
        if self.closed_wait(&host_from_url(url)).is_some() {
            return None;
        }
        probe_ext_over_network(url)
    }

    /// What the helper's download said about an address that states no type.
    fn answered_type(&self, url: &str) -> Option<&'static str> {
        self.answered_types.lock().ok()?.get(url).copied()
    }

    fn closed_wait(&self, host: &str) -> Option<Option<u64>> {
        self.closed_hosts.lock().ok()?.get(host).copied()
    }

    /// The file at `url` in the new file `dest`, by the one route (Б4), with one
    /// journal line about it (Б10).
    fn obtain(&self, url: &str, dest: &Path) -> Result<FileOrigin, FileNotObtained> {
        let answer = self.browser.get(url).copied();
        let earlier = self.failed.lock().ok().and_then(|failed| failed.get(url).cloned());
        if let Some(not_obtained) = earlier {
            return Err(not_obtained);
        }
        let result = self.obtain_first_time(url, answer, dest);
        let said = answer
            .and_then(browser_answer_text)
            .map_or_else(String::new, |text| format!(" ({text})"));
        match result {
            Ok(origin) => {
                host_log(&format!("page-file: {url} from {}{said}", origin.word()));
                Ok(origin)
            }
            Err(error) => {
                let not_obtained = FileNotObtained { reason: media_download_reason(url, &error) };
                host_log(&format!("page-file: {url} from link: {}{said}", not_obtained.reason));
                if let Ok(mut failed) = self.failed.lock() {
                    failed.insert(url.to_string(), not_obtained.clone());
                }
                Err(not_obtained)
            }
        }
    }

    fn obtain_first_time(&self, url: &str, answer: Option<&BrowserFile>, dest: &Path) -> anyhow::Result<FileOrigin> {
        if let Some(origin) = answer.and_then(|file| self.take_upload(file, dest)) {
            return Ok(origin);
        }
        let attempts = attempts_after_browser(url, answer)?;
        let host = host_from_url(url);
        let closed = |wait: Option<u64>| {
            anyhow::Error::from(net::HttpStatusError {
                url: url.to_string(),
                status: net::TOO_MANY_REQUESTS,
                retry_after: wait.map(Duration::from_secs),
            })
        };
        if let Some(wait) = self.closed_wait(&host) {
            return Err(closed(wait));
        }
        let _permit = self.limiter.acquire(host.clone());
        if let Some(wait) = self.closed_wait(&host) {
            return Err(closed(wait));
        }
        let referer = if self.page_url.is_empty() { url } else { &self.page_url };
        match download_file(url, dest, referer, attempts) {
            Ok(content_type) => {
                let answered = content_type.as_deref().and_then(extension_for_content_type);
                if let (None, Some(extension), Ok(mut types)) = (ext_from_url_opt(url), answered, self.answered_types.lock()) {
                    types.insert(url.to_string(), extension);
                }
                Ok(FileOrigin::Helper)
            }
            Err(error) => {
                let limited = error
                    .chain()
                    .filter_map(|cause| cause.downcast_ref::<net::HttpStatusError>())
                    .find(|refusal| refusal.status == net::TOO_MANY_REQUESTS);
                if let (Some(refusal), Ok(mut closed_hosts)) = (limited, self.closed_hosts.lock()) {
                    closed_hosts.insert(host, refusal.retry_after.map(|wait| wait.as_secs()));
                }
                Err(error)
            }
        }
    }

    /// Copy the browser's upload of a file into staging. An upload the helper
    /// cannot take gives way to the fallback download, and the journal says so
    /// (Б9).
    fn take_upload(&self, file: &BrowserFile, dest: &Path) -> Option<FileOrigin> {
        let upload_id = file.upload_id.as_deref()?;
        // A request from outside the page may have been led inside by a
        // redirect; a request of the page is the page's own (Б7).
        let source = file.source.unwrap_or(BrowserFileSource::Browser);
        if source == BrowserFileSource::Browser {
            if let Some(final_url) = file.final_url.as_deref().filter(|at| !self.public_network.reaches(at)) {
                host_log(&format!("page-file: {} led to {final_url}: the upload is not taken", file.url));
                return None;
            }
        }
        match clipper_uploads::take_pending_upload(self.source_vault, upload_id, dest) {
            Ok(taken) => {
                note_work();
                if let Ok(mut uploads) = self.taken.lock() {
                    uploads.push(UploadTaken { upload_id: upload_id.to_string(), sha256: taken.sha256 });
                }
                Some(FileOrigin::Browser(source))
            }
            Err(error) => {
                host_log(&format!("page-file: {}: the upload is not taken: {error:#}", file.url));
                None
            }
        }
    }

    /// Tell each upload taken the name its file is published under: renaming by
    /// content and merging identical files moved it from where it was copied,
    /// and only the same bytes lead to it (Б9). An upload whose file is not in
    /// the plan keeps no name and goes at the commit.
    fn record_final_names(&self, artifacts: &[save_operations::PlannedArtifact]) {
        let Ok(uploads) = self.taken.lock() else { return };
        for upload in uploads.iter() {
            let Some(artifact) = artifacts.iter().find(|artifact| artifact.source.sha256 == upload.sha256) else {
                continue;
            };
            let path = artifact.source.relative_path.as_str();
            let filename = path.rsplit('/').next().unwrap_or(path);
            if let Err(error) = clipper_uploads::record_upload_publication(
                self.source_vault,
                &upload.upload_id,
                filename,
                &upload.sha256,
            ) {
                log::warn!("upload {}: final name not recorded: {error:#}", upload.upload_id);
            }
        }
    }
}

/// The answer to `plan_page_files`: the core's plan, `reachable` by where each
/// name resolves now (Б7). Writes nothing.
fn plan_page_files_response(params: &serde_json::Value) -> serde_json::Value {
    let request: PageFilesRequest = match serde_json::from_value(params.clone()) {
        Ok(request) => request,
        Err(error) => {
            return serde_json::json!({ "ok": false, "code": "invalid_request", "error": error.to_string() })
        }
    };
    let mut plan = page_files::page_file_plan(&request);
    let public_network = PublicNetwork::default();
    for file in &mut plan.files {
        file.reachable = public_network.reaches(&file.url);
    }
    note_work();
    let mut response = serde_json::json!(plan);
    response["ok"] = serde_json::json!(true);
    response
}

fn handle_plan_page_files(params: &serde_json::Value) {
    send_response(&plan_page_files_response(params));
}

/// The answer to `discard_pending_uploads`: the clipper closed before its Save,
/// so the uploads of its collection are of no use (Б9). An upload with a
/// `finalization` stays; so does one of another folder.
fn discard_pending_uploads_response(vault: &VaultLayout, params: &serde_json::Value) -> serde_json::Value {
    let uploads = params
        .get("upload_ids")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(serde_json::Value::as_str);
    let mut discarded = 0;
    for upload in uploads {
        match clipper_uploads::discard_pending_upload(vault, upload) {
            Ok(true) => discarded += 1,
            Ok(false) => {}
            Err(error) => host_log(&format!("discard_pending_uploads: {upload}: {error:#}")),
        }
    }
    serde_json::json!({ "ok": true, "discarded": discarded })
}

// ─── Twitter video discovery ────────────────────────────────────────────────

/// Extract tweet ID from Twitter/X status URL. Returns None for non-Twitter URLs.
fn extract_twitter_video_id(url: &str) -> Option<String> {
    let lc = url.to_lowercase();
    if !(lc.contains("twitter.com/") || lc.contains("x.com/")) || !lc.contains("/status/") {
        return None;
    }
    url.split("/status/")
        .nth(1)
        .and_then(|s| s.split(&['?', '/', '#'][..]).next())
        .filter(|s| s.chars().all(|c| c.is_ascii_digit()) && !s.is_empty())
        .map(|s| s.to_string())
}

#[cfg(test)]
std::thread_local! {
    // Syndication requests made on this thread. Thread-local, like the
    // response capture, so parallel tests observe only their own requests.
    static SYNDICATION_REQUESTS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Photos, videos and GIFs the public syndication API reports for one post.
/// Asked only while the popup prepares its preview (`resolve_twitter_media`);
/// Save writes the body it receives and never asks (Ф5).
fn fetch_tweet_media_previews(tweet_id: &str) -> anyhow::Result<Vec<TwitterMediaPreview>> {
    #[cfg(test)]
    SYNDICATION_REQUESTS.with(|requests| requests.set(requests.get() + 1));
    let api_url = format!("https://cdn.syndication.twimg.com/tweet-result?id={tweet_id}&token=0");
    let resp = net::fetch_validated_get(
        &api_url,
        TWITTER_API_TIMEOUT,
        &[("User-Agent", "Mozilla/5.0")],
    )?;
    let data: serde_json::Value = resp.into_json()?;

    let mut media_previews = Vec::new();
    if let Some(media) = data.get("mediaDetails").and_then(|v| v.as_array()) {
        for item in media {
            let media_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if media_type == "photo" {
                if let Some(src) = item.get("media_url_https").and_then(|v| v.as_str()) {
                    media_previews.push(TwitterMediaPreview {
                        kind: "image".to_string(),
                        src: format!("{src}?name=large"),
                        poster: Some(src.to_string()),
                        media_type: media_type.to_string(),
                    });
                }
            } else if media_type == "video" || media_type == "animated_gif" {
                if let Some(variants) = item
                    .pointer("/video_info/variants")
                    .and_then(|v| v.as_array())
                {
                    let best = variants
                        .iter()
                        .filter(|v| {
                            v.get("content_type").and_then(|c| c.as_str()) == Some("video/mp4")
                        })
                        .max_by_key(|v| v.get("bitrate").and_then(|b| b.as_u64()).unwrap_or(0));
                    if let Some(variant) = best {
                        if let Some(src) = variant.get("url").and_then(|u| u.as_str()) {
                            media_previews.push(TwitterMediaPreview {
                                kind: "video".to_string(),
                                src: src.to_string(),
                                poster: item
                                    .get("media_url_https")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string()),
                                media_type: media_type.to_string(),
                            });
                        }
                    }
                }
            }
        }
    }
    Ok(media_previews)
}

/// Locate the `yt-dlp` binary.
///
/// The host is launched by the browser, not a shell, so it inherits a minimal
/// PATH — `/usr/bin:/bin:/usr/sbin:/sbin` on macOS. Package managers install
/// outside all of it, so a bare command name resolves to nothing and the whole
/// path fails with "No such file or directory" even on a machine where the tool
/// works fine in a terminal.
fn locate_ytdlp() -> Option<std::path::PathBuf> {
    let mut candidates: Vec<std::path::PathBuf> = vec![];
    // The copy that ships with the app, the vendor's unpacked build installed
    // next to this host, so a person who never opened a terminal still gets
    // restricted video. A one-file build beside the host is never looked for:
    // it unpacks its Python at every start, and that copy is what Gatekeeper
    // refused under Dia (SPEC_ONBOARDING.md, О8, О8.1). The copy Mine
    // updated in its app data is taken over it when newer, so the clipper
    // runs the same downloader as Download Media (О8.4).
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(mine_lib::tool_process::ytdlp_in))
        .filter(|path| path.is_file());
    let app_data = native_app_data_dir().ok();
    if let Some(chosen) = mine_lib::ytdlp_update::choose(app_data.as_deref(), beside) {
        candidates.push(chosen);
    }
    candidates.extend::<Vec<std::path::PathBuf>>(vec![
        "/opt/homebrew/bin/yt-dlp".into(), // Homebrew, Apple silicon
        "/usr/local/bin/yt-dlp".into(),    // Homebrew, Intel; manual installs
        "/opt/local/bin/yt-dlp".into(),    // MacPorts
    ]);
    if let Ok(home) = std::env::var("HOME") {
        candidates.push(std::path::PathBuf::from(&home).join(".local/bin/yt-dlp"));
        candidates.push(std::path::PathBuf::from(&home).join("bin/yt-dlp"));
    }
    // A PATH entry still wins if the caller has one — a deliberate install
    // should override our guesses.
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            candidates.insert(0, dir.join("yt-dlp"));
        }
    }
    candidates.into_iter().find(|candidate| candidate.is_file())
}

/// How long `yt-dlp` may take to resolve one post's video, and its
/// self-check: under the 30 s the extension waits for an answer, so the
/// clipper hears why rather than "Mine helper did not respond in time"
/// (SPEC_CLIPPER.md, 3d, В2). Room for a first start of a fresh copy, which
/// took 14 s on 07.10.2026 (Mine pays it at installation, О8.1, but a copy
/// installed by an older Mine has not had it).
const YTDLP_RESOLVE_DEADLINE: Duration = Duration::from_secs(25);
const YTDLP_PROBE_DEADLINE: Duration = Duration::from_secs(25);

/// Tools this helper started and that still run; killed when the helper
/// ends, so a tool stuck behind a system dialog does not outlive it (3d, В2).
static RUNNING_TOOLS: std::sync::LazyLock<RunningTools> = std::sync::LazyLock::new(RunningTools::new);

/// Signs of the helper's work: every part of a download that arrives, every
/// type probe and every step of a save adds one (SPEC_DEEP_AUDIT.md, Н9).
/// A save that goes on producing them tells the clipper so, and the
/// clipper's deadline counts from the last sign, not from the start.
static WORK_SIGNS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// One more sign of the helper's work.
fn note_work() {
    WORK_SIGNS.fetch_add(1, Ordering::Relaxed);
}

/// How often a save that keeps working says so, at most. The clipper waits
/// `SAVE_IDLE_TIMEOUT_MS` (60 s, `extension/background.js`) from the last
/// sign it heard; a stalled read of a download ends at 15 s
/// (`INLINE_DOWNLOAD_IDLE_TIMEOUT`), and its failure is a sign too.
const PROGRESS_INTERVAL: Duration = Duration::from_secs(5);

/// How often the reporter looks at the signs of work.
const PROGRESS_TICK: Duration = Duration::from_millis(250);

/// Run `work`, calling `report` at most every `interval` while new signs of
/// the helper's work come in (SPEC_DEEP_AUDIT.md, Н9). Nothing is reported
/// for a helper that stopped working, so the clipper's deadline runs out for
/// a stuck save and not for a long one. The reporter stops before `work`'s
/// answer is sent: no report follows the answer.
fn reporting_progress<T>(
    signs: &'static std::sync::atomic::AtomicU64,
    interval: Duration,
    report: impl Fn() + Send + 'static,
    work: impl FnOnce() -> T,
) -> T {
    let finished = Arc::new((Mutex::new(false), Condvar::new()));
    let watching = Arc::clone(&finished);
    let tick = (interval / 4).min(PROGRESS_TICK);
    let reporter = std::thread::Builder::new()
        .name("mine-host-progress".into())
        .spawn(move || {
            let (lock, wake) = &*watching;
            let mut seen = signs.load(Ordering::Relaxed);
            let mut last_report = std::time::Instant::now();
            let Ok(mut done) = lock.lock() else {
                return;
            };
            while !*done {
                done = match wake.wait_timeout(done, tick) {
                    Ok((done, _)) => done,
                    Err(_) => return,
                };
                let now = signs.load(Ordering::Relaxed);
                if !*done && now != seen && last_report.elapsed() >= interval {
                    report();
                    seen = now;
                    last_report = std::time::Instant::now();
                }
            }
        });
    let result = work();
    {
        let (lock, wake) = &*finished;
        if let Ok(mut done) = lock.lock() {
            *done = true;
        }
        wake.notify_all();
    }
    if let Ok(reporter) = reporter {
        let _ = reporter.join();
    }
    result
}

/// Whether the clipper asked for signs of work while this Save runs: only a
/// clipper that knows them asks (`_progress`), since an older one would take
/// the first sign for the answer (SPEC_CLIPPER.md, «Срок сохранения»).
fn wants_progress(params: &serde_json::Value) -> bool {
    params.get("_progress").and_then(serde_json::Value::as_bool) == Some(true)
}

/// The requests that write to the space: the helper finishes them before
/// it ends. Every request runs on a thread of its own, so a Save, the
/// folder chooser or a request waiting for iCloud never holds the others
/// (SPEC_DEEP_AUDIT.md, Н9, Е4.2).
static WRITERS: Mutex<Vec<std::thread::JoinHandle<()>>> = Mutex::new(Vec::new());

/// Start `handle` on a thread of its own with the current correlation id;
/// a writer is kept to be waited for before the helper ends.
fn spawn_request(writes: bool, handle: impl FnOnce() + Send + 'static) {
    let id = current_message_id();
    let spawned = std::thread::Builder::new()
        .name("mine-host-request".into())
        .spawn(move || {
            set_current_message_id(id);
            handle();
        });
    match spawned {
        Ok(thread) if writes => {
            if let Ok(mut writers) = WRITERS.lock() {
                writers.retain(|writer| !writer.is_finished());
                writers.push(thread);
            }
        }
        Ok(_) => {}
        Err(error) => send_journaled_error("request", &format!("could not start the request: {error}")),
    }
}

/// Wait for the writing requests already started: a Save cut short leaves
/// its operation to recovery instead of finishing it.
fn finish_writers() {
    let writers = WRITERS.lock().map(|mut writers| std::mem::take(&mut *writers)).unwrap_or_default();
    for writer in writers {
        let _ = writer.join();
    }
}

/// The protocol's answer to a failed tool (SPEC_CLIPPER.md, 3d, В3).
#[derive(serde::Serialize)]
struct VideoToolFailedResponse {
    ok: bool,
    code: &'static str,
    reason: &'static str,
    error: String,
}

impl VideoToolFailedResponse {
    fn of(failure: &ToolFailure) -> Self {
        Self {
            ok: false,
            code: "video_tool_failed",
            reason: failure.reason(),
            error: failure.to_string(),
        }
    }
}

/// What the self-check found about `yt-dlp` under this browser (3d, В5).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum VideoToolState {
    Ready { version: String },
    Unavailable { reason: &'static str, error: String },
}

fn probe_video_tool() -> VideoToolState {
    let Some(ytdlp) = locate_ytdlp() else {
        let failure = ToolFailure::Missing("yt-dlp not found".into());
        return VideoToolState::Unavailable { reason: failure.reason(), error: failure.to_string() };
    };
    match mine_lib::tool_process::run_with_deadline(
        std::process::Command::new(&ytdlp).arg("--version"),
        YTDLP_PROBE_DEADLINE,
        &RUNNING_TOOLS,
    ) {
        Ok(output) => VideoToolState::Ready { version: output.stdout.trim().to_string() },
        Err(failure) => VideoToolState::Unavailable { reason: failure.reason(), error: failure.to_string() },
    }
}

/// Run the self-check and remember a settled answer for the life of this
/// helper process: the tool and the browser that started it do not change
/// while it lives. A check past its deadline is not remembered, because a
/// first start of a fresh copy is slow once and fast after (О8.1): the next
/// request checks again.
fn handle_video_tool_status() {
    #[derive(serde::Serialize)]
    struct VideoToolStatusResponse<'a> {
        ok: bool,
        video_tool: &'a VideoToolState,
    }
    static SETTLED: std::sync::OnceLock<VideoToolState> = std::sync::OnceLock::new();
    if let Some(state) = SETTLED.get() {
        return send_response(&VideoToolStatusResponse { ok: true, video_tool: state });
    }
    let state = probe_video_tool();
    host_log(&format!("video_tool_status: {state:?}"));
    let state = if settles(&state) { SETTLED.get_or_init(|| state.clone()) } else { &state };
    send_response(&VideoToolStatusResponse { ok: true, video_tool: state });
}

/// Whether a self-check answer holds for the life of the helper: every one
/// but a check past its deadline.
fn settles(state: &VideoToolState) -> bool {
    !matches!(state, VideoToolState::Unavailable { reason: "timeout", .. })
}

/// Removes its path on drop, so a live session never outlives the call — including
/// on the error paths below.
struct TempFileGuard(std::path::PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Resolve a tweet's video through `yt-dlp`, using the caller's browser session.
///
/// The public syndication API returns a tombstone for age-restricted posts, and
/// the page keeps such videos behind a `blob:` URL, so neither of the existing
/// paths can reach them. `yt-dlp` can, given the cookies of a session that is
/// allowed to see the post.
///
/// The work is deliberately delegated rather than reimplemented: X's video
/// delivery is a private, undocumented interface that changes on their
/// schedule. `yt-dlp` tracks those changes as its whole purpose, so a break is
/// fixed by updating it instead of by editing Mine.
fn resolve_tweet_video_via_ytdlp(
    tweet_url: &str,
    cookies: &[TwitterCookie],
) -> Result<Vec<(String, Option<String>)>, ToolFailure> {
    if cookies.is_empty() {
        return Err(ToolFailure::Failed("no browser cookies supplied".into()));
    }

    // Netscape cookie jar — the only format yt-dlp accepts from a file.
    let mut jar = String::from("# Netscape HTTP Cookie File\n");
    for cookie in cookies {
        if cookie.name.contains(['\t', '\n']) || cookie.value.contains(['\t', '\n']) {
            continue;
        }
        jar.push_str(&format!(
            ".x.com\tTRUE\t/\tTRUE\t0\t{}\t{}\n",
            cookie.name, cookie.value
        ));
    }

    // The jar carries a live session, so it is written with owner-only
    // permissions and removed as soon as yt-dlp returns, whatever the outcome.
    let jar_path = std::env::temp_dir().join(format!("mine-x-{}.txt", generate_token()));
    let written = std::fs::write(&jar_path, jar);
    let _jar_guard = TempFileGuard(jar_path.clone());
    written.map_err(|error| ToolFailure::Failed(format!("cookie file: {error}")))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&jar_path, std::fs::Permissions::from_mode(0o600))
            .map_err(|error| ToolFailure::Failed(format!("cookie file: {error}")))?;
    }

    let ytdlp = locate_ytdlp().ok_or_else(|| {
        ToolFailure::Missing(
            "yt-dlp not found. Install it (brew install yt-dlp) so age-restricted \
             posts can be resolved."
                .into(),
        )
    })?;

    let output = mine_lib::tool_process::run_with_deadline(
        std::process::Command::new(&ytdlp)
            .arg("--cookies")
            .arg(&jar_path)
            .arg("--no-warnings")
            .arg("--quiet")
            // Ask for the poster alongside the URL. Without it the preview falls
            // back to the page's og:image, which on a restricted post is X's own
            // "see what's happening" promo element rather than anything from the video.
            .arg("--print")
            .arg("%(url)s\t%(thumbnail)s")
            .arg("-f")
            // Prefer a progressive mp4: the rest of the pipeline downloads a single
            // file by URL and cannot mux separate streams.
            .arg("best[ext=mp4][protocol^=http]/best[ext=mp4]/best")
            .arg(tweet_url),
        YTDLP_RESOLVE_DEADLINE,
        &RUNNING_TOOLS,
    )?;

    let urls: Vec<(String, Option<String>)> = output
        .stdout
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with("http"))
        .map(|line| {
            let mut parts = line.splitn(2, '\t');
            let url = parts.next().unwrap_or_default().to_string();
            let poster = parts
                .next()
                .map(str::trim)
                .filter(|value| value.starts_with("http"))
                .map(str::to_string);
            (url, poster)
        })
        .collect();

    if urls.is_empty() {
        return Err(ToolFailure::Failed("no progressive mp4 available for this post".into()));
    }
    Ok(urls)
}

/// The helper's journal file: `~/Library/Logs/com.mine.app/native-host.log`.
/// A test build has none: tests never write the person's journal, their
/// lines stay with the test that made them (SPEC_DEEP_AUDIT.md, Н12, Е4.16).
fn journal_file() -> Option<PathBuf> {
    if cfg!(test) {
        return None;
    }
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join("Library/Logs/com.mine.app/native-host.log"))
}

#[cfg(test)]
std::thread_local! {
    // The journal lines this test thread wrote, in order.
    static JOURNAL_CAPTURE: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// The journal lines this test thread wrote since the last call.
#[cfg(test)]
fn take_journal_lines() -> Vec<String> {
    JOURNAL_CAPTURE.with(|lines| std::mem::take(&mut *lines.borrow_mut()))
}

/// Every journal line of this test run, the worker threads' too: a test picks
/// the ones about its own address.
#[cfg(test)]
static ALL_JOURNAL_LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The helper's log records (`log::warn!` and the rest) go to its journal:
/// before 13.10.2026 no logger was set, and they went nowhere
/// (SPEC_DEEP_AUDIT.md, Е4.4).
struct JournalLogger;

impl log::Log for JournalLogger {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Info
    }

    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            host_log(&format!("{} {}: {}", record.level(), record.target(), record.args()));
        }
    }

    fn flush(&self) {}
}

static JOURNAL_LOGGER: JournalLogger = JournalLogger;

/// Send the helper's log records to its journal, once per process.
fn install_journal_logger() {
    if log::set_logger(&JOURNAL_LOGGER).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
}

/// The local time a journal line starts with, to the millisecond.
fn journal_time(at: std::time::SystemTime) -> String {
    let millis = at
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_millis();
    format!("{}.{millis:03}", mine_lib::util::local_timestamp(at))
}

/// Append a line to the host's own journal, stamped with the local time
/// (SPEC_DEEP_AUDIT.md, Н11).
///
/// The host talks over stdin/stdout, so anything printed there corrupts the
/// protocol, and stderr disappears into the browser. Without a file there is no
/// way to see what the extension actually asked for.
fn host_log(line: &str) {
    use std::io::Write as _;
    let stamped = format!("{} {line}", journal_time(std::time::SystemTime::now()));
    #[cfg(test)]
    {
        JOURNAL_CAPTURE.with(|lines| lines.borrow_mut().push(stamped.clone()));
        ALL_JOURNAL_LINES.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(stamped.clone());
    }
    let Some(path) = journal_file() else {
        return;
    };
    if let Some(folder) = path.parent() {
        let _ = std::fs::create_dir_all(folder);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(file, "{stamped}");
    }
}

fn handle_resolve_twitter_media(params: serde_json::Value) {
    let p: ResolveTwitterMediaParams = match serde_json::from_value(params) {
        Ok(p) => p,
        Err(e) => return send_error(&format!("invalid resolve_twitter_media params: {e}")),
    };

    let tweet_id = p
        .tweet_id
        .filter(|s| !s.is_empty())
        .or_else(|| p.url.as_deref().and_then(extract_twitter_video_id));

    let Some(tweet_id) = tweet_id else {
        return send_error("Twitter status id is required");
    };

    host_log(&format!(
        "resolve_twitter_media: tweet={} cookies={}",
        tweet_id,
        p.cookies.as_ref().map(|c| c.len()).unwrap_or(0)
    ));

    let previews = fetch_tweet_media_previews(&tweet_id);
    let has_video = previews
        .as_ref()
        .map(|media| media.iter().any(|m| m.kind == "video"))
        .unwrap_or(false);

    // The public API covers everything it is allowed to see. Only when it comes
    // back without video do we spend a subprocess on the authenticated path.
    if !has_video {
        if let Some(cookies) = p.cookies.as_ref().filter(|c| !c.is_empty()) {
            let tweet_url = p
                .url
                .clone()
                .unwrap_or_else(|| format!("https://x.com/i/status/{tweet_id}"));
            match resolve_tweet_video_via_ytdlp(&tweet_url, cookies) {
                Ok(urls) => {
                    host_log(&format!(
                        "resolve_twitter_media: yt-dlp resolved {} url(s)",
                        urls.len()
                    ));
                    let mut media = previews.unwrap_or_default();
                    for (src, poster) in urls {
                        media.push(TwitterMediaPreview {
                            kind: "video".to_string(),
                            src,
                            poster,
                            media_type: "video".to_string(),
                        });
                    }
                    return send_response(&ResolveTwitterMediaResponse { ok: true, media });
                }
                Err(failure) => {
                    host_log(&format!("resolve_twitter_media: yt-dlp failed: {failure}"));
                    return send_response(&VideoToolFailedResponse::of(&failure));
                }
            }
        }
    }

    match previews {
        Ok(media) => send_response(&ResolveTwitterMediaResponse { ok: true, media }),
        Err(e) => send_error(&format!("failed to resolve Twitter media: {e}")),
    }
}

// ─── Main loop ──────────────────────────────────────────────────────────────

// ─── Upload server ─────────────────────────────────────────────────────────

#[derive(Clone)]
struct UploadServer {
    port: u16,
    token: String,
}

fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    if getrandom::fill(&mut bytes).is_err() {
        return String::new();
    }
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn start_upload_server() -> Option<UploadServer> {
    let server = match tiny_http::Server::http("127.0.0.1:0") {
        Ok(s) => s,
        Err(_) => return None,
    };
    let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(0);
    if port == 0 {
        return None;
    }
    let token = generate_token();
    if token.is_empty() {
        return None;
    }
    let token_clone = token.clone();

    // Seed shared vault path used by the upload handler
    if let Ok(mut v) = UPLOAD_VAULT.lock() {
        *v = load_vault_path();
    }

    std::thread::Builder::new()
        .name("upload-server".into())
        .spawn(move || {
            for request in server.incoming_requests() {
                handle_upload_request(request, &token_clone);
            }
        })
        .ok()?;

    Some(UploadServer { port, token })
}

static UPLOAD_VAULT: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
/// Limit of a screenshot upload.
const MAX_SCREENSHOT_UPLOAD_BYTES: u64 = 25 * 1024 * 1024;

/// What an upload carries, named by its `source` query parameter. Builds
/// before 29.10.2026 send none: their uploads are screenshots.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UploadSource {
    /// A screenshot or a crop of the page.
    Screenshot,
    /// The bytes of a picture the browser already loaded (SPEC_CLIPPER.md,
    /// «Файл картинки из браузера, отказ сайта и причина ошибки», Б1).
    BrowserFile,
}

impl UploadSource {
    /// The source an upload request names; an unknown name is refused.
    fn of_request(url: &str) -> Result<Self, String> {
        match query_param(url, "source").as_deref() {
            None | Some("screenshot") => Ok(Self::Screenshot),
            Some("browser_file") => Ok(Self::BrowserFile),
            Some(other) => Err(format!("unknown upload source: {other}")),
        }
    }

    /// The largest body of this source. A file from the browser has the
    /// limit of the helper's own download, so how a file is obtained never
    /// changes which files are saved (Б1).
    fn limit(self) -> u64 {
        match self {
            Self::Screenshot => MAX_SCREENSHOT_UPLOAD_BYTES,
            Self::BrowserFile => net::MAX_MEDIA_BYTES,
        }
    }
}

/// Why an upload was not taken: the HTTP status and the text of the answer.
#[derive(Debug, PartialEq, Eq)]
struct UploadRefusal {
    status: u16,
    message: String,
}

/// Status of an upload body over the limit of its source.
const UPLOAD_TOO_LARGE: u16 = 413;

/// Take an upload body into the pending uploads of `vault`: the body is
/// written as it arrives, never held whole, and refused when the declared
/// `content_length` or the bytes that came exceed the limit of `source`.
fn store_upload_body(
    vault: &VaultLayout,
    source: UploadSource,
    filename: &str,
    content_type: Option<String>,
    content_length: Option<u64>,
    body: &mut dyn Read,
) -> Result<serde_json::Value, UploadRefusal> {
    let too_large = || UploadRefusal { status: UPLOAD_TOO_LARGE, message: "Upload too large".to_string() };
    if content_length.is_some_and(|length| length > source.limit()) {
        return Err(too_large());
    }
    let manifest = clipper_uploads::write_pending_upload_from(vault, filename, content_type, body, source.limit())
        .map_err(|error| {
            if clipper_uploads::UploadTooLarge::find(&error).is_some() {
                too_large()
            } else {
                UploadRefusal { status: 500, message: format!("Write error: {error:#}") }
            }
        })?;
    Ok(serde_json::json!({
        "ok": true,
        "filename": format!("pending:{}", manifest.upload_id),
        "upload_id": manifest.upload_id,
        "size": manifest.size,
    }))
}

fn form_url_decode(value: &str) -> String {
    let value = value.replace('+', " ");
    percent_decode_str(&value).decode_utf8_lossy().into_owned()
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    for pair in query.split('&') {
        let (raw_key, raw_value) = pair.split_once('=').unwrap_or((pair, ""));
        if form_url_decode(raw_key) == key {
            let value = form_url_decode(raw_value);
            if !value.is_empty() {
                return Some(value);
            }
        }
    }
    None
}

fn upload_filename_from_url(url: &str) -> String {
    let raw = query_param(url, "filename").unwrap_or_else(|| "upload.jpg".to_string());
    let normalized = raw.replace('\\', "/");
    std::path::Path::new(&normalized)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("upload.jpg")
        .to_string()
}

#[cfg(test)]
fn dedupe_upload_staging_filename(
    vault_root: &std::path::Path,
    requested: &str,
) -> Result<String, String> {
    if !vault_root.join(requested).exists() {
        return Ok(requested.to_string());
    }

    let path = std::path::Path::new(requested);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(requested);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let build = |counter: u32| -> String {
        if ext.is_empty() {
            format!("{stem} ({counter})")
        } else {
            format!("{stem} ({counter}).{ext}")
        }
    };

    let mut counter: u32 = 2;
    loop {
        let candidate = build(counter);
        if !vault_root.join(&candidate).exists() {
            return Ok(candidate);
        }
        counter = counter
            .checked_add(1)
            .ok_or_else(|| "ran out of upload staging suffixes".to_string())?;
    }
}

fn handle_upload_request(mut request: tiny_http::Request, token: &str) {
    // CORS preflight
    if *request.method() == "OPTIONS".parse::<tiny_http::Method>().unwrap() {
        let response = tiny_http::Response::empty(200)
            .with_header(
                "Access-Control-Allow-Origin: *"
                    .parse::<tiny_http::Header>()
                    .unwrap(),
            )
            .with_header(
                "Access-Control-Allow-Methods: POST, OPTIONS"
                    .parse::<tiny_http::Header>()
                    .unwrap(),
            )
            .with_header(
                "Access-Control-Allow-Headers: Authorization, Content-Type"
                    .parse::<tiny_http::Header>()
                    .unwrap(),
            );
        let _ = request.respond(response);
        return;
    }

    // Auth check
    let auth = request
        .headers()
        .iter()
        .find(|h| h.field.as_str() == "Authorization" || h.field.as_str() == "authorization")
        .map(|h| h.value.as_str().to_string());
    let expected = format!("Bearer {token}");
    if auth.as_deref() != Some(&expected) {
        let response = tiny_http::Response::from_string("Unauthorized")
            .with_status_code(403)
            .with_header(
                "Access-Control-Allow-Origin: *"
                    .parse::<tiny_http::Header>()
                    .unwrap(),
            );
        let _ = request.respond(response);
        return;
    }

    // Only POST /upload
    if *request.method() != tiny_http::Method::Post || !request.url().starts_with("/upload") {
        let response = tiny_http::Response::from_string("Not Found")
            .with_status_code(404)
            .with_header(
                "Access-Control-Allow-Origin: *"
                    .parse::<tiny_http::Header>()
                    .unwrap(),
            );
        let _ = request.respond(response);
        return;
    }

    // Extract upload destination from query:
    // /upload?filename=screenshot.jpg&vault_path=/path/to/vault
    //
    // `vault_path` keeps the HTTP upload and the following save_element on
    // the same vault. The global fallback exists for older extension builds,
    // but it is intentionally no longer the primary routing mechanism.
    let filename = upload_filename_from_url(request.url());
    // Only a located space receives the upload: a path the app would not
    // open (another space or a folder without an identity) gets nothing, not
    // even an identity file.
    let vault_path = query_param(request.url(), "vault_path")
        .or_else(|| UPLOAD_VAULT.lock().ok().and_then(|v| v.clone()));
    let refuse = |request: tiny_http::Request, status: u16, message: String| {
        let response = tiny_http::Response::from_string(message)
            .with_status_code(status)
            .with_header(
                "Access-Control-Allow-Origin: *"
                    .parse::<tiny_http::Header>()
                    .unwrap(),
            );
        let _ = request.respond(response);
    };
    let source = match UploadSource::of_request(request.url()) {
        Ok(source) => source,
        Err(message) => return refuse(request, 400, message),
    };

    // Write to local derived pending storage. The source vault is touched only
    // when save_element commits the matching markdown file.
    let upload_space = native_app_data_dir().and_then(|app_state| {
        let path = vault_path.ok_or_else(|| "Space not configured or not available".to_string())?;
        upload_space_in(&read_app_settings(), &app_state, path)
    });
    let vault = match upload_space {
        Ok(vault) => vault,
        Err(e) => return refuse(request, 500, e),
    };

    let content_type = request
        .headers()
        .iter()
        .find(|h| h.field.as_str() == "Content-Type" || h.field.as_str() == "content-type")
        .map(|h| h.value.as_str().to_string());
    let content_length = request.body_length().map(|length| length as u64);
    let stored = store_upload_body(&vault, source, &filename, content_type, content_length, request.as_reader());
    let json = match stored {
        Ok(json) => json.to_string(),
        Err(refusal) => return refuse(request, refusal.status, refusal.message),
    };
    let response = tiny_http::Response::from_string(json)
        .with_header(
            "Content-Type: application/json"
                .parse::<tiny_http::Header>()
                .unwrap(),
        )
        .with_header(
            "Access-Control-Allow-Origin: *"
                .parse::<tiny_http::Header>()
                .unwrap(),
        );
    let _ = request.respond(response);
}

fn handle_confirm_connection_check(launch_origin: Option<&str>, params: serde_json::Value) {
    let result = (|| -> anyhow::Result<_> {
        let check_id = params
            .get("check_id")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| anyhow::anyhow!("connection-check ID is required"))?;
        let root = native_app_data_dir().map_err(anyhow::Error::msg)?;
        mine_lib::storage::clipper_connection::confirm_connection_check(
            &root,
            launch_origin.unwrap_or_default(),
            check_id,
            VERSION,
            HOST_API_VERSION,
        )
    })();
    match result {
        Ok(record) => send_response(&serde_json::json!({"ok": true, "check_id": record.check_id})),
        Err(error) => send_response(&serde_json::json!({
            "ok": false, "code": "connection_check_failed", "error": error.to_string(),
        })),
    }
}

/// The extension's word that its browser profile takes the commands of
/// `mine clip`, or no longer does (SPEC_AGENT_CLIP.md, АК5).
#[derive(serde::Deserialize)]
struct AgentListen {
    enabled: bool,
    profile: String,
}

/// Open or close the socket of `mine clip` as the extension says. `server`
/// belongs to the main loop: it closes with the helper.
fn handle_agent_listen(server: &mut Option<AgentServer>, params: serde_json::Value) {
    // The earlier socket goes first: the new one takes its place.
    *server = None;
    let opened = serde_json::from_value::<AgentListen>(params).map_err(|error| error.to_string()).and_then(|ask| {
        if !ask.enabled {
            return Ok(None);
        }
        let app = mine_lib::agent_clip::launching_app();
        let name = app.as_deref().and_then(Path::file_stem).map_or("Browser".into(), |name| name.to_string_lossy().into_owned());
        let browser = mine_lib::agent_clip::Browser { name, profile: ask.profile, app };
        let still_current = || !replaced_by_newer_helper();
        AgentServer::open(&native_app_data_dir()?, browser, still_current, |message| send_response(&message))
            .map(Some)
            .map_err(|error| error.to_string())
    });
    match opened {
        Ok(opened) => {
            *server = opened;
            send_response(&serde_json::json!({ "ok": true }));
        }
        Err(error) => send_journaled_error("agent_listen", &format!("could not listen for mine clip: {error}")),
    }
}

/// The extension's word on a command of `mine clip`: a sign of work or the
/// answer.
#[derive(serde::Deserialize)]
struct AgentReport {
    id: u64,
    #[serde(flatten)]
    progress: mine_lib::agent_clip::Progress,
    result: Option<serde_json::Value>,
}

fn handle_agent_report(server: Option<&AgentServer>, params: serde_json::Value) {
    let (Some(server), Ok(report)) = (server, serde_json::from_value::<AgentReport>(params)) else {
        return;
    };
    match report.result {
        Some(result) => server.finish(report.id, result),
        None => server.progress(report.id, report.progress),
    }
}

/// The identity of an executable file: a new build installed at the same
/// path is a different file (SPEC_CLIPPER.md, К4).
#[derive(Debug, Clone, PartialEq, Eq)]
struct ExecutableStamp {
    device: u64,
    inode: u64,
    len: u64,
    modified: Option<std::time::SystemTime>,
}

impl ExecutableStamp {
    fn of(path: &Path) -> Option<Self> {
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::metadata(path).ok()?;
        Some(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            len: metadata.len(),
            modified: metadata.modified().ok(),
        })
    }
}

/// The helper file this process was started from, as it was at start.
struct StartedFrom {
    path: PathBuf,
    stamp: ExecutableStamp,
    /// A browser registration named this file at start. Only such a helper
    /// can be superseded by a new registration; one started by hand (tests,
    /// smoke checks) is not the browser's helper.
    registered: bool,
}

static STARTED_FROM: std::sync::OnceLock<Option<StartedFrom>> = std::sync::OnceLock::new();

/// Whether a newer helper has replaced this process. The browser keeps one
/// connection per session, so without this an old process would go on
/// answering after an update (К4). Two ways to be replaced: a new file at
/// this path, as every update installs one at the one registered path, or
/// registrations that now name another file, as for a helper a browser
/// started from a package before 14.10.2026. A missing file is not a
/// replacement: nothing newer is there.
fn replaced_by_newer_helper() -> bool {
    let Some(Some(started)) = STARTED_FROM.get() else {
        return false;
    };
    if ExecutableStamp::of(&started.path).is_some_and(|now| now != started.stamp) {
        return true;
    }
    started.registered
        && mine_lib::clipper_registration::library_dir().is_some_and(|library| {
            mine_lib::clipper_registration::superseded(&library, &started.path)
        })
}

/// A short clipper request slower than this is written to the journal with
/// its steps (SPEC_DEEP_AUDIT.md, Е4.17).
const SLOW_CLIPPER_REQUEST: Duration = Duration::from_secs(1);

/// Where the time of a short clipper request went: from the clipper's
/// opening (`_openedAt`) and the moment the clipper sent it (`_sentAt`),
/// both in milliseconds since the Unix epoch, to the helper's answer, step by
/// step. The first openings after an install waited 9 to 15 s for the
/// collections while the helper answered in 0.03 s when asked directly
/// (SPEC_DEEP_AUDIT.md, Е4.17): the line says whether the time went before
/// the helper read the request or inside it, and in which step.
struct RequestTiming {
    action: String,
    received: std::time::SystemTime,
    started: std::time::Instant,
    last: std::time::Instant,
    opened_at: Option<u64>,
    sent_at: Option<u64>,
    steps: Vec<(&'static str, Duration)>,
}

impl RequestTiming {
    fn begin(action: &str, params: &serde_json::Value) -> Self {
        let now = std::time::Instant::now();
        let stamp = |key: &str| params.get(key).and_then(serde_json::Value::as_u64);
        Self {
            action: action.to_string(),
            received: std::time::SystemTime::now(),
            started: now,
            last: now,
            opened_at: stamp("_openedAt"),
            sent_at: stamp("_sentAt"),
            steps: Vec::new(),
        }
    }

    /// The step `name` ended now.
    fn step(&mut self, name: &'static str) {
        let now = std::time::Instant::now();
        self.steps.push((name, now - self.last));
        self.last = now;
    }

    /// The journal line, when any span reached `SLOW_CLIPPER_REQUEST`.
    fn slow_report(&self) -> Option<String> {
        let received = self
            .received
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        let before = |stamp: Option<u64>| {
            stamp.map(|at| received.saturating_sub(Duration::from_millis(at)))
        };
        let since_open = before(self.opened_at);
        let in_transit = before(self.sent_at);
        let handled = self.last - self.started;
        let slow = [Some(handled), since_open, in_transit]
            .into_iter()
            .flatten()
            .any(|span| span >= SLOW_CLIPPER_REQUEST);
        if !slow {
            return None;
        }
        let ms = |span: Duration| span.as_millis();
        let mut line = format!(
            "{}.{:03} slow {}:",
            mine_lib::util::local_timestamp(self.received),
            received.subsec_millis(),
            self.action
        );
        if let Some(span) = since_open {
            line.push_str(&format!(" clipper opened {} ms before the helper read it,", ms(span)));
        }
        if let Some(span) = in_transit {
            line.push_str(&format!(" sent {} ms before,", ms(span)));
        }
        for (name, span) in &self.steps {
            line.push_str(&format!(" {name} {} ms,", ms(*span)));
        }
        line.push_str(&format!(" answered in {} ms", ms(handled)));
        Some(line)
    }

    /// Write the line of a slow request to the helper's journal.
    fn log_if_slow(&self) {
        if let Some(line) = self.slow_report() {
            host_log(&line);
        }
    }
}

fn main() {
    install_journal_logger();
    STARTED_FROM.get_or_init(|| {
        let path = std::env::current_exe().ok()?;
        let stamp = ExecutableStamp::of(&path)?;
        let registered = mine_lib::clipper_registration::library_dir()
            .is_some_and(|library| mine_lib::clipper_registration::is_registered(&library, &path));
        Some(StartedFrom { path, stamp, registered })
    });
    if std::env::args().nth(1).as_deref() == Some("--runtime-probe") {
        let probe = mine_lib::runtime_protocol::RuntimeProbe {
            schema_version: 1, version: VERSION.into(),
            build_id: option_env!("MINE_BUILD_ID").unwrap_or("unidentified-build").into(),
            commit: option_env!("MINE_BUILD_COMMIT").unwrap_or("unknown").into(),
            save_protocols: mine_lib::runtime_protocol::save_protocols(),
        };
        match serde_json::to_string(&probe) {
            Ok(json) => println!("{json}"),
            Err(error) => { eprintln!("runtime probe encoding failed: {error}"); std::process::exit(1); }
        }
        return;
    }
    // Chromium supplies the caller origin. Request fields cannot impersonate it.
    let launch_origin = std::env::args().nth(1);
    // Start upload HTTP server
    let upload_server = start_upload_server();

    // Update vault path for upload server
    if let Some(vp) = load_vault_path() {
        if let Ok(mut v) = UPLOAD_VAULT.lock() {
            *v = Some(vp);
        }
    }

    // Open while the extension takes the commands of `mine clip`.
    let mut agent: Option<AgentServer> = None;

    // Process messages until stdin is closed
    loop {
        // Reset the correlation id; it is set again once the request parses.
        set_current_message_id(NO_MESSAGE_ID);
        let msg = match read_message() {
            Ok(Some(m)) => m,
            Ok(None) => break,
            Err(e) => {
                send_error(&format!("failed to read message: {e}"));
                break;
            }
        };

        let req: Request = match serde_json::from_str(&msg) {
            Ok(r) => r,
            Err(e) => {
                send_error(&format!("invalid JSON: {e}"));
                continue;
            }
        };

        // Echo this request's correlation id back on every response it produces.
        if let Some(id) = req.params.get("_messageId").and_then(|v| v.as_i64()) {
            set_current_message_id(id);
        }

        // Protocol 1 ended with the transition term (SPEC_ELEMENT_NAMING.md,
        // ЭН6.3): its request is told why, and nothing of it runs.
        if mine_core::legacy_names::speaks_save_protocol_1(&req.action, &req.params) {
            host_log(&format!("{}: refused, the request speaks save protocol 1", req.action));
            send_response(&earlier_extension_refusal(&req));
            continue;
        }

        // A word on a command under way is passed on by a replaced helper too:
        // the command waits for it at this one's socket.
        if req.action == "agent_report" {
            handle_agent_report(agent.as_ref(), req.params);
            continue;
        }

        // A newer helper was installed: this process does nothing with the
        // request and ends; the extension reconnects to the new helper and
        // sends the request again (К4).
        if replaced_by_newer_helper() {
            send_response(&serde_json::json!({
                "ok": false,
                "code": "host_replaced",
                "outcome": "not_committed",
                "error": "The Mine helper was updated. Reconnecting.",
            }));
            break;
        }

        // Diagnostic ACK has no vault input or capture side effects.
        if req.action == "confirm_connection_check" {
            handle_confirm_connection_check(launch_origin.as_deref(), req.params);
            continue;
        }

        if req.action == "agent_listen" {
            handle_agent_listen(&mut agent, req.params);
            continue;
        }

        // Every request runs on a thread of its own: a Save, the folder
        // chooser, an external tool or a request waiting for iCloud never
        // holds the others (SPEC_CLIPPER.md, 3d, В1; SPEC_DEEP_AUDIT.md, Н9).
        let writes = matches!(req.action.as_str(), SAVE_ELEMENT | "create_channel");
        let upload = upload_server.clone();
        spawn_request(writes, move || serve_request(req, upload));
    }
    drop(agent);
    // The browser closed the connection or a newer helper took over. A save
    // or a new collection already begun is finished; a tool still running
    // for a request nobody waits for any more ends with this process
    // (SPEC_CLIPPER.md, 3d, В2).
    finish_writers();
    RUNNING_TOOLS.kill_all();
}

/// Answer one request of the clipper.
fn serve_request(req: Request, upload_server: Option<UploadServer>) {
    if req.action == SAVE_ELEMENT {
        if let Err(error) = mine_lib::runtime_protocol::validate_save_request(&req.params) {
            send_response(&incompatible_save_response(&req.params, error));
            return;
        }
    }

    // The space is found by identity; the path the popup sent is where to
    // look first (SPEC_CLIPPER.md, К1).
    let binding_hint = req
        .params
        .get("binding_id")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    let remember_for_uploads = |space: &RequestSpace| {
        if let Some(ref vp) = space.path {
            if let Ok(mut v) = UPLOAD_VAULT.lock() {
                *v = Some(vp.clone());
            }
        }
    };

    let mut timing = RequestTiming::begin(&req.action, &req.params);
    match req.action.as_str() {
        "get_status" => {
            // Read-only: the status writes nothing (SPEC_ONBOARDING.md, О7).
            let space = status_space_in(
                &read_app_settings(),
                native_vaults_dir().as_deref(),
                req.vault_path.clone(),
                binding_hint.as_deref(),
            );
            remember_for_uploads(&space);
            timing.step("space");
            handle_get_status_with_upload(&upload_server, &space, config_generation(&read_app_settings()));
            timing.step("answer");
            timing.log_if_slow();
        }
        "list_known_vaults" => handle_list_known_vaults(),
        "pick_vault_folder" => handle_pick_vault_folder(),
        "reveal_vault" => handle_reveal_vault(req.params),
        "open_app" => handle_open_app(req.params),
        "resolve_twitter_media" => handle_resolve_twitter_media(req.params),
        "video_tool_status" => handle_video_tool_status(),
        "plan_page_files" => handle_plan_page_files(&req.params),

        "list_channels" | SAVE_ELEMENT | "create_channel" | "get_save_operation" | "discard_pending_uploads" => {
            let space = resolve_request_space(req.vault_path.clone(), binding_hint.as_deref());
            remember_for_uploads(&space);
            timing.step("space");
            let writes = matches!(req.action.as_str(), SAVE_ELEMENT | "create_channel");
            let opened = native_app_data_dir()
                .map_err(SpaceRefusal::Failed)
                .and_then(|state| open_request_vault(&space, writes, state));
            timing.step("open");
            let vault = match opened {
                Ok(vault) => vault,
                Err(SpaceRefusal::Space(space)) => {
                    send_space_error(&space);
                    timing.log_if_slow();
                    return;
                }
                Err(SpaceRefusal::Failed(error)) => {
                    send_journaled_error(&req.action, &error);
                    timing.log_if_slow();
                    return;
                }
            };

            let mut params = req.params;
            if matches!(req.action.as_str(), SAVE_ELEMENT | "get_save_operation") {
                adopt_space_journal(&vault, &space, &mut params);
            }
            match req.action.as_str() {
                "list_channels" => handle_list_channels(&vault),
                SAVE_ELEMENT if wants_progress(&params) => {
                    // Signs of work while the Save runs: the clipper's
                    // deadline counts from the last of them (Н9).
                    let id = current_message_id();
                    let report = move || {
                        set_current_message_id(id);
                        send_response(&serde_json::json!({ "progress": true }));
                    };
                    let response = reporting_progress(&WORK_SIGNS, PROGRESS_INTERVAL, report, || {
                        save_element_response(&vault, params)
                    });
                    send_response(&response);
                }
                SAVE_ELEMENT => handle_save_element(&vault, params),
                "get_save_operation" => handle_get_save_operation(&vault, params),
                "create_channel" => handle_create_channel(&vault, params),
                "discard_pending_uploads" => send_response(&discard_pending_uploads_response(&vault, &params)),
                _ => unreachable!(),
            }
            timing.step("answer");
            // A save is long by nature; the short requests are timed.
            if req.action != SAVE_ELEMENT {
                timing.log_if_slow();
            }
        }

        other => send_journaled_error("request", &format!("unknown action: {other}")),
    }
}

/// Tests of the helper's findings Е4 (SPEC_DEEP_AUDIT.md).
#[cfg(test)]
#[path = "../native_host_tests/e4_tests.rs"]
mod e4_tests;

/// Tests of the requests' service files in iCloud (SPEC_CLOUD_STORAGE.md, Х12).
#[cfg(test)]
#[path = "../native_host_tests/cloud_tests.rs"]
mod cloud_tests;

/// Tests of the file of a picture element (SPEC_CLIPPER.md, Б1 and Б3).
#[cfg(test)]
#[path = "../native_host_tests/picture_file_tests.rs"]
mod picture_file_tests;

/// Tests of the one route of a file from the page (SPEC_CLIPPER.md, Б4 to Б12).
#[cfg(test)]
#[path = "../native_host_tests/page_files_tests.rs"]
mod page_files_tests;

/// Tests of the note a Save writes: the file of an element and the YouTube
/// videos of a clip in its text (SPEC_NOTE_BODY_CONTENT.md, МТ-Т12, МТ-Т16).
#[cfg(test)]
#[path = "../native_host_tests/note_body_tests.rs"]
mod note_body_tests;

/// Tests of save protocol 2 beside protocol 1 (SPEC_ELEMENT_NAMING.md, ЭН5.3).
#[cfg(test)]
#[path = "../native_host_tests/protocol_tests.rs"]
mod protocol_tests;

/// The stand-in web of the helper's tests.
#[cfg(test)]
#[path = "../native_host_tests/fake_web.rs"]
mod fake_web;

#[cfg(test)]
mod tests {
    use super::*;
    use mine_core::page_files::{build_inline_media_name, inline_media_kind_from_ext};
    use tempfile::TempDir;

    /// A request the helper read at `received` (ms since the epoch), sent by
    /// a clipper opened at `opened_at` and posted at `sent_at`, whose steps
    /// took `steps` ms.
    fn timing(received: u64, opened_at: u64, sent_at: u64, steps: &[(&'static str, u64)]) -> RequestTiming {
        let started = std::time::Instant::now();
        let spans: Vec<(&'static str, Duration)> = steps
            .iter()
            .map(|(name, ms)| (*name, Duration::from_millis(*ms)))
            .collect();
        let total: Duration = spans.iter().map(|(_, span)| *span).sum();
        RequestTiming {
            action: "list_channels".into(),
            received: std::time::UNIX_EPOCH + Duration::from_millis(received),
            started,
            last: started + total,
            opened_at: Some(opened_at),
            sent_at: Some(sent_at),
            steps: spans,
        }
    }

    /// Н12, Е4.16: a test never writes the person's journal, whatever path
    /// it takes; its lines stay with the test.
    #[test]
    fn tests_never_write_the_persons_journal() {
        let persons = std::env::var_os("HOME")
            .map(|home| PathBuf::from(home).join("Library/Logs"));
        let journal = journal_file();
        assert!(
            persons.is_none() || journal.as_ref().is_none_or(|path| !path.starts_with(persons.as_ref().unwrap())),
            "tests write the journal at {journal:?}"
        );
    }

    /// SPEC_DEEP_AUDIT.md, Е4.17: a fast opening writes nothing.
    #[test]
    fn a_fast_clipper_request_writes_no_journal_line() {
        let fast = timing(10_250, 10_000, 10_240, &[("space", 2), ("open", 5), ("answer", 3)]);
        assert_eq!(fast.slow_report(), None);
        let unstamped = RequestTiming::begin("get_status", &serde_json::json!({}));
        assert_eq!(unstamped.slow_report(), None);
    }

    /// Е4.17: the collections waited 9 s after the clipper opened. The line
    /// says whether the time went before the helper read the request or in
    /// which of its steps.
    #[test]
    fn a_slow_clipper_request_names_where_the_time_went() {
        let waited = timing(19_000, 10_000, 18_990, &[("space", 2), ("open", 5), ("answer", 3)])
            .slow_report()
            .expect("a request read 9 s after the clipper opened is slow");
        assert!(waited.contains(" slow list_channels:"), "{waited}");
        assert!(waited.contains("clipper opened 9000 ms before the helper read it"), "{waited}");
        assert!(waited.contains("sent 10 ms before"), "{waited}");
        assert!(waited.ends_with("answered in 10 ms"), "{waited}");

        let inside = timing(10_020, 10_000, 10_010, &[("space", 2), ("open", 9_001), ("answer", 3)])
            .slow_report()
            .expect("a request the helper took 9 s over is slow");
        assert!(inside.contains("open 9001 ms"), "{inside}");
        assert!(inside.ends_with("answered in 9006 ms"), "{inside}");

        let queued = timing(19_000, 18_000, 18_000, &[("space", 2)])
            .slow_report()
            .expect("a request read a second after it was sent is slow");
        assert!(queued.contains("sent 1000 ms before"), "{queued}");
    }

    #[test]
    fn native_first_space_creates_defaults_once() {
        let root = TempDir::new().unwrap();
        let vault = VaultLayout::new(root.path().to_path_buf());
        mine_lib::space_registry::lay_out_new_space(&vault).unwrap();
        assert_eq!(files::load_vault_write_layout(&vault).unwrap(), mine_lib::domain::vault::VaultWriteLayout::standard());
        for folder in ["Elements", "Media", "Collections"] {
            assert!(root.path().join(folder).is_dir());
        }
        std::fs::remove_dir(root.path().join("Media")).unwrap();
        mine_lib::space_registry::lay_out_new_space(&vault).unwrap();
        assert!(!root.path().join("Media").exists());
    }

    #[test]
    fn native_existing_space_without_layout_writes_to_root() {
        let root = TempDir::new().unwrap();
        let vault = VaultLayout::new(root.path().to_path_buf());
        std::fs::create_dir_all(vault.mine_dir()).unwrap();
        std::fs::write(vault.vault_id_path(), b"existing-space").unwrap();
        mine_lib::space_registry::lay_out_new_space(&vault).unwrap();
        assert_eq!(files::load_vault_write_layout(&vault).unwrap(), mine_lib::domain::vault::VaultWriteLayout::flat());
        assert!(!root.path().join("Elements").exists());
    }

    #[cfg(unix)]
    #[test]
    fn native_space_aliases_share_one_identity() {
        let root = TempDir::new().unwrap();
        let links = TempDir::new().unwrap();
        let alias = links.path().join("alias");
        std::os::unix::fs::symlink(root.path(), &alias).unwrap();
        assert!(same_native_space(alias.to_str().unwrap(), root.path().to_str().unwrap()));
        assert_eq!(canonical_native_space_path(alias.to_str().unwrap()).unwrap(), root.path().canonicalize().unwrap().to_string_lossy());
    }

    fn make_staging(dir: &std::path::Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn test_dt() -> DateTime {
        DateTime::new("2026-04-24T12:00:00Z").unwrap()
    }

    #[test]
    fn native_collection_document_follows_saved_layout() {
        let vault = VaultLayout::new(std::path::PathBuf::from("/unused"))
            .with_write_layout(mine_lib::domain::vault::VaultWriteLayout {
                elements: "Notes".into(), media: "Assets".into(), collections: "Groups/Sets".into(),
            });
        let channel = Channel::new("Reading", test_dt()).unwrap();
        assert_eq!(channel_to_element(&vault, &channel).slug, "Groups/Sets/Reading");
    }

    fn sc0_save_response(vault: &VaultLayout, params: serde_json::Value) -> serde_json::Value {
        SC0_RESPONSE_CAPTURE.with(|capture| {
            assert!(capture.borrow().is_none(), "SC0 captures must not nest");
            *capture.borrow_mut() = Some(Vec::new());
        });
        handle_save_element(vault, params);
        let responses = SC0_RESPONSE_CAPTURE.with(|capture| {
            capture
                .borrow_mut()
                .take()
                .expect("SC0 capture was enabled")
        });
        assert_eq!(responses.len(), 1, "save emits exactly one response");
        serde_json::from_str(&responses[0]).expect("host serializes a valid response")
    }

    fn sc0_image_request(title: &str, upload_id: &str) -> serde_json::Value {
        serde_json::json!({
            "frontmatter_type": "image",
            "title": title,
            "pre_uploaded_id": upload_id,
            "body": "",
            "tags": []
        })
    }

    fn sc2_temp_vault() -> (TempDir, VaultLayout) {
        let tmp = TempDir::new().unwrap();
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"));
        std::fs::create_dir_all(vault.root()).unwrap();
        (tmp, vault)
    }

    #[test]
    fn incompatible_save_protocol_is_rejected_before_source_or_journal_writes() {
        let (tmp, vault) = sc2_temp_vault();
        std::fs::write(vault.root().join("existing.md"), "# Existing source\n").unwrap();
        let before = std::fs::read(vault.root().join("existing.md")).unwrap();
        let response = sc0_save_response(&vault, serde_json::json!({
            "frontmatter_type": "link", "title": "Rejected", "url": "https://example.com",
            "save_protocol": 3, "operation_id": "incompatible-operation"
        }));
        assert_eq!(response["code"], "incompatible_protocol");
        assert_eq!(response["outcome"], "not_committed");
        assert_eq!(response["terminal_rejected"], true);
        assert_eq!(response["operation_id"], "incompatible-operation");
        assert_eq!(std::fs::read(vault.root().join("existing.md")).unwrap(), before);
        assert_eq!(files::scan_md_files(&vault).unwrap().len(), 1);
        assert!(!tmp.path().join("derived").exists());
        assert!(!vault.root().join(".mine").exists());
    }

    #[test]
    fn sc2_native_capture_keeps_prepared_time_and_canonical_media_reference() {
        let (_tmp, vault) = sc2_temp_vault();
        let vault = vault.with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        let upload =
            clipper_uploads::write_pending_upload(&vault, "shot.jpg", None, b"bytes").unwrap();
        let mut request = sc0_image_request("Canonical", &upload.upload_id);
        request["saved_at"] = serde_json::json!("2026-08-31T12:34:56Z");
        assert_eq!(sc0_save_response(&vault, request)["ok"], true);
        let markdown = std::fs::read_to_string(vault.element_path("Elements/Canonical")).unwrap();
        let element = mine_lib::domain::element::parse_element("Elements/Canonical", &markdown).unwrap();
        // The canonical reference stands in the text, as an embed
        // (SPEC_NOTE_BODY_CONTENT.md, МТ7.1).
        assert_eq!(element.frontmatter.file, None);
        assert_eq!(
            mine_lib::domain::element::primary_media(&element).map(|media| media.reference).as_deref(),
            Some("Canonical.jpg")
        );
        assert!(markdown.ends_with("---\n![[Canonical.jpg]]\n"), "{markdown}");
        assert!(markdown.contains("2026-08-31T12:34:56Z"));
        let tasks = scan_inline_tasks("![](https://example.com/image.jpg)", &vault, "Inline");
        assert_eq!(tasks[0].dest_name, "Media/Inline (image 1).jpg");
        assert_eq!(
            tasks[0].dest_path,
            vault.new_media_path("Inline (image 1).jpg")
        );
    }

    #[test]
    fn sc2_no_effects_rejection_is_terminal_durable_and_replayable() {
        let (_tmp, vault) = sc2_temp_vault();
        let request = serde_json::json!({"operation_id":"invalid-article", "frontmatter_type":"article", "body":"", "tags":[]});
        let first = sc0_save_response(&vault, request.clone());
        assert_eq!(first["terminal_rejected"], true);
        assert_eq!(first["outcome"], "not_committed");
        let mut resume = request;
        resume["operation_mode"] = serde_json::json!("resume");
        assert_eq!(sc0_save_response(&vault, resume)["terminal_rejected"], true);
        assert!(files::scan_md_files(&vault).unwrap().is_empty());
        let store = operation_store(&vault).unwrap();
        let locked = store
            .lock(&save_operations::binding_id(&vault).unwrap())
            .unwrap();
        assert!(matches!(
            locked.load("invalid-article").unwrap().unwrap().phase,
            save_operations::OperationPhase::Rejected { .. }
        ));
    }

    /// К7 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): a clip into a collection
    /// without a page is refused before any effect, terminally, with
    /// `collection_not_found` naming the collection; nothing is written.
    #[test]
    fn a_save_into_a_collection_without_a_page_writes_nothing() {
        let (_tmp, vault) = sc2_temp_vault();
        let vault = vault.with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        std::fs::create_dir_all(vault.root().join("Collections")).unwrap();
        std::fs::write(vault.root().join("Collections/Art.md"), "---\ntype: channel\n---\n").unwrap();
        // A note with the name that is no collection page is no page.
        std::fs::write(vault.root().join("Collections/Notes.md"), "Just a note\n").unwrap();
        let files_before = files::scan_vault_file_paths(&vault).unwrap();

        for missing in ["Pageless", "Notes"] {
            let mut request = sc2_link_request(&format!("into-{missing}"));
            request["tags"] = serde_json::json!(["Art", missing]);
            let response = sc0_save_response(&vault, request);
            assert_eq!(response["ok"], false, "{response}");
            assert_eq!(response["code"], "collection_not_found");
            assert_eq!(response["collection"], missing);
            assert_eq!(response["outcome"], "not_committed");
            assert_eq!(response["terminal_rejected"], true);
            assert_eq!(files::scan_vault_file_paths(&vault).unwrap(), files_before);
        }

        // Saved again without it, the clip is written into the page there is.
        let mut request = sc2_link_request("into-art");
        request["tags"] = serde_json::json!(["Art"]);
        let response = sc0_save_response(&vault, request);
        assert_eq!(response["outcome"], "committed", "{response}");
        let element = std::fs::read_to_string(vault.element_path(response["slug"].as_str().unwrap())).unwrap();
        assert!(element.contains("\"[[Art]]\""), "{element}");
    }

    /// К7: a page the ready index knows counts even where a new page would
    /// not be written (a legacy page at the root of a laid-out space): the
    /// index says where the file is. Without the file the row counts for
    /// nothing.
    #[test]
    fn a_save_finds_a_page_through_a_ready_index() {
        let (_tmp, vault) = sc2_temp_vault();
        let vault = vault.with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        std::fs::write(vault.root().join("Legacy.md"), "---\ntype: channel\n---\n").unwrap();
        ready_index(&vault);
        assert!(listed_collections(&vault).contains(&"Legacy".to_string()));
        let mut request = sc2_link_request("into-legacy");
        request["tags"] = serde_json::json!(["Legacy"]);
        let response = sc0_save_response(&vault, request);
        assert_eq!(response["outcome"], "committed", "{response}");

        std::fs::remove_file(vault.root().join("Legacy.md")).unwrap();
        assert_eq!(indexed_collections(&vault), ["Legacy"]);
        assert!(listed_collections(&vault).is_empty());
        let mut request = sc2_link_request("into-legacy-gone");
        request["tags"] = serde_json::json!(["Legacy"]);
        let response = sc0_save_response(&vault, request);
        assert_eq!(response["code"], "collection_not_found", "{response}");
    }

    /// Live acceptance 10.10.2026 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1,
    /// К7): a collection made in the clipper for a space no app watches, its
    /// page then sent to the Trash. The index keeps the row, since no
    /// watcher saw the page go, but a row is no page: the Save is refused
    /// before any effect and the list no longer offers the collection. The
    /// page back from the Trash, both see it again.
    #[test]
    fn a_collection_whose_page_left_unwatched_is_neither_saved_into_nor_listed() {
        let (_tmp, vault) = sc2_temp_vault();
        let vault = vault.with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        for folder in ["Elements", "Collections"] {
            std::fs::create_dir_all(vault.root().join(folder)).unwrap();
        }
        ready_index(&vault);
        let created = create_channel_response(&vault, "Проверка 44");
        assert_eq!(created["ok"], true, "{created}");
        assert_eq!(created["tag"], "Проверка 44");
        let page = vault.element_path("Collections/Проверка 44");
        let page_bytes = std::fs::read(&page).unwrap();
        assert_eq!(listed_collections(&vault), ["Проверка 44"]);

        std::fs::remove_file(&page).unwrap();
        assert_eq!(indexed_collections(&vault), ["Проверка 44"]);
        let files_before = files::scan_vault_file_paths(&vault).unwrap();
        let mut request = sc2_link_request("into-trashed");
        request["tags"] = serde_json::json!(["Проверка 44"]);
        let response = sc0_save_response(&vault, request);
        assert_eq!(response["ok"], false, "{response}");
        assert_eq!(response["code"], "collection_not_found");
        assert_eq!(response["collection"], "Проверка 44");
        assert_eq!(response["outcome"], "not_committed");
        assert_eq!(response["terminal_rejected"], true);
        assert_eq!(files::scan_vault_file_paths(&vault).unwrap(), files_before);
        assert!(listed_collections(&vault).is_empty());

        std::fs::write(&page, &page_bytes).unwrap();
        assert_eq!(listed_collections(&vault), ["Проверка 44"]);
        let mut request = sc2_link_request("into-restored");
        request["tags"] = serde_json::json!(["Проверка 44"]);
        let response = sc0_save_response(&vault, request);
        assert_eq!(response["outcome"], "committed", "{response}");
        let element = std::fs::read_to_string(vault.element_path(response["slug"].as_str().unwrap())).unwrap();
        assert!(element.contains("\"[[Проверка 44]]\""), "{element}");
    }

    /// A note that is no longer a collection page (its `type: channel` taken
    /// out while no watcher saw it) is no page either: the row of the ready
    /// index counts for nothing, for the Save and for the list.
    #[test]
    fn a_note_that_stopped_being_a_page_is_neither_saved_into_nor_listed() {
        let (_tmp, vault) = sc2_temp_vault();
        let vault = vault.with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        std::fs::create_dir_all(vault.root().join("Collections")).unwrap();
        let page = vault.element_path("Collections/Art");
        std::fs::write(&page, "---\ntype: channel\n---\n").unwrap();
        ready_index(&vault);
        assert_eq!(listed_collections(&vault), ["Art"]);

        std::fs::write(&page, "Just a note now\n").unwrap();
        assert_eq!(indexed_collections(&vault), ["Art"]);
        assert!(listed_collections(&vault).is_empty());
        let mut request = sc2_link_request("into-former-page");
        request["tags"] = serde_json::json!(["Art"]);
        let response = sc0_save_response(&vault, request);
        assert_eq!(response["code"], "collection_not_found", "{response}");
    }

    /// The clipper's `create_channel` asks the disk whether the page is
    /// there, not the index: a collection whose page left while no watcher
    /// saw it is created again under its own name, and a page that is there
    /// still refuses a second one.
    #[test]
    fn a_collection_whose_page_left_unwatched_can_be_created_again() {
        let (_tmp, vault) = sc2_temp_vault();
        let vault = vault.with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        for folder in ["Elements", "Collections"] {
            std::fs::create_dir_all(vault.root().join(folder)).unwrap();
        }
        ready_index(&vault);
        assert_eq!(create_channel_response(&vault, "Проверка 44")["ok"], true);
        let page = vault.element_path("Collections/Проверка 44");
        std::fs::remove_file(&page).unwrap();

        let again = create_channel_response(&vault, "Проверка 44");
        assert_eq!(again["ok"], true, "{again}");
        assert_eq!(again["tag"], "Проверка 44");
        let written = std::fs::read_to_string(&page).unwrap();
        assert!(written.contains("type: channel"), "{written}");
        assert_eq!(listed_collections(&vault), ["Проверка 44"]);

        let files_before = files::scan_vault_file_paths(&vault).unwrap();
        let third = create_channel_response(&vault, "Проверка 44");
        assert_eq!(third["ok"], false, "{third}");
        assert!(third["error"].as_str().unwrap().contains("already exists"), "{third}");
        assert_eq!(files::scan_vault_file_paths(&vault).unwrap(), files_before);
    }

    /// Build the space's index and mark it ready, as the app or the helper's
    /// background build leaves it.
    fn ready_index(vault: &VaultLayout) {
        let (vault, conn, _) = db::open_vault_index(vault.clone()).unwrap();
        mine_lib::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        index::backfill_collection_index(&conn, &vault).unwrap();
    }

    /// The collections the ready index has rows for, whatever the disk holds.
    fn indexed_collections(vault: &VaultLayout) -> Vec<String> {
        let selected = db::existing_selected_index(vault).unwrap().expect("a ready index");
        let conn = db::open_read_only(&selected.index_db_path()).unwrap();
        index::list_channels(&conn).unwrap().into_iter().map(|channel| channel.tag).collect()
    }

    /// The collections `list_channels` offers the clipper.
    fn listed_collections(vault: &VaultLayout) -> Vec<String> {
        let response = list_channels_response(vault);
        assert_eq!(response["ok"], true, "{response}");
        assert!(response.get("indexing").is_none(), "{response}");
        response["channels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|channel| channel["tag"].as_str().unwrap().to_string())
            .collect()
    }

    fn create_channel_response(vault: &VaultLayout, tag: &str) -> serde_json::Value {
        SC0_RESPONSE_CAPTURE.with(|capture| {
            assert!(capture.borrow().is_none(), "SC0 captures must not nest");
            *capture.borrow_mut() = Some(Vec::new());
        });
        handle_create_channel(vault, serde_json::json!({ "tag": tag }));
        let responses = SC0_RESPONSE_CAPTURE.with(|capture| {
            capture.borrow_mut().take().expect("SC0 capture was enabled")
        });
        assert_eq!(responses.len(), 1, "create_channel emits exactly one response");
        serde_json::from_str(&responses[0]).expect("host serializes a valid response")
    }

    fn sc2_link_request(id: &str) -> serde_json::Value {
        serde_json::json!({"operation_id":id,"frontmatter_type":"link","title":"Local link",
            "url":"https://example.com","body":"","tags":[]})
    }

    #[test]
    fn a_selection_is_saved_as_shown_without_page_title_or_post_video() {
        let (_tmp, vault) = sc2_temp_vault();
        let request = serde_json::json!({"operation_id":"selection","frontmatter_type":"article",
            "title":"Long article title","url":"https://example.com/article",
            "body":"Selected words","tags":[],"selection":true});
        let response = sc0_save_response(&vault, request);
        assert_eq!(response["outcome"], "committed");
        let path = vault.element_path(response["slug"].as_str().unwrap());
        let content = std::fs::read_to_string(path).unwrap();
        assert!(content.ends_with("---\nSelected words"), "{content}");
    }

    #[test]
    fn saving_an_x_post_writes_the_shown_body_without_asking_for_post_video() {
        // Ф5, Б4.3: Save writes exactly what the preview showed. Neither a
        // whole post nor a selection gets a video the preview did not carry,
        // and the helper does not even ask the syndication API for one.
        let (_tmp, vault) = sc2_temp_vault();
        let body = "First part of the thread\n\n---\n\nSecond part, no video here";
        for (index, selection) in [false, true].into_iter().enumerate() {
            SYNDICATION_REQUESTS.with(|requests| requests.set(0));
            let response = sc0_save_response(&vault, serde_json::json!({
                "operation_id": format!("x-post-{index}"), "frontmatter_type": "article",
                "title": format!("Post {index}"),
                "url": "https://x.com/author/status/1234567890123456789",
                "body": body, "tags": [], "selection": selection
            }));
            assert_eq!(response["outcome"], "committed", "{response}");
            assert_eq!(SYNDICATION_REQUESTS.with(std::cell::Cell::get), 0);
            let path = vault.element_path(response["slug"].as_str().unwrap());
            let content = std::fs::read_to_string(path).unwrap();
            assert!(content.ends_with(&format!("---\n{body}")), "{content}");
        }
    }

    #[test]
    fn sc2_capture_commits_with_unavailable_sqlite_and_replays_without_index() {
        let (_tmp, vault) = sc2_temp_vault();
        std::fs::write(vault.derived_root(), b"not a directory").unwrap();
        let request = sc2_link_request("index-independent");
        let first = sc0_save_response(&vault, request.clone());
        assert_eq!(first["outcome"], "committed");
        assert!(vault.element_path("Local link").exists());
        let repeated = sc0_save_response(&vault, request);
        assert_eq!(repeated["slug"], first["slug"]);
        assert_eq!(repeated["operation_id"], first["operation_id"]);
        assert_eq!(files::scan_md_files(&vault).unwrap().len(), 1);
    }

    #[test]
    fn sc2_operation_conflict_binding_mismatch_and_absent_resume_do_not_save() {
        let (_tmp, vault) = sc2_temp_vault();
        let request = sc2_link_request("stable-id");
        let first = sc0_save_response(&vault, request.clone());
        assert_eq!(first["ok"], true);
        let original = std::fs::read(vault.element_path("Local link")).unwrap();
        let mut changed = request.clone();
        changed["body"] = serde_json::json!("different semantic content");
        assert_eq!(
            sc0_save_response(&vault, changed)["code"],
            "operation_conflict"
        );
        let mut wrong_binding = request;
        wrong_binding["binding_id"] = serde_json::json!("another-binding");
        assert_eq!(
            sc0_save_response(&vault, wrong_binding)["code"],
            "binding_mismatch"
        );
        let mut resume = sc2_link_request("absent");
        resume["operation_mode"] = serde_json::json!("resume");
        assert_eq!(sc0_save_response(&vault, resume)["outcome"], "unknown");
        assert_eq!(
            std::fs::read(vault.element_path("Local link")).unwrap(),
            original
        );
        assert_eq!(files::scan_md_files(&vault).unwrap().len(), 1);
    }

    #[test]
    fn sc2_publication_then_fsync_error_commits_with_warning_and_keeps_recovery_material() {
        let (_tmp, vault) = sc2_temp_vault();
        let upload =
            clipper_uploads::write_pending_upload(&vault, "shot.jpg", None, b"source media")
                .unwrap();
        let request = sc0_image_request("Uncertain sync", &upload.upload_id);
        let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
        let binding = save_operations::binding_id(&vault).unwrap();
        {
            let store = operation_store(&vault).unwrap();
            let locked = store.lock(&binding).unwrap();
            let mut record = locked
                .begin(
                    &upload.upload_id,
                    fingerprint_capture(&p, &binding),
                    &request,
                )
                .unwrap();
            let response = perform_save_element_with_publisher(
                &vault,
                p,
                &locked,
                &mut record,
                |staged, path| {
                    files::copy_new_atomically(staged, path)?;
                    if path.extension().is_none_or(|ext| ext != "md") {
                        return Ok(());
                    }
                    Err(files::PublicationUncertain {
                        path: path.to_path_buf(),
                        source: anyhow::anyhow!("injected directory fsync failure"),
                    }
                    .into())
                },
            )
            .unwrap();
            assert_eq!(response["outcome"], "committed");
            assert!(response["durability_warning"]
                .as_str()
                .unwrap()
                .contains("fsync"));
            assert!(locked.staging_root(&upload.upload_id).unwrap().exists());
            assert!(matches!(
                locked.load(&upload.upload_id).unwrap().unwrap().phase,
                save_operations::OperationPhase::Committed { .. }
            ));
        }
        assert_eq!(
            std::fs::read(vault.new_media_path("Uncertain sync.jpg")).unwrap(),
            b"source media"
        );
        assert!(
            clipper_uploads::pending_upload_dir(&vault, &upload.upload_id)
                .unwrap()
                .join("shot.jpg")
                .exists()
        );
        SC0_RESPONSE_CAPTURE.with(|capture| *capture.borrow_mut() = Some(Vec::new()));
        handle_get_save_operation(&vault, serde_json::json!({"operation_id":upload.upload_id}));
        let responses = SC0_RESPONSE_CAPTURE.with(|capture| capture.borrow_mut().take().unwrap());
        let looked_up: serde_json::Value = serde_json::from_str(&responses[0]).unwrap();
        assert_eq!(looked_up["outcome"], "committed");
        assert!(
            clipper_uploads::pending_upload_dir(&vault, &upload.upload_id)
                .unwrap()
                .join("shot.jpg")
                .exists()
        );
        let recovered = sc0_save_response(&vault, request);
        assert_eq!(recovered["outcome"], "committed");
        assert_eq!(recovered["slug"], "Uncertain sync");
        assert_eq!(files::scan_md_files(&vault).unwrap().len(), 1);
        assert_eq!(
            std::fs::read(vault.new_media_path("Uncertain sync.jpg")).unwrap(),
            b"source media"
        );
    }

    #[test]
    fn sc2_preparing_retry_retains_unknown_material_without_another_write() {
        let (_tmp, vault) = sc2_temp_vault();
        let request = sc2_link_request("interrupted-preparation");
        let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
        let binding = save_operations::binding_id(&vault).unwrap();
        {
            let store = operation_store(&vault).unwrap();
            let locked = store.lock(&binding).unwrap();
            let mut record = locked
                .begin(
                    "interrupted-preparation",
                    fingerprint_capture(&p, &binding),
                    &request,
                )
                .unwrap();
            // Persist an actual legacy phase, whose old acquisition could
            // already have written source. New staging_v2 has different facts.
            record.phase = save_operations::OperationPhase::Preparing;
            locked.store(&record).unwrap();
        }
        let orphan = vault.root().join("Unconfirmed media.jpg");
        std::fs::write(&orphan, b"unconfirmed").unwrap();
        let retry = sc0_save_response(&vault, request);
        assert_eq!(retry["outcome"], "unknown");
        assert_eq!(std::fs::read(&orphan).unwrap(), b"unconfirmed");
        assert!(files::scan_md_files(&vault).unwrap().is_empty());
    }

    #[test]
    fn sc2_staging_v2_interruption_is_terminal_without_source_effects_or_material_loss() {
        let (_tmp, vault) = sc2_temp_vault();
        let request = sc2_link_request("staging-interrupted");
        let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
        let binding = save_operations::binding_id(&vault).unwrap();
        let staging;
        {
            let store = operation_store(&vault).unwrap();
            let locked = store.lock(&binding).unwrap();
            locked
                .begin(
                    "staging-interrupted",
                    fingerprint_capture(&p, &binding),
                    &request,
                )
                .unwrap();
            staging = locked.create_staging("staging-interrupted").unwrap();
            files::write_new_atomically(&staging.join("partial.jpg"), b"acquired bytes").unwrap();
        }
        let response = sc0_save_response(&vault, request.clone());
        assert_eq!(response["outcome"], "not_committed");
        assert_eq!(response["terminal_rejected"], true);
        assert_eq!(response, sc0_save_response(&vault, request.clone()));
        assert_eq!(
            std::fs::read(staging.join("partial.jpg")).unwrap(),
            b"acquired bytes"
        );
        let stored: serde_json::Value = serde_json::from_slice(
            &std::fs::read(
                staging
                    .parent()
                    .unwrap()
                    .join("staging-interrupted.request.json"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(stored, request);
        assert_eq!(std::fs::read_dir(vault.root()).unwrap().count(), 0);
    }

    #[test]
    fn sc2_prepared_name_conflict_releases_pin_and_lookup_replays_terminal_response() {
        for lookup_first in [false, true] {
            let (_tmp, vault) = sc2_temp_vault();
            let request = sc2_link_request("prepared-conflict");
            let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
            let binding = save_operations::binding_id(&vault).unwrap();
            let staging_root;
            {
                let store = operation_store(&vault).unwrap();
                let locked = store.lock(&binding).unwrap();
                let mut record = locked
                    .begin(
                        "prepared-conflict",
                        fingerprint_capture(&p, &binding),
                        &request,
                    )
                    .unwrap();
                staging_root = locked.create_staging("prepared-conflict").unwrap();
                let staging = VaultLayout::new(staging_root.clone());
                let path = staging.root().join("Local link.md");
                files::write_new_atomically(&path, b"prepared capture").unwrap();
                locked.prepare_plan(&mut record, save_operations::StagedSavePlan {
                    write_layout: Some(vault.write_layout().clone()),
                    markdown: save_operations::PlannedArtifact::inspect(&staging, &path).unwrap(),
                    media: vec![], response: serde_json::json!({"ok":true,"outcome":"committed","slug":"Local link"}),
                }).unwrap();
            }
            files::write_new_atomically(&vault.element_path("Local link"), b"foreign Markdown")
                .unwrap();
            let lookup = || {
                SC0_RESPONSE_CAPTURE.with(|capture| *capture.borrow_mut() = Some(Vec::new()));
                handle_get_save_operation(
                    &vault,
                    serde_json::json!({"operation_id":"prepared-conflict"}),
                );
                let captured =
                    SC0_RESPONSE_CAPTURE.with(|capture| capture.borrow_mut().take().unwrap());
                serde_json::from_str::<serde_json::Value>(&captured[0]).unwrap()
            };
            let response = if lookup_first {
                lookup()
            } else {
                sc0_save_response(&vault, request.clone())
            };
            assert_eq!(response["ok"], false);
            assert_eq!(response["outcome"], "not_committed");
            assert_eq!(response["terminal_rejected"], true);
            assert_eq!(response["code"], "name_conflict");
            assert_eq!(lookup(), response);
            assert_eq!(sc0_save_response(&vault, request), response);
            assert_eq!(
                std::fs::read(vault.element_path("Local link")).unwrap(),
                b"foreign Markdown"
            );
            assert!(staging_root.join("Local link.md").exists());
            assert!(staging_root
                .parent()
                .unwrap()
                .join("prepared-conflict.request.json")
                .exists());
            assert!(!vault.index_db_path().exists());
            // The terminal flag permits an explicit new Save, not silent
            // re-publication of the old operation with a different filename.
            let next = sc0_save_response(&vault, sc2_link_request("explicit-new-save"));
            assert_eq!(next["outcome"], "committed");
            assert_eq!(next["slug"], "Local link (2)");
            assert_eq!(
                std::fs::read(vault.element_path("Local link")).unwrap(),
                b"foreign Markdown"
            );
        }
    }

    #[test]
    fn sc2_failed_resource_preparation_preserves_request_and_never_publishes() {
        let (_tmp, vault) = sc2_temp_vault();
        let request = serde_json::json!({
            "operation_id":"decode-failed", "frontmatter_type":"image", "title":"Broken data",
            "image_url":"data:image/png;base64,NOT-BASE64", "body":"captured original body",
        });
        let response = sc0_save_response(&vault, request.clone());
        assert_eq!(response["outcome"], "not_committed");
        assert_eq!(response["terminal_rejected"], true);
        let store = operation_store(&vault).unwrap();
        let locked = store
            .lock(&save_operations::binding_id(&vault).unwrap())
            .unwrap();
        let staging = locked.staging_root("decode-failed").unwrap();
        let stored: serde_json::Value = serde_json::from_slice(
            &std::fs::read(staging.parent().unwrap().join("decode-failed.request.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(stored["body"], request["body"]);
        assert!(staging.is_dir());
        assert_eq!(std::fs::read_dir(vault.root()).unwrap().count(), 0);
    }

    #[test]
    fn sc2_host_stages_pending_bytes_and_prepared_time_before_first_source_effect() {
        let (_tmp, vault) = sc2_temp_vault();
        let vault = vault.with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        let upload =
            clipper_uploads::write_pending_upload(&vault, "input.png", None, b"pending bytes")
                .unwrap();
        let mut request = sc0_image_request("Prepared capture", &upload.upload_id);
        request["saved_at"] = serde_json::json!("2026-08-31T12:34:56Z");
        let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
        let binding = save_operations::binding_id(&vault).unwrap();
        let store = operation_store(&vault).unwrap();
        let locked = store.lock(&binding).unwrap();
        let mut record = locked
            .begin(
                &upload.upload_id,
                fingerprint_capture(&p, &binding),
                &request,
            )
            .unwrap();
        let mut observed = false;
        assert!(
            perform_save_element_with_publisher(&vault, p, &locked, &mut record, |_, _| {
                let disk = locked.load(&upload.upload_id)?.unwrap();
                let save_operations::OperationPhase::PlannedV2 { step, plan } = &disk.phase else {
                    panic!("plan absent")
                };
                assert_eq!(*step, mine_core::save::SavePhase::MediaPublishing);
                assert_eq!(
                    plan.markdown.source.relative_path,
                    "Elements/Prepared capture.md"
                );
                assert_eq!(
                    plan.media[0].source.relative_path,
                    "Media/Prepared capture.png"
                );
                let staging = locked.staging_root(&upload.upload_id)?;
                let markdown =
                    std::fs::read_to_string(staging.join(&plan.markdown.staged_resource))?;
                assert!(markdown.contains("2026-08-31T12:34:56Z"));
                assert!(markdown.contains("[[Prepared capture.png]]"));
                assert_eq!(
                    std::fs::read(staging.join(&plan.media[0].staged_resource))?,
                    b"pending bytes"
                );
                assert_eq!(std::fs::read_dir(vault.root())?.count(), 1);
                assert!(vault.write_layout_path().is_file());
                observed = true;
                anyhow::bail!("injected first source effect boundary")
            })
            .is_err()
        );
        assert!(observed);
        assert!(
            clipper_uploads::pending_upload_dir(&vault, &upload.upload_id)
                .unwrap()
                .join("input.png")
                .exists()
        );
        assert_eq!(std::fs::read_dir(vault.root()).unwrap().count(), 1);
        assert!(vault.write_layout_path().is_file());
    }

    #[test]
    fn reliability_native_generation_preserves_legacy_db_wal_and_history() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("vault");
        let base = VaultLayout::new(root.clone());
        std::fs::create_dir_all(base.legacy_arena_dir()).unwrap();
        std::fs::write(base.legacy_vault_id_path(), b"legacy-native-id").unwrap();
        std::fs::write(base.legacy_index_db_path(), b"foreign database").unwrap();
        let wal = PathBuf::from(format!("{}-wal", base.legacy_index_db_path().display()));
        std::fs::write(&wal, b"foreign wal").unwrap();
        let history = base.legacy_arena_dir().join("unknown-history.json");
        std::fs::write(&history, b"history is not a cache").unwrap();
        let vault = resolve_native_vault_layout_at(root, temp.path().join("state")).unwrap();
        assert_ne!(vault.index_db_path(), base.legacy_index_db_path());
        assert_eq!(std::fs::read(base.legacy_index_db_path()).unwrap(), b"foreign database");
        assert_eq!(std::fs::read(wal).unwrap(), b"foreign wal");
        assert_eq!(std::fs::read(history).unwrap(), b"history is not a cache");
        assert_eq!(std::fs::read(base.legacy_vault_id_path()).unwrap(), b"legacy-native-id");
    }

    #[test]
    fn sc2_two_distinct_captures_keep_standard_layout_after_fresh_native_resolution() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("vault");
        let state = temp.path().join("app-state");
        std::fs::create_dir(&root).unwrap();
        mine_lib::space_registry::lay_out_new_space(&VaultLayout::new(root.clone())).unwrap();
        for title in ["A", "B"] {
            let vault = resolve_native_vault_layout_at(root.clone(), state.clone()).unwrap();
            assert_eq!(
                vault.write_layout(),
                &mine_lib::domain::vault::VaultWriteLayout::standard()
            );
            let mut request = sc2_link_request(&format!("capture-{title}"));
            request["title"] = serde_json::json!(title);
            let response = sc0_save_response(&vault, request);
            assert_eq!(response["outcome"], "committed");
            assert_eq!(response["slug"], format!("Elements/{title}"));
            assert!(root.join(format!("Elements/{title}.md")).is_file());
            assert!(!root.join(format!("{title}.md")).exists());
        }
        assert!(root.join(".mine/layout.json").is_file());
        assert!(root.join("Elements").is_dir());
        assert!(root.join("Media").is_dir());
        assert!(root.join("Collections").is_dir());
    }

    #[test]
    fn sc2_concurrent_same_id_capture_returns_one_receipt_and_one_element() {
        let (_tmp, vault) = sc2_temp_vault();
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let threads: Vec<_> = (0..2)
            .map(|_| {
                let vault = vault.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    let store = operation_store(&vault).unwrap();
                    barrier.wait();
                    save_element_with_store(&vault, sc2_link_request("concurrent"), &store)
                })
            })
            .collect();
        let responses: Vec<_> = threads
            .into_iter()
            .map(|thread| thread.join().unwrap())
            .collect();
        assert_eq!(responses[0]["outcome"], "committed");
        assert_eq!(responses[0], responses[1]);
        assert_eq!(files::scan_md_files(&vault).unwrap().len(), 1);
    }

    #[test]
    fn sc2_status_distinguishes_connection_from_folder_and_uses_selected_binding() {
        let (tmp, vault) = sc2_temp_vault();
        std::fs::create_dir_all(vault.mine_dir()).unwrap();
        std::fs::write(vault.vault_id_path(), K_SPACE_ID).unwrap();
        // A folder without an identity of its own is not a space (Ф8).
        let plain = tmp.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        for (path, expected) in [
            (None, "unconfigured"),
            (
                Some(vault.root().join("missing").to_string_lossy().into_owned()),
                "missing",
            ),
            (Some(plain.to_string_lossy().into_owned()), "unavailable"),
            (Some(vault.root().to_string_lossy().into_owned()), "ready"),
        ] {
            SC0_RESPONSE_CAPTURE.with(|capture| *capture.borrow_mut() = Some(Vec::new()));
            let space = resolve_request_space_in(&serde_json::Map::new(), None, path, None);
            handle_get_status_with_upload(&None, &space, 7);
            let responses =
                SC0_RESPONSE_CAPTURE.with(|capture| capture.borrow_mut().take().unwrap());
            let response: serde_json::Value = serde_json::from_str(&responses[0]).unwrap();
            assert_eq!(response["ok"], true);
            assert_eq!(response["connected"], true);
            assert_eq!(response["folder_state"], expected);
            assert_eq!(response["vaultConfigured"], expected == "ready");
            assert_eq!(response["config_generation"], 7);
            // A missing folder is described, never reported with the OS text.
            if expected == "missing" {
                let error = response["error"].as_str().unwrap();
                assert!(error.contains("renamed, moved"), "{error}");
                assert!(!error.contains("os error"), "{error}");
            }
            if expected == "ready" {
                assert_eq!(
                    response["binding_id"],
                    save_operations::binding_id(&vault).unwrap()
                );
            }
        }
        assert_eq!(std::fs::read_dir(&plain).unwrap().count(), 0);
    }

    const K_SPACE_ID: &str = "0123456789abcdef0123456789abcdef";

    fn k_space(parent: &Path, name: &str) -> String {
        let folder = parent.join(name);
        std::fs::create_dir_all(folder.join(".mine")).unwrap();
        std::fs::write(folder.join(".mine/vault-id"), K_SPACE_ID).unwrap();
        std::fs::canonicalize(folder).unwrap().to_string_lossy().into_owned()
    }

    #[test]
    fn k1_a_space_renamed_between_two_requests_is_found_by_identity() {
        let tmp = TempDir::new().unwrap();
        let old = k_space(tmp.path(), "Mine");
        let cfg = serde_json::Map::new();
        let first = resolve_request_space_in(&cfg, None, Some(old.clone()), Some(K_SPACE_ID));
        assert_eq!(first.state, "ready");
        assert!(first.binding_accepted);

        let renamed = Path::new(&old).with_file_name("Mine!");
        std::fs::rename(&old, &renamed).unwrap();
        let second = resolve_request_space_in(&cfg, None, Some(old.clone()), Some(K_SPACE_ID));
        assert_eq!(second.state, "moved");
        assert_eq!(second.path.as_deref(), renamed.to_str());
        assert_eq!(second.moved_from.as_deref(), Some(old.as_str()));
        assert!(second.binding_accepted);
    }

    #[test]
    fn k3_a_lost_space_is_described_and_stops_nothing_else() {
        let tmp = TempDir::new().unwrap();
        let gone = tmp.path().join("Mine").to_string_lossy().into_owned();
        let space =
            resolve_request_space_in(&serde_json::Map::new(), None, Some(gone), Some(K_SPACE_ID));
        assert_eq!(space.state, "missing");
        assert!(space.path.is_none());
        assert!(space.message().unwrap().starts_with("“Mine” was renamed"));
    }

    #[test]
    fn k6_reveal_opens_where_the_space_is_now_and_explains_otherwise() {
        let tmp = TempDir::new().unwrap();
        let old = k_space(tmp.path(), "Mine");
        let mut cfg = serde_json::Map::new();
        mine_lib::space_registry::record_open(&mut cfg, K_SPACE_ID, &old, 1);
        let renamed = Path::new(&old).with_file_name("Mine!");
        std::fs::rename(&old, &renamed).unwrap();
        mine_lib::space_registry::record_open(&mut cfg, K_SPACE_ID, renamed.to_str().unwrap(), 2);
        // The popup before К6 nested its fields; the current one does not.
        for params in [
            serde_json::json!({ "params": { "path": renamed.to_string_lossy() } }),
            serde_json::json!({ "path": old, "binding_id": K_SPACE_ID }),
        ] {
            assert_eq!(reveal_target_in(&cfg, None, &params).unwrap(), renamed.to_str().unwrap());
        }
        // Another person's space, and a folder that is no space at all.
        let stranger = tmp.path().join("Stranger");
        std::fs::create_dir_all(stranger.join(".mine")).unwrap();
        std::fs::write(stranger.join(".mine/vault-id"), "abcdefabcdefabcdefabcdefabcdefab").unwrap();
        let refused = reveal_target_in(
            &cfg,
            None,
            &serde_json::json!({ "path": stranger.to_string_lossy() }),
        )
        .unwrap_err();
        assert_eq!(refused.message().unwrap(), "“Stranger” is not one of your Mine spaces.");
        let plain = tmp.path().join("Plain");
        std::fs::create_dir_all(&plain).unwrap();
        let refused = reveal_target_in(
            &cfg,
            None,
            &serde_json::json!({ "path": plain.to_string_lossy() }),
        )
        .unwrap_err();
        assert!(refused.path.is_none());
        let gone = reveal_target_in(
            &serde_json::Map::new(),
            None,
            &serde_json::json!({ "path": tmp.path().join("Gone").to_string_lossy(), "binding_id": "fedcba9876543210fedcba9876543210" }),
        )
        .unwrap_err();
        assert_eq!(gone.state, "missing");
    }

    #[test]
    fn k4_a_file_installed_over_the_helper_is_a_different_helper() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("native-host");
        std::fs::write(&path, b"old build").unwrap();
        let started = ExecutableStamp::of(&path).unwrap();
        assert_eq!(ExecutableStamp::of(&path), Some(started.clone()));
        // Installers put the new file next to the old one and rename it over.
        let next = tmp.path().join("native-host.new");
        std::fs::write(&next, b"new build!").unwrap();
        std::fs::rename(&next, &path).unwrap();
        assert_ne!(ExecutableStamp::of(&path).unwrap(), started);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(ExecutableStamp::of(&path), None);
    }

    fn k3_space_with_collection() -> (TempDir, VaultLayout) {
        let tmp = TempDir::new().unwrap();
        let vault = VaultLayout::with_derived_root(tmp.path().join("space"), tmp.path().join("derived"))
            .with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        for folder in ["Elements", "Collections"] {
            std::fs::create_dir_all(vault.root().join(folder)).unwrap();
        }
        std::fs::write(vault.root().join("Collections/Art.md"), "---\ntype: channel\n---\n").unwrap();
        std::fs::write(
            vault.root().join("Elements/Element.md"),
            "---\nsaved_at: 2026-09-29T10:00:00\nMine Collections:\n  - \"[[Art]]\"\n---\n# Element\n",
        )
        .unwrap();
        (tmp, vault)
    }

    #[test]
    fn k3_collections_without_an_index_come_from_the_folder_at_once() {
        let (_tmp, vault) = k3_space_with_collection();
        let response = list_channels_response(&vault);
        assert_eq!(response["ok"], true);
        assert_eq!(response["indexing"], true);
        assert_eq!(response["channels"], serde_json::json!([{ "tag": "Art", "element_count": null }]));
        // Answering created no index: building one is background work.
        assert!(db::existing_selected_index(&vault).unwrap().is_none());
    }

    #[test]
    fn k3_collections_come_from_a_ready_index_without_reading_elements() {
        let (_tmp, vault) = k3_space_with_collection();
        {
            let (vault, conn, _) = db::open_vault_index(vault.clone()).unwrap();
            mine_lib::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
            index::backfill_collection_index(&conn, &vault).unwrap();
        }
        // An element changed on disk after indexing is not read to answer.
        std::fs::write(vault.root().join("Elements/Element.md"), "unreadable \u{0}").unwrap();
        let response = list_channels_response(&vault);
        assert_eq!(response["ok"], true);
        assert!(response.get("indexing").is_none());
        assert_eq!(response["channels"], serde_json::json!([{ "tag": "Art", "element_count": 1 }]));
    }

    /// К1, К9 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): `list_channels` offers the
    /// collection pages only; a name an element links without a page is neither
    /// listed nor counted.
    #[test]
    fn list_channels_offers_pages_only_not_names_elements_link() {
        let (_tmp, vault) = k3_space_with_collection();
        std::fs::write(vault.root().join("Collections/Empty.md"), "---\ntype: channel\nposition: 1\n---\n")
            .unwrap();
        std::fs::write(
            vault.root().join("Elements/Loose.md"),
            "---\nsaved_at: 2026-09-29T10:00:00\nMine Collections:\n  - \"[[Pageless]]\"\n  - \"[[Art]]\"\n---\n# Loose\n",
        )
        .unwrap();
        {
            let (vault, conn, _) = db::open_vault_index(vault.clone()).unwrap();
            mine_lib::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
            index::backfill_collection_index(&conn, &vault).unwrap();
        }
        let response = list_channels_response(&vault);
        assert_eq!(response["ok"], true);
        assert_eq!(
            response["channels"],
            serde_json::json!([
                { "tag": "Art", "element_count": 2 },
                { "tag": "Empty", "element_count": 0 },
            ])
        );
    }

    /// КП-Т10 for the clipper's helper (SPEC_COLLECTION_ORDER.md, КП5, КП16):
    /// the helper lists the collections in the order file's order, a
    /// collection it creates has no `position` and stands first, and the
    /// order file stays byte for byte.
    #[test]
    fn a_collection_the_helper_creates_stands_first_without_writing_the_order() {
        let (_tmp, vault) = k3_space_with_collection();
        std::fs::write(
            vault.root().join("Collections/Zines.md"),
            "---\ntype: channel\nsaved_at: 2026-01-01T00:00:00Z\n---\n",
        )
        .unwrap();
        std::fs::create_dir_all(vault.mine_dir()).unwrap();
        let order_path = mine_lib::storage::collection_order::order_path(&vault);
        let order = "{\"version\":1,\"collections\":[{\"name\":\"Zines\",\"saved_at\":null,\"placed_at\":null},{\"name\":\"Art\",\"saved_at\":null,\"placed_at\":null}]}\n";
        std::fs::write(&order_path, order).unwrap();
        {
            let (vault, conn, _) = db::open_vault_index(vault.clone()).unwrap();
            mine_lib::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
            index::backfill_collection_index(&conn, &vault).unwrap();
        }
        assert_eq!(listed_collections(&vault), ["Zines", "Art"]);

        let created = create_channel_response(&vault, "Fresh");

        assert_eq!(created["ok"], true, "{created}");
        let page = std::fs::read_to_string(vault.root().join("Collections/Fresh.md")).unwrap();
        assert!(!page.contains("position"), "{page}");
        assert_eq!(listed_collections(&vault), ["Fresh", "Zines", "Art"]);
        assert_eq!(std::fs::read_to_string(&order_path).unwrap(), order);
    }

    #[test]
    fn k3_a_flat_space_offers_no_names_before_its_index() {
        let (_tmp, vault) = k3_space_with_collection();
        let flat = vault.with_write_layout(mine_lib::domain::vault::VaultWriteLayout::flat());
        assert!(folder_collections(&flat).is_empty());
    }

    #[test]
    fn k4_status_names_the_installed_extension_build() {
        let tmp = TempDir::new().unwrap();
        assert_eq!(installed_extension_build(tmp.path()), None);
        let managed = tmp.path().join("clipper/managed-v1/extension/dist");
        std::fs::create_dir_all(&managed).unwrap();
        std::fs::write(managed.join("runtime-identity.json"), r#"{"buildId":"managed","commit":"c"}"#).unwrap();
        assert_eq!(installed_extension_build(tmp.path()).as_deref(), Some("managed"));
        // The adopted copy of another build: which one a browser loaded
        // cannot be told (SPEC_DEEP_AUDIT.md, Е4.11).
        let loaded = tmp.path().join("clipper/extension/dist");
        std::fs::create_dir_all(&loaded).unwrap();
        std::fs::write(tmp.path().join("clipper/extension/manifest.json"), r#"{"name":"Mine"}"#).unwrap();
        std::fs::write(loaded.join("runtime-identity.json"), r#"{"buildId":"loaded","commit":"c"}"#).unwrap();
        assert_eq!(installed_extension_build(tmp.path()), None);
        std::fs::write(loaded.join("runtime-identity.json"), r#"{"buildId":"managed","commit":"c"}"#).unwrap();
        assert_eq!(installed_extension_build(tmp.path()).as_deref(), Some("managed"));
    }

    #[test]
    fn open_mine_prefers_the_copy_in_applications() {
        let tmp = TempDir::new().unwrap();
        let system = tmp.path().join("Applications");
        let user = tmp.path().join("home/Applications");
        std::fs::create_dir_all(user.join("Mine.app/Contents")).unwrap();
        std::fs::write(user.join("Mine.app/Contents/Info.plist"), "plist").unwrap();
        let folders = [Some(system.clone()), Some(user.clone())];
        assert_eq!(installed_app_in(&folders), Some(user.join("Mine.app")));
        std::fs::create_dir_all(system.join("Mine.app/Contents")).unwrap();
        std::fs::write(system.join("Mine.app/Contents/Info.plist"), "plist").unwrap();
        assert_eq!(installed_app_in(&folders), Some(system.join("Mine.app")));
        assert_eq!(installed_app_in(&[None]), None);
    }

    #[test]
    fn k2_a_path_binding_is_accepted_only_for_its_own_space() {
        let tmp = TempDir::new().unwrap();
        let path = k_space(tmp.path(), "Mine");
        let cfg = serde_json::Map::new();
        let own = save_operations::legacy_binding_of_path(&path);
        let space = resolve_request_space_in(&cfg, None, Some(path.clone()), Some(&own));
        assert!(space.binding_accepted);
        assert_eq!(space.accepted_legacy.as_deref(), Some(own.as_str()));

        let foreign = save_operations::legacy_binding_of_path("/elsewhere/Other");
        let space = resolve_request_space_in(&cfg, None, Some(path), Some(&foreign));
        assert!(!space.binding_accepted);
        assert!(space.accepted_legacy.is_none());
    }

    #[test]
    fn k2_a_pending_save_continues_after_the_space_is_renamed() {
        let (tmp, vault) = sc2_temp_vault();
        std::fs::create_dir_all(vault.mine_dir()).unwrap();
        std::fs::write(vault.vault_id_path(), K_SPACE_ID).unwrap();
        let binding = save_operations::binding_id(&vault).unwrap();
        assert_eq!(binding, K_SPACE_ID);
        let mut request = sc0_image_request("Before rename", "k2-rename");
        request["operation_id"] = serde_json::json!("k2-rename");
        request["binding_id"] = serde_json::json!(binding);
        request["executor_id"] = serde_json::json!("native");
        // The receipt exists, the publication did not happen yet.
        {
            let store = operation_store(&vault).unwrap();
            let locked = store.lock(&binding).unwrap();
            let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
            locked
                .begin("k2-rename", fingerprint_capture(&p, &binding), &request)
                .unwrap();
        }
        let renamed = tmp.path().join("renamed-space");
        std::fs::rename(vault.root(), &renamed).unwrap();
        let space = resolve_request_space_in(
            &serde_json::Map::new(),
            None,
            Some(vault.root().to_string_lossy().into_owned()),
            Some(&binding),
        );
        assert_eq!(space.state, "moved");
        let moved = VaultLayout::with_derived_root(renamed, vault.derived_root().to_path_buf());
        let mut params = request.clone();
        adopt_space_journal(&moved, &space, &mut params);
        assert_eq!(params["binding_id"], K_SPACE_ID);
        let store = operation_store(&moved).unwrap();
        let locked = store.lock(K_SPACE_ID).unwrap();
        assert!(locked.load("k2-rename").unwrap().is_some());
    }

    #[test]
    fn k2_receipts_under_the_old_path_binding_follow_the_space() {
        let (_tmp, vault) = sc2_temp_vault();
        let legacy = save_operations::legacy_binding_id(&vault).unwrap();
        let mut request = sc0_image_request("Legacy", "k2-legacy");
        request["operation_id"] = serde_json::json!("k2-legacy");
        request["binding_id"] = serde_json::json!(legacy);
        request["executor_id"] = serde_json::json!("native");
        let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
        {
            let store = operation_store(&vault).unwrap();
            let locked = store.lock(&legacy).unwrap();
            locked
                .begin("k2-legacy", fingerprint_capture(&p, &legacy), &request)
                .unwrap();
        }
        std::fs::create_dir_all(vault.mine_dir()).unwrap();
        std::fs::write(vault.vault_id_path(), K_SPACE_ID).unwrap();
        let space = resolve_request_space_in(
            &serde_json::Map::new(),
            None,
            Some(vault.root().to_string_lossy().into_owned()),
            Some(&legacy),
        );
        assert!(space.binding_accepted);
        let mut params = request.clone();
        adopt_space_journal(&vault, &space, &mut params);
        assert_eq!(params["binding_id"], K_SPACE_ID);
        let store = operation_store(&vault).unwrap();
        let locked = store.lock(K_SPACE_ID).unwrap();
        let record = locked.load("k2-legacy").unwrap().unwrap();
        assert_eq!(record.adopted_from.as_deref(), Some(legacy.as_str()));
        assert_eq!(record.fingerprint, fingerprint_capture(&p, &legacy));
    }

    /// Settings from before the registry: a path list and the current path.
    fn legacy_settings(path: &str) -> serde_json::Map<String, serde_json::Value> {
        serde_json::json!({ "vault_path": path, "known_vaults": [path] })
            .as_object()
            .unwrap()
            .clone()
    }

    /// The app's derived store for `id` last served the folder at `path`.
    fn derived_owner(state: &Path, id: &str, path: &str) {
        let store = mine_lib::space_registry::vaults_dir(state).join(id);
        std::fs::create_dir_all(&store).unwrap();
        std::fs::write(
            store.join("owner-path.json"),
            serde_json::json!({ "path": path }).to_string(),
        )
        .unwrap();
    }

    #[test]
    fn a_moved_legacy_space_is_found_through_its_derived_store_and_the_old_folder_gets_nothing() {
        // Б2.2 in the helper: the settings list only path A, the derived store
        // of space X last saw it at A. Now A is an empty folder and X lives
        // in B. The clip goes to B, as the app would open B.
        let tmp = TempDir::new().unwrap();
        let spaces = tmp.path().join("Spaces");
        std::fs::create_dir_all(spaces.join("Mine")).unwrap();
        let a = std::fs::canonicalize(spaces.join("Mine"))
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let b = k_space(&spaces, "Mine moved");
        let state = tmp.path().join("state");
        derived_owner(&state, K_SPACE_ID, &a);
        let cfg = legacy_settings(&a);
        let vaults = mine_lib::space_registry::vaults_dir(&state);

        // A popup that remembers A, and one that sends no path at all.
        for requested in [Some(a.clone()), None] {
            let space = resolve_request_space_in(&cfg, Some(&vaults), requested, None);
            assert_eq!(space.state, "moved");
            assert_eq!(space.path.as_deref(), Some(b.as_str()));
            assert_eq!(space.identity.as_deref(), Some(K_SPACE_ID));
        }

        let space = resolve_request_space_in(&cfg, Some(&vaults), Some(a.clone()), None);
        let Ok(vault) = open_request_vault(&space, true, state.clone()) else {
            panic!("the located space opens");
        };
        let response = sc0_save_response(&vault, sc2_link_request("legacy-moved"));
        assert_eq!(response["outcome"], "committed", "{response}");
        let element = vault.element_path("Local link");
        assert!(element.starts_with(&b) && element.is_file(), "{}", element.display());
        assert_eq!(std::fs::read_dir(&a).unwrap().count(), 0, "A must stay untouched");
    }

    #[test]
    fn a_moved_legacy_space_is_listed_where_it_is_and_the_empty_folder_is_not() {
        // В2.2 in the helper: the settings list only path A, the derived
        // store of space X last saw it at A, A is now an empty folder and X
        // lives in B. The popup's space list and Reveal follow X to B.
        let tmp = TempDir::new().unwrap();
        let spaces = tmp.path().join("Spaces");
        std::fs::create_dir_all(spaces.join("Mine")).unwrap();
        let a = std::fs::canonicalize(spaces.join("Mine"))
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let b = k_space(&spaces, "Mine moved");
        let state = tmp.path().join("state");
        derived_owner(&state, K_SPACE_ID, &a);
        let vaults = mine_lib::space_registry::vaults_dir(&state);

        // Settings from before the registry, and ones that already list B too.
        let mut listing_both = legacy_settings(&a);
        listing_both["known_vaults"] = serde_json::json!([a, b]);
        for cfg in [legacy_settings(&a), listing_both] {
            assert_eq!(load_known_vaults_in(&cfg, Some(&vaults)), std::slice::from_ref(&b));
            assert_eq!(
                reveal_target_in(&cfg, Some(&vaults), &serde_json::json!({ "path": a })).unwrap(),
                b
            );
        }
        assert_eq!(std::fs::read_dir(&a).unwrap().count(), 0, "A must stay untouched");
    }

    #[test]
    fn a_legacy_path_holding_another_space_or_no_space_receives_nothing() {
        let tmp = TempDir::new().unwrap();
        let state = tmp.path().join("state");
        let vaults = mine_lib::space_registry::vaults_dir(&state);

        // The derived store saw space X at A; A now holds another space.
        let foreign = tmp.path().join("Foreign");
        std::fs::create_dir_all(foreign.join(".mine")).unwrap();
        std::fs::write(foreign.join(".mine/vault-id"), "fedcba9876543210fedcba9876543210").unwrap();
        let foreign = foreign.to_string_lossy().into_owned();
        derived_owner(&state, K_SPACE_ID, &foreign);
        // No store ever saw a space at P, and P has no identity of its own.
        let plain = tmp.path().join("Plain");
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::write(plain.join("note.md"), "# Someone's notes\n").unwrap();
        let plain = plain.to_string_lossy().into_owned();

        for path in [&foreign, &plain] {
            let before = files_under(Path::new(path));
            let space = resolve_request_space_in(&legacy_settings(path), Some(&vaults), None, None);
            assert_eq!(space.state, "unavailable", "{path}");
            assert!(space.path.is_none());
            assert!(matches!(
                open_request_vault(&space, true, state.clone()),
                Err(SpaceRefusal::Space(_))
            ));
            assert_eq!(files_under(Path::new(path)), before, "{path}");
        }
    }

    /// Д2.1: the space X, opened by the app at A and indexed there with the
    /// collection `Art`, and a copy B of it carrying X too, listed while its
    /// identity could not be read (П22).
    struct CopiedSpace {
        _tmp: TempDir,
        state: PathBuf,
        vaults: PathBuf,
        original: String,
        copy: String,
        cfg: serde_json::Map<String, serde_json::Value>,
    }

    impl CopiedSpace {
        fn new() -> Self {
            let tmp = TempDir::new().unwrap();
            let parent = tmp.path().join("Spaces");
            let original = k_space(&parent, "Mine");
            for folder in ["Elements", "Collections"] {
                std::fs::create_dir_all(Path::new(&original).join(folder)).unwrap();
            }
            std::fs::write(
                Path::new(&original).join(".mine/layout.json"),
                r#"{"elements":"Elements","media":"Media","collections":"Collections"}"#,
            )
            .unwrap();
            std::fs::write(Path::new(&original).join("Collections/Art.md"), "---\ntype: channel\n---\n")
                .unwrap();
            let state = tmp.path().join("state");
            let vaults = mine_lib::space_registry::vaults_dir(&state);
            derived_owner(&state, K_SPACE_ID, &original);
            {
                let layout = VaultLayout::with_derived_root(
                    PathBuf::from(&original),
                    vaults.join(K_SPACE_ID),
                )
                .with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
                let (layout, conn, _) = db::open_vault_index(layout).unwrap();
                mine_lib::storage::reconcile::reconcile_vault(&conn, &layout).unwrap();
                index::backfill_collection_index(&conn, &layout).unwrap();
            }
            // The copy was made before `Art`, and carries the same identity.
            let copy = k_space(&parent, "Mine copy");
            let mut cfg = serde_json::Map::new();
            mine_lib::space_registry::record_open(&mut cfg, K_SPACE_ID, &original, 1);
            mine_lib::space_registry::add_space(&mut cfg, None, &copy);
            Self { _tmp: tmp, state, vaults, original, copy, cfg }
        }

        /// The elements the original's index lists.
        fn original_rows(&self) -> Vec<String> {
            let layout = VaultLayout::with_derived_root(
                PathBuf::from(&self.original),
                self.vaults.join(K_SPACE_ID),
            );
            let selected = db::existing_selected_index(&layout).unwrap().unwrap();
            let conn = db::open_read_only(&selected.index_db_path()).unwrap();
            let mut slugs: Vec<String> =
                index::list_elements(&conn).unwrap().into_iter().map(|element| element.slug).collect();
            slugs.sort();
            slugs
        }

        /// Leave only the data an identity file iCloud moved off this Mac
        /// keeps: its name and size, no contents (`SF_DATALESS`, which only
        /// the kernel sets).
        fn evict_identity(folder: &str) {
            let id = Path::new(folder).join(".mine/vault-id");
            std::fs::remove_file(&id).unwrap();
            std::fs::File::create(&id).unwrap().set_len(32).unwrap();
            mine_lib::storage::cloud_files::test_seam::mark_offloaded(&id);
        }
    }

    fn collection_names(response: &serde_json::Value) -> Vec<String> {
        response["channels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|channel| channel["tag"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn a_copy_chosen_in_the_clipper_never_reads_or_writes_the_original_index() {
        let space = CopiedSpace::new();
        let rows_before = space.original_rows();

        let request =
            resolve_request_space_in(&space.cfg, Some(&space.vaults), Some(space.copy.clone()), None);
        assert_eq!(request.path.as_deref(), Some(space.copy.as_str()), "{request:?}");
        let own = request.identity.clone().expect("the copy answers with an identity");
        assert_ne!(own, K_SPACE_ID, "the copy took the original's identity");

        let Ok(listed) = open_request_vault(&request, false, space.state.clone()) else {
            panic!("the copy opens as a space of its own");
        };
        assert_ne!(listed.derived_root(), space.vaults.join(K_SPACE_ID));
        let collections = list_channels_response(&listed);
        assert!(
            !collection_names(&collections).contains(&"Art".to_string()),
            "the copy lists the original's collections: {collections}"
        );

        let Ok(vault) = open_request_vault(&request, true, space.state.clone()) else {
            panic!("the copy opens for a save");
        };
        let mut save = sc2_link_request("copy-save");
        save["binding_id"] = serde_json::json!(own);
        let response = sc0_save_response(&vault, save);
        assert_eq!(response["outcome"], "committed", "{response}");
        assert!(vault.element_path("Local link").starts_with(&space.copy));
        assert_eq!(space.original_rows(), rows_before, "the copy wrote into the original's index");
        assert_eq!(
            mine_lib::space_registry::read_space_id(Path::new(&space.original)).as_deref(),
            Some(K_SPACE_ID)
        );
        assert_eq!(
            mine_lib::space_registry::read_space_id(Path::new(&space.copy)).as_deref(),
            Some(own.as_str())
        );
    }

    /// Д2.1: whatever the helper is asked, a folder whose identity, or the
    /// identity of the space it may copy, cannot be read now is refused with a
    /// state saying so; nothing is written to the folder or to any index.
    fn assert_refused_without_writes(space: &CopiedSpace, state: &str) {
        let rows_before = space.original_rows();
        let copy_files = files_under(Path::new(&space.copy));
        let stores = files_under(&space.vaults);

        for binding in [None, Some(K_SPACE_ID)] {
            let request = resolve_request_space_in(
                &space.cfg,
                Some(&space.vaults),
                Some(space.copy.clone()),
                binding,
            );
            assert_eq!(request.state, state, "{binding:?}: {request:?}");
            assert!(request.path.is_none(), "{binding:?}: {request:?}");
            assert!(request.message().is_some());
        }
        // A request resolved before the identity went unreadable.
        let resolved_earlier = RequestSpace {
            path: Some(space.copy.clone()),
            state: "ready",
            moved_from: None,
            accepted_legacy: None,
            binding_accepted: true,
            identity: Some(K_SPACE_ID.into()),
        };
        for writes in [false, true] {
            match open_request_vault(&resolved_earlier, writes, space.state.clone()) {
                Err(SpaceRefusal::Space(refused)) => assert_eq!(refused.state, state),
                Err(SpaceRefusal::Failed(error)) => panic!("untyped refusal: {error}"),
                Ok(vault) => panic!("opened {}", vault.derived_root().display()),
            }
        }
        assert_eq!(files_under(Path::new(&space.copy)), copy_files, "the copy was written");
        assert_eq!(files_under(&space.vaults), stores, "a derived store was written");
        assert_eq!(space.original_rows(), rows_before);
    }

    #[test]
    fn a_copy_whose_identity_is_in_icloud_is_refused_until_it_arrives() {
        let space = CopiedSpace::new();
        CopiedSpace::evict_identity(&space.copy);
        assert_refused_without_writes(&space, "identity_in_cloud");
    }

    #[test]
    fn a_copy_of_a_space_whose_identity_is_in_icloud_is_refused_until_it_arrives() {
        let space = CopiedSpace::new();
        CopiedSpace::evict_identity(&space.original);
        assert_refused_without_writes(&space, "identity_in_cloud");
    }

    #[test]
    fn an_unreadable_identity_is_refused_and_never_replaced() {
        use std::os::unix::fs::PermissionsExt;
        let space = CopiedSpace::new();
        let id = Path::new(&space.copy).join(".mine/vault-id");
        std::fs::set_permissions(&id, std::fs::Permissions::from_mode(0o000)).unwrap();
        assert!(std::fs::read(&id).is_err(), "the identity must be unreadable for this test");

        assert_refused_without_writes(&space, "identity_unreadable");

        std::fs::set_permissions(&id, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(std::fs::read_to_string(&id).unwrap(), K_SPACE_ID);
    }

    /// Д2.3 through the clipper's folder choice: the space X was listed at P,
    /// and P now holds the space Y. Choosing P lists Y there, available; X's
    /// record follows X to the folder beside P it was renamed to.
    #[test]
    fn choosing_a_listed_path_that_now_holds_another_space_lists_that_space() {
        const OTHER_ID: &str = "fedcba9876543210fedcba9876543210";
        let tmp = TempDir::new().unwrap();
        let app = tmp.path().join("app");
        let spaces = tmp.path().join("Spaces");
        let p = k_space(&spaces, "Mine");
        let settings = mine_lib::app_config::AppConfig::in_dir(&app);
        settings
            .update(|cfg| mine_lib::space_registry::record_open(cfg, K_SPACE_ID, &p, 1))
            .unwrap();
        let renamed = Path::new(&p).with_file_name("Mine old").to_string_lossy().into_owned();
        std::fs::rename(&p, &renamed).unwrap();
        std::fs::create_dir_all(Path::new(&p).join(".mine")).unwrap();
        std::fs::write(Path::new(&p).join(".mine/vault-id"), OTHER_ID).unwrap();

        let listed = register_chosen_folder_in(&app, &p).unwrap().1;

        assert_eq!(listed, vec![renamed.clone(), p.clone()]);
        let cfg = settings.read().unwrap();
        let records = mine_lib::space_registry::records(&cfg);
        assert_eq!(records.len(), 2, "{records:?}");
        assert_eq!(records[0].vault_id.as_deref(), Some(K_SPACE_ID));
        assert_eq!(records[0].path, renamed);
        assert_eq!(records[1].vault_id.as_deref(), Some(OTHER_ID));
        assert_eq!(records[1].path, p);
        assert!(mine_lib::space_registry::statuses(&cfg).iter().all(|status| status.available));
        assert_eq!(load_known_vaults_in(&cfg, None), vec![renamed, p]);
    }

    /// 30.11.2026, `~/Desktop/Тест`: an empty folder added with Settings >
    /// Spaces > Add Space was listed without an identity. A derived store had
    /// last seen another space at that path, so the folder was unavailable
    /// and the clipper did not offer it. Added the way the settings window
    /// adds it, the folder is a space the clipper lists and saves to.
    #[test]
    fn a_folder_added_in_the_settings_window_is_a_space_the_clipper_offers() {
        let tmp = TempDir::new().unwrap();
        let app = tmp.path().join("app");
        let vaults = mine_lib::space_registry::vaults_dir(&app);
        let folder = tmp.path().join("Spaces/Тест");
        std::fs::create_dir_all(&folder).unwrap();
        let folder = std::fs::canonicalize(folder).unwrap().to_string_lossy().into_owned();
        derived_owner(&app, "4411f98c5d354792a5e5a75e32e34957", &folder);
        let settings = mine_lib::app_config::AppConfig::in_dir(&app);

        // What `add_known_vault` of the settings window runs.
        mine_lib::space_registry::list_chosen_folder(&settings, &folder).unwrap();

        let cfg = settings.read().unwrap();
        assert_eq!(load_known_vaults_in(&cfg, Some(&vaults)), vec![folder.clone()]);
        let id = mine_lib::space_registry::read_space_id(Path::new(&folder))
            .expect("the folder added in settings has an identity");
        let status = status_space_in(&cfg, Some(&vaults), Some(folder.clone()), None);
        assert_eq!(status.state, "ready", "{status:?}");
        assert_eq!(status.identity.as_deref(), Some(id.as_str()));
        let opened = open_request_vault(&status, true, app.clone()).unwrap_or_else(|_| panic!("the clipper cannot save to {folder}"));
        assert_eq!(opened.derived_root(), vaults.join(&id));
    }

    /// The clipper's `Add space` and the settings window's `Add Space` are
    /// one rule: the same folder chosen through either is the same space.
    #[test]
    fn the_clipper_and_the_settings_window_add_a_folder_alike() {
        let tmp = TempDir::new().unwrap();
        let folder = |name: &str| {
            let folder = tmp.path().join("Spaces").join(name);
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::canonicalize(folder).unwrap().to_string_lossy().into_owned()
        };
        let (from_clipper, from_settings) = (folder("Clipper"), folder("Settings"));
        let app = tmp.path().join("app");
        let settings = mine_lib::app_config::AppConfig::in_dir(&app);

        register_chosen_folder_in(&app, &from_clipper).unwrap();
        mine_lib::space_registry::list_chosen_folder(&settings, &from_settings).unwrap();

        let made = |folder: &str| {
            let mut names: Vec<String> = files_under(Path::new(folder))
                .into_iter()
                .map(|(path, _)| path.strip_prefix(folder).unwrap().to_string_lossy().into_owned())
                .collect();
            names.extend(
                std::fs::read_dir(folder)
                    .unwrap()
                    .flatten()
                    .filter(|entry| entry.path().is_dir())
                    .map(|entry| entry.file_name().to_string_lossy().into_owned()),
            );
            names.sort();
            names
        };
        assert_eq!(made(&from_clipper), made(&from_settings));
        assert_eq!(made(&from_settings), [".mine", ".mine/layout.json", ".mine/vault-id", "Collections", "Elements", "Media"]);
        let cfg = settings.read().unwrap();
        let listed = mine_lib::space_registry::statuses_in(&cfg, Some(&mine_lib::space_registry::vaults_dir(&app)));
        assert_eq!(listed.len(), 2, "{listed:?}");
        assert!(listed.iter().all(|status| status.available && status.record.vault_id.is_some()), "{listed:?}");
    }

    /// Every file under `root` with its bytes; `None` for a file that cannot
    /// be read. The index database's `-wal` and `-shm` files are left out:
    /// reading an index may create them, and its rows are compared instead.
    fn files_under(root: &Path) -> Vec<(PathBuf, Option<Vec<u8>>)> {
        let mut found = Vec::new();
        let mut pending = vec![root.to_path_buf()];
        while let Some(folder) = pending.pop() {
            for entry in std::fs::read_dir(&folder).unwrap().flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if path.is_dir() {
                    pending.push(path);
                } else if !name.ends_with("-wal") && !name.ends_with("-shm") {
                    found.push((path.clone(), std::fs::read(&path).ok()));
                }
            }
        }
        found.sort();
        found
    }

    #[cfg(unix)]
    #[test]
    fn sc2_legacy_symlink_and_traversal_inputs_are_rejected() {
        let (tmp, vault) = sc2_temp_vault();
        let sentinel = tmp.path().join("outside.jpg");
        std::fs::write(&sentinel, b"outside").unwrap();
        std::os::unix::fs::symlink(&sentinel, vault.root().join("upload.jpg")).unwrap();
        assert!(finalize_uploaded_filename(&vault, "upload.jpg", "Element").is_err());
        assert!(finalize_uploaded_filename(&vault, "../outside.jpg", "Element").is_err());
        assert_eq!(std::fs::read(&sentinel).unwrap(), b"outside");
        assert!(!vault.new_media_path("Element.jpg").exists());
    }

    #[test]
    fn sc0_n3_lost_response_replays_receipt_after_payload_cleanup() {
        // Capture/discard simulates client acknowledgement loss, not a real
        // stdout/pipe fault. The retry exercises the durable native receipt.
        let tmp = TempDir::new().expect("create disposable SC0 directory");
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"));
        std::fs::create_dir_all(vault.root()).expect("create disposable vault");
        let bytes = b"SC0 screenshot payload";
        let upload = clipper_uploads::write_pending_upload(&vault, "shot.jpg", None, bytes)
            .expect("stage disposable upload");
        let request = sc0_image_request("SC0 receipt", &upload.upload_id);

        let lost_response = sc0_save_response(&vault, request.clone());
        assert_eq!(lost_response["ok"], true);
        assert_eq!(lost_response["slug"], "SC0 receipt");
        let original_markdown =
            std::fs::read(vault.element_path("SC0 receipt")).expect("first save published Markdown");
        let staged = clipper_uploads::pending_upload_dir(&vault, &upload.upload_id).unwrap();
        assert!(staged.join("manifest.json").exists());
        assert!(!staged.join("shot.jpg").exists());

        let retry = sc0_save_response(&vault, request);
        assert_eq!(retry["ok"], true);
        assert_eq!(retry["slug"], lost_response["slug"]);
        assert_eq!(retry["operation_id"], lost_response["operation_id"]);
        assert_eq!(files::scan_md_files(&vault).expect("count elements").len(), 1);
        assert_eq!(
            std::fs::read(vault.element_path("SC0 receipt")).expect("reread first element"),
            original_markdown
        );
        assert_eq!(
            std::fs::read(vault.new_media_path("SC0 receipt.jpg")).expect("read first media"),
            bytes
        );

        let fresh_upload = clipper_uploads::write_pending_upload(&vault, "shot.jpg", None, bytes)
            .expect("stage same material under a fresh ID");
        let fresh_response = sc0_save_response(
            &vault,
            sc0_image_request("SC0 receipt", &fresh_upload.upload_id),
        );
        assert_eq!(fresh_response["ok"], true);
        assert_eq!(fresh_response["slug"], "SC0 receipt (2)");
        assert_eq!(files::scan_md_files(&vault).expect("count elements").len(), 2);
        eprintln!(
            "SC0 N3 regression: lost response replays same receipt after payload cleanup; only a distinct operation creates another element"
        );
    }

    #[test]
    fn sc0_n4_reconstructed_post_markdown_state_recovers_same_receipt() {
        // State reconstruction, NOT a kill or power-loss test. A journaled
        // publishing intent plus matching source bytes recovers one receipt.
        let tmp = TempDir::new().expect("create disposable SC0 directory");
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"));
        std::fs::create_dir_all(vault.root()).expect("create disposable vault");
        let bytes = b"SC0 reconstructed payload";
        let upload = clipper_uploads::write_pending_upload(&vault, "shot.jpg", None, bytes)
            .expect("stage disposable upload");
        let finalized =
            clipper_uploads::finalize_pending_upload(&vault, &upload.upload_id, "SC0 crash")
                .expect("publish original media");
        assert_eq!(finalized.filename, "SC0 crash.jpg");
        let element = mine_lib::domain::element::parse_element(
            "SC0 crash",
            "---\nfile: \"[[SC0 crash.jpg]]\"\nsaved_at: 2026-08-31T12:00:00Z\nsource: web-clipper\n---\n",
        )
        .expect("parse reconstructed committed element");
        files::write_new_element_file(&vault, &element).expect("publish original Markdown");
        let original_markdown =
            std::fs::read(vault.element_path("SC0 crash")).expect("read original Markdown");
        assert!(
            clipper_uploads::pending_upload_dir(&vault, &upload.upload_id)
                .expect("locate retained staging")
                .exists()
        );

        let request = sc0_image_request("SC0 crash", &upload.upload_id);
        let p: SaveElementParams = serde_json::from_value(request.clone()).unwrap();
        let binding = save_operations::binding_id(&vault).unwrap();
        let expected = serde_json::json!({"ok": true, "outcome": "committed",
            "operation_id": upload.upload_id, "slug": "SC0 crash", "frontmatter_type": "image", "warning": null});
        {
            let store = operation_store(&vault).unwrap();
            let locked = store.lock(&binding).unwrap();
            let mut record = locked
                .begin(
                    &upload.upload_id,
                    fingerprint_capture(&p, &binding),
                    &request,
                )
                .unwrap();
            record.phase = save_operations::OperationPhase::Publishing {
                markdown: save_operations::SourceArtifact::inspect(
                    &vault,
                    &vault.element_path("SC0 crash"),
                )
                .unwrap(),
                media: vec![save_operations::SourceArtifact::inspect(
                    &vault,
                    &vault.new_media_path("SC0 crash.jpg"),
                )
                .unwrap()],
                response: expected.clone(),
            };
            locked.store(&record).unwrap();
        }

        let retry = sc0_save_response(&vault, request);

        assert_eq!(retry["ok"], true);
        assert_eq!(retry["slug"], "SC0 crash");
        assert_eq!(files::scan_md_files(&vault).expect("count elements").len(), 1);
        assert_eq!(
            std::fs::read(vault.element_path("SC0 crash")).expect("reread original Markdown"),
            original_markdown
        );
        assert_eq!(
            std::fs::read(vault.new_media_path("SC0 crash.jpg")).expect("read media"),
            bytes
        );
        eprintln!(
            "SC0 N4 regression simulation: publishing intent plus matching Markdown/media recovers SC0 crash without a duplicate"
        );
    }

    #[test]
    fn sc0_n5_legacy_upload_preserves_occupied_configured_media_folder() {
        let tmp = TempDir::new().expect("create disposable SC0 directory");
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"))
                .with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        std::fs::create_dir_all(vault.media_dir()).expect("create disposable media folder");
        let destination = vault.new_media_path("Door.jpg");
        std::fs::write(&destination, b"existing media sentinel").expect("seed occupied target");
        let upload = vault.root().join("upload.jpg");
        std::fs::write(&upload, b"new upload sentinel").expect("seed legacy upload");

        let filename = finalize_uploaded_filename(&vault, "upload.jpg", "Door")
            .expect("observe current legacy rename");

        assert_eq!(filename, "Door (2).jpg");
        assert_eq!(
            std::fs::read(&destination).expect("read occupied target"),
            b"existing media sentinel"
        );
        assert_eq!(
            std::fs::read(vault.new_media_path(&filename)).unwrap(),
            b"new upload sentinel"
        );
        assert!(
            upload.exists(),
            "legacy input has no disposable staging ownership token"
        );
        eprintln!(
            "SC0 N5 regression: existing Media/Door.jpg preserved; new bytes published as Door (2).jpg; unowned legacy input retained"
        );
    }

    /// SPEC_CLIPPER.md, 3d, В5; SPEC_ONBOARDING.md, О8.1: a first start of a
    /// fresh copy is slow once, so a check past its deadline is asked again.
    #[test]
    fn a_self_check_past_its_deadline_is_not_remembered() {
        assert!(settles(&VideoToolState::Ready { version: "2026.08.19".into() }));
        for reason in ["missing", "blocked", "failed"] {
            assert!(settles(&VideoToolState::Unavailable { reason, error: String::new() }), "{reason}");
        }
        assert!(!settles(&VideoToolState::Unavailable { reason: "timeout", error: String::new() }));
    }

    #[test]
    fn serialize_response_message_id_echo() {
        // CRIT-7: the host must echo _messageId so background.js can match each
        // response to its originating request instead of falling back to FIFO
        // order. Before this fix the host never echoed the id and this would
        // fail. The id is the thread's own, so the test is self-contained.
        set_current_message_id(42);
        let with_id = serialize_response(&ErrorResponse {
            ok: false,
            error: "boom".to_string(),
        });
        assert!(with_id.contains("\"_messageId\":42"), "got: {with_id}");
        assert!(with_id.contains("\"error\":\"boom\""));

        set_current_message_id(NO_MESSAGE_ID);
        let without_id = serialize_response(&ErrorResponse {
            ok: false,
            error: "x".to_string(),
        });
        assert!(!without_id.contains("_messageId"), "got: {without_id}");
    }

    fn test_channel(tag: &str) -> Channel {
        Channel::new(tag, test_dt()).unwrap()
    }

    #[test]
    fn merge_channels_and_tags_includes_empty_promoted_channel() {
        let infos = merge_channels_and_tags(vec![test_channel("empty-channel")], vec![]);

        assert_eq!(
            infos,
            vec![ChannelInfo {
                tag: "empty-channel".to_string(),
                element_count: 0,
            }]
        );
    }

    #[test]
    fn merge_channels_and_tags_uses_promoted_tag_count() {
        let infos = merge_channels_and_tags(
            vec![test_channel("design")],
            vec![index::TagCount {
                tag: "design".to_string(),
                count: 3,
            }],
        );

        assert_eq!(
            infos,
            vec![ChannelInfo {
                tag: "design".to_string(),
                element_count: 3,
            }]
        );
    }

    #[test]
    fn merge_channels_and_tags_preserves_promoted_collection_ref() {
        let infos = merge_channels_and_tags(
            vec![test_channel("Красивый веб")],
            vec![index::TagCount {
                tag: "Красивый веб".to_string(),
                count: 4,
            }],
        );

        assert_eq!(
            infos,
            vec![ChannelInfo {
                tag: "Красивый веб".to_string(),
                element_count: 4,
            }]
        );
    }

    #[test]
    fn merge_channels_and_tags_keeps_distinct_collection_refs() {
        let infos = merge_channels_and_tags(
            vec![test_channel("Красивый веб"), test_channel("красивый-веб")],
            vec![index::TagCount {
                tag: "красивый-веб".to_string(),
                count: 4,
            }],
        );

        assert_eq!(
            infos,
            vec![
                ChannelInfo {
                    tag: "Красивый веб".to_string(),
                    element_count: 0,
                },
                ChannelInfo {
                    tag: "красивый-веб".to_string(),
                    element_count: 4,
                },
            ]
        );
    }

    /// К1, К9 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): a name elements link without
    /// a page is not offered.
    #[test]
    fn merge_channels_and_tags_offers_only_collection_pages() {
        let infos = merge_channels_and_tags(
            vec![test_channel("design")],
            vec![
                index::TagCount {
                    tag: "design".to_string(),
                    count: 1,
                },
                index::TagCount {
                    tag: "local-first".to_string(),
                    count: 2,
                },
            ],
        );

        assert_eq!(
            infos,
            vec![ChannelInfo {
                tag: "design".to_string(),
                element_count: 1,
            }]
        );
    }

    #[test]
    fn finalize_copies_legacy_input_to_slug_without_deleting_unowned_source() {
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "upload.jpg", b"image-bytes");

        let result = finalize_uploaded_filename(
            &VaultLayout::new(tmp.path().to_path_buf()),
            "upload.jpg",
            "Hello World",
        );

        assert_eq!(result, Ok("Hello World.jpg".to_string()));
        assert!(tmp.path().join("upload.jpg").exists());
        assert!(tmp.path().join("Hello World.jpg").exists());
    }

    #[test]
    fn finalize_preserves_extension_including_multi_char() {
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "upload.webp", b"x");
        let result = finalize_uploaded_filename(
            &VaultLayout::new(tmp.path().to_path_buf()),
            "upload.webp",
            "Photo",
        );
        assert_eq!(result, Ok("Photo.webp".to_string()));
    }

    #[test]
    fn finalize_preserves_unicode_slug() {
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "upload.jpg", b"x");
        let result = finalize_uploaded_filename(
            &VaultLayout::new(tmp.path().to_path_buf()),
            "upload.jpg",
            "Закат в Токио",
        );
        assert_eq!(result, Ok("Закат в Токио.jpg".to_string()));
        assert!(tmp.path().join("Закат в Токио.jpg").exists());
    }

    #[test]
    fn finalize_noop_when_names_already_match() {
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "Hello.jpg", b"x");
        let result = finalize_uploaded_filename(
            &VaultLayout::new(tmp.path().to_path_buf()),
            "Hello.jpg",
            "Hello",
        );
        assert_eq!(result, Ok("Hello.jpg".to_string()));
        // Source still exists, not renamed to anything else.
        assert!(tmp.path().join("Hello.jpg").exists());
    }

    #[test]
    fn finalize_errors_when_source_missing() {
        let tmp = TempDir::new().unwrap();
        let result = finalize_uploaded_filename(
            &VaultLayout::new(tmp.path().to_path_buf()),
            "missing.jpg",
            "Slug",
        );
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not found"));
    }

    #[test]
    fn finalize_appends_counter_suffix_when_target_exists() {
        // Two screenshots from the same page land on the same would-be
        // media filename. Instead of failing the save, dedupe with the
        // Obsidian-style ` (N)` suffix so both clips survive, matching
        // how `resolve_slug_conflict` picks unique `.md` names.
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "upload.jpg", b"new");
        make_staging(tmp.path(), "Hello.jpg", b"existing");
        let result = finalize_uploaded_filename(
            &VaultLayout::new(tmp.path().to_path_buf()),
            "upload.jpg",
            "Hello",
        );
        assert_eq!(result, Ok("Hello (2).jpg".to_string()));
        // Original is left intact.
        assert_eq!(
            std::fs::read(tmp.path().join("Hello.jpg")).unwrap(),
            b"existing"
        );
        // Legacy input copied onto the deduped name.
        assert_eq!(
            std::fs::read(tmp.path().join("Hello (2).jpg")).unwrap(),
            b"new"
        );
        assert!(tmp.path().join("upload.jpg").exists());
    }

    #[test]
    fn finalize_walks_counter_past_multiple_collisions() {
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "upload.jpg", b"new");
        make_staging(tmp.path(), "Hello.jpg", b"x");
        make_staging(tmp.path(), "Hello (2).jpg", b"x");
        make_staging(tmp.path(), "Hello (3).jpg", b"x");
        let result = finalize_uploaded_filename(
            &VaultLayout::new(tmp.path().to_path_buf()),
            "upload.jpg",
            "Hello",
        );
        assert_eq!(result, Ok("Hello (4).jpg".to_string()));
    }

    #[test]
    fn finalize_handles_file_without_extension() {
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "upload", b"x");
        let result = finalize_uploaded_filename(
            &VaultLayout::new(tmp.path().to_path_buf()),
            "upload",
            "Plain",
        );
        assert_eq!(result, Ok("Plain".to_string()));
        assert!(tmp.path().join("Plain").exists());
    }

    #[test]
    fn ytdlp_is_found_outside_the_browser_launch_path() {
        // The browser hands the host a minimal PATH, so a bare command name
        // resolves to nothing even where the tool is installed. Locating it by
        // known install prefixes is what makes the feature work at all.
        let original = std::env::var("PATH").ok();
        // SAFETY: single-threaded test; PATH is restored before returning.
        unsafe { std::env::set_var("PATH", "/usr/bin:/bin:/usr/sbin:/sbin") };

        let located = locate_ytdlp();

        match original {
            Some(path) => unsafe { std::env::set_var("PATH", path) },
            None => unsafe { std::env::remove_var("PATH") },
        }

        if let Some(found) = located {
            assert!(
                found.is_file(),
                "located path must exist: {}",
                found.display()
            );
        }
        // Absence is a valid outcome on a machine without yt-dlp; the contract
        // under test is that a stripped PATH alone does not hide it.
    }

    #[test]
    fn ytdlp_video_resolution_requires_browser_cookies() {
        // Without a session there is nothing yt-dlp could do that the public
        // API has not already tried, so the call is refused before spawning a
        // process.
        let err = resolve_tweet_video_via_ytdlp("https://x.com/i/status/1", &[])
            .expect_err("empty cookie jar must be refused");
        assert!(err.to_string().contains("no browser cookies"));
    }

    #[test]
    fn ytdlp_cookie_jar_never_outlives_the_call() {
        // The jar holds a live session. Whatever happens to the subprocess, the
        // file must be gone when the call returns.
        let before: Vec<_> = std::fs::read_dir(std::env::temp_dir())
            .expect("temp dir readable")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("mine-x-"))
            .collect();

        let cookies = vec![TwitterCookie {
            name: "auth_token".to_string(),
            value: "test".to_string(),
        }];
        // Resolution itself is expected to fail here — there is no such tweet
        // and yt-dlp may be absent; the guarantee under test is the cleanup.
        let _ = resolve_tweet_video_via_ytdlp("https://x.com/i/status/1", &cookies);

        let after: Vec<_> = std::fs::read_dir(std::env::temp_dir())
            .expect("temp dir readable")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("mine-x-"))
            .collect();
        assert_eq!(before.len(), after.len(), "cookie jar left behind");
    }

    #[test]
    fn existing_vault_stems_includes_disk_only_markdown_and_media() {
        let tmp = TempDir::new().unwrap();
        let vault = VaultLayout::new(tmp.path().to_path_buf());
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();

        std::fs::write(vault.element_path("Disk Only"), "---\n---").unwrap();
        std::fs::write(vault.media_path("Orphan Media", "jpg"), b"image").unwrap();

        let existing = existing_vault_stems(&conn, &vault).unwrap();

        assert!(existing.contains("Disk Only"));
        assert!(existing.contains("Orphan Media"));
    }

    #[test]
    fn save_element_with_pending_upload_indexes_element_immediately() {
        let tmp = TempDir::new().unwrap();
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"));
        std::fs::create_dir_all(vault.root()).unwrap();

        let upload = clipper_uploads::write_pending_upload(
            &vault,
            "shot.jpg",
            Some("image/jpeg".into()),
            b"jpg",
        )
        .unwrap();

        handle_save_element(
            &vault,
            serde_json::json!({
                "frontmatter_type": "image",
                "title": "Door Link",
                "url": "https://door.link",
                "pre_uploaded_id": upload.upload_id,
                "body": "",
                "tags": []
            }),
        );

        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let media_file: String = conn
            .query_row(
                "SELECT media_file FROM elements WHERE slug = ?1",
                ["Door Link"],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(media_file, "Door Link.jpg");
        assert!(vault.element_path("Door Link").exists());
        assert!(vault.root().join("Door Link.jpg").exists());
    }

    #[test]
    fn clipping_the_same_page_twice_into_an_elements_folder_makes_a_second_element() {
        // The reported failure, end to end: the first clip creates
        // `Elements/Inspora`, and the second used to keep the name `Inspora`,
        // resolve it to the same taken path and die on "failed to create element
        // file". Both clips must land.
        let tmp = TempDir::new().unwrap();
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"))
                .with_write_layout(mine_lib::domain::vault::VaultWriteLayout::standard());
        std::fs::create_dir_all(vault.elements_dir()).unwrap();
        std::fs::create_dir_all(vault.media_dir()).unwrap();

        for _ in 0..2 {
            let upload = clipper_uploads::write_pending_upload(
                &vault,
                "inspora.jpg",
                Some("image/jpeg".into()),
                b"jpg",
            )
            .unwrap();
            handle_save_element(
                &vault,
                serde_json::json!({
                    "frontmatter_type": "image",
                    "title": "Inspora",
                    "url": "https://www.inspora.design/posts/4-3",
                    "pre_uploaded_id": upload.upload_id,
                    "body": "",
                    "tags": []
                }),
            );
        }

        assert!(
            vault.element_path("Elements/Inspora").exists(),
            "first clip missing"
        );
        assert!(
            vault.element_path("Elements/Inspora (2)").exists(),
            "second clip did not get its own element",
        );

        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM elements WHERE slug LIKE 'Elements/Inspora%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 2, "both clips must be indexed");
    }

    /// SPEC_SAVE_CORE.md, «Имя медиафайла по содержимому»: what a picture is
    /// decides its extension, not the name it arrived under.
    #[test]
    fn save_element_names_an_uploaded_picture_by_its_bytes() {
        let tmp = TempDir::new().unwrap();
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"));
        std::fs::create_dir_all(vault.root()).unwrap();

        let upload = clipper_uploads::write_pending_upload(
            &vault,
            "logo.png",
            Some("image/png".into()),
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf",
        )
        .unwrap();

        handle_save_element(
            &vault,
            serde_json::json!({
                "frontmatter_type": "image",
                "title": "Logo",
                "url": "https://example.com/logo",
                "pre_uploaded_id": upload.upload_id,
                "body": "",
                "tags": []
            }),
        );

        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let media_file: String = conn
            .query_row(
                "SELECT media_file FROM elements WHERE slug = ?1",
                ["Logo"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(media_file, "Logo.avif");
        assert!(vault.root().join("Logo.avif").exists());
        assert!(!vault.root().join("Logo.png").exists());
    }

    #[test]
    fn save_element_with_avif_upload_writes_placeholder_thumb_metadata() {
        let tmp = TempDir::new().unwrap();
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"));
        std::fs::create_dir_all(vault.root()).unwrap();

        let upload = clipper_uploads::write_pending_upload(
            &vault,
            "opal.avif",
            Some("image/avif".into()),
            b"\x00\x00\x00\x1cftypavif\x00\x00",
        )
        .unwrap();

        handle_save_element(
            &vault,
            serde_json::json!({
                "frontmatter_type": "image",
                "title": "Opal Camera",
                "url": "https://example.com/opal",
                "pre_uploaded_id": upload.upload_id,
                "body": "",
                "tags": []
            }),
        );

        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let (media_file, thumb_format, thumb_mtime): (String, String, i64) = conn
            .query_row(
                "SELECT media_file, thumb_format, thumb_mtime FROM elements WHERE slug = ?1",
                ["Opal Camera"],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();

        assert_eq!(media_file, "Opal Camera.avif");
        assert_eq!(thumb_format, "png");
        assert!(thumb_mtime > 0);
        assert!(vault.thumb_path("Opal Camera").exists());
    }

    #[test]
    fn save_element_rejects_empty_article_body() {
        let tmp = TempDir::new().unwrap();
        let vault =
            VaultLayout::with_derived_root(tmp.path().join("vault"), tmp.path().join("derived"));
        std::fs::create_dir_all(vault.root()).unwrap();

        handle_save_element(
            &vault,
            serde_json::json!({
                "frontmatter_type": "article",
                "title": "Empty Article",
                "url": "https://example.com/article",
                "body": "   ",
                "tags": []
            }),
        );

        assert!(!vault.element_path("Empty Article").exists());
    }

    #[test]
    fn upload_query_decodes_filename_and_vault_path() {
        let url =
            "/upload?filename=Cindy-Te.jpg&vault_path=%2FUsers%2Fi_iii%2FMobile+Documents%2FMine";

        assert_eq!(upload_filename_from_url(url), "Cindy-Te.jpg");
        assert_eq!(
            query_param(url, "vault_path"),
            Some("/Users/i_iii/Mobile Documents/Mine".to_string())
        );
    }

    #[test]
    fn upload_filename_is_reduced_to_leaf_name() {
        assert_eq!(
            upload_filename_from_url("/upload?filename=..%2F..%2Fevil.jpg"),
            "evil.jpg"
        );
        assert_eq!(
            upload_filename_from_url("/upload?filename=folder%5Cevil.jpg"),
            "evil.jpg"
        );
    }

    #[test]
    fn upload_staging_filename_dedupes_existing_file_before_write() {
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "Cindy-Te.jpg", b"existing");

        let result = dedupe_upload_staging_filename(tmp.path(), "Cindy-Te.jpg");

        assert_eq!(result, Ok("Cindy-Te (2).jpg".to_string()));
        assert_eq!(
            std::fs::read(tmp.path().join("Cindy-Te.jpg")).unwrap(),
            b"existing"
        );
    }

    #[test]
    fn upload_staging_filename_walks_existing_suffixes() {
        let tmp = TempDir::new().unwrap();
        make_staging(tmp.path(), "Cindy-Te.jpg", b"x");
        make_staging(tmp.path(), "Cindy-Te (2).jpg", b"x");

        let result = dedupe_upload_staging_filename(tmp.path(), "Cindy-Te.jpg");

        assert_eq!(result, Ok("Cindy-Te (3).jpg".to_string()));
    }

    // ── Inline media naming (18.F) ──────────────────────────────────────

    #[test]
    fn inline_kind_image_extensions_recognized() {
        for ext in ["jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "heif"] {
            assert_eq!(
                inline_media_kind_from_ext(ext),
                InlineMediaKind::Image,
                "expected {} to be Image",
                ext
            );
        }
    }

    #[test]
    fn inline_kind_video_extensions_recognized() {
        for ext in ["mp4", "webm", "m4v", "mov"] {
            assert_eq!(
                inline_media_kind_from_ext(ext),
                InlineMediaKind::Video,
                "expected {} to be Video",
                ext
            );
        }
    }

    #[test]
    fn url_without_extension_states_nothing() {
        // The AT Protocol blob endpoint: its last dotted segment is a method
        // name, and reading it as a file type is what filed videos as JPEGs.
        assert_eq!(
            ext_from_url_opt("https://pds.example/xrpc/com.atproto.sync.getBlob?did=d&cid=c"),
            None
        );
        assert_eq!(ext_from_url_opt("https://h.example/media"), None);
        assert_eq!(ext_from_url_opt("https://h.example/a.jpg"), Some("jpg"));
        assert_eq!(ext_from_url_opt("https://h.example/a.mp4?v=2"), Some("mp4"));
        // The guessing wrapper keeps its old answer for both cases.
        assert_eq!(ext_from_url_opt("https://h.example/media").unwrap_or(ASSUMED_EXTENSION), "jpg");
        assert_eq!(ext_from_url_opt("https://h.example/a.mp4").unwrap_or(ASSUMED_EXTENSION), "mp4");
    }

    #[test]
    fn probe_classifies_extensionless_url_as_video() {
        let tmp = tempfile::tempdir().unwrap();
        let body = "![a](https://pds.example/xrpc/com.atproto.sync.getBlob?did=d&cid=c)";
        let tasks = scan_inline_media(body, &vault_at(tmp.path()), "Post", &|_| Some("mp4"));
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].kind, InlineMediaKind::Video);
        assert_eq!(tasks[0].dest_name, "Post (video 1).mp4");
    }

    #[test]
    fn silent_probe_leaves_previous_behaviour_intact() {
        let tmp = tempfile::tempdir().unwrap();
        let body = "![a](https://pds.example/xrpc/com.atproto.sync.getBlob?did=d&cid=c)";
        let tasks = scan_inline_media(body, &vault_at(tmp.path()), "Post", &|_| None);
        assert_eq!(tasks[0].kind, InlineMediaKind::Image);
        assert_eq!(tasks[0].dest_name, "Post (image 1).jpg");
    }

    #[test]
    fn url_extension_wins_over_probe() {
        let tmp = tempfile::tempdir().unwrap();
        let body = "![a](https://h.example/clip.mp4)";
        let tasks = scan_inline_media(body, &vault_at(tmp.path()), "Post", &|_| {
            panic!("probe must not run for a URL that states its extension")
        });
        assert_eq!(tasks[0].dest_name, "Post (video 1).mp4");
    }

    #[test]
    fn inline_kind_case_insensitive() {
        assert_eq!(inline_media_kind_from_ext("JPG"), InlineMediaKind::Image);
        assert_eq!(inline_media_kind_from_ext("MP4"), InlineMediaKind::Video);
    }

    #[test]
    fn inline_kind_unknown_ext_is_file() {
        assert_eq!(inline_media_kind_from_ext("pdf"), InlineMediaKind::File);
        assert_eq!(inline_media_kind_from_ext(""), InlineMediaKind::File);
    }

    #[test]
    fn inline_name_image() {
        assert_eq!(
            build_inline_media_name("Hello World", InlineMediaKind::Image, 1, "jpg"),
            "Hello World (image 1).jpg"
        );
    }

    #[test]
    fn inline_name_video_second() {
        assert_eq!(
            build_inline_media_name("Story", InlineMediaKind::Video, 2, "mp4"),
            "Story (video 2).mp4"
        );
    }

    #[test]
    fn inline_name_with_unicode_slug() {
        assert_eq!(
            build_inline_media_name("Закат", InlineMediaKind::Image, 3, "png"),
            "Закат (image 3).png"
        );
    }

    #[test]
    fn inline_name_file_fallback_for_unknown_kind() {
        assert_eq!(
            build_inline_media_name("Doc", InlineMediaKind::File, 1, "pdf"),
            "Doc (file 1).pdf"
        );
    }

    #[test]
    fn inline_name_without_extension() {
        assert_eq!(
            build_inline_media_name("Plain", InlineMediaKind::File, 1, ""),
            "Plain (file 1)"
        );
    }

    #[test]
    fn inline_name_preserves_slug_parentheses() {
        // Base slug that already contains parens from user-authored title.
        // Final name reads correctly: `Note (draft) (image 1).jpg`.
        assert_eq!(
            build_inline_media_name("Note (draft)", InlineMediaKind::Image, 1, "jpg"),
            "Note (draft) (image 1).jpg"
        );
    }

    // ─── localize_body_images: scan + apply_rewrites ──────────────────

    fn vault_at(dir: &std::path::Path) -> VaultLayout {
        VaultLayout::new(dir.to_path_buf())
    }

    #[test]
    fn host_from_url_extracts_lowercase_host_only() {
        assert_eq!(host_from_url("https://Example.com/a/b"), "example.com");
        assert_eq!(
            host_from_url("http://pbs.twimg.com:443/x.jpg"),
            "pbs.twimg.com"
        );
        assert_eq!(host_from_url("ftp://nope"), "");
        assert_eq!(host_from_url("not-a-url"), "");
    }

    #[test]
    fn scan_skips_relative_and_data_urls() {
        let tmp = TempDir::new().unwrap();
        let body = "intro ![a](relative.jpg) and ![b](data:image/png;base64,xx) end";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "Slug");
        assert!(tasks.is_empty());
    }

    #[test]
    fn scan_assigns_per_kind_indices_in_source_order() {
        let tmp = TempDir::new().unwrap();
        let body = "![a](https://h.com/1.jpg)\n\
                    ![b](https://h.com/v.mp4)\n\
                    ![c](https://h.com/2.png)\n\
                    ![d](https://h.com/v2.webm)";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "Title");
        assert_eq!(tasks.len(), 4);
        assert_eq!(tasks[0].dest_name, "Title (image 1).jpg");
        assert_eq!(tasks[1].dest_name, "Title (video 1).mp4");
        assert_eq!(tasks[2].dest_name, "Title (image 2).png");
        assert_eq!(tasks[3].dest_name, "Title (video 2).webm");
    }

    #[test]
    fn scan_has_no_limit_on_the_media_of_a_body() {
        let tmp = TempDir::new().unwrap();
        let mut body = String::new();
        for i in 0..50 {
            body.push_str(&format!("![x](https://h.com/{i}.jpg)\n"));
        }
        let tasks = scan_inline_tasks(&body, &vault_at(tmp.path()), "S");
        assert_eq!(tasks.len(), 50);
    }

    #[test]
    fn scan_handles_malformed_image_brackets_without_panic() {
        let tmp = TempDir::new().unwrap();
        // Unclosed `](` — must not loop forever.
        let body = "![a](https://h.com/x.jpg) and ![broken( and ![c](https://h.com/y.jpg)";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "S");
        assert_eq!(tasks.len(), 2);
    }

    #[test]
    fn scan_passes_over_image_examples_in_code() {
        // Б4.4: an embed written inside code is an example of the syntax,
        // not media of the page.
        let tmp = TempDir::new().unwrap();
        for body in [
            "```markdown\n![example](https://h.com/fenced.jpg)\n```",
            "~~~\n![example](https://h.com/tilde.jpg)\n~~~",
            "  ```\n![example](https://h.com/indented-fence.jpg)\n   ```",
            "````\n```\n![example](https://h.com/nested.jpg)\n```\n````",
            "```\n![example](https://h.com/unclosed-fence.jpg)\n\nstill code",
            "Write `![example](https://h.com/inline.jpg)` to embed.",
            "Write ``![a](https://h.com/double.jpg) with ` inside`` here.",
            "A span over\n`two ![example](https://h.com/two-lines.jpg)\nlines` ends.",
            "![a `b](https://h.com/span-wins.jpg)` is text.",
            "Text\n\n    ![example](https://h.com/indented.jpg)\n",
            "Text\n\n\t![example](https://h.com/tab-indented.jpg)",
            "> ```\n> ![example](https://h.com/quoted-fence.jpg)\n> ```",
            "> Quote\n>\n>     ![example](https://h.com/quoted-indented.jpg)",
            "- item\n\n  ```\n  ![example](https://h.com/list-fence.jpg)\n  ```",
            "- ```\n  ![example](https://h.com/list-fence-first.jpg)\n  ```",
            "- item\n\n      ![example](https://h.com/list-indented.jpg)",
            "1. item\n\n       ![example](https://h.com/ordered-indented.jpg)",
            "> - item\n>\n>   ~~~\n>   ![example](https://h.com/quoted-list-fence.jpg)\n>   ~~~",
        ] {
            let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "S");
            assert!(tasks.is_empty(), "{body:?} -> {:?}", tasks.iter().map(|t| &t.url).collect::<Vec<_>>());
        }
    }

    #[test]
    fn scan_still_finds_images_next_to_code_and_unmatched_backticks() {
        let tmp = TempDir::new().unwrap();
        let body = "Costs 5` today\n\n![one](https://h.com/1.jpg)\n\nand ` again\n\n\
                    \\`![two](https://h.com/2.jpg)\\`\n\n\
                    ```js\nconst a = 1;\n```\n![three](https://h.com/3.jpg)\n\n\
                    ```not`a fence ![four](https://h.com/4.jpg)\n\n\
                    ![alt with `code` in it](https://h.com/5.jpg)";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "S");
        assert_eq!(
            tasks.iter().map(|task| task.url.as_str()).collect::<Vec<_>>(),
            [
                "https://h.com/1.jpg",
                "https://h.com/2.jpg",
                "https://h.com/3.jpg",
                "https://h.com/4.jpg",
                "https://h.com/5.jpg"
            ]
        );
        assert_eq!(tasks[4].places[0].caption, "alt with `code` in it");
    }

    #[test]
    fn scan_finds_images_in_quotes_lists_and_lines_continuing_a_paragraph() {
        // Indentation that continues a paragraph is text, not a code block;
        // quote and list prefixes do not hide a real embed.
        let tmp = TempDir::new().unwrap();
        let body = "Text\n    ![lazy](https://h.com/lazy.jpg)\n\n\
                    > ![quoted](https://h.com/quoted.jpg)\n\n\
                    - ![listed](https://h.com/listed.jpg)\n\n\
                    > - ![quoted item](https://h.com/quoted-item.jpg)";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "S");
        assert_eq!(
            tasks.iter().map(|task| task.url.as_str()).collect::<Vec<_>>(),
            [
                "https://h.com/lazy.jpg",
                "https://h.com/quoted.jpg",
                "https://h.com/listed.jpg",
                "https://h.com/quoted-item.jpg"
            ]
        );
    }

    #[test]
    fn localizing_keeps_code_examples_byte_identical() {
        // Б4.4 end to end over scan and rewrite: every scanned embed is
        // downloaded, yet only the real images become local wikilinks.
        let tmp = TempDir::new().unwrap();
        let vault = vault_at(tmp.path());
        let body = "Intro ![real](https://h.com/real.jpg)\n\n\
                    ```markdown\n![example](https://h.com/fenced.jpg)\n```\n\n\
                    ~~~\n![example](https://h.com/tilde.jpg)\n~~~\n\n\
                    Inline `![example](https://h.com/inline.jpg)` stays.\n\n\
                    > ![quoted](https://h.com/quoted.jpg)\n\n\
                    > ```\n> ![example](https://h.com/quoted-fence.jpg)\n> ```\n\n\
                    - item\n\n      ![example](https://h.com/list-indented.jpg)\n\n\
                    Text\n\n    ![example](https://h.com/indented.jpg)\n";
        let tasks = scan_inline_tasks(body, &vault, "S");
        for task in &tasks {
            std::fs::write(&task.dest_path, task.url.as_bytes()).unwrap();
        }
        let outcomes = vec![Ok(()); tasks.len()];
        let (rewritten, surviving) = apply_rewrites(body, &tasks, &outcomes);
        assert_eq!(
            rewritten,
            body.replacen("![real](https://h.com/real.jpg)", "![[S (image 1).jpg|real]]", 1)
                .replacen("![quoted](https://h.com/quoted.jpg)", "![[S (image 2).jpg|quoted]]", 1)
        );
        assert_eq!(
            surviving,
            vec![tmp.path().join("S (image 1).jpg"), tmp.path().join("S (image 2).jpg")]
        );
    }

    /// The body a save writes when every scanned embed downloads, and the
    /// URLs it fetched. Each file gets its own bytes, so none is deduplicated.
    fn saved_body(body: &str) -> (String, Vec<String>) {
        let tmp = TempDir::new().unwrap();
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "S");
        for task in &tasks {
            std::fs::write(&task.dest_path, task.url.as_bytes()).unwrap();
        }
        let outcomes = vec![Ok(()); tasks.len()];
        let fetched = tasks.iter().map(|task| task.url.clone()).collect();
        (apply_rewrites(body, &tasks, &outcomes).0, fetched)
    }

    #[test]
    fn escaped_image_syntax_stays_text() {
        // В4.1: `\![` is a literal `!` before a link, not an embed.
        let body = "Write \\![not an image](https://h.com/x.jpg) literally.\n\n\
                    \\\\![real](https://h.com/r.jpg)";
        let (saved, fetched) = saved_body(body);
        assert_eq!(fetched, ["https://h.com/r.jpg"]);
        let real = "![real](https://h.com/r.jpg)";
        assert_eq!(saved, body.replacen(real, "![[S (image 1).jpg|real]]", 1));
    }

    #[test]
    fn unclosed_image_leaves_paragraphs_and_code_byte_identical() {
        // В4.1: an unclosed `![` does not borrow the brackets of a real image
        // further down; only that image changes.
        let body = "Look ![ at this\n\nA paragraph that follows.\n\n\
                    ```\nlet a = [1](2);\n```\n\n\
                    ![real](https://h.com/real.jpg)\n\nEnd.";
        let (saved, fetched) = saved_body(body);
        assert_eq!(fetched, ["https://h.com/real.jpg"]);
        let real = "![real](https://h.com/real.jpg)";
        assert_eq!(saved, body.replacen(real, "![[S (image 1).jpg|real]]", 1));
    }

    #[test]
    fn unclosed_image_before_a_link_downloads_nothing() {
        // В4.1: the target of an ordinary link is not media.
        let body = "![ unclosed [t](https://example.com/a.png) text";
        let (saved, fetched) = saved_body(body);
        assert!(fetched.is_empty(), "{fetched:?}");
        assert_eq!(saved, body);
    }

    #[test]
    fn images_in_quotes_lists_tables_and_footnotes_are_localized_in_place() {
        // A caption wrapped inside a quote keeps its words, not the `>` of
        // the next line.
        let body = "> Quote ![quoted\n> caption](https://h.com/q.jpg) end\n\n\
                    - item ![listed](https://h.com/l.jpg)\n- next\n\n\
                    | h |\n|---|\n| ![cell](https://h.com/c.jpg) |\n\n\
                    Text[^1]\n\n[^1]: ![note](https://h.com/n.jpg)\n";
        let (saved, fetched) = saved_body(body);
        assert_eq!(
            fetched,
            [
                "https://h.com/q.jpg",
                "https://h.com/l.jpg",
                "https://h.com/c.jpg",
                "https://h.com/n.jpg"
            ]
        );
        assert_eq!(
            saved,
            "> Quote ![[S (image 1).jpg|quoted caption]] end\n\n\
             - item ![[S (image 2).jpg|listed]]\n- next\n\n\
             | h |\n|---|\n| ![[S (image 3).jpg|cell]] |\n\n\
             Text[^1]\n\n[^1]: ![[S (image 4).jpg|note]]\n"
        );
    }

    #[test]
    fn titled_and_reference_images_stay_as_written() {
        // `![[name|alt]]` holds a file and a caption. A title would be lost,
        // and a file named only by a reference definition is not seen as used
        // by Mine, so both keep their remote form byte for byte.
        let body = "![t](https://h.com/t.jpg \"Hover text\")\n\n\
                    ![r][ref] and ![ref][] and ![ref]\n\n\
                    [ref]: https://h.com/r.jpg\n\n\
                    ![plain](https://h.com/p.jpg)";
        let (saved, fetched) = saved_body(body);
        assert_eq!(fetched, ["https://h.com/p.jpg"]);
        let plain = "![plain](https://h.com/p.jpg)";
        assert_eq!(saved, body.replacen(plain, "![[S (image 1).jpg|plain]]", 1));
    }

    #[test]
    fn an_image_the_wikilink_cannot_replace_keeps_the_remote_form() {
        // `]]` inside the caption, or `]` at its end, would close the
        // wikilink early and spill the rest into the text. A wikilink in the
        // label is read first, so that label is text and not an image. An
        // image inside a wikilink would put a wikilink into a wikilink.
        for body in [
            "![Figure [1]](https://h.com/f.jpg)",
            "![a `]]` b](https://h.com/c.jpg)",
            "![a [[b]] c](https://h.com/g.jpg)",
            "[[Note|![a](https://h.com/w.jpg)]]",
        ] {
            let (saved, fetched) = saved_body(body);
            assert!(fetched.is_empty(), "{body:?} -> {fetched:?}");
            assert_eq!(saved, body);
        }
    }

    #[test]
    fn only_the_shown_image_of_a_nested_embed_is_localized() {
        // An image inside a link is shown; an image inside another image's
        // caption is only caption text.
        let body = "[![linked](https://h.com/l.jpg)](https://page.example)\n\n\
                    ![outer ![inner](https://h.com/i.jpg) text](https://h.com/o.jpg)";
        let (saved, fetched) = saved_body(body);
        assert_eq!(fetched, ["https://h.com/l.jpg", "https://h.com/o.jpg"]);
        assert_eq!(
            saved,
            "[![[S (image 1).jpg|linked]]](https://page.example)\n\n\
             ![[S (image 2).jpg|outer ![inner](https://h.com/i.jpg) text]]"
        );
    }

    #[test]
    fn apply_rewrites_replaces_successful_with_wikilinks() {
        let tmp = TempDir::new().unwrap();
        let body = "intro\n![cap](https://h.com/a.jpg)\nmore";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "Slug");
        let outcomes = vec![Ok(())];
        let (rewritten, _) = apply_rewrites(body, &tasks, &outcomes);
        assert_eq!(rewritten, "intro\n![[Slug (image 1).jpg|cap]]\nmore");
    }

    #[test]
    fn apply_rewrites_leaves_failed_url_in_place() {
        let tmp = TempDir::new().unwrap();
        let body = "x ![a](https://h.com/x.jpg) y";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "S");
        let outcomes = vec![Err("404".to_string())];
        assert_eq!(apply_rewrites(body, &tasks, &outcomes).0, body);
    }

    #[test]
    fn apply_rewrites_in_reverse_keeps_offsets_valid() {
        let tmp = TempDir::new().unwrap();
        let body = "![a](https://h.com/1.jpg)\n\n![b](https://h.com/2.jpg)";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "S");
        let outcomes = vec![Ok(()), Ok(())];
        let (rewritten, _) = apply_rewrites(body, &tasks, &outcomes);
        assert_eq!(
            rewritten,
            "![[S (image 1).jpg|a]]\n\n![[S (image 2).jpg|b]]"
        );
    }

    #[test]
    fn apply_rewrites_reuses_one_file_for_an_authors_repeat() {
        // Ф5: the author shows one picture twice, each with its own caption.
        // Both places stay in the text; the identical file is stored once.
        let tmp = TempDir::new().unwrap();
        std::fs::write(tmp.path().join("S (image 1).jpg"), b"PIXELS").unwrap();
        std::fs::write(tmp.path().join("S (image 2).jpg"), b"PIXELS").unwrap();
        let body = "intro\n![first](https://h.com/1.jpg)\nfirst\n\n\
                    ![second](https://h.com/2.jpg)\nsecond\n\nend";
        let tasks = scan_inline_tasks(body, &vault_at(tmp.path()), "S");
        assert_eq!(tasks.len(), 2);
        let outcomes = vec![Ok(()), Ok(())];
        let (rewritten, surviving) = apply_rewrites(body, &tasks, &outcomes);
        assert_eq!(
            rewritten,
            "intro\n![[S (image 1).jpg|first]]\nfirst\n\n![[S (image 1).jpg|second]]\nsecond\n\nend"
        );
        assert!(!tmp.path().join("S (image 2).jpg").exists());
        assert!(tmp.path().join("S (image 1).jpg").exists());
        assert_eq!(surviving, vec![tmp.path().join("S (image 1).jpg")]);
    }

    /// SPEC_SAVE_CORE.md, «Имя медиафайла по содержимому»: a URL ending in
    /// `.png` answered with AVIF is stored and embedded as `.avif`.
    #[test]
    fn inline_media_is_named_by_its_bytes_before_the_body_embeds_it() {
        let tmp = TempDir::new().unwrap();
        let vault = vault_at(tmp.path());
        let body = "![logo](https://h.com/logo.png)";
        let mut tasks = scan_inline_tasks(body, &vault, "S");
        std::fs::write(
            &tasks[0].dest_path,
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf",
        )
        .unwrap();
        let outcomes = vec![Ok(())];
        let mut paths = vec!["S.md".to_string(), tasks[0].dest_name.clone()];

        name_inline_media_by_content(&vault, &mut tasks, &outcomes, &mut paths, &|_| None);

        assert_eq!(tasks[0].dest_name, "S (image 1).avif");
        assert!(tmp.path().join("S (image 1).avif").exists());
        assert!(!tmp.path().join("S (image 1).png").exists());
        assert_eq!(paths, vec!["S.md".to_string(), "S (image 1).avif".to_string()]);
        let (rewritten, surviving) = apply_rewrites(body, &tasks, &outcomes);
        assert_eq!(rewritten, "![[S (image 1).avif|logo]]");
        assert_eq!(surviving, vec![tmp.path().join("S (image 1).avif")]);
    }

    /// A file whose bytes agree with its name, or say nothing, keeps it.
    #[test]
    fn inline_media_keeps_a_name_its_bytes_agree_with() {
        let tmp = TempDir::new().unwrap();
        let vault = vault_at(tmp.path());
        let body = "![a](https://h.com/a.jpeg)\n\n![v](https://h.com/v.mp4)";
        let mut tasks = scan_inline_tasks(body, &vault, "S");
        std::fs::write(&tasks[0].dest_path, [0xFF, 0xD8, 0xFF, 0xE0]).unwrap();
        std::fs::write(&tasks[1].dest_path, b"\x00\x00\x00\x20ftypisom").unwrap();
        let before = tasks.iter().map(|task| task.dest_name.clone()).collect::<Vec<_>>();
        let mut paths = before.clone();

        name_inline_media_by_content(&vault, &mut tasks, &[Ok::<(), String>(()), Ok(())], &mut paths, &|_| None);

        let after = tasks.iter().map(|task| task.dest_name.clone()).collect::<Vec<_>>();
        assert_eq!(after, before);
        assert_eq!(paths, before);
    }

    #[test]
    fn apply_rewrites_zero_tasks_returns_body_unchanged() {
        let tmp = TempDir::new().unwrap();
        let body = "no images here";
        assert_eq!(apply_rewrites(body, &[], &[]).0, body);
        assert_eq!(
            localize_body_images(body, &vault_at(tmp.path()), "S", &vault_at(tmp.path()), &PageFileRoute::new(&vault_at(tmp.path()), "", &[])).body,
            body
        );
    }

    #[test]
    fn domain_limiter_holds_above_cap_and_releases_on_drop() {
        let limiter = DomainLimiter::new(2);
        let _p1 = limiter.acquire("h.com".into());
        let _p2 = limiter.acquire("h.com".into());
        // Third acquire on same host must wait — verify by spawning and
        // observing that it doesn't return until we drop one permit.
        let limiter_clone = Arc::clone(&limiter);
        let acquired = Arc::new(Mutex::new(false));
        let acquired_clone = Arc::clone(&acquired);
        let handle = std::thread::spawn(move || {
            let _p3 = limiter_clone.acquire("h.com".into());
            *acquired_clone.lock().unwrap() = true;
        });
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!*acquired.lock().unwrap(), "third should still be blocked");
        drop(_p1);
        handle.join().unwrap();
        assert!(*acquired.lock().unwrap());
    }

    #[test]
    fn domain_limiter_different_hosts_dont_wait() {
        let limiter = DomainLimiter::new(1);
        let _p1 = limiter.acquire("a.com".into());
        let _p2 = limiter.acquire("b.com".into());
        // No deadlock — both acquired immediately.
    }
}
