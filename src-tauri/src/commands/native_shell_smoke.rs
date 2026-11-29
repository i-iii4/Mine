use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::state::CommandError;

pub const OUTPUT_ENV: &str = "MINE_NATIVE_SMOKE_OUTPUT";
pub const QUERY_FLAG: &str = "mine-native-shell-smoke";
/// A check's launch of the app as the person's, with a home of its own,
/// that may not become the active app (SPEC_SYSTEM_RELIABILITY.md, INV-05).
pub const INACTIVE_ENV: &str = "MINE_CHECK_INACTIVE";

#[derive(Debug, Clone, Deserialize, Serialize, specta::Type)]
pub struct NativeShellSmokeReport {
    pub status: String,
    pub vault_path: Option<String>,
    pub location: String,
    pub user_agent: String,
    pub timestamp_ms: u64,
}

pub fn enabled() -> bool {
    std::env::var_os(OUTPUT_ENV).is_some()
}

/// Whether a check launched the app with `MINE_CHECK_INACTIVE=1`.
pub fn inactive() -> bool {
    std::env::var_os(INACTIVE_ENV).is_some_and(|value| value == "1")
}

/// The check screen's visible area, read once at launch on the main thread
/// (`remember_check_area`).
static CHECK_AREA: std::sync::OnceLock<Option<crate::check_screen::Area>> = std::sync::OnceLock::new();

/// Read the check screen for the native shell check's launch, before its
/// first window (SPEC_SYSTEM_RELIABILITY.md, INV-05). Main thread only, as
/// AppKit's screens are; the person's launch reads nothing.
pub fn remember_check_area() {
    let area = if enabled() {
        #[cfg(target_os = "macos")]
        {
            crate::check_screen::check_screen().map(|screen| screen.visible_from_top())
        }
        #[cfg(not(target_os = "macos"))]
        None
    } else {
        None
    };
    let _ = CHECK_AREA.set(area);
}

/// The visible area of the check screen from the main display's top left,
/// as Tauri places a window: for the native shell check's launch only.
pub fn check_area() -> Option<crate::check_screen::Area> {
    CHECK_AREA.get().copied().flatten()
}

/// The top left corner a window that stands unseen at rest is made at (the
/// menu panel, the outside window): the main display's, or the check
/// screen's in the native shell check.
pub fn rest_corner(check: Option<crate::check_screen::Area>) -> (f64, f64) {
    check.map_or((0.0, 0.0), |area| (area.x, area.y))
}

/// How a launch stands toward the program the person works in
/// (SPEC_SYSTEM_RELIABILITY.md, INV-05).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Presence {
    /// Anything may make the app the active one: its start, a window that
    /// takes the focus, a click on it.
    pub may_become_active: bool,
}

/// The person's launch comes forward and takes the keyboard. The native
/// shell check's launch (`check`) never does, and its window stands on the
/// check screen (`crate::check_screen`); a launch with
/// `MINE_CHECK_INACTIVE=1` (`inactive`) never does either and is otherwise
/// the person's.
pub fn presence(check: bool, inactive: bool) -> Presence {
    Presence { may_become_active: !(check || inactive) }
}

/// The lock that keeps one Mine to its data: the build's identifier, or
/// one of the check's own beside the person's running Mine. The inactive
/// check runs with a home of its own, so its data is not the person's.
pub fn instance_id(identifier: &str, check: bool, inactive: bool) -> String {
    if check {
        "com.mine.app.native-shell-smoke".to_string()
    } else if inactive {
        format!("{identifier}.check-inactive")
    } else {
        identifier.to_string()
    }
}

#[tauri::command]
pub fn report_native_shell_smoke(report: NativeShellSmokeReport) -> Result<(), CommandError> {
    let output = std::env::var_os(OUTPUT_ENV).ok_or_else(|| {
        CommandError::Internal("native-shell smoke reporting is not enabled".to_string())
    })?;
    let output = PathBuf::from(output);
    let parent = output.parent().ok_or_else(|| {
        CommandError::Internal("native-shell smoke output has no parent".to_string())
    })?;
    std::fs::create_dir_all(parent).map_err(|error| {
        CommandError::Internal(format!(
            "failed to create native-shell smoke directory: {error}"
        ))
    })?;
    let bytes = serde_json::to_vec_pretty(&report).map_err(|error| {
        CommandError::Internal(format!(
            "failed to serialize native-shell smoke report: {error}"
        ))
    })?;
    let temporary = output.with_extension("tmp");
    std::fs::write(&temporary, bytes).map_err(|error| {
        CommandError::Internal(format!(
            "failed to write native-shell smoke report: {error}"
        ))
    })?;
    std::fs::rename(&temporary, &output).map_err(|error| {
        CommandError::Internal(format!(
            "failed to publish native-shell smoke report: {error}"
        ))
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_check_keeps_from_the_focus() {
        assert_eq!(
            presence(false, false),
            Presence { may_become_active: true },
            "the person's launch of Mine changed"
        );
        assert_eq!(presence(true, false), Presence { may_become_active: false });
        assert_eq!(presence(false, true), Presence { may_become_active: false });
        assert_eq!(instance_id("com.mine.app", false, false), "com.mine.app", "the person's lock changed");
        assert_eq!(instance_id("com.mine.app", true, false), "com.mine.app.native-shell-smoke");
        assert_eq!(instance_id("com.mine.app", false, true), "com.mine.app.check-inactive");
    }

    #[test]
    fn only_the_check_makes_its_windows_at_rest_on_the_check_screen() {
        assert_eq!(rest_corner(None), (0.0, 0.0), "the person's launch moved its windows at rest");
        let area = crate::check_screen::Area { x: -1728.0, y: 356.0, width: 1728.0, height: 1084.0 };
        assert_eq!(rest_corner(Some(area)), (-1728.0, 356.0));
    }
}
