/// The local link of `mine clip` to the clipper (SPEC_AGENT_CLIP.md, АК5).
pub mod agent_clip;
#[cfg(feature = "desktop")]
mod asset_protocol;
#[cfg(feature = "desktop")]
pub mod bindings;
#[cfg(feature = "desktop")]
pub mod cli;
#[cfg(feature = "desktop")]
mod cli_clip;
pub mod cli_mutations;
#[cfg(feature = "desktop")]
mod commands;
#[cfg(feature = "desktop")]
pub use commands::clipper_setup::{
    install_development_runtime, DevelopmentRuntimeInputs, DevelopmentRuntimeReport,
    RuntimeInstallationError,
};
pub mod app_config;
// The screen a check shows its windows on: the window tests and the native
// shell check's launch (SPEC_SYSTEM_RELIABILITY.md, INV-05).
pub mod check_screen;
pub mod clipper_registration;
pub mod domain;
#[cfg(feature = "desktop")]
mod frame_context_menu;
/// The hook on WebKit's context menu, for `tests/frame_context_menu_window.rs`.
#[cfg(all(feature = "desktop", target_os = "macos"))]
pub use frame_context_menu::native as frame_context_menu_native;
#[cfg(feature = "desktop")]
mod menu_panel;
/// The menu panel's own window, for `tests/menu_panel_window.rs`.
#[cfg(all(feature = "desktop", target_os = "macos"))]
pub use menu_panel::window as menu_panel_window;
#[cfg(feature = "desktop")]
mod outside_window;
/// The outside window's AppKit parts, for `tests/outside_window.rs`.
#[cfg(all(feature = "desktop", target_os = "macos"))]
pub use outside_window::native::window as outside_window_parts;
#[cfg(feature = "desktop")]
mod import;
pub mod markdown_images;
pub mod markdown_selection;
#[cfg(feature = "desktop")]
pub mod mcp;
pub mod net;
pub mod runtime_installation;
pub mod runtime_protocol;
pub mod space_registry;
pub mod storage;
#[cfg(test)]
pub(crate) mod test_log;
pub mod tool_process;
#[cfg(feature = "desktop")]
mod shutdown;
#[cfg(feature = "desktop")]
mod source_video_download;
#[cfg(feature = "desktop")]
mod right_press;
#[cfg(feature = "desktop")]
mod startup_failure;
#[cfg(feature = "desktop")]
mod swipe_gesture;
#[cfg(feature = "desktop")]
mod tabs;
#[cfg(feature = "desktop")]
pub mod update_activation;
#[cfg(feature = "desktop")]
pub mod updater;
pub mod util;
pub mod ytdlp_update;
#[cfg(feature = "desktop")]
mod watcher;
#[cfg(feature = "desktop")]
mod youtube_embed;

#[cfg(feature = "desktop")]
use commands::state::AppState;
#[cfg(feature = "desktop")]
use commands::window_chrome::{MENU_ID_TOGGLE_SIDEBAR, MENU_ID_VIEW};
#[cfg(feature = "desktop")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(feature = "desktop")]
use tauri::menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
#[cfg(feature = "desktop")]
use tauri::Manager;

