// What each command does to a space, and the news the other tabs of that
// space get (SPEC_TABS.md, В15 по В17).
//
// The watcher drops the paths Mine writes itself, and a tab learns of its own
// change from the command's answer. Every other tab of the same space would
// keep showing the old state, so each command that changes the sources of a
// space tells them through `vault-changed`, as if the change came from
// outside. The list below names every registered command once; a test holds
// it to the handler list and to the commands' bodies.

use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Manager, Webview};

use super::space_events;
use super::spaces::TabRegistry;
use super::state::{AppState, IdentityInCloud, OpenSpace};
use crate::storage::feed_changes::{FeedRecording, FeedWrites};

/// What a command does to the space it acts on. The list is held to the
/// handler list and to the commands' bodies by the tests below.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    /// Reads, or acts outside any space (settings, updates, the window).
    Reads,
    /// Changes derived state or a notice and sends its own event to the
    /// space's tabs (thumbnails, article audio, write layout).
    AnnouncesItself,
    /// Changes the sources of a space: the other tabs of the space hear of
    /// it through `vault-changed` (В15).
    ChangesSources,
}

/// Every registered command and its effect (В16).
#[cfg(test)]
pub const COMMAND_EFFECTS: &[(&str, Effect)] = &[
    ("get_article_audio_state", Effect::Reads),
    ("generate_article_audio", Effect::AnnouncesItself),
    ("delete_article_audio", Effect::AnnouncesItself),
    ("set_article_audio_position", Effect::Reads),
    ("select_vault", Effect::Reads),
    ("open_vault", Effect::Reads),
    ("selection_generation", Effect::Reads),
    ("get_vault_path", Effect::Reads),
    ("list_known_vaults", Effect::Reads),
    ("list_spaces", Effect::Reads),
    ("start_vault_sync", Effect::Reads),
    ("record_startup_milestone", Effect::Reads),
    ("start_startup_maintenance", Effect::Reads),
    ("sweep_vault_thumbnails", Effect::AnnouncesItself),
    ("get_update_status", Effect::Reads),
    ("check_for_updates", Effect::Reads),
    ("download_update", Effect::Reads),
    ("install_update", Effect::Reads),
    ("restore_previous_update", Effect::Reads),
    ("icloud_download_progress", Effect::Reads),
    ("note_download_progress", Effect::Reads),
    ("cloud_recommendation_state", Effect::Reads),
    ("dismiss_cloud_recommendation", Effect::Reads),
    ("first_element_marker_pending", Effect::Reads),
    ("complete_first_element_marker", Effect::Reads),
    ("space_onboarding_pending", Effect::Reads),
    ("clipper_extension_folder", Effect::Reads),
    ("get_unavailable_vault", Effect::Reads),
    ("forget_unavailable_vault", Effect::Reads),
    ("get_vault_write_layout", Effect::Reads),
    ("set_vault_write_layout", Effect::AnnouncesItself),
    ("list_grid_elements", Effect::Reads),
    ("read_feed_changes", Effect::Reads),
    ("list_graph_snapshot", Effect::Reads),
    ("get_element", Effect::Reads),
    ("list_element_associations", Effect::Reads),
    ("resolve_note_link", Effect::Reads),
    ("suggest_note_links", Effect::Reads),
    ("create_element", Effect::ChangesSources),
    ("create_media_asset_element", Effect::ChangesSources),
    ("rename_media_asset", Effect::ChangesSources),
    ("prepare_delete_media_asset", Effect::Reads),
    ("delete_media_asset", Effect::ChangesSources),
    ("remove_media_asset_from_element", Effect::ChangesSources),
    ("delete_source_video", Effect::ChangesSources),
    ("copy_media_asset_to_clipboard", Effect::Reads),
    ("arm_media_file_drag", Effect::Reads),
    ("copy_elements_here", Effect::ChangesSources),
    ("copy_elements_to_space", Effect::AnnouncesItself),
    ("read_clipboard_payload", Effect::Reads),
    ("display_reduce_transparency", Effect::Reads),
    ("list_shortcut_overrides", Effect::Reads),
    ("save_shortcut_overrides", Effect::Reads),
    ("set_shortcut_capture_active", Effect::Reads),
    ("extract_text_selection", Effect::ChangesSources),
    ("delete_text_selection", Effect::ChangesSources),
    ("toggle_task_item", Effect::ChangesSources),
    ("begin_note_edit", Effect::Reads),
    ("save_note_body", Effect::ChangesSources),
    ("note_body_state", Effect::Reads),
    // Edit sessions change no space: they are the pages' state in memory
    // (SPEC_EDITING.md, Л3.9).
    ("report_note_edits", Effect::Reads),
    ("end_note_edit", Effect::Reads),
    ("report_edits_flushed", Effect::Reads),
    // The copies of the editor's text that did not reach its note
    // (SPEC_EDITING.md, Л3.10): the derived store, no source.
    ("keep_unsaved_edits", Effect::Reads),
    ("discard_unsaved_edits", Effect::Reads),
    ("list_edit_recovery", Effect::Reads),
    ("dismiss_edit_recovery", Effect::Reads),
    // Which editor holds the focus, for the Edit menu: a page's state in
    // memory and the menu's items (SPEC_EDITING.md, Л12).
    ("report_focused_editor", Effect::Reads),
    ("rename_element_file", Effect::ChangesSources),
    ("check_element_rename", Effect::Reads),
    ("prepare_delete_element", Effect::Reads),
    ("prepare_delete_elements", Effect::Reads),
    ("delete_element", Effect::ChangesSources),
    ("delete_elements", Effect::ChangesSources),
    ("merge_elements", Effect::ChangesSources),
    ("add_tag", Effect::ChangesSources),
    ("remove_tag", Effect::ChangesSources),
    ("set_elements_membership", Effect::ChangesSources),
    ("search_grid_elements", Effect::Reads),
    ("list_taxonomy_snapshot", Effect::Reads),
    ("create_channel", Effect::ChangesSources),
    ("create_untitled_channel", Effect::ChangesSources),
    ("move_collection", Effect::ChangesSources),
    ("rename_channel", Effect::ChangesSources),
    ("check_collection_name", Effect::Reads),
    ("collection_page_path", Effect::Reads),
    ("delete_channel", Effect::ChangesSources),
    ("list_channel_previews", Effect::Reads),
    ("list_arena_channels", Effect::Reads),
    ("import_arena_channels", Effect::ChangesSources),
    ("save_thumb", Effect::AnnouncesItself),
    ("save_tile_poster", Effect::AnnouncesItself),
    ("list_pending_thumb_upgrades", Effect::Reads),
    ("list_vault_conflict_paths", Effect::Reads),
    ("list_vault_conflicts", Effect::AnnouncesItself),
    ("resolve_vault_conflict", Effect::ChangesSources),
    ("open_settings_window", Effect::Reads),
    ("add_known_vault", Effect::Reads),
    ("forget_known_vault", Effect::Reads),
    ("reorder_known_vaults", Effect::Reads),
    ("space_stats", Effect::Reads),
    ("list_orphan_media", Effect::Reads),
    ("promote_orphan_media", Effect::ChangesSources),
    ("delete_orphan_media", Effect::ChangesSources),
    ("report_native_shell_smoke", Effect::Reads),
    ("youtube_player_url", Effect::Reads),
    ("report_source_video_pointer", Effect::Reads),
    ("start_source_video_download", Effect::Reads),
    ("cancel_source_video_download", Effect::Reads),
    ("source_video_download_status", Effect::Reads),
    // Windows and tabs change no space (SPEC_TABS.md, «Команды»).
    ("get_tab_bootstrap", Effect::Reads),
    ("get_tabbar_bootstrap", Effect::Reads),
    ("report_tab_view", Effect::Reads),
    ("tab_painted", Effect::Reads),
    ("report_tab_history", Effect::Reads),
    ("open_place", Effect::Reads),
    ("step_tab_history", Effect::Reads),
    ("open_tab_search", Effect::Reads),
    ("activate_tab", Effect::Reads),
    ("activate_adjacent_tab", Effect::Reads),
    ("new_tab", Effect::Reads),
    ("close_tab", Effect::Reads),
    ("close_other_tabs", Effect::Reads),
    ("close_tabs_beside", Effect::Reads),
    ("move_tab", Effect::Reads),
    ("set_window_sidebar", Effect::Reads),
    ("toggle_window_sidebar", Effect::Reads),
    ("report_sidebar_overlay", Effect::Reads),
    ("start_window_drag", Effect::Reads),
    ("chrome_double_click", Effect::Reads),
    ("report_window_surface", Effect::Reads),
    ("show_space", Effect::Reads),
    ("spaces_in_tabs", Effect::Reads),
    ("move_tab_to_new_window", Effect::Reads),
    ("begin_tab_drag", Effect::Reads),
    ("report_drop_slot", Effect::Reads),
    ("open_places", Effect::Reads),
    ("begin_element_drag", Effect::Reads),
    ("update_element_drag", Effect::Reads),
    ("end_element_drag", Effect::Reads),
    ("answer_element_tabs", Effect::Reads),
    ("menu_panel_prepare", Effect::Reads),
    ("menu_panel_dispose", Effect::Reads),
    ("menu_panel_ready", Effect::Reads),
    ("menu_panel_open", Effect::Reads),
    ("menu_panel_update", Effect::Reads),
    ("menu_panel_answer", Effect::Reads),
    ("menu_panel_close", Effect::Reads),
    ("menu_panel_request", Effect::Reads),
    ("menu_panel_painted", Effect::Reads),
    ("menu_panel_progress", Effect::Reads),
    ("menu_panel_glass", Effect::Reads),
    ("outside_window_prepare", Effect::Reads),
    ("outside_window_open_preview", Effect::Reads),
    ("outside_window_preview_step", Effect::Reads),
    ("outside_window_report", Effect::Reads),
    #[cfg(debug_assertions)]
    ("frame_cost_focus", Effect::Reads),
];

