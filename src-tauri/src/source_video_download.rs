//! Download Media: an element's source video becomes a file in the space.
//!
//! The bundled `yt-dlp` reads the video's formats, then downloads an H.264
//! video stream up to 720p and an AAC audio stream as two files; the bundled
//! `video-mux-helper` joins them without re-encoding (Mine ships no ffmpeg).
//! When YouTube offers no separate pair, one progressive MP4 with sound is
//! taken instead. The finished file is published into the space by one atomic
//! mutation (`commands::elements::attach_downloaded_source_video`) and embedded
//! under the element's heading, as a saved post's video is. Progress,
//! cancellation and failure are reported as
//! `source-video-download` events. See `SPEC_MEDIA_ASSET_ACTIONS.md`
//! «Download Media».
//!
//! Every tool runs through `tool_process` (SPEC_DEEP_AUDIT.md, Н4): a process
//! group of its own, a time limit, `Blocked` told apart. A download belongs to
//! its element, not to the element's name: a rename or a move keeps its progress,
//! its Cancel and its video (Н4). Quitting Mine stops every download, and a
//! video already finished but not yet in its element is kept for the next launch
//! (Н3).
//!
//! A download is told apart by its element and its video
//! (SPEC_NOTE_BODY_CONTENT.md, МТ11.7): an article downloads two of its
//! videos side by side, each with its own progress, Cancel and result.
//!
//! YouTube refusing with HTTP 403 means the downloader is older than
//! YouTube's player: the job updates the downloader once
//! (`ytdlp_update`, SPEC_DEEP_AUDIT.md, Н15) and tries again; only a second
//! refusal is told. A downloader that macOS blocked, that fell silent or that
//! crashed is told in one sentence, its details in the log.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::commands::elements::{MediaAssetActionError, MediaAssetMutationResult};
use crate::domain::vault::VaultLayout;
use crate::tool_process::{Limits, RunningTools, ToolFailure};

/// Event carrying a download's state to the interface.
pub const EVENT: &str = "source-video-download";
/// The tallest picture downloaded. Higher streams cost far more space for a
/// element preview, and 720p H.264 plays everywhere macOS does.
const MAX_HEIGHT: u64 = 720;
/// Prefix of the progress lines this module asks `yt-dlp` to print.
const PROGRESS_PREFIX: &str = "MINE-PROGRESS";
/// Reading a video's formats is one request to YouTube: past this the
/// downloader is stuck, behind a system dialog or a dead connection (Н4).
const DETAILS_TIME_LIMIT: Duration = Duration::from_secs(120);
/// A download reports progress several times a second; this long without a
/// line from the downloader means it stalled (Н4). A long video keeps going as
/// long as it reports.
const DOWNLOAD_SILENCE_LIMIT: Duration = Duration::from_secs(120);
/// Joining the streams of a 720p video takes seconds to a few minutes; the
/// joiner reports nothing while it works, so its limit is the whole run.
const JOIN_TIME_LIMIT: Duration = Duration::from_secs(15 * 60);
/// The error of a step that ended because the person cancelled or Mine is
/// quitting: never shown, the job's final state says what happened.
const STOPPED: &str = "stopped";
/// YouTube refused the download again after the downloader was updated
/// (SPEC_DEEP_AUDIT.md, «Решения пользователя 14.10.2026»).
pub const REFUSED_MESSAGE: &str = "YouTube refused the download. Try again later.";
/// The downloader was blocked by macOS, fell silent, crashed or is missing:
/// one sentence for all, the details in the log.
pub const COULD_NOT_DOWNLOAD: &str = "Could not download the video.";

/// Why a step of the download ended without its result.
#[derive(Debug, Clone, PartialEq, Eq)]
enum StepError {
    /// The person cancelled or Mine is quitting.
    Stopped,
    /// YouTube answered HTTP 403: the downloader may be out of date.
    Refused,
    /// Anything else, in the words the person reads.
    Shown(String),
}

impl StepError {
    fn into_message(self) -> String {
        match self {
            Self::Stopped => STOPPED.to_owned(),
            Self::Refused => REFUSED_MESSAGE.to_owned(),
            Self::Shown(message) => message,
        }
    }
}

impl From<String> for StepError {
    fn from(message: String) -> Self {
        if message == STOPPED {
            Self::Stopped
        } else {
            Self::Shown(message)
        }
    }
}

impl From<&str> for StepError {
    fn from(message: &str) -> Self {
        Self::from(message.to_owned())
    }
}

/// What became of a finished video.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Delivered {
    /// It went into its element.
    Attached,
    /// It could not go in now and is kept; it goes in the next time the
    /// space opens. Nothing is said: there is nothing to do.
    Kept,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum DownloadState {
    /// Reading the video's formats: the length of this step is unknown.
    Preparing,
    Downloading { percent: u8 },
    Finishing,
    Done,
    Failed { message: String },
    Cancelled,
    /// The element was not there to take the video (it vanished, or was busy):
    /// the video is kept and goes in when the space opens next. The row
    /// under the player says nothing.
    Kept,
}

#[derive(Debug, Clone, Serialize)]
struct DownloadEvent {
    slug: String,
    /// The video of the element this download is of (МТ11.7).
    video_id: String,
    #[serde(flatten)]
    state: DownloadState,
}

/// The streams chosen for one video.
#[derive(Debug, Clone, PartialEq)]
pub struct FormatChoice {
    /// Format ids in download order; two ids mean video then audio.
    pub ids: Vec<String>,
    /// Expected bytes per format id, used when a stream does not report its size.
    pub sizes: Vec<(String, u64)>,
}

fn text<'a>(format: &'a serde_json::Value, key: &str) -> &'a str {
    format.get(key).and_then(serde_json::Value::as_str).unwrap_or("")
}

fn number(format: &serde_json::Value, key: &str) -> f64 {
    format.get(key).and_then(serde_json::Value::as_f64).unwrap_or(0.0)
}

fn size_of(format: &serde_json::Value) -> u64 {
    ["filesize", "filesize_approx"]
        .iter()
        .find_map(|key| format.get(*key).and_then(serde_json::Value::as_u64))
        .unwrap_or(0)
}

fn height_of(format: &serde_json::Value) -> u64 {
    format.get("height").and_then(serde_json::Value::as_u64).unwrap_or(0)
}

/// Pick the streams from `yt-dlp -J` output: the tallest H.264 MP4 video up
/// to 720p with the best stereo AAC, or failing that one progressive MP4.
pub fn choose_formats(meta: &serde_json::Value) -> Option<FormatChoice> {
    let formats = meta.get("formats")?.as_array()?;
    let direct = |format: &&serde_json::Value| text(format, "protocol") == "https";
    let video = formats
        .iter()
        .filter(direct)
        .filter(|f| text(f, "vcodec").starts_with("avc1") && text(f, "acodec") == "none" && text(f, "ext") == "mp4")
        .filter(|f| (1..=MAX_HEIGHT).contains(&height_of(f)))
        .max_by(|a, b| {
            (height_of(a), number(a, "fps") as u64, number(a, "tbr") as u64)
                .cmp(&(height_of(b), number(b, "fps") as u64, number(b, "tbr") as u64))
        });
    let audio = formats
        .iter()
        .filter(direct)
        .filter(|f| text(f, "vcodec") == "none" && text(f, "ext") == "m4a" && text(f, "acodec").starts_with("mp4a.40.2"))
        .filter(|f| f.get("audio_channels").and_then(serde_json::Value::as_u64).unwrap_or(2) <= 2)
        .max_by(|a, b| number(a, "abr").total_cmp(&number(b, "abr")));
    if let (Some(video), Some(audio)) = (video, audio) {
        let ids = vec![text(video, "format_id").to_owned(), text(audio, "format_id").to_owned()];
        let sizes = vec![(ids[0].clone(), size_of(video)), (ids[1].clone(), size_of(audio))];
        return Some(FormatChoice { ids, sizes });
    }
    let progressive = formats
        .iter()
        .filter(direct)
        .filter(|f| text(f, "vcodec").starts_with("avc1") && text(f, "acodec").starts_with("mp4a") && text(f, "ext") == "mp4")
        .filter(|f| height_of(f) <= MAX_HEIGHT)
        .max_by_key(|f| height_of(f))?;
    let id = text(progressive, "format_id").to_owned();
    Some(FormatChoice { sizes: vec![(id.clone(), size_of(progressive))], ids: vec![id] })
}

/// One progress line: `MINE-PROGRESS <format_id> <downloaded> <total> <estimate>`.
fn parse_progress(line: &str) -> Option<(String, u64, Option<u64>)> {
    let mut parts = line.strip_prefix(PROGRESS_PREFIX)?.split_whitespace();
    let id = parts.next()?.to_owned();
    let downloaded = parts.next()?.parse::<f64>().ok()? as u64;
    let total = parts.next().and_then(|value| value.parse::<f64>().ok());
    let estimate = parts.next().and_then(|value| value.parse::<f64>().ok());
    Some((id, downloaded, total.or(estimate).map(|value| value as u64)))
}

/// Progress of all streams together, from 0 to 99; 100 belongs to the finished file.
fn overall_percent(choice: &FormatChoice, done: &HashMap<String, (u64, u64)>) -> u8 {
    let mut received = 0u64;
    let mut expected = 0u64;
    for (id, size) in &choice.sizes {
        let (got, total) = done.get(id).copied().unwrap_or((0, *size));
        let total = if total > 0 { total } else { *size };
        received += got.min(total);
        expected += total;
    }
    if expected == 0 {
        return 0;
    }
    ((received * 100 / expected).min(99)) as u8
}

