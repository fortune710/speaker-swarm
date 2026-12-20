//! Nearby rooms heard over Bluetooth (the desktop as a viewer).

use crate::api::{BtError, BtLinkApi};
use crate::ids::{parse_advert_uuid, resolve_code_from_hash, AdvertMode};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::Instant;

const PRUNE_TICK: Duration = Duration::from_secs(1);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NearbyRoom {
    pub code: String,
    pub mode: AdvertMode,
    pub rssi: i16,
}

type Seen = Arc<Mutex<HashMap<String, (NearbyRoom, Instant)>>>;

pub struct NearbyScanner {
    api: Arc<dyn BtLinkApi>,
    seen: Seen,
    ttl: Duration,
    running: AtomicBool,
    stop: watch::Sender<bool>,
}

impl NearbyScanner {
    /// `on_change` fires when a room appears, disappears or changes mode.
    /// Must be called inside a tokio runtime.
    pub fn start(
        api: Arc<dyn BtLinkApi>,
        ttl: Duration,
        on_change: impl Fn() + Send + Sync + 'static,
    ) -> Result<Self, BtError> {
        api.start_scan()?;
        let seen: Seen = Arc::default();
        let (stop, mut stop_rx) = watch::channel(false);
        let (task_seen, task_api) = (seen.clone(), api.clone());
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(PRUNE_TICK);
            loop {
                tokio::select! {
                    _ = stop_rx.wait_for(|s| *s) => break,
                    _ = tick.tick() => {
                        let now = Instant::now();
                        let mut m = task_seen.lock().unwrap();
                        let before = m.len();
                        m.retain(|_, (_, at)| now.duration_since(*at) < ttl);
                        let changed = m.len() != before;
                        drop(m);
                        if changed {
                            on_change();
                        }
                    }
                    s = task_api.next_sighting() => {
                        let Some(s) = s else { break };
                        let Some((hash, mode)) = parse_advert_uuid(&s.service_uuid) else { continue };
                        let Some(code) = resolve_code_from_hash(hash) else { continue };
                        let room = NearbyRoom { code: code.clone(), mode, rssi: s.rssi };
                        let changed = {
                            let mut m = task_seen.lock().unwrap();
                            let prev = m.insert(code, (room, Instant::now()));
                            prev.map_or(true, |(p, _)| p.mode != mode)
                        };
                        if changed {
                            on_change();
                        }
                    }
                }
            }
        });
        Ok(Self {
            api,
            seen,
            ttl,
            running: AtomicBool::new(true),
            stop,
        })
    }

    /// Rooms seen within the TTL, strongest signal first.
    pub fn rooms(&self) -> Vec<NearbyRoom> {
        let now = Instant::now();
        let mut v: Vec<NearbyRoom> = self
            .seen
            .lock()
            .unwrap()
            .values()
            .filter(|(_, at)| now.duration_since(*at) < self.ttl)
            .map(|(r, _)| r.clone())
            .collect();
        v.sort_by(|a, b| b.rssi.cmp(&a.rssi).then_with(|| a.code.cmp(&b.code)));
        v
    }

    /// Idempotent.
    pub fn stop(&self) {
        if self.running.swap(false, Ordering::SeqCst) {
            self.api.stop_scan();
            self.stop.send_replace(true);
        }
    }
}

impl Drop for NearbyScanner {
    fn drop(&mut self) {
        self.stop();
    }
}
