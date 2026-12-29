//! Commands of tab pages, tab bars and the settings window about windows and
//! tabs (SPEC_TABS.md, «Команды»). Thin: the work is in `crate::tabs`.

use tauri::{AppHandle, Manager, Webview};

use super::state::CommandError;
use crate::domain::windows::{SidebarLayout, SidebarOverlay, TabId, TabSide, TabSpace, TabView};
use crate::domain::drag_action::DragAction;
use crate::menu_panel::geometry::ScreenRect;
use crate::tabs::{self, TabBarState, TabBootstrap};

/// What the calling tab page needs to start. A page that starts again
/// (reloaded) holds no edit session of its earlier life (SPEC_EDITING.md,
/// Л3.9), and no editor of it holds the focus (Л12).
#[tauri::command]
pub fn get_tab_bootstrap(app: AppHandle, webview: Webview) -> Option<TabBootstrap> {
    let state = app.state::<super::state::AppState>();
    let with_copies = state.edit_sessions.end_page(webview.label());
    super::edit_recovery::announce_released(&app, with_copies);
    state.focused_editors.forget(webview.label());
    tabs::drag::forget_element_reports(webview.label());
    tabs::drag::lose_element_drag(&app, tabs::drag::DragLoss::Page(webview.label()));
    tabs::bootstrap(&app, webview.label())
}

/// What the calling tab bar shows.
#[tauri::command]
pub fn get_tabbar_bootstrap(app: AppHandle, webview: Webview) -> Option<TabBarState> {
    let window = tabs::window_of_label(&app, webview.label())?;
    log::info!("tab bar started: {}", webview.label());
    tabs::bar_state(&app, &window)
}

/// The calling tab's memory (В31).
#[tauri::command]
pub fn report_tab_view(app: AppHandle, webview: Webview, view: TabView) {
    tabs::report_view(&app, webview.label(), view);
}

/// Open a place of the calling tab's space in a new tab of its window, or in
/// a new window (В82): ⌘-click and ⇧⌘-click on an element or a collection.
#[tauri::command]
pub fn open_place(app: AppHandle, webview: Webview, view: TabView, new_window: bool) {
    tabs::open_place(&app, webview.label(), view, new_window);
}

/// Open places of the calling tab's space, a tab each, in its window or in
/// one new window: `Open in New Tab` and `Open in New Window` of a selection.
#[tauri::command]
pub fn open_places(app: AppHandle, webview: Webview, views: Vec<TabView>, new_window: bool) {
    tabs::open_places(&app, webview.label(), views, new_window);
}

/// Where the calling tab can step through its places (В81).
#[tauri::command]
pub fn report_tab_history(app: AppHandle, webview: Webview, back: bool, forward: bool) {
    tabs::report_history(&app, webview.label(), tabs::TabHistory { back, forward });
}

/// The calling tab bar's back or forward button: its window's visible tab
/// steps through its places (В81).
#[tauri::command]
pub fn step_tab_history(app: AppHandle, webview: Webview, forward: bool) {
    tabs::step_history(&app, webview.label(), forward);
}

/// The calling tab bar's search button: its window's visible tab opens the
/// elements' search.
#[tauri::command]
pub fn open_tab_search(app: AppHandle, webview: Webview) {
    tabs::open_search(&app, webview.label());
}

/// The calling tab drew its first frame since it was shown (В5).
#[tauri::command]
pub fn tab_painted(app: AppHandle, webview: Webview) {
    tabs::page_painted(&app, webview.label());
}

/// The calling tab drew the element it started with, or could not read it: a
/// window the element grows into may be seen (SPEC_DRAG_ACTIONS.md, ДП21).
#[tauri::command]
pub fn tab_element_painted(app: AppHandle, webview: Webview) {
    tabs::element_window::element_painted(&app, webview.label());
}

/// Show `tab_id` in its window.
#[tauri::command]
pub fn activate_tab(app: AppHandle, tab_id: TabId) {
    tabs::activate(&app, &tab_id);
}

/// Show the tab after (`forward`) or before the visible one of the calling
/// page's window, round the end (В55).
#[tauri::command]
pub fn activate_adjacent_tab(app: AppHandle, webview: Webview, forward: bool) {
    let Some(window) = tabs::window_of_label(&app, webview.label()) else {
        return;
    };
    let snapshot = app.state::<tabs::TabShell>().snapshot();
    let Some(visible) = snapshot.window(&window).map(|saved| saved.active_tab.clone()) else {
        return;
    };
    if let Some(next) = snapshot.adjacent(&visible, forward) {
        tabs::activate(&app, &next);
    }
}

