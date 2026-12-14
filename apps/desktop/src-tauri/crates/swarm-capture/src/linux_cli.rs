//! Real [`LinuxApi`] over the `pactl` / `parec` command-line tools.
//!
//! These speak the PulseAudio protocol, which both PulseAudio and PipeWire
//! (via `pipewire-pulse`) serve, so one implementation covers both with no
//! native linking. The pure parsing/framing pieces are unit-tested here; the
//! process handling is validated on real machines (docs/capture-acceptance.md).

use crate::backend::SourceInfo;
use crate::linux::{LinuxApi, LinuxError, LinuxEvent, Server};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};

/// Monitor sources from `pactl list short sources`. Input devices are skipped.
pub fn parse_monitor_sources(short_list: &str, default_sink: Option<&str>) -> Vec<SourceInfo> {
    let default_sink = default_sink.map(str::trim).filter(|s| !s.is_empty());
    short_list
        .lines()
        .filter_map(|line| {
            let id = line.split('\t').nth(1)?.trim();
            let sink = id.strip_suffix(".monitor")?;
            if sink.is_empty() {
                return None;
            }
            Some(SourceInfo {
                id: id.to_string(),
                name: sink.to_string(),
                is_default: default_sink == Some(sink),
            })
        })
        .collect()
}

/// `pactl get-default-sink` output.
pub fn parse_default_sink(out: &str) -> Option<String> {
    let t = out.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// Added/Removed events between two source-id lists.
pub fn diff_sources(prev: &[String], next: &[String]) -> Vec<LinuxEvent> {
    let removed = prev
        .iter()
        .filter(|p| !next.contains(p))
        .map(|p| LinuxEvent::SourceRemoved(p.clone()));
    let added = next
        .iter()
        .filter(|n| !prev.contains(n))
        .map(|n| LinuxEvent::SourceAdded(n.clone()));
    removed.chain(added).collect()
}

/// Which sound server owns the session, from its sockets: `(pipewire, pulse)`.
pub fn detect_servers(runtime_dir: Option<&Path>, exists: &dyn Fn(&Path) -> bool) -> (bool, bool) {
    let Some(rt) = runtime_dir else {
        return (false, false);
    };
    (
        exists(&rt.join("pipewire-0")),
        exists(&rt.join("pulse").join("native")),
    )
}

/// Which sink the watcher should treat as "current" after opening `source`: the one the
/// source belongs to. Using the scan taken inside `open_monitor` would silently swallow a
/// default-output switch that happened between choosing the source and opening it.
pub fn baseline_sink(source: &str, scanned: Option<String>) -> Option<String> {
    source
        .strip_suffix(".monitor")
        .map(str::to_string)
        .or(scanned)
}

/// Reassembles little-endian f32 samples from arbitrary read sizes, emitting only whole
/// frames (all channels) so a short read never splits a stereo pair.
pub struct F32Reader {
    rem: Vec<u8>,
    frame_bytes: usize,
}

impl Default for F32Reader {
    fn default() -> Self {
        Self::with_channels(1)
    }
}

impl F32Reader {
    pub fn with_channels(channels: usize) -> Self {
        Self {
            rem: Vec::new(),
            frame_bytes: 4 * channels.max(1),
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Vec<f32> {
        self.rem.extend_from_slice(bytes);
        let whole = self.rem.len() - self.rem.len() % self.frame_bytes;
        let out = self.rem[..whole]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| {
                let v = f32::from_le_bytes(*c);
                if v.is_finite() {
                    v
                } else {
                    0.0
                }
            })
            .collect();
        self.rem.drain(..whole);
        out
    }
}

/// `parec` arguments for a low-latency 48 kHz stereo float capture of `source`.
/// Each entry is one argv element: the source id is never shell-interpolated.
pub fn parec_args(source: &str, latency_ms: u32) -> Vec<String> {
    vec![
        format!("--device={source}"),
        "--format=float32le".into(),
        "--rate=48000".into(),
        "--channels=2".into(),
        format!("--latency-msec={latency_ms}"),
        "--raw".into(),
    ]
}

const LATENCY_MS: u32 = 10;
/// A stalled sound-server query must not hold the capture thread (and so Stop) hostage.
const PACTL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

/// Run `cmd`, returning its stdout only if it exits successfully within `timeout`.
/// A command that overruns is killed and reaped before this returns.
fn run_bounded(mut cmd: Command, timeout: std::time::Duration) -> Option<String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = channel();
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stdout.read_to_string(&mut s);
        let _ = tx.send(s);
    });
    let deadline = std::time::Instant::now() + timeout;
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(5))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    // Killing the child closes the pipe, so the reader always finishes.
    let _ = reader.join();
    if ok {
        rx.try_recv().ok()
    } else {
        None
    }
}