/// A reason from `yt-dlp`'s error output. A refusal of macOS to load the
/// downloader and a run that ended without a reason are one sentence, the
/// details in the log; a 403 is `Refused`, which updates the downloader.
fn failure_message(stderr: &str) -> StepError {
    if let ToolFailure::Blocked(detail) = crate::tool_process::classify_failure(stderr) {
        log::warn!("macOS blocked the video downloader: {detail}");
        return StepError::Shown(COULD_NOT_DOWNLOAD.to_owned());
    }
    let last_error = stderr
        .lines()
        .rev()
        .find(|line| line.starts_with("ERROR:"))
        .map(|line| line.trim_start_matches("ERROR:").trim().to_owned());
    match last_error {
        Some(error) if error.contains("Sign in to confirm") => {
            StepError::Shown("YouTube asked to sign in to confirm this is not a bot.".to_owned())
        }
        // YouTube changes its player, and a downloader older than the change
        // gets 403 for every video (SPEC_MEDIA_ASSET_ACTIONS.md, «Download
        // Media»).
        Some(error) if error.contains("403") => {
            log::warn!("YouTube refused the download: {error}");
            StepError::Refused
        }
        Some(error) => StepError::Shown(error),
        None => {
            log::warn!("the video downloader stopped without a reason: {}", stderr.trim());
            StepError::Shown(COULD_NOT_DOWNLOAD.to_owned())
        }
    }
}

/// The downloader did not run to its end: missing, blocked, silent past its
/// limit, or lost. One sentence; the details go to the log.
fn downloader_failure(failure: &ToolFailure) -> StepError {
    log::warn!("video downloader: {failure}");
    StepError::Shown(COULD_NOT_DOWNLOAD.to_owned())
}

fn blocked_message(detail: &str) -> String {
    format!("macOS blocked the bundled video downloader: {detail}")
}

/// Why a tool gave no usable answer, as the person reads it.
fn tool_failure_message(tool: &str, failure: &ToolFailure) -> String {
    match failure {
        ToolFailure::Missing(detail) => format!("The bundled {tool} could not start: {detail}"),
        ToolFailure::Blocked(detail) => blocked_message(detail),
        ToolFailure::Timeout(limit) => format!(
            "The {tool} stopped responding and was ended after {} s.",
            limit.as_secs()
        ),
        ToolFailure::Failed(detail) => format!("The {tool} failed: {detail}"),
    }
}

/// An element's file as the file system knows it: the device and the inode,
/// which a rename or a move within the volume keeps (Н4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ElementFileKey {
    pub device: u64,
    pub inode: u64,
}

impl ElementFileKey {
    /// The key of the file at `path`, if it is there.
    pub fn of(path: &Path) -> Option<Self> {
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::metadata(path).ok()?;
        Some(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }
}

/// Where a job stands. One lock holds it, so a Cancel and the start of the
/// delivery cannot both win (Е2.6).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// The tools are running.
    Downloading,
    /// The person cancelled: the tools were ended and the files go.
    Cancelled,
    /// Mine is quitting: the tools were ended; a finished video is kept (Н3).
    Quitting,
    /// The finished video is going into its element. A Cancel now comes too
    /// late: the video goes in, and the job says so.
    Delivering,
}

/// The element a job belongs to: its name now, and its file's key.
#[derive(Debug, Clone)]
struct ElementFileRef {
    slug: String,
    key: Option<ElementFileKey>,
}

struct Job {
    vault: VaultLayout,
    video_id: String,
    element: Mutex<ElementFileRef>,
    /// The job's tools. Closing them ends the one running and any started
    /// later (`RunningTools::close`).
    tools: RunningTools,
    phase: Mutex<Phase>,
    state: Mutex<DownloadState>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Job {
    fn new(vault: VaultLayout, video_id: &str, slug: &str, key: Option<ElementFileKey>) -> Self {
        Self {
            vault,
            video_id: video_id.to_owned(),
            element: Mutex::new(ElementFileRef {
                slug: slug.to_owned(),
                key,
            }),
            tools: RunningTools::new(),
            phase: Mutex::new(Phase::Downloading),
            state: Mutex::new(DownloadState::Preparing),
        }
    }

    /// The element's name now.
    fn slug(&self) -> String {
        lock(&self.element).slug.clone()
    }

    fn key(&self) -> Option<ElementFileKey> {
        lock(&self.element).key
    }

    /// The element is called `slug` now (Н4).
    fn follow(&self, slug: &str) {
        lock(&self.element).slug = slug.to_owned();
    }

    fn phase(&self) -> Phase {
        *lock(&self.phase)
    }

    fn is_running(&self) -> bool {
        lock(&self.state).is_running()
    }

    /// The person's Cancel: the download ends at whatever step it is, unless
    /// the video is already going into its element (Е2.6). Returns whether the
    /// Cancel took.
    fn cancel(&self) -> bool {
        let mut phase = lock(&self.phase);
        if *phase != Phase::Downloading {
            return false;
        }
        *phase = Phase::Cancelled;
        drop(phase);
        self.tools.close();
        true
    }

    /// Mine is quitting (Н3): the tools end; a delivery under way finishes.
    fn quit(&self) {
        let mut phase = lock(&self.phase);
        if *phase != Phase::Downloading {
            return;
        }
        *phase = Phase::Quitting;
        drop(phase);
        self.tools.close();
    }

    /// The video is finished: from here on it goes into the element, unless the
    /// job was stopped before. Returns the phase that stopped it.
    fn begin_delivery(&self) -> Result<(), Phase> {
        let mut phase = lock(&self.phase);
        match *phase {
            Phase::Downloading => {
                *phase = Phase::Delivering;
                Ok(())
            }
            stopped => Err(stopped),
        }
    }

    /// Whether the person or the exit stopped the job.
    fn stopped(&self) -> bool {
        matches!(self.phase(), Phase::Cancelled | Phase::Quitting)
    }
}

/// What a job's end shows: a video that went into its element is Done even when
/// a Cancel came during the delivery (Е2.6); a kept one says nothing; a
/// stopped job that delivered nothing is Cancelled.
fn final_state(outcome: &Result<Delivered, String>, phase: Phase) -> DownloadState {
    match (outcome, phase) {
        (Ok(Delivered::Attached), _) => DownloadState::Done,
        (Ok(Delivered::Kept), _) => DownloadState::Kept,
        (Err(_), Phase::Cancelled) => DownloadState::Cancelled,
        (Err(message), _) => DownloadState::Failed {
            message: message.clone(),
        },
    }
}

/// Whether two layouts are one space: the same folder and the same identity,
/// which names the space's derived store. A space placed at the folder of
/// another one is another space (`SPEC_AUDIT_FIXES.md`, Ф9, Б3.4).
///
/// Both layouts are what the app knew when they were made. Whether the
/// folder still holds that space on disk is asked where a result is
/// published into it (`root_guard`; Г2.2): a disconnected disk leaves the
/// open session naming a folder that is not there.
pub(crate) fn same_space(a: &VaultLayout, b: &VaultLayout) -> bool {
    a.root() == b.root() && a.derived_root() == b.derived_root()
}

/// Running and finished downloads of this session. A job belongs to an element
/// of one space: elements with the same name in two spaces are two downloads,
/// including two spaces that used one folder one after the other.
#[derive(Default)]
pub struct SourceVideoDownloads {
    jobs: Mutex<Vec<Arc<Job>>>,
    threads: Mutex<Vec<JoinHandle<()>>>,
    /// Mine is quitting: no download starts (Н3).
    quitting: AtomicBool,
}

impl SourceVideoDownloads {
    /// The job of the video `video_id` of the element `slug` in the space
    /// `vault` (МТ11.7): by the element's name, or, for an element renamed or
    /// moved outside Mine, by its file (Н4). A job found by its file follows
    /// the element's new name.
    fn job_for(&self, vault: &VaultLayout, slug: &str, video_id: &str) -> Option<Arc<Job>> {
        let jobs = lock(&self.jobs);
        let in_space = || {
            jobs.iter()
                .rev()
                .filter(|job| same_space(&job.vault, vault) && job.video_id == video_id)
        };
        if let Some(job) = in_space().find(|job| job.slug() == slug) {
            return Some(Arc::clone(job));
        }
        let key = ElementFileKey::of(&vault.element_path(slug))?;
        let job = in_space().find(|job| job.key() == Some(key))?;
        job.follow(slug);
        Some(Arc::clone(job))
    }

    /// The last known state of the download of a video of an element in the
    /// space `vault`, if one ran in this session.
    pub fn status(&self, vault: &VaultLayout, slug: &str, video_id: &str) -> Option<DownloadState> {
        let job = self.job_for(vault, slug, video_id)?;
        let state = lock(&job.state).clone();
        Some(state)
    }

    /// An element of `vault` was renamed in Mine from `from` to `to`: each of
    /// its downloads goes on under the new name (Н4).
    pub fn follow_rename(&self, vault: &VaultLayout, from: &str, to: &str) {
        let jobs = lock(&self.jobs);
        for job in jobs.iter().filter(|job| same_space(&job.vault, vault) && job.slug() == from) {
            job.follow(to);
        }
    }

    /// A new job for the video `video_id` of the element `slug`, unless one
    /// is running for that video of it. Another video of the same element is
    /// another job (МТ11.7).
    fn register(&self, vault: &VaultLayout, slug: &str, video_id: &str) -> Result<Option<Arc<Job>>, String> {
        if self.quitting.load(Ordering::SeqCst) {
            // Quitting is said only in the log (SPEC_DEEP_AUDIT.md,
            // «Решения пользователя 14.10.2026»).
            log::info!("Mine is quitting; the download of {slug} did not start");
            return Ok(None);
        }
        if self.job_for(vault, slug, video_id).is_some_and(|job| job.is_running()) {
            return Ok(None);
        }
        let job = Arc::new(Job::new(
            vault.clone(),
            video_id,
            slug,
            ElementFileKey::of(&vault.element_path(slug)),
        ));
        lock(&self.jobs).push(Arc::clone(&job));
        Ok(Some(job))
    }

