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
//! dragged element drawn in the outside window, and finds the topmost window
//! under the pointer (ПК4). A bar under it hears of the elements with the
//! same `tabbar-drop-hover`, and the slot comes back with the same
//! `report_drop_slot`, whichever window the bar is in. The page of another
//! window hears the point, and the drop, for its places. Let go where nothing
//! takes them, they open in a new window, a tab each (decisions of the user
//! 02.12.2026 and 26.12.2026).
//!
//! What letting them go now would do is one value, and whoever is under the
//! pointer names it (SPEC_DRAG_ACTIONS.md, ДП12): the page that drags, the
//! page of another window (`report_element_action`), or this module for a bar
//! and for what is no page of Mine. The caption under the element shows it,
//! and the drop does it.
//!
//! A press on a medium of the open element is watched by the same monitor:
//! past the window's edge the medium leaves as its file (`file_drag.rs`).

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, Position, Webview};

use super::{create_window, element_window, emit_bar_state, file_drag, lock, new_id, shell, window_of, TabShell};
use crate::commands::space_events::emit_to_labels;
use crate::domain::drag_action::{at_pointer, near_press, over_bar, DragAction};
use crate::domain::windows::{
    frame_under_pointer, NewTab, SavedWindows, SidebarLayout, TabId, TabSpace, TabView, WindowFrame, WindowId,
    TAB_BAR_HEIGHT_PX,
};
use crate::menu_panel::geometry::{ScreenPoint, ScreenRect};
use crate::menu_panel::native::anchor_on_screen;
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
    /// The collections that hold every dragged element already: a drop there
    /// changes nothing (SPEC_DRAG_ACTIONS.md, ДП3, `Connected`).
    pub connected: Vec<String>,
    /// Where the button went down, points from the page's top left (ДП2).
    pub press: ScreenPoint,
    /// The element as the outside window draws it; none keeps it in the page.
    pub stack: Option<ElementStack>,
}

/// What came of the dragged elements after the drag began
/// (`update_element_drag`): the grabbed element's title once it was read, and its
/// element as the outside window draws it once the page has it.
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct ElementDragUpdate {
    pub title: String,
    pub connected: Vec<String>,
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
    /// The collections that hold every one of them already.
    pub connected: Vec<String>,
}

/// `element-drag-place`: the page that drags hears where its elements are and
/// what letting them go there would do, for the caption it draws itself while
/// the outside window does not (SPEC_DRAG_ACTIONS.md, ДП12, ДП16).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
pub struct ElementDragPlace {
    pub seq: u32,
    /// Over this page itself: it names the action.
    pub here: bool,
    /// What the drop would do anywhere else.
    pub action: Option<DragAction>,
}

/// `element-drag-drop`: dragged elements were let go over this page at `point`.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct ElementDragDrop {
    pub point: ScreenPoint,
    pub slugs: Vec<String>,
    /// The space of the elements when it is not this page's: the drop copies
    /// them here (`copy_elements_here`).
    pub from_vault: Option<String>,
    /// As in `element-drag-over`.
    pub connected: Vec<String>,
}

/// `element-drag-view`: who draws the elements of the page's drag `seq` to its
/// end: the outside window, or the page itself. Said once a drag, within
/// [`DRAG_VIEW_DEADLINE`] of its beginning (ПК2).
#[derive(Debug, Clone, Copy, Serialize, specta::Type)]
pub struct ElementDragDrawer {
    pub seq: u32,
    pub outside: bool,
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
pub const ELEMENT_DRAG_PLACE_EVENT: &str = "element-drag-place";
pub const ELEMENT_DRAG_VIEW_EVENT: &str = "element-drag-view";
/// The longest a drag waits for the outside window to draw its element (ПК2):
/// until it is known who draws it to the end, the element keeps as it was
/// lifted. A tenth of a second still reads as an answer at once.
const DRAG_VIEW_DEADLINE: Duration = Duration::from_millis(100);
/// `element-drag-lost`: the drag the page began with this report is cancelled
/// here (ПК5).
pub const ELEMENT_DRAG_LOST_EVENT: &str = "element-drag-lost";
pub const ELEMENT_TABS_CONFIRM_EVENT: &str = "element-tabs-confirm";

/// Elements let go over a bar, waiting for that bar's slot.
#[derive(Debug, PartialEq)]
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

/// What is under the dragged elements (ПК4; SPEC_DRAG_ACTIONS.md, ДП12).
#[derive(Debug, Clone, PartialEq)]
enum Under {
    /// The page that drags them: its own drag finds its places.
    Own,
    /// A bar, or the page of another window, which hears of them.
    Target(ElementDropTarget),
    /// Nothing that takes them: a window of another app, the desktop, a
    /// window of Mine with no tabs, a page that shows no space.
    Nothing,
}

impl Under {
    fn target(&self) -> Option<&ElementDropTarget> {
        match self {
            Under::Target(target) => Some(target),
            Under::Own | Under::Nothing => None,
        }
    }
}

/// What a page said a drop at the pointer on it would do, and the place of
/// the screen what is dropped then goes into, if there is one (ДП12, ДП25).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
struct PageWord {
    action: Option<DragAction>,
    into: Option<ScreenRect>,
}

/// What the page of another window said of the point under the elements.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Answer {
    /// Not yet: the action shown before stays for [`ANSWER_WAIT`], so the
    /// caption does not blink on the way from window to window.
    Awaited,
    Given(PageWord),
}

/// What a running drag may not outlive (ДП5, ПК5).
#[derive(Debug, Clone, PartialEq)]
pub enum DragLoss<'a> {
    /// The page of this label closes or starts again.
    Page(&'a str),
    /// The right button went down over a window of Mine: it lets go of the
    /// elements and opens no menu (decision of the user 28.12.2026).
    RightPress,
    /// Another desktop is shown.
    Desktop,
    /// The system says something of the screens is new, their brightness too:
    /// these are the screens now.
    Screens(Vec<ScreenRect>),
}

/// How long a page of another window has to say what a drop on it would do,
/// before the caption goes (ДП16): the dragged element's own deadline (НО9).
const ANSWER_WAIT: Duration = Duration::from_millis(100);

