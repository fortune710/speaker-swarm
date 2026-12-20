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

impl FrameKind {
    fn from_u8(b: u8) -> Result<Self, FrameError> {
        match b {
            0 => Ok(FrameKind::Text),
            1 => Ok(FrameKind::Binary),
            other => Err(FrameError::UnknownType(other)),
        }
    }
}

/// Header plus payload as one byte string; the transport splits it into writes.
pub fn encode(frame: &Frame) -> Result<Vec<u8>, FrameError> {
    if frame.payload.len() > MAX_PAYLOAD {
        return Err(FrameError::Oversize(frame.payload.len()));
    }
    let mut out = Vec::with_capacity(HEADER_LEN + frame.payload.len());
    out.push(frame.kind as u8);
    out.extend_from_slice(&(frame.payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&frame.payload);
    Ok(out)
}

/// Streaming decoder: feed it chunks of any size. After an error it stays failed
/// (the link must be closed; there is no resynchronisation).
#[derive(Default)]
pub struct FrameDecoder {
    buf: Vec<u8>,
    failed: Option<FrameError>,
}

impl FrameDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<Frame>, FrameError> {
        if let Some(e) = &self.failed {
            return Err(e.clone());
        }
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        let mut pos = 0;
        loop {
            let rest = &self.buf[pos..];
            if rest.len() < HEADER_LEN {
                break;
            }
            // The header alone is enough to reject: never wait for (or buffer) a
            // payload that is already known to be invalid.
            let kind = FrameKind::from_u8(rest[0]);
            let len = u32::from_be_bytes([rest[1], rest[2], rest[3], rest[4]]) as usize;
            let checked = kind.and_then(|k| {
                if len > MAX_PAYLOAD {
                    Err(FrameError::Oversize(len))
                } else {
                    Ok(k)
                }
            });
            let kind = match checked {
                Ok(k) => k,
                Err(e) => return Err(self.fail(e)),
            };
            if rest.len() < HEADER_LEN + len {
                break;
            }
            let payload = rest[HEADER_LEN..HEADER_LEN + len].to_vec();
            if kind == FrameKind::Text && std::str::from_utf8(&payload).is_err() {
                return Err(self.fail(FrameError::InvalidUtf8));
            }
            out.push(Frame { kind, payload });
            pos += HEADER_LEN + len;
        }
        self.buf.drain(..pos);
        Ok(out)
    }

    fn fail(&mut self, e: FrameError) -> FrameError {
        self.buf = Vec::new();
        self.failed = Some(e.clone());
        e
    }
}
