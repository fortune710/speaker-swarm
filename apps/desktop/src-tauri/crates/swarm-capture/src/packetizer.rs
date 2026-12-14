//! Cut the 48 kHz stereo stream into 20 ms frames stamped with host time, and
//! the wire format shared with `packages/core/src/stream/FramePacket.ts`.

use crate::{CHANNELS, FRAME_SAMPLES, SAMPLE_RATE};

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub seq: u32,
    /// Host clock (ms) at the first sample; derived from the sample index, so
    /// spacing is exact regardless of how the OS chunked the audio.
    pub capture_host_ms: f64,
    pub sample_index: u64,
    /// Interleaved stereo, `FRAME_SAMPLES * CHANNELS` long.
    pub samples: Vec<f32>,
    /// DTX marker: carries no audio (host muted, device recovering, silent endpoint).
    pub silence: bool,
    /// The host timeline was re-anchored before this frame (device stall/resume).
    pub discontinuity: bool,
}

/// Timestamps further than this from the sample-index timeline mean the device
/// stalled or the host clock stepped: re-anchor instead of smearing the error.
const STALL_MS: f64 = 50.0;
const SAMPLE_RATE_MS: f64 = SAMPLE_RATE as f64 / 1000.0;

pub struct Packetizer {
    buf: Vec<f32>,
    /// Host time of sample index 0 on the current anchor.
    anchor_ms: Option<f64>,
    /// Frames (per channel) already emitted.
    emitted: u64,
    seq: u32,
    pending_discontinuity: bool,
}

impl Packetizer {
    pub fn new() -> Self {
        Self {
            buf: Vec::new(),
            anchor_ms: None,
            emitted: 0,
            seq: 0,
            pending_discontinuity: false,
        }
    }

    fn buffered_frames(&self) -> u64 {
        (self.buf.len() / CHANNELS) as u64
    }

    fn position(&self) -> u64 {
        self.emitted + self.buffered_frames()
    }

    fn ms_at(&self, anchor: f64, index: u64) -> f64 {
        anchor + index as f64 / SAMPLE_RATE_MS
    }

    /// Start the timeline at `host_ms` if it has not started yet (silent endpoints
    /// have no first buffer to anchor on).
    pub fn ensure_anchor(&mut self, host_ms: f64) {
        if self.anchor_ms.is_none() {
            self.anchor_ms = Some(host_ms - self.position() as f64 / SAMPLE_RATE_MS);
        }
    }

    /// Feed interleaved stereo audio whose first sample was captured at `host_ms`.
    pub fn push(&mut self, samples: &[f32], host_ms: f64) -> Vec<Frame> {
        let pos = self.position();
        match self.anchor_ms {
            None => self.anchor_ms = Some(host_ms - pos as f64 / SAMPLE_RATE_MS),
            Some(a) => {
                if (host_ms - self.ms_at(a, pos)).abs() > STALL_MS {
                    // The partial frame in `buf` belongs to the old timeline.
                    self.buf.clear();
                    let pos = self.emitted;
                    self.anchor_ms = Some(host_ms - pos as f64 / SAMPLE_RATE_MS);
                    self.pending_discontinuity = true;
                }
            }
        }
        self.buf
            .extend_from_slice(&samples[..samples.len() / CHANNELS * CHANNELS]);
        let mut out = Vec::new();
        let step = FRAME_SAMPLES * CHANNELS;
        while self.buf.len() >= step {
            let chunk: Vec<f32> = self.buf.drain(..step).collect();
            out.push(self.make_frame(chunk, false));
        }
        out
    }

    /// Emit `n` silence frames continuing the timeline (no audio available).
    pub fn push_silence(&mut self, n: usize) -> Vec<Frame> {
        self.buf.clear(); // an unfinished frame cannot be completed across silence
        (0..n)
            .map(|_| self.make_frame(vec![0.0; FRAME_SAMPLES * CHANNELS], true))
            .collect()
    }

    fn make_frame(&mut self, samples: Vec<f32>, silence: bool) -> Frame {
        let anchor = self.anchor_ms.unwrap_or(0.0);
        let f = Frame {
            seq: self.seq,
            capture_host_ms: self.ms_at(anchor, self.emitted),
            sample_index: self.emitted,
            samples,
            silence,
            discontinuity: std::mem::take(&mut self.pending_discontinuity),
        };
        self.seq = self.seq.wrapping_add(1);
        self.emitted += FRAME_SAMPLES as u64;
        f
    }

