//! An element let go stays where the hand left it, in the outside window,
//! until whoever takes it says where it goes (SPEC_DRAG_ACTIONS.md, ДП25):
//! into a place of a page or a bar, or nowhere, and the outside window's page
//! draws that way out by itself. Where a new window takes it, it becomes that
//! window (ДП17 to ДП21): the page grows it to the frame of the new window;
//! the window itself is made meanwhile, unseen, and comes through over the
//! grown picture once both have ended. Any other end is one: the window is
//! seen at once and the picture goes.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::native;
use crate::domain::windows::{SavedWindow, TabId, WindowFrame, WindowId};
use crate::menu_panel::geometry::ScreenRect;
use crate::outside_window::{self, RevealMotion};

/// How long whoever took the element has to say where it goes, and the
/// outside window's page to begin the growth: a tenth of a second still reads
/// as an answer at once.
const ANSWER_WAIT: Duration = Duration::from_millis(100);
/// How long after the drop the window is seen with what it has drawn.
const WINDOW_WAIT: Duration = Duration::from_millis(1000);

/// The window an element grows into, not made yet.
#[derive(Debug, Clone, PartialEq)]
struct Opening {
    /// The window the drag began in: its tabs' home if this one is not made.
    from: WindowId,
    window: SavedWindow,
}

#[derive(Debug, PartialEq)]
enum Stage {
    /// Let go: whoever took it has yet to say where it goes.
    Held,
    /// The outside window's page was told to grow it.
    Growing(Opening),
    /// It grows, or has grown, and the window is made, unseen.
    Waiting { window: WindowId, tab: TabId, reveal: RevealMotion, grown: bool, painted: bool },
    /// The window comes through over the picture.
    Revealing { window: WindowId },
}

/// What a wait was for: one that ran out after its stage says nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Wait {
    Answer,
    Growth,
    Window,
    /// AppKit runs no animation on a screen that went dark (26.12.2026).
    Reveal,
}

#[derive(Debug, PartialEq)]
enum Event {
    Opens(Opening),
    /// It goes into this place of the screen, or fades where it is.
    Lands(Option<ScreenRect>),
    Growing(RevealMotion),
    NotMade,
    Grown,
    Painted(TabId),
    RanOut(Wait),
    Revealed,
    /// Another drag, another desktop, other screens, the page anew.
    Stopped,
    Closed(WindowId),
}

#[derive(Debug, PartialEq)]
enum Act {
    Nothing,
    /// The page takes the element into this place, or fades it where it is.
    Land(Option<ScreenRect>),
    /// The page grows the element to this frame.
    Grow(WindowFrame),
    /// The window is made unseen.
    Make(Opening),
    /// The window is made to be seen, and the picture goes.
    Open(Opening),
    Reveal(WindowId, RevealMotion),
    /// The window is seen at once, and the picture goes.
    Show(WindowId),
    /// No window: the picture fades where it is.
    Fade,
    /// The picture goes.
    Clear,
}

impl Stage {
    /// The stage after `event`, none once it is over, and what is done.
    fn step(self, event: Event) -> (Option<Stage>, Act) {
        match (self, event) {
            (Stage::Held, Event::Opens(opening)) => {
                let frame = opening.window.frame;
                (Some(Stage::Growing(opening)), Act::Grow(frame))
            }
            (Stage::Held, Event::Lands(into)) => (None, Act::Land(into)),
            (Stage::Held, Event::RanOut(Wait::Answer)) => (None, Act::Land(None)),
            (Stage::Held, Event::Stopped) => (None, Act::Clear),
            (Stage::Growing(opening), Event::Growing(reveal)) => {
                let (window, tab) = (opening.window.id.clone(), opening.window.active_tab.clone());
                (Some(Stage::Waiting { window, tab, reveal, grown: false, painted: false }), Act::Make(opening))
            }
            (Stage::Growing(opening), Event::RanOut(Wait::Growth) | Event::Stopped) => (None, Act::Open(opening)),
            (Stage::Waiting { .. }, Event::NotMade) => (None, Act::Fade),
            (Stage::Waiting { window, tab, reveal, painted, .. }, Event::Grown) => {
                Stage::Waiting { window, tab, reveal, grown: true, painted }.when_ready()
            }
            (Stage::Waiting { window, tab, reveal, grown, .. }, Event::Painted(drawn)) if drawn == tab => {
                Stage::Waiting { window, tab, reveal, grown, painted: true }.when_ready()
            }
            (Stage::Waiting { window, reveal, .. }, Event::RanOut(Wait::Window)) => {
                (Some(Stage::Revealing { window: window.clone() }), Act::Reveal(window, reveal))
            }
            (Stage::Waiting { window, .. } | Stage::Revealing { window }, Event::Stopped)
            | (Stage::Revealing { window }, Event::RanOut(Wait::Reveal)) => (None, Act::Show(window)),
            (Stage::Waiting { window, .. } | Stage::Revealing { window }, Event::Closed(closed)) if closed == window => {
                (None, Act::Clear)
            }
            (Stage::Revealing { .. }, Event::Revealed) => (None, Act::Clear),
            (stage, _) => (Some(stage), Act::Nothing),
        }
    }

