//! Tearing a tab off its window and joining it to another (SPEC_TABS.md, В61
//! по В68).
//!
//! The tab bar notices the pull and hands over; from then on the backend
//! follows the pointer with a local monitor of mouse events, the way Chrome
//! moves a window during a tab drag: page events outside a window are not
//! guaranteed, and an HTML drag runs a system session in which no window can
//! follow the pointer (В64).
//!
//! Elements dragged in a tab's page come here too (В86; SPEC_OUTSIDE_WINDOW.md,
//! part Б). The page owns the drag; while its button is down the same kind
//! of monitor follows the pointer here, over every window. It moves the
//! dragged element drawn in the outside window, and finds the topmost window of
//! Mine under the pointer (ПК4). A bar under it hears of the elements with the
//! same `tabbar-drop-hover`, and the slot comes back with the same
//! `report_drop_slot`, whichever window the bar is in. The page of another
//! window of the same space hears the point, and the drop, for its rows of
//! collections. Let go outside every window of Mine, they open in a new
//! window, a tab each (decision of the user 02.12.2026). Let go anywhere
//! else, the elements stay as they were.
//!
//! A press on a medium of the open element is watched by the same monitor:
//! past the window's edge the medium leaves as its file (`file_drag.rs`).

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, Position};

use super::{create_window, emit_bar_state, file_drag, lock, new_id, shell, window_of, TabShell};
use crate::commands::space_events::emit_to_labels;
use crate::domain::windows::{
    frame_under_pointer, NewTab, SavedWindows, SidebarLayout, TabId, TabSpace, TabView, WindowFrame, WindowId,
    TAB_BAR_HEIGHT_PX,
};
use crate::menu_panel::geometry::ScreenPoint;
use crate::outside_window::{self, ElementStack};

/// The event that tells a bar what is held over it (В63, В86).
pub const TABBAR_DROP_HOVER_EVENT: &str = "tabbar-drop-hover";

/// `tabbar-drop-hover`: something dragged is over this bar at `x` (logical
/// points from the bar's left edge), or left it (`None`).
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct DropHover {
    pub x: Option<f64>,
    pub item: DropItem,
}

/// What is held over a bar.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DropItem {
    /// A tab of another window (В63).
    Tab { tab_id: TabId },
    /// Elements dragged in a tab page of Mine (В86), shown by the title
    /// of the element the drag holds. `dropped`: the button went up at `x`; the
    /// bar answers with the slot there (`report_drop_slot`).
    Elements { title: String, dropped: bool },
}

/// What a tab page drags, said as the drag begins (`begin_element_drag`).
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct ElementDragBegin {
    /// The title of the element the drag holds (В47).
    pub title: String,
    /// A tab each, the grabbed element's first, the rest after it in the feed's
    /// order (В86, п. 5).
    pub views: Vec<TabView>,
    /// The dragged elements, for a row of collections of another window.
    pub slugs: Vec<String>,
    /// So many tabs that the bar's window asks `Open N tabs?` first (В86, п. 6).
    pub confirm: bool,
    /// The element as the outside window draws it; none keeps it in the page.
    pub stack: Option<ElementStack>,
}

/// What came of the dragged elements after the drag began
/// (`update_element_drag`): the grabbed element's title once it was read, and its
/// element as the outside window draws it once the page has it.
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct ElementDragUpdate {
    pub title: String,
    pub stack: Option<ElementStack>,
}

/// `element-drag-over`: dragged elements are over this page of another window at
/// `point` (its points from the page's top left), or no longer (`None`).
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ElementDragOver {
    pub point: Option<ScreenPoint>,
    /// The elements are of another space: a drop copies them into this one
    /// («Копия в другое пространство», decision of the user 02.12.2026).
    pub copy: bool,
}

/// `element-drag-drop`: dragged elements were let go over this page at `point`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ElementDragDrop {
    pub point: ScreenPoint,
    pub slugs: Vec<String>,
    /// The space of the elements when it is not this page's: the drop copies
    /// them here (`copy_elements_here`).
    pub from_vault: Option<String>,
}

/// `element-tabs-confirm`: a bar takes `count` elements dragged in this page once
/// `Open N tabs?` is answered here (`answer_element_tabs`): the window the drag
/// began in keeps the keyboard (В86, decision of 16.11.2026).
#[derive(Debug, Clone, Copy, Serialize, specta::Type)]
pub struct ElementTabsConfirm {
    pub count: u32,
}

pub const ELEMENT_DRAG_OVER_EVENT: &str = "element-drag-over";
pub const ELEMENT_DRAG_DROP_EVENT: &str = "element-drag-drop";
pub const ELEMENT_TABS_CONFIRM_EVENT: &str = "element-tabs-confirm";

/// Elements let go over a bar, waiting for that bar's slot.
struct PendingElements {
    window: WindowId,
    space: TabSpace,
    views: Vec<TabView>,
}

static PENDING_ELEMENTS: Mutex<Option<PendingElements>> = Mutex::new(None);

