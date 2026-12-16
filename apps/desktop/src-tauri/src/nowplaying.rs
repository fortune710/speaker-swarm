//! What the operating system is playing, for the host page footer.
//!
//! Polling runs only while the page asks for it (`nowplaying_set_active`): reading
//! macOS players makes the OS ask for Automation permission, which should not happen
//! at app launch. Besides reading, the footer buttons can send play/pause, next and previous.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use swarm_nowplaying::platform::platform_api;
use swarm_nowplaying::tracker::Tracker;
use swarm_nowplaying::{Control, NowPlaying, NowPlayingApi};
use tauri::{AppHandle, Emitter, Manager, State};

pub struct NowPlayingState {
    tracker: Mutex<Option<Tracker<Box<dyn NowPlayingApi>>>>,
    active: AtomicBool,
}

impl NowPlayingState {
    pub fn new() -> Self {
        Self {
            tracker: Mutex::new(platform_api().map(Tracker::new)),
            active: AtomicBool::new(false),
        }
    }
}

/// The last known track, so a page that opens mid-song shows it at once.
#[tauri::command]
pub fn nowplaying_get(state: State<'_, NowPlayingState>) -> Option<NowPlaying> {
    let guard = state.tracker.lock().unwrap();
    guard.as_ref().and_then(|t| t.latest().cloned())
}

/// Start or stop reading the OS. Stopping clears nothing the page already shows.
#[tauri::command]
pub fn nowplaying_set_active(state: State<'_, NowPlayingState>, active: bool) {
    state.active.store(active, Ordering::SeqCst);
}

/// A footer button press for the app that is playing (play/pause, next, previous).
/// Returns whether a player took it; the changed state is pushed to the page straight away.
#[tauri::command]
pub fn nowplaying_control(
    app: AppHandle,
    state: State<'_, NowPlayingState>,
    control: Control,
) -> bool {
    let (ok, change) = match state.tracker.lock().unwrap().as_mut() {
        Some(t) => t.control(control),
        None => return false,
    };
    if let Some(now) = change {
        let _ = app.emit("nowplaying://changed", now);
    }
    ok
}

/// Poll while active and tell the UI only when the track or play state changes.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        let Some(state) = app.try_state::<NowPlayingState>() else {
            continue;
        };
        if !state.active.load(Ordering::SeqCst) {
            continue;
        }
        let change = match state.tracker.lock().unwrap().as_mut() {
            Some(t) => t.poll(),
            None => continue,
        };
        if let Some(now) = change {
            let _ = app.emit("nowplaying://changed", now);
        }
    });
}