    /// Start downloading the video at `source_url`, one of the videos of the
    /// element `slug`, into the space `vault`, unless it already is.
    ///
    /// # Errors
    /// `source_url` is not a YouTube video.
    pub fn start(
        &self,
        app: &AppHandle,
        vault: VaultLayout,
        slug: String,
        source_url: &str,
    ) -> Result<(), String> {
        let source = mine_core::domain::video_source::parse_youtube_source(source_url)
            .ok_or_else(|| "The element has no supported source video.".to_owned())?;
        let Some(job) = self.register(&vault, &slug, &source.video_id)? else {
            return Ok(());
        };
        emit(app, &job, DownloadState::Preparing);
        // The download keeps its space open until it ends (SPEC_TABS.md, В8).
        let lease = {
            let state = app.state::<crate::commands::state::AppState>();
            let open = state.spaces.by_root(job.vault.root());
            open.map(|space| state.spaces.lease(space.vault_id()))
        };
        let app = app.clone();
        let handle = std::thread::Builder::new()
            .name("source-video-download".into())
            .spawn(move || {
                let _lease = lease;
                let outcome = run(&app, &job);
                if job.phase() == Phase::Quitting {
                    // The windows are going; the kept video comes in at the
                    // next launch (Н3).
                    if let Err(message) = &outcome {
                        log::info!("download of {} ended with Mine: {message}", job.slug());
                    }
                    return;
                }
                report(&app, &job, final_state(&outcome, job.phase()));
            })
            .map_err(|error| error.to_string())?;
        let mut threads = lock(&self.threads);
        threads.retain(|thread| !thread.is_finished());
        threads.push(handle);
        Ok(())
    }

    /// Stop the running download of a video of an element in the space
    /// `vault`; its partial files are removed.
    pub fn cancel(&self, vault: &VaultLayout, slug: &str, video_id: &str) {
        if let Some(job) = self.job_for(vault, slug, video_id) {
            job.cancel();
        }
    }

    /// Mine is quitting (Н3): no download starts from now on, every running
    /// one stops with its process group, and this waits up to `deadline` for
    /// the jobs to clean up: working folders removed, finished videos kept.
    /// Returns how many jobs were still going at the deadline.
    pub fn shutdown(&self, deadline: Duration) -> usize {
        self.quitting.store(true, Ordering::SeqCst);
        for job in lock(&self.jobs).iter() {
            job.quit();
        }
        let threads = std::mem::take(&mut *lock(&self.threads));
        let started = Instant::now();
        let mut unfinished = 0;
        for thread in threads {
            while !thread.is_finished() && started.elapsed() < deadline {
                std::thread::sleep(SHUTDOWN_POLL);
            }
            if thread.is_finished() {
                let _ = thread.join();
            } else {
                unfinished += 1;
            }
        }
        unfinished
    }
}

/// How often a quitting app looks whether a download job has ended.
const SHUTDOWN_POLL: Duration = Duration::from_millis(25);

impl DownloadState {
    fn is_running(&self) -> bool {
        matches!(self, Self::Preparing | Self::Downloading { .. } | Self::Finishing)
    }
}

/// Record a new state and tell the interface; repeats are not re-sent.
fn report(app: &AppHandle, job: &Job, state: DownloadState) {
    {
        let mut current = lock(&job.state);
        if *current == state {
            return;
        }
        *current = state.clone();
    }
    emit(app, job, state);
}

/// Progress reaches the tabs of the job's space only, named by the element's
/// name now: an element of the same name in another space is another element
/// (SPEC_TABS.md, В21).
fn emit(app: &AppHandle, job: &Job, state: DownloadState) {
    let space = app
        .state::<crate::commands::state::AppState>()
        .spaces
        .by_root(job.vault.root());
    let Some(space) = space else {
        return;
    };
    if !space.layout().is_ok_and(|open| same_space(&open, &job.vault)) {
        return;
    }
    crate::commands::space_events::emit_to_space(
        app,
        space.vault_id(),
        EVENT,
        DownloadEvent {
            slug: job.slug(),
            video_id: job.video_id.clone(),
            state,
        },
    );
}

/// Removes the working directory whatever happens.
struct Staging(PathBuf);

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A working folder of its own for every download: two elements of one video
/// never share files (`SPEC_AUDIT_FIXES.md`, А7.1).
fn staging_dir(video_id: &str) -> PathBuf {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "mine-source-video-{video_id}-{}-{nonce}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ))
}

fn run(app: &AppHandle, job: &Job) -> Result<Delivered, String> {
    let joiner = bundled_tool(app, "video-mux-helper").ok_or("The bundled video joiner is missing.")?;
    let app_data = app.path().app_data_dir().ok();
    let (_staging, finished) = with_one_update(
        || crate::ytdlp_update::choose(app_data.as_deref(), bundled_ytdlp(app)),
        || {
            report(app, job, DownloadState::Preparing);
            update_downloader(app_data.as_deref(), job);
        },
        |ytdlp| {
            let staging = Staging(staging_dir(&job.video_id));
            let tools = Tools { ytdlp: ytdlp.to_path_buf(), joiner: joiner.clone() };
            let finished = download_to_file(job, &tools, &staging.0, |state| report(app, job, state))?;
            Ok((staging, finished))
        },
    )
    .map_err(StepError::into_message)?;
    deliver_finished(job, &finished, |slug, key, finished| {
        crate::commands::elements::attach_downloaded_source_video(app, &job.vault, slug, key, &job.video_id, finished)
    })
}

/// Run `attempt` with the downloader `locate` finds; when YouTube refuses
/// with 403, `update` the downloader once and run `attempt` again with what
/// `locate` finds then (SPEC_DEEP_AUDIT.md, Н15).
fn with_one_update<T>(
    locate: impl Fn() -> Option<PathBuf>,
    update: impl FnOnce(),
    mut attempt: impl FnMut(&Path) -> Result<T, StepError>,
) -> Result<T, StepError> {
    let downloader = || {
        locate().ok_or_else(|| {
            log::warn!("the video downloader is missing");
            StepError::Shown(COULD_NOT_DOWNLOAD.to_owned())
        })
    };
    match attempt(&downloader()?) {
        Err(StepError::Refused) => {
            update();
            attempt(&downloader()?)
        }
        other => other,
    }
}

/// Fetch the newest downloader from the project's releases into this Mac's
/// app data. Runs on the job's thread, its tools among the job's, so a
/// Cancel or the exit ends it; a failure leaves the downloader as it was
/// and is said only in the log.
fn update_downloader(app_data: Option<&Path>, job: &Job) {
    let Some(app_data) = app_data else {
        log::warn!("the video downloader was not updated: no app data folder");
        return;
    };
    let releases = crate::ytdlp_update::GitHubReleases::default();
    match crate::ytdlp_update::update(app_data, &releases, &job.tools, &|| job.stopped()) {
        Ok(crate::ytdlp_update::UpdateOutcome::Installed(version)) => {
            log::info!("video downloader updated to {version}");
        }
        Ok(crate::ytdlp_update::UpdateOutcome::Current(version)) => {
            log::info!("video downloader {version} is the newest release");
        }
        Err(error) => log::warn!("the video downloader was not updated: {error}"),
    }
}

/// A finished video goes into its element under the element's name now (Н4), or,
/// when Mine is quitting, into the space's kept list for the next launch
/// (Н3). A Cancel before this point drops it; after, it comes too late (Е2.6).
fn deliver_finished(
    job: &Job,
    finished: &Path,
    attach: impl FnOnce(&str, Option<ElementFileKey>, &Path) -> AttachOutcome,
) -> Result<Delivered, String> {
    match job.begin_delivery() {
        Ok(()) => {
            let slug = job.slug();
            let key = job.key();
            deliver_download(&job.vault, &slug, key, &job.video_id, finished, |finished| {
                attach(&slug, key, finished)
            })
        }
        Err(Phase::Quitting) => {
            keep_download(&job.vault, &job.slug(), job.key(), &job.video_id, finished)?;
            Err("Mine quit before the video went into the element; it is kept and will be added at the next launch.".to_owned())
        }
        Err(_) => Err(STOPPED.to_owned()),
    }
}

/// Hand a finished download to its element through `attach` (`SPEC_AUDIT_FIXES.md`,
/// Ф9, В3.2).
///
/// A refusal no later attempt changes (the element links another clip or has
/// its own video now) leaves the video to the job's working folder, which
/// goes. Any other failure passes: an element not found (Н4), a busy index, the
/// element edited in Obsidian between the read and the write, a folder that
/// cannot be read now. Then the video is kept for the space, as a download
/// finished for a closed space is, and attached when the space opens again;
/// the person is told nothing, the log says why (SPEC_DEEP_AUDIT.md,
/// «Решения пользователя 14.10.2026»).
pub(crate) fn deliver_download(
    vault: &VaultLayout,
    slug: &str,
    key: Option<ElementFileKey>,
    video_id: &str,
    finished: &Path,
    attach: impl FnOnce(&Path) -> AttachOutcome,
) -> Result<Delivered, String> {
    let outcome = attach(finished);
    let Err(error) = &outcome else {
        return Ok(Delivered::Attached);
    };
    if kept_fate(&outcome) == KeptFate::Settled {
        return Err(error.to_string());
    }
    match keep_download(vault, slug, key, video_id, finished) {
        Ok(()) => {
            log::info!("video for {slug} kept for the next opening of the space: {error}");
            Ok(Delivered::Kept)
        }
        Err(keeping) => Err(format!("{error}. The video could not be kept: {keeping}")),
    }
}

/// A finished download kept for a space whose folder was not reachable when
/// the download ended, whose element was not found, or that Mine quit before
/// it went in. It is attached the next time the space opens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeptDownload {
    pub slug: String,
    pub video_id: String,
    pub file: String,
    /// The element's file when the download started, to find it renamed (Н4).
    /// Absent in a list written before 13.10.2026.
    #[serde(default)]
    pub element: Option<ElementFileKey>,
}