/// Where the dragged elements are over (ПК4).
#[derive(Debug, Clone, PartialEq)]
enum ElementDropTarget {
    /// The bar of a window, at `x` from its left edge.
    Bar { window: WindowId, x: f64 },
    /// The page of a window's visible tab, at `point` on it.
    Page { window: WindowId, tab: TabId, space: TabSpace, point: ScreenPoint },
}

impl ElementDropTarget {
    fn same_place(&self, other: &ElementDropTarget) -> bool {
        match (self, other) {
            (ElementDropTarget::Bar { window: a, .. }, ElementDropTarget::Bar { window: b, .. }) => a == b,
            (ElementDropTarget::Page { tab: a, .. }, ElementDropTarget::Page { tab: b, .. }) => a == b,
            _ => false,
        }
    }
}

/// Elements dragged in a tab page, followed here while its button is down.
struct ElementDrag {
    source: String,
    window: WindowId,
    space: TabSpace,
    title: String,
    views: Vec<TabView>,
    slugs: Vec<String>,
    confirm: bool,
    over: Option<ElementDropTarget>,
    /// The pointer is outside every window of Mine: let go there, the
    /// elements open in a new window (ПК4, decision of the user 02.12.2026).
    outside: bool,
}

static ELEMENT_DRAG: Mutex<Option<ElementDrag>> = Mutex::new(None);

/// Elements let go where `Open N tabs?` is asked first: over a bar, or
/// outside every window.
enum Confirming {
    Bar { x: f64, title: String, elements: PendingElements },
    NewWindow(NewWindowElements),
}

/// Elements let go outside every window of Mine: a new window takes them.
struct NewWindowElements {
    /// The window the drag began in: its size and sidebar, and its tabs'
    /// home if the new window cannot be made.
    from: WindowId,
    space: TabSpace,
    views: Vec<TabView>,
    /// The pointer at the release, points from the main screen's top left.
    at: ScreenPoint,
}

static CONFIRMING: Mutex<Option<Confirming>> = Mutex::new(None);

fn element_drag() -> std::sync::MutexGuard<'static, Option<ElementDrag>> {
    ELEMENT_DRAG.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn confirming() -> std::sync::MutexGuard<'static, Option<Confirming>> {
    CONFIRMING.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The number of the latest element report taken from each tab page. A page's
/// calls may reach the backend in any order (В10): a report numbered no
/// higher than one already taken is late and changes nothing, so the pointer
/// leaving the bar is never undone by a move reported before it.
static ELEMENT_REPORTS: Mutex<BTreeMap<String, u32>> = Mutex::new(BTreeMap::new());

/// Whether the report `seq` of the page `label` is newer than every one
/// taken from it; a newer one is taken.
fn take_element_report(label: &str, seq: u32) -> bool {
    let mut reports = ELEMENT_REPORTS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    newer_report(&mut reports, label, seq)
}

fn newer_report(reports: &mut BTreeMap<String, u32>, label: &str, seq: u32) -> bool {
    if reports.get(label).is_some_and(|&last| seq <= last) {
        return false;
    }
    reports.insert(label.to_string(), seq);
    true
}

/// The page `label` starts again or closes: its element reports count from the
/// start.
pub fn forget_element_reports(label: &str) {
    ELEMENT_REPORTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(label);
}

fn pending_elements() -> std::sync::MutexGuard<'static, Option<PendingElements>> {
    PENDING_ELEMENTS.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The window of the tab page `label` and the space its tab shows.
fn tab_window_and_space(app: &AppHandle, label: &str) -> Option<(WindowId, TabSpace)> {
    element_target(&shell(app).snapshot(), label)
}

/// Whose bar hears of elements dragged in the page `label`: the window that
/// holds its tab, and no other (В86, п. 7); with the space the elements' tabs
/// show. `None` for a page that is not a tab.
fn element_target(windows: &SavedWindows, label: &str) -> Option<(WindowId, TabSpace)> {
    let tab = TabId::from_label(label)?;
    let window = windows.window_of(&tab)?.id.clone();
    let space = windows.tab(&tab)?.space.clone();
    Some((window, space))
}

/// The tab page `label` began to drag elements, its drag `seq`: followed from
/// now on, its element drawn outside when it can be (ПК1, ПК8).
pub fn begin_element_drag(app: &AppHandle, label: &str, seq: u32, begin: ElementDragBegin) {
    if !take_element_report(label, seq) || drag().is_some() {
        return;
    }
    let Some((window, space)) = tab_window_and_space(app, label) else {
        return;
    };
    // Elements let go over a bar that never answered stay where they are.
    *pending_elements() = None;
    if let (Some(stack), Some(cursor)) = (begin.stack, outside_window::native::cursor()) {
        outside_window::begin_drag(app, label, seq, stack, cursor);
    }
    *element_drag() = Some(ElementDrag {
        source: label.to_string(),
        window,
        space,
        title: begin.title,
        views: begin.views,
        slugs: begin.slugs,
        confirm: begin.confirm,
        over: None,
        outside: false,
    });
    file_drag::forget();
    follow_pointer(app);
    on_element_moved(app);
}