/// Elements dragged in a tab page, followed here while its button is down.
struct ElementDrag {
    source: String,
    seq: u32,
    window: WindowId,
    space: TabSpace,
    title: String,
    views: Vec<TabView>,
    slugs: Vec<String>,
    connected: Vec<String>,
    confirm: bool,
    /// Where the button went down, points from the main screen's top left.
    press: Option<ScreenPoint>,
    /// The screens as it began.
    screens: Vec<ScreenRect>,
    under: Under,
    /// The pointer has not left the press's own place yet.
    near: bool,
    /// What the page that drags them said of its own places.
    own: PageWord,
    answer: Answer,
    /// Counts the pages the elements came over: a wait that ran out names
    /// the page it was for.
    entered: u32,
    /// What the caption says, and the drop does.
    action: Option<DragAction>,
    /// What the page that drags them heard last of where they are.
    told: Option<ElementDragPlace>,
    /// Whether the outside window draws them to the end; unknown at first.
    outside: Option<bool>,
}

impl ElementDrag {
    /// Who draws them is known: once a drag, what comes after changes nothing.
    fn settle_drawer(&mut self, outside: bool) -> Option<ElementDragDrawer> {
        if self.outside.is_some() {
            return None;
        }
        self.outside = Some(outside);
        Some(ElementDragDrawer { seq: self.seq, outside })
    }

    /// What letting the elements go now would do (ДП12).
    fn named_action(&self) -> Option<DragAction> {
        match &self.under {
            Under::Own => self.own.action,
            Under::Target(ElementDropTarget::Bar { .. }) => Some(over_bar(self.views.len())),
            Under::Target(target @ ElementDropTarget::Page { .. }) => {
                let named = match self.answer {
                    // A window of another space copies them wherever they land
                    // in it.
                    Answer::Awaited if copied_from(target, &self.space).is_some() => Some(DragAction::CopyToSpace),
                    Answer::Awaited => self.action,
                    Answer::Given(word) => word.action,
                };
                at_pointer(named, self.near)
            }
            Under::Nothing => at_pointer(Some(DragAction::OpenInNewWindow), self.near),
        }
    }

    /// The elements are over `under` now; what they were over and are no
    /// longer, and whether that is another page, whose answer is awaited.
    fn move_over(&mut self, under: Under) -> (Option<ElementDropTarget>, bool) {
        let now = under.target();
        let left = self.under.target().filter(|was| now.is_none_or(|now| !now.same_place(was))).cloned();
        let entered = matches!(now, Some(ElementDropTarget::Page { .. }))
            && !matches!((self.under.target(), now), (Some(was), Some(now)) if was.same_place(now));
        if entered {
            self.answer = Answer::Awaited;
            self.entered += 1;
        }
        self.under = under;
        (left, entered)
    }

    /// Where the page under the elements said they go, let go at `at`. A place
    /// that does not hold that point is of a point before it: the page then
    /// says it anew (`element_drop_lands`).
    fn named_place(&self, at: ScreenPoint) -> Option<ScreenRect> {
        let word = match (&self.under, self.answer) {
            (Under::Own, _) => self.own,
            (Under::Target(ElementDropTarget::Page { .. }), Answer::Given(word)) => word,
            _ => return None,
        };
        word.into.filter(|into| into.contains(at))
    }

    /// The page `label` says what a drop on it would do. A page the elements
    /// are over no longer changes nothing.
    fn hear_action(&mut self, label: &str, word: PageWord) {
        if self.source == label {
            self.own = word;
        } else if matches!(self.under.target(), Some(ElementDropTarget::Page { tab, .. }) if tab.label() == label) {
            self.answer = Answer::Given(word);
        }
    }

    /// The wait for the page entered as `entered` ran out.
    fn give_up(&mut self, entered: u32) {
        if self.entered == entered && self.answer == Answer::Awaited {
            self.answer = Answer::Given(PageWord::default());
        }
    }

    /// The page they are over had its time and named nothing: a drop there
    /// does nothing (ДП16).
    fn unanswered(&self) -> bool {
        matches!(self.answer, Answer::Given(PageWord { action: None, .. })) && matches!(self.under.target(), Some(ElementDropTarget::Page { .. }))
    }

    /// Whether `loss` cancels the drag.
    fn ends_by(&self, loss: &DragLoss) -> bool {
        match loss {
            DragLoss::Page(label) => self.source == *label,
            DragLoss::RightPress | DragLoss::Desktop => true,
            DragLoss::Screens(now) => *now != self.screens,
        }
    }

    /// How the element drawn in the outside window goes if let go now (ДП22,
    /// ДП23); `full_screen` says how the window it came from stands.
    fn leaving(&self, full_screen: bool) -> Leaving {
        use DragAction::{OpenInNewTab, OpenInNewTabs, OpenInNewWindow};
        match self.action {
            _ if self.outside != Some(true) => Leaving::AtOnce,
            None => Leaving::AtOnce,
            // The question stands over whatever would take it.
            Some(OpenInNewTab | OpenInNewTabs | OpenInNewWindow) if self.confirm => Leaving::InPlace,
            Some(OpenInNewWindow) if full_screen => Leaving::AtOnce,
            Some(_) => Leaving::Named,
        }
    }

    /// The elements let go at `at`: what is kept of them for the page they are
    /// over, which says whether something there takes them (ДП13), and what is
    /// done with them here.
    fn released(self, at: ScreenPoint) -> (LetGo, Landing) {
        let unanswered = self.unanswered();
        let mut kept = LetGo { source: self.source, over: None, confirm: self.confirm, elements: None };
        let new_window = NewWindowElements { from: self.window, space: self.space.clone(), views: self.views, at };
        let landing = match self.under {
            Under::Own => {
                kept.over = Some(kept.source.clone());
                kept.elements = Some(new_window);
                Landing::None
            }
            Under::Nothing if self.action == Some(DragAction::OpenInNewWindow) => Landing::NewWindow(new_window),
            Under::Nothing => Landing::None,
            Under::Target(over) if unanswered => Landing::Leave(over),
            Under::Target(ElementDropTarget::Bar { window, x }) => {
                kept.over = Some(window.bar_label());
                Landing::Bar { x, elements: PendingElements { window, space: self.space, views: new_window.views } }
            }
            Under::Target(target @ ElementDropTarget::Page { .. }) => {
                let from_vault = copied_from(&target, &self.space);
                let ElementDropTarget::Page { tab, point, .. } = target else { return (kept, Landing::None) };
                kept.over = Some(tab.label());
                // By the press they open no window, whatever the page says.
                kept.elements = at_pointer(Some(DragAction::OpenInNewWindow), self.near).map(|_| new_window);
                let drop = ElementDragDrop { point, slugs: self.slugs, from_vault, connected: self.connected };
                Landing::Page { label: tab.label(), drop }
            }
        };
        (kept, landing)
    }