/// The commands that run on the main thread, each with why it may: none of
/// them reads or writes the files of a space, opens an index or waits for a
/// space's lock. Every other registered command runs off the main thread,
/// where such a wait freezes no window (SPEC_INTEGRATION.md, «Команды вне
/// главного потока»). The tests below hold every registered command to this
/// list.
#[cfg(test)]
pub const MAIN_THREAD_COMMANDS: &[(&str, &str)] = &[
    ("selection_generation", "a counter in memory"),
    ("record_startup_milestone", "one line of the launch trace in the app's data"),
    ("start_startup_maintenance", "restores the saved windows; its work runs on its own thread"),
    ("clipper_extension_folder", "a path in the app's data"),
    ("forget_unavailable_vault", "the app's settings and the tabs"),
    ("read_clipboard_payload", "the system pasteboard"),
    ("display_reduce_transparency", "the system's display options"),
    ("list_shortcut_overrides", "the app's settings"),
    ("save_shortcut_overrides", "the app's settings and the app menu"),
    ("set_shortcut_capture_active", "the app menu"),
    ("open_settings_window", "creates a window"),
    ("forget_known_vault", "the app's settings and the tabs"),
    ("reorder_known_vaults", "the app's settings"),
    ("report_native_shell_smoke", "a diagnostics report outside any space"),
    ("youtube_player_url", "an address of the app's local player page"),
    // A page's reports keep the order it sent them in.
    ("report_source_video_pointer", "the pointer over a source video in memory"),
    // A page's reports keep the order it sent them in (SPEC_EDITING.md,
    // Л3.9): the pool would run two of them in any order.
    ("report_note_edits", "edit sessions in memory"),
    ("end_note_edit", "edit sessions and waiting previews in memory"),
    ("report_edits_flushed", "edit sessions in memory"),
    ("report_focused_editor", "the editor in focus in memory and the app menu"),
    // Windows and tabs: the pages and their layers are made and ordered on
    // the main thread (SPEC_TABS.md, «Команды»).
    ("get_tab_bootstrap", "tabs in memory"),
    ("get_tabbar_bootstrap", "tabs in memory"),
    ("report_tab_view", "tabs in memory"),
    ("tab_painted", "tabs in memory"),
    ("report_tab_history", "tabs in memory"),
    ("open_place", "opens a tab or a window"),
    ("step_tab_history", "tabs in memory"),
    ("open_tab_search", "tabs in memory"),
    ("activate_tab", "shows a tab's page"),
    ("activate_adjacent_tab", "shows a tab's page"),
    ("new_tab", "opens a tab"),
    ("close_tab", "closes a tab"),
    ("close_other_tabs", "closes tabs"),
    ("close_tabs_beside", "closes tabs"),
    ("move_tab", "orders the tabs"),
    ("set_window_sidebar", "tabs in memory"),
    ("toggle_window_sidebar", "tabs in memory, or an event to the tab"),
    ("report_sidebar_overlay", "tabs in memory"),
    ("start_window_drag", "drags the window"),
    ("chrome_double_click", "zooms or minimizes the window"),
    ("report_window_surface", "paints the windows"),
    ("show_space", "shows a tab or opens one"),
    ("spaces_in_tabs", "tabs in memory"),
    ("move_tab_to_new_window", "opens a window"),
    ("begin_tab_drag", "follows the pointer with the window"),
    ("report_drop_slot", "tabs in memory, or opens the tabs of dropped elements"),
    ("open_places", "opens tabs or a window"),
    ("begin_element_drag", "watches the mouse, sets the outside window's frame, events to the bars and pages under the pointer"),
    ("update_element_drag", "sets the outside window's frame, an event to the tab bar under the pointer"),
    ("end_element_drag", "stops watching the mouse, events to the bar or page under the pointer and to the outside window's page"),
    ("answer_element_tabs", "an event to the tab bar that took the elements"),
    // The menus' own window (DESIGN_SYSTEM.md, «Меню в
    // отдельном окне»): AppKit's windows are moved and read on the
    // main thread, and an opening waits for no pool.
    ("menu_panel_prepare", "creates the menu panel's window"),
    ("menu_panel_dispose", "takes the menu panel's window away"),
    ("menu_panel_ready", "checks the menu panel's window for clearness"),
    ("menu_panel_open", "reads the page's place on the screen, moves and shows the menu panel"),
    ("menu_panel_update", "an event to the menu panel's page, in the order the main thread sets"),
    ("menu_panel_answer", "an event to the menu panel's page, in the order the main thread sets"),
    ("menu_panel_close", "hides the menu panel and gives the keyboard back"),
    ("menu_panel_request", "an event to the menu's page, hides the menu panel and gives the keyboard back"),
    ("menu_panel_painted", "reads the windows' state for the log"),
    #[cfg(debug_assertions)]
    ("frame_cost_focus", "the debug copy's run makes its window key and gives the activity back"),
    ("menu_panel_progress", "keeps the menu panel page's last step for the log"),
    ("menu_panel_glass", "lays the system's material under the menu panel's menu, in its window"),
    ("outside_window_prepare", "creates the outside window"),
    ("outside_window_open_preview", "reads the page's place on the screen and sets the outside window's frame"),
    ("outside_window_preview_step", "reads the page's place on the screen, an event to the outside window's page in the order the main thread sets"),
    ("outside_window_report", "checks the outside window for clearness, an event to the source page in the order the main thread sets"),
];

