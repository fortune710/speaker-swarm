//! The two live Opus streams: the normal one (128 kbps, WebSocket/LAN nodes) and a
//! 64 kbps one for Bluetooth-linked nodes (ADR 0005). Same 20 ms frames, same
//! sequence numbers and timestamps; the low-rate packets carry wire flag bit 1.

use crate::opus::{OpusError, OpusFrameEncoder};
use crate::packetizer::Frame;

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
pub fn wire_stream_kind(_bytes: &[u8]) -> Option<StreamKind> {
    unimplemented!()
}

pub struct DualEncoder {
    _normal: OpusFrameEncoder,
}

impl DualEncoder {
    /// `low_rate` starts the second encoder too.
    pub fn new(_low_rate: bool) -> Result<Self, OpusError> {
        unimplemented!()
    }

    /// Turn the Bluetooth stream on or off (it only costs CPU while a link exists).
    pub fn set_low_rate(&mut self, _on: bool) -> Result<(), OpusError> {
        unimplemented!()
    }

    /// Finished wire packets for one captured frame: the normal one, then the
    /// low-rate one when enabled. `offset_ms` maps capture time to the room clock.
    pub fn wire_packets(&mut self, _f: &Frame, _offset_ms: f64) -> Vec<(StreamKind, Vec<u8>)> {
        unimplemented!()
    }
}
