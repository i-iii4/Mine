//! The local link `mine clip` takes to the clipper (SPEC_AGENT_CLIP.md, АК5).
//!
//! `mine clip` → this socket → the clipper's helper → the extension. The
//! helper serves the socket of the browser profile that allowed it and only
//! while that profile allows it; the command finds the sockets by the folder.
//! One line of JSON is one message, in both directions.

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The folder of the sockets inside Mine's app data, readable by its owner
/// alone.
const SOCKET_DIR: &str = "agent";
const SOCKET_EXTENSION: &str = "sock";
/// `sun_path` of macOS, its closing zero byte included.
const SOCKET_PATH_BYTES: usize = 104;
/// The largest command a browser takes from a helper is 1 MiB; one line of a
/// command stays well under it with the helper's own fields around it.
const MAX_COMMAND_BYTES: u64 = 512 * 1024;
/// How long a helper may take to say which browser it serves. It answers from
/// memory, so a longer silence is a helper that hangs.
const DESCRIBE_TIMEOUT: Duration = Duration::from_secs(2);
/// A command that stopped reading must not hold the helper's main loop.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the command waits for a sign of work. The extension gives a step
/// 60 s and names the reason itself (`SAVE_IDLE_TIMEOUT_MS` in background.js),
/// so the command waits longer than that.
const IDLE_TIMEOUT: Duration = Duration::from_secs(90);

/// The browser profile a socket belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Browser {
    /// The name of the program, as in Finder.
    pub name: String,
    /// The short random number the extension gave its profile.
    pub profile: String,
    /// The program itself, to bring it forward.
    pub app: Option<PathBuf>,
}

/// A profile that takes commands now, and where.
#[derive(Debug, Clone)]
pub struct LiveBrowser {
    pub browser: Browser,
    socket: PathBuf,
}

/// A sign that a command is still being worked on.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Progress {
    /// The Save has begun: from here on the element may be written.
    pub saving: bool,
    /// The page is not on screen: the command brings the browser forward.
    pub activate: bool,
}