/// Open a new tab in the calling page's window (В51): the space `vault_id`,
/// else the space of the window's visible tab.
#[tauri::command]
pub fn new_tab(app: AppHandle, webview: Webview, vault_id: Option<String>) -> Result<(), CommandError> {
    let window = tabs::window_of_label(&app, webview.label()).ok_or(CommandError::NoVault)?;
    let space = match vault_id {
        Some(vault_id) => TabSpace::Space { vault_id },
        None => {
            let snapshot = app.state::<tabs::TabShell>().snapshot();
            snapshot
                .window(&window)
                .and_then(|saved| snapshot.tab(&saved.active_tab))
                .map_or(TabSpace::Picker, |tab| tab.space.clone())
        }
    };
    tabs::new_tab(&app, &window, space);
    Ok(())
}

/// Close `tab_id` (В53).
#[tauri::command]
pub fn close_tab(app: AppHandle, tab_id: TabId) {
    tabs::close_tab(&app, &tab_id);
}

/// Close every tab of `tab_id`'s window but it (В50).
#[tauri::command]
pub fn close_other_tabs(app: AppHandle, tab_id: TabId) {
    tabs::close_other_tabs(&app, &tab_id);
}

/// Close every tab of `tab_id`'s window on its `side` (В50).
#[tauri::command]
pub fn close_tabs_beside(app: AppHandle, tab_id: TabId, side: TabSide) {
    tabs::close_tabs_beside(&app, &tab_id, side);
}

/// Move `tab_id` to `index` within its window (В60).
#[tauri::command]
pub fn move_tab(app: AppHandle, tab_id: TabId, index: usize) {
    tabs::move_tab(&app, &tab_id, index);
}

/// Store and spread a sidebar (В56): the calling tab's own, or for a tab
/// bar the sidebar of its window's visible tab.
#[tauri::command]
pub fn set_window_sidebar(app: AppHandle, webview: Webview, sidebar: SidebarLayout) {
    tabs::set_sidebar_of_label(&app, webview.label(), sidebar);
}

/// Show or hide the sidebar of the calling tab bar's visible tab (В56): the
/// backend chooses whether to store it beside the feed or hand it to the
/// page over the feed (SPEC_NARROW_WINDOW.md, У4).
#[tauri::command]
pub fn toggle_window_sidebar(app: AppHandle, webview: Webview) {
    if let Some(window) = tabs::window_of_label(&app, webview.label()) {
        tabs::toggle_sidebar(&app, &window);
    }
}

/// The calling tab's page says how its sidebar stands over the feed: a
/// mirror in memory for the tab bar's button and the View menu (У4, У8).
#[tauri::command]
pub fn report_sidebar_overlay(app: AppHandle, webview: Webview, overlay: SidebarOverlay) {
    tabs::report_sidebar_overlay(&app, webview.label(), overlay);
}

/// Start dragging the calling page's window by its chrome (В23, В88). A
/// full-screen window does not move.
#[tauri::command]
pub fn start_window_drag(app: AppHandle, webview: Webview) -> Result<(), CommandError> {
    let window = tabs::window_of_label(&app, webview.label())
        .and_then(|window| app.get_window(&window.label()))
        .ok_or(CommandError::NoVault)?;
    if window.is_fullscreen().unwrap_or(false) {
        return Ok(());
    }
    // The system's move takes the release of this press: the page is owed it.
    tabs::native::owe_release_after_window_drag(&webview);
    window
        .start_dragging()
        .map_err(|error| CommandError::Internal(format!("cannot drag the window: {error}")))
}

/// A double click on an empty part of the calling page's chrome (В88).
#[tauri::command]
pub fn chrome_double_click(app: AppHandle, webview: Webview) {
    tabs::chrome_double_click(&app, webview.label());
}

/// The chrome colour, `#rrggbb`, computed from the calling page's CSS (В25).
#[tauri::command]
pub fn report_window_surface(app: AppHandle, color: String) {
    tabs::set_window_surface(&app, color);
}

