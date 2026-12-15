//! DEF-223: offline create/join, clock sync, capacity. Minimum LAN size is
//! ONE joiner plus the host (the Linear AC said 3; product decision: 1).
mod common;
use common::*;
use serde_json::json;
use std::time::Instant;

#[tokio::test]
async fn host_creates_room_and_one_node_joins_offline() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    assert_eq!(host.code.len(), 4);

    let node = join(&h, &host.code).await;
    let delta = recv_until(&mut host.ws, |v| {
        v["type"] == "presence.delta" && v["added"].is_array()
    })
    .await;
    assert_eq!(delta["added"][0]["nodeId"], node.id);
    assert_eq!(delta["added"][0]["role"], "node");
}

#[tokio::test]
async fn relay_message_reaches_the_one_joiner() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    let mut node = join(&h, &host.code).await;
    send(
        &mut host.ws,
        json!({"type": "relay", "to": node.id, "payload": {"hello": 1}}),
    )
    .await;
    let got = recv_type(&mut node.ws, "relay").await;
    assert_eq!(got["payload"]["hello"], 1);
}

#[tokio::test]
async fn clock_sync_rtt_median_under_5ms_on_loopback() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let host = create_room(&h).await;
    let mut node = join(&h, &host.code).await;
    let mut rtts = vec![];
    for i in 0..50 {
        let t = Instant::now();
        send(&mut node.ws, json!({"type": "clock.ping", "t0": i as f64})).await;
        let pong = recv_type(&mut node.ws, "clock.pong").await;
        assert_eq!(pong["t0"], i as f64);
        rtts.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    rtts.sort_by(|a, b| a.partial_cmp(b).unwrap());
    assert!(rtts[25] < 5.0, "median RTT {:.2} ms", rtts[25]);
}

#[tokio::test]
async fn thirty_nodes_receive_every_frame_and_the_31st_is_rejected() {
    let (h, _d) = start_relay(fast_cfg()).await;
    let mut host = create_room(&h).await;
    // maxNodes counts the host: 29 joiners fill the room.
    let mut nodes = vec![];
    for _ in 0..29 {
        nodes.push(join(&h, &host.code).await);
    }
    for seq in 0..20 {
        send(
            &mut host.ws,
            json!({"type": "relay", "to": "*", "payload": {"seq": seq}}),
        )
        .await;
    }
    for n in nodes.iter_mut() {
        for seq in 0..20 {
            let got = recv_type(&mut n.ws, "relay").await;
            assert_eq!(
                got["payload"]["seq"], seq,
                "frames arrive in order, none lost"
            );
        }
    }
    let mut extra = connect(&h).await;
    send(&mut extra, json!({"type": "room.join", "code": host.code})).await;
    let err = recv_type(&mut extra, "error").await;
    assert_eq!(err["code"], "ROOM_FULL");
}

/// Manual CPU bench: `cargo test -p swarm-relay -- --ignored cpu`. Watch CPU <50%.
#[tokio::test]
#[ignore = "manual: measure CPU with 30 nodes streaming live audio"]
async fn cpu_bench_thirty_nodes_streaming() {
    unimplemented!("documented in docs/lan-mode.md")
}
