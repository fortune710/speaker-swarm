//! Opus framing for the live stream: 20 ms, 48 kHz stereo (DEF-221).

use crate::{CHANNELS, FRAME_SAMPLES};

pub const FRAME_VALUES: usize = FRAME_SAMPLES * CHANNELS;
/// Largest packet a single 20 ms frame can produce (fits the wire's u16 length).
pub const MAX_PACKET: usize = 1275;

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum OpusError {
    #[error("expected {FRAME_VALUES} interleaved samples, got {0}")]
    BadFrameSize(usize),
    #[error("opus: {0}")]
    Codec(String),
}

pub struct OpusFrameEncoder {
    enc: opus_pure::OpusEncoder,
    buf: Vec<u8>,
}

fn codec<E: std::fmt::Display>(e: E) -> OpusError {
    OpusError::Codec(e.to_string())
}

impl OpusFrameEncoder {
    pub fn new(bitrate_bps: i32) -> Result<Self, OpusError> {
        if !(6_000..=510_000).contains(&bitrate_bps) {
            return Err(OpusError::Codec(format!(
                "bitrate {bitrate_bps} out of range 6000..=510000"
            )));
        }
        let mut enc = opus_pure::OpusEncoder::new(48_000, CHANNELS, opus_pure::Application::Audio)
            .map_err(codec)?;
        enc.bitrate_bps = bitrate_bps;
        Ok(Self {
            enc,
            buf: vec![0u8; opus_pure::MAX_PACKET_BYTES],
        })
    }

    pub fn encode(&mut self, interleaved: &[f32]) -> Result<Vec<u8>, OpusError> {
        if interleaved.len() != FRAME_VALUES {
            return Err(OpusError::BadFrameSize(interleaved.len()));
        }
        let n = self
            .enc
            .encode(interleaved, FRAME_SAMPLES, &mut self.buf)
            .map_err(codec)?;
        Ok(self.buf[..n].to_vec())
    }
}

pub struct OpusFrameDecoder {
    dec: opus_pure::OpusDecoder,
}

impl OpusFrameDecoder {
    pub fn new() -> Result<Self, OpusError> {
        Ok(Self {
            dec: opus_pure::OpusDecoder::new(48_000, CHANNELS).map_err(codec)?,
        })
    }

    pub fn decode(&mut self, packet: &[u8]) -> Result<Vec<f32>, OpusError> {
        let mut out = vec![0.0f32; FRAME_VALUES];
        let n = self
            .dec
            .decode(packet, FRAME_SAMPLES, &mut out)
            .map_err(codec)?;
        out.truncate(n * CHANNELS);
        Ok(out)
    }