/// The dragged element's title and look came once it was read (`seq` as for
/// the rest): an element not drawn outside yet is drawn there now (ПК2).
pub fn update_element_drag(app: &AppHandle, label: &str, seq: u32, update: ElementDragUpdate) {
    if !take_element_report(label, seq) {
        return;
    }
    let title = update.title;
    let over = {
        let mut guard = element_drag();
        let Some(running) = guard.as_mut().filter(|running| running.source == label) else { return };
        running.title.clone_from(&title);
        running.over.clone()
    };
    if let (Some(stack), Some(cursor)) = (update.stack, outside_window::native::cursor()) {
        if !outside_window::drags_for(label) {
            outside_window::begin_drag(app, label, seq, stack, cursor);
        }
    }
    if let Some(ElementDropTarget::Bar { window, x }) = over {
        emit_drop_hover(app, &window, Some(x), DropItem::Elements { title, dropped: false });
    }
}

/// The tab page `label` ended its drag: let go, or cancelled with Escape.
/// What it was over hears it no longer, and the element drawn outside goes.
pub fn end_element_drag(app: &AppHandle, label: &str, seq: u32) {
    if !take_element_report(label, seq) {
        return;
    }
    let ended = element_drag().take_if(|running| running.source == label);
    if let Some(ended) = ended {
        stop_following(app);
        if let Some(over) = &ended.over {
            leave(app, over, &ended.title);
        }
    }
    outside_window::end_drag(app);
}

/// `Open N tabs?` was answered in the bar's window: the elements land, or not.
pub fn answer_element_tabs(app: &AppHandle, open: bool) {
    let Some(asked) = confirming().take() else { return };
    if !open {
        return;
    }
    match asked {
        Confirming::Bar { x, title, elements } => {
            let window = elements.window.clone();
            *pending_elements() = Some(elements);
            emit_drop_hover(app, &window, Some(x), DropItem::Elements { title, dropped: true });
        }
        Confirming::NewWindow(elements) => open_in_new_window(app, elements),
    }
}

/// Elements let go outside every window of Mine open in a new window, a tab
/// each in the order of В86, п. 5, the grabbed element's first and visible,
/// that tab under the pointer (ПК4, decision of the user 02.12.2026).
fn open_in_new_window(app: &AppHandle, elements: NewWindowElements) {
    let Some(from) = shell(app).snapshot().window(&elements.from).cloned() else { return };
    let frame = frame_under_pointer(&from.frame, elements.at.x, elements.at.y, &super::screens(app));
    // Narrower than its source, the window opens with its sidebar folded,
    // the element taking the page (decision of the user 02.12.2026).
    let sidebar = SidebarLayout { collapsed: true, ..from.active_sidebar() };
    super::new_window_with_tabs(app, &from.id, &elements.space, elements.views, frame, sidebar);
}

/// The topmost window of Mine under `cursor` and what of it is there: its
/// bar, or its visible tab's page (ПК4). The outside window, transparent to
/// the mouse, is not one of them.
fn target_at(app: &AppHandle, cursor: ScreenPoint) -> Option<ElementDropTarget> {
    let below = outside_window::window_number(app).unwrap_or(0);
    let number = outside_window::native::window_at(cursor, below);
    if number == 0 {
        return None;
    }
    let snapshot = shell(app).snapshot();
    snapshot.windows.iter().find_map(|window| {
        let native = app.get_window(&window.id.label())?;
        let (found, frame) = outside_window::native::number_and_frame(&native)?;
        if found != number {
            return None;
        }
        let x = cursor.x - frame.x;
        let y = cursor.y - frame.y;
        let bar = f64::from(TAB_BAR_HEIGHT_PX);
        if y < bar {
            return Some(ElementDropTarget::Bar { window: window.id.clone(), x });
        }
        let space = snapshot.tab(&window.active_tab)?.space.clone();
        Some(ElementDropTarget::Page {
            window: window.id.clone(),
            tab: window.active_tab.clone(),
            space,
            point: ScreenPoint { x, y: y - bar },
        })
    })
}

/// Whether a window of Mine that takes the mouse is the topmost under
/// `cursor`: a tab window, the settings window, an open menu. The outside
/// window and a menu window at rest let the mouse through and are looked
/// under.
fn over_mine(app: &AppHandle, cursor: ScreenPoint) -> bool {
    let below = outside_window::window_number(app).unwrap_or(0);
    outside_window::native::mine_window_at(cursor, below)
}

/// What the elements were over hears they left it.
fn leave(app: &AppHandle, over: &ElementDropTarget, title: &str) {
    match over {
        ElementDropTarget::Bar { window, .. } => {
            emit_drop_hover(app, window, None, DropItem::Elements { title: title.to_string(), dropped: false });
        }
        ElementDropTarget::Page { tab, .. } => {
            emit_to_labels(app, [tab.label()], ELEMENT_DRAG_OVER_EVENT, ElementDragOver { point: None, copy: false });
        }
    }
}