    /// Host time at the end of the last *emitted* frame (excludes any partial frame).
    pub fn emitted_capture_ms(&self) -> Option<f64> {
        self.anchor_ms.map(|a| self.ms_at(a, self.emitted))
    }

    /// Jump the timeline to `host_ms` (long stall): drops the partial frame and flags the
    /// next frame as a discontinuity so nodes resync instead of playing a backlog.
    pub fn resync(&mut self, host_ms: f64) {
        self.buf.clear();
        self.anchor_ms = Some(host_ms - self.emitted as f64 / SAMPLE_RATE_MS);
        self.pending_discontinuity = true;
    }

    pub fn next_capture_ms(&self) -> Option<f64> {
        self.anchor_ms.map(|a| self.ms_at(a, self.position()))
    }

    /// Buffered frames (per channel) not yet forming a full 20 ms frame.
    pub fn buffered_samples(&self) -> usize {
        self.buf.len() / CHANNELS
    }

    #[doc(hidden)]
    pub fn set_seq_for_test(&mut self, seq: u32) {
        self.seq = seq;
    }
}

impl Default for Packetizer {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct WirePacket {
    pub seq: u32,
    pub capture_host_ms: f64,
    pub sample_index: f64,
    pub silence: bool,
    pub payload: Vec<u8>,
}

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum WireError {
    #[error("truncated header")]
    Truncated,
    #[error("bad magic")]
    BadMagic,
    #[error("unsupported version {0}")]
    Version(u8),
    #[error("payload length mismatch")]
    Length,
    #[error("payload too large")]
    TooLarge,
    #[error("non-finite timestamp")]
    NonFinite,
}

pub const WIRE_HEADER_BYTES: usize = 26;
const WIRE_MAGIC: u16 = 0x5753; // "SW"
const WIRE_VERSION: u8 = 1;

pub fn encode_wire(p: &WirePacket) -> Result<Vec<u8>, WireError> {
    if p.payload.len() > u16::MAX as usize {
        return Err(WireError::TooLarge);
    }
    // The decoders (Rust and TypeScript) reject these, so never produce them.
    if !p.capture_host_ms.is_finite() || !p.sample_index.is_finite() {
        return Err(WireError::NonFinite);
    }
    let mut out = Vec::with_capacity(WIRE_HEADER_BYTES + p.payload.len());
    out.extend_from_slice(&WIRE_MAGIC.to_le_bytes());
    out.push(WIRE_VERSION);
    out.push(if p.silence { 1 } else { 0 });
    out.extend_from_slice(&p.seq.to_le_bytes());
    out.extend_from_slice(&p.capture_host_ms.to_le_bytes());
    out.extend_from_slice(&p.sample_index.to_le_bytes());
    out.extend_from_slice(&(p.payload.len() as u16).to_le_bytes());
    out.extend_from_slice(&p.payload);
    Ok(out)
}

pub fn decode_wire(b: &[u8]) -> Result<WirePacket, WireError> {
    if b.len() < WIRE_HEADER_BYTES {
        return Err(WireError::Truncated);
    }
    if u16::from_le_bytes([b[0], b[1]]) != WIRE_MAGIC {
        return Err(WireError::BadMagic);
    }
    if b[2] != WIRE_VERSION {
        return Err(WireError::Version(b[2]));
    }
    let len = u16::from_le_bytes([b[24], b[25]]) as usize;
    if b.len() != WIRE_HEADER_BYTES + len {
        return Err(WireError::Length);
    }
    let capture_host_ms = f64::from_le_bytes(b[8..16].try_into().unwrap());
    let sample_index = f64::from_le_bytes(b[16..24].try_into().unwrap());
    if !capture_host_ms.is_finite() || !sample_index.is_finite() {
        return Err(WireError::NonFinite);
    }
    Ok(WirePacket {
        seq: u32::from_le_bytes(b[4..8].try_into().unwrap()),
        capture_host_ms,
        sample_index,
        silence: b[3] & 1 != 0,
        payload: b[WIRE_HEADER_BYTES..].to_vec(),
    })
}

/// Raw interleaved f32le payload (test codec; Opus replaces this in production).
pub fn pcm_payload(samples: &[f32]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(frames: usize, start: usize) -> Vec<f32> {
        let mut v = Vec::with_capacity(frames * CHANNELS);
        for i in start..start + frames {
            let s =
                0.5 * (2.0 * std::f32::consts::PI * 200.0 * i as f32 / SAMPLE_RATE as f32).sin();
            v.push(s);
            v.push(s);
        }
        v
    }

    #[test]
    fn cuts_exact_20ms_frames_and_carries_the_remainder() {
        let mut p = Packetizer::new();
        let a = p.push(&tone(1000, 0), 1000.0);
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].samples.len(), FRAME_SAMPLES * CHANNELS);
        assert_eq!(p.buffered_samples(), 40);
        let b = p.push(&tone(1880, 1000), 1000.0 + 1000.0 / 48.0);
        assert_eq!(b.len(), 2); // 40 + 1880 = 1920
        assert_eq!(p.buffered_samples(), 0);
        // contiguous content across the boundary
        let all: Vec<f32> = a
            .iter()
            .chain(b.iter())
            .flat_map(|f| f.samples.clone())
            .collect();
        assert_eq!(all, tone(2880, 0));
    }

    #[test]
    fn seq_and_sample_index_are_contiguous_and_capture_time_is_exact() {
        let mut p = Packetizer::new();
        let mut frames = Vec::new();
        let mut t = 5000.0;
        let mut i = 0usize;
        // jittery OS chunk sizes
        for n in [333usize, 1, 960, 4800, 17, 2000, 960] {
            frames.extend(p.push(&tone(n, i), t));
            i += n;
            t += n as f64 * 1000.0 / 48_000.0;
        }
        assert!(frames.len() >= 8);
        for (k, f) in frames.iter().enumerate() {
            assert_eq!(f.seq, k as u32);
            assert_eq!(f.sample_index, (k * FRAME_SAMPLES) as u64);
            assert!(
                (f.capture_host_ms - (5000.0 + k as f64 * 20.0)).abs() < 1e-6,
                "k={k} {}",
                f.capture_host_ms
            );
            assert!(!f.silence && !f.discontinuity);
        }
    }

    #[test]
    fn capture_time_ignores_os_callback_timing_noise() {
        // The OS reports slightly noisy host times; stamps must still be exact multiples of 20 ms.
        let mut p = Packetizer::new();
        let mut frames = Vec::new();
        let noise = [0.0, 3.1, -2.2, 4.9, -4.0, 0.7];
        for (k, n) in noise.iter().enumerate() {
            frames.extend(p.push(&tone(960, k * 960), 100.0 + k as f64 * 20.0 + n));
        }
        for (k, f) in frames.iter().enumerate() {
            assert!((f.capture_host_ms - (100.0 + k as f64 * 20.0)).abs() < 1e-6);
        }
        assert!(frames.iter().all(|f| !f.discontinuity));
    }

    #[test]
    fn a_long_stall_reanchors_the_timeline_and_flags_a_discontinuity() {
        let mut p = Packetizer::new();
        let a = p.push(&tone(960, 0), 1000.0);
        assert_eq!(a.len(), 1);
        // device stalled 2 s, then resumed
        let b = p.push(&tone(960, 960), 1020.0 + 2000.0);
        assert_eq!(b.len(), 1);
        assert!(b[0].discontinuity);
        assert_eq!(b[0].seq, 1); // seq keeps counting
        assert!((b[0].capture_host_ms - 3020.0).abs() < 1e-6);
        assert_eq!(b[0].sample_index, 960);
    }

    #[test]
    fn silence_frames_continue_the_timeline() {
        let mut p = Packetizer::new();
        p.push(&tone(960, 0), 1000.0);
        let s = p.push_silence(3);
        assert_eq!(s.len(), 3);
        assert!(s
            .iter()
            .all(|f| f.silence && f.samples.iter().all(|v| *v == 0.0)));
        assert_eq!(s.iter().map(|f| f.seq).collect::<Vec<_>>(), vec![1, 2, 3]);
        assert!((s[2].capture_host_ms - 1060.0).abs() < 1e-6);
        let next = p.push(&tone(960, 4 * 960), 1080.0);
        assert_eq!(next[0].seq, 4);
        assert!((next[0].capture_host_ms - 1080.0).abs() < 1e-6);
    }

    #[test]
    fn seq_wraps_at_u32_max() {
        let mut p = Packetizer::new();
        p.set_seq_for_test(u32::MAX - 1);
        let f = p.push(&tone(960 * 3, 0), 0.0);
        assert_eq!(
            f.iter().map(|x| x.seq).collect::<Vec<_>>(),
            vec![u32::MAX - 1, u32::MAX, 0]
        );
    }

    // Golden bytes produced by packages/core/src/stream/FramePacket.ts encodeFramePacket.
    const TS_PACKET: &str = "5357010040e201000000004087d6324100000000804f62410400010203fa";
    const TS_SILENCE: &str = "53570101ffffffff000000000000144000000000000000000000";

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn wire_format_is_byte_identical_to_the_typescript_encoder() {
        let p = WirePacket {
            seq: 123_456,
            capture_host_ms: 1_234_567.25,
            sample_index: 9_600_000.0,
            silence: false,
            payload: vec![1, 2, 3, 250],
        };
        assert_eq!(encode_wire(&p).unwrap(), hex(TS_PACKET));
        let s = WirePacket {
            seq: u32::MAX,
            capture_host_ms: 5.0,
            sample_index: 0.0,
            silence: true,
            payload: vec![],
        };
        assert_eq!(encode_wire(&s).unwrap(), hex(TS_SILENCE));
    }

    #[test]
    fn wire_format_decodes_what_typescript_wrote() {
        assert_eq!(
            decode_wire(&hex(TS_PACKET)).unwrap().payload,
            vec![1, 2, 3, 250]
        );
        let s = decode_wire(&hex(TS_SILENCE)).unwrap();
        assert!(s.silence);
        assert_eq!(s.seq, u32::MAX);
        assert_eq!(WIRE_HEADER_BYTES, 26);
    }

    #[test]
    fn corrupt_packets_are_errors_never_panics() {
        let good = hex(TS_PACKET);
        assert_eq!(decode_wire(&good[..10]), Err(WireError::Truncated));
        assert_eq!(decode_wire(&[]), Err(WireError::Truncated));
        assert_eq!(decode_wire(&good[..good.len() - 1]), Err(WireError::Length));
        let mut bad = good.clone();
        bad[0] = 0;
        assert_eq!(decode_wire(&bad), Err(WireError::BadMagic));
        let mut ver = good.clone();
        ver[2] = 9;
        assert_eq!(decode_wire(&ver), Err(WireError::Version(9)));
        let mut extra = good.clone();
        extra.extend([0, 0, 0]);
        assert_eq!(decode_wire(&extra), Err(WireError::Length));
        let mut nan = good.clone();
        nan[8..16].copy_from_slice(&f64::NAN.to_le_bytes());
        assert_eq!(decode_wire(&nan), Err(WireError::NonFinite));
        let big = WirePacket {
            seq: 0,
            capture_host_ms: 0.0,
            sample_index: 0.0,
            silence: false,
            payload: vec![0; 70_000],
        };
        assert_eq!(encode_wire(&big), Err(WireError::TooLarge));
    }

    #[test]
    fn pcm_payload_roundtrips_f32le() {
        let b = pcm_payload(&[0.5, -0.25]);
        assert_eq!(b.len(), 8);
        assert_eq!(f32::from_le_bytes(b[0..4].try_into().unwrap()), 0.5);
        assert_eq!(f32::from_le_bytes(b[4..8].try_into().unwrap()), -0.25);
    }

    #[test]
    fn encoding_rejects_non_finite_timestamps_like_the_decoders_do() {
        for (ms, idx) in [
            (f64::NAN, 0.0),
            (0.0, f64::INFINITY),
            (f64::NEG_INFINITY, 1.0),
        ] {
            let p = WirePacket {
                seq: 1,
                capture_host_ms: ms,
                sample_index: idx,
                silence: true,
                payload: vec![],
            };
            assert_eq!(encode_wire(&p), Err(WireError::NonFinite));
        }
    }
}