    /// Where they are and the action by all that is known now, when either is
    /// another one than the page that drags them heard last. Coming to its own
    /// page or leaving it is news with the same action too: from then on
    /// another side names it.
    fn renew_place(&mut self) -> Option<ElementDragPlace> {
        let place = ElementDragPlace { seq: self.seq, here: self.under == Under::Own, action: self.named_action() };
        self.action = place.action;
        (self.told.replace(place) != Some(place)).then_some(place)
    }
}

/// How what is drawn of elements let go leaves the screen (ДП23).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Leaving {
    /// In the frame of the release.
    AtOnce,
    /// It fades where it is.
    InPlace,
    /// Into the place the page under them named before, or else whoever took
    /// them says where it goes (`element_drop_lands`), or a new window grows
    /// of it.
    Named,
}

static ELEMENT_DRAG: Mutex<Option<ElementDrag>> = Mutex::new(None);

/// Elements let go, kept until the page under them says nothing there takes
/// them (ДП13), or the next drag begins.
struct LetGo {
    source: String,
    /// The page or the bar they were let go over; none: the drop is taken
    /// already, or cancelled.
    over: Option<String>,
    confirm: bool,
    elements: Option<NewWindowElements>,
}

impl LetGo {
    fn over(&self, label: &str) -> bool {
        self.over.as_deref() == Some(label)
    }
}

/// Whether the drag the page `label` ended was let go over it. With nothing
/// kept of it, this module did not follow it.
fn drop_is_here(kept: Option<&LetGo>, label: &str) -> bool {
    kept.filter(|kept| kept.source == label).is_none_or(|kept| kept.over(label))
}

/// The elements let go over the page `label`, for a new window: once.
fn take_let_go(kept: &mut Option<LetGo>, label: &str) -> Option<LetGo> {
    kept.take_if(|kept| kept.over(label))
}

/// What is done here with elements let go.
#[derive(Debug, PartialEq)]
enum Landing {
    /// Nothing: their own page does it, or they stay by the press.
    None,
    /// The page they are over named nothing in its time: it hears they left
    /// (ДП16).
    Leave(ElementDropTarget),
    NewWindow(NewWindowElements),
    Bar { x: f64, elements: PendingElements },
    /// The page `label` does with `drop` what it named.
    Page { label: String, drop: ElementDragDrop },
}

static LET_GO: Mutex<Option<LetGo>> = Mutex::new(None);

fn let_go() -> std::sync::MutexGuard<'static, Option<LetGo>> {
    LET_GO.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Elements let go where `Open N tabs?` is asked first: over a bar, or where
/// a new window takes them.
enum Confirming {
    Bar { x: f64, title: String, elements: PendingElements },
    NewWindow(NewWindowElements),
}

/// Elements let go where nothing takes them: a new window does.
#[derive(Debug, PartialEq)]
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
    if !take_element_report(label, seq) {
        return;
    }
    let followed = if drag().is_some() { None } else { tab_window_and_space(app, label) };
    let Some((window, space)) = followed else {
        // Followed by nobody, they are their page's own to draw.
        emit_to_labels(app, [label.to_string()], ELEMENT_DRAG_VIEW_EVENT, ElementDragDrawer { seq, outside: false });
        return;
    };
    // Elements let go over a bar or a page that never answered stay where
    // they are; a window the last ones grow into is seen at once, and what is
    // still drawn of them goes.
    *pending_elements() = None;
    *let_go() = None;
    element_window::stop(app);
    outside_window::clear_drag(app);
    let press = page_origin(app, &window).map(|origin| ScreenPoint { x: origin.x + begin.press.x, y: origin.y + begin.press.y });
    *element_drag() = Some(ElementDrag {
        source: label.to_string(),
        seq,
        window,
        space,
        title: begin.title,
        views: begin.views,
        slugs: begin.slugs,
        connected: begin.connected,
        confirm: begin.confirm,
        press,
        screens: outside_window::native::screens(),
        under: Under::Own,
        near: true,
        own: PageWord::default(),
        answer: Answer::Awaited,
        entered: 0,
        action: None,
        told: None,
        outside: None,
    });
    if let Some(stack) = begin.stack {
        draw_outside(app, label, stack);
    }
    await_drawing(app, label, seq);
    file_drag::forget();
    follow_pointer(app);
    on_element_moved(app);
}

/// The outside window begins to draw the elements the page `label` drags, over the
/// page's own; refused, the page draws them to the end.
fn draw_outside(app: &AppHandle, label: &str, stack: ElementStack) {
    let taken = outside_window::native::cursor().is_some_and(|cursor| outside_window::begin_drag(app, label, stack, cursor));
    if !taken {
        settle_drawer(app, label, false);
    }
}

/// The outside window has the elements the page `label` drags on the screen: it
/// draws them to the end.
pub fn dragged_drawn_outside(app: &AppHandle, label: &str) {
    settle_drawer(app, label, true);
}

fn settle_drawer(app: &AppHandle, label: &str, outside: bool) {
    let drawer = element_drag().as_mut().filter(|running| running.source == label).and_then(|running| running.settle_drawer(outside));
    let Some(drawer) = drawer else { return };
    if !outside {
        outside_window::end_drag(app);
    }
    emit_to_labels(app, [label.to_string()], ELEMENT_DRAG_VIEW_EVENT, drawer);
}

/// The outside window has [`DRAG_VIEW_DEADLINE`] from the beginning of the
/// drag `seq` to draw its elements; later, their page draws them to the end
/// (НО9).
fn await_drawing(app: &AppHandle, label: &str, seq: u32) {
    let handle = app.clone();
    let source = label.to_string();
    let started = std::thread::Builder::new().name("element-drag-view".into()).spawn(move || {
        std::thread::sleep(DRAG_VIEW_DEADLINE);
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let waits = element_drag().as_ref().is_some_and(|running| running.source == source && running.seq == seq && running.outside.is_none());
            if waits {
                log::warn!("outside window: dragged elements not drawn within {} ms, drawn in their page", DRAG_VIEW_DEADLINE.as_millis());
                settle_drawer(&inner, &source, false);
            }
        });
    });
    if let Err(error) = started {
        log::warn!("outside window: no watch over the dragged elements' first frame: {error}");
        settle_drawer(app, label, false);
    }
}