    /// Grown and drawn, the window comes through.
    fn when_ready(self) -> (Option<Stage>, Act) {
        match self {
            Stage::Waiting { window, reveal, grown: true, painted: true, .. } => {
                (Some(Stage::Revealing { window: window.clone() }), Act::Reveal(window, reveal))
            }
            stage => (Some(stage), Act::Nothing),
        }
    }
}

/// The stage of the element let go in the drag of this number of the outside
/// window: a late word of another drag changes nothing.
static GROWTH: Mutex<Option<(u32, Stage)>> = Mutex::new(None);

fn growth() -> MutexGuard<'static, Option<(u32, Stage)>> {
    GROWTH.lock().unwrap_or_else(PoisonError::into_inner)
}

/// `event` of the drag `session`, of whichever is on for none.
fn hear(app: &AppHandle, session: Option<u32>, event: Event) {
    let mut next = Some(event);
    while let Some(event) = next.take() {
        let (id, act) = {
            let mut growth = growth();
            let Some((id, stage)) = growth.take_if(|(id, _)| session.is_none_or(|session| session == *id)) else { return };
            if stage == Stage::Held && event == Event::RanOut(Wait::Answer) {
                log::warn!("dragged element: no place named within {} ms of the release, it fades where it is", ANSWER_WAIT.as_millis());
            }
            let (stage, act) = stage.step(event);
            *growth = stage.map(|stage| (id, stage));
            (id, act)
        };
        next = perform(app, id, act);
    }
}

/// Do `act`; what came of it at once.
fn perform(app: &AppHandle, session: u32, act: Act) -> Option<Event> {
    match act {
        Act::Nothing => {}
        Act::Land(into) => outside_window::land_drag(app, into),
        Act::Grow(frame) => {
            if !outside_window::grow_drag(app, frame) {
                return Some(Event::Stopped);
            }
            wait(app, session, Wait::Growth, ANSWER_WAIT);
        }
        Act::Make(opening) => {
            if !super::open_window(app, &opening.from, &opening.window, false) {
                return Some(Event::NotMade);
            }
        }
        Act::Open(opening) => {
            super::open_window(app, &opening.from, &opening.window, true);
            outside_window::clear_drag(app);
        }
        Act::Reveal(window, reveal) => {
            let Some(window) = app.get_window(&window.label()) else { return Some(Event::Stopped) };
            outside_window::reveal_over_drag(app, &window);
            let handle = app.clone();
            native::fade_in_window(&window, reveal, move || hear(&handle, Some(session), Event::Revealed));
            wait(app, session, Wait::Reveal, WINDOW_WAIT);
        }
        Act::Show(window) => {
            if let Some(window) = app.get_window(&window.label()) {
                native::set_window_alpha(&window, 1.0);
            }
            outside_window::clear_drag(app);
        }
        Act::Fade => outside_window::fade_drag(app),
        Act::Clear => outside_window::clear_drag(app),
    }
    None
}

fn wait(app: &AppHandle, session: u32, what: Wait, time: Duration) {
    let handle = app.clone();
    let started = std::thread::Builder::new().name("element-window".into()).spawn(move || {
        std::thread::sleep(time);
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || hear(&inner, Some(session), Event::RanOut(what)));
    });
    if let Err(error) = started {
        log::warn!("element window: no watch over the growth, the window is seen at once: {error}");
        stop(app);
    }
}

/// The element in the outside window was let go: it stays there until where it
/// goes is known.
pub fn hold(app: &AppHandle) {
    let Some(session) = outside_window::hold_drag() else { return };
    *growth() = Some((session, Stage::Held));
    wait(app, session, Wait::Answer, ANSWER_WAIT);
    wait(app, session, Wait::Window, WINDOW_WAIT);
}

/// The element held goes into the place `into` of the screen, or fades where it
/// is (ДП22). Named too late, the place changes nothing.
pub fn lands(app: &AppHandle, into: Option<ScreenRect>) {
    hear(app, None, Event::Lands(into));
}

/// Open `window` for the elements of a drag that began in `from`: grown into
/// by the element held, at once with none.
pub fn open(app: &AppHandle, from: WindowId, window: SavedWindow) {
    let held = matches!(*growth(), Some((_, Stage::Held)));
    if held {
        hear(app, None, Event::Opens(Opening { from, window }));
    } else {
        super::open_window(app, &from, &window, true);
    }
}

/// The outside window's page grows the element of the drag `session`; the
/// window then comes through by `reveal`.
pub fn growing(app: &AppHandle, session: u32, reveal: RevealMotion) {
    hear(app, Some(session), Event::Growing(reveal));
}

/// The element of the drag `session` has grown to the window's frame.
pub fn grown(app: &AppHandle, session: u32) {
    hear(app, Some(session), Event::Grown);
}

/// The tab page `label` drew the element it started with, or cannot.
pub fn element_painted(app: &AppHandle, label: &str) {
    if let Some(tab) = TabId::from_label(label) {
        hear(app, None, Event::Painted(tab));
    }
}

