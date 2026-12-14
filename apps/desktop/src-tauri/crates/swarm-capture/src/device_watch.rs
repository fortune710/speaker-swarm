//! Device-change recovery policy (pure, clock injected). Decides *when* to
//! restart capture after the default output changes, a device disappears,
//! the format changes, or the stream errors. The OS wrapper only executes the
//! returned [`Action`]s.
//!
//! Acceptance: switching the default output mid-capture recovers within 2 s
//! (DEF-219); Linux source switching and macOS aggregate changes use the same path.

#[derive(Debug, Clone, PartialEq)]
pub enum DeviceEvent {
    DefaultChanged(String),
    /// The device currently in use went away (backends only report the in-use device).
    Removed(String),
    Added(String),
    FormatChanged {
        rate: u32,
        channels: usize,
    },
    StreamError(String),
    /// First audio (or a silence heartbeat) arrived from the running stream.
    DataFlowing,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Start {
        device: Option<String>,
    },
    Restart {
        device: Option<String>,
    },
    Stop,
    /// Capture cannot start and retrying will not help; carries the backend's reason so the
    /// host sees the prerequisite to fix instead of an endless "reconnecting".
    Fail(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchState {
    Stopped,
    /// Capture requested/restarting; no data yet.
    Recovering,
    Capturing,
    /// Nothing to capture from; waiting for a device to appear.
    NoDevice,
}

#[derive(Debug, Clone)]
pub struct WatchConfig {
    /// Coalesce bursts of change notifications into one restart.
    pub debounce_ms: f64,
    /// After a removal, how long to wait for a replacement default before giving up.
    pub removal_grace_ms: f64,
    /// Re-issue a restart if no data flows within this long. Must comfortably
    /// exceed a legitimate device re-open (Bluetooth/USB can take ~1 s), or the
    /// watchdog restarts a healthy start forever.
    pub retry_ms: f64,
    /// Delay before restarting after a stream error.
    pub error_retry_ms: f64,
    pub max_retries: u32,
}

impl Default for WatchConfig {
    fn default() -> Self {
        Self {
            debounce_ms: 150.0,
            removal_grace_ms: 500.0,
            retry_ms: 1500.0,
            error_retry_ms: 500.0,
            max_retries: 3,
        }
    }
}

struct Pending {
    due: f64,
    device: Option<String>,
    /// A stream-error retry: it keeps spending the shared retry budget instead of refilling it.
    retry: bool,
}

pub struct DeviceWatch {
    cfg: WatchConfig,
    state: WatchState,
    pinned: bool,
    target: Option<String>,
    pending: Option<Pending>,
    removal_deadline: Option<f64>,
    awaiting_since: Option<f64>,
    retries: u32,
    backend_up: bool,
    recovery_started: Option<f64>,
    last_recovery: Option<f64>,
}

impl DeviceWatch {
    pub fn new(cfg: WatchConfig) -> Self {
        Self {
            cfg,
            state: WatchState::Stopped,
            pinned: false,
            target: None,
            pending: None,
            removal_deadline: None,
            awaiting_since: None,
            retries: 0,
            backend_up: false,
            recovery_started: None,
            last_recovery: None,
        }
    }

    /// `device = None` follows the system default; `Some(id)` pins a source.
    pub fn begin(&mut self, now: f64, device: Option<String>) -> Vec<Action> {
        self.pinned = device.is_some();
        self.target = device;
        self.pending = None;
        self.removal_deadline = None;
        self.state = WatchState::Recovering;
        self.recovery_started = Some(now);
        self.awaiting_since = Some(now);
        self.retries = 0;
        self.backend_up = true;
        vec![Action::Start {
            device: self.target.clone(),
        }]
    }

    pub fn stop(&mut self) -> Vec<Action> {
        self.state = WatchState::Stopped;
        self.pending = None;
        self.removal_deadline = None;
        self.awaiting_since = None;
        self.backend_up = false;
        vec![Action::Stop]
    }

    fn schedule(&mut self, due: f64, device: Option<String>) {
        self.pending = Some(Pending {
            due,
            device,
            retry: false,
        });
    }

    fn mark_recovering(&mut self, now: f64) {
        if self.state == WatchState::Capturing || self.state == WatchState::NoDevice {
            self.recovery_started = Some(now);
        }
        if self.state != WatchState::Stopped {
            self.state = WatchState::Recovering;
        }
    }

    pub fn on_event(&mut self, now: f64, ev: DeviceEvent) -> Vec<Action> {
        if self.state == WatchState::Stopped {
            return Vec::new();
        }
        match ev {
            DeviceEvent::DefaultChanged(d) => {
                if self.pinned {
                    return Vec::new();
                }
                self.removal_deadline = None;
                self.mark_recovering(now);
                self.schedule(now + self.cfg.debounce_ms, Some(d));
                Vec::new()
            }
            DeviceEvent::Removed(_) => {
                if self.pinned {
                    self.state = WatchState::NoDevice;
                    self.backend_up = false;
                    self.pending = None;
                    self.awaiting_since = None;
                    return vec![Action::Stop];
                }
                self.mark_recovering(now);
                self.awaiting_since = None;
                if self.pending.is_none() {
                    self.removal_deadline = Some(now + self.cfg.removal_grace_ms);
                }
                Vec::new()
            }
            DeviceEvent::Added(d) => {
                if self.state == WatchState::NoDevice
                    && (!self.pinned || self.target.as_deref() == Some(d.as_str()))
                {
                    self.schedule(now + self.cfg.debounce_ms, Some(d));
                }
                Vec::new()
            }
            DeviceEvent::FormatChanged { .. } => {
                self.mark_recovering(now);
                if self.pending.is_none() {
                    self.schedule(now + self.cfg.debounce_ms, self.target.clone());
                } else if let Some(p) = self.pending.as_mut() {
                    p.due = now + self.cfg.debounce_ms;
                }
                Vec::new()
            }
            DeviceEvent::StreamError(msg) => {
                if self.retries >= self.cfg.max_retries {
                    self.state = WatchState::NoDevice;
                    self.backend_up = false;
                    self.pending = None;
                    self.awaiting_since = None;
                    return vec![Action::Stop, Action::Fail(msg)];
                }
                self.retries += 1;
                self.mark_recovering(now);
                if self.pending.is_none() {
                    self.schedule(now + self.cfg.error_retry_ms, self.target.clone());
                    if let Some(p) = self.pending.as_mut() {
                        p.retry = true;
                    }
                }
                Vec::new()
            }
            DeviceEvent::DataFlowing => {
                if self.state == WatchState::Recovering
                    && self.pending.is_none()
                    && self.removal_deadline.is_none()
                {
                    self.state = WatchState::Capturing;
                    self.awaiting_since = None;
                    self.retries = 0;
                    if let Some(t) = self.recovery_started.take() {
                        self.last_recovery = Some(now - t);
                    }
                }
                Vec::new()
            }
        }
    }

    pub fn tick(&mut self, now: f64) -> Vec<Action> {
        if self.state == WatchState::Stopped {
            return Vec::new();
        }
        if let Some(deadline) = self.removal_deadline {
            if now >= deadline && self.pending.is_none() {
                self.removal_deadline = None;
                self.state = WatchState::NoDevice;
                self.backend_up = false;
                self.awaiting_since = None;
                return vec![Action::Stop];
            }
        }
        if self.pending.as_ref().is_some_and(|p| now >= p.due) {
            let p = self.pending.take().unwrap();
            let is_retry = p.retry;
            if p.device.is_some() || !self.pinned {
                self.target = p.device.or(self.target.take());
            }
            let action = if self.backend_up {
                Action::Restart {
                    device: self.target.clone(),
                }
            } else {
                Action::Start {
                    device: self.target.clone(),
                }
            };
            self.backend_up = true;
            self.state = WatchState::Recovering;
            self.recovery_started.get_or_insert(now);
            self.awaiting_since = Some(now);
            if !is_retry {
                self.retries = 0;
            }
            return vec![action];
        }
        if self.state == WatchState::Recovering {
            if let Some(since) = self.awaiting_since {
                if now - since >= self.cfg.retry_ms {
                    if self.retries < self.cfg.max_retries {
                        self.retries += 1;
                        self.awaiting_since = Some(now);
                        return vec![Action::Restart {
                            device: self.target.clone(),
                        }];
                    }
                    self.state = WatchState::NoDevice;
                    self.backend_up = false;
                    self.awaiting_since = None;
                    return vec![Action::Stop];
                }
            }
        }
        Vec::new()
    }

    pub fn state(&self) -> WatchState {
        self.state
    }

    pub fn device(&self) -> Option<&str> {
        self.target.as_deref()
    }

    /// How long the last recovery took, once it completed.
    pub fn last_recovery_ms(&self) -> Option<f64> {
        self.last_recovery
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn watching() -> DeviceWatch {
        let mut w = DeviceWatch::new(WatchConfig::default());
        assert_eq!(w.begin(0.0, None), vec![Action::Start { device: None }]);
        assert!(w.on_event(10.0, DeviceEvent::DataFlowing).is_empty());
        assert_eq!(w.state(), WatchState::Capturing);
        w
    }

    #[test]
    fn default_change_restarts_on_the_new_device_within_two_seconds() {
        let mut w = watching();
        assert!(w
            .on_event(1000.0, DeviceEvent::DefaultChanged("B".into()))
            .is_empty());
        assert_eq!(w.state(), WatchState::Recovering);
        assert!(w.tick(1100.0).is_empty()); // still debouncing
        assert_eq!(
            w.tick(1150.0),
            vec![Action::Restart {
                device: Some("B".into())
            }]
        );
        w.on_event(1400.0, DeviceEvent::DataFlowing);
        assert_eq!(w.state(), WatchState::Capturing);
        let took = w.last_recovery_ms().unwrap();
        assert!((took - 400.0).abs() < 1e-9, "{took}");
        assert!(took <= 2000.0);
    }

    #[test]
    fn a_burst_of_default_changes_causes_exactly_one_restart_to_the_last_device() {
        let mut w = watching();
        for (i, d) in ["B", "C", "B", "D", "E"].iter().enumerate() {
            w.on_event(
                1000.0 + i as f64 * 20.0,
                DeviceEvent::DefaultChanged((*d).into()),
            );
            assert!(w.tick(1000.0 + i as f64 * 20.0).is_empty());
        }
        assert_eq!(
            w.tick(1080.0 + 150.0),
            vec![Action::Restart {
                device: Some("E".into())
            }]
        );
        assert!(w.tick(1500.0 - 1.0).is_empty()); // not repeated
    }

    #[test]
    fn a_pinned_source_ignores_default_changes() {
        let mut w = DeviceWatch::new(WatchConfig::default());
        assert_eq!(
            w.begin(0.0, Some("A".into())),
            vec![Action::Start {
                device: Some("A".into())
            }]
        );
        w.on_event(5.0, DeviceEvent::DataFlowing);
        assert!(w
            .on_event(1000.0, DeviceEvent::DefaultChanged("B".into()))
            .is_empty());
        assert!(w.tick(2000.0).is_empty());
        assert_eq!(w.state(), WatchState::Capturing);
        assert_eq!(w.device(), Some("A"));
    }

    #[test]
    fn removal_with_no_replacement_goes_to_no_device_then_recovers_on_hot_plug() {
        let mut w = watching();
        w.on_event(1000.0, DeviceEvent::Removed("A".into()));
        assert!(w.tick(1400.0).is_empty()); // inside the grace window
        assert_eq!(w.tick(1500.0), vec![Action::Stop]);
        assert_eq!(w.state(), WatchState::NoDevice);
        w.on_event(3000.0, DeviceEvent::Added("C".into()));
        assert_eq!(
            w.tick(3150.0),
            vec![Action::Start {
                device: Some("C".into())
            }]
        );
        w.on_event(3300.0, DeviceEvent::DataFlowing);
        assert_eq!(w.state(), WatchState::Capturing);
    }

    #[test]
    fn removal_followed_by_a_new_default_never_enters_no_device() {
        let mut w = watching();
        w.on_event(1000.0, DeviceEvent::Removed("A".into()));
        w.on_event(1100.0, DeviceEvent::DefaultChanged("B".into()));
        assert_eq!(
            w.tick(1250.0),
            vec![Action::Restart {
                device: Some("B".into())
            }]
        );
        assert_ne!(w.state(), WatchState::NoDevice);
    }

    #[test]
    fn removing_a_pinned_device_is_no_device_immediately() {
        let mut w = DeviceWatch::new(WatchConfig::default());
        w.begin(0.0, Some("A".into()));
        w.on_event(5.0, DeviceEvent::DataFlowing);
        assert_eq!(
            w.on_event(1000.0, DeviceEvent::Removed("A".into())),
            vec![Action::Stop]
        );
        assert_eq!(w.state(), WatchState::NoDevice);
    }

    #[test]
    fn format_change_restarts_the_same_device() {
        let mut w = watching();
        w.on_event(
            2000.0,
            DeviceEvent::FormatChanged {
                rate: 44_100,
                channels: 6,
            },
        );
        assert_eq!(w.tick(2150.0), vec![Action::Restart { device: None }]);
    }

    #[test]
    fn a_restart_that_never_produces_data_is_retried_then_gives_up() {
        let mut w = watching();
        w.on_event(1000.0, DeviceEvent::DefaultChanged("B".into()));
        assert_eq!(
            w.tick(1150.0),
            vec![Action::Restart {
                device: Some("B".into())
            }]
        );
        assert!(w.tick(2600.0).is_empty()); // a slow-but-legitimate open is not interrupted
        assert_eq!(
            w.tick(2650.0),
            vec![Action::Restart {
                device: Some("B".into())
            }]
        ); // retry 1
        assert_eq!(
            w.tick(4150.0),
            vec![Action::Restart {
                device: Some("B".into())
            }]
        ); // retry 2
        assert_eq!(
            w.tick(5650.0),
            vec![Action::Restart {
                device: Some("B".into())
            }]
        ); // retry 3
        assert_eq!(w.tick(7150.0), vec![Action::Stop]);
        assert_eq!(w.state(), WatchState::NoDevice);
    }

    #[test]
    fn stream_error_restarts_after_the_retry_delay() {
        let mut w = watching();
        w.on_event(1000.0, DeviceEvent::StreamError("xrun".into()));
        assert!(w.tick(1400.0).is_empty());
        assert_eq!(w.tick(1500.0), vec![Action::Restart { device: None }]);
    }

    #[test]
    fn start_failures_spend_the_same_budget_as_no_data_timeouts() {
        // A start that fails synchronously every time (e.g. parec missing) must not retry
        // forever: the error retry may not refill the budget.
        let mut w = DeviceWatch::new(WatchConfig::default());
        w.begin(0.0, None);
        let mut t = 0.0;
        for _ in 0..3 {
            assert!(w
                .on_event(t, DeviceEvent::StreamError("no parec".into()))
                .is_empty());
            t += 500.0;
            assert_eq!(w.tick(t), vec![Action::Restart { device: None }]);
        }
        let end = w.on_event(t, DeviceEvent::StreamError("no parec".into()));
        assert_eq!(end, vec![Action::Stop, Action::Fail("no parec".into())]);
        assert_eq!(w.state(), WatchState::NoDevice);
        assert!(w.tick(t + 10_000.0).is_empty());
    }

    #[test]
    fn flowing_audio_refills_the_error_budget() {
        let mut w = DeviceWatch::new(WatchConfig::default());
        w.begin(0.0, None);
        w.on_event(0.0, DeviceEvent::StreamError("x".into()));
        assert_eq!(w.tick(500.0), vec![Action::Restart { device: None }]);
        w.on_event(600.0, DeviceEvent::DataFlowing);
        assert_eq!(w.state(), WatchState::Capturing);
        for i in 0..3 {
            let t = 1000.0 + i as f64 * 1000.0;
            assert!(w
                .on_event(t, DeviceEvent::StreamError("x".into()))
                .is_empty());
            assert_eq!(w.tick(t + 500.0), vec![Action::Restart { device: None }]);
        }
    }

    #[test]
    fn stop_is_final_until_begin() {
        let mut w = watching();
        assert_eq!(w.stop(), vec![Action::Stop]);
        assert_eq!(w.state(), WatchState::Stopped);
        assert!(w
            .on_event(10.0, DeviceEvent::DefaultChanged("B".into()))
            .is_empty());
        assert!(w.tick(10_000.0).is_empty());
    }
}
