//! Real [`LinuxApi`] over the `pactl` / `parec` command-line tools.
//!
//! These speak the PulseAudio protocol, which both PulseAudio and PipeWire
//! (via `pipewire-pulse`) serve, so one implementation covers both with no
//! native linking. The pure parsing/framing pieces are unit-tested here; the
//! process handling is validated on real machines (docs/capture-acceptance.md).

use crate::backend::SourceInfo;
use crate::linux::LinuxEvent;

/// Monitor sources from `pactl list short sources`. Input devices are skipped.
pub fn parse_monitor_sources(_short_list: &str, _default_sink: Option<&str>) -> Vec<SourceInfo> {
    todo!()
}

/// `pactl get-default-sink` output.
pub fn parse_default_sink(_out: &str) -> Option<String> {
    todo!()
}

/// Added/Removed events between two source-id lists.
pub fn diff_sources(_prev: &[String], _next: &[String]) -> Vec<LinuxEvent> {
    todo!()
}

/// Which sound server owns the session, from its sockets.
pub fn detect_servers(_runtime_dir: Option<&std::path::Path>, _exists: &dyn Fn(&std::path::Path) -> bool) -> (bool, bool) {
    todo!()
}

/// Reassembles little-endian f32 samples from arbitrary read sizes.
#[derive(Default)]
pub struct F32Reader {
    _rem: Vec<u8>,
}

impl F32Reader {
    pub fn push(&mut self, _bytes: &[u8]) -> Vec<f32> {
        todo!()
    }
}

/// `parec` arguments for a low-latency 48 kHz stereo float capture of `source`.
pub fn parec_args(_source: &str, _latency_ms: u32) -> Vec<String> {
    todo!()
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
        assert_eq!(s[0].id, "alsa_output.pci-0000_00_1f.3.analog-stereo.monitor");
        assert!(!s[0].is_default);
        assert!(s[1].is_default);
        assert_eq!(s[1].name, "alsa_output.usb-Foo_Bar-00.analog-stereo");
    }

    #[test]
    fn no_default_sink_marks_none() {
        assert!(parse_monitor_sources(SOURCES, None).iter().all(|s| !s.is_default));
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
        assert_eq!(parse_default_sink("auto_null\n").as_deref(), Some("auto_null"));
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
        let has = |p: &Path| p == Path::new("/run/user/1000/pipewire-0") || p == Path::new("/run/user/1000/pulse/native");
        assert_eq!(detect_servers(Some(&rt), &has), (true, true));
        let pulse_only = |p: &Path| p == Path::new("/run/user/1000/pulse/native");
        assert_eq!(detect_servers(Some(&rt), &pulse_only), (false, true));
        assert_eq!(detect_servers(Some(&rt), &|_| false), (false, false));
        assert_eq!(detect_servers(None, &|_| true), (false, false), "no runtime dir → nothing is reachable");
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
        let bytes: Vec<u8> = [f32::NAN, f32::INFINITY, 0.5].iter().flat_map(|x| x.to_le_bytes()).collect();
        assert_eq!(F32Reader::default().push(&bytes), vec![0.0, 0.0, 0.5]);
    }

    #[test]
    fn parec_asks_for_48k_stereo_float_with_small_buffers_on_the_named_source() {
        let a = parec_args("x.monitor", 10);
        let j = a.join(" ");
        assert!(j.contains("--device=x.monitor"), "{j}");
        assert!(j.contains("--format=float32le") && j.contains("--rate=48000") && j.contains("--channels=2"), "{j}");
        assert!(j.contains("--latency-msec=10"), "{j}");
        assert!(j.contains("--raw"), "{j}");
        // The source id is one argv entry, never shell-interpolated.
        let evil = parec_args("a; rm -rf /", 10);
        assert!(evil.contains(&"--device=a; rm -rf /".to_string()));
    }
}