/// Whether a page of another window hears of the elements: one of their own
/// space connects them, one of another space copies them (SPEC_OUTSIDE_WINDOW.md,
/// question 3, decided by the user 02.12.2026). A page that shows no space
/// (the picker) takes nothing.
fn hears_elements(target: &ElementDropTarget, from: &WindowId) -> bool {
    match target {
        ElementDropTarget::Bar { .. } => true,
        ElementDropTarget::Page { window, space: shown, .. } => {
            window != from && matches!(shown, TabSpace::Space { .. })
        }
    }
}

/// The space the elements come from when the page `target` shows another
/// one: its drop copies them.
fn copied_from(target: &ElementDropTarget, space: &TabSpace) -> Option<String> {
    match (target, space) {
        (ElementDropTarget::Page { space: shown, .. }, TabSpace::Space { vault_id }) if shown != space => {
            Some(vault_id.clone())
        }
        _ => None,
    }
}

fn on_element_moved(app: &AppHandle) {
    let Some(cursor) = outside_window::native::cursor() else { return };
    outside_window::move_drag(app, cursor);
    let found = target_at(app, cursor);
    let outside = found.is_none() && !over_mine(app, cursor);
    let (left, now, title, copy) = {
        let mut guard = element_drag();
        let Some(running) = guard.as_mut() else { return };
        running.outside = outside;
        let now = found.filter(|target| hears_elements(target, &running.window));
        let left = running.over.clone().filter(|was| now.as_ref().is_none_or(|now| !now.same_place(was)));
        running.over.clone_from(&now);
        let copy = now.as_ref().is_some_and(|target| copied_from(target, &running.space).is_some());
        (left, now, running.title.clone(), copy)
    };
    if let Some(left) = left {
        leave(app, &left, &title);
    }
    match now {
        Some(ElementDropTarget::Bar { window, x }) => {
            emit_drop_hover(app, &window, Some(x), DropItem::Elements { title, dropped: false });
        }
        Some(ElementDropTarget::Page { tab, point, .. }) => {
            emit_to_labels(app, [tab.label()], ELEMENT_DRAG_OVER_EVENT, ElementDragOver { point: Some(point), copy });
        }
        None => {}
    }
}

/// The button went up: the elements land where the pointer is, if anything
/// there takes them (ПК4). The page that dragged them ends its drag after.
fn on_element_released(app: &AppHandle) {
    let Some(running) = element_drag().take() else { return };
    stop_following(app);
    outside_window::end_drag(app);
    if running.over.is_none() && running.outside {
        let count = u32::try_from(running.views.len()).unwrap_or(u32::MAX);
        let at = outside_window::native::cursor().unwrap_or(ScreenPoint { x: 0.0, y: 0.0 });
        let elements = NewWindowElements { from: running.window, space: running.space, views: running.views, at };
        if running.confirm {
            // The page the drag began in asks, as for a bar (В86, п. 6).
            *confirming() = Some(Confirming::NewWindow(elements));
            emit_to_labels(app, [running.source], ELEMENT_TABS_CONFIRM_EVENT, ElementTabsConfirm { count });
        } else {
            open_in_new_window(app, elements);
        }
        return;
    }
    match running.over {
        Some(ElementDropTarget::Bar { window, x }) => {
            let elements = PendingElements { window: window.clone(), space: running.space, views: running.views };
            if running.confirm {
                // The room in the bar closes while the question is open; the
                // tabs come at the place of the drop once it is answered. The
                // page the drag began in asks: its window keeps the keyboard
                // (decision of 16.11.2026; the asking page is the lead's
                // reading of it).
                emit_drop_hover(app, &window, None, DropItem::Elements { title: running.title.clone(), dropped: false });
                let count = u32::try_from(elements.views.len()).unwrap_or(u32::MAX);
                *confirming() = Some(Confirming::Bar { x, title: running.title, elements });
                emit_to_labels(app, [running.source], ELEMENT_TABS_CONFIRM_EVENT, ElementTabsConfirm { count });
            } else {
                *pending_elements() = Some(elements);
                emit_drop_hover(app, &window, Some(x), DropItem::Elements { title: running.title, dropped: true });
            }
        }
        Some(target @ ElementDropTarget::Page { .. }) => {
            let from_vault = copied_from(&target, &running.space);
            if let ElementDropTarget::Page { tab, point, .. } = target {
                emit_to_labels(
                    app,
                    [tab.label()],
                    ELEMENT_DRAG_DROP_EVENT,
                    ElementDragDrop { point, slugs: running.slugs, from_vault },
                );
            }
        }
        None => {}
    }
}

/// The elements waiting for `window`'s slot land at `index`: a tab each from
/// there, the grabbed element's first, where the placeholder stood; records
/// without a page. The window's visible tab stays, and the window stays
/// where it is among the windows: the bar shows the new tabs, nothing
/// switches to them (В86, decision of 16.11.2026).
/// The bar then hears the drop is over, also when nothing was waiting.
fn land_elements(app: &AppHandle, window: &WindowId, index: usize) {
    let pending = pending_elements().take_if(|pending| &pending.window == window);
    if let Some(pending) = pending {
        let tabs: Vec<NewTab> = pending
            .views
            .into_iter()
            .map(|view| NewTab {
                id: TabId(new_id()),
                space: pending.space.clone(),
                view,
            })
            .collect();
        shell(app).change(|model| model.insert_tabs(window, index, tabs, None));
    }
    // The state with the new tabs ends the gap they land in; the end of the
    // drop ends the bar's landing.
    emit_bar_state(app, window);
    emit_drop_hover(app, window, None, DropItem::Elements { title: String::new(), dropped: false });
}