/// Why a command got no answer from the browser.
#[derive(Debug, thiserror::Error)]
pub enum LinkError {
    /// The connection ended before the answer: the helper or the extension
    /// was replaced, reloaded or closed, or the permission was taken back.
    #[error("the browser closed the connection")]
    Closed { saving: bool },
    /// Nothing came for [`IDLE_TIMEOUT`].
    #[error("the browser stopped answering")]
    Silent { saving: bool },
    #[error("the connection to the browser failed: {0}")]
    Failed(#[from] io::Error),
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Ask {
    Describe,
    Clip(Value),
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Answer {
    Browser(Browser),
    Progress(Progress),
    Result(Value),
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn write_line(stream: &mut UnixStream, message: &impl Serialize) -> io::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    stream.write_all(&line)
}

/// Run `act` on a path to `path` that fits a socket address. A home folder
/// may be deep: then the folder is reached through a link in a private
/// temporary folder, gone right after. The socket itself stays in its place.
fn with_socket_path<T>(path: &Path, act: impl FnOnce(&Path) -> io::Result<T>) -> io::Result<T> {
    if path.as_os_str().len() < SOCKET_PATH_BYTES {
        return act(path);
    }
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else {
        return act(path);
    };
    let short = tempfile::Builder::new()
        .prefix("mine")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")?;
    let link = short.path().join("d");
    std::os::unix::fs::symlink(folder, &link)?;
    act(&link.join(name))
}

fn connect(socket: &Path) -> io::Result<UnixStream> {
    with_socket_path(socket, |path| UnixStream::connect(path))
}

// ── The helper's side ──────────────────────────────────────────────────────

struct Commands {
    browser: Browser,
    /// The commands the extension has not answered yet.
    running: Mutex<HashMap<u64, UnixStream>>,
    next: AtomicU64,
    closed: AtomicBool,
    /// Whether this helper still stands for the installed one; a helper that
    /// was replaced hands nothing on and lets the extension connect anew (К4).
    still_current: Box<dyn Fn() -> bool + Send + Sync>,
    /// Hands a message to the extension.
    to_extension: Box<dyn Fn(Value) + Send + Sync>,
}

/// The socket of one browser profile, open while this value lives.
pub struct AgentServer {
    commands: Arc<Commands>,
    socket: PathBuf,
    inode: u64,
}

impl AgentServer {
    /// Listen for the commands of `browser`. A socket an earlier helper of
    /// this profile left is replaced.
    pub fn open(
        app_data: &Path,
        browser: Browser,
        still_current: impl Fn() -> bool + Send + Sync + 'static,
        to_extension: impl Fn(Value) + Send + Sync + 'static,
    ) -> io::Result<Self> {
        let named = !browser.profile.is_empty() && browser.profile.bytes().all(|b| b.is_ascii_alphanumeric());
        if !named {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the profile number is not one"));
        }
        let folder = app_data.join(SOCKET_DIR);
        std::fs::create_dir_all(&folder)?;
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700))?;
        let socket = folder.join(format!("{}.{SOCKET_EXTENSION}", browser.profile));
        match std::fs::remove_file(&socket) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        let listener = with_socket_path(&socket, |path| UnixListener::bind(path))?;
        let inode = std::fs::symlink_metadata(&socket)?.ino();
        let commands = Arc::new(Commands {
            browser,
            running: Mutex::default(),
            next: AtomicU64::new(1),
            closed: AtomicBool::new(false),
            still_current: Box::new(still_current),
            to_extension: Box::new(to_extension),
        });
        let serving = Arc::clone(&commands);
        // Blocked in `accept` while nobody asks: no timer, no processor time.
        std::thread::spawn(move || {
            for connection in listener.incoming() {
                if serving.closed.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = connection else { continue };
                let commands = Arc::clone(&serving);
                std::thread::spawn(move || commands.serve(stream));
            }
        });
        Ok(Self { commands, socket, inode })
    }

    /// Pass a sign of work of command `id` on.
    pub fn progress(&self, id: u64, progress: Progress) {
        if let Some(stream) = lock(&self.commands.running).get_mut(&id) {
            // A command that is gone is noticed by its own reader.
            let _ = write_line(stream, &Answer::Progress(progress));
        }
    }

    /// Answer command `id`.
    pub fn finish(&self, id: u64, result: Value) {
        let Some(mut stream) = lock(&self.commands.running).remove(&id) else { return };
        let _ = write_line(&mut stream, &Answer::Result(result));
        let _ = stream.shutdown(std::net::Shutdown::Both);
    }
}

impl Drop for AgentServer {
    fn drop(&mut self) {
        self.commands.closed.store(true, Ordering::SeqCst);
        // Wakes the listener, which then ends and closes the socket.
        let _ = connect(&self.socket);
        // Another helper may have taken the place already.
        if std::fs::symlink_metadata(&self.socket).is_ok_and(|now| now.ino() == self.inode) {
            let _ = std::fs::remove_file(&self.socket);
        }
        for (_, stream) in lock(&self.commands.running).drain() {
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
    }
}

impl Commands {
    fn serve(&self, mut stream: UnixStream) {
        let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
        let Ok(input) = stream.try_clone() else { return };
        let mut line = String::new();
        if BufReader::new(input.take(MAX_COMMAND_BYTES)).read_line(&mut line).is_err() {
            return;
        }
        match serde_json::from_str::<Ask>(&line) {
            Ok(Ask::Describe) => {
                let _ = write_line(&mut stream, &Answer::Browser(self.browser.clone()));
            }
            Ok(Ask::Clip(request)) => self.run(stream, request),
            Err(_) => {}
        }
    }

