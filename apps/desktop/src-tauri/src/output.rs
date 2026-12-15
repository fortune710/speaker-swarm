//! Tauri commands for playing the host's captured system audio to several outputs
//! (Bluetooth speakers) at once, each with its own delay.
//!
//! The capture pipeline hands every frame to [`tap`], which feeds the engine in-process
//! (no IPC). The engine does all timing; this file only holds state and talks to the UI.

use serde::Serialize;
use serde_json::json;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;
use swarm_capture::packetizer::Frame;
use swarm_output::cpal_backend::CpalApi;
use swarm_output::engine::{Engine, Event, OutputApi};
use tauri::{AppHandle, Emitter, Manager, State};

const RATE: u32 = swarm_capture::SAMPLE_RATE;
const CHANNELS: usize = swarm_capture::CHANNELS;
/// Matches the live-stream default (ADR 0003): every device plays 250 ms after capture.
const DEFAULT_PLAYOUT_MS: f64 = 250.0;

#[derive(Default)]
pub struct OutputState(Mutex<Option<Engine<CpalApi>>>);

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EndpointDto {
    id: String,
    name: String,
    /// How the OS says it is connected: bluetooth, builtin, usb, hdmi, virtual, other, unknown.
    transport: &'static str,
    bluetooth: bool,
    is_default: bool,
}

fn to_dto(e: swarm_output::engine::Endpoint) -> EndpointDto {
    EndpointDto {
        id: e.id,
        name: e.name,
        transport: e.transport.as_str(),
        bluetooth: e.bluetooth,
        is_default: e.is_default,
    }
}

fn event_payload(e: &Event) -> (&'static str, serde_json::Value) {
    match e {
        Event::EndpointLost(id) => ("lost", json!({ "id": id })),
        Event::EndpointBack(id) => ("back", json!({ "id": id })),
        Event::EndpointFailed { id, reason } => ("failed", json!({ "id": id, "reason": reason })),
    }
}

/// Called by capture for every frame. A no-op unless outputs are started.
pub fn tap(app: &AppHandle, f: &Frame, offset_ms: f64) {
    let Some(state) = app.try_state::<OutputState>() else {
        return;
    };
    let mut guard = state.0.lock().unwrap();
    if let Some(engine) = guard.as_mut() {
        let now = swarm_capture::now_ms() + offset_ms;
        engine.feed(f.capture_host_ms + offset_ms, now, &f.samples);
    }
}

#[tauri::command]
pub fn output_list_endpoints() -> Vec<EndpointDto> {
    CpalApi::new().list().into_iter().map(to_dto).collect()
}

/// Open one stream per endpoint. All or nothing. Replaces any earlier session.
#[tauri::command]
pub fn output_start(
    state: State<'_, OutputState>,
    ids: Vec<String>,
    playout_delay_ms: Option<f64>,
) -> Result<(), String> {
    let delay = playout_delay_ms.unwrap_or(DEFAULT_PLAYOUT_MS);
    if !delay.is_finite() || delay <= 0.0 {
        return Err("playout_delay_ms must be a positive number".into());
    }
    let mut guard = state.0.lock().unwrap();
    *guard = None; // closes the previous streams first
    let mut engine = Engine::new(CpalApi::new(), RATE, CHANNELS, delay);
    engine.start(&ids).map_err(|e| e.to_string())?;
    *guard = Some(engine);
    Ok(())
}

#[tauri::command]
pub fn output_stop(state: State<'_, OutputState>) {
    clear(&state);
}

/// Drop the engine, which closes every stream. Returns whether one was running. Safe to
/// call twice, and safe if a panic poisoned the lock (the app is quitting either way).
fn clear(state: &OutputState) -> bool {
    state
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
        .is_some()
}

/// Close every output stream. Called when the app quits so no speaker keeps a stream open
/// (and no output thread is left running) after the window is gone.
pub fn stop_all(app: &AppHandle) {
    if let Some(state) = app.try_state::<OutputState>() {
        clear(&state);
    }
}

/// How late this speaker sounds on its own, in ms (from calibration or a manual nudge).
#[tauri::command]
pub fn output_set_offset(
    state: State<'_, OutputState>,
    id: String,
    offset_ms: f64,
) -> Result<(), String> {
    if !offset_ms.is_finite() {
        return Err("offset_ms must be a finite number".into());
    }
    match state.0.lock().unwrap().as_mut() {
        Some(e) => e.set_offset_ms(&id, offset_ms).map_err(|e| e.to_string()),
        None => Err("outputs are not started".into()),
    }
}

/// Watch for speakers that appear, vanish or fail, and tell the UI.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let Some(state) = app.try_state::<OutputState>() else {
            continue;
        };
        let events = match state.0.lock().unwrap().as_mut() {
            Some(e) => e.poll(),
            None => continue,
        };
        for ev in &events {
            let (kind, mut body) = event_payload(ev);
            body["kind"] = json!(kind);
            let _ = app.emit("output://endpoint", body);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running() -> OutputState {
        let state = OutputState::default();
        *state.0.lock().unwrap() = Some(Engine::new(CpalApi::new(), RATE, CHANNELS, 250.0));
        state
    }

    #[test]
    fn stopping_all_outputs_removes_the_engine_and_is_idempotent() {
        let state = running();
        assert!(state.0.lock().unwrap().is_some());
        assert!(clear(&state), "an engine was running");
        assert!(state.0.lock().unwrap().is_none());
        assert!(!clear(&state), "second stop is a no-op");
        assert!(state.0.lock().unwrap().is_none());
    }

    #[test]
    fn stopping_with_nothing_started_is_fine() {
        assert!(!clear(&OutputState::default()));
    }

    #[test]
    fn stopping_still_works_after_a_panic_poisoned_the_lock() {
        let state = std::sync::Arc::new(running());
        let s2 = state.clone();
        let _ = std::thread::spawn(move || {
            let _g = s2.0.lock().unwrap();
            panic!("poison");
        })
        .join();
        assert!(state.0.is_poisoned());
        assert!(clear(&state));
    }

    #[test]
    fn endpoints_report_their_transport_to_the_ui() {
        let dto = to_dto(swarm_output::engine::Endpoint {
            id: "x".into(),
            name: "x".into(),
            transport: swarm_output::transport::Transport::Usb,
            bluetooth: false,
            is_default: false,
        });
        assert_eq!(dto.transport, "usb");
        assert!(!dto.bluetooth);
    }

    #[test]
    fn events_become_flat_ui_payloads() {
        let (k, v) = event_payload(&Event::EndpointLost("a".into()));
        assert_eq!((k, v["id"].as_str()), ("lost", Some("a")));
        let (k, v) = event_payload(&Event::EndpointFailed {
            id: "b".into(),
            reason: "gone".into(),
        });
        assert_eq!((k, v["reason"].as_str()), ("failed", Some("gone")));
    }
}