/// The page `label` no longer draws the elements it drags (`seq` as for the
/// rest): the outside window's begin to move (ПК2).
pub fn element_drag_handed(app: &AppHandle, label: &str, seq: u32) {
    if take_element_report(label, seq) {
        outside_window::drag_handed(app, label);
    }
}

/// The dragged element's title and look came once it was read (`seq` as for
/// the rest): elements nobody draws to the end yet are drawn outside now (ПК2).
pub fn update_element_drag(app: &AppHandle, label: &str, seq: u32, update: ElementDragUpdate) {
    if !take_element_report(label, seq) {
        return;
    }
    let (undecided, action) = {
        let mut guard = element_drag();
        let Some(running) = guard.as_mut().filter(|running| running.source == label) else { return };
        running.title = update.title;
        running.connected = update.connected;
        (running.outside.is_none(), running.action)
    };
    if let Some(stack) = update.stack.filter(|_| undecided) {
        draw_outside(app, label, stack);
        outside_window::set_drag_action(app, action);
    }
    // What is under the elements hears the new title and collections.
    on_element_moved(app);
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
        if let Some(over) = ended.under.target() {
            leave(app, over, &ended.title);
        }
    }
    outside_window::end_drag(app);
}

/// Escape: the elements stay as they were, wherever the button goes up after
/// (ДП5). Their page hears the same key and ends its drag.
fn on_element_cancelled(app: &AppHandle) {
    let Some(running) = element_drag().take() else { return };
    cancel_elements(app, running);
}

/// `loss` came: the drag it cancels ends (ДП5, ПК5). Its page, still open,
/// hears it and ends its own.
pub fn lose_element_drag(app: &AppHandle, loss: DragLoss) {
    let Some(running) = element_drag().take_if(|running| running.ends_by(&loss)) else { return };
    emit_to_labels(app, [running.source.clone()], ELEMENT_DRAG_LOST_EVENT, running.seq);
    cancel_elements(app, running);
}

fn cancel_elements(app: &AppHandle, running: ElementDrag) {
    stop_following(app);
    if let Some(over) = running.under.target() {
        leave(app, over, &running.title);
    }
    outside_window::end_drag(app);
    *let_go() = Some(LetGo { source: running.source, over: None, confirm: false, elements: None });
}

/// The page or the bar's place `into` on the screen.
fn on_screen(webview: &Webview, into: Option<ScreenRect>) -> Option<ScreenRect> {
    into.and_then(|into| anchor_on_screen(webview, into)).map(|placed| placed.anchor)
}

/// The page `webview` says what letting the elements go at the pointer on it
/// would do (ДП12; `seq` as for the rest), and into which place of it they
/// then go: known before the release, they are on their way in its own event
/// (ДП25).
pub fn report_element_action(app: &AppHandle, webview: &Webview, seq: u32, action: Option<DragAction>, into: Option<ScreenRect>) {
    if !take_element_report(webview.label(), seq) {
        return;
    }
    let word = PageWord { action, into: on_screen(webview, into) };
    if let Some(running) = element_drag().as_mut() {
        running.hear_action(webview.label(), word);
    }
    show_action(app);
}

/// The action by all that is known now: to the caption, wherever it is drawn.
fn show_action(app: &AppHandle) {
    let (source, place) = {
        let mut guard = element_drag();
        let Some(running) = guard.as_mut() else { return };
        let Some(place) = running.renew_place() else { return };
        (running.source.clone(), place)
    };
    outside_window::set_drag_action(app, place.action);
    emit_to_labels(app, [source], ELEMENT_DRAG_PLACE_EVENT, place);
}

/// The page `label` ended its drag of elements: whether they were let go over
/// it, so the page does what its caption said. Anywhere else the drop is taken
/// here. A page this module did not follow does its own.
pub fn element_drop_is_here(app: &AppHandle, label: &str) -> bool {
    // The button is up: a release the monitor did not hear is taken now.
    if element_drag().as_ref().is_some_and(|running| running.source == label) {
        on_element_released(app);
    }
    drop_is_here(let_go().as_ref(), label)
}

/// Where on the page or the bar `webview` the elements let go over it go, or
/// nowhere (ДП25): it draws no way out itself, the outside window does. Heard
/// of what is on its way already, it changes nothing.
pub fn element_drop_lands(app: &AppHandle, webview: &Webview, into: Option<ScreenRect>) {
    if let_go().as_ref().is_some_and(|kept| kept.over(webview.label())) {
        element_window::lands(app, on_screen(webview, into));
    }
}

/// Nothing on the page `label` took the elements let go over it: they open in
/// a new window where they were let go (ДП4, ДП13).
pub fn open_dropped_elements(app: &AppHandle, label: &str) {
    let released = take_let_go(&mut let_go(), label);
    if let Some(LetGo { source, confirm, elements: Some(elements), .. }) = released {
        open_or_ask(app, source, confirm, elements);
    }
}

