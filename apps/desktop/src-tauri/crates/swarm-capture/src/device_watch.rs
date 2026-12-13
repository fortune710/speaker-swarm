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
    FormatChanged { rate: u32, channels: usize },
    StreamError(String),
    /// First audio (or a silence heartbeat) arrived from the running stream.
    DataFlowing,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Start { device: Option<String> },
    Restart { device: Option<String> },
    Stop,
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
    /// Re-issue a restart if no data flows within this long.
    pub retry_ms: f64,
    pub max_retries: u32,
}

impl Default for WatchConfig {
    fn default() -> Self {
        Self { debounce_ms: 150.0, removal_grace_ms: 500.0, retry_ms: 500.0, max_retries: 3 }
    }
}

pub struct DeviceWatch {
    _priv: (),
}

impl DeviceWatch {
    pub fn new(_cfg: WatchConfig) -> Self {
        todo!()
    }
    /// `device = None` follows the system default; `Some(id)` pins a source.
    pub fn begin(&mut self, _now: f64, _device: Option<String>) -> Vec<Action> {
        todo!()
    }
    pub fn stop(&mut self) -> Vec<Action> {
        todo!()
    }
    pub fn on_event(&mut self, _now: f64, _ev: DeviceEvent) -> Vec<Action> {
        todo!()
    }
    pub fn tick(&mut self, _now: f64) -> Vec<Action> {
        todo!()
    }
    pub fn state(&self) -> WatchState {
        todo!()
    }
    pub fn device(&self) -> Option<&str> {
        todo!()
    }
    /// How long the last recovery took, once it completed.
    pub fn last_recovery_ms(&self) -> Option<f64> {
        todo!()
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
        assert!(w.on_event(1000.0, DeviceEvent::DefaultChanged("B".into())).is_empty());
        assert_eq!(w.state(), WatchState::Recovering);
        assert!(w.tick(1100.0).is_empty()); // still debouncing
        assert_eq!(w.tick(1150.0), vec![Action::Restart { device: Some("B".into()) }]);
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
            w.on_event(1000.0 + i as f64 * 20.0, DeviceEvent::DefaultChanged((*d).into()));
            assert!(w.tick(1000.0 + i as f64 * 20.0).is_empty());
        }
        assert_eq!(w.tick(1080.0 + 150.0), vec![Action::Restart { device: Some("E".into()) }]);
        assert!(w.tick(1500.0 - 1.0).is_empty()); // not repeated
    }

    #[test]
    fn a_pinned_source_ignores_default_changes() {
        let mut w = DeviceWatch::new(WatchConfig::default());
        assert_eq!(w.begin(0.0, Some("A".into())), vec![Action::Start { device: Some("A".into()) }]);
        w.on_event(5.0, DeviceEvent::DataFlowing);
        assert!(w.on_event(1000.0, DeviceEvent::DefaultChanged("B".into())).is_empty());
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
        assert_eq!(w.tick(3150.0), vec![Action::Start { device: Some("C".into()) }]);
        w.on_event(3300.0, DeviceEvent::DataFlowing);
        assert_eq!(w.state(), WatchState::Capturing);
    }

    #[test]
    fn removal_followed_by_a_new_default_never_enters_no_device() {
        let mut w = watching();
        w.on_event(1000.0, DeviceEvent::Removed("A".into()));
        w.on_event(1100.0, DeviceEvent::DefaultChanged("B".into()));
        assert_eq!(w.tick(1250.0), vec![Action::Restart { device: Some("B".into()) }]);
        assert_ne!(w.state(), WatchState::NoDevice);
    }

    #[test]
    fn removing_a_pinned_device_is_no_device_immediately() {
        let mut w = DeviceWatch::new(WatchConfig::default());
        w.begin(0.0, Some("A".into()));
        w.on_event(5.0, DeviceEvent::DataFlowing);
        assert_eq!(w.on_event(1000.0, DeviceEvent::Removed("A".into())), vec![Action::Stop]);
        assert_eq!(w.state(), WatchState::NoDevice);
    }

    #[test]
    fn format_change_restarts_the_same_device() {
        let mut w = watching();
        w.on_event(2000.0, DeviceEvent::FormatChanged { rate: 44_100, channels: 6 });
        assert_eq!(w.tick(2150.0), vec![Action::Restart { device: None }]);
    }

    #[test]
    fn a_restart_that_never_produces_data_is_retried_then_gives_up() {
        let mut w = watching();
        w.on_event(1000.0, DeviceEvent::DefaultChanged("B".into()));
        assert_eq!(w.tick(1150.0), vec![Action::Restart { device: Some("B".into()) }]);
        assert_eq!(w.tick(1650.0), vec![Action::Restart { device: Some("B".into()) }]); // retry 1
        assert_eq!(w.tick(2150.0), vec![Action::Restart { device: Some("B".into()) }]); // retry 2
        assert_eq!(w.tick(2650.0), vec![Action::Restart { device: Some("B".into()) }]); // retry 3
        assert_eq!(w.tick(3150.0), vec![Action::Stop]);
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
    fn stop_is_final_until_begin() {
        let mut w = watching();
        assert_eq!(w.stop(), vec![Action::Stop]);
        assert_eq!(w.state(), WatchState::Stopped);
        assert!(w.on_event(10.0, DeviceEvent::DefaultChanged("B".into())).is_empty());
        assert!(w.tick(10_000.0).is_empty());
    }
}
