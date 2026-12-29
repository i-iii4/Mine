//! The outside window (SPEC_OUTSIDE_WINDOW.md, part В): one clear window of the
//! app above every other, which takes neither the keyboard nor the mouse, and
//! draws what does not fit in an app window: the hover preview window with no
//! room beside its panel (part А) and the dragged element (part Б).
//!
//! The window is made when a page first asks for it, unseen, and is found
//! clear before anything is drawn in it (`native`; the menu panel's check,
//! МО32). It then stays on the screen, empty and clear, so WebKit keeps its
//! page running (МО64).
//!
//! A showing of the preview is one session. The page whose pointer is over
//! the trigger, the source, opens it with the panel and the trigger; this
//! places the window's frame for the whole showing (ПН2, ПН8) and tells the
//! outside window's page where the window may stand. Then the source sends
//! what its pointer's part asks of the window, numbered, and the outside
//! window's page applies it in that order to the same window code the source
//! uses inside (НО6, НО7); what the window does is told back the same way. A
//! session ends when that window closes, when the source closes it, or here:
//! the app window moved, resized or went, the app was hidden, the space or
//! the screens changed (ПН9), the page drew nothing in time (НО9), another
//! showing began (НО5).
//!
//! A dragged element is the window's other use. The tab page that drags it says
//! what the element is; the backend frames the window at the pointer, above the
//! menu bar and the Dock, and moves it with the pointer in the handler of
//! each move of the mouse (`tabs::drag`; ПК1, ПК3). The page of the outside
//! window draws the element as its page lifted it and tells when its pictures are
//! in; the source page then stops drawing its own and says so (ПК2). Only then
//! the outside page hears what the drop would do and where the caption of it
//! stands, and again each time either changes: the element begins to move once
//! one window alone draws it (SPEC_DRAG_ACTIONS.md, ДП12, ДП14).
//!
//! Every command runs on the main thread: each one reads or moves a window,
//! and one thread is the one place that sets the order of what is said.

pub mod geometry;
pub(crate) mod native;

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::commands::space_events::emit_to_labels;
use crate::domain::drag_action::DragAction;
use crate::domain::windows::WindowFrame;
use crate::menu_panel::geometry::{ScreenPoint, ScreenRect};
use crate::menu_panel::native::anchor_on_screen;
use crate::storage::index::{LightElement, TagCount};
use crate::tabs::drag::{dragged_drawn_outside, lose_element_drag, DragLoss};
use crate::tabs::element_window;
use geometry::{
    caption_place, on_page, preview_column_left, preview_frame, preview_page_area, CaptionPlace, DragFrame, DragViewSize,
    PageArea, PreviewSide, SHADOW_FIELD_PX,
};
use native::{OutsideUse, SystemChange};

/// The outside window's Tauri label; the capability `default` names it.
pub const OUTSIDE_LABEL: &str = "outside-window";
const OUTSIDE_PAGE: &str = "outside-window.html";
/// What the backend tells the outside window's page (`OutsidePageMessage`).
pub const TO_PAGE_EVENT: &str = "outside-window-message";
/// What the backend tells a source page (`OutsideSourceMessage`).
pub const TO_SOURCE_EVENT: &str = "outside-window-report";
/// The one time here (НО9): a preview whose first frame has not come by
/// then is drawn in the app window. The threshold of Doherty, as the menu
/// panel's `PAINT_DEADLINE` (МО40).
const PREVIEW_FIRST_FRAME_DEADLINE: Duration = Duration::from_millis(400);

/// Whether the outside window may be used: made, its page listening, found
/// clear.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
pub struct OutsideWindowStatus {
    pub ready: bool,
}

/// What the source's element needs that its page alone knows: the space, the
/// sidebar's order of collections (`publishCollectionOrder`).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct OutsideLook {
    /// The space whose feed choices the element is drawn with
    /// (SPEC_FEED_DISPLAY.md, Д18); null before the source opened one.
    pub vault_id: Option<String>,
    pub vault_path: String,
    pub thumbs_root_path: Option<String>,
    pub collection_order: Vec<TagCount>,
}

/// A tile of a collection's window: an element of the row's strip (`PreviewElement`).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct OutsideTile {
    pub slug: Option<String>,
    pub url: String,
    pub text: bool,
    pub has_thumb: bool,
}