/// File and Window menu items about tabs and windows (SPEC_TABS.md, В57).
#[cfg(feature = "desktop")]
const MENU_ID_NEW_TAB: &str = "tabs-new-tab";
#[cfg(feature = "desktop")]
const MENU_ID_NEW_WINDOW: &str = "tabs-new-window";
#[cfg(feature = "desktop")]
const MENU_ID_CLOSE_TAB: &str = "tabs-close-tab";
#[cfg(feature = "desktop")]
const MENU_ID_CLOSE_WINDOW: &str = "tabs-close-window";
#[cfg(feature = "desktop")]
const MENU_ID_PREVIOUS_TAB: &str = "tabs-previous-tab";
#[cfg(feature = "desktop")]
const MENU_ID_NEXT_TAB: &str = "tabs-next-tab";
#[cfg(feature = "desktop")]
const MENU_ID_MOVE_TAB_TO_NEW_WINDOW: &str = "tabs-move-to-new-window";
/// `tabs-select-1` … `tabs-select-8` pick a tab by position, `tabs-select-9`
/// the last tab.
#[cfg(feature = "desktop")]
const MENU_ID_SELECT_TAB_PREFIX: &str = "tabs-select-";
#[cfg(feature = "desktop")]
const MENU_ID_FIND_ELEMENTS: &str = "surface-search-find-elements";
#[cfg(feature = "desktop")]
const MENU_ID_FIND_CHANNELS: &str = "surface-search-find-channels";
/// App menu item opening the standalone settings window (`Cmd+,`).
#[cfg(feature = "desktop")]
const MENU_ID_SETTINGS: &str = "open-settings-window";
/// How large `Mine.log` grows before it is set aside under its date. The
/// plugin's default, 40 KB with the file deleted, held a few minutes of a
/// busy session: the line about the clipper helper's installation was gone
/// before anyone read it (13.10.2026).
#[cfg(feature = "desktop")]
const APP_LOG_MAX_BYTES: u128 = 5 * 1024 * 1024;
/// How many set-aside log files stay beside the current one.
#[cfg(feature = "desktop")]
const APP_LOG_KEPT_FILES: usize = 4;
#[cfg(feature = "desktop")]
static SHORTCUT_CAPTURE_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(feature = "desktop")]
pub(crate) fn application_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = application_context();
    // Where the log is, kept before the build consumes the context: a launch
    // that fails reports there (SPEC_STARTUP_PERFORMANCE.md, S7).
    let log = startup_failure::AppLogLocation::of(&context);
    // The native shell check runs while the person works: it takes no focus
    // (SPEC_SYSTEM_RELIABILITY.md, INV-05).
    let presence = commands::native_shell_smoke::presence(
        commands::native_shell_smoke::enabled(),
        commands::native_shell_smoke::inactive(),
    );
    let built = crate::asset_protocol::register(tauri::Builder::default())
        .manage(AppState::new())
        .manage(updater::UpdateService::default())
        .manage(youtube_embed::YoutubeEmbedServer::default())
        .manage(source_video_download::SourceVideoDownloads::default())
        // Article audio commands are registered only with the `article-audio`
        // feature; `generate_handler!` takes a flat list, so the gate lives on
        // this attribute rather than on individual entries.
        .invoke_handler(tauri::generate_handler![
            commands::tabs::get_tab_bootstrap,
            commands::tabs::get_tabbar_bootstrap,
            commands::tabs::report_tab_view,
            commands::tabs::tab_painted,
            commands::tabs::tab_element_painted,
            commands::tabs::report_tab_history,
            commands::tabs::open_place,
            commands::tabs::step_tab_history,
            commands::tabs::open_tab_search,
            commands::tabs::activate_tab,
            commands::tabs::activate_adjacent_tab,
            commands::tabs::new_tab,
            commands::tabs::close_tab,
            commands::tabs::close_other_tabs,
            commands::tabs::close_tabs_beside,
            commands::tabs::move_tab,
            commands::tabs::set_window_sidebar,
            commands::tabs::toggle_window_sidebar,
            commands::tabs::report_sidebar_overlay,
            commands::tabs::start_window_drag,
            commands::tabs::chrome_double_click,
            commands::tabs::report_window_surface,
            commands::tabs::spaces_in_tabs,
            commands::tabs::move_tab_to_new_window,
            commands::tabs::begin_tab_drag,
            commands::tabs::report_drop_slot,
            commands::tabs::open_places,
            commands::tabs::begin_element_drag,
            commands::tabs::update_element_drag,
            commands::tabs::element_drag_handed,
            commands::tabs::end_element_drag,
            commands::tabs::report_element_action,
            commands::tabs::element_drop_is_here,
            commands::tabs::element_drop_lands,
            commands::tabs::open_dropped_elements,
            commands::tabs::answer_element_tabs,
            #[cfg(feature = "article-audio")]
            commands::article_audio::get_article_audio_state,
            #[cfg(feature = "article-audio")]
            commands::article_audio::generate_article_audio,
            #[cfg(feature = "article-audio")]
            commands::article_audio::delete_article_audio,
            #[cfg(feature = "article-audio")]
            commands::article_audio::set_article_audio_position,
            commands::vault::select_vault,
            commands::vault::open_vault,
            commands::vault::selection_generation,
            commands::vault::get_vault_path,
            commands::vault::list_known_vaults,
            commands::vault::list_spaces,
            commands::vault::start_vault_sync,
            commands::startup::record_startup_milestone,
            commands::startup::start_startup_maintenance,
            commands::vault::sweep_vault_thumbnails,
            commands::updates::get_update_status,
            commands::updates::check_for_updates,
            commands::updates::download_update,
            commands::updates::install_update,
            commands::updates::restore_previous_update,
            commands::icloud_progress::icloud_download_progress,
            commands::icloud_progress::note_download_progress,
            commands::cloud_recommendation::cloud_recommendation_state,
            commands::cloud_recommendation::dismiss_cloud_recommendation,
            commands::vault::first_element_marker_pending,
            commands::vault::complete_first_element_marker,
            commands::vault::space_onboarding_pending,
            commands::clipper_setup::clipper_extension_folder,
            commands::vault::get_unavailable_vault,
            commands::vault::forget_unavailable_vault,
            commands::vault::get_vault_write_layout,
            commands::vault::set_vault_write_layout,
            commands::elements::list_grid_elements,
            commands::elements::read_feed_changes,
            commands::graph::list_graph_snapshot,
            commands::elements::get_element,
            commands::element_associations::list_element_associations,
            commands::elements::resolve_note_link,
            commands::elements::suggest_note_links,
            commands::elements::create_element,
            commands::elements::create_media_asset_element,
            commands::elements::rename_media_asset,
            commands::elements::prepare_delete_media_asset,
            commands::elements::delete_media_asset,
            commands::elements::remove_media_asset_from_element,
            commands::elements::delete_source_video,
            commands::elements::copy_media_asset_to_clipboard,
            commands::elements::arm_media_file_drag,
            commands::element_copy::copy_elements_here,
            commands::element_copy::copy_elements_to_space,
            commands::clipboard::read_clipboard_payload,
            commands::display_options::display_reduce_transparency,
            commands::shortcuts::list_shortcut_overrides,
            commands::shortcuts::save_shortcut_overrides,
            commands::shortcuts::set_shortcut_capture_active,
            commands::elements::extract_text_selection,
            commands::elements::delete_text_selection,
            commands::elements::toggle_task_item,
            commands::note_edit::begin_note_edit,
            commands::note_edit::save_note_body,
            commands::note_edit::note_body_state,
            commands::edit_sessions::report_note_edits,
            commands::edit_sessions::end_note_edit,
            commands::edit_sessions::report_edits_flushed,
            commands::edit_recovery::keep_unsaved_edits,
            commands::edit_recovery::discard_unsaved_edits,
            commands::edit_recovery::list_edit_recovery,
            commands::edit_recovery::dismiss_edit_recovery,
            commands::edit_menu::report_focused_editor,
            commands::elements::rename_element_file,
            commands::elements::check_element_rename,
            commands::elements::prepare_delete_element,
            commands::elements::prepare_delete_elements,
            commands::elements::delete_element,
            commands::elements::delete_elements,
            commands::elements::merge_elements,
            commands::tags::add_tag,
            commands::tags::remove_tag,
            commands::tags::set_elements_membership,
            commands::search::search_grid_elements,
            commands::channels::list_taxonomy_snapshot,
            commands::channels::create_channel,
            commands::channels::create_untitled_channel,
            commands::collection_order::move_collection,
            commands::channels::rename_channel,
            commands::channels::check_collection_name,
            commands::channels::collection_page_path,
            commands::channels::delete_channel,
            commands::channels::list_channel_previews,
            commands::import::list_arena_channels,
            commands::import::import_arena_channels,
            commands::thumbnails::save_thumb,
            commands::thumbnails::save_tile_poster,
            commands::thumbnails::list_pending_thumb_upgrades,
            commands::conflicts::list_vault_conflict_paths,
            commands::conflicts::list_vault_conflicts,
            commands::conflicts::resolve_vault_conflict,
            commands::settings::open_settings_window,
            commands::settings::add_known_vault,
            commands::settings::forget_known_vault,
            commands::settings::reorder_known_vaults,
            commands::vault::rename_space_folder,
            commands::settings::space_folder,
            commands::settings::space_stats,
            commands::settings::list_orphan_media,
            commands::settings::promote_orphan_media,
            commands::settings::delete_orphan_media,
            commands::native_shell_smoke::report_native_shell_smoke,
            commands::youtube_player::youtube_player_url,
            commands::youtube_player::report_source_video_pointer,
            commands::source_video_download::start_source_video_download,
            commands::source_video_download::cancel_source_video_download,
            commands::source_video_download::source_video_download_status,
            commands::menu_panel::menu_panel_prepare,
            commands::menu_panel::menu_panel_dispose,
            commands::menu_panel::menu_panel_ready,
            commands::menu_panel::menu_panel_open,
            commands::menu_panel::menu_panel_update,
            commands::menu_panel::menu_panel_answer,
            commands::menu_panel::menu_panel_close,
            commands::menu_panel::menu_panel_request,
            commands::menu_panel::menu_panel_painted,
            commands::menu_panel::menu_panel_progress,
            commands::menu_panel::menu_panel_glass,
            commands::outside_window::outside_window_prepare,
            commands::outside_window::outside_window_open_preview,
            commands::outside_window::outside_window_preview_step,
            commands::outside_window::outside_window_report,
        ])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // Copying a path is a desktop operation, not a web one: WKWebView
        // refuses navigator.clipboard once the menu that triggered it takes
        // focus away, and the rejection is invisible.
        .plugin(tauri_plugin_clipboard_manager::init())
        .on_menu_event(|app, event| on_menu_event(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            // Tab windows handle their own events (`crate::tabs`).
            if window.label() == "settings"
                && matches!(
                    event,
                    tauri::WindowEvent::Focused(false) | tauri::WindowEvent::Destroyed
                )
            {
                let _ = set_shortcut_capture_menu(window.app_handle(), false);
            }
        })
        .setup(|app| {
            // Reads of notes and media iCloud took away bring them down,
            // whatever process started Mine (SPEC_CLOUD_STORAGE.md, Х23).
            if let Err(error) = storage::cloud_files::let_reads_bring_contents_down() {
                log::warn!("reads of files in iCloud follow the inherited policy: {error}");
            }
            updater::initialize(app.handle());
            // «Reduce transparency» reaches every page (SPEC_GLASS_MENUS.md, ГМ6).
            commands::display_options::watch(app.handle());
            // The lock is keyed by the build's identifier: a side instance
            // (`bun run dev:side`, identifier `com.mine.app.dev`) runs next to
            // the installed app with its own lock and its own data directory.
            let instance_id = commands::native_shell_smoke::instance_id(
                &app.config().identifier,
                commands::native_shell_smoke::enabled(),
                commands::native_shell_smoke::inactive(),
            );
            match crate::util::acquire_single_instance(&instance_id)? {
                crate::util::SingleInstanceAcquire::Primary(guard) => {
                    app.state::<AppState>().set_instance_guard(guard)?;
                    crate::util::reset_startup_trace(app.handle());
                    crate::util::append_startup_trace(app.handle(), "process", "started");
                    crate::util::append_startup_trace(app.handle(), "setup", "start");
                }
                crate::util::SingleInstanceAcquire::Secondary => {
                    log::warn!("second Mine instance suppressed");
                    std::process::exit(0);
                }
            }

            // The two-finger swipe is recognised here, where the system
            // describes its phases, and reaches the interface as a decision.
            swipe_gesture::install(app.handle().clone());

            // A right click brings its window and Mine forward, as a left
            // one does (SPEC_TABS.md, В85).
            right_press::install(app.handle());

            // A right click inside the embedded video player opens Mine's
            // menu instead of WebKit's frame menu.
            frame_context_menu::install(app.handle());

            // Pages show hover while their window is not key or Mine is
            // not the active app (SPEC_TABS.md, В85): before any page exists.
            tabs::native::hover_in_background();


            // Every build logs, to stdout and to a file with the time of each
            // line in the app's log folder: a failure that is not the person's
            // to see still leaves a trace (SPEC_DEEP_AUDIT.md, Н11). Until
            // 13.10.2026 only the debug build had a logger, and every
            // `log::warn!` of an installed Mine went nowhere.
            // A full file is set aside under its date and the newest ones
            // stay: the journal keeps the past (APP_LOG_MAX_BYTES).
            app.handle().plugin(
                tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Info)
                    .max_file_size(APP_LOG_MAX_BYTES)
                    .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(
                        APP_LOG_KEPT_FILES,
                    ))
                    .build(),
            )?;

            // ── Native macOS menu ────────────────────────────────────────
            //
            // Built from the same shortcut overrides the interface uses, and
            // rebuilt when they change: in macOS a menu accelerator consumes
            // the key event before the webview sees it, so a stale menu would
            // fire the old command or swallow the new one.
            let menu = build_app_menu(
                app.handle(),
                &commands::shortcuts::load_overrides(app.handle()),
            )?;
            app.set_menu(menu)?;

            // The tab windows (SPEC_TABS.md, В35). The native shell check
            // runs beside the person's Mine and keeps its hands off their
            // saved windows (В34).
            let saved_windows_dir = if commands::native_shell_smoke::enabled() {
                None
            } else {
                app.path().app_data_dir().ok()
            };
            // The CLI and the MCP server compare their build with the app's
            // (SPEC_DEEP_AUDIT.md, Е2.22); off the launch's critical path.
            if let Some(dir) = saved_windows_dir.clone() {
                let recorded = std::thread::Builder::new()
                    .name("record-app-build".into())
                    .spawn(move || {
                        if let Err(error) = runtime_protocol::record_app_build(&dir) {
                            log::warn!("cannot record the app's build: {error}");
                        }
                    });
                if let Err(error) = recorded {
                    log::warn!("cannot record the app's build: {error}");
                }
            }
            app.manage(tabs::TabShell::new(saved_windows_dir));
            // The check's windows stand on the check screen (INV-05): read
            // here, on the main thread, before the first of them.
            commands::native_shell_smoke::remember_check_area();
            // The menus' own window, made on the first page's request
            // (DESIGN_SYSTEM.md, «Меню в отдельном окне»).
            app.manage(menu_panel::MenuPanel::default());
            tabs::restore(app.handle())?;
            crate::util::append_startup_trace(app.handle(), "window", "created");
            // The clipper maintenance starts after the page's first frame;
            // a launch whose window nobody sees paints none and starts it at
            // a deadline instead (SPEC_ONBOARDING.md, О5).
            commands::startup::arm_launch_deadline(app.handle());

            crate::util::append_startup_trace(app.handle(), "setup", "done");

            Ok(())
        })
        .build(context);
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut app = match built {
        Ok(app) => app,
        Err(error) => startup_failure::exit_with(&error, &log),
    };
    // A policy tao applies as the app finishes launching, right before it
    // asks AppKit to make the app the active one: AppKit refuses that and
    // every later activation, by a call of the app or by a click.
    #[cfg(target_os = "macos")]
    if !presence.may_become_active {
        app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
    }
    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => commands::app_open::receive(app, &urls),
        // Quitting keeps every window as it stands for the next launch
        // (SPEC_TABS.md, В33) and finishes what began first: downloads
        // stop and keep their videos, writes are waited for
        // (SPEC_DEEP_AUDIT.md, Н3).
        tauri::RunEvent::ExitRequested { api, .. } => {
            let may_exit = shutdown::exit_requested(app);
            if !may_exit {
                api.prevent_exit();
            }
        }
        _ => {}
    });
}