/// What was renamed by a change, so a tab showing the old name follows it
/// (В17, В18).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum RenamedKind {
    Collection,
    Element,
}

/// One rename made by a command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct SpaceRename {
    pub kind: RenamedKind,
    pub from: String,
    pub to: String,
}

impl SpaceRename {
    /// A collection renamed from `from` to `to`.
    pub fn collection(from: &str, to: &str) -> Self {
        Self {
            kind: RenamedKind::Collection,
            from: from.to_string(),
            to: to.to_string(),
        }
    }

    /// An element renamed from the slug `from` to the slug `to`.
    pub fn element(from: &str, to: &str) -> Self {
        Self {
            kind: RenamedKind::Element,
            from: from.to_string(),
            to: to.to_string(),
        }
    }
}

/// `vault-changed`: the sources of the space at `path` changed. `renames`
/// lists what a command renamed; the watcher's news carries none.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct VaultChangedPayload {
    pub path: String,
    pub renames: Vec<SpaceRename>,
    /// `elements.id` of the elements a command changed, added or removed: a tab
    /// reads those rows instead of its whole feed. `None` when the elements are
    /// not known (the watcher, a sync pass, the settings window, a change of
    /// a collection's page): the tab reads its feed in full
    /// (SPEC_INTEGRATION.md, «Список изменённых элементов»).
    pub elements: Option<Vec<i64>>,
}