/// What the window shows over a collection's name (С7.12;
/// `CollectionPreviewContent`).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct OutsideCollection {
    pub row_key: String,
    pub name: String,
    pub count: u32,
    pub elements: Vec<OutsideTile>,
    pub placeholders: u32,
}

/// What the hover preview window holds (С7.11, С7.12).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PreviewContent {
    Element { element: Box<LightElement>, thumb_version: Option<u32> },
    Collection { collection: OutsideCollection },
}

/// A source opens a showing of the preview outside its app window.
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct PreviewOpenRequest {
    /// The source page's load: a page loaded anew counts from one again.
    pub page: String,
    /// The showing's number, the page's own count of them.
    pub show: u32,
    /// The panel the window stands beside, in the page's points.
    pub panel: ScreenRect,
    /// The trigger of the first element, in the page's points.
    pub trigger: ScreenRect,
    pub side: PreviewSide,
    pub look: OutsideLook,
}

/// Why a showing does not go outside: the source draws it inside (НО9).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type, thiserror::Error)]
#[serde(rename_all = "snake_case")]
pub enum OutsideRefusal {
    #[error("the outside window is not ready")]
    NotReady,
    #[error("no room beside the panel on the screen")]
    NoRoom,
    #[error("the page's place on the screen is unknown")]
    NoGeometry,
    #[error("the window could not be placed")]
    NotPlaced,
    #[error("a later showing of the page came first")]
    Superseded,
}

/// What the source's pointer asks of the window (`HoverPreviewStage`).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PreviewStep {
    /// `element` comes on for `key` once ready; the trigger in the page's points
    /// from the source, in the outside page's points to it.
    Offer { key: String, trigger: ScreenRect, content: PreviewContent },
    /// The trigger the pointer is on now: an element ready for another is a flash.
    Wanted { key: Option<String> },
    DropPending,
    BringBack { key: String, trigger: ScreenRect },
    FadeOut,
    Close,
}

/// One numbered step of a showing.
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct PreviewStepRequest {
    pub page: String,
    pub show: u32,
    pub number: u32,
    pub step: PreviewStep,
}

/// The window's state, as the source's pointer reads it of its own window
/// (`HoverPreviewStage`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PreviewPhase {
    Closed,
    Open,
    Leaving,
}

/// Why an offered element was not shown (`HoverPreviewDropReason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum PreviewDropReason {
    Left,
    UnplacedClosed,
    UnplacedOpen,
}

/// What happened to the window (`HoverPreviewStageHost`).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PreviewEvent {
    Settled { key: String },
    Hidden,
    Dropped { reason: PreviewDropReason },
    /// The window that was on screen closed: the showing is over.
    Closed,
}

/// The window's state after a change, and what changed it.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct PreviewReport {
    /// The number of the last step the window had taken: the source reads
    /// the state only of a report that has taken every step it sent.
    pub applied: u32,
    pub phase: PreviewPhase,
    pub shown_key: Option<String>,
    pub fading_key: Option<String>,
    pub pending_key: Option<String>,
    pub event: Option<PreviewEvent>,
}

/// What the dragged element is drawn of (`DragElementStackPreview`): the stack's
/// elements, front first, at most its four layers.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct ElementStack {
    pub elements: Vec<LightElement>,
    /// How wide the element is where it was taken, and the point of it the
    /// button went down on, from its top left corner (SPEC_DRAG_ACTIONS.md,
    /// ДП1).
    pub width: f64,
    pub grab: ScreenPoint,
    /// How far the pointer had gone from there as the drag began: the element
    /// is drawn first that far behind the hand, on its place in the feed.
    pub slack: ScreenPoint,
    /// How far the feed had raised it under the pointer, 0 to 1
    /// (SPEC_ELEMENT_STATES.md, С10.5).
    pub raised: f64,
    /// Each element's rebuilt thumbnail's version, where the page keeps one.
    pub thumb_versions: Vec<Option<u32>>,
    pub look: OutsideLook,
}

/// Why a showing ended here and not by its window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum OutsideCloseReason {
    /// The source asked, or loaded anew.
    Source,
    /// The app window moved, resized, went or entered or left full screen.
    Window,
    /// The app was hidden, a window minimized, the space or the screens
    /// changed.
    System,
    /// The outside window's page drew nothing in time (НО9).
    Unresponsive,
    /// Another showing began (НО5).
    Superseded,
}