    fn run(&self, mut stream: UnixStream, request: Value) {
        if !(self.still_current)() {
            (self.to_extension)(json!({
                "ok": false, "code": "host_replaced", "error": "The Mine helper was updated. Reconnecting.",
            }));
            return;
        }
        let Ok(kept) = stream.try_clone() else { return };
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        {
            let mut running = lock(&self.running);
            if self.closed.load(Ordering::SeqCst) {
                return;
            }
            running.insert(id, kept);
        }
        (self.to_extension)(json!({ "agent_command": { "id": id, "request": request } }));
        // The command says nothing more: its input ends when it is answered
        // or gone.
        let _ = io::copy(&mut stream, &mut io::sink());
        if lock(&self.running).remove(&id).is_some() {
            (self.to_extension)(json!({ "agent_cancel": { "id": id } }));
        }
    }
}

/// The program that launched this helper: the outermost `.app` among its
/// parents. A browser starts the helper itself; a wrapper script between them
/// is passed over.
#[cfg(target_os = "macos")]
pub fn launching_app() -> Option<PathBuf> {
    /// The helper, a wrapper script, the browser and one helper of its own.
    const GENERATIONS: usize = 4;
    let mut pid = parent_of(std::process::id().cast_signed())?;
    for _ in 0..GENERATIONS {
        if let Some(app) = executable_of(pid).as_deref().and_then(outermost_app) {
            return Some(app);
        }
        pid = parent_of(pid)?;
    }
    None
}

#[cfg(not(target_os = "macos"))]
pub fn launching_app() -> Option<PathBuf> {
    None
}

/// The bundle `executable` belongs to, the outermost of nested ones. Chromium
/// may run from a signed copy of itself in a temporary folder, named
/// `<name>.app.bundle`: that one is given by its name alone, by which `open -a`
/// finds the installed program.
fn outermost_app(executable: &Path) -> Option<PathBuf> {
    let app = |path: &Path| path.extension().is_some_and(|extension| extension == "app");
    executable
        .ancestors()
        .filter_map(|path| {
            if app(path) {
                return Some(path.to_path_buf());
            }
            let copied = Path::new(path.file_name()?.to_str()?.strip_suffix(".bundle")?);
            app(copied).then(|| copied.to_path_buf())
        })
        .last()
}

#[cfg(target_os = "macos")]
fn parent_of(pid: i32) -> Option<i32> {
    let size = i32::try_from(std::mem::size_of::<libc::proc_bsdinfo>()).ok()?;
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    // SAFETY: `info` is a writable buffer of `size` bytes, the size the call
    // is told, and `proc_bsdinfo` is plain data valid when zeroed.
    let filled = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, info.as_mut_ptr().cast(), size) };
    if filled != size {
        return None;
    }
    // SAFETY: the call filled the whole structure.
    let parent = unsafe { info.assume_init() }.pbi_ppid;
    i32::try_from(parent).ok().filter(|parent| *parent > 1)
}

#[cfg(target_os = "macos")]
fn executable_of(pid: i32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut buffer = vec![0u8; usize::try_from(libc::PROC_PIDPATHINFO_MAXSIZE).ok()?];
    let size = u32::try_from(buffer.len()).ok()?;
    // SAFETY: `buffer` is writable for the `size` bytes the call is told.
    let written = unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), size) };
    let written = usize::try_from(written).ok().filter(|written| *written > 0)?;
    buffer.truncate(written);
    Some(PathBuf::from(std::ffi::OsString::from_vec(buffer)))
}

// ── The command's side ─────────────────────────────────────────────────────

/// The browser profiles that take commands now, by name. A socket nobody
/// listens on is a closed browser and is left out.
pub fn live_browsers(app_data: &Path) -> Vec<LiveBrowser> {
    let Ok(entries) = std::fs::read_dir(app_data.join(SOCKET_DIR)) else {
        return Vec::new();
    };
    let mut live: Vec<LiveBrowser> = entries
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| path.extension().is_some_and(|extension| extension == SOCKET_EXTENSION))
        .filter_map(|socket| Some(LiveBrowser { browser: describe(&socket)?, socket }))
        .collect();
    live.sort_by(|a, b| (&a.browser.name, &a.browser.profile).cmp(&(&b.browser.name, &b.browser.profile)));
    live
}

fn describe(socket: &Path) -> Option<Browser> {
    let mut stream = connect(socket).ok()?;
    stream.set_read_timeout(Some(DESCRIBE_TIMEOUT)).ok()?;
    write_line(&mut stream, &Ask::Describe).ok()?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).ok()?;
    match serde_json::from_str(&line).ok()? {
        Answer::Browser(browser) => Some(browser),
        Answer::Progress(_) | Answer::Result(_) => None,
    }
}