impl VaultChangedPayload {
    /// News of an outside change to the space at `path`.
    pub fn from_outside(path: String) -> Self {
        Self {
            path,
            renames: Vec::new(),
            elements: None,
        }
    }
}

/// What a command that changes a space answers with: its own answer and the
/// elements it changed. The calling tab reads those rows instead of its whole
/// feed (SPEC_INTEGRATION.md, «Список изменённых элементов»).
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct Changed<T> {
    pub value: T,
    /// `elements.id` of every element row the command wrote, added or removed.
    /// `None` when the elements are not known: the feed is read in full.
    pub elements: Option<Vec<i64>>,
}

/// The news of a change a tab's command makes, addressed when the command
/// begins: to the other tabs of the space the tab showed then (В15). Until
/// 13.10.2026 the space was looked up after the command, and a tab that
/// switched space meanwhile sent the news of a deletion to the space it
/// showed by then, while the tabs of the changed space heard nothing
/// (SPEC_DEEP_AUDIT.md, Е2.12).
pub struct ChangeNews {
    app: AppHandle,
    caller: String,
    space: Option<Arc<OpenSpace>>,
    /// The index of the space, to ask whose the written links are.
    index: Option<std::path::PathBuf>,
    /// The element rows the index writes from here until the news is sent.
    recording: Mutex<Option<FeedRecording>>,
}

