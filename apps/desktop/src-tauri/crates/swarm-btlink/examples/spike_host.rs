//! Hardware spike, host side (docs/bluetooth-link-spike.md).
//!
//! `cargo run -p swarm-btlink --example spike_host -- [CODE]`
//!
//! Advertises a Bluetooth room, waits for a central to subscribe, then sends
//! numbered frames in three phases and prints what the radio accepted:
//!   1. paced 16 KB/s  (320 B every 20 ms)  for 10 s
//!   2. paced  8 KB/s  (160 B every 20 ms)  for 10 s
//!   3. as fast as the radio takes it       for 20 s
//!
//! Each frame is `[seq u32 BE][host send time ms u64 BE][padding]`.
//!
//! This measures the host side only: bytes the OS accepted and how often it
//! pushed back. "Accepted" is not "delivered": loss and one-way latency need the
//! receiving end to count sequence numbers (see the doc). Any BLE tool that can
//! subscribe to `5357524d-5350-4b52-8000-00000000fff2` is enough to connect.

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use swarm_btlink::platform::default_api;
use swarm_btlink::{advert_uuid, encode, AdvertMode, Frame, FrameKind};

fn frame(seq: u32, size: usize) -> Vec<u8> {
    let mut p = vec![0u8; size.max(12)];
    p[..4].copy_from_slice(&seq.to_be_bytes());
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    p[4..12].copy_from_slice(&ms.to_be_bytes());
    encode(&Frame {
        kind: FrameKind::Binary,
        payload: p,
    })
    .unwrap()
}

#[tokio::main]
async fn main() {
    let code = std::env::args().nth(1).unwrap_or_else(|| "SPIK".into());
    let api = default_api();
    if !api.supported() {
        eprintln!("no Bluetooth backend on this OS");
        std::process::exit(2);
    }
    let uuid = advert_uuid(&code, AdvertMode::Bluetooth);
    if let Err(e) = api.start_advertising(&uuid, 0) {
        eprintln!("cannot advertise: {e}");
        std::process::exit(1);
    }
    println!("advertising {uuid} (room {code}); connect a central and subscribe to fff2");
    let Some(conn) = api.accept().await else {
        return;
    };
    println!("central {} mtu {}", conn.id(), conn.mtu());
    let mtu = conn.mtu().max(1);
    let (mut w, mut r) = conn.split();
    tokio::spawn(async move {
        while let Some(c) = r.read().await {
            println!("central wrote {} bytes", c.len());
        }
        println!("central left");
    });

    let mut seq = 0u32;
    for (name, size, pace, secs) in [
        ("paced 16 KB/s", 320usize, true, 10u64),
        ("paced 8 KB/s", 160, true, 10),
        ("flood", 480, false, 20),
    ] {
        let start = Instant::now();
        let (mut bytes, mut frames, mut stalls) = (0usize, 0u32, 0u32);
        let mut next = Instant::now();
        while start.elapsed() < Duration::from_secs(secs) {
            let bytes_out = frame(seq, size);
            let t = Instant::now();
            let mut failed = false;
            for chunk in bytes_out.chunks(mtu) {
                if w.write(chunk.to_vec()).await.is_err() {
                    failed = true;
                    break;
                }
            }
            if failed {
                println!("{name}: link dropped after {frames} frames");
                return;
            }
            if t.elapsed() > Duration::from_millis(40) {
                stalls += 1;
            }
            seq += 1;
            frames += 1;
            bytes += bytes_out.len();
            if pace {
                next += Duration::from_millis(20);
                tokio::time::sleep_until(tokio::time::Instant::from_std(next)).await;
            }
        }
        let s = start.elapsed().as_secs_f64();
        println!(
            "{name}: {frames} frames, {:.1} KB/s accepted, {stalls} stalls over 40 ms",
            bytes as f64 / 1000.0 / s
        );
    }
    api.stop_advertising();
}
