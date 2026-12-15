//! The web client validates every frame with zod and silently drops any that
//! fail. `id` and `displayName` are `string | undefined` there, so a JSON
//! `null` makes the whole frame vanish (the host sat on "Creating…" forever).
mod common;
use common::*;
use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

fn assert_no_nulls(v: &Value, path: &str) {
    match v {
        Value::Null => panic!("null at `{path}`: the web schema rejects it"),
        Value::Object(m) => m
            .iter()
            .for_each(|(k, x)| assert_no_nulls(x, &format!("{path}.{k}"))),
        Value::Array(a) => a
            .iter()
            .enumerate()
            .for_each(|(i, x)| assert_no_nulls(x, &format!("{path}[{i}]"))),
        _ => {}
    }
}

async fn next_json(ws: &mut Ws) -> Value {
    loop {
        if let Message::Text(t) = ws.next().await.unwrap().unwrap() {
            return serde_json::from_str(&t).unwrap();
        }
    }
}

#[tokio::test]
async fn room_created_and_presence_have_no_null_fields() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut ws = connect(&h).await;
    // No `id`, no `displayName`: what the web client's createRoom() sends.
    send(&mut ws, json!({"type": "room.create"})).await;
    for _ in 0..2 {
        let v = next_json(&mut ws).await;
        assert_no_nulls(&v, &v["type"].to_string());
    }
    h.stop().await;
}

#[tokio::test]
async fn joined_and_error_frames_have_no_null_fields() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = connect(&h).await;
    send(&mut host, json!({"type": "room.create"})).await;
    let created = next_json(&mut host).await;
    let code = created["code"].as_str().unwrap().to_owned();
    let mut node = connect(&h).await;
    send(&mut node, json!({"type": "room.join", "code": code})).await;
    let joined = next_json(&mut node).await;
    assert_eq!(joined["type"], "room.joined");
    assert_no_nulls(&joined, "room.joined");
    let mut stranger = connect(&h).await;
    send(&mut stranger, json!({"type": "room.join", "code": "ZZZZ"})).await;
    let e = next_json(&mut stranger).await;
    assert_eq!(e["type"], "error");
    assert_no_nulls(&e, "error");
    h.stop().await;
}