impl ChangeNews {
    /// Note the space the tab `webview` shows, before its command runs, and
    /// begin hearing which element rows the index writes.
    ///
    /// Every command of a tab that changes the sources of a space begins
    /// here, so here the change is refused while the space's identity is not
    /// read yet (SPEC_VAULT_LIFECYCLE.md, П22а): nothing has been written.
    ///
    /// # Errors
    ///
    /// [`IdentityInCloud`] while the tab's space is open by the identity the
    /// list of spaces gives its folder.
    pub fn before(webview: &Webview) -> Result<Self, IdentityInCloud> {
        let app = webview.app_handle().clone();
        let space = app.state::<AppState>().space_for(webview.label());
        if let Some(space) = &space {
            space.may_write()?;
        }
        let index = space
            .as_ref()
            .and_then(|space| space.layout().ok())
            .map(|layout| layout.index_db_path());
        Ok(Self {
            app,
            caller: webview.label().to_string(),
            space,
            index,
            recording: Mutex::new(Some(FeedRecording::start())),
        })
    }

    /// The command changed the sources: tell the other tabs of the space it
    /// changed, with the elements it changed. The calling tab knows from the
    /// command's answer.
    pub fn send(&self, renames: Vec<SpaceRename>) {
        self.tell(renames);
    }

    /// [`Self::send`], and the command's answer with the same elements for the
    /// calling tab.
    pub fn answer<T>(&self, value: T, renames: Vec<SpaceRename>) -> Changed<T> {
        Changed {
            value,
            elements: self.tell(renames),
        }
    }

    /// End the recording, tell the other tabs and return the elements told.
    fn tell(&self, renames: Vec<SpaceRename>) -> Option<Vec<i64>> {
        let space = self.space.as_ref()?;
        let elements = self.written();
        let others = news_recipients(&self.app.state::<AppState>().tabs, space.vault_id(), &self.caller);
        announce(&self.app, space, others, renames, elements.clone());
        elements
    }

    /// The elements written since [`Self::before`]; `None` when they cannot be
    /// told: a collection's page changed, the news was already sent, or the
    /// space's index is not there to ask which elements link a new page.
    fn written(&self) -> Option<Vec<i64>> {
        let recording = self
            .recording
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()?;
        match recording.finish() {
            FeedWrites::Nothing => Some(Vec::new()),
            FeedWrites::Unknown => None,
            FeedWrites::Rows(rows) => {
                if let Some(elements) = rows.told_by_element_rows() {
                    return Some(elements);
                }
                // Whose the written links are is read through a connection
                // of its own: the answer never waits for the space's lock,
                // which background work may hold for seconds.
                let index = self.index.as_deref()?;
                let elements = crate::storage::db::open_read_only(index).and_then(|conn| rows.elements(&conn));
                match elements {
                    Ok(elements) => elements,
                    Err(error) => {
                        log::warn!("the changed elements could not be read, the feed is read in full: {error:#}");
                        None
                    }
                }
            }
        }
    }
}

/// Who hears of a change a tab's command made to the space `vault_id`: every
/// other tab of that space, whatever the calling tab shows now.
pub fn news_recipients(tabs: &TabRegistry, vault_id: &str, caller: &str) -> Vec<String> {
    tabs.labels_of(vault_id)
        .into_iter()
        .filter(|label| label != caller)
        .collect()
}

/// A window that is not a tab changed the sources of `space`: tell every tab
/// of that space.
pub fn space_changed_in(app: &AppHandle, space: &OpenSpace) {
    let tabs = app.state::<AppState>().tabs.labels_of(space.vault_id());
    announce(app, space, tabs, Vec::new(), None);
}

fn announce(
    app: &AppHandle,
    space: &OpenSpace,
    labels: Vec<String>,
    renames: Vec<SpaceRename>,
    elements: Option<Vec<i64>>,
) {
    let Some(root) = space.root() else {
        return;
    };
    space_events::emit_to_labels(
        app,
        labels,
        "vault-changed",
        VaultChangedPayload {
            path: root.to_string_lossy().into_owned(),
            renames,
            elements,
        },
    );
}