/// What the backend tells the outside window's page.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OutsidePageMessage {
    /// A showing begins: where on the page the window may stand.
    Preview { session: u32, area: PageArea, look: OutsideLook },
    PreviewStep { session: u32, number: u32, step: PreviewStep },
    /// The showing ended here: the window goes at once.
    End { session: u32, reason: OutsideCloseReason },
    /// A dragged element: where the cursor's tip stands on the page.
    Drag { session: u32, tip: ScreenPoint, stack: ElementStack },
    /// What letting it go now would do, and where its caption stands
    /// (SPEC_DRAG_ACTIONS.md, ДП1, ДП9).
    /// Numbered within its drag (НО7).
    DragLook { session: u32, number: u32, action: Option<DragAction>, place: CaptionPlace },
    /// The element was let go: it goes into the place `into` on the page and
    /// fades there, or fades where it is with none (ДП22).
    DragLand { session: u32, into: Option<ScreenRect> },
    /// The element was let go: it grows into the window at `to` on the page
    /// (ДП17).
    DragOpen { session: u32, to: ScreenRect },
    /// The window comes through over the grown picture: its drawn shadow goes.
    DragReveal { session: u32 },
    /// No window came: the picture fades where it is.
    DragFade { session: u32 },
    /// The drag is over: the element goes at once.
    DragEnd { session: u32 },
}

/// What the outside window's page tells the backend.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OutsidePageReport {
    /// The page listens: after its load, and after an `End` for being
    /// unresponsive, which it heard.
    Ready,
    /// The window's state changed; numbered by the page within the session.
    Preview { session: u32, number: u32, report: PreviewReport },
    /// The session's first frame with the window on screen.
    FirstFrame { session: u32 },
    /// The dragged element is drawn, its pictures in or out of time, this large.
    DragShown { session: u32, size: DragViewSize },
    /// The look `number` of the dragged element is on the screen (ДП15).
    DragLookShown { session: u32, number: u32 },
    /// The element grows, this frame on the screen; how the window is to come
    /// through after (ДП21).
    DragGrowing { session: u32, reveal: RevealMotion },
    /// It has grown to the window's frame.
    DragGrown { session: u32 },
}

/// How a window comes through: the page's own role of motion (РД1).
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, specta::Type)]
pub struct RevealMotion {
    pub ms: f64,
    /// The four numbers of its `cubic-bezier`.
    pub curve: [f64; 4],
}

/// What the backend tells a source page.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OutsideSourceMessage {
    Preview { show: u32, number: u32, report: PreviewReport },
    /// The last word of a showing that ended here.
    Closed { show: u32, reason: OutsideCloseReason },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Clearness {
    Unknown,
    Clear,
    NotClear,
}

#[derive(Debug, Clone)]
struct Session {
    id: u32,
    /// The source page's label and load, and the label of its window.
    source: String,
    page: String,
    window: String,
    show: u32,
    frame: ScreenRect,
    painted: bool,
}

/// The element being dragged in the outside window.
#[derive(Debug, Clone)]
struct DragView {
    id: u32,
    source: String,
    frame: DragFrame,
    /// The source page draws the element no longer: this window's may move.
    handed: bool,
    /// The screens as the drag began: the caption keeps to the one under the
    /// pointer.
    screens: Vec<ScreenRect>,
    cursor: ScreenPoint,
    /// Known once the page has drawn it.
    size: Option<DragViewSize>,
    action: Option<DragAction>,
    place: CaptionPlace,
    /// When the pointer was last heard to move: a look counts its time from
    /// there (ДП15).
    moved_at: Instant,
    /// The latest look told to the page, and the move it came of.
    look: (u32, Instant),
    /// From that move to the frame of each look, in the log at the drag's end.
    looks: Vec<Duration>,
    /// Let go: `tabs::element_window` says how it goes, and its picture is on
    /// the page until the page has drawn that, or another begins.
    held: bool,
}

/// The middle and the largest of `times`.
fn middle_and_largest(times: &[Duration]) -> Option<(Duration, Duration)> {
    let mut sorted = times.to_vec();
    sorted.sort_unstable();
    Some((*sorted.get(sorted.len() / 2)?, *sorted.last()?))
}

impl DragView {
    /// The caption's place for the pointer now; whether it is another one.
    fn place_caption(&mut self) -> bool {
        let Some(size) = self.size else { return false };
        let on = |screen: &&ScreenRect| {
            self.cursor.x >= screen.x
                && self.cursor.x < screen.x + screen.width
                && self.cursor.y >= screen.y
                && self.cursor.y < screen.y + screen.height
        };
        let Some(bound) = self.screens.iter().find(on).copied() else { return false };
        let place = caption_place(self.cursor, size, bound, self.place);
        let moved = place != self.place;
        self.place = place;
        moved
    }
}

