//! The two live Opus streams: the normal one (128 kbps, WebSocket/LAN nodes) and a
//! 64 kbps one for Bluetooth-linked nodes (ADR 0005). Same 20 ms frames, same
//! sequence numbers and timestamps; the low-rate packets carry wire flag bit 1.

use crate::opus::{OpusError, OpusFrameEncoder};
use crate::packetizer::{encode_wire, Frame, WirePacket, WIRE_HEADER_BYTES};

pub const NORMAL_BITRATE: i32 = 128_000;
pub const BLUETOOTH_BITRATE: i32 = 64_000;
/// Wire header flag byte (offset 3): bit 0 is silence, bit 1 marks the low-rate stream.
pub const FLAG_LOW_RATE: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamKind {
    Normal,
    LowRate,
}

impl StreamKind {
    pub fn bitrate(self) -> i32 {
        match self {
            StreamKind::Normal => NORMAL_BITRATE,
            StreamKind::LowRate => BLUETOOTH_BITRATE,
        }
    }
}

/// Which stream a wire packet belongs to; `None` when it is not a wire packet.
pub fn wire_stream_kind(bytes: &[u8]) -> Option<StreamKind> {
    if bytes.len() < WIRE_HEADER_BYTES || bytes[0] != 0x53 || bytes[1] != 0x57 {
        return None;
    }
    Some(if bytes[3] & FLAG_LOW_RATE != 0 {
        StreamKind::LowRate
    } else {
        StreamKind::Normal
    })
}

pub struct DualEncoder {
    normal: OpusFrameEncoder,
    low: Option<OpusFrameEncoder>,
}

impl DualEncoder {
    /// `low_rate` starts the second encoder too.
    pub fn new(low_rate: bool) -> Result<Self, OpusError> {
        Ok(Self {
            normal: OpusFrameEncoder::new(NORMAL_BITRATE)?,
            low: low_rate
                .then(|| OpusFrameEncoder::new(BLUETOOTH_BITRATE))
                .transpose()?,
        })
    }

    /// Turn the Bluetooth stream on or off (it only costs CPU while a link exists).
    pub fn set_low_rate(&mut self, on: bool) -> Result<(), OpusError> {
        match (on, self.low.is_some()) {
            (true, false) => self.low = Some(OpusFrameEncoder::new(BLUETOOTH_BITRATE)?),
            (false, true) => self.low = None,
            _ => {}
        }
        Ok(())
    }

    pub fn low_rate_enabled(&self) -> bool {
        self.low.is_some()
    }

    /// Finished wire packets for one captured frame: the normal one, then the
    /// low-rate one when enabled. `offset_ms` maps capture time to the room clock.
    /// A frame that fails to encode is dropped from that stream only (the node
    /// conceals it).
    pub fn wire_packets(&mut self, f: &Frame, offset_ms: f64) -> Vec<(StreamKind, Vec<u8>)> {
        let mut out = Vec::with_capacity(2);
        let encoders = [
            (StreamKind::Normal, Some(&mut self.normal)),
            (StreamKind::LowRate, self.low.as_mut()),
        ];
        for (kind, enc) in encoders {
            let Some(enc) = enc else { continue };
            let payload = if f.silence {
                Vec::new()
            } else {
                match enc.encode(&f.samples) {
                    Ok(p) => p,
                    Err(_) => continue,
                }
            };
            let pkt = WirePacket {
                seq: f.seq,
                capture_host_ms: f.capture_host_ms + offset_ms,
                sample_index: f.sample_index as f64,
                silence: f.silence,
                payload,
            };
            let Ok(mut bytes) = encode_wire(&pkt) else {
                continue;
            };
            if kind == StreamKind::LowRate {
                bytes[3] |= FLAG_LOW_RATE;
            }
            out.push((kind, bytes));
        }
        out
    }
}