/// What a running drag needs to finish or undo.
struct Drag {
    tab: TabId,
    /// The window that moves with the pointer.
    moving: WindowId,
    /// Where the tab came from, to put it back on Escape.
    origin: Origin,
    /// Pointer offset inside the moving window, physical pixels.
    grab: (f64, f64),
    /// The bar under the pointer and the slot it reported (В63).
    over: Option<(WindowId, Option<usize>)>,
    /// The windows before the drag: written if the app quits meanwhile (В68).
    before: SavedWindows,
}

enum Origin {
    /// Torn off from `window` at `index`; the moving window is new.
    TornOff { window: WindowId, index: usize },
    /// The window of a single tab moves; it stood at `position`.
    Moved { position: PhysicalPosition<i32> },
}

static DRAG: Mutex<Option<Drag>> = Mutex::new(None);

fn drag() -> std::sync::MutexGuard<'static, Option<Drag>> {
    DRAG.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The windows to write if the app quits during a drag: as before it (В68).
pub fn windows_before_drag() -> Option<SavedWindows> {
    drag().as_ref().map(|running| running.before.clone())
}

/// The bar of `window` reports the slot under the dragged tab (В63), or the
/// slot where elements were let go (В86).
pub fn report_drop_slot(app: &AppHandle, window: &WindowId, index: Option<usize>) {
    if let Some(running) = drag().as_mut() {
        if let Some((over, slot)) = running.over.as_mut() {
            if over == window {
                *slot = index;
            }
        }
        return;
    }
    if let Some(index) = index {
        land_elements(app, window, index);
    }
}

/// The pointer pulled `tab` off its bar at `grab` (logical points within
/// the bar page). Tears it off into a new window under the pointer, or moves
/// the window of a single tab, then follows the pointer until release.
pub fn begin(app: &AppHandle, tab: &TabId, grab: (f64, f64)) {
    if drag().is_some() {
        return;
    }
    // Elements let go over a bar that never answered stay where they are.
    *pending_elements() = None;
    file_drag::forget();
    let shell = shell(app);
    let before = shell.snapshot();
    let Some(source) = before.window_of(tab).cloned() else {
        return;
    };
    // A full-screen window does not tear: the tab moves to an ordinary
    // window instead (В65).
    if source.fullscreen {
        super::move_tab_to_new_window(app, tab);
        return;
    }
    let Some(native) = app.get_window(&source.id.label()) else {
        return;
    };
    let scale = native.scale_factor().unwrap_or(1.0);
    let grab_physical = (grab.0 * scale, grab.1 * scale);
    let Ok(cursor) = app.cursor_position() else {
        return;
    };

    let (moving, origin) = if source.tabs.len() < 2 {
        // The only tab moves its window (В62).
        let Ok(position) = native.outer_position() else {
            return;
        };
        (source.id.clone(), Origin::Moved { position })
    } else {
        let index = source.tabs.iter().position(|candidate| &candidate.id == tab).unwrap_or(0);
        let frame = WindowFrame {
            x: (cursor.x - grab_physical.0) / scale,
            y: (cursor.y - grab_physical.1) / scale,
            ..source.frame
        };
        let window = WindowId(new_id());
        let Some(now_visible) = shell.change(|model| model.detach(tab, window.clone(), frame)) else {
            return;
        };
        lock(&shell.live).shown.retain(|_, shown| shown != tab);
        let Some(saved) = shell.snapshot().window(&window).cloned() else {
            return;
        };
        if let Err(error) = create_window(app, &saved, true) {
            // The tab goes back where it was, why in the log (Е2.9):
            // until 13.10.2026 it stayed in a window that did not exist.
            super::put_back(app, tab, &source.id, index, &error);
            return;
        }
        match now_visible {
            Some(next) => super::activate(app, &next),
            None => emit_bar_state(app, &source.id),
        }
        (
            window,
            Origin::TornOff {
                window: source.id.clone(),
                index,
            },
        )
    };
    *drag() = Some(Drag {
        tab: tab.clone(),
        moving,
        origin,
        grab: grab_physical,
        over: None,
        before,
    });
    follow_pointer(app);
}

/// Where the moving window stands for the pointer at `cursor`.
fn moving_position(cursor: PhysicalPosition<f64>, grab: (f64, f64)) -> PhysicalPosition<i32> {
    #[allow(clippy::cast_possible_truncation)]
    PhysicalPosition::new((cursor.x - grab.0).round() as i32, (cursor.y - grab.1).round() as i32)
}