/// The application menu, with accelerators resolved from the user's overrides.
#[cfg(feature = "desktop")]
fn build_app_menu(
    app: &tauri::AppHandle,
    overrides: &commands::shortcuts::ShortcutOverrides,
) -> anyhow::Result<tauri::menu::Menu<tauri::Wry>> {
    // Menu ids that mirror a command in the registry. A rebound command takes
    // its accelerator from the override; the rest keep the shipped default.
    let accelerator = |command_id: &str, fallback: &str| -> String {
        overrides
            .get(command_id)
            .map(|binding| binding.accelerator())
            .unwrap_or_else(|| fallback.to_string())
    };

    let settings_item = MenuItemBuilder::with_id(MENU_ID_SETTINGS, "Settings…")
        .accelerator(accelerator("settings", "CmdOrCtrl+,"))
        .build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Mine")
        .about(Some(AboutMetadata {
            name: Some("Mine".into()),
            version: Some(env!("CARGO_PKG_VERSION").into()),
            copyright: Some("2026".into()),
            credits: Some("Local-first visual bookmarking".into()),
            ..Default::default()
        }))
        .separator()
        .item(&settings_item)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let find_elements_item = MenuItemBuilder::with_id(MENU_ID_FIND_ELEMENTS, "Find Elements")
        .accelerator(accelerator("find-elements", "CmdOrCtrl+F"))
        .build(app)?;
    let find_channels_item = MenuItemBuilder::with_id(MENU_ID_FIND_CHANNELS, "Find Collections")
        .accelerator(accelerator("find-collections", "CmdOrCtrl+Shift+F"))
        .build(app)?;

    // Undo, Redo and Select All are Mine's own items with the stock titles
    // and keys (SPEC_EDITING.md, Л12): a note editor in focus carries them
    // out, anywhere else they send the stock items' actions. Cut, Copy and
    // Paste stay stock: the page's clipboard events reach the editor.
    let edit_item = |command: domain::edit_menu::EditMenuCommand| -> anyhow::Result<tauri::menu::MenuItem<tauri::Wry>> {
        Ok(MenuItemBuilder::with_id(command.menu_id(), command.title())
            .accelerator(command.accelerator())
            .build(app)?)
    };
    let edit_menu = SubmenuBuilder::with_id(app, commands::edit_menu::MENU_ID_EDIT, "Edit")
        .item(&edit_item(domain::edit_menu::EditMenuCommand::Undo)?)
        .item(&edit_item(domain::edit_menu::EditMenuCommand::Redo)?)
        .separator()
        .cut()
        .copy()
        .paste()
        .item(&edit_item(domain::edit_menu::EditMenuCommand::SelectAll)?)
        .separator()
        .item(&find_elements_item)
        .item(&find_channels_item)
        .build()?;

    let toggle_sidebar_item = MenuItemBuilder::with_id(MENU_ID_TOGGLE_SIDEBAR, "Hide Sidebar")
        .accelerator(accelerator("toggle-sidebar", "Ctrl+Cmd+S"))
        .build(app)?;
    let view_menu = SubmenuBuilder::with_id(app, MENU_ID_VIEW, "View")
        .item(&toggle_sidebar_item)
        .separator()
        .fullscreen()
        .build()?;

    // Tabs and windows (SPEC_TABS.md, В57, В58): the File items are Mine's
    // own, the stock close item would hold ⌘W for the whole window.
    let item = |id: &str, title: &str, keys: &str| -> anyhow::Result<tauri::menu::MenuItem<tauri::Wry>> {
        Ok(MenuItemBuilder::with_id(id, title).accelerator(keys).build(app)?)
    };
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&item(MENU_ID_NEW_TAB, "New Tab", "CmdOrCtrl+T")?)
        .item(&item(MENU_ID_NEW_WINDOW, "New Window", "CmdOrCtrl+N")?)
        .separator()
        .item(&item(MENU_ID_CLOSE_TAB, "Close Tab", "CmdOrCtrl+W")?)
        .item(&item(MENU_ID_CLOSE_WINDOW, "Close Window", "CmdOrCtrl+Shift+W")?)
        .build()?;

    let mut window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .item(&item(MENU_ID_PREVIOUS_TAB, "Show Previous Tab", "CmdOrCtrl+Shift+[")?)
        .item(&item(MENU_ID_NEXT_TAB, "Show Next Tab", "CmdOrCtrl+Shift+]")?)
        .item(&MenuItemBuilder::with_id(MENU_ID_MOVE_TAB_TO_NEW_WINDOW, "Move Tab to New Window").build(app)?)
        .separator();
    for position in 1..=9 {
        let title = if position == 9 {
            "Select Last Tab".to_string()
        } else {
            format!("Select Tab {position}")
        };
        window_menu = window_menu.item(&item(
            &format!("{MENU_ID_SELECT_TAB_PREFIX}{position}"),
            &title,
            &format!("CmdOrCtrl+{position}"),
        )?);
    }
    let window_menu = window_menu.build()?;

    Ok(MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
        .build()?)
}

