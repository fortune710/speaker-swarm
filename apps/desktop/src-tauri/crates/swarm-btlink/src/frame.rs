//! `[type:u8][len:u32 big-endian][payload]`, max payload 64 KiB (ADR 0005).

pub const MAX_PAYLOAD: usize = 64 * 1024;
pub const HEADER_LEN: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FrameKind {
    Text = 0,
    Binary = 1,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub kind: FrameKind,
    pub payload: Vec<u8>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq, Clone)]
pub enum FrameError {
    #[error("payload of {0} bytes exceeds the 64 KiB limit")]
    Oversize(usize),
    #[error("unknown frame type {0}")]
    UnknownType(u8),
    #[error("text frame is not valid UTF-8")]
    InvalidUtf8,
}

/// Header plus payload as one byte string; the transport splits it into writes.
pub fn encode(_frame: &Frame) -> Result<Vec<u8>, FrameError> {
    unimplemented!()
}

/// Streaming decoder: feed it chunks of any size. After an error it stays failed
/// (the link must be closed; there is no resynchronisation).
#[derive(Default)]
pub struct FrameDecoder {}

impl FrameDecoder {
    pub fn new() -> Self {
        Self {}
    }

    pub fn push(&mut self, _chunk: &[u8]) -> Result<Vec<Frame>, FrameError> {
        unimplemented!()
    }
}