/// The tab window other than `moving` whose bar is under `cursor`, with the
/// pointer's x in logical points from that bar's left edge.
fn bar_under(app: &AppHandle, moving: &WindowId, cursor: PhysicalPosition<f64>) -> Option<(WindowId, f64)> {
    let snapshot = app.state::<TabShell>().snapshot();
    snapshot
        .windows
        .iter()
        .filter(|window| &window.id != moving)
        .find_map(|window| {
            let native = app.get_window(&window.id.label())?;
            let scale = native.scale_factor().ok()?;
            let position = native.outer_position().ok()?;
            let size = native.inner_size().ok()?;
            let left = f64::from(position.x);
            let top = f64::from(position.y);
            let inside = cursor.x >= left
                && cursor.x <= left + f64::from(size.width)
                && cursor.y >= top
                && cursor.y <= top + f64::from(TAB_BAR_HEIGHT_PX) * scale;
            inside.then(|| (window.id.clone(), (cursor.x - left) / scale))
        })
}

fn on_drag_moved(app: &AppHandle) {
    let Ok(cursor) = app.cursor_position() else {
        return;
    };
    let (moving, grab, tab, previously_over) = {
        let guard = drag();
        let Some(running) = guard.as_ref() else {
            return;
        };
        (
            running.moving.clone(),
            running.grab,
            running.tab.clone(),
            running.over.as_ref().map(|(window, _)| window.clone()),
        )
    };
    if let Some(window) = app.get_window(&moving.label()) {
        let _ = window.set_position(Position::Physical(moving_position(cursor, grab)));
    }
    let now_over = bar_under(app, &moving, cursor);
    if previously_over.as_ref() != now_over.as_ref().map(|(window, _)| window) {
        if let Some(left) = &previously_over {
            hint(app, left, &tab, None);
        }
        if let Some(running) = drag().as_mut() {
            running.over = now_over.as_ref().map(|(window, _)| (window.clone(), None));
        }
    }
    if let Some((window, x)) = now_over {
        hint(app, &window, &tab, Some(x));
    }
}

fn hint(app: &AppHandle, window: &WindowId, tab: &TabId, x: Option<f64>) {
    emit_drop_hover(app, window, x, DropItem::Tab { tab_id: tab.clone() });
}

fn emit_drop_hover(app: &AppHandle, window: &WindowId, x: Option<f64>, item: DropItem) {
    crate::commands::space_events::emit_to_labels(app, [window.bar_label()], TABBAR_DROP_HOVER_EVENT, DropHover { x, item });
}

/// The button went up: join the bar under the pointer, or stay (В63).
fn on_drag_released(app: &AppHandle) {
    let Some(running) = drag().take() else {
        return;
    };
    stop_following(app);
    let shell = shell(app);
    if let Some((target, slot)) = running.over.clone() {
        hint(app, &target, &running.tab, None);
        let index = slot.unwrap_or_else(|| {
            shell
                .snapshot()
                .window(&target)
                .map_or(0, |window| window.tabs.len())
        });
        join(app, &running.tab, &running.moving, &target, index);
        return;
    }
    // The window stays where it was let go; its frame is saved by its move.
    emit_bar_state(app, &running.moving);
}

/// Escape: the tab goes back where it came from (В63).
fn on_drag_cancelled(app: &AppHandle) {
    let Some(running) = drag().take() else {
        return;
    };
    stop_following(app);
    if let Some((target, _)) = &running.over {
        hint(app, target, &running.tab, None);
    }
    match running.origin {
        Origin::TornOff { window, index } => join(app, &running.tab, &running.moving, &window, index),
        Origin::Moved { position } => {
            if let Some(native) = app.get_window(&running.moving.label()) {
                let _ = native.set_position(Position::Physical(position));
            }
        }
    }
}

/// Move `tab` from the window `from` into `target` at `index`; `from` closes
/// when it empties.
fn join(app: &AppHandle, tab: &TabId, from: &WindowId, target: &WindowId, index: usize) {
    let shell = shell(app);
    let Some(closed) = shell.change(|model| model.attach(tab, target, index)) else {
        return;
    };
    lock(&shell.live).shown.retain(|_, shown| shown != tab);
    super::activate(app, tab);
    if closed.window_closed {
        if let Some(native) = app.get_window(&from.label()) {
            let _ = native.destroy();
        }
    } else if let Some(next) = closed.now_visible {
        super::activate(app, &next);
    } else {
        emit_bar_state(app, from);
    }
    if let Some(window) = window_of(app, tab) {
        if let Some(native) = app.get_window(&window.label()) {
            let _ = native.set_focus();
        }
    }
}

