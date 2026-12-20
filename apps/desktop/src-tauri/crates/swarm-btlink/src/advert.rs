//! When should a peripheral actually (re)start advertising?
//!
//! The radio becomes ready and the GATT service gets added asynchronously, while
//! the app can ask to advertise, stop and ask again at any moment (a room starts,
//! React remounts the host page, the user toggles the mode). The gate holds the
//! latest request and says when to act, so an ask made after the radio is already
//! ready is not lost.

#[derive(Default)]
pub struct AdvertGate {
    wanted: Option<String>,
    radio_ready: bool,
    service_ready: bool,
}

impl AdvertGate {
    fn ready_now(&self) -> Option<String> {
        if self.radio_ready && self.service_ready {
            self.wanted.clone()
        } else {
            None
        }
    }

    /// The app wants `uuid` advertised. Returns it if advertising can start right now.
    pub fn want(&mut self, uuid: &str) -> Option<String> {
        self.wanted = Some(uuid.to_owned());
        self.ready_now()
    }

    /// The radio changed state. Powering off drops the GATT service with it.
    pub fn radio(&mut self, powered_on: bool) -> Option<String> {
        self.radio_ready = powered_on;
        if !powered_on {
            self.service_ready = false;
        }
        self.ready_now()
    }

    /// The GATT service finished being added.
    pub fn service_added(&mut self) -> Option<String> {
        self.service_ready = true;
        self.ready_now()
    }

    /// The app no longer wants an advert.
    pub fn stop(&mut self) {
        self.wanted = None;
    }

    pub fn is_wanted(&self) -> bool {
        self.wanted.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const U: &str = "5357524d-5350-4b52-8000-0001efcf7d44";

    #[test]
    fn an_ask_before_the_radio_is_ready_waits() {
        let mut g = AdvertGate::default();
        assert_eq!(g.want(U), None);
        assert_eq!(
            g.radio(true),
            None,
            "radio is up but the service is not added yet"
        );
        assert_eq!(g.service_added().as_deref(), Some(U));
    }

    #[test]
    fn an_ask_after_everything_is_ready_starts_at_once() {
        let mut g = AdvertGate::default();
        g.radio(true);
        g.service_added();
        assert_eq!(g.want(U).as_deref(), Some(U));
    }

    #[test]
    fn stop_then_ask_again_starts_again() {
        // The bug: after a stop the radio and service were still ready, and the
        // second ask was never acted on.
        let mut g = AdvertGate::default();
        g.radio(true);
        g.service_added();
        assert_eq!(g.want(U).as_deref(), Some(U));
        g.stop();
        assert!(!g.is_wanted());
        assert_eq!(g.want(U).as_deref(), Some(U));
    }

    #[test]
    fn nothing_starts_after_a_stop() {
        let mut g = AdvertGate::default();
        g.want(U);
        g.stop();
        g.radio(true);
        assert_eq!(g.service_added(), None);
    }

    #[test]
    fn a_power_cycle_re_advertises_once_the_service_is_back() {
        let mut g = AdvertGate::default();
        g.radio(true);
        g.service_added();
        g.want(U);
        g.radio(false);
        assert_eq!(g.radio(true), None, "the service was lost with the power");
        assert_eq!(g.service_added().as_deref(), Some(U));
    }

    #[test]
    fn a_new_uuid_replaces_the_old_ask() {
        let mut g = AdvertGate::default();
        g.radio(true);
        g.service_added();
        g.want(U);
        let other = "5357524d-5350-4b52-8000-0001aaaaaaaa";
        assert_eq!(g.want(other).as_deref(), Some(other));
    }
}