#[derive(Debug)]
struct Book {
    clearness: Clearness,
    page_ready: bool,
    /// Each source page's load and the last showing it opened (МО34, МО37).
    loads: HashMap<String, (String, u32)>,
    session: Option<Session>,
    drag: Option<DragView>,
    last_session: u32,
    /// The app windows whose moves and resizes end a showing (ПН9).
    watched: HashSet<String>,
    watching_system: bool,
}

impl Book {
    fn ready(&self) -> bool {
        self.clearness == Clearness::Clear && self.page_ready
    }

    /// The source page `source` at its load `page`: a load anew forgets its
    /// count; whether it is a load anew.
    fn source_loaded(&mut self, source: &str, page: &str) -> bool {
        let anew = self.loads.get(source).is_none_or(|(load, _)| load != page);
        if anew {
            self.loads.insert(source.to_string(), (page.to_string(), 0));
        }
        anew
    }

    /// Whether `show` of `source` at `page` may open: later than any before.
    fn takes_show(&mut self, source: &str, page: &str, show: u32) -> bool {
        self.source_loaded(source, page);
        let Some(entry) = self.loads.get_mut(source) else { return false };
        if show <= entry.1 {
            return false;
        }
        entry.1 = show;
        true
    }

    fn session_of(&self, source: &str, page: &str, show: u32) -> Option<&Session> {
        self.session.as_ref().filter(|session| session.source == source && session.page == page && session.show == show)
    }
}

static BOOK: LazyLock<Mutex<Book>> = LazyLock::new(|| {
    Mutex::new(Book {
        clearness: Clearness::Unknown,
        page_ready: false,
        loads: HashMap::new(),
        session: None,
        drag: None,
        last_session: 0,
        watched: HashSet::new(),
        watching_system: false,
    })
});

fn book() -> MutexGuard<'static, Book> {
    // A panic while the lock was held leaves a book that is still whole:
    // every change to it is a single assignment.
    BOOK.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn status() -> OutsideWindowStatus {
    OutsideWindowStatus { ready: book().ready() }
}

/// Make the outside window unless it exists, and know the source page
/// `caller` at its load `page`; whether the window is ready. A showing the
/// former load left open closes.
pub fn prepare(app: &AppHandle, caller: &Webview, page: &str) -> OutsideWindowStatus {
    let source = caller.label().to_string();
    let orphan = {
        let mut book = book();
        let anew = book.source_loaded(&source, page);
        book.session.as_ref().filter(|session| anew && session.source == source).map(|session| session.id)
    };
    if let Some(session) = orphan {
        end(app, session, OutsideCloseReason::Source);
    }
    watch_window(app, &caller.window());
    if app.get_webview_window(OUTSIDE_LABEL).is_none() {
        make(app);
    }
    status()
}

/// Hear once, for the app's run, what of the system ends a showing (ПН9) and a
/// drag (ПК5), whether or not the outside window can be used (НО9).
fn watch_system(app: &AppHandle) {
    if std::mem::replace(&mut book().watching_system, true) {
        return;
    }
    let handle = app.clone();
    native::watch(move |change| {
        end_current(&handle, OutsideCloseReason::System);
        // Brightness is news of the screens too, and changes nothing here.
        let same_screens = book().drag.as_ref().is_some_and(|drag| drag.screens == native::screens());
        if change != SystemChange::Screens || !same_screens {
            element_window::stop(&handle);
        }
        match change {
            SystemChange::Hidden => {}
            SystemChange::Desktop => lose_element_drag(&handle, DragLoss::Desktop),
            SystemChange::Screens => lose_element_drag(&handle, DragLoss::Screens(native::screens())),
        }
    });
}