/// Whether a rescan is due: while capturing, and also after the watcher stopped capture
/// but the session still wants it back (a monitor that returns must restart capture).
fn scan_due(now: f64, last_scan: f64, capturing: bool, watching: bool) -> bool {
    (capturing || watching) && now - last_scan >= RESCAN_MS
}
const RESCAN_MS: f64 = 1000.0;

enum Chunk {
    Samples(f64, Vec<f32>),
    Ended,
}

/// Real PulseAudio-protocol capture via subprocesses.
pub struct LinuxCli {
    child: Option<Child>,
    reader: Option<std::thread::JoinHandle<()>>,
    rx: Option<Receiver<Chunk>>,
    source: String,
    known: Vec<String>,
    default_sink: Option<String>,
    last_scan: f64,
    /// The session wants capture, even if `parec` is not running right now.
    watching: bool,
}

impl Default for LinuxCli {
    fn default() -> Self {
        Self::new()
    }
}

impl LinuxCli {
    pub fn new() -> Self {
        Self {
            child: None,
            reader: None,
            rx: None,
            source: String::new(),
            known: vec![],
            default_sink: None,
            last_scan: f64::MIN,
            watching: false,
        }
    }

    fn pactl(args: &[&str]) -> Option<String> {
        let mut cmd = Command::new("pactl");
        cmd.args(args);
        run_bounded(cmd, PACTL_TIMEOUT)
    }

    /// `None` when the source query itself failed (distinct from an empty list), so a
    /// transient `pactl` failure is never mistaken for "every monitor was removed".
    fn scan(&self) -> Option<(Vec<SourceInfo>, Option<String>)> {
        let sink = Self::pactl(&["get-default-sink"]).and_then(|o| parse_default_sink(&o));
        let list = Self::pactl(&["list", "short", "sources"])?;
        Some((parse_monitor_sources(&list, sink.as_deref()), sink))
    }
}

impl LinuxApi for LinuxCli {
    fn has_pipewire(&self) -> bool {
        let rt = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
        detect_servers(rt.as_deref(), &|p| p.exists()).0
    }

    fn has_pulse(&self) -> bool {
        let rt = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
        detect_servers(rt.as_deref(), &|p| p.exists()).1
    }

    fn runtime_dir_set(&self) -> bool {
        std::env::var_os("XDG_RUNTIME_DIR").is_some_and(|v| !v.is_empty())
    }

    fn monitor_sources(&self) -> Vec<SourceInfo> {
        self.scan().map(|(s, _)| s).unwrap_or_default()
    }

    fn stop_watching(&mut self) {
        self.watching = false;
    }