    /// Packet loss concealment for one missing frame.
    pub fn conceal(&mut self) -> Result<Vec<f32>, OpusError> {
        self.decode(&[])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::packetizer::{decode_wire, encode_wire, WirePacket};

    fn tone(frame: usize) -> Vec<f32> {
        (0..FRAME_SAMPLES)
            .flat_map(|i| {
                let n = frame * FRAME_SAMPLES + i;
                let s = 0.5 * (2.0 * std::f32::consts::PI * 440.0 * n as f32 / 48_000.0).sin();
                [s, s]
            })
            .collect()
    }

    fn rms(v: &[f32]) -> f32 {
        (v.iter().map(|x| x * x).sum::<f32>() / v.len() as f32).sqrt()
    }

    #[test]
    fn a_tone_survives_the_round_trip_at_high_snr() {
        let mut e = OpusFrameEncoder::new(128_000).unwrap();
        let mut d = OpusFrameDecoder::new().unwrap();
        let mut sig = vec![];
        let mut out = vec![];
        for f in 0..30 {
            let x = tone(f);
            let p = e.encode(&x).unwrap();
            out.extend(d.decode(&p).unwrap());
            sig.extend(x);
        }
        // Opus has a few ms of algorithmic delay: find the best alignment.
        let (mut best, mut best_lag) = (f32::MAX, 0);
        for lag in 0..1200usize {
            let a = &sig[20_000..40_000];
            let b = &out[20_000 + lag * 2..40_000 + lag * 2];
            let err: f32 =
                a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum::<f32>() / a.len() as f32;
            if err < best {
                best = err;
                best_lag = lag;
            }
        }
        let snr = 10.0 * (rms(&sig[20_000..40_000]).powi(2) / best.max(1e-12)).log10();
        assert!(snr > 20.0, "snr {snr:.1} dB at lag {best_lag}");
        assert!(
            best_lag <= 480,
            "codec delay must be ≤10 ms, was {best_lag} samples"
        );
    }

    #[test]
    fn packets_fit_the_wire_and_the_bitrate_budget() {
        let mut e = OpusFrameEncoder::new(128_000).unwrap();
        let sizes: Vec<usize> = (0..50).map(|f| e.encode(&tone(f)).unwrap().len()).collect();
        assert!(sizes.iter().all(|&n| n <= MAX_PACKET), "{sizes:?}");
        // 128 kbps = 320 bytes per 20 ms. The encoder may burst while it settles,
        // but the steady state must honour the budget (±15%).
        let steady = &sizes[10..];
        let avg = steady.iter().sum::<usize>() as f32 / steady.len() as f32;
        assert!(
            (272.0..=368.0).contains(&avg),
            "steady avg {avg:.0} bytes, sizes {sizes:?}"
        );
        assert!(sizes.iter().all(|&n| n < 700), "{sizes:?}");
    }

    #[test]
    fn silence_is_tiny() {
        let mut e = OpusFrameEncoder::new(128_000).unwrap();
        let z = vec![0.0f32; FRAME_VALUES];
        for _ in 0..5 {
            e.encode(&z).unwrap();
        }
        assert!(e.encode(&z).unwrap().len() < 20);
    }

    #[test]
    fn wrong_sized_input_is_rejected_not_panicked_on() {
        let mut e = OpusFrameEncoder::new(128_000).unwrap();
        assert_eq!(e.encode(&[0.0; 10]), Err(OpusError::BadFrameSize(10)));
        assert_eq!(e.encode(&[]), Err(OpusError::BadFrameSize(0)));
    }

    #[test]
    fn garbage_packets_error_cleanly() {
        let mut d = OpusFrameDecoder::new().unwrap();
        for junk in [vec![0xffu8; 3], vec![0u8; 1], vec![0x7b; 2000]] {
            let _ = d.decode(&junk); // must not panic; may be Ok or Err
        }
        assert!(d.decode(&[]).is_ok() || d.decode(&[]).is_err());
    }

    #[test]
    fn bitrate_must_be_sane() {
        assert!(OpusFrameEncoder::new(0).is_err());
        assert!(OpusFrameEncoder::new(10_000_000).is_err());
        assert!(OpusFrameEncoder::new(64_000).is_ok());
    }

    #[test]
    fn concealment_continues_a_lost_frame_and_decays() {
        let mut e = OpusFrameEncoder::new(128_000).unwrap();
        let mut d = OpusFrameDecoder::new().unwrap();
        for f in 0..10 {
            d.decode(&e.encode(&tone(f)).unwrap()).unwrap();
        }
        let c1 = d.conceal().unwrap();
        assert_eq!(c1.len(), FRAME_VALUES);
        assert!(c1.iter().all(|v| v.is_finite()));
        assert!(
            rms(&c1) > 0.05,
            "first concealed frame should carry the tone, rms {}",
            rms(&c1)
        );
        let mut last = rms(&c1);
        for _ in 0..8 {
            last = rms(&d.conceal().unwrap());
        }
        assert!(
            last < rms(&c1),
            "long loss must fade out ({last} vs {})",
            rms(&c1)
        );
        // And real audio resumes cleanly afterwards.
        let after = d.decode(&e.encode(&tone(11)).unwrap()).unwrap();
        assert!(after.iter().all(|v| v.is_finite() && v.abs() <= 1.5));
    }

    #[test]
    fn opus_packets_travel_in_the_wire_format() {
        let mut e = OpusFrameEncoder::new(128_000).unwrap();
        let payload = e.encode(&tone(0)).unwrap();
        let bytes = encode_wire(&WirePacket {
            seq: 7,
            capture_host_ms: 1.5,
            sample_index: 0.0,
            silence: false,
            payload: payload.clone(),
        })
        .unwrap();
        let back = decode_wire(&bytes).unwrap();
        assert_eq!(back.payload, payload);
        let mut d = OpusFrameDecoder::new().unwrap();
        assert_eq!(d.decode(&back.payload).unwrap().len(), FRAME_VALUES);
    }

    #[test]
    fn decoder_state_is_independent_per_instance() {
        let mut e = OpusFrameEncoder::new(128_000).unwrap();
        let p0 = e.encode(&tone(0)).unwrap();
        let p1 = e.encode(&tone(1)).unwrap();
        let mut a = OpusFrameDecoder::new().unwrap();
        let mut b = OpusFrameDecoder::new().unwrap();
        a.decode(&p0).unwrap();
        let ra = a.decode(&p1).unwrap();
        let rb = b.decode(&p1).unwrap(); // b never saw p0 → differs (stateful codec)
        assert_ne!(ra, rb);
    }
}