fn make(app: &AppHandle) {
    watch_system(app);
    let rest = geometry::PREVIEW_WIDTH_PX + 2.0 * SHADOW_FIELD_PX;
    // At rest in a corner of the main display, or of the check screen in the
    // native shell check (SPEC_SYSTEM_RELIABILITY.md, INV-05).
    let (rest_x, rest_y) = crate::commands::native_shell_smoke::rest_corner(
        crate::commands::native_shell_smoke::check_area(),
    );
    let built = WebviewWindowBuilder::new(app, OUTSIDE_LABEL, WebviewUrl::App(OUTSIDE_PAGE.into()))
        .title("")
        .decorations(false)
        .resizable(false)
        .shadow(false)
        .focused(false)
        // tao answers "no" to both key and main for it (НО2).
        .focusable(false)
        .visible(false)
        .skip_taskbar(true)
        .inner_size(rest, rest)
        .position(rest_x, rest_y)
        // The page keeps running though nothing on it is seen for long.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .build();
    let window = match built {
        Ok(window) => window,
        Err(error) => {
            log::warn!("outside window not made, previews stay in the app window: {error}");
            return;
        }
    };
    match native::dress_window(&window).and_then(|dressed| {
        if dressed.holds() {
            native::order_in_window(&window)
        } else {
            Err(format!("the window does not hold its flags: {}", dressed.describe()))
        }
    }) {
        Ok(()) => log::info!("outside window made, unseen until it is found clear"),
        Err(why) => {
            log::warn!("outside window not set up, previews stay in the app window: {why}");
            book().clearness = Clearness::NotClear;
            if let Err(error) = window.destroy() {
                log::warn!("outside window not taken away: {error}");
            }
        }
    }
}

/// End the showing the moves and changes of the app window `window` would
/// leave hanging (ПН9). Once per window.
fn watch_window(app: &AppHandle, window: &tauri::Window) {
    let label = window.label().to_string();
    if !book().watched.insert(label.clone()) {
        return;
    }
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            end_of_window(&handle, &label);
        }
        WindowEvent::Destroyed => {
            end_of_window(&handle, &label);
            book().watched.remove(&label);
        }
        _ => {}
    });
}

fn end_of_window(app: &AppHandle, window: &str) {
    let session = book().session.as_ref().filter(|session| session.window == window).map(|session| session.id);
    if let Some(session) = session {
        end(app, session, OutsideCloseReason::Window);
    }
}

fn end_current(app: &AppHandle, reason: OutsideCloseReason) {
    let session = book().session.as_ref().map(|session| session.id);
    if let Some(session) = session {
        end(app, session, reason);
    }
}

/// End `session` here: its page drops the window at once, its source hears
/// why, last.
fn end(app: &AppHandle, session: u32, reason: OutsideCloseReason) {
    let ended = {
        let mut book = book();
        if book.session.as_ref().is_none_or(|current| current.id != session) {
            return;
        }
        book.session.take()
    };
    let Some(ended) = ended else { return };
    emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::End { session, reason });
    emit_to_labels(app, [ended.source.clone()], TO_SOURCE_EVENT, OutsideSourceMessage::Closed { show: ended.show, reason });
}

/// The outside window's page reports.
pub fn page_report(app: &AppHandle, caller: &Webview, report: OutsidePageReport) {
    if caller.label() != OUTSIDE_LABEL {
        return;
    }
    match report {
        OutsidePageReport::Ready => {
            // Its page loaded anew draws nothing of what grew.
            element_window::stop(app);
            page_ready(app);
        }
        OutsidePageReport::DragGrowing { session, reveal } => element_window::growing(app, session, reveal),
        OutsidePageReport::DragGrown { session } => element_window::grown(app, session),
        OutsidePageReport::DragShown { session, size } => {
            let drawn = book().drag.as_mut().filter(|drag| drag.id == session).map(|drag| {
                drag.size = Some(size);
                drag.place_caption();
                drag.source.clone()
            });
            if let Some(source) = drawn {
                dragged_drawn_outside(app, &source);
            }
        }
        OutsidePageReport::DragLookShown { session, number } => {
            if let Some(drag) = book().drag.as_mut().filter(|drag| drag.id == session && drag.look.0 == number) {
                drag.looks.push(drag.look.1.elapsed());
            }
        }
        OutsidePageReport::FirstFrame { session } => {
            if let Some(current) = book().session.as_mut().filter(|current| current.id == session) {
                current.painted = true;
            }
        }
        OutsidePageReport::Preview { session, number, report } => {
            let target = {
                let mut book = book();
                let Some(current) = book.session.as_ref().filter(|current| current.id == session) else { return };
                let target = (current.source.clone(), current.show);
                // The window that was on screen closed: the showing is over.
                if matches!(report.event, Some(PreviewEvent::Closed)) {
                    book.session = None;
                }
                target
            };
            emit_to_labels(app, [target.0], TO_SOURCE_EVENT, OutsideSourceMessage::Preview { show: target.1, number, report });
        }
    }
}