/// The tab window a menu command acts on: the one in focus, else the last
/// one (SPEC_TABS.md, В21).
#[cfg(feature = "desktop")]
fn menu_window(app: &tauri::AppHandle) -> Option<domain::windows::WindowId> {
    tabs::focused_tab_window(app).or_else(|| tabs::last_window(app))
}

/// The visible tab of the window a menu command acts on.
#[cfg(feature = "desktop")]
fn menu_tab(app: &tauri::AppHandle) -> Option<domain::windows::TabId> {
    let window = menu_window(app)?;
    let snapshot = app.state::<tabs::TabShell>().snapshot();
    snapshot.window(&window).map(|saved| saved.active_tab.clone())
}

#[cfg(feature = "desktop")]
fn on_menu_event(app: &tauri::AppHandle, id: &str) {
    // Undo, Redo and Select All go to the note editor in focus, else to the
    // system (SPEC_EDITING.md, Л12).
    if let Some(command) = domain::edit_menu::EditMenuCommand::from_menu_id(id) {
        commands::edit_menu::run(app, command);
        return;
    }
    // A command of the menu bar that comes while a menu is up in the menu
    // panel only closes the menu (SPEC_MENU_WINDOW.md, МО52). The commands
    // of text editing above still reach the field of the menu's search.
    if menu_panel::closes_for_command(app) {
        return;
    }
    match id {
        // Menu commands act on the tab in use (SPEC_TABS.md, В21).
        MENU_ID_FIND_ELEMENTS => {
            commands::space_events::emit_to_active_tab(app, tabs::SURFACE_SEARCH_EVENT, "main");
        }
        MENU_ID_FIND_CHANNELS => {
            commands::space_events::emit_to_active_tab(app, tabs::SURFACE_SEARCH_EVENT, "sidebar");
        }
        MENU_ID_TOGGLE_SIDEBAR => {
            if let Some(window) = menu_window(app) {
                tabs::toggle_sidebar_by_key(app, &window);
            }
        }
        MENU_ID_SETTINGS => {
            let _ = commands::settings::open_settings_window(app.clone(), None);
        }
        MENU_ID_NEW_TAB => {
            if let Some(window) = menu_window(app) {
                let space = menu_tab(app)
                    .and_then(|tab| {
                        app.state::<tabs::TabShell>()
                            .snapshot()
                            .tab(&tab)
                            .map(|saved| saved.space.clone())
                    })
                    .unwrap_or(domain::windows::TabSpace::Picker);
                tabs::new_tab(app, &window, space);
            }
        }
        MENU_ID_NEW_WINDOW => tabs::new_window(app, tabs::last_visible_space(app)),
        // With the settings window in front, ⌘W and ⇧⌘W close it (В58).
        MENU_ID_CLOSE_TAB | MENU_ID_CLOSE_WINDOW if tabs::other_window_focused(app).is_some() => {
            if let Some(window) = tabs::other_window_focused(app) {
                let _ = window.close();
            }
        }
        MENU_ID_CLOSE_TAB => {
            if let Some(tab) = menu_tab(app) {
                tabs::close_tab(app, &tab);
            }
        }
        MENU_ID_CLOSE_WINDOW => {
            if let Some(window) = menu_window(app) {
                tabs::close_window(app, &window);
            }
        }
        MENU_ID_PREVIOUS_TAB | MENU_ID_NEXT_TAB => {
            let forward = id == MENU_ID_NEXT_TAB;
            if let Some(tab) = menu_tab(app) {
                let next = app.state::<tabs::TabShell>().snapshot().adjacent(&tab, forward);
                if let Some(next) = next {
                    tabs::activate(app, &next);
                }
            }
        }
        MENU_ID_MOVE_TAB_TO_NEW_WINDOW => {
            if let Some(tab) = menu_tab(app) {
                tabs::move_tab_to_new_window(app, &tab);
            }
        }
        _ => {
            let Some(position) = id
                .strip_prefix(MENU_ID_SELECT_TAB_PREFIX)
                .and_then(|digit| digit.parse::<usize>().ok())
            else {
                return;
            };
            let Some(window) = menu_window(app) else {
                return;
            };
            let at = (position < 9).then(|| position - 1);
            let tab = app.state::<tabs::TabShell>().snapshot().tab_at(&window, at);
            if let Some(tab) = tab {
                tabs::activate(app, &tab);
            }
        }
    }
}

