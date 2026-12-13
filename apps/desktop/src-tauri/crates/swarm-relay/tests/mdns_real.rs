//! Real mDNS between two instances on one machine. Needs multicast, so it is
//! ignored by default: `cargo test -p swarm-relay -- --ignored mdns`.
use std::time::{Duration, Instant};
use swarm_relay::{lan_ipv4s, Discovery, LanRoom, MdnsDiscovery};

fn room(code: &str) -> LanRoom {
    // mDNS announces on real interfaces, so loopback would never be seen.
    let host = lan_ipv4s()
        .first()
        .expect("a private LAN address")
        .to_string();
    LanRoom {
        name: "Living room".into(),
        code: code.into(),
        host,
        port: 8443,
    }
}

fn wait_until(limit: Duration, mut f: impl FnMut() -> bool) -> Option<Duration> {
    let t = Instant::now();
    while t.elapsed() < limit {
        if f() {
            return Some(t.elapsed());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    None
}

#[test]
#[ignore = "needs multicast; run locally and in the OS CI matrix"]
fn mdns_second_instance_sees_room_within_3s_and_it_disappears_within_10s() {
    let a = MdnsDiscovery::new().expect("daemon a");
    let b = MdnsDiscovery::new().expect("daemon b");
    a.advertise(room("ABCD"));
    let seen = wait_until(Duration::from_secs(3), || {
        b.rooms().iter().any(|r| r.code == "ABCD")
    });
    assert!(seen.is_some(), "B did not see A's room within 3 s");
    let r = b.rooms().into_iter().find(|r| r.code == "ABCD").unwrap();
    assert_eq!((r.name.as_str(), r.port), ("Living room", 8443));

    a.withdraw("ABCD");
    let gone = wait_until(Duration::from_secs(10), || {
        b.rooms().iter().all(|r| r.code != "ABCD")
    });
    assert!(gone.is_some(), "room still listed 10 s after withdraw");
}