fn page_ready(app: &AppHandle) {
    book().page_ready = true;
    if book().clearness != Clearness::Unknown {
        return;
    }
    let Some(window) = app.get_webview_window(OUTSIDE_LABEL) else { return };
    let shown = window.clone();
    native::check_window_clear(&window, move |found| {
        let clear = found.clear();
        book().clearness = if clear { Clearness::Clear } else { Clearness::NotClear };
        if clear {
            native::reveal_window(&shown);
            log::info!("outside window found clear: {}", found.describe());
        } else {
            log::warn!("outside window not clear, never shown, previews stay in the app window: {}", found.describe());
        }
    });
}

/// Open a showing of `caller`'s preview outside its app window: the frame
/// set for the whole showing and the page told where the window may stand
/// (ПН2, ПН8). A refusal leaves the preview to the app window (НО9).
///
/// # Errors
///
/// `OutsideRefusal`: why the preview stays in the app window.
pub fn open_preview(app: &AppHandle, caller: &Webview, request: PreviewOpenRequest) -> Result<(), OutsideRefusal> {
    let source = caller.label().to_string();
    if !book().ready() {
        return Err(OutsideRefusal::NotReady);
    }
    if !book().takes_show(&source, &request.page, request.show) {
        return Err(OutsideRefusal::Superseded);
    }
    let window = app.get_webview_window(OUTSIDE_LABEL).ok_or(OutsideRefusal::NotReady)?;
    let trigger = anchor_on_screen(caller, request.trigger).ok_or(OutsideRefusal::NoGeometry)?;
    let panel = anchor_on_screen(caller, request.panel).ok_or(OutsideRefusal::NoGeometry)?;
    let left = preview_column_left(panel.anchor, trigger.bound, request.side).ok_or(OutsideRefusal::NoRoom)?;
    let frame = preview_frame(left, trigger.bound);
    let earlier = book().session.as_ref().map(|session| session.id);
    if let Some(earlier) = earlier {
        end(app, earlier, OutsideCloseReason::Superseded);
    }
    element_window::stop(app);
    clear_drag(app);
    if let Err(why) = native::place_window(&window, frame, OutsideUse::Preview) {
        log::warn!("outside window: showing {} of {source} not placed, drawn in the app window: {why}", request.show);
        return Err(OutsideRefusal::NotPlaced);
    }
    let session = {
        let mut book = book();
        book.last_session += 1;
        let id = book.last_session;
        book.session = Some(Session {
            id,
            source: source.clone(),
            page: request.page.clone(),
            window: caller.window().label().to_string(),
            show: request.show,
            frame,
            painted: false,
        });
        id
    };
    let area = preview_page_area(frame, trigger.bound);
    emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::Preview { session, area, look: request.look });
    watch_first_frame(app, session);
    Ok(())
}

/// The one deadline (НО9): a showing with no first frame by then ends, and
/// the window counts as not ready until its page says it listens again.
fn watch_first_frame(app: &AppHandle, session: u32) {
    let handle = app.clone();
    let started = std::thread::Builder::new().name("outside-window-deadline".into()).spawn(move || {
        std::thread::sleep(PREVIEW_FIRST_FRAME_DEADLINE);
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let stalled = {
                let mut book = book();
                let stalled = book.session.as_ref().is_some_and(|current| current.id == session && !current.painted);
                if stalled {
                    book.page_ready = false;
                }
                stalled
            };
            if stalled {
                log::warn!(
                    "outside window: showing {session} drew nothing within {} ms, drawn in the app window until the page listens again",
                    PREVIEW_FIRST_FRAME_DEADLINE.as_millis()
                );
                end(&inner, session, OutsideCloseReason::Unresponsive);
            }
        });
    });
    if let Err(error) = started {
        log::warn!("outside window: no watch over the showing's first frame: {error}");
    }
}

