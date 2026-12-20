//! A Bluetooth link receives only the low-rate audio stream, a WebSocket link only
//! the normal one; anything that is not an audio packet reaches both.
mod common;
use common::*;
use futures_util::StreamExt;
use serde_json::json;
use std::time::Duration;
use swarm_relay::{audio_class, AudioClass, LinkKind, LinkMessage, MockLink};
use tokio_tungstenite::tungstenite::Message as WsMessage;

/// A 26-byte wire header (+ payload) as `FramePacket.ts` / `encode_wire` build it.
fn wire(flags: u8, seq: u32, payload: &[u8]) -> Vec<u8> {
    let mut v = vec![0x53, 0x57, 1, flags];
    v.extend_from_slice(&seq.to_le_bytes());
    v.extend_from_slice(&0f64.to_le_bytes());
    v.extend_from_slice(&0f64.to_le_bytes());
    v.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    v.extend_from_slice(payload);
    v
}

#[test]
fn classifies_wire_packets_by_the_flag_bit() {
    assert_eq!(audio_class(&wire(0, 1, &[1])), AudioClass::Normal);
    assert_eq!(
        audio_class(&wire(1, 1, &[])),
        AudioClass::Normal,
        "silence, normal"
    );
    assert_eq!(audio_class(&wire(2, 1, &[1])), AudioClass::LowRate);
    assert_eq!(
        audio_class(&wire(3, 1, &[])),
        AudioClass::LowRate,
        "silence, low"
    );
    assert_eq!(audio_class(&[9, 8, 7]), AudioClass::Other);
    assert_eq!(audio_class(&[]), AudioClass::Other);
    assert_eq!(
        audio_class(&[0x53, 0x57, 1, 0]),
        AudioClass::Other,
        "truncated header"
    );
}

#[tokio::test]
async fn each_link_kind_gets_only_its_own_stream() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let mut ws_node = join(&h, &host.code).await;
    let (link, mut bt) = MockLink::pair(LinkKind::Bluetooth);
    h.attach_link(Box::new(link));
    bt.send(LinkMessage::Text(
        json!({"v": 1, "type": "room.join", "code": host.code}).to_string(),
    ));
    loop {
        if let Some(LinkMessage::Text(t)) = bt.recv().await {
            if t.contains("room.joined") {
                break;
            }
        }
    }

    use futures_util::SinkExt;
    let sends = [
        wire(0, 1, &[1; 10]),
        wire(2, 1, &[2; 5]),
        wire(0, 2, &[1; 10]),
        wire(2, 2, &[2; 5]),
        vec![0xEE], // not audio: both
    ];
    for s in &sends {
        host.ws.send(WsMessage::binary(s.clone())).await.unwrap();
    }

    let ws_got = tokio::time::timeout(Duration::from_secs(2), async {
        let mut got = vec![];
        while let Some(Ok(m)) = ws_node.ws.next().await {
            if let WsMessage::Binary(b) = m {
                let done = b == vec![0xEE];
                got.push(b);
                if done {
                    break;
                }
            }
        }
        got
    })
    .await
    .unwrap();
    assert_eq!(ws_got, vec![sends[0].clone(), sends[2].clone(), vec![0xEE]]);

    let bt_got = tokio::time::timeout(Duration::from_secs(2), async {
        let mut got = vec![];
        while let Some(m) = bt.recv().await {
            if let LinkMessage::Binary(b) = m {
                let done = b == vec![0xEE];
                got.push(b);
                if done {
                    break;
                }
            }
        }
        got
    })
    .await
    .unwrap();
    assert_eq!(bt_got, vec![sends[1].clone(), sends[3].clone(), vec![0xEE]]);
}