#[cfg(test)]
mod tests {
    use super::{news_recipients, Effect, COMMAND_EFFECTS, MAIN_THREAD_COMMANDS};
    use crate::commands::spaces::{SelectionStamp, SpaceHost, TabRegistry};
    use std::collections::BTreeSet;
    use std::path::Path;

    /// Е2.12: the news of a change goes to the other tabs of the space the
    /// command changed, even when the calling tab shows another one by the
    /// time the command answers.
    #[test]
    fn the_news_of_a_change_goes_to_the_space_that_changed() {
        let host = SpaceHost::with_grace(std::time::Duration::from_millis(20));
        let tabs = TabRegistry::default();
        let bind = |label: &str, sequence: u64, space: &str| {
            let stamp = SelectionStamp { generation: 1, sequence };
            let stamp = tabs.begin_selection(label, stamp).unwrap();
            tabs.bind(label, stamp, host.lease(space)).unwrap();
        };
        bind("tab-a", 1, "space-x");
        bind("tab-b", 1, "space-x");
        bind("tab-c", 1, "space-y");
        // The command of tab-a began on space X...
        let changed = tabs.space_of("tab-a").unwrap();
        // ...and tab-a switched to space Y before it answered.
        bind("tab-a", 2, "space-y");
        assert_eq!(news_recipients(&tabs, changed.vault_id(), "tab-a"), vec!["tab-b".to_string()]);
        // Looked up after the command, as before 13.10.2026, the news went
        // to the space the tab shows now.
        let now = tabs.space_of("tab-a").unwrap();
        assert_eq!(news_recipients(&tabs, now.vault_id(), "tab-a"), vec!["tab-c".to_string()]);
    }

    fn source(relative: &str) -> String {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
        std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
    }

    /// The text of every command module.
    fn command_modules() -> Vec<String> {
        std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands"))
            .unwrap()
            .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
            .collect()
    }

    /// Whether the command `name` runs off the main thread: an `async fn`,
    /// or `async` among the arguments of its `#[tauri::command]`. `None` when
    /// no module declares it.
    fn runs_off_main_thread(modules: &[String], name: &str) -> Option<bool> {
        modules.iter().find_map(|text| {
            if text.contains(&format!("pub async fn {name}(")) {
                return Some(true);
            }
            let start = text.find(&format!("pub fn {name}("))?;
            let attribute_start = text[..start].rfind("#[tauri::command")?;
            let attribute = &text[attribute_start..start];
            let attribute = &attribute[..attribute.find(']').unwrap_or(attribute.len())];
            let arguments = attribute
                .split_once('(')
                .map_or("", |(_, arguments)| arguments.trim_end_matches(')'));
            Some(arguments.split(',').any(|argument| argument.trim() == "async"))
        })
    }

    /// A command waits for the files of a space, its index or its lock, and
    /// background work may hold them for seconds; on the main thread every
    /// window freezes meanwhile (13.10.2026: Delete of a media file stood
    /// about 30 s with the spinning cursor in a space of 700 elements in
    /// iCloud). So every command runs off the main thread but those
    /// `MAIN_THREAD_COMMANDS` names with the reason it may.
    #[test]
    fn no_command_runs_on_the_main_thread_unless_listed() {
        let modules = command_modules();
        let listed: BTreeSet<&str> = MAIN_THREAD_COMMANDS.iter().map(|(name, _)| *name).collect();
        assert_eq!(listed.len(), MAIN_THREAD_COMMANDS.len(), "a command is listed twice");
        let mut unlisted = Vec::new();
        let mut stale = Vec::new();
        for (name, _) in COMMAND_EFFECTS {
            let off_main_thread = runs_off_main_thread(&modules, name)
                .unwrap_or_else(|| panic!("{name} not found"));
            match (listed.contains(name), off_main_thread) {
                (false, false) => unlisted.push(*name),
                (true, true) => stale.push(*name),
                _ => {}
            }
        }
        assert!(
            unlisted.is_empty(),
            "on the main thread: declare them `async`, or list them in MAIN_THREAD_COMMANDS with the reason they may: {unlisted:?}"
        );
        assert!(
            stale.is_empty(),
            "off the main thread: take them off MAIN_THREAD_COMMANDS: {stale:?}"
        );
        let registered: BTreeSet<&str> = COMMAND_EFFECTS.iter().map(|(name, _)| *name).collect();
        for name in &listed {
            assert!(registered.contains(name), "{name} is listed but not registered");
        }
    }