fn kept_dir(vault: &VaultLayout) -> PathBuf {
    vault.derived_root().join("source-videos")
}

fn kept_list(vault: &VaultLayout) -> PathBuf {
    kept_dir(vault).join("kept.json")
}

/// Every change of a kept list is read, changed and written back under this
/// lock: download jobs and the adoption of kept downloads run on threads of
/// their own, and without it one writer drops what another has just added
/// (`SPEC_AUDIT_FIXES.md`, Б3.2). One lock for all spaces: changes are rare
/// and short.
static KEPT_LIST: Mutex<()> = Mutex::new(());

/// One adoption at a time: a space opened twice in quick succession must not
/// attach one kept video twice.
static ADOPTION: Mutex<()> = Mutex::new(());

/// The kept list as stored. A missing list is an empty one; an unreadable
/// one is an error, so no change is written over records it may still hold.
fn read_kept(vault: &VaultLayout) -> Result<Vec<KeptDownload>, String> {
    let path = kept_list(vault);
    match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(|mut list| {
                mine_core::legacy_names::rename_keys(&mut list, mine_core::legacy_names::KEPT_DOWNLOAD_KEYS);
                list
            })
            .and_then(serde_json::from_value)
            .map_err(|error| format!("kept video list {} is unreadable: {error}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(format!("kept video list {}: {error}", path.display())),
    }
}

/// The downloads kept for `vault`; none when the list cannot be read.
pub fn kept_downloads(vault: &VaultLayout) -> Vec<KeptDownload> {
    read_kept(vault).unwrap_or_else(|error| {
        log::warn!("{error}");
        Vec::new()
    })
}

/// Write the kept list whole and durably. It belongs to the derived store,
/// and it is what a quitting Mine writes after new source writes stopped
/// (Н3), so it does not pass the source write gate.
fn write_kept_list(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let parent = path.parent().ok_or("the kept list has no folder")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    temporary.write_all(bytes).map_err(|error| error.to_string())?;
    temporary.as_file().sync_all().map_err(|error| error.to_string())?;
    temporary.persist(path).map_err(|error| error.to_string())?;
    std::fs::File::open(parent)
        .and_then(|folder| folder.sync_all())
        .map_err(|error| error.to_string())
}

/// Move a finished video into the derived store, durably and without the
/// source write gate (see `write_kept_list`).
fn move_into_store(from: &Path, to: &Path) -> Result<(), String> {
    match std::fs::rename(from, to) {
        Ok(()) => {}
        Err(error) if error.raw_os_error() == Some(libc::EXDEV) => {
            std::fs::copy(from, to).map_err(|error| error.to_string())?;
            std::fs::File::open(to)
                .and_then(|file| file.sync_all())
                .map_err(|error| error.to_string())?;
            std::fs::remove_file(from).map_err(|error| error.to_string())?;
        }
        Err(error) => return Err(error.to_string()),
    }
    let parent = to.parent().ok_or("the kept video has no folder")?;
    std::fs::File::open(parent)
        .and_then(|folder| folder.sync_all())
        .map_err(|error| error.to_string())
}

/// Apply `change` to the kept list of `vault` as one step (see `KEPT_LIST`).
fn change_kept(vault: &VaultLayout, change: impl FnOnce(&mut Vec<KeptDownload>)) -> Result<(), String> {
    let _list = KEPT_LIST.lock().unwrap_or_else(PoisonError::into_inner);
    let mut kept = read_kept(vault)?;
    change(&mut kept);
    let bytes = serde_json::to_vec_pretty(&kept).map_err(|error| error.to_string())?;
    write_kept_list(&kept_list(vault), &bytes)
}

/// Keep a finished download in the space's derived store: it could not go
/// into its element now, and the result must not be lost (Ф9, Н3, Н4).
pub fn keep_download(
    vault: &VaultLayout,
    slug: &str,
    element: Option<ElementFileKey>,
    video_id: &str,
    finished: &Path,
) -> Result<(), String> {
    let dir = kept_dir(vault);
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let name = staging_dir(video_id)
        .file_name()
        .map(|name| format!("{}.mp4", name.to_string_lossy()))
        .ok_or("no name for the kept video")?;
    let kept_path = dir.join(&name);
    move_into_store(finished, &kept_path)?;
    let record = KeptDownload {
        slug: slug.to_owned(),
        video_id: video_id.to_owned(),
        file: name,
        element,
    };
    if let Err(error) = change_kept(vault, |kept| kept.push(record)) {
        // A video without its record would stay in the store for good, and
        // nothing would ever attach it: the download reports the failure.
        if let Err(removal) = std::fs::remove_file(&kept_path) {
            log::warn!("unlisted kept video {}: {removal}", kept_path.display());
        }
        return Err(error);
    }
    Ok(())
}

/// Take a kept download off the list of `vault`.
fn forget_kept(vault: &VaultLayout, kept: &KeptDownload) -> Result<(), String> {
    change_kept(vault, |list| list.retain(|entry| entry != kept))
}

/// What one attempt to attach a kept download means for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum KeptFate {
    /// Attached, kept again under a new record, or refused for good: the
    /// video and its record go.
    Settled,
    /// A transient failure: the video and its record stay for the next
    /// time the space opens.
    Retry,
}

/// What attaching a downloaded video to its element came to.
type AttachOutcome = Result<MediaAssetMutationResult, MediaAssetActionError>;

fn kept_fate(outcome: &AttachOutcome) -> KeptFate {
    match outcome {
        // Attached, or for a space that closed meanwhile moved to a record
        // of its own; or the element links another clip or has its own video
        // now, an answer no later attempt changes.
        Ok(_) | Err(MediaAssetActionError::InvalidMediaRef { .. }) => KeptFate::Settled,
        // An element not found (Н4), a busy index, an element edited in Obsidian
        // between the read and the write, an unreadable folder: all pass
        // (SPEC_AUDIT_FIXES.md, Б3.1).
        Err(_) => KeptFate::Retry,
    }
}

/// Act on the outcome of attaching `kept` to its element in `vault`.
pub(crate) fn settle_kept_download(vault: &VaultLayout, kept: &KeptDownload, outcome: &AttachOutcome) {
    if let Err(error) = outcome {
        log::warn!("kept video for {} not attached: {error}", kept.slug);
    }
    if kept_fate(outcome) == KeptFate::Retry {
        return;
    }
    let path = kept_dir(vault).join(&kept.file);
    match std::fs::remove_file(&path) {
        Ok(()) => {}
        // Attaching moved it into the space.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => log::warn!("kept video {}: {error}", path.display()),
    }
    if let Err(error) = forget_kept(vault, kept) {
        log::warn!("kept video list: {error}");
    }
}