    fn open_monitor(&mut self, _server: Server, source: &str) -> Result<(), LinuxError> {
        self.close();
        let mut child = Command::new("parec")
            .args(parec_args(source, LATENCY_MS))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| {
                LinuxError::Other(format!(
                    "could not start parec (install pulseaudio-utils): {e}"
                ))
            })?;
        let mut stdout = child
            .stdout
            .take()
            .ok_or_else(|| LinuxError::Other("parec has no stdout".into()))?;
        let (tx, rx) = channel();
        let handle = std::thread::spawn(move || {
            let mut r = F32Reader::with_channels(2);
            let mut buf = [0u8; 3840]; // 10 ms of stereo f32
            loop {
                match stdout.read(&mut buf) {
                    Ok(0) | Err(_) => {
                        let _ = tx.send(Chunk::Ended);
                        return;
                    }
                    Ok(n) => {
                        let samples = r.push(&buf[..n]);
                        if !samples.is_empty()
                            && tx.send(Chunk::Samples(crate::now_ms(), samples)).is_err()
                        {
                            return;
                        }
                    }
                }
            }
        });
        let (srcs, sink) = self.scan().unwrap_or_default();
        self.known = srcs.into_iter().map(|s| s.id).collect();
        self.default_sink = baseline_sink(source, sink);
        self.watching = true;
        self.child = Some(child);
        self.reader = Some(handle);
        self.rx = Some(rx);
        self.source = source.to_string();
        Ok(())
    }

    fn close(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        if let Some(h) = self.reader.take() {
            let _ = h.join();
        }
        self.rx = None;
    }

    fn poll(&mut self) -> Vec<LinuxEvent> {
        let mut out = vec![];
        let mut ended = false;
        if let Some(rx) = &self.rx {
            while let Ok(c) = rx.try_recv() {
                match c {
                    Chunk::Samples(host_ms, data) => out.push(LinuxEvent::Buffer {
                        host_ms,
                        data,
                        rate: 48_000,
                        channels: 2,
                        source: self.source.clone(),
                    }),
                    Chunk::Ended => ended = true,
                }
            }
        }
        if ended {
            // parec exits when the daemon restarts or the source disappears.
            self.close();
            out.push(LinuxEvent::DaemonRestarted);
            return out;
        }
        let now = crate::now_ms();
        if scan_due(now, self.last_scan, self.child.is_some(), self.watching) {
            {
                self.last_scan = now;
                // A failed query keeps the last known topology: no removals are invented.
                let Some((srcs, sink)) = self.scan() else {
                    return out;
                };
                let ids: Vec<String> = srcs.into_iter().map(|s| s.id).collect();
                out.extend(diff_sources(&self.known, &ids));
                self.known = ids;
                if sink != self.default_sink {
                    if let Some(s) = &sink {
                        out.push(LinuxEvent::DefaultSinkChanged(format!("{s}.monitor")));
                    }
                    self.default_sink = sink;
                }
            }
        }
        out
    }

    fn device_latency_ms(&self) -> f64 {
        f64::from(LATENCY_MS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    const SOURCES: &str = "\
45\talsa_input.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED
46\talsa_output.pci-0000_00_1f.3.analog-stereo.monitor\tPipeWire\ts32le 2ch 48000Hz\tRUNNING
47\talsa_output.usb-Foo_Bar-00.analog-stereo.monitor\tPipeWire\ts16le 2ch 44100Hz\tIDLE
";

    #[test]
    fn only_monitor_sources_are_listed_and_the_default_sinks_monitor_is_marked() {
        let s = parse_monitor_sources(SOURCES, Some("alsa_output.usb-Foo_Bar-00.analog-stereo"));
        assert_eq!(s.len(), 2);
        assert_eq!(
            s[0].id,
            "alsa_output.pci-0000_00_1f.3.analog-stereo.monitor"
        );
        assert!(!s[0].is_default);
        assert!(s[1].is_default);
        assert_eq!(s[1].name, "alsa_output.usb-Foo_Bar-00.analog-stereo");
    }

    #[test]
    fn no_default_sink_marks_none() {
        assert!(parse_monitor_sources(SOURCES, None)
            .iter()
            .all(|s| !s.is_default));
    }

    #[test]
    fn malformed_and_empty_lines_are_skipped_not_fatal() {
        let s = parse_monitor_sources("\n\ngarbage\n1\n46\tx.monitor\tm\tf\tIDLE\n\t\t\n", None);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].id, "x.monitor");
        assert!(parse_monitor_sources("", None).is_empty());
    }

    #[test]
    fn crlf_and_trailing_whitespace_are_tolerated() {
        let s = parse_monitor_sources("46\ta.monitor\tm\tf\tIDLE\r\n", Some("a  "));
        assert_eq!(s.len(), 1);
        assert!(s[0].is_default);
    }

    #[test]
    fn default_sink_parsing() {
        assert_eq!(parse_default_sink("my-sink\n").as_deref(), Some("my-sink"));
        assert_eq!(parse_default_sink("  \n"), None);
        assert_eq!(
            parse_default_sink("auto_null\n").as_deref(),
            Some("auto_null")
        );
    }

    #[test]
    fn diff_reports_additions_and_removals_once() {
        let a = vec!["a.monitor".to_string(), "b.monitor".to_string()];
        let b = vec!["b.monitor".to_string(), "c.monitor".to_string()];
        let ev = diff_sources(&a, &b);
        assert_eq!(ev.len(), 2);
        assert!(ev.contains(&LinuxEvent::SourceRemoved("a.monitor".into())));
        assert!(ev.contains(&LinuxEvent::SourceAdded("c.monitor".into())));
        assert!(diff_sources(&b, &b).is_empty());
    }

    #[test]
    fn server_detection_prefers_reporting_both_sockets() {
        let rt = PathBuf::from("/run/user/1000");
        let has = |p: &Path| {
            p == Path::new("/run/user/1000/pipewire-0")
                || p == Path::new("/run/user/1000/pulse/native")
        };
        assert_eq!(detect_servers(Some(&rt), &has), (true, true));
        let pulse_only = |p: &Path| p == Path::new("/run/user/1000/pulse/native");
        assert_eq!(detect_servers(Some(&rt), &pulse_only), (false, true));
        assert_eq!(detect_servers(Some(&rt), &|_| false), (false, false));
        assert_eq!(
            detect_servers(None, &|_| true),
            (false, false),
            "no runtime dir → nothing is reachable"
        );
    }

    #[test]
    fn reader_handles_reads_split_mid_sample() {
        let xs = [0.5f32, -0.25, 1.0, 0.0, -1.0];
        let bytes: Vec<u8> = xs.iter().flat_map(|x| x.to_le_bytes()).collect();
        for chunk in [1usize, 2, 3, 5, 7, 20] {
            let mut r = F32Reader::default();
            let out: Vec<f32> = bytes.chunks(chunk).flat_map(|c| r.push(c)).collect();
            assert_eq!(out, xs, "chunk size {chunk}");
        }
    }

    #[test]
    fn reader_sanitises_non_finite_samples() {
        let bytes: Vec<u8> = [f32::NAN, f32::INFINITY, 0.5]
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .collect();
        assert_eq!(F32Reader::default().push(&bytes), vec![0.0, 0.0, 0.5]);
    }

    #[test]
    fn parec_asks_for_48k_stereo_float_with_small_buffers_on_the_named_source() {
        let a = parec_args("x.monitor", 10);
        let j = a.join(" ");
        assert!(j.contains("--device=x.monitor"), "{j}");
        assert!(
            j.contains("--format=float32le")
                && j.contains("--rate=48000")
                && j.contains("--channels=2"),
            "{j}"
        );
        assert!(j.contains("--latency-msec=10"), "{j}");
        assert!(j.contains("--raw"), "{j}");
        // The source id is one argv entry, never shell-interpolated.
        let evil = parec_args("a; rm -rf /", 10);
        assert!(evil.contains(&"--device=a; rm -rf /".to_string()));
    }

    #[test]
    fn a_stereo_reader_never_splits_a_frame_across_reads() {
        let mut r = F32Reader::with_channels(2);
        let l = 0.5f32.to_le_bytes();
        let rr = (-0.25f32).to_le_bytes();
        assert!(r.push(&l).is_empty(), "half a stereo frame is held back");
        assert_eq!(r.push(&rr), vec![0.5, -0.25]);
        // misaligned bursts still emit whole frames only
        let bytes: Vec<u8> = [1.0f32, 2.0, 3.0, 4.0]
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .collect();
        let out: Vec<f32> = bytes.chunks(5).flat_map(|c| r.push(c)).collect();
        assert_eq!(out, vec![1.0, 2.0, 3.0, 4.0]);
        assert_eq!(out.len() % 2, 0);
    }

    #[test]
    fn the_default_baseline_is_the_sink_we_chose_so_a_switch_during_open_is_noticed() {
        // we chose A.monitor, but by the time we scanned the default was already B
        assert_eq!(
            baseline_sink("A.monitor", Some("B".into())),
            Some("A".into())
        );
        // nothing changed: same answer as the scan
        assert_eq!(
            baseline_sink("A.monitor", Some("A".into())),
            Some("A".into())
        );
        // a non-monitor source id gives no information: keep the scan
        assert_eq!(baseline_sink("mic", Some("B".into())), Some("B".into()));
        assert_eq!(baseline_sink("mic", None), None);
    }

    #[test]
    #[cfg(unix)]
    fn a_stalled_query_is_killed_at_the_deadline_so_stop_can_finish() {
        let mut c = Command::new("sleep");
        c.arg("30");
        let t = std::time::Instant::now();
        assert_eq!(run_bounded(c, std::time::Duration::from_millis(200)), None);
        assert!(
            t.elapsed() < std::time::Duration::from_secs(5),
            "{:?}",
            t.elapsed()
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_quick_successful_query_returns_its_output() {
        let mut c = Command::new("echo");
        c.arg("hello");
        assert_eq!(
            run_bounded(c, std::time::Duration::from_secs(5)).as_deref(),
            Some("hello\n")
        );
        let c = Command::new("false");
        assert_eq!(run_bounded(c, std::time::Duration::from_secs(5)), None);
    }

    #[test]
    fn rescans_continue_while_the_session_wants_capture_even_without_a_running_child() {
        assert!(scan_due(2000.0, 0.0, true, true));
        assert!(
            scan_due(2000.0, 0.0, false, true),
            "watcher stopped capture, session still wants it"
        );
        assert!(
            !scan_due(2000.0, 0.0, false, false),
            "user ended the session"
        );
        assert!(!scan_due(500.0, 0.0, true, true), "not due yet");
    }
}
