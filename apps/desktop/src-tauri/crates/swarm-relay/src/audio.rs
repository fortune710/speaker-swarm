//! Which live stream a binary frame belongs to, read from the wire header
//! (`packages/core/src/stream/FramePacket.ts`): magic `SW` at 0, flags at 3.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AudioClass {
    /// Normal-rate audio: WebSocket links.
    Normal,
    /// 64 kbps audio: Bluetooth links.
    LowRate,
    /// Not an audio wire packet: delivered to everyone as is.
    Other,
}

/// Bit 1 of the flags byte marks the 64 kbps stream (bit 0 is silence).
pub fn audio_class(data: &[u8]) -> AudioClass {
    if data.len() < WIRE_HEADER_BYTES || data[0] != 0x53 || data[1] != 0x57 {
        return AudioClass::Other;
    }
    if data[3] & FLAG_LOW_RATE != 0 {
        AudioClass::LowRate
    } else {
        AudioClass::Normal
    }
}

// Kept in step with `swarm-capture::streams` (a desktop test asserts they agree);
// the relay does not depend on the capture crate.
const WIRE_HEADER_BYTES: usize = 26;
const FLAG_LOW_RATE: u8 = 2;