/// Attach the downloads kept for the space that has just opened, in the
/// background. A kept video whose element no longer wants it is discarded; one
/// that failed for a passing reason, its element not found included, waits for
/// the next opening.
pub fn adopt_kept_downloads(app: AppHandle, vault: VaultLayout) {
    if kept_downloads(&vault).is_empty() {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("kept-source-videos".into())
        .spawn(move || {
            let _adopting = ADOPTION.lock().unwrap_or_else(PoisonError::into_inner);
            for kept in kept_downloads(&vault) {
                let path = kept_dir(&vault).join(&kept.file);
                if !path.is_file() {
                    // Attached by an earlier adoption, or lost: nothing to attach.
                    if let Err(error) = forget_kept(&vault, &kept) {
                        log::warn!("kept video list: {error}");
                    }
                    continue;
                }
                let outcome = crate::commands::elements::attach_downloaded_source_video(
                    &app,
                    &vault,
                    &kept.slug,
                    kept.element,
                    &kept.video_id,
                    &path,
                );
                settle_kept_download(&vault, &kept, &outcome);
            }
        });
    if let Err(error) = spawned {
        log::warn!("kept source videos: {error}");
    }
}

/// The downloader and the joiner, wherever they were found.
struct Tools {
    ytdlp: PathBuf,
    joiner: PathBuf,
}

/// Download the video into `staging` and return the finished MP4 there.
fn download_to_file(
    job: &Job,
    tools: &Tools,
    staging: &Path,
    mut on_state: impl FnMut(DownloadState),
) -> Result<PathBuf, StepError> {
    std::fs::create_dir_all(staging).map_err(|error| error.to_string())?;
    let watch_url = format!("https://www.youtube.com/watch?v={}", job.video_id);

    let meta = run_ytdlp(
        job,
        &tools.ytdlp,
        staging,
        &["-J", "--no-playlist", &watch_url],
        Limits { total: Some(DETAILS_TIME_LIMIT), idle: None },
        |_| {},
    )?;
    let meta: serde_json::Value =
        serde_json::from_str(&meta).map_err(|error| format!("Unreadable video details: {error}"))?;
    let choice = choose_formats(&meta).ok_or("YouTube offers no MP4 stream for this video.")?;

    let template = format!("{}/%(format_id)s.%(ext)s", staging.display());
    let progress_template = format!(
        "download:{PROGRESS_PREFIX} %(info.format_id)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s"
    );
    let selection = choice.ids.join(",");
    let mut received: HashMap<String, (u64, u64)> = HashMap::new();
    run_ytdlp(
        job,
        &tools.ytdlp,
        staging,
        &[
            "--no-playlist", "--no-mtime", "--no-part", "--newline",
            "-f", &selection, "-o", &template,
            "--progress-template", &progress_template,
            &watch_url,
        ],
        Limits { total: None, idle: Some(DOWNLOAD_SILENCE_LIMIT) },
        |line| {
            if let Some((id, got, total)) = parse_progress(line) {
                received.insert(id, (got, total.unwrap_or(0)));
                on_state(DownloadState::Downloading { percent: overall_percent(&choice, &received) });
            }
        },
    )?;

    // The format filters guarantee these extensions: MP4 video, M4A audio.
    let file_for = |index: usize| {
        let extension = if choice.ids.len() == 2 && index == 1 { "m4a" } else { "mp4" };
        staging.join(format!("{}.{extension}", choice.ids[index]))
    };
    if choice.ids.len() == 1 {
        return Ok(file_for(0));
    }
    on_state(DownloadState::Finishing);
    let joined = staging.join("joined.mp4");
    // The real length comes from the source: AVFoundation doubles it for
    // YouTube's fragmented files.
    let seconds = meta
        .get("duration")
        .and_then(serde_json::Value::as_f64)
        .filter(|seconds| *seconds > 0.0)
        .ok_or("YouTube did not report the video's length.")?;
    Ok(join_streams(job, &tools.joiner, staging, &[file_for(0), file_for(1)], &joined, seconds)?)
}

/// Join the video and audio files into `output` with the `helper`. A long
/// video takes a while: the helper is one of the job's tools, which a cancel
/// ends at any moment, like the download (`SPEC_AUDIT_FIXES.md`, А7.5, Б3.3).
fn join_streams(
    job: &Job,
    helper: &Path,
    temp: &Path,
    streams: &[PathBuf],
    output: &Path,
    seconds: f64,
) -> Result<PathBuf, String> {
    if job.stopped() {
        return Err(STOPPED.into());
    }
    let mut command = Command::new(helper);
    command.args(streams).arg(output).arg(seconds.to_string()).env("TMPDIR", temp);
    let outcome = crate::tool_process::run_lines(
        &mut command,
        Limits { total: Some(JOIN_TIME_LIMIT), idle: None },
        &job.tools,
        |_| {},
    );
    if job.stopped() {
        return Err(STOPPED.into());
    }
    match outcome {
        Ok(exit) if exit.success => Ok(output.to_path_buf()),
        Ok(exit) => Err(format!("Could not join video and sound: {}", exit.stderr.trim())),
        Err(failure) => Err(tool_failure_message("video joiner", &failure)),
    }
}

/// Run `yt-dlp` under `limits` as one of the job's tools, feeding stdout
/// lines to `on_line`; returns all of stdout. `temp` is the job's working
/// folder, the tool's `TMPDIR`: whatever it writes there goes with the job.
fn run_ytdlp(
    job: &Job,
    ytdlp: &Path,
    temp: &Path,
    args: &[&str],
    limits: Limits,
    on_line: impl FnMut(&str),
) -> Result<String, StepError> {
    if job.stopped() {
        return Err(StepError::Stopped);
    }
    let mut command = Command::new(ytdlp);
    command.args(args).env("PATH", tool_search_path()).env("TMPDIR", temp);
    let outcome = crate::tool_process::run_lines(&mut command, limits, &job.tools, on_line);
    if job.stopped() {
        return Err(StepError::Stopped);
    }
    match outcome {
        Ok(exit) if exit.success => Ok(exit.stdout),
        Ok(exit) => Err(failure_message(&exit.stderr)),
        Err(failure) => Err(downloader_failure(&failure)),
    }
}

/// `yt-dlp` solves YouTube's player challenges with Deno when one is
/// installed; the app's own PATH is minimal, so the usual places are added.
fn tool_search_path() -> String {
    let mut dirs = vec!["/opt/homebrew/bin".to_owned(), "/usr/local/bin".to_owned()];
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(format!("{home}/.deno/bin"));
    }
    dirs.push(std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".into()));
    dirs.join(":")
}

/// The launcher of the bundled unpacked `yt-dlp` (SPEC_ONBOARDING.md, О8.1),
/// or in development the one `bun run fetch:ytdlp` staged. An updated copy
/// in the app data is taken over it when newer (`ytdlp_update::choose`).
fn bundled_ytdlp(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(crate::tool_process::ytdlp_in(&resources.join("binaries")));
    }
    candidates.push(crate::tool_process::ytdlp_in(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"),
    ));
    candidates.into_iter().find(|path| path.is_file())
}

