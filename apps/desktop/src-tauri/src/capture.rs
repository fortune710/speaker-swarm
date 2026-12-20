//! Tauri commands exposing native system-audio capture to the web UI.
//!
//! Frames leave as finished binary wire packets (Opus-encoded, stamped with the
//! room's host clock) over a Tauri `Channel`, so the UI only forwards bytes.
//! Level/state/permission-prompt updates are events.

use serde_json::json;
use std::sync::Mutex;
use swarm_capture::device_watch::WatchConfig;
use swarm_capture::driver::CaptureDriver;
use swarm_capture::exclusion::ExclusionPolicy;
use swarm_capture::opus::OpusFrameEncoder;
use swarm_capture::packetizer::{encode_wire, WirePacket};
use swarm_capture::platform::{permission_settings, platform_backend};
use swarm_capture::session::{Output, SessionConfig, SessionState};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};

const OPUS_BITRATE: i32 = 128_000;

#[derive(Default)]
pub struct CaptureState(Mutex<Option<CaptureDriver>>);

fn session_config(device: Option<String>) -> SessionConfig {
    let (name, link) = permission_settings();
    SessionConfig {
        device,
        exclusion: ExclusionPolicy::new(std::process::id()),
        watch: WatchConfig::default(),
        permission_settings_name: name.to_string(),
        permission_deep_link: link.map(str::to_string),
    }
}

/// Silence is -inf dB, which JSON cannot carry (it becomes `null` and the UI drops the
/// whole event, freezing the meter). Floor it to a finite value instead.
const LEVEL_FLOOR_DB: f32 = -120.0;

fn level_payload(l: &swarm_capture::level::Level) -> serde_json::Value {
    let f = |db: f32| {
        if db.is_finite() {
            db.max(LEVEL_FLOOR_DB)
        } else {
            LEVEL_FLOOR_DB
        }
    };
    json!({ "rmsDb": f(l.rms_db), "peakDb": f(l.peak_db), "clipping": l.clipping })
}

fn state_name(s: SessionState) -> &'static str {
    match s {
        SessionState::Idle => "idle",
        SessionState::NeedsPermission => "needs-permission",
        SessionState::Capturing => "capturing",
        SessionState::Recovering => "recovering",
        SessionState::NoDevice => "no-device",
    }
}

/// The capture clock the UI maps to the room clock: `offset = hostNow - capture_clock()`.
#[tauri::command]
pub fn capture_clock() -> f64 {
    swarm_capture::now_ms()
}

#[tauri::command]
pub fn capture_supported() -> bool {
    platform_backend(&ExclusionPolicy::new(std::process::id())).is_some()
}

#[tauri::command]
pub fn capture_list_sources(
    state: State<'_, CaptureState>,
    app: AppHandle,
) -> Vec<serde_json::Value> {
    // Listing needs a backend; spin one up idle (it opens no device until `start`).
    let mut guard = state.0.lock().unwrap();
    let driver = guard.get_or_insert_with(|| spawn_driver(app, None, 0.0, None));
    driver
        .sources()
        .into_iter()
        .map(|s| json!({ "id": s.id, "name": s.name, "isDefault": s.is_default }))
        .collect()
}

fn spawn_driver(
    app: AppHandle,
    device: Option<String>,
    offset_ms: f64,
    frames: Option<Channel<InvokeResponseBody>>,
) -> CaptureDriver {
    let cfg = session_config(device);
    let policy = cfg.exclusion.clone();
    let mut encoder = OpusFrameEncoder::new(OPUS_BITRATE).ok();
    CaptureDriver::spawn(
        move || platform_backend(&policy).expect("a capture backend exists for this OS"),
        cfg,
        move |out| match out {
            Output::Frame(f) => {
                // Same frames also drive the native Bluetooth outputs, in-process.
                crate::output::tap(&app, &f, offset_ms);
                let Some(ch) = &frames else { return };
                let payload = if f.silence {
                    Vec::new()
                } else {
                    match encoder.as_mut().map(|e| e.encode(&f.samples)) {
                        Some(Ok(p)) => p,
                        _ => return, // encode failure: drop the frame, the node conceals it
                    }
                };
                let pkt = WirePacket {
                    seq: f.seq,
                    capture_host_ms: f.capture_host_ms + offset_ms,
                    sample_index: f.sample_index as f64,
                    silence: f.silence,
                    payload,
                };
                if let Ok(bytes) = encode_wire(&pkt) {
                    let _ = ch.send(InvokeResponseBody::Raw(bytes));
                }
            }
            Output::Level(l) => {
                let _ = app.emit("capture://level", level_payload(&l));
            }
            Output::State(s) => {
                let _ = app.emit("capture://state", state_name(s));
            }
            Output::Prompt(p) => {
                let _ = app.emit(
                    "capture://prompt",
                    json!({ "title": p.title, "body": p.body, "actionLabel": p.action_label, "deepLink": p.deep_link }),
                );
            }
            Output::ClearPrompt => {
                let _ = app.emit("capture://prompt", serde_json::Value::Null);
            }
            Output::Warning(m) => {
                let _ = app.emit("capture://warning", m);
            }
            Output::Failure(m) => {
                let _ = app.emit("capture://error", m);
            }
        },
    )
}