impl LiveBrowser {
    /// Have the browser carry out `request` and wait for its answer as long
    /// as signs of work keep coming (SPEC_DEEP_AUDIT.md, Н9).
    pub fn clip(&self, request: &Value, mut on_progress: impl FnMut(Progress)) -> Result<Value, LinkError> {
        let mut stream = connect(&self.socket)?;
        stream.set_read_timeout(Some(IDLE_TIMEOUT))?;
        write_line(&mut stream, &Ask::Clip(request.clone()))?;
        let mut input = BufReader::new(stream);
        let mut saving = false;
        loop {
            let mut line = String::new();
            match input.read_line(&mut line) {
                Ok(0) => return Err(LinkError::Closed { saving }),
                Ok(_) => {}
                Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {
                    return Err(LinkError::Silent { saving });
                }
                Err(error) if error.kind() == io::ErrorKind::ConnectionReset => {
                    return Err(LinkError::Closed { saving });
                }
                Err(error) => return Err(error.into()),
            }
            match serde_json::from_str(&line) {
                Ok(Answer::Result(result)) => return Ok(result),
                Ok(Answer::Progress(progress)) => {
                    saving |= progress.saving;
                    on_progress(progress);
                }
                Ok(Answer::Browser(_)) | Err(_) => return Err(LinkError::Closed { saving }),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn browser(profile: &str) -> Browser {
        Browser { name: "Chrome".into(), profile: profile.into(), app: None }
    }

    /// A folder whose sockets do not fit a socket address, as a home deep in
    /// a check's folder: every test here runs in one.
    fn deep_home() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("a-home-folder-deep-in-a-run-of-a-check/".repeat(3));
        std::fs::create_dir_all(&home).unwrap();
        (dir, home)
    }

    #[test]
    fn a_command_reaches_the_extension_and_its_answer_comes_back() {
        let (_dir, home) = deep_home();
        let (sent, received) = mpsc::channel();
        let server = AgentServer::open(&home, browser("a1b2c3d4"), || true, move |message| {
            sent.send(message).unwrap();
        })
        .unwrap();
        assert_eq!(std::fs::metadata(home.join(SOCKET_DIR)).unwrap().mode() & 0o777, 0o700);
        let live = live_browsers(&home);
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].browser, browser("a1b2c3d4"));

        let command = live[0].clone();
        let asking = std::thread::spawn(move || {
            let mut signs = Vec::new();
            let result = command.clip(&json!({ "kind": "link" }), |sign| signs.push(sign));
            (result.unwrap(), signs)
        });
        let message = received.recv().unwrap();
        assert_eq!(message["agent_command"]["request"]["kind"], "link");
        let id = message["agent_command"]["id"].as_u64().unwrap();
        let saving = Progress { saving: true, activate: false };
        server.progress(id, saving);
        server.finish(id, json!({ "slug": "Elements/x" }));
        assert_eq!(asking.join().unwrap(), (json!({ "slug": "Elements/x" }), vec![saving]));
        assert!(received.try_recv().is_err(), "an answered command is not cancelled");
    }

    #[test]
    fn a_command_that_leaves_is_cancelled_and_a_closed_server_ends_the_others() {
        let (_dir, home) = deep_home();
        let (sent, received) = mpsc::channel();
        let server = AgentServer::open(&home, browser("a1b2c3d4"), || true, move |message| {
            sent.send(message).unwrap();
        })
        .unwrap();
        let live = live_browsers(&home).remove(0);
        let mut leaving = connect(&live.socket).unwrap();
        write_line(&mut leaving, &Ask::Clip(json!({}))).unwrap();
        let id = received.recv().unwrap()["agent_command"]["id"].clone();
        drop(leaving);
        assert_eq!(received.recv().unwrap()["agent_cancel"]["id"], id);

        let asking = std::thread::spawn(move || live.clip(&json!({}), |_| {}));
        received.recv().unwrap();
        drop(server);
        assert!(matches!(asking.join().unwrap(), Err(LinkError::Closed { saving: false })));
        assert!(live_browsers(&home).is_empty());
        assert_eq!(std::fs::read_dir(home.join(SOCKET_DIR)).unwrap().count(), 0);
    }

    #[test]
    fn a_replaced_helper_hands_nothing_on_and_never_removes_its_successors_socket() {
        let (_dir, home) = deep_home();
        let (sent, received) = mpsc::channel();
        let replaced = AgentServer::open(&home, browser("a1b2c3d4"), || false, move |message| {
            sent.send(message).unwrap();
        })
        .unwrap();
        let answer = live_browsers(&home)[0].clip(&json!({}), |_| {});
        assert!(matches!(answer, Err(LinkError::Closed { saving: false })));
        assert_eq!(received.recv().unwrap()["code"], "host_replaced");

        let successor = AgentServer::open(&home, browser("a1b2c3d4"), || true, |_| {}).unwrap();
        drop(replaced);
        assert_eq!(live_browsers(&home).len(), 1);
        drop(successor);
    }

    #[test]
    fn the_browser_is_the_outermost_program_of_a_nested_one() {
        let nested = Path::new("/Applications/Google Chrome.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper");
        assert_eq!(outermost_app(nested), Some(PathBuf::from("/Applications/Google Chrome.app")));
        let copy = Path::new("/private/var/folders/x/X/com.browser.code_sign_clone/code_sign_clone.6plgqu/ego lite.app.bundle/Contents/MacOS/ego lite");
        assert_eq!(outermost_app(copy), Some(PathBuf::from("ego lite.app")));
        assert_eq!(outermost_app(Path::new("/bin/sh")), None);
    }
}