/// The window `window` closes.
pub fn window_closed(app: &AppHandle, window: &WindowId) {
    hear(app, None, Event::Closed(window.clone()));
}

/// What is under way ends now: the window is seen, the picture goes.
pub fn stop(app: &AppHandle) {
    hear(app, None, Event::Stopped);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::windows::SidebarLayout;

    const REVEAL: RevealMotion = RevealMotion { ms: 200.0, curve: [0.2, 0.0, 0.0, 1.0] };

    fn opening() -> Opening {
        let window = SavedWindow {
            id: WindowId("new".into()),
            frame: WindowFrame { x: 10.0, y: 20.0, width: 390.0, height: 640.0 },
            fullscreen: false,
            tabs: Vec::new(),
            active_tab: TabId("first".into()),
            sidebar: SidebarLayout { width_px: 288, collapsed: true },
        };
        Opening { from: WindowId("from".into()), window }
    }

    fn made() -> WindowId {
        opening().window.id
    }

    /// What is done at each of `events` from the release on, and whether it
    /// is over after them.
    fn run(events: Vec<Event>) -> (Vec<Act>, bool) {
        let mut stage = Some(Stage::Held);
        let mut acts = Vec::new();
        for event in events {
            let Some(now) = stage.take() else { break };
            let (next, act) = now.step(event);
            stage = next;
            if act != Act::Nothing {
                acts.push(act);
            }
        }
        (acts, stage.is_none())
    }

    #[test]
    fn grows_the_element_and_lets_the_window_through_once_both_are_ready() {
        let frame = opening().window.frame;
        let first = || Event::Painted(TabId("first".into()));
        for ready in [vec![Event::Grown, first()], vec![first(), Event::Grown]] {
            let events = [vec![Event::Opens(opening()), Event::Growing(REVEAL)], ready, vec![Event::Revealed]];
            let acts = vec![Act::Grow(frame), Act::Make(opening()), Act::Reveal(made(), REVEAL), Act::Clear];
            assert_eq!(run(events.into_iter().flatten().collect()), (acts, true));
        }
        // One of the two, or another tab's element, is not enough; the time is.
        let waits = vec![
            Event::Opens(opening()),
            Event::Growing(REVEAL),
            Event::RanOut(Wait::Growth),
            Event::Painted(TabId("other".into())),
            Event::Grown,
        ];
        assert_eq!(run(waits), (vec![Act::Grow(frame), Act::Make(opening())], false));
        let late = vec![Event::Opens(opening()), Event::Growing(REVEAL), Event::RanOut(Wait::Window)];
        assert_eq!(run(late).0.last(), Some(&Act::Reveal(made(), REVEAL)));
    }

    /// ДП25: the place named in time takes the element; with none, or named too
    /// late, it fades where it is. Another drag takes it away at once.
    #[test]
    fn goes_where_whoever_took_it_says() {
        let row = ScreenRect { x: 10.0, y: 300.0, width: 288.0, height: 40.0 };
        assert_eq!(run(vec![Event::Lands(Some(row))]), (vec![Act::Land(Some(row))], true));
        assert_eq!(run(vec![Event::Lands(None)]), (vec![Act::Land(None)], true));
        assert_eq!(run(vec![Event::RanOut(Wait::Answer), Event::Lands(Some(row))]), (vec![Act::Land(None)], true));
        assert_eq!(run(vec![Event::Stopped, Event::Lands(Some(row))]), (vec![Act::Clear], true));
        // One that becomes a window goes nowhere else.
        let (acts, over) = run(vec![Event::Opens(opening()), Event::Lands(Some(row))]);
        assert_eq!((acts.len(), over), (1, false));
    }

    /// Whatever cuts it short, the window is made and seen, and the picture
    /// goes.
    #[test]
    fn never_leaves_the_window_unseen() {
        for end in [Event::RanOut(Wait::Growth), Event::Stopped] {
            let (acts, over) = run(vec![Event::Opens(opening()), Event::RanOut(Wait::Answer), end]);
            assert_eq!((acts.last(), over), (Some(&Act::Open(opening())), true));
        }
        let on_the_way = |last: Event, revealing: bool| {
            let mut events = vec![Event::Opens(opening()), Event::Growing(REVEAL)];
            if revealing {
                events.push(Event::RanOut(Wait::Window));
            }
            events.push(last);
            let (mut acts, over) = run(events);
            (acts.pop(), over)
        };
        for revealing in [false, true] {
            assert_eq!(on_the_way(Event::Stopped, revealing), (Some(Act::Show(made())), true));
            assert_eq!(on_the_way(Event::Closed(made()), revealing), (Some(Act::Clear), true));
            assert!(!on_the_way(Event::Closed(WindowId("from".into())), revealing).1);
        }
        assert_eq!(on_the_way(Event::RanOut(Wait::Reveal), true), (Some(Act::Show(made())), true));
        assert_eq!(on_the_way(Event::NotMade, false), (Some(Act::Fade), true));
    }
}