    /// The guard above reads the declarations right: a plain command is on
    /// the main thread, `async` in the attribute or the signature is off it.
    #[test]
    fn main_thread_guard_reads_the_declaration() {
        let modules = vec![[
            "#[tauri::command]\npub fn plain(a: u8) {}\n",
            "#[tauri::command(rename_all = \"snake_case\")]\npub fn renamed(a: u8) {}\n",
            "#[tauri::command(async, rename_all = \"snake_case\")]\npub fn pooled(a: u8) {}\n",
            "#[tauri::command(rename_all = \"snake_case\", async)]\npub fn pooled_late(a: u8) {}\n",
            "#[tauri::command]\npub async fn awaited(a: u8) {}\n",
        ]
        .concat()];
        assert_eq!(runs_off_main_thread(&modules, "plain"), Some(false));
        assert_eq!(runs_off_main_thread(&modules, "renamed"), Some(false));
        assert_eq!(runs_off_main_thread(&modules, "pooled"), Some(true));
        assert_eq!(runs_off_main_thread(&modules, "pooled_late"), Some(true));
        assert_eq!(runs_off_main_thread(&modules, "awaited"), Some(true));
        assert_eq!(runs_off_main_thread(&modules, "missing"), None);
    }

    /// The commands the app registers in the build that runs the tests, by
    /// their last path segment: an entry under `#[cfg(debug_assertions)]`
    /// only in the debug build.
    fn registered() -> BTreeSet<String> {
        registered_entries()
            .into_iter()
            .filter(|(_, debug_only)| cfg!(debug_assertions) || !debug_only)
            .map(|(name, _)| name)
            .collect()
    }

    /// Each entry of the handler list, and whether it stands under
    /// `#[cfg(debug_assertions)]`.
    fn registered_entries() -> Vec<(String, bool)> {
        let lib = source("src/lib.rs");
        let start = lib.find("generate_handler![").expect("a handler list");
        let element = &lib[start..lib[start..].find("])").map(|end| start + end).unwrap()];
        let mut debug_only = false;
        let mut entries = Vec::new();
        for line in element.lines().map(str::trim) {
            if line.starts_with("#[cfg(") {
                debug_only = line == "#[cfg(debug_assertions)]";
            } else if line.ends_with(',') && line.contains("::") {
                entries.push((line.trim_end_matches(',').rsplit("::").next().unwrap().to_string(), debug_only));
                debug_only = false;
            }
        }
        entries
    }

    /// The commands only the debug build has: the frame cost run's
    /// (SPEC_GLASS_ROW.md, СР19). The release build registers none of them,
    /// and its lists name none of them.
    const DEBUG_ONLY_COMMANDS: &[&str] = &["frame_cost_focus"];

    #[test]
    fn debug_only_commands_are_registered_in_the_debug_build_alone() {
        let gated: BTreeSet<String> =
            registered_entries().into_iter().filter(|(_, debug_only)| *debug_only).map(|(name, _)| name).collect();
        let expected: BTreeSet<String> = DEBUG_ONLY_COMMANDS.iter().map(|name| name.to_string()).collect();
        assert_eq!(gated, expected, "the handler list gates exactly these commands on the debug build");
        // The module of the frame cost run is compiled into the debug build
        // alone, so the release build cannot reach its command at all.
        let modules = source("src/commands/mod.rs");
        assert!(modules.contains("#[cfg(debug_assertions)]\npub mod frame_cost;"), "commands/mod.rs gates frame_cost");
        let effects: BTreeSet<&str> = COMMAND_EFFECTS.iter().map(|(name, _)| *name).collect();
        let main_thread: BTreeSet<&str> = MAIN_THREAD_COMMANDS.iter().map(|(name, _)| *name).collect();
        for name in DEBUG_ONLY_COMMANDS {
            assert_eq!(registered().contains(*name), cfg!(debug_assertions), "{name} is registered in this build");
            assert_eq!(effects.contains(name), cfg!(debug_assertions), "{name} has an effect in this build");
            assert_eq!(main_thread.contains(name), cfg!(debug_assertions), "{name} is listed for the main thread in this build");
        }
    }

    #[test]
    fn every_registered_command_has_one_effect() {
        let listed: Vec<&str> = COMMAND_EFFECTS.iter().map(|(name, _)| *name).collect();
        let unique: BTreeSet<&str> = listed.iter().copied().collect();
        assert_eq!(unique.len(), listed.len(), "a command is listed twice");
        let listed: BTreeSet<String> = unique.into_iter().map(str::to_string).collect();
        assert_eq!(listed, registered());
    }