#[cfg(target_os = "macos")]
mod monitor {
    use std::cell::RefCell;
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventType};
    use tauri::AppHandle;

    /// The virtual key code of Escape.
    const ESCAPE_KEY_CODE: u16 = 53;

    thread_local! {
        static MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    }

    pub fn start(app: &AppHandle) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            // A drag whose end never came leaves no second monitor.
            stop();
            let events = handle.clone();
            let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
                // SAFETY: AppKit hands the monitor a live event.
                let event_ref = unsafe { event.as_ref() };
                let kind = event_ref.r#type();
                // A tab's drag, a press on a medium or an element's drag:
                // one mouse, one at a time.
                let tab = super::drag().is_some();
                let medium = !tab && super::file_drag::is_pressed();
                if kind == NSEventType::LeftMouseDragged {
                    if tab {
                        super::on_drag_moved(&events);
                    } else if medium {
                        if super::file_drag::on_moved(&events, event_ref) {
                            // The move began AppKit's session, or came after
                            // it: no page hears it.
                            return std::ptr::null_mut();
                        }
                    } else {
                        super::on_element_moved(&events);
                    }
                } else if kind == NSEventType::LeftMouseUp {
                    if tab {
                        super::on_drag_released(&events);
                    } else if medium {
                        super::file_drag::press_ended();
                        super::stop_following(&events);
                    } else {
                        super::on_element_released(&events);
                    }
                } else if kind == NSEventType::KeyDown && event_ref.keyCode() == ESCAPE_KEY_CODE {
                    if tab {
                        super::on_drag_cancelled(&events);
                        // The Escape belongs to the drag, not to a page. A
                        // element's drag leaves it to its page, which cancels it.
                        return std::ptr::null_mut();
                    }
                    if medium {
                        // The page cancels its drag of the picture: the
                        // medium no longer leaves the window as a file.
                        super::file_drag::press_ended();
                        super::stop_following(&events);
                    }
                }
                event.as_ptr()
            });
            // SAFETY: the documented AppKit call on the main thread; the
            // returned monitor is removed when the drag ends.
            let monitor = unsafe {
                NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                    NSEventMask::LeftMouseDragged | NSEventMask::LeftMouseUp | NSEventMask::KeyDown,
                    &handler,
                )
            };
            MONITOR.with(|slot| *slot.borrow_mut() = monitor);
        });
    }

    pub fn stop() {
        MONITOR.with(|slot| {
            if let Some(monitor) = slot.borrow_mut().take() {
                // SAFETY: the monitor this module installed, removed on the
                // main thread where the monitor's events arrive.
                unsafe { NSEvent::removeMonitor(&monitor) };
            }
        });
    }
}

#[cfg(not(target_os = "macos"))]
mod monitor {
    use tauri::AppHandle;

    pub fn start(_app: &AppHandle) {}
    pub fn stop() {}
}

pub(super) fn follow_pointer(app: &AppHandle) {
    monitor::start(app);
}

/// A tab's or an element's drag runs: a press on a medium waits for none.
pub(super) fn busy() -> bool {
    drag().is_some() || element_drag().is_some()
}

/// Remove the monitor after the event that ended the drag is handled: a
/// monitor is not removed from inside its own handler.
pub(super) fn stop_following(app: &AppHandle) {
    let _ = app.run_on_main_thread(monitor::stop);
}

#[cfg(test)]
mod tests {
    use super::{element_target, hears_elements, moving_position, newer_report, ElementDropTarget};
    use crate::menu_panel::geometry::ScreenPoint;
    use crate::domain::windows::{
        SavedTab, SavedWindow, SavedWindows, SidebarLayout, TabId, TabSpace, TabView, WindowFrame, WindowId,
        SAVED_WINDOWS_VERSION,
    };
    use std::collections::BTreeMap;
    use tauri::PhysicalPosition;

    fn window(id: &str, tabs: &[(&str, &str)]) -> SavedWindow {
        SavedWindow {
            id: WindowId(id.into()),
            frame: WindowFrame { x: 0.0, y: 0.0, width: 1200.0, height: 840.0 },
            fullscreen: false,
            tabs: tabs
                .iter()
                .map(|(tab, space)| SavedTab {
                    id: TabId((*tab).into()),
                    space: TabSpace::Space { vault_id: (*space).into() },
                    view: TabView::default(),
                    sidebar: None,
                })
                .collect(),
            active_tab: TabId(tabs[0].0.into()),
            sidebar: SidebarLayout::default(),
        }
    }

    /// В86, п. 7: elements dragged in a tab go to the bar of its own window,
    /// in its space; a bar or an unknown page takes none.
    #[test]
    fn elements_go_to_the_bar_of_their_own_window_only() {
        let windows = SavedWindows {
            version: SAVED_WINDOWS_VERSION,
            windows: vec![window("w1", &[("a", "x"), ("b", "y")]), window("w2", &[("c", "x")])],
            window_surface: None,
        };
        assert_eq!(
            element_target(&windows, "tab-b"),
            Some((WindowId("w1".into()), TabSpace::Space { vault_id: "y".into() })),
        );
        assert_eq!(element_target(&windows, "tab-c").map(|(window, _)| window), Some(WindowId("w2".into())));
        assert_eq!(element_target(&windows, "tabbar-w1"), None);
        assert_eq!(element_target(&windows, "tab-gone"), None);
    }

    /// В86: a page's element reports may arrive out of order (В10); a late one
    /// changes nothing, a page that starts again counts from the start.
    #[test]
    fn a_late_element_report_changes_nothing() {
        let mut reports = BTreeMap::new();
        assert!(newer_report(&mut reports, "tab-a", 1));
        assert!(newer_report(&mut reports, "tab-a", 3));
        assert!(!newer_report(&mut reports, "tab-a", 2));
        assert!(!newer_report(&mut reports, "tab-a", 3));
        // Each page counts on its own.
        assert!(newer_report(&mut reports, "tab-b", 1));
        reports.remove("tab-a");
        assert!(newer_report(&mut reports, "tab-a", 1));
    }

