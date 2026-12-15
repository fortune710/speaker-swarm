//! Tauri commands for playing the host's captured system audio to several outputs
//! (Bluetooth speakers) at once, each with its own delay.
//!
//! The capture pipeline hands every frame to [`tap`], which feeds the engine in-process
//! (no IPC). The engine does all timing; this file only holds state and talks to the UI.

use serde::Serialize;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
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
pub struct OutputState {
    engine: Mutex<Option<Engine<CpalApi>>>,
    /// Room clock minus the local clock, as last given by capture (f64 bits). Chirps and idle
    /// ticks use the same time base as the captured frames.
    offset_bits: AtomicU64,
    /// The source system-audio capture is reading, as capture last reported it.
    capture_source: Mutex<Option<String>>,
}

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

/// Remember what capture is reading, so playing to that same device is refused.
pub fn note_capture_source(app: &AppHandle, source: Option<String>) {
    if let Some(state) = app.try_state::<OutputState>() {
        *state
            .capture_source
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = source;
    }
}

/// Playing to the device capture is recording would feed our own output back into the room.
/// Returns the offending id. Only an exact match can be told apart here; on Windows the capture
/// excludes this app's own audio where the OS supports it, which is the main protection.
fn overlaps_capture(source: Option<&str>, ids: &[String]) -> Option<String> {
    let source = source?;
    ids.iter().find(|id| id.as_str() == source).cloned()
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
    state
        .offset_bits
        .store(offset_ms.to_bits(), Ordering::Relaxed);
    let mut guard = state.engine.lock().unwrap();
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
///
/// Opening devices can be slow, so it happens outside the engine lock: capture needs that lock
/// for every frame and must not wait on a Bluetooth stack.
#[tauri::command]
pub fn output_start(
    state: State<'_, OutputState>,
    ids: Vec<String>,
    playout_delay_ms: Option<f64>,
) -> Result<(), String> {
    let delay = playout_delay_ms.unwrap_or(DEFAULT_PLAYOUT_MS);
    Engine::<CpalApi>::validate_playout(delay).map_err(|e| e.to_string())?;
    let source = state
        .capture_source
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    if let Some(id) = overlaps_capture(source.as_deref(), &ids) {
        return Err(format!(
            "{id} is the device the room is capturing; playing to it would loop the sound back. Pick a different speaker or capture another source."
        ));
    }
    // Close the previous session first (outside the lock), then open the new one.
    let old = state.engine.lock().unwrap().take();
    drop(old);
    let mut engine = Engine::new(CpalApi::new(), RATE, CHANNELS, delay);
    engine.start(&ids).map_err(|e| e.to_string())?;
    *state.engine.lock().unwrap() = Some(engine);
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
        .engine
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
    match state.engine.lock().unwrap().as_mut() {
        Some(e) => e.set_offset_ms(&id, offset_ms).map_err(|e| e.to_string()),
        None => Err("outputs are not started".into()),
    }
}

/// Gains must be real numbers from 0 (silent) to 1 (full).
pub fn validate_mix(gain: f64, low: Option<f64>, high: Option<f64>) -> Result<(), String> {
    for (name, v) in [("gain", Some(gain)), ("low", low), ("high", high)] {
        if let Some(v) = v {
            if !v.is_finite() || !(0.0..=1.0).contains(&v) {
                return Err(format!("{name} must be a number from 0 to 1"));
            }
        }
    }
    Ok(())
}

/// How loud one speaker plays, and whether its sound is split into bass and mid/high bands.
/// Called as the host mutes / solos a speaker and as the surround engine moves the sound.
#[tauri::command]
pub fn output_set_mix(
    state: State<'_, OutputState>,
    id: String,
    gain: f64,
    low: Option<f64>,
    high: Option<f64>,
) -> Result<(), String> {
    validate_mix(gain, low, high)?;
    match state
        .engine
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_mut()
    {
        Some(e) => e
            .set_mix(
                &id,
                gain as f32,
                low.map(|v| v as f32),
                high.map(|v| v as f32),
            )
            .map_err(|e| e.to_string()),
        None => Err("outputs are not started".into()),
    }
}

/// The chirp as the web sends it (a subset of the shared `ChirpSpec`).
#[derive(serde::Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChirpParams {
    f0: f64,
    f1: f64,
    duration_ms: f64,
    fade_ms: f64,
    amplitude: f64,
    #[serde(default)]
    kind: Option<String>,
}

/// Render the calibration chirp as mono samples, the same signal the browser would play.
fn render_chirp_pcm(p: &ChirpParams, rate: u32) -> Result<Vec<f32>, String> {
    use swarm_core::dsp::chirp::{render_chirp, ChirpKind, ChirpSpec};
    let ok = [p.f0, p.f1, p.duration_ms, p.fade_ms, p.amplitude]
        .iter()
        .all(|v| v.is_finite());
    if !ok || p.f0 <= 0.0 || p.f1 <= 0.0 || !(1.0..=2000.0).contains(&p.duration_ms) {
        return Err("invalid chirp spec".into());
    }
    let kind = if p.kind.as_deref() == Some("golay") {
        ChirpKind::Golay
    } else {
        ChirpKind::LogSweep
    };
    let spec = ChirpSpec {
        kind,
        f0: p.f0,
        f1: p.f1,
        duration_ms: p.duration_ms,
        fade_ms: p.fade_ms,
        amplitude: p.amplitude.clamp(0.0, 1.0),
        golay_order: None,
    };
    Ok(render_chirp(&spec, rate as f64))
}