/// `elements` open in a new window, at once or once `Open N tabs?` is answered
/// in the page the drag began in, as for a bar (В86, п. 6).
fn open_or_ask(app: &AppHandle, source: String, confirm: bool, elements: NewWindowElements) {
    if !confirm {
        open_in_new_window(app, elements);
        return;
    }
    let count = u32::try_from(elements.views.len()).unwrap_or(u32::MAX);
    *confirming() = Some(Confirming::NewWindow(elements));
    emit_to_labels(app, [source], ELEMENT_TABS_CONFIRM_EVENT, ElementTabsConfirm { count });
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

/// Elements let go where nothing takes them open in a new window, a tab each
/// in the order of В86, п. 5, the grabbed element's first and visible, that tab
/// under the pointer (ПК4; SPEC_DRAG_ACTIONS.md, ДП4, ДП6).
fn open_in_new_window(app: &AppHandle, elements: NewWindowElements) {
    let Some(from) = shell(app).snapshot().window(&elements.from).cloned() else { return };
    let frame = frame_under_pointer(elements.at.x, elements.at.y, &super::screens(app));
    // Narrower than its source, the window opens with its sidebar folded,
    // the element taking the page (decision of the user 02.12.2026).
    let sidebar = SidebarLayout { collapsed: true, ..from.active_sidebar() };
    if let Some(window) = super::window_with_tabs(&elements.space, elements.views, frame, sidebar) {
        element_window::open(app, from.id, window);
    }
}

/// Where the page of `window` begins on the screen: under its bar.
fn page_origin(app: &AppHandle, window: &WindowId) -> Option<ScreenPoint> {
    let (_, frame) = outside_window::native::number_and_frame(&app.get_window(&window.label())?)?;
    Some(ScreenPoint { x: frame.x, y: frame.y + f64::from(TAB_BAR_HEIGHT_PX) })
}

/// The bar or the visible tab's page under `cursor`, when the topmost window
/// there that takes the mouse is a window of tabs (ПК4). The outside window
/// and a menu window at rest let the mouse through and are looked under.
fn target_at(app: &AppHandle, cursor: ScreenPoint) -> Option<ElementDropTarget> {
    let below = outside_window::window_number(app).unwrap_or(0);
    let number = outside_window::native::window_taking_mouse_at(cursor, below);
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

/// What the elements were over hears they left it.
fn leave(app: &AppHandle, over: &ElementDropTarget, title: &str) {
    match over {
        ElementDropTarget::Bar { window, .. } => {
            emit_drop_hover(app, window, None, DropItem::Elements { title: title.to_string(), dropped: false });
        }
        ElementDropTarget::Page { tab, .. } => {
            let gone = ElementDragOver { point: None, copy: false, connected: Vec::new() };
            emit_to_labels(app, [tab.label()], ELEMENT_DRAG_OVER_EVENT, gone);
        }
    }
}

/// What `found` at the pointer is to elements dragged in the window `from`:
/// every bar takes them, and a page of another window that shows a space, its
/// own connecting them, another one copying them (SPEC_OUTSIDE_WINDOW.md,
/// question 3, decided by the user 02.12.2026). The drag's own page finds its
/// places itself; a page that shows no space (the picker) takes nothing.
fn under_elements(found: Option<ElementDropTarget>, from: &WindowId) -> Under {
    match found {
        Some(ElementDropTarget::Page { window, .. }) if &window == from => Under::Own,
        Some(ElementDropTarget::Page { space: TabSpace::Picker, .. }) | None => Under::Nothing,
        Some(target) => Under::Target(target),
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
    let (left, entered, now, title, over) = {
        let mut guard = element_drag();
        let Some(running) = guard.as_mut() else { return };
        running.near = running.press.is_some_and(|press| near_press(cursor.x - press.x, cursor.y - press.y));
        let (left, entered) = running.move_over(under_elements(found, &running.window));
        let now = running.under.target().cloned();
        let over = ElementDragOver {
            point: None,
            copy: now.as_ref().is_some_and(|target| copied_from(target, &running.space).is_some()),
            connected: running.connected.clone(),
        };
        (left, entered.then_some(running.entered), now, running.title.clone(), over)
    };
    if let Some(left) = left {
        leave(app, &left, &title);
    }
    match now {
        Some(ElementDropTarget::Bar { window, x }) => {
            emit_drop_hover(app, &window, Some(x), DropItem::Elements { title, dropped: false });
        }
        Some(ElementDropTarget::Page { tab, point, .. }) => {
            emit_to_labels(app, [tab.label()], ELEMENT_DRAG_OVER_EVENT, ElementDragOver { point: Some(point), ..over });
        }
        None => {}
    }
    if let Some(entered) = entered {
        await_answer(app, entered);
    }
    show_action(app);
}

/// The page just entered has [`ANSWER_WAIT`] to name the action (ДП16).
fn await_answer(app: &AppHandle, entered: u32) {
    let handle = app.clone();
    let started = std::thread::Builder::new().name("element-drag-answer".into()).spawn(move || {
        std::thread::sleep(ANSWER_WAIT);
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if let Some(running) = element_drag().as_mut() {
                running.give_up(entered);
            }
            show_action(&inner);
        });
    });
    if let Err(error) = started {
        log::warn!("elements dragged over another window: no watch over its answer: {error}");
    }
}

/// The button went up: the elements land where the pointer is (ПК4;
/// SPEC_DRAG_ACTIONS.md, ДП4). The page that dragged them ends its drag after.
fn on_element_released(app: &AppHandle) {
    let Some(running) = element_drag().take() else { return };
    stop_following(app);
    let full_screen = shell(app).snapshot().window(&running.window).is_some_and(|window| window.fullscreen);
    let at = outside_window::native::cursor().unwrap_or(ScreenPoint { x: 0.0, y: 0.0 });
    match running.leaving(full_screen) {
        Leaving::AtOnce => outside_window::end_drag(app),
        Leaving::InPlace => {
            element_window::hold(app);
            element_window::lands(app, None);
        }
        Leaving::Named => {
            element_window::hold(app);
            if let Some(into) = running.named_place(at) {
                element_window::lands(app, Some(into));
            }
        }
    }
    let title = running.title.clone();
    let (released, landing) = running.released(at);
    let (source, confirm) = (released.source.clone(), released.confirm);
    match landing {
        Landing::None => {}
        Landing::Leave(over) => leave(app, &over, &title),
        Landing::NewWindow(elements) => open_or_ask(app, source, confirm, elements),
        Landing::Bar { x, elements } => {
            let window = elements.window.clone();
            if confirm {
                // The room in the bar closes while the question is open; the
                // tabs come at the place of the drop once it is answered. The
                // page the drag began in asks: its window keeps the keyboard
                // (decision of 16.11.2026; the asking page is the lead's
                // reading of it).
                emit_drop_hover(app, &window, None, DropItem::Elements { title: title.clone(), dropped: false });
                let count = u32::try_from(elements.views.len()).unwrap_or(u32::MAX);
                *confirming() = Some(Confirming::Bar { x, title, elements });
                emit_to_labels(app, [source], ELEMENT_TABS_CONFIRM_EVENT, ElementTabsConfirm { count });
            } else {
                *pending_elements() = Some(elements);
                emit_drop_hover(app, &window, Some(x), DropItem::Elements { title, dropped: true });
            }
        }
        Landing::Page { label, drop } => emit_to_labels(app, [label], ELEMENT_DRAG_DROP_EVENT, drop),
    }
    *let_go() = Some(released);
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
        if let Err(error) = create_window(app, &saved, true, true) {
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
                } else if kind == NSEventType::RightMouseDown {
                    if !tab && !medium {
                        super::lose_element_drag(&events, super::DragLoss::RightPress);
                        // The press is spent on the drag: no page or bar under
                        // it opens its menu.
                        return std::ptr::null_mut();
                    }
                } else if kind == NSEventType::KeyDown && event_ref.keyCode() == ESCAPE_KEY_CODE {
                    if tab {
                        super::on_drag_cancelled(&events);
                        // The Escape belongs to the drag, not to a page. An
                        // element's drag leaves it to its page too, which
                        // ends its own.
                        return std::ptr::null_mut();
                    }
                    if !medium {
                        super::on_element_cancelled(&events);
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
                    NSEventMask::LeftMouseDragged | NSEventMask::LeftMouseUp | NSEventMask::RightMouseDown | NSEventMask::KeyDown,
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
    use super::{
        drop_is_here, element_target, moving_position, newer_report, take_let_go, under_elements, Answer, DragLoss,
        ElementDrag, ElementDragPlace, ElementDropTarget, Landing, Leaving, PageWord, Under,
    };
    use crate::domain::drag_action::DragAction;
    use crate::menu_panel::geometry::{ScreenPoint, ScreenRect};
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

    /// Drawn too late, elements their page draws already never go unseen there
    /// (SPEC_OUTSIDE_WINDOW.md, ПК2).
    #[test]
    fn who_draws_the_elements_is_settled_once() {
        let mut running = dragged(1);
        let told = running.settle_drawer(false).map(|drawer| (drawer.seq, drawer.outside));
        assert_eq!(told, Some((running.seq, false)));
        assert!(running.settle_drawer(true).is_none());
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

    fn bar(window: &str, x: f64) -> ElementDropTarget {
        ElementDropTarget::Bar { window: WindowId(window.to_string()), x }
    }

    const SCREEN: ScreenRect = ScreenRect { x: 0.0, y: 0.0, width: 1512.0, height: 982.0 };

    /// `count` elements of the space `mine` dragged in the tab `t1` of the
    /// window `one`, past the pull already.
    fn dragged(count: usize) -> ElementDrag {
        ElementDrag {
            source: "tab-t1".to_string(),
            seq: 7,
            window: WindowId("one".to_string()),
            space: TabSpace::Space { vault_id: "mine".to_string() },
            title: "Jacket".to_string(),
            views: vec![TabView::default(); count],
            slugs: Vec::new(),
            connected: Vec::new(),
            confirm: false,
            press: None,
            screens: vec![SCREEN],
            under: Under::Own,
            near: false,
            own: PageWord::default(),
            answer: Answer::Awaited,
            entered: 0,
            action: None,
            told: None,
            outside: None,
        }
    }

    fn word(action: DragAction) -> PageWord {
        PageWord { action: Some(action), into: None }
    }

    fn over(drag: &mut ElementDrag, target: ElementDropTarget) {
        drag.move_over(Under::Target(target));
        drag.renew_place();
    }

    #[test]
    fn elements_are_over_their_own_page_a_target_or_nothing() {
        let from = WindowId("one".to_string());
        let space = TabSpace::Space { vault_id: "mine".to_string() };
        // Every window's bar takes elements, the window's own too (ПК4).
        assert_eq!(under_elements(Some(bar("one", 40.0)), &from), Under::Target(bar("one", 40.0)));
        assert_eq!(under_elements(Some(bar("two", 40.0)), &from), Under::Target(bar("two", 40.0)));
        // Another window's page of the same space hears them, and one of
        // another space, which copies them (decision of 02.12.2026); the
        // window's own page finds its places itself.
        for vault in ["mine", "other"] {
            assert_eq!(under_elements(Some(page("two", "t2", vault)), &from), Under::Target(page("two", "t2", vault)));
        }
        assert_eq!(under_elements(Some(page("one", "t1", "mine")), &from), Under::Own);
        assert_eq!(super::copied_from(&page("two", "t2", "mine"), &space), None);
        assert_eq!(super::copied_from(&page("two", "t2", "other"), &space), Some("mine".to_string()));
        // The desktop, another app, the settings and a tab that shows no space
        // take nothing.
        assert_eq!(under_elements(None, &from), Under::Nothing);
        let picker = ElementDropTarget::Page {
            window: WindowId("two".to_string()),
            tab: TabId("t2".to_string()),
            space: TabSpace::Picker,
            point: ScreenPoint { x: 10.0, y: 20.0 },
        };
        assert_eq!(under_elements(Some(picker), &from), Under::Nothing);
    }

    /// SPEC_DRAG_ACTIONS.md, ДП3, ДП12: a bar and what is no page of Mine are
    /// named here, for one element and for a group.
    #[test]
    fn names_the_action_over_a_bar_and_where_nothing_takes_the_elements() {
        let mut one = dragged(1);
        over(&mut one, bar("two", 40.0));
        assert_eq!(one.action, Some(DragAction::OpenInNewTab));
        let mut group = dragged(2);
        over(&mut group, bar("one", 40.0));
        assert_eq!(group.action, Some(DragAction::OpenInNewTabs));
        group.move_over(Under::Nothing);
        group.renew_place();
        assert_eq!(group.action, Some(DragAction::OpenInNewWindow));
    }

    /// ДП2: within 24 px of the press a new window waits, a bar does not.
    #[test]
    fn a_new_window_waits_for_the_pull_off_the_press() {
        let mut drag = dragged(1);
        drag.near = true;
        drag.move_over(Under::Nothing);
        assert_eq!(drag.named_action(), None);
        drag.near = false;
        assert_eq!(drag.named_action(), Some(DragAction::OpenInNewWindow));
        drag.near = true;
        drag.move_over(Under::Target(bar("one", 40.0)));
        assert_eq!(drag.named_action(), Some(DragAction::OpenInNewTab));
        // Free place of another window that begins by the press waits too.
        drag.move_over(Under::Target(page("two", "t2", "mine")));
        drag.hear_action("tab-t2", word(DragAction::OpenInNewWindow));
        assert_eq!(drag.named_action(), None);
        drag.hear_action("tab-t2", word(DragAction::Connect));
        assert_eq!(drag.named_action(), Some(DragAction::Connect));
    }

    /// ДП5, ПК5: the page that drags closed or begun again, a right press,
    /// another desktop and other screens cancel the drag; another page does not, nor does a
    /// word of the same screens, as at a new brightness.
    #[test]
    fn the_drag_ends_with_its_page_its_desktop_and_its_screens() {
        let drag = dragged(1);
        assert!(drag.ends_by(&DragLoss::Page("tab-t1")));
        assert!(!drag.ends_by(&DragLoss::Page("tab-t2")));
        assert!(drag.ends_by(&DragLoss::RightPress));
        assert!(drag.ends_by(&DragLoss::Desktop));
        assert!(!drag.ends_by(&DragLoss::Screens(vec![SCREEN])));
        assert!(drag.ends_by(&DragLoss::Screens(vec![SCREEN, ScreenRect { x: 1512.0, ..SCREEN }])));
    }

    /// ДП23: what is drawn of the elements waits for its place, fades under a
    /// question, and goes at once where nothing is done with them, where their
    /// page draws them, and off a full screen.
    #[test]
    fn elements_let_go_leave_by_what_the_drop_does() {
        let leaving = |action, confirm, outside, full_screen| {
            let mut drag = dragged(1);
            (drag.action, drag.confirm, drag.outside) = (action, confirm, outside);
            drag.leaving(full_screen)
        };
        let actions = [
            DragAction::Connect,
            DragAction::Connected,
            DragAction::NewCollection,
            DragAction::CopyToSpace,
            DragAction::OpenInNewTab,
            DragAction::OpenInNewTabs,
            DragAction::OpenInNewWindow,
        ];
        for action in actions {
            let opens = matches!(action, DragAction::OpenInNewTab | DragAction::OpenInNewTabs | DragAction::OpenInNewWindow);
            assert_eq!(leaving(Some(action), false, Some(true), false), Leaving::Named);
            assert_eq!(leaving(Some(action), true, Some(true), false), if opens { Leaving::InPlace } else { Leaving::Named });
            let window = action == DragAction::OpenInNewWindow;
            assert_eq!(leaving(Some(action), false, Some(true), true), if window { Leaving::AtOnce } else { Leaving::Named });
            for outside in [None, Some(false)] {
                assert_eq!(leaving(Some(action), false, outside, false), Leaving::AtOnce);
            }
        }
        assert_eq!(leaving(None, false, Some(true), false), Leaving::AtOnce);
    }

    /// ДП13, ДП16: the page under the elements, and no other, does the drop and
    /// takes them for a new window, once; elsewhere they land here.
    #[test]
    fn elements_let_go_land_by_what_is_under_them() {
        const AT: ScreenPoint = ScreenPoint { x: 700.0, y: 500.0 };
        let let_go = |under: Under, near: bool, silent: bool| {
            let mut drag = dragged(1);
            drag.near = near;
            drag.move_over(under);
            if silent {
                drag.give_up(drag.entered);
            }
            drag.renew_place();
            let (kept, landing) = drag.released(AT);
            (Some(kept), landing)
        };

        let (mut kept, landing) = let_go(Under::Own, false, false);
        assert_eq!(landing, Landing::None);
        assert!(drop_is_here(kept.as_ref(), "tab-t1"));
        assert!(take_let_go(&mut kept, "tab-t2").is_none());
        let elements = take_let_go(&mut kept, "tab-t1").and_then(|kept| kept.elements).expect("the elements");
        assert_eq!((elements.views.len(), elements.at), (1, AT));
        assert!(take_let_go(&mut kept, "tab-t1").is_none());

        let other = || Under::Target(page("two", "t2", "mine"));
        let (mut kept, landing) = let_go(other(), false, false);
        assert!(matches!(landing, Landing::Page { label, .. } if label == "tab-t2"));
        assert!(!drop_is_here(kept.as_ref(), "tab-t1"));
        assert!(take_let_go(&mut kept, "tab-t2").is_some_and(|kept| kept.elements.is_some()));
        // By the press the page may connect them, and opens no window.
        let (mut kept, landing) = let_go(other(), true, false);
        assert!(matches!(landing, Landing::Page { .. }));
        assert!(take_let_go(&mut kept, "tab-t2").is_some_and(|kept| kept.elements.is_none()));

        for (under, near, silent, expected) in [
            (other(), false, true, "leave"),
            (Under::Target(bar("two", 40.0)), true, false, "bar"),
            (Under::Nothing, false, false, "new window"),
            (Under::Nothing, true, false, "none"),
        ] {
            let (mut kept, landing) = let_go(under, near, silent);
            let landed = match landing {
                Landing::None => "none",
                Landing::Leave(_) => "leave",
                Landing::NewWindow(_) => "new window",
                Landing::Bar { .. } => "bar",
                Landing::Page { .. } => "page",
            };
            assert_eq!(landed, expected);
            // The bar alone names the tab they go into.
            assert_eq!(kept.as_ref().is_some_and(|kept| kept.over("tabbar-two")), expected == "bar");
            // No page does it after.
            assert!(!drop_is_here(kept.as_ref(), "tab-t1"));
            assert!(take_let_go(&mut kept, "tab-t2").is_none());
        }
    }

    /// ДП12: the page under the pointer names the action; the caption shown
    /// before stays until it does.
    #[test]
    fn the_page_under_the_elements_names_the_action() {
        let mut drag = dragged(1);
        drag.hear_action("tab-t1", word(DragAction::OpenInNewWindow));
        drag.renew_place();
        assert_eq!(drag.action, Some(DragAction::OpenInNewWindow));
        over(&mut drag, page("two", "t2", "mine"));
        assert_eq!(drag.action, Some(DragAction::OpenInNewWindow));
        drag.hear_action("tab-t2", word(DragAction::Connect));
        drag.renew_place();
        assert_eq!(drag.action, Some(DragAction::Connect));
        // The page's next word on the same page counts without a new wait.
        over(&mut drag, page("two", "t2", "mine"));
        assert_eq!(drag.action, Some(DragAction::Connect));
        // Back over their own page its own word counts again.
        drag.move_over(Under::Own);
        assert_eq!(drag.named_action(), Some(DragAction::OpenInNewWindow));
    }

    /// ДП25: the place the page under the elements named with its action is
    /// known at the release; one the pointer has left since, or of a page or a
    /// bar that names none before, is asked for.
    #[test]
    fn the_place_named_before_the_release_takes_the_elements() {
        const ROW: ScreenRect = ScreenRect { x: 10.0, y: 300.0, width: 288.0, height: 40.0 };
        const ON_ROW: ScreenPoint = ScreenPoint { x: 60.0, y: 310.0 };
        const BELOW: ScreenPoint = ScreenPoint { x: 60.0, y: 350.0 };
        let row = PageWord { action: Some(DragAction::Connect), into: Some(ROW) };
        let mut drag = dragged(1);
        drag.hear_action("tab-t1", row);
        assert_eq!(drag.named_place(ON_ROW), Some(ROW));
        assert_eq!(drag.named_place(BELOW), None);
        // What this page said last is not of another window's page or its bar.
        over(&mut drag, page("two", "t2", "mine"));
        assert_eq!(drag.named_place(ON_ROW), None);
        drag.hear_action("tab-t2", row);
        assert_eq!(drag.named_place(ON_ROW), Some(ROW));
        drag.hear_action("tab-t2", word(DragAction::Connect));
        assert_eq!(drag.named_place(ON_ROW), None);
        over(&mut drag, bar("two", 40.0));
        assert_eq!(drag.named_place(ON_ROW), None);
    }

    /// ДП12: a page the elements left says nothing of where they are now.
    #[test]
    fn a_late_answer_of_a_page_the_elements_left_changes_nothing() {
        let mut drag = dragged(1);
        over(&mut drag, page("two", "t2", "mine"));
        over(&mut drag, page("three", "t3", "mine"));
        drag.hear_action("tab-t2", word(DragAction::NewCollection));
        assert_eq!(drag.answer, Answer::Awaited);
        drag.move_over(Under::Nothing);
        drag.hear_action("tab-t3", word(DragAction::Connect));
        assert_eq!(drag.named_action(), Some(DragAction::OpenInNewWindow));
        // Come over it again, they wait for a new answer.
        over(&mut drag, page("three", "t3", "mine"));
        assert_eq!(drag.answer, Answer::Awaited);
    }

    /// ДП16: a page that never answers takes nothing, and a word that comes
    /// after its time still counts while the elements are over it.
    #[test]
    fn a_page_that_does_not_answer_takes_the_caption_and_the_drop_away() {
        let mut drag = dragged(1);
        drag.action = Some(DragAction::Connect);
        let (_, entered) = drag.move_over(Under::Target(page("two", "t2", "mine")));
        assert!(entered);
        assert!(!drag.unanswered());
        let asked = drag.entered;
        drag.give_up(asked);
        assert_eq!(drag.named_action(), None);
        assert!(drag.unanswered());
        drag.hear_action("tab-t2", word(DragAction::Connect));
        assert_eq!(drag.named_action(), Some(DragAction::Connect));
        assert!(!drag.unanswered());
        // A wait that ran out for the page before names nothing here.
        drag.move_over(Under::Target(page("three", "t3", "mine")));
        drag.give_up(asked);
        assert_eq!(drag.answer, Answer::Awaited);
    }

    /// ПК9, ДП16: a window of another space copies wherever the elements land
    /// in it, also before its page says so; one whose page is silent, its
    /// folder unreachable, takes nothing.
    #[test]
    fn a_window_of_another_space_copies_unless_its_page_is_silent() {
        let mut drag = dragged(2);
        over(&mut drag, page("two", "t2", "other"));
        assert_eq!(drag.action, Some(DragAction::CopyToSpace));
        drag.give_up(drag.entered);
        assert_eq!(drag.named_action(), None);
        assert!(drag.unanswered());
        drag.hear_action("tab-t2", word(DragAction::CopyToSpace));
        assert_eq!(drag.named_action(), Some(DragAction::CopyToSpace));
    }

    /// The page that drags hears each change of the action, and of who names
    /// it, once.
    #[test]
    fn the_page_that_drags_hears_where_its_elements_are() {
        let mut drag = dragged(1);
        drag.hear_action("tab-t1", word(DragAction::OpenInNewWindow));
        let place = |here, action| Some(ElementDragPlace { seq: 7, here, action });
        assert_eq!(drag.renew_place(), place(true, Some(DragAction::OpenInNewWindow)));
        assert_eq!(drag.renew_place(), None);
        // The same action, named by another side.
        drag.move_over(Under::Nothing);
        assert_eq!(drag.renew_place(), place(false, Some(DragAction::OpenInNewWindow)));
        assert_eq!(drag.renew_place(), None);
        drag.move_over(Under::Own);
        assert_eq!(drag.renew_place(), place(true, Some(DragAction::OpenInNewWindow)));
    }

    /// Elements let go where nothing takes them open in the smallest window
    /// of Mine, 390 × 640, whose first tab's label begins at the pointer, the
    /// bar's middle at its height; it lies whole on the pointer's screen, at
    /// whole points (SPEC_DRAG_ACTIONS.md, ДП6; В61).
    #[test]
    fn a_new_window_for_elements_stands_with_its_first_tab_under_the_pointer() {
        use crate::domain::windows::{frame_under_pointer, ScreenArea, WindowFrame, FIRST_TAB_LABEL_X, TAB_BAR_HEIGHT_PX};
        let screen = ScreenArea { x: 0.0, y: 25.0, width: 1728.0, height: 1080.0, main: true };
        let second = ScreenArea { x: 1728.0, y: 0.0, width: 1920.0, height: 1080.0, main: false };
        let screens = [screen, second];
        let (x, y) = (900.0 - FIRST_TAB_LABEL_X, 200.0 - f64::from(TAB_BAR_HEIGHT_PX) / 2.0);
        assert_eq!(frame_under_pointer(900.0, 200.0, &screens), WindowFrame { x: x.round(), y: y.round(), width: 390.0, height: 640.0 });
        let between = frame_under_pointer(900.3, 200.6, &screens);
        assert_eq!((between.x, between.y), (between.x.round(), between.y.round()));
        // At the right and bottom edges of the pointer's screen it moves in.
        let edge = frame_under_pointer(1720.0, 1100.0, &screens);
        assert_eq!((edge.x, edge.y), (1728.0 - 390.0, 1105.0 - 640.0));
        // On the second screen it stays there.
        let there = frame_under_pointer(1800.0, 30.0, &screens);
        assert!(there.x >= 1728.0 && there.y >= 0.0);
    }

    #[test]
    fn tells_a_move_within_one_bar_or_page_from_a_move_to_another() {
        assert!(bar("one", 10.0).same_place(&bar("one", 300.0)));
        assert!(!bar("one", 10.0).same_place(&bar("two", 10.0)));
        assert!(page("two", "t2", "mine").same_place(&page("two", "t2", "mine")));
        assert!(!page("two", "t2", "mine").same_place(&bar("two", 10.0)));
    }
}
