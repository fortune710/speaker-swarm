use swarm_btlink::{encode, Frame, FrameDecoder, FrameError, FrameKind, MAX_PAYLOAD};

fn text(s: &str) -> Frame {
    Frame {
        kind: FrameKind::Text,
        payload: s.as_bytes().to_vec(),
    }
}
fn bin(b: &[u8]) -> Frame {
    Frame {
        kind: FrameKind::Binary,
        payload: b.to_vec(),
    }
}

#[test]
fn encodes_type_big_endian_length_and_payload() {
    assert_eq!(
        encode(&text("hello")).unwrap(),
        vec![0, 0, 0, 0, 5, b'h', b'e', b'l', b'l', b'o']
    );
    assert_eq!(
        encode(&bin(&[1, 2, 3])).unwrap(),
        vec![1, 0, 0, 0, 3, 1, 2, 3]
    );
    let big = encode(&bin(&vec![7; 258])).unwrap();
    assert_eq!(&big[..5], &[1, 0, 0, 1, 2], "258 = 0x0102 big-endian");
}

#[test]
fn max_payload_is_64_kib_and_one_more_is_rejected() {
    assert_eq!(MAX_PAYLOAD, 65536);
    assert!(encode(&bin(&vec![0; 65536])).is_ok());
    assert_eq!(
        encode(&bin(&vec![0; 65537])).unwrap_err(),
        FrameError::Oversize(65537)
    );
}

#[test]
fn empty_payload_round_trips() {
    let mut d = FrameDecoder::new();
    assert_eq!(d.push(&encode(&text("")).unwrap()).unwrap(), vec![text("")]);
}

#[test]
fn reassembles_byte_by_byte_including_a_split_header() {
    let frames = vec![text("{\"v\":1}"), bin(&[9; 300]), text("ünï"), bin(&[])];
    let bytes: Vec<u8> = frames.iter().flat_map(|f| encode(f).unwrap()).collect();
    let mut d = FrameDecoder::new();
    let mut out = vec![];
    for b in &bytes {
        out.extend(d.push(std::slice::from_ref(b)).unwrap());
    }
    assert_eq!(out, frames);
}

#[test]
fn reassembles_across_arbitrary_chunk_sizes() {
    let frames: Vec<Frame> = (0..40)
        .map(|i| {
            if i % 2 == 0 {
                text(&format!("message number {i}"))
            } else {
                bin(&vec![i as u8; 100 + i * 37])
            }
        })
        .collect();
    let bytes: Vec<u8> = frames.iter().flat_map(|f| encode(f).unwrap()).collect();
    for mtu in [1usize, 2, 3, 5, 7, 20, 23, 185, 512, 4096, 100_000] {
        let mut d = FrameDecoder::new();
        let mut out = vec![];
        for c in bytes.chunks(mtu) {
            out.extend(d.push(c).unwrap());
        }
        assert_eq!(out, frames, "mtu {mtu}");
    }
    // Irregular chunking (deterministic pseudo-random sizes).
    let mut d = FrameDecoder::new();
    let (mut out, mut i, mut x) = (vec![], 0usize, 12345u32);
    while i < bytes.len() {
        x = x.wrapping_mul(1664525).wrapping_add(1013904223);
        let n = 1 + (x >> 16) as usize % 61;
        let end = (i + n).min(bytes.len());
        out.extend(d.push(&bytes[i..end]).unwrap());
        i = end;
    }
    assert_eq!(out, frames);
}

#[test]
fn two_frames_in_one_chunk() {
    let mut bytes = encode(&text("a")).unwrap();
    bytes.extend(encode(&bin(&[1])).unwrap());
    assert_eq!(
        FrameDecoder::new().push(&bytes).unwrap(),
        vec![text("a"), bin(&[1])]
    );
}

#[test]
fn unknown_type_is_rejected_as_soon_as_the_header_is_seen() {
    let mut d = FrameDecoder::new();
    assert_eq!(
        d.push(&[2, 0, 0, 0, 1]).unwrap_err(),
        FrameError::UnknownType(2)
    );
}

#[test]
fn oversize_length_is_rejected_before_the_payload_arrives() {
    let mut d = FrameDecoder::new();
    let len = (MAX_PAYLOAD as u32 + 1).to_be_bytes();
    let hdr = [1, len[0], len[1], len[2], len[3]];
    assert_eq!(
        d.push(&hdr).unwrap_err(),
        FrameError::Oversize(MAX_PAYLOAD + 1)
    );
    // A huge length must not make the decoder wait or allocate.
    let mut d = FrameDecoder::new();
    assert!(matches!(
        d.push(&[0, 0xff, 0xff, 0xff, 0xff]).unwrap_err(),
        FrameError::Oversize(_)
    ));
}

#[test]
fn a_failed_decoder_stays_failed() {
    let mut d = FrameDecoder::new();
    assert!(d.push(&[9, 0, 0, 0, 0]).is_err());
    assert!(d.push(&encode(&text("ok")).unwrap()).is_err());
}

#[test]
fn invalid_utf8_text_is_rejected_but_binary_is_not_checked() {
    let mut d = FrameDecoder::new();
    assert_eq!(
        d.push(&[0, 0, 0, 0, 2, 0xff, 0xfe]).unwrap_err(),
        FrameError::InvalidUtf8
    );
    let mut d = FrameDecoder::new();
    assert_eq!(
        d.push(&[1, 0, 0, 0, 2, 0xff, 0xfe]).unwrap(),
        vec![bin(&[0xff, 0xfe])]
    );
}
