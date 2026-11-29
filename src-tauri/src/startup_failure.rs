//! A launch that cannot build the app (SPEC_STARTUP_PERFORMANCE.md, S7).
//!
//! When Tauri fails to build the application there is no window and there
//! will be none. The reason goes to the app's log, the person sees a system
//! message with the reason and where the log is, and the process exits with
//! [`STARTUP_FAILURE_EXIT_CODE`]. Until 29.11.2026 the failure was a panic of
//! `.expect("error while building tauri application")`: no window, no line in
//! the log, only a crash report.

use std::fmt::Display;
use std::io::Write;
use std::path::{Path, PathBuf};

/// The exit code of a launch that could not build the app.
pub(crate) const STARTUP_FAILURE_EXIT_CODE: i32 = 1;

/// The title of the system message, and the start of the log line.
const STARTUP_FAILURE_TITLE: &str = "Mine could not start";

/// The log target the line carries when it is written straight to the file,
/// the module path the logger would give it.
const LOG_TARGET: &str = "mine_lib::startup_failure";

/// Where the app's log file is, taken from the context before the build
/// consumes it: `~/Library/Logs/<identifier>/<app name>.log`, the file the
/// logger of `.setup` writes (`tauri_plugin_log`, target `LogDir` with no file
/// name). Holding two names costs the launch nothing; the path is made only
/// when the launch fails.
pub(crate) struct AppLogLocation {
    identifier: String,
    app_name: String,
}

impl AppLogLocation {
    /// The log location of the app the context describes.
    pub(crate) fn of<R: tauri::Runtime>(context: &tauri::Context<R>) -> Self {
        Self {
            identifier: context.config().identifier.clone(),
            app_name: context.package_info().name.clone(),
        }
    }

    /// The log file under `home`, as Tauri's `app_log_dir` resolves it on macOS.
    fn file_under(&self, home: &Path) -> PathBuf {
        home.join("Library")
            .join("Logs")
            .join(&self.identifier)
            .join(format!("{}.log", self.app_name))
    }

    /// The log file of the person running Mine, if their home is known.
    fn file(&self) -> Option<PathBuf> {
        std::env::var_os("HOME").map(|home| self.file_under(Path::new(&home)))
    }
}

/// The log line of a launch that failed for `reason`.
fn failure_line(reason: &dyn Display) -> String {
    format!("{STARTUP_FAILURE_TITLE}: {reason}")
}

/// Leaves the failure in the log, tells the person and exits.
pub(crate) fn exit_with(reason: &tauri::Error, log: &AppLogLocation) -> ! {
    let line = failure_line(reason);
    let log_file = log.file();
    record(&line, log_file.as_deref(), logger_installed());
    // The native shell check runs without anyone at the screen: a modal
    // message would hold it until its deadline.
    if !crate::commands::native_shell_smoke::enabled() {
        show_message(&reason.to_string(), log_file.as_deref());
    }
    std::process::exit(STARTUP_FAILURE_EXIT_CODE)
}

/// Whether `.setup` got as far as installing the logger: until a logger is
/// set, the `log` crate's level stays `Off`.
fn logger_installed() -> bool {
    log::max_level() != log::LevelFilter::Off
}

/// Writes `line` where the app's log is read. Through the logger when it is
/// installed (the file and stdout, flushed before the process exits);
/// otherwise to stderr and appended straight to `log_file`, in the logger's
/// layout with a UTC time.
fn record(line: &str, log_file: Option<&Path>, logger_installed: bool) {
    if logger_installed {
        log::error!("{line}");
        log::logger().flush();
        return;
    }
    eprintln!("{line}");
    let Some(log_file) = log_file else {
        return;
    };
    let stamped = format!("[{}][{LOG_TARGET}][ERROR] {line}\n", crate::util::now_iso8601());
    if let Err(error) = append(log_file, &stamped) {
        eprintln!("cannot write the startup failure to {}: {error}", log_file.display());
    }
}

/// Appends `text` to `file`, making its folder if the app never logged.
fn append(file: &Path, text: &str) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)?
        .write_all(text.as_bytes())
}