/// Rebuild the menu after the user rebinds a command.
#[cfg(feature = "desktop")]
pub fn refresh_app_menu(app: &tauri::AppHandle) {
    if SHORTCUT_CAPTURE_ACTIVE.load(Ordering::SeqCst) {
        return;
    }
    let overrides = commands::shortcuts::load_overrides(app);
    match build_app_menu(app, &overrides) {
        Ok(menu) => {
            if let Err(e) = app.set_menu(menu) {
                log::warn!("failed to apply rebuilt menu: {e}");
            }
            // The new items start enabled: they take the editor in focus.
            commands::edit_menu::reflect(app);
        }
        Err(e) => log::warn!("failed to rebuild menu: {e:#}"),
    }
}

/// The macOS app menu consumes its accelerators before the settings webview.
/// Remove it only while recording; rebuild from current overrides on exit.
#[cfg(feature = "desktop")]
pub fn set_shortcut_capture_menu(app: &tauri::AppHandle, active: bool) -> tauri::Result<()> {
    let was_active = SHORTCUT_CAPTURE_ACTIVE.swap(active, Ordering::SeqCst);
    if active && !was_active {
        if let Err(error) = app.remove_menu() {
            SHORTCUT_CAPTURE_ACTIVE.store(false, Ordering::SeqCst);
            return Err(error);
        }
    } else if !active && was_active {
        refresh_app_menu(app);
    }
    Ok(())
}