/// Start capturing. `offset_ms` = room host clock − `capture_clock()` at call time.
#[tauri::command]
pub fn capture_start(
    state: State<'_, CaptureState>,
    app: AppHandle,
    offset_ms: f64,
    device: Option<String>,
    on_frame: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    if !offset_ms.is_finite() {
        return Err("offset_ms must be a finite number".into());
    }
    crate::output::note_capture_source(&app, device.clone());
    let mut guard = state.0.lock().unwrap();
    // Replace any previous driver (its Drop joins the capture thread and stops the device).
    *guard = None;
    let driver = spawn_driver(app, device, offset_ms, Some(on_frame));
    driver.start();
    *guard = Some(driver);
    Ok(())
}

#[tauri::command]
pub fn capture_select_source(state: State<'_, CaptureState>, app: AppHandle, id: Option<String>) {
    crate::output::note_capture_source(&app, id.clone());
    if let Some(d) = state.0.lock().unwrap().as_ref() {
        d.select_source(id);
    }
}

/// "Try again" after the user changed the OS permission (some backends cannot observe a grant).
#[tauri::command]
pub fn capture_retry(state: State<'_, CaptureState>) {
    if let Some(d) = state.0.lock().unwrap().as_ref() {
        d.retry();
    }
}

#[tauri::command]
pub fn capture_stop(state: State<'_, CaptureState>) {
    // Dropping the driver stops capture and joins its thread.
    *state.0.lock().unwrap() = None;
}

/// Whether the 64 kbps Bluetooth stream is produced (a Bluetooth link is hosted).
pub fn set_bluetooth_stream(_on: bool) {
    unimplemented!()
}

pub fn bluetooth_stream_enabled() -> bool {
    unimplemented!()
}

#[cfg(test)]
mod tests {
    use super::*;
    use swarm_capture::level::Level;

    #[test]
    fn the_relay_and_capture_agree_on_which_packet_is_which_stream() {
        use swarm_capture::packetizer::Packetizer;
        use swarm_capture::streams::{DualEncoder, StreamKind};
        use swarm_relay::{audio_class, AudioClass};
        let mut p = Packetizer::new();
        let frame = p.push(&vec![0.1f32; 960 * 2 * 3], 0.0).remove(0);
        let mut enc = DualEncoder::new(true).unwrap();
        for (k, bytes) in enc.wire_packets(&frame, 0.0) {
            let want = match k {
                StreamKind::Normal => AudioClass::Normal,
                StreamKind::LowRate => AudioClass::LowRate,
            };
            assert_eq!(audio_class(&bytes), want);
        }
    }

    #[test]
    fn silent_levels_serialise_as_finite_numbers_the_ui_accepts() {
        let silent = Level {
            rms_db: f32::NEG_INFINITY,
            peak_db: f32::NEG_INFINITY,
            clipping: false,
        };
        let v = level_payload(&silent);
        // serde_json turns -inf into null, which NativeCapture rejects; the meter must decay.
        assert!(v["rmsDb"].is_number(), "{v}");
        assert!(v["peakDb"].is_number(), "{v}");
        assert!(v["rmsDb"].as_f64().unwrap() <= -100.0);
        let loud = level_payload(&Level {
            rms_db: -6.0,
            peak_db: -3.0,
            clipping: true,
        });
        assert_eq!(loud["peakDb"].as_f64().unwrap(), -3.0);
        assert_eq!(loud["clipping"], true);
    }
}