/// The text under the title of the system message.
fn message_text(reason: &str, log_file: Option<&Path>) -> String {
    match log_file {
        Some(file) => format!("{reason}\n\nThe log is in {}.", file.display()),
        None => reason.to_string(),
    }
}

/// The system message: with no window, the only sign of why Mine did not open.
#[cfg(target_os = "macos")]
fn show_message(reason: &str, log_file: Option<&Path>) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSAlert, NSAlertStyle, NSApplication};
    use objc2_foundation::NSString;

    // `run` is called on the main thread; anywhere else AppKit cannot show
    // the message, and the log line stays the only trace.
    let Some(main_thread) = MainThreadMarker::new() else {
        return;
    };
    // The shared application exists before the alert: a process whose event
    // loop was never made has none yet.
    let app = NSApplication::sharedApplication(main_thread);
    let alert = NSAlert::new(main_thread);
    alert.setAlertStyle(NSAlertStyle::Critical);
    alert.setMessageText(&NSString::from_str(STARTUP_FAILURE_TITLE));
    alert.setInformativeText(&NSString::from_str(&message_text(reason, log_file)));
    #[allow(deprecated)]
    app.activateIgnoringOtherApps(true);
    alert.runModal();
}

#[cfg(not(target_os = "macos"))]
fn show_message(_reason: &str, _log_file: Option<&Path>) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn location() -> AppLogLocation {
        AppLogLocation {
            identifier: "com.mine.app".to_string(),
            app_name: "Mine".to_string(),
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join(format!("mine-startup-failure-{name}-{}.noindex", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn the_log_file_is_the_one_the_logger_writes() {
        assert_eq!(
            location().file_under(Path::new("/Users/someone")),
            Path::new("/Users/someone/Library/Logs/com.mine.app/Mine.log")
        );
    }

    #[test]
    fn a_failure_before_the_logger_is_appended_to_the_log_file() {
        // Arrange: the app has logged before, and has never made its folder.
        let home = scratch("before-logger");
        let file = location().file_under(&home);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "[2026-11-29][10:00:00][mine_lib][INFO] earlier line\n").unwrap();
        let fresh_home = scratch("never-logged");
        let fresh_file = location().file_under(&fresh_home);

        // Act
        let line = failure_line(&"the lock of the single instance is taken");
        record(&line, Some(&file), false);
        record(&line, Some(&fresh_file), false);

        // Assert: the earlier line stays, the failure comes after it with its reason.
        let written = std::fs::read_to_string(&file).unwrap();
        let mut lines = written.lines();
        assert_eq!(lines.next(), Some("[2026-11-29][10:00:00][mine_lib][INFO] earlier line"));
        let failure = lines.next().unwrap();
        assert!(failure.contains("[mine_lib::startup_failure][ERROR] Mine could not start: the lock of the single instance is taken"), "{failure}");
        assert_eq!(lines.next(), None);
        assert!(std::fs::read_to_string(&fresh_file).unwrap().contains("Mine could not start: the lock"));

        let _ = std::fs::remove_dir_all(home);
        let _ = std::fs::remove_dir_all(fresh_home);
    }

    #[test]
    fn the_message_names_the_reason_and_the_log() {
        let text = message_text("no window", Some(Path::new("/Users/someone/Library/Logs/com.mine.app/Mine.log")));
        assert_eq!(text, "no window\n\nThe log is in /Users/someone/Library/Logs/com.mine.app/Mine.log.");
        assert_eq!(message_text("no window", None), "no window");
    }

    /// The build's result reaches [`exit_with`]: a launch that fails does not
    /// panic. A Tauri app is built only on the main thread of a real process,
    /// so `run` is read as written, as the app log's setup is.
    #[test]
    fn a_failed_build_exits_through_the_startup_failure() {
        let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).unwrap();
        let start = source.find("pub fn run()").expect("the app's run");
        let end = start + source[start..].find("\n}\n").expect("the end of run");
        let run = &source[start..end];
        assert!(!run.contains(".expect("), "a failed build panics:\n{run}");
        assert!(run.contains("AppLogLocation::of(&context)"), "{run}");
        assert!(run.contains(".build(context)"), "{run}");
        assert!(run.contains("startup_failure::exit_with(&error, &log)"), "{run}");
    }
}
