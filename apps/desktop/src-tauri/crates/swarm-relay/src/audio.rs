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

pub fn audio_class(_data: &[u8]) -> AudioClass {
    unimplemented!()
}