/// A binary shipped in the bundle's `binaries/`, or in the source tree during development.
fn bundled_tool(app: &AppHandle, name: &str) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(resources.join("binaries").join(name));
        candidates.push(resources.join(name));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries").join(name));
    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn job() -> Job {
        Job::new(VaultLayout::new(PathBuf::from("/space")), "9KDDhAOyv9k", "Elements/Film", None)
    }

    /// A cancel must end the job's wait well before a 30 second process would.
    const CANCEL_DEADLINE: Duration = Duration::from_secs(5);
    /// Long enough for the waiting thread to be inside its tool.
    const WAITING: Duration = Duration::from_millis(300);

    fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, <std::fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o755))
            .unwrap();
        path
    }

    #[test]
    fn a_cancel_before_the_tool_starts_still_ends_it() {
        let dir = tempfile::tempdir().unwrap();
        let sleeper = script(dir.path(), "sleeper", "exec /bin/sleep 30");
        let job = job();
        assert!(job.cancel());
        let started = Instant::now();
        let outcome = run_ytdlp(&job, &sleeper, dir.path(), &[], Limits { total: None, idle: None }, |_| {});
        assert_eq!(outcome, Err(StepError::Stopped));
        assert!(started.elapsed() < CANCEL_DEADLINE);
    }

    /// Б3.3: a cancelled join returns at once, not when the joiner is done.
    #[test]
    fn a_cancelled_join_returns_before_the_joiner_finishes() {
        let dir = tempfile::tempdir().unwrap();
        let joiner = script(dir.path(), "joiner", "exec /bin/sleep 30");
        let job = job();
        let started = Instant::now();
        let outcome = std::thread::scope(|scope| {
            let joining = scope.spawn(|| {
                join_streams(&job, &joiner, dir.path(), &[dir.path().join("v.mp4")], &dir.path().join("joined.mp4"), 19.0)
            });
            std::thread::sleep(WAITING);
            job.cancel();
            joining.join().unwrap()
        });
        assert_eq!(outcome, Err(STOPPED.to_owned()));
        assert!(started.elapsed() < CANCEL_DEADLINE, "{:?}", started.elapsed());
    }

    /// Like the bundled `yt-dlp`, a launcher whose second process holds
    /// stdout: the cancel reaches both, and the read ends.
    #[test]
    fn a_cancel_reaches_the_process_the_downloader_started() {
        let dir = tempfile::tempdir().unwrap();
        let job = job();
        let started = Instant::now();
        let outcome = std::thread::scope(|scope| {
            let running = scope.spawn(|| {
                run_ytdlp(&job, Path::new("/bin/sh"), dir.path(), &["-c", "/bin/sleep 30 & wait"], Limits { total: None, idle: None }, |_| {})
            });
            std::thread::sleep(WAITING);
            job.cancel();
            running.join().unwrap()
        });
        assert_eq!(outcome, Err(StepError::Stopped));
        assert!(started.elapsed() < CANCEL_DEADLINE, "{:?}", started.elapsed());
    }

    /// A process group that ignores `SIGTERM` is stopped all the same.
    #[test]
    fn a_process_group_that_ignores_termination_is_still_stopped() {
        let dir = tempfile::tempdir().unwrap();
        let job = job();
        let started = Instant::now();
        let outcome = std::thread::scope(|scope| {
            let running = scope.spawn(|| {
                run_ytdlp(&job, Path::new("/bin/sh"), dir.path(), &["-c", "trap '' TERM; /bin/sleep 30 & wait"], Limits { total: None, idle: None }, |_| {})
            });
            std::thread::sleep(WAITING);
            job.cancel();
            running.join().unwrap()
        });
        assert_eq!(outcome, Err(StepError::Stopped));
        assert!(started.elapsed() < CANCEL_DEADLINE, "{:?}", started.elapsed());
    }

    /// Е2.4: a downloader that stops reporting is ended at its limit and says
    /// so, instead of holding the job for good: one sentence for the person,
    /// the limit in the log (decision of 14.10.2026).
    #[test]
    fn a_silent_downloader_is_ended_at_its_limit() {
        let capture = crate::test_log::capture();
        let dir = tempfile::tempdir().unwrap();
        let job = job();
        let started = Instant::now();
        let outcome = run_ytdlp(
            &job,
            Path::new("/bin/sh"),
            dir.path(),
            &["-c", "echo MINE-PROGRESS 1 0 10 NA; /bin/sleep 30"],
            Limits { total: None, idle: Some(Duration::from_millis(500)) },
            |_| {},
        );
        assert_eq!(outcome.map_err(StepError::into_message), Err("Could not download the video.".to_owned()));
        assert!(started.elapsed() < CANCEL_DEADLINE, "{:?}", started.elapsed());
        let warnings = capture.warnings();
        assert!(warnings.iter().any(|line| line.contains("did not finish within")), "{warnings:?}");
    }

    /// Е2.4: macOS refusing to load the downloader is the same one sentence;
    /// the refusal itself is in the log.
    #[test]
    fn a_downloader_macos_refuses_is_told_apart() {
        let capture = crate::test_log::capture();
        let dir = tempfile::tempdir().unwrap();
        let job = job();
        let outcome = run_ytdlp(
            &job,
            Path::new("/bin/sh"),
            dir.path(),
            &["-c", "echo \"[PYI-1:ERROR] Failed to load Python shared library: library load disallowed by system policy\" >&2; exit 1"],
            Limits { total: Some(CANCEL_DEADLINE), idle: None },
            |_| {},
        );
        assert_eq!(outcome.map_err(StepError::into_message), Err("Could not download the video.".to_owned()));
        let warnings = capture.warnings();
        assert!(warnings.iter().any(|line| line.contains("macOS blocked the video downloader")), "{warnings:?}");
    }

    /// A downloader YouTube refuses with 403 the first time, and one that
    /// works after the update: the 403 leads to exactly one update and
    /// one more run, with the downloader found after the update.
    #[test]
    fn a_403_updates_the_downloader_once_and_tries_again() {
        let dir = tempfile::tempdir().unwrap();
        let old = script(dir.path(), "old", "echo 'ERROR: unable to download video data: HTTP Error 403: Forbidden' >&2; exit 1");
        let new = script(dir.path(), "new", "echo '{\"ok\":true}'");
        let job = job();
        let current = std::cell::RefCell::new(old.clone());
        let updates = std::cell::Cell::new(0);
        let mut runs = Vec::new();
        let outcome = with_one_update(
            || Some(current.borrow().clone()),
            || {
                updates.set(updates.get() + 1);
                *current.borrow_mut() = new.clone();
            },
            |ytdlp| {
                runs.push(ytdlp.to_path_buf());
                run_ytdlp(&job, ytdlp, dir.path(), &[], Limits { total: Some(CANCEL_DEADLINE), idle: None }, |_| {})
            },
        );
        assert_eq!(outcome.map(|out| out.trim().to_owned()), Ok("{\"ok\":true}".to_owned()));
        assert_eq!(updates.get(), 1);
        assert_eq!(runs, vec![old, new]);
    }

    /// When YouTube refuses again after the update, that is what the person
    /// reads; there is no third run and no second update.
    #[test]
    fn a_403_after_the_update_says_youtube_refused() {
        let dir = tempfile::tempdir().unwrap();
        let refused = script(dir.path(), "refused", "echo 'ERROR: HTTP Error 403: Forbidden' >&2; exit 1");
        let job = job();
        let updates = std::cell::Cell::new(0);
        let runs = std::cell::Cell::new(0);
        let outcome = with_one_update(
            || Some(refused.clone()),
            || updates.set(updates.get() + 1),
            |ytdlp| {
                runs.set(runs.get() + 1);
                run_ytdlp(&job, ytdlp, dir.path(), &[], Limits { total: Some(CANCEL_DEADLINE), idle: None }, |_| {})
            },
        );
        assert_eq!(
            outcome.map_err(StepError::into_message),
            Err("YouTube refused the download. Try again later.".to_owned())
        );
        assert_eq!((updates.get(), runs.get()), (1, 2));
    }

    /// Any other failure is said at once: no update, no second run.
    #[test]
    fn only_a_403_updates_the_downloader() {
        let dir = tempfile::tempdir().unwrap();
        let unavailable = script(dir.path(), "unavailable", "echo 'ERROR: Video unavailable' >&2; exit 1");
        let job = job();
        let updates = std::cell::Cell::new(0);
        let outcome = with_one_update(
            || Some(unavailable.clone()),
            || updates.set(updates.get() + 1),
            |ytdlp| run_ytdlp(&job, ytdlp, dir.path(), &[], Limits { total: Some(CANCEL_DEADLINE), idle: None }, |_| {}),
        );
        assert_eq!(outcome, Err(StepError::Shown("Video unavailable".to_owned())));
        assert_eq!(updates.get(), 0);
        // No downloader at all is the one sentence too.
        let missing: Result<(), StepError> = with_one_update(|| None, || {}, |_| Ok(()));
        assert_eq!(missing.map_err(StepError::into_message), Err("Could not download the video.".to_owned()));
    }

    /// The bundled unpacked `yt-dlp` from `binaries/`, stopped while it waits
    /// for input: its whole process group ends, and it unpacked nothing, in
    /// the job's folder or in the system temporary folder (SPEC_ONBOARDING.md,
    /// О8.1). Run by hand with
    /// `cargo test -p mine --lib bundled_downloader -- --ignored`.
    #[test]
    #[ignore = "needs the bundled yt-dlp in binaries/"]
    fn a_stopped_bundled_downloader_ends_whole_and_unpacks_nothing() {
        const UNPACKED_PREFIX: &str = "_MEI";
        let unpacked = |folder: &Path| -> std::collections::BTreeSet<std::ffi::OsString> {
            std::fs::read_dir(folder)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .filter(|name| name.to_string_lossy().starts_with(UNPACKED_PREFIX))
                .collect()
        };
        let system_before = unpacked(&std::env::temp_dir());
        let folder = tempfile::tempdir().unwrap();
        let ytdlp = crate::tool_process::ytdlp_in(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"));
        let job = job();
        let outcome = std::thread::scope(|scope| {
            let running = scope.spawn(|| {
                run_ytdlp(&job, &ytdlp, folder.path(), &["--simulate", "-a", "/dev/stdin"], Limits { total: None, idle: None }, |_| {})
            });
            // Long enough for Python to start.
            std::thread::sleep(CANCEL_DEADLINE / 2);
            assert!(unpacked(folder.path()).is_empty(), "the downloader unpacked into its folder");
            job.cancel();
            running.join().unwrap()
        });
        assert_eq!(outcome, Err(StepError::Stopped));
        assert_eq!(job.tools.count(), 0, "a process of the group survived");
        assert_eq!(unpacked(&std::env::temp_dir()), system_before);
    }

    #[test]
    fn every_download_works_in_its_own_folder() {
        assert_ne!(staging_dir("abc"), staging_dir("abc"));
    }

    fn space_in(dir: &Path) -> VaultLayout {
        VaultLayout::with_derived_root(dir.join("space"), dir.join("derived"))
    }

    /// Б3.4: a space that took the folder of another one is another space,
    /// and so is each element's download there.
    #[test]
    fn two_spaces_at_one_folder_are_two_spaces() {
        let first = VaultLayout::with_derived_root(PathBuf::from("/space"), PathBuf::from("/vaults/a"));
        let second = VaultLayout::with_derived_root(PathBuf::from("/space"), PathBuf::from("/vaults/b"));
        assert!(same_space(&first, &first.clone()));
        assert!(!same_space(&first, &second));
        let downloads = SourceVideoDownloads::default();
        downloads.register(&first, "Film", "9KDDhAOyv9k").unwrap().unwrap();
        assert!(downloads.status(&first, "Film", "9KDDhAOyv9k").is_some());
        assert!(downloads.status(&second, "Film", "9KDDhAOyv9k").is_none());
    }

    /// Е2.3 (Н4): an element renamed in Mine, or renamed or moved outside it,
    /// keeps its download: progress and Cancel follow the new name.
    #[test]
    fn a_renamed_element_keeps_its_download() {
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        std::fs::create_dir_all(vault.root().join("Elements")).unwrap();
        std::fs::write(vault.element_path("Elements/Film"), b"# Film\n").unwrap();
        let downloads = SourceVideoDownloads::default();
        let job = downloads.register(&vault, "Elements/Film", "9KDDhAOyv9k").unwrap().unwrap();
        *lock(&job.state) = DownloadState::Downloading { percent: 40 };

        // Renamed in Mine.
        std::fs::rename(vault.element_path("Elements/Film"), vault.element_path("Elements/Movie")).unwrap();
        downloads.follow_rename(&vault, "Elements/Film", "Elements/Movie");
        assert_eq!(
            downloads.status(&vault, "Elements/Movie", "9KDDhAOyv9k"),
            Some(DownloadState::Downloading { percent: 40 })
        );
        assert_eq!(job.slug(), "Elements/Movie");

        // Moved outside Mine: found by its file.
        std::fs::create_dir_all(vault.root().join("Archive")).unwrap();
        std::fs::rename(vault.element_path("Elements/Movie"), vault.element_path("Archive/Movie")).unwrap();
        assert_eq!(
            downloads.status(&vault, "Archive/Movie", "9KDDhAOyv9k"),
            Some(DownloadState::Downloading { percent: 40 })
        );
        assert_eq!(job.slug(), "Archive/Movie", "events name the element as it is called now");
        // A new download of the same element is not started beside it.
        assert!(downloads.register(&vault, "Archive/Movie", "9KDDhAOyv9k").unwrap().is_none());
        downloads.cancel(&vault, "Archive/Movie", "9KDDhAOyv9k");
        assert_eq!(job.phase(), Phase::Cancelled);
    }

    /// МТ11.7: one article downloads two of its videos side by side. Each
    /// has its own state and its own Cancel; a second download of a video
    /// that is already going does not start; a rename of the article carries
    /// both; and each event names its video.
    #[test]
    fn two_videos_of_one_article_download_side_by_side() {
        const FIRST: &str = "dQw4w9WgXcQ";
        const SECOND: &str = "9KDDhAOyv9k";
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        std::fs::create_dir_all(vault.root().join("Elements")).unwrap();
        std::fs::write(vault.element_path("Elements/Article"), b"# Article\n").unwrap();
        let downloads = SourceVideoDownloads::default();

        let first = downloads.register(&vault, "Elements/Article", FIRST).unwrap().unwrap();
        let second = downloads
            .register(&vault, "Elements/Article", SECOND)
            .unwrap()
            .expect("the second video of the article starts beside the first");
        assert!(downloads.register(&vault, "Elements/Article", FIRST).unwrap().is_none());
        assert!(downloads.register(&vault, "Elements/Article", SECOND).unwrap().is_none());

        *lock(&first.state) = DownloadState::Downloading { percent: 10 };
        *lock(&second.state) = DownloadState::Downloading { percent: 70 };
        assert_eq!(
            downloads.status(&vault, "Elements/Article", FIRST),
            Some(DownloadState::Downloading { percent: 10 })
        );
        assert_eq!(
            downloads.status(&vault, "Elements/Article", SECOND),
            Some(DownloadState::Downloading { percent: 70 })
        );
        assert_eq!(downloads.status(&vault, "Elements/Article", "abcdefghijk"), None);

        // Renamed in Mine, then moved outside it: both downloads follow.
        std::fs::rename(vault.element_path("Elements/Article"), vault.element_path("Elements/Essay")).unwrap();
        downloads.follow_rename(&vault, "Elements/Article", "Elements/Essay");
        assert_eq!((first.slug(), second.slug()), ("Elements/Essay".to_owned(), "Elements/Essay".to_owned()));
        std::fs::create_dir_all(vault.root().join("Archive")).unwrap();
        std::fs::rename(vault.element_path("Elements/Essay"), vault.element_path("Archive/Essay")).unwrap();
        assert_eq!(
            downloads.status(&vault, "Archive/Essay", SECOND),
            Some(DownloadState::Downloading { percent: 70 })
        );
        assert_eq!(
            downloads.status(&vault, "Archive/Essay", FIRST),
            Some(DownloadState::Downloading { percent: 10 })
        );

        // A Cancel ends the one video it names.
        downloads.cancel(&vault, "Archive/Essay", FIRST);
        assert_eq!(first.phase(), Phase::Cancelled);
        assert_eq!(second.phase(), Phase::Downloading);

        let event = serde_json::to_value(DownloadEvent {
            slug: second.slug(),
            video_id: second.video_id.clone(),
            state: DownloadState::Downloading { percent: 70 },
        })
        .unwrap();
        assert_eq!(
            event,
            serde_json::json!({ "slug": "Archive/Essay", "video_id": SECOND, "state": "downloading", "percent": 70 })
        );
    }

    fn finished_video(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, name.as_bytes()).unwrap();
        path
    }

    /// Е2.6: a Cancel that comes while the video goes into the element does not
    /// stop it, and the job says Done.
    #[test]
    fn a_cancel_during_the_delivery_comes_too_late() {
        let dir = tempfile::tempdir().unwrap();
        let job = job();
        let finished = finished_video(dir.path(), "joined.mp4");
        let outcome = deliver_finished(&job, &finished, |_, _, _| {
            assert!(!job.cancel(), "the Cancel took while the video went in");
            Ok(MediaAssetMutationResult { media_ref: "Film.mp4".into(), new_media_ref: None, affected_slugs: vec![] })
        });
        assert_eq!(final_state(&outcome, job.phase()), DownloadState::Done);
        // A Cancel before the delivery drops the video.
        let cancelled = super::tests::job();
        assert!(cancelled.cancel());
        let outcome = deliver_finished(&cancelled, &finished, |_, _, _| panic!("a cancelled video went in"));
        assert_eq!(final_state(&outcome, cancelled.phase()), DownloadState::Cancelled);
    }

    /// Е2.2 (Н3): quitting stops a running download with its process group
    /// and removes its working folder; a video finished but not yet in its
    /// element is kept for the next launch instead.
    #[test]
    fn quitting_stops_downloads_and_keeps_a_finished_video() {
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        let downloads = SourceVideoDownloads::default();
        let running = downloads.register(&vault, "Elements/Film", "9KDDhAOyv9k").unwrap().unwrap();
        let staging_path = dir.path().join("staging");
        let thread = {
            let running = Arc::clone(&running);
            let staging_path = staging_path.clone();
            std::thread::spawn(move || {
                let staging = Staging(staging_path);
                std::fs::create_dir_all(&staging.0).unwrap();
                run_ytdlp(&running, Path::new("/bin/sh"), &staging.0, &["-c", "/bin/sleep 30"], Limits { total: None, idle: None }, |_| {})
            })
        };
        lock(&downloads.threads).push(std::thread::spawn(move || {
            let _ = thread.join();
        }));
        let finishing = downloads.register(&vault, "Elements/Other", "abcdefghijk").unwrap().unwrap();
        std::thread::sleep(WAITING);

        let started = Instant::now();
        assert_eq!(downloads.shutdown(CANCEL_DEADLINE), 0, "a download outlived the exit");
        assert!(started.elapsed() < CANCEL_DEADLINE);
        assert!(!staging_path.exists(), "the working folder stayed");
        assert_eq!(running.tools.count(), 0);

        // The other job had its video when Mine quit: it is kept, not attached.
        let finished = finished_video(dir.path(), "joined.mp4");
        let outcome = deliver_finished(&finishing, &finished, |_, _, _| panic!("attached while quitting"));
        assert!(outcome.is_err());
        let kept = kept_downloads(&vault);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].slug, "Elements/Other");
        assert!(kept_dir(&vault).join(&kept[0].file).is_file());
        // And nothing starts any more; that is said only in the log.
        let capture = crate::test_log::capture();
        assert!(downloads.register(&vault, "Elements/Third", "9KDDhAOyv9k").unwrap().is_none());
        assert!(downloads.status(&vault, "Elements/Third", "9KDDhAOyv9k").is_none());
        assert!(capture.lines().iter().any(|(_, line)| line.contains("Mine is quitting")));
    }

    /// Н4: an element not found keeps its video for the next opening, and the
    /// person is told nothing (decision of 14.10.2026).
    #[test]
    fn an_element_not_found_keeps_the_video() {
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        let finished = finished_video(dir.path(), "joined.mp4");
        let outcome = deliver_download(&vault, "Elements/Film", None, "9KDDhAOyv9k", &finished, |_| {
            Err(MediaAssetActionError::Internal { message: "the element of this download was not found".into() })
        });
        assert_eq!(outcome, Ok(Delivered::Kept));
        assert_eq!(final_state(&outcome, Phase::Delivering), DownloadState::Kept);
        assert_eq!(serde_json::to_value(DownloadState::Kept).unwrap(), serde_json::json!({ "state": "kept" }));
        let kept = kept_downloads(&vault);
        assert_eq!(kept.len(), 1);
        assert!(kept_dir(&vault).join(&kept[0].file).is_file());
    }

    #[test]
    fn a_kept_download_is_listed_for_its_space() {
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        let finished = dir.path().join("joined.mp4");
        std::fs::write(&finished, b"video").unwrap();
        let key = Some(ElementFileKey { device: 1, inode: 2 });
        keep_download(&vault, "Elements/Film", key, "9KDDhAOyv9k", &finished).unwrap();
        let kept = kept_downloads(&vault);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].slug, "Elements/Film");
        assert_eq!(kept[0].element, key);
        assert_eq!(std::fs::read(kept_dir(&vault).join(&kept[0].file)).unwrap(), b"video");
        assert!(!finished.exists());
    }

    /// A list written before elements had keys still reads.
    #[test]
    fn a_kept_list_without_element_keys_reads() {
        let kept: Vec<KeptDownload> =
            serde_json::from_str(r#"[{"slug":"Elements/Film","video_id":"9KDDhAOyv9k","file":"a.mp4"}]"#).unwrap();
        assert_eq!(kept[0].element, None);
    }

    /// A kept list written before 25.11.2026 names the file key of its
    /// element by the old key (SPEC_ELEMENT_NAMING.md, ЭН5); it reads, and
    /// the list is written with `element`.
    #[test]
    fn a_kept_list_with_the_old_name_of_its_element_key_reads() {
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        let (old, new) = mine_core::legacy_names::KEPT_DOWNLOAD_KEYS[0];
        std::fs::create_dir_all(kept_dir(&vault)).unwrap();
        std::fs::write(
            kept_list(&vault),
            format!(r#"[{{"slug":"Elements/Film","video_id":"9KDDhAOyv9k","file":"a.mp4","{old}":{{"device":1,"inode":2}}}}]"#),
        )
        .unwrap();
        let kept = read_kept(&vault).unwrap();
        assert_eq!(kept[0].element, Some(ElementFileKey { device: 1, inode: 2 }));
        let written = serde_json::to_value(&kept).unwrap();
        assert!(written[0].get(new).is_some() && written[0].get(old).is_none());
    }

    /// Б3.2: downloads that end at once all stay on the list.
    #[test]
    fn downloads_kept_at_the_same_time_are_all_listed() {
        const DOWNLOADS: usize = 16;
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        let finished: Vec<PathBuf> =
            (0..DOWNLOADS).map(|index| finished_video(dir.path(), &format!("video-{index}.mp4"))).collect();
        let start = std::sync::Barrier::new(DOWNLOADS);
        std::thread::scope(|scope| {
            for (index, file) in finished.iter().enumerate() {
                let (vault, start) = (&vault, &start);
                scope.spawn(move || {
                    start.wait();
                    keep_download(vault, &format!("Elements/Film {index}"), None, "9KDDhAOyv9k", file).unwrap();
                });
            }
        });
        let kept = kept_downloads(&vault);
        assert_eq!(kept.len(), DOWNLOADS);
        for entry in &kept {
            assert!(kept_dir(&vault).join(&entry.file).is_file(), "{}", entry.file);
        }
    }

    /// Б3.2: an adoption that takes attached videos off the list keeps the
    /// ones a download adds meanwhile.
    #[test]
    fn taking_videos_off_the_list_keeps_the_ones_added_meanwhile() {
        const EACH: usize = 8;
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        for index in 0..EACH {
            keep_download(&vault, &format!("Elements/Old {index}"), None, "9KDDhAOyv9k", &finished_video(dir.path(), &format!("old-{index}.mp4")))
                .unwrap();
        }
        let old = kept_downloads(&vault);
        let fresh: Vec<PathBuf> =
            (0..EACH).map(|index| finished_video(dir.path(), &format!("new-{index}.mp4"))).collect();
        let start = std::sync::Barrier::new(EACH * 2);
        std::thread::scope(|scope| {
            for (index, (entry, file)) in old.iter().zip(&fresh).enumerate() {
                let (vault, start) = (&vault, &start);
                scope.spawn(move || {
                    start.wait();
                    forget_kept(vault, entry).unwrap();
                });
                scope.spawn(move || {
                    start.wait();
                    keep_download(vault, &format!("Elements/New {index}"), None, "9KDDhAOyv9k", file).unwrap();
                });
            }
        });
        let mut slugs: Vec<String> = kept_downloads(&vault).into_iter().map(|entry| entry.slug).collect();
        slugs.sort();
        let mut expected: Vec<String> = (0..EACH).map(|index| format!("Elements/New {index}")).collect();
        expected.sort();
        assert_eq!(slugs, expected);
    }

    /// Б3.1: a passing failure keeps the video and its record for the next
    /// opening; a refusal for good removes both.
    #[test]
    fn only_a_final_answer_removes_a_kept_video() {
        let dir = tempfile::tempdir().unwrap();
        let vault = space_in(dir.path());
        keep_download(&vault, "Elements/Film", None, "9KDDhAOyv9k", &finished_video(dir.path(), "joined.mp4")).unwrap();
        let kept = kept_downloads(&vault).remove(0);
        let file = kept_dir(&vault).join(&kept.file);

        for passing in [
            "database is locked",
            "'Elements/Film.md' changed outside Mine; nothing was written",
            "the element of this download was not found",
        ] {
            settle_kept_download(&vault, &kept, &Err(MediaAssetActionError::Internal { message: passing.into() }));
            assert_eq!(kept_downloads(&vault), vec![kept.clone()], "{passing}");
            assert!(file.is_file(), "{passing}");
        }

        settle_kept_download(
            &vault,
            &kept,
            &Err(MediaAssetActionError::InvalidMediaRef { reason: "the element no longer links to this video".into() }),
        );
        assert!(kept_downloads(&vault).is_empty());
        assert!(!file.exists());
    }

    // Formats as `yt-dlp -J` listed them for a YouTube video on 27.09.2026.
    fn meta() -> serde_json::Value {
        json!({ "formats": [
            { "format_id": "139", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.5", "abr": 48.8, "protocol": "https", "filesize": 3_871_021 },
            { "format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 129.5, "audio_channels": 2, "protocol": "https", "filesize": 10_271_496 },
            { "format_id": "258", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 387.9, "audio_channels": 6, "protocol": "https", "filesize": 30_767_611 },
            { "format_id": "134", "ext": "mp4", "vcodec": "avc1.4d401e", "acodec": "none", "height": 360, "fps": 30, "protocol": "https", "filesize": 18_294_110 },
            { "format_id": "18", "ext": "mp4", "vcodec": "avc1.42001E", "acodec": "mp4a.40.2", "height": 360, "protocol": "https", "filesize_approx": 28_526_904 },
            { "format_id": "298", "ext": "mp4", "vcodec": "avc1.4d4020", "acodec": "none", "height": 720, "fps": 60, "protocol": "https", "filesize": 150_524_867 },
            { "format_id": "136", "ext": "mp4", "vcodec": "avc1.4d401f", "acodec": "none", "height": 720, "fps": 30, "protocol": "https", "filesize": 33_500_000 },
            { "format_id": "299", "ext": "mp4", "vcodec": "avc1.64002a", "acodec": "none", "height": 1080, "fps": 60, "protocol": "https", "filesize": 257_619_653 },
            { "format_id": "303", "ext": "webm", "vcodec": "vp9", "acodec": "none", "height": 1080, "protocol": "https" },
            { "format_id": "hls-720", "ext": "mp4", "vcodec": "avc1.4d401f", "acodec": "none", "height": 720, "fps": 60, "protocol": "m3u8_native" }
        ]})
    }

    #[test]
    fn picks_the_tallest_h264_up_to_720p_and_stereo_aac() {
        let choice = choose_formats(&meta()).expect("formats");
        assert_eq!(choice.ids, vec!["298", "140"]);
        assert_eq!(choice.sizes, vec![("298".into(), 150_524_867), ("140".into(), 10_271_496)]);
    }

    #[test]
    fn falls_back_to_one_progressive_mp4_without_a_separate_pair() {
        let mut meta = meta();
        meta["formats"].as_array_mut().unwrap().retain(|f| f["format_id"] != "140" && f["format_id"] != "258");
        let choice = choose_formats(&meta).expect("formats");
        assert_eq!(choice.ids, vec!["18"]);
        assert_eq!(choice.sizes, vec![("18".into(), 28_526_904)]);
    }

    #[test]
    fn refuses_a_video_without_any_mp4_stream() {
        let meta = json!({ "formats": [{ "format_id": "303", "ext": "webm", "vcodec": "vp9", "acodec": "none", "height": 1080, "protocol": "https" }] });
        assert_eq!(choose_formats(&meta), None);
    }

    #[test]
    fn reads_progress_lines_with_missing_totals() {
        assert_eq!(parse_progress("MINE-PROGRESS 298 1024 2048 NA"), Some(("298".into(), 1024, Some(2048))));
        assert_eq!(parse_progress("MINE-PROGRESS 140 512 NA 1000.5"), Some(("140".into(), 512, Some(1000))));
        assert_eq!(parse_progress("MINE-PROGRESS 140 512 NA NA"), Some(("140".into(), 512, None)));
        assert_eq!(parse_progress("[download] 12.3% of 10MiB"), None);
    }

    #[test]
    fn overall_progress_weighs_streams_by_size_and_stops_short_of_done() {
        let choice = FormatChoice {
            ids: vec!["v".into(), "a".into()],
            sizes: vec![("v".into(), 900), ("a".into(), 100)],
        };
        let mut received = HashMap::new();
        assert_eq!(overall_percent(&choice, &received), 0);
        received.insert("v".into(), (450, 900));
        assert_eq!(overall_percent(&choice, &received), 45);
        received.insert("v".into(), (900, 900));
        received.insert("a".into(), (100, 0));
        assert_eq!(overall_percent(&choice, &received), 99);
    }

    /// Real YouTube, real binaries from `binaries/`: run by hand with
    /// `cargo test -p mine --lib real_youtube -- --ignored`.
    #[test]
    #[ignore = "downloads from YouTube"]
    fn real_youtube_download_produces_one_playable_mp4() {
        let binaries = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let tools = Tools { ytdlp: crate::tool_process::ytdlp_in(&binaries), joiner: binaries.join("video-mux-helper") };
        // "Me at the zoo": 19 seconds, small in every format.
        let job = Job::new(VaultLayout::new(PathBuf::from("/space")), "jNQXAC9IVRw", "Elements/Zoo", None);
        let staging = tempfile::tempdir().unwrap();
        let mut states = Vec::new();
        let file = download_to_file(&job, &tools, staging.path(), |state| states.push(state))
            .unwrap_or_else(|error| panic!("download failed: {error:?}"));
        assert!(file.metadata().unwrap().len() > 100_000, "{}", file.display());
        assert!(states.iter().any(|state| matches!(state, DownloadState::Downloading { percent } if *percent > 0)));
        assert_eq!(states.last(), Some(&DownloadState::Finishing));
        println!("{} bytes at {}; states: {states:?}", file.metadata().unwrap().len(), file.display());
    }

    #[test]
    fn preparing_downloading_and_joining_are_running_states() {
        assert!(DownloadState::Preparing.is_running());
        assert!(DownloadState::Downloading { percent: 3 }.is_running());
        assert!(DownloadState::Finishing.is_running());
        assert!(!DownloadState::Done.is_running());
        assert!(!DownloadState::Cancelled.is_running());
        assert!(!DownloadState::Failed { message: String::new() }.is_running());
        assert_eq!(serde_json::to_value(DownloadState::Preparing).unwrap(), serde_json::json!({ "state": "preparing" }));
    }

    #[test]
    fn explains_the_usual_refusals() {
        // Е2.5: a 403 names the likely cause, an outdated downloader.
        // A 403 updates the downloader before anything is said (Н15).
        assert_eq!(
            failure_message("WARNING: x\nERROR: unable to download video data: HTTP Error 403: Forbidden\n"),
            StepError::Refused
        );
        let said = |stderr: &str| failure_message(stderr).into_message();
        assert_eq!(said("ERROR: [youtube] abc: Sign in to confirm you’re not a bot"), "YouTube asked to sign in to confirm this is not a bot.");
        assert_eq!(said("ERROR: Video unavailable"), "Video unavailable");
        // A downloader that crashed without a reason: one sentence.
        assert_eq!(said(""), "Could not download the video.");
    }
}