/// Play the calibration chirp through one speaker, `delay_ms` from now. The speaker's own
/// delay compensation is not applied: calibration measures that delay.
#[tauri::command]
pub fn output_play_chirp(
    state: State<'_, OutputState>,
    id: String,
    delay_ms: f64,
    spec: ChirpParams,
) -> Result<(), String> {
    if !delay_ms.is_finite() || delay_ms < 0.0 {
        return Err("delay_ms must be zero or more".into());
    }
    let pcm = render_chirp_pcm(&spec, RATE)?;
    let sound_at = host_now(&state) + delay_ms;
    match state.engine.lock().unwrap().as_mut() {
        Some(e) => e.play_chirp(&id, sound_at, pcm).map_err(|e| e.to_string()),
        None => Err("outputs are not started".into()),
    }
}

fn host_now(state: &OutputState) -> f64 {
    swarm_capture::now_ms() + f64::from_bits(state.offset_bits.load(Ordering::Relaxed))
}

/// Watch for speakers that appear, vanish or fail, and tell the UI.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_poll = std::time::Instant::now();
        loop {
            std::thread::sleep(Duration::from_millis(20));
            let Some(state) = app.try_state::<OutputState>() else {
                continue;
            };
            let now = host_now(&state);
            if let Some(e) = state.engine.lock().unwrap().as_mut() {
                e.tick(now);
            }
            if last_poll.elapsed() < Duration::from_secs(1) {
                continue;
            }
            last_poll = std::time::Instant::now();
            let events = match state.engine.lock().unwrap().as_mut() {
                Some(e) => e.poll(),
                None => continue,
            };
            for ev in &events {
                let (kind, mut body) = event_payload(ev);
                body["kind"] = json!(kind);
                let _ = app.emit("output://endpoint", body);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_mix_must_be_finite_and_between_zero_and_one() {
        assert!(validate_mix(0.0, None, None).is_ok());
        assert!(validate_mix(1.0, Some(0.0), Some(1.0)).is_ok());
        assert!(validate_mix(f64::NAN, None, None).is_err());
        assert!(validate_mix(-0.1, None, None).is_err());
        assert!(validate_mix(1.5, None, None).is_err());
        assert!(validate_mix(0.5, Some(f64::INFINITY), None).is_err());
        assert!(validate_mix(0.5, None, Some(-1.0)).is_err());
    }

    use super::*;

    fn running() -> OutputState {
        let state = OutputState::default();
        *state.engine.lock().unwrap() = Some(Engine::new(CpalApi::new(), RATE, CHANNELS, 250.0));
        state
    }

    fn sweep() -> ChirpParams {
        ChirpParams {
            f0: 2000.0,
            f1: 10000.0,
            duration_ms: 300.0,
            fade_ms: 5.0,
            amplitude: 0.8,
            kind: None,
        }
    }

    #[test]
    fn playing_to_the_captured_device_is_refused() {
        let ids = vec!["Speakers".to_string(), "JBL".to_string()];
        assert_eq!(overlaps_capture(Some("JBL"), &ids), Some("JBL".to_string()));
        assert_eq!(overlaps_capture(Some("Other"), &ids), None);
        assert_eq!(overlaps_capture(None, &ids), None);
    }

    #[test]
    fn the_chirp_is_rendered_at_the_engine_rate_and_within_full_scale() {
        let pcm = render_chirp_pcm(&sweep(), 48_000).unwrap();
        assert_eq!(pcm.len(), 14_400);
        assert!(pcm.iter().any(|v| v.abs() > 0.5));
        assert!(pcm.iter().all(|v| v.abs() <= 0.8 + 1e-6));
    }

    #[test]
    fn a_nonsense_chirp_is_refused() {
        for bad in [
            ChirpParams {
                f0: -1.0,
                ..sweep()
            },
            ChirpParams {
                duration_ms: 0.0,
                ..sweep()
            },
            ChirpParams {
                duration_ms: 60_000.0,
                ..sweep()
            },
            ChirpParams {
                amplitude: f64::NAN,
                ..sweep()
            },
        ] {
            assert!(render_chirp_pcm(&bad, 48_000).is_err());
        }
    }

    #[test]
    fn the_web_sends_camel_case_json() {
        let p: ChirpParams = serde_json::from_str(
            r#"{"f0":2000,"f1":10000,"durationMs":300,"fadeMs":5,"amplitude":0.8,"kind":"log_sweep"}"#,
        )
        .unwrap();
        assert_eq!(p.duration_ms, 300.0);
    }

    #[test]
    fn stopping_all_outputs_removes_the_engine_and_is_idempotent() {
        let state = running();
        assert!(state.engine.lock().unwrap().is_some());
        assert!(clear(&state), "an engine was running");
        assert!(state.engine.lock().unwrap().is_none());
        assert!(!clear(&state), "second stop is a no-op");
        assert!(state.engine.lock().unwrap().is_none());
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
            let _g = s2.engine.lock().unwrap();
            panic!("poison");
        })
        .join();
        assert!(state.engine.is_poisoned());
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