    #[test]
    fn the_window_keeps_the_grab_under_the_pointer() {
        let at = moving_position(PhysicalPosition::new(500.4, 300.6), (40.0, 20.0));
        assert_eq!(at, PhysicalPosition::new(460, 281));
    }

    fn page(window: &str, tab: &str, vault: &str) -> ElementDropTarget {
        ElementDropTarget::Page {
            window: WindowId(window.to_string()),
            tab: TabId(tab.to_string()),
            space: TabSpace::Space { vault_id: vault.to_string() },
            point: ScreenPoint { x: 10.0, y: 20.0 },
        }
    }

    #[test]
    fn hears_elements_on_any_bar_and_on_another_windows_page_of_their_space() {
        let from = WindowId("one".to_string());
        let space = TabSpace::Space { vault_id: "mine".to_string() };
        // Every window's bar takes elements, the window's own too (ПК4).
        assert!(hears_elements(&ElementDropTarget::Bar { window: from.clone(), x: 40.0 }, &from));
        assert!(hears_elements(&ElementDropTarget::Bar { window: WindowId("two".to_string()), x: 40.0 }, &from));
        // Another window's page of the same space hears them, and one of
        // another space, which copies them (decision of 02.12.2026); not the
        // window's own page, whose drag finds its own targets.
        assert!(hears_elements(&page("two", "t2", "mine"), &from));
        assert!(hears_elements(&page("two", "t2", "other"), &from));
        assert!(!hears_elements(&page("one", "t1", "mine"), &from));
        assert_eq!(super::copied_from(&page("two", "t2", "mine"), &space), None);
        assert_eq!(super::copied_from(&page("two", "t2", "other"), &space), Some("mine".to_string()));
    }

    /// Elements let go outside every window open in a window 712 wide, the
    /// drag's window's height, whose first tab's label begins at the pointer,
    /// the bar's middle at its height; it lies whole on the pointer's screen
    /// (ПК4, decisions of the user 02.12.2026; В61).
    #[test]
    fn a_new_window_for_elements_stands_with_its_first_tab_under_the_pointer() {
        use crate::domain::windows::{
            frame_under_pointer, ScreenArea, WindowFrame, ELEMENT_WINDOW_WIDTH_PX, FIRST_TAB_LABEL_X, TAB_BAR_HEIGHT_PX,
            WINDOW_MIN_WIDTH,
        };
        let screen = ScreenArea { x: 0.0, y: 25.0, width: 1728.0, height: 1080.0, main: true };
        let second = ScreenArea { x: 1728.0, y: 0.0, width: 1920.0, height: 1080.0, main: false };
        let like = WindowFrame { x: 10.0, y: 20.0, width: 1200.0, height: 840.0 };
        let frame = frame_under_pointer(&like, 900.0, 200.0, &[screen, second]);
        assert!((frame.x + FIRST_TAB_LABEL_X - 900.0).abs() < f64::EPSILON);
        assert!((frame.y + f64::from(TAB_BAR_HEIGHT_PX) / 2.0 - 200.0).abs() < f64::EPSILON);
        assert_eq!((frame.width, frame.height), (f64::from(ELEMENT_WINDOW_WIDTH_PX), 840.0));
        assert_eq!(ELEMENT_WINDOW_WIDTH_PX, 712);
        // No wider than the window the drag began in, no narrower than the least.
        let narrow = WindowFrame { width: 500.0, ..like };
        assert!((frame_under_pointer(&narrow, 900.0, 500.0, &[screen]).width - 500.0).abs() < f64::EPSILON);
        let least = WindowFrame { width: 300.0, ..like };
        assert!((frame_under_pointer(&least, 900.0, 500.0, &[screen]).width - WINDOW_MIN_WIDTH).abs() < f64::EPSILON);
        // At the right and bottom edges of the pointer's screen it moves in.
        let edge = frame_under_pointer(&like, 1720.0, 1100.0, &[screen, second]);
        assert!((edge.x + edge.width - 1728.0).abs() < f64::EPSILON);
        assert!((edge.y + edge.height - 1105.0).abs() < f64::EPSILON);
        // On the second screen it stays there.
        let there = frame_under_pointer(&like, 1800.0, 30.0, &[screen, second]);
        assert!(there.x >= 1728.0 && there.y >= 0.0);
    }

    #[test]
    fn tells_a_move_within_one_bar_or_page_from_a_move_to_another() {
        let bar = |window: &str, x: f64| ElementDropTarget::Bar { window: WindowId(window.to_string()), x };
        assert!(bar("one", 10.0).same_place(&bar("one", 300.0)));
        assert!(!bar("one", 10.0).same_place(&bar("two", 10.0)));
        assert!(page("two", "t2", "mine").same_place(&page("two", "t2", "mine")));
        assert!(!page("two", "t2", "mine").same_place(&bar("two", 10.0)));
    }
}