/// A step of `caller`'s showing: to the outside window's page, its trigger
/// moved onto that page.
pub fn preview_step(app: &AppHandle, caller: &Webview, request: PreviewStepRequest) {
    let source = caller.label().to_string();
    let (session, frame) = {
        let book = book();
        let Some(current) = book.session_of(&source, &request.page, request.show) else { return };
        (current.id, current.frame)
    };
    let onto_page = |trigger: ScreenRect| anchor_on_screen(caller, trigger).map(|placed| on_page(placed.anchor, frame));
    let step = match request.step {
        PreviewStep::Offer { key, trigger, content } => {
            let Some(trigger) = onto_page(trigger) else { return };
            PreviewStep::Offer { key, trigger, content }
        }
        PreviewStep::BringBack { key, trigger } => {
            let Some(trigger) = onto_page(trigger) else { return };
            PreviewStep::BringBack { key, trigger }
        }
        other => other,
    };
    emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::PreviewStep { session, number: request.number, step });
}

/// Draw the element the tab page `source` drags in the outside window at the
/// pointer `cursor`, as the page lifted it (ПК1). Whether the window took it:
/// if not, the page draws its own to the end (НО9).
pub fn begin_drag(app: &AppHandle, source: &str, stack: ElementStack, cursor: ScreenPoint) -> bool {
    if !book().ready() {
        return false;
    }
    let Some(window) = app.get_webview_window(OUTSIDE_LABEL) else { return false };
    let screens = native::screens();
    let Some(tallest) = screens.iter().map(|screen| screen.height).reduce(f64::max) else { return false };
    // A drag closes the preview at once (С7.8).
    end_current(app, OutsideCloseReason::Superseded);
    end_drag(app);
    let frame = DragFrame::new(stack.width, stack.grab, stack.slack, tallest);
    if let Err(why) = native::place_window(&window, frame.at(cursor), OutsideUse::Drag) {
        log::warn!("outside window: the dragged element of {source} not placed, drawn in its page: {why}");
        return false;
    }
    let session = {
        let mut book = book();
        book.last_session += 1;
        let id = book.last_session;
        book.drag = Some(DragView {
            id,
            source: source.to_string(),
            frame,
            handed: false,
            screens,
            cursor,
            size: None,
            action: None,
            place: CaptionPlace::default(),
            moved_at: Instant::now(),
            look: (0, Instant::now()),
            looks: Vec::new(),
            held: false,
        });
        id
    };
    emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::Drag { session, tip: frame.tip, stack });
    true
}

/// The page `source` stopped drawing its dragged element: from here it moves on
/// this window's page, from the pose it was lifted in (ПК2).
pub fn drag_handed(app: &AppHandle, source: &str) {
    let handed = book()
        .drag
        .as_mut()
        .filter(|drag| drag.source == source)
        .is_some_and(|drag| !std::mem::replace(&mut drag.handed, true));
    if handed {
        tell_drag_look(app);
    }
}

/// The dragged element follows the pointer, in the handler of its move (ПК3).
/// Its caption stays where it stands by it but at the edges of the screen
/// (SPEC_DRAG_ACTIONS.md, ДП9).
pub fn move_drag(app: &AppHandle, cursor: ScreenPoint) {
    let Some((frame, moved)) = book().drag.as_mut().map(|drag| {
        drag.cursor = cursor;
        drag.moved_at = Instant::now();
        (drag.frame, drag.place_caption())
    }) else {
        return;
    };
    if let Some(window) = app.get_webview_window(OUTSIDE_LABEL) {
        native::move_window(&window, frame.origin(cursor), frame.height);
    }
    if moved {
        tell_drag_look(app);
    }
}

/// What letting the dragged element go now would do (SPEC_DRAG_ACTIONS.md, ДП12).
pub fn set_drag_action(app: &AppHandle, action: Option<DragAction>) {
    let changed = book().drag.as_mut().is_some_and(|drag| std::mem::replace(&mut drag.action, action) != action);
    if changed {
        tell_drag_look(app);
    }
}

/// The page hears the action and the caption's place once it alone draws the
/// element: `drag_handed` tells what they are by then.
fn tell_drag_look(app: &AppHandle) {
    let look = book().drag.as_mut().filter(|drag| drag.handed).map(|drag| {
        drag.look = (drag.look.0 + 1, drag.moved_at);
        OutsidePageMessage::DragLook { session: drag.id, number: drag.look.0, action: drag.action, place: drag.place }
    });
    if let Some(look) = look {
        emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, look);
    }
}

/// The element was let go and stays where it is until where it goes is known
/// (`tabs::element_window`); the drag's number, none with nothing drawn here.
pub fn hold_drag() -> Option<u32> {
    book().drag.as_mut().map(|drag| {
        drag.held = true;
        drag.id
    })
}