/// The identities of every space some tab shows (В69).
#[tauri::command]
pub fn spaces_in_tabs(app: AppHandle) -> Vec<String> {
    tabs::spaces_in_tabs(&app)
}

/// Move `tab_id` into a window of its own (В50, В65).
#[tauri::command]
pub fn move_tab_to_new_window(app: AppHandle, tab_id: TabId) {
    tabs::move_tab_to_new_window(&app, &tab_id);
}

/// The calling tab bar saw `tab_id` pulled off at `grab_x`, `grab_y` (its own
/// logical points): the backend follows the pointer from here (В61 по В64).
#[tauri::command]
pub fn begin_tab_drag(app: AppHandle, tab_id: TabId, grab_x: f64, grab_y: f64) {
    tabs::drag::begin(&app, &tab_id, (grab_x, grab_y));
}

/// The calling tab bar reports the slot under a dragged tab, or none (В63),
/// or the slot where elements were let go (В86).
#[tauri::command]
pub fn report_drop_slot(app: AppHandle, webview: Webview, index: Option<usize>) {
    if let Some(window) = tabs::window_of_label(&app, webview.label()) {
        tabs::drag::report_drop_slot(&app, &window, index);
    }
}

/// The calling tab began to drag elements (SPEC_OUTSIDE_WINDOW.md, ПК8): followed
/// over every window until its button goes up. `seq` numbers the page's element
/// reports: a late one is dropped (SPEC_TABS.md, В10).
#[tauri::command]
pub fn begin_element_drag(app: AppHandle, webview: Webview, seq: u32, begin: tabs::drag::ElementDragBegin) {
    tabs::drag::begin_element_drag(&app, webview.label(), seq, begin);
}

/// The dragged element's title and look, read after the drag began.
#[tauri::command]
pub fn update_element_drag(app: AppHandle, webview: Webview, seq: u32, update: tabs::drag::ElementDragUpdate) {
    tabs::drag::update_element_drag(&app, webview.label(), seq, update);
}

/// The calling tab no longer draws the elements it drags: the outside window alone
/// does (SPEC_OUTSIDE_WINDOW.md, ПК2). `seq` as for the rest.
#[tauri::command]
pub fn element_drag_handed(app: AppHandle, webview: Webview, seq: u32) {
    tabs::drag::element_drag_handed(&app, webview.label(), seq);
}

/// The calling tab ended its drag of elements: let go or cancelled.
#[tauri::command]
pub fn end_element_drag(app: AppHandle, webview: Webview, seq: u32) {
    tabs::drag::end_element_drag(&app, webview.label(), seq);
}

/// The calling tab says what letting elements go at the pointer on its page
/// would do, and where on it, in its own logical points, they would then go
/// (SPEC_DRAG_ACTIONS.md, ДП12, ДП25). `seq` as for the rest.
#[tauri::command]
pub fn report_element_action(app: AppHandle, webview: Webview, seq: u32, action: Option<DragAction>, into: Option<ScreenRect>) {
    tabs::drag::report_element_action(&app, &webview, seq, action, into);
}

/// Whether the calling tab's elements were let go over its own page: the page
/// does what its caption said. Anywhere else the drop is taken already.
#[tauri::command]
pub fn element_drop_is_here(app: AppHandle, webview: Webview) -> bool {
    tabs::drag::element_drop_is_here(&app, webview.label())
}

/// Where on the calling page or bar the elements let go over it go, in its own
/// logical points, or nowhere: what is drawn of them goes there and fades
/// (SPEC_DRAG_ACTIONS.md, ДП25).
#[tauri::command]
pub fn element_drop_lands(app: AppHandle, webview: Webview, into: Option<ScreenRect>) {
    tabs::drag::element_drop_lands(&app, &webview, into);
}

/// Nothing on the calling tab's page took the elements let go over it: they
/// open in a new window there (SPEC_DRAG_ACTIONS.md, ДП4, ДП13).
#[tauri::command]
pub fn open_dropped_elements(app: AppHandle, webview: Webview) {
    tabs::drag::open_dropped_elements(&app, webview.label());
}

/// `Open N tabs?` was answered in the window whose bar took the elements (В86,
/// п. 6).
#[tauri::command]
pub fn answer_element_tabs(app: AppHandle, open: bool) {
    tabs::drag::answer_element_tabs(&app, open);
}