    #[test]
    fn every_command_that_changes_sources_tells_the_other_tabs() {
        let modules = command_modules();
        for (name, effect) in COMMAND_EFFECTS {
            if *effect != Effect::ChangesSources {
                continue;
            }
            let body = modules
                .iter()
                .find_map(|text| {
                    let start = text
                        .find(&format!("pub fn {name}("))
                        .or_else(|| text.find(&format!("pub async fn {name}(")))?;
                    let end = text[start..].find("\n}\n").map_or(text.len(), |end| start + end);
                    Some(text[start..end].to_string())
                })
                .unwrap_or_else(|| panic!("{name} not found"));
            assert!(
                body.contains("ChangeNews::before") || body.contains("space_changed_in"),
                "{name} changes sources but tells no other tab"
            );
        }
    }

    /// The commands listed as reading that still write a space's derived
    /// store or folder: a marker, a journal, a place in an audio, a
    /// download into the space, the opening's pass.
    const READS_THAT_WRITE: &[&str] = &[
        "complete_first_element_marker",
        "discard_unsaved_edits",
        "dismiss_cloud_recommendation",
        "dismiss_edit_recovery",
        "keep_unsaved_edits",
        "list_edit_recovery",
        "set_article_audio_position",
        "start_source_video_download",
        "start_vault_sync",
    ];

    /// The commands that write a space's derived store before its identity
    /// is read, each with why it may (SPEC_EDITING.md, Л3.10).
    const WRITES_BEFORE_IDENTITY: &[(&str, &str)] = &[
        ("keep_unsaved_edits", "the person's text the note could not take: not keeping it loses it"),
        ("discard_unsaved_edits", "removes only a copy whose text is in its note"),
        ("list_edit_recovery", "removes only a copy whose text is in its note"),
    ];

    /// SPEC_VAULT_LIFECYCLE.md, П22а: nothing writes a space whose identity
    /// is not read yet. Every command that writes one asks first, through
    /// `ChangeNews::before` or the space's own answer, before it writes.
    #[test]
    fn every_command_that_writes_a_space_asks_whether_it_may() {
        let modules = command_modules();
        let effects: BTreeSet<&str> = COMMAND_EFFECTS.iter().map(|(name, _)| *name).collect();
        for name in READS_THAT_WRITE {
            assert!(effects.contains(name), "{name} is not a registered command");
        }
        for (name, _) in WRITES_BEFORE_IDENTITY {
            assert!(READS_THAT_WRITE.contains(name), "{name} is not listed as a command that writes");
        }
        for (name, effect) in COMMAND_EFFECTS {
            if *effect == Effect::Reads && !READS_THAT_WRITE.contains(name) {
                continue;
            }
            if WRITES_BEFORE_IDENTITY.iter().any(|(listed, _)| listed == name) {
                continue;
            }
            let body = modules
                .iter()
                .find_map(|text| {
                    let start = text
                        .find(&format!("pub fn {name}("))
                        .or_else(|| text.find(&format!("pub async fn {name}(")))?;
                    let end = text[start..].find("\n}\n").map_or(text.len(), |end| start + end);
                    Some(text[start..end].to_string())
                })
                .unwrap_or_else(|| panic!("{name} not found"));
            assert!(
                ["ChangeNews::before(&webview)?", "may_write()?", "tab_layout_for_write(", "identity_presumed()"]
                    .iter()
                    .any(|gate| body.contains(gate)),
                "{name} writes a space without asking whether its identity is read"
            );
        }
    }

    /// A command that writes waits for the space's lock and the index, which
    /// background work may hold for seconds. A synchronous Tauri command runs
    /// on the main thread and freezes every window meanwhile, so every
    /// command that writes runs off it: an `async fn`, or `async` in its
    /// attribute (SPEC_INTEGRATION.md, «Команды вне главного потока»), and
    /// none may be listed in `MAIN_THREAD_COMMANDS`.
    #[test]
    fn no_command_that_writes_runs_on_the_main_thread() {
        let modules = command_modules();
        for (name, effect) in COMMAND_EFFECTS {
            if *effect == Effect::Reads {
                continue;
            }
            assert_eq!(
                runs_off_main_thread(&modules, name),
                Some(true),
                "{name} writes but runs on the main thread"
            );
            assert!(
                !MAIN_THREAD_COMMANDS.iter().any(|(listed, _)| listed == name),
                "{name} writes: it may not be listed for the main thread"
            );
        }
    }
}