/// The held element goes into the place `into` of the screen, or fades where it
/// is (ДП22): the page draws it to the end, over whatever is under it.
pub fn land_drag(app: &AppHandle, into: Option<ScreenRect>) {
    let Some(session) = book().drag.as_ref().map(|drag| drag.id) else { return };
    let frame = app.get_webview_window(OUTSIDE_LABEL).and_then(|window| native::frame_of(&window));
    let into = into.zip(frame).map(|(into, frame)| on_page(into, frame));
    emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::DragLand { session, into });
}

/// The held element grows into the window at `to`. Whether it can: this
/// window, which moves no more, covers all of it.
pub fn grow_drag(app: &AppHandle, to: WindowFrame) -> bool {
    let Some(session) = book().drag.as_ref().map(|drag| drag.id) else { return false };
    let frame = app.get_webview_window(OUTSIDE_LABEL).and_then(|window| native::frame_of(&window));
    let Some(frame) = frame else { return false };
    let to = on_page(ScreenRect { x: to.x, y: to.y, width: to.width, height: to.height }, frame);
    if to.x < 0.0 || to.y < 0.0 || to.x + to.width > frame.width || to.y + to.height > frame.height {
        return false;
    }
    emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::DragOpen { session, to });
    true
}

/// `window` comes through over the grown picture, which stands under it from
/// here on.
pub fn reveal_over_drag(app: &AppHandle, window: &tauri::Window) {
    let Some(session) = book().drag.as_ref().map(|drag| drag.id) else { return };
    if let Some(outside) = app.get_webview_window(OUTSIDE_LABEL) {
        native::stand_under(&outside, window);
    }
    emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::DragReveal { session });
}

/// No window came of the held element: it fades where it is.
pub fn fade_drag(app: &AppHandle) {
    let Some(session) = book().drag.as_ref().map(|drag| drag.id) else { return };
    emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::DragFade { session });
}

/// The drag is over: the dragged element goes in this frame, unless it was let
/// go and has its own way out.
pub fn end_drag(app: &AppHandle) {
    if book().drag.as_ref().is_some_and(|drag| !drag.held) {
        clear_drag(app);
    }
}

/// The dragged element, held or on its way out, goes in this frame.
pub fn clear_drag(app: &AppHandle) {
    let ended = book().drag.take();
    if let Some(ended) = ended {
        emit_to_labels(app, [OUTSIDE_LABEL], TO_PAGE_EVENT, OutsidePageMessage::DragEnd { session: ended.id });
        if let Some((middle, largest)) = middle_and_largest(&ended.looks) {
            log::info!(
                "outside window: drag {}: {} looks, from the pointer's move to the frame {:.1} ms in the middle, {:.1} ms at most",
                ended.id,
                ended.looks.len(),
                middle.as_secs_f64() * 1000.0,
                largest.as_secs_f64() * 1000.0
            );
        }
    }
}

/// The outside window's number in the window server: the search for the
/// window under a dragged element looks under it (ПК4).
pub fn window_number(app: &AppHandle) -> Option<isize> {
    native::number_of(&app.get_webview_window(OUTSIDE_LABEL)?)
}

#[cfg(test)]
mod tests {
    use super::{Book, Clearness};
    use std::collections::{HashMap, HashSet};

    fn book() -> Book {
        Book {
            clearness: Clearness::Clear,
            page_ready: true,
            loads: HashMap::new(),
            session: None,
            drag: None,
            last_session: 0,
            watched: HashSet::new(),
            watching_system: false,
        }
    }

    #[test]
    fn is_ready_only_found_clear_with_its_page_listening() {
        let mut book = book();
        assert!(book.ready());
        book.page_ready = false;
        assert!(!book.ready());
        book.page_ready = true;
        book.clearness = Clearness::Unknown;
        assert!(!book.ready());
    }

    #[test]
    fn takes_each_pages_showings_in_their_order_and_a_reloaded_page_from_one() {
        let mut book = book();
        assert!(book.takes_show("tab-1", "load-a", 1));
        assert!(book.takes_show("tab-1", "load-a", 3));
        assert!(!book.takes_show("tab-1", "load-a", 2));
        assert!(!book.takes_show("tab-1", "load-a", 3));
        // Another page counts on its own.
        assert!(book.takes_show("tab-2", "load-c", 1));
        // The page loaded anew counts from one again.
        assert!(book.takes_show("tab-1", "load-b", 1));
    }
}