#[cfg(all(test, feature = "desktop"))]
mod app_log_tests {
    use super::{APP_LOG_KEPT_FILES, APP_LOG_MAX_BYTES};

    // A file holds far more than the plugin's default 40 KB, and at least
    // one full file stays.
    const _: () = assert!(APP_LOG_MAX_BYTES >= 1024 * 1024);
    const _: () = assert!(APP_LOG_KEPT_FILES >= 1);

    /// The app's log keeps its past: a full file is set aside, not deleted
    /// (13.10.2026, the line about the helper's installation lost within
    /// minutes). The plugin's rotation is private to it, so the setup is
    /// read as written.
    #[test]
    fn the_app_log_sets_full_files_aside() {
        let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).unwrap();
        let start = source.find("tauri_plugin_log::Builder::default()").expect("the app's logger");
        let end = start + source[start..].find(".build()").expect("a built logger");
        let builder = &source[start..end];
        assert!(builder.contains(".max_file_size(APP_LOG_MAX_BYTES)"), "{builder}");
        assert!(
            builder.contains("RotationStrategy::KeepSome(") && builder.contains("APP_LOG_KEPT_FILES"),
            "{builder}"
        );
    }
}

#[cfg(all(test, feature = "desktop"))]
mod edit_menu_tests {
    /// SPEC_EDITING.md, Л12: Undo, Redo and Select All are Mine's own items
    /// (the stock ones send actions the note editor never hears); Cut, Copy
    /// and Paste stay stock. A menu needs a running app, so the builder is
    /// read as written.
    #[test]
    fn the_edit_menu_has_its_own_undo_redo_and_select_all() {
        let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).unwrap();
        let start = source.find("let edit_menu = SubmenuBuilder").expect("the Edit menu");
        let end = start + source[start..].find(".build()?;").expect("a built Edit menu");
        let builder = &source[start..end];
        for stock in [".undo()", ".redo()", ".select_all()"] {
            assert!(!builder.contains(stock), "{stock} in {builder}");
        }
        for own in ["EditMenuCommand::Undo", "EditMenuCommand::Redo", "EditMenuCommand::SelectAll"] {
            assert!(builder.contains(&format!("edit_item(domain::edit_menu::{own})")), "{own} in {builder}");
        }
        for stock in [".cut()", ".copy()", ".paste()"] {
            assert!(builder.contains(stock), "{stock} in {builder}");
        }
        assert!(builder.contains("commands::edit_menu::MENU_ID_EDIT"), "{builder}");
    }
}
