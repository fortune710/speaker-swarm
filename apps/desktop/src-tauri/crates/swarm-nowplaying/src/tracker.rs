//! Change detection: the UI hears about a track only when something visible changes.

use crate::{Control, NowPlaying, NowPlayingApi};

pub struct Tracker<A: NowPlayingApi> {
    api: A,
    last: Option<NowPlaying>,
}

impl<A: NowPlayingApi> Tracker<A> {
    pub fn new(api: A) -> Self {
        Self { api, last: None }
    }

    /// Ask the OS. Returns `Some(new_value)` only when it differs from the previous answer
    /// (`Some(None)` means everything stopped); `None` means no change.
    pub fn poll(&mut self) -> Option<Option<NowPlaying>> {
        let cur = self.api.current();
        if cur == self.last {
            return None;
        }
        self.last = cur.clone();
        Some(cur)
    }

    /// Pass a footer button press to the player, then re-read so the UI sees the result at once.
    /// Returns whether the player accepted it, and the change if there was one.
    pub fn control(&mut self, control: Control) -> (bool, Option<Option<NowPlaying>>) {
        let ok = self.api.control(control);
        (ok, if ok { self.poll() } else { None })
    }

    /// The most recent answer, for the initial value when the page opens.
    pub fn latest(&self) -> Option<&NowPlaying> {
        self.last.as_ref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fake::{track, FakeApi};

    #[test]
    fn a_button_press_reaches_the_player_and_the_new_state_is_reported_at_once() {
        let mut t = Tracker::new(FakeApi::new(vec![
            Some(track("A", true)),
            Some(track("A", false)),
        ]));
        t.poll();
        let (ok, change) = t.control(Control::PlayPause);
        assert!(ok);
        assert_eq!(change, Some(Some(track("A", false))));
    }

    #[test]
    fn a_press_with_no_player_is_refused() {
        let mut t = Tracker::new(FakeApi::new(vec![None]));
        let (ok, change) = t.control(Control::Next);
        assert!(!ok);
        assert_eq!(change, None);
    }

    #[test]
    fn the_first_track_is_reported_then_silence_while_nothing_changes() {
        let mut t = Tracker::new(FakeApi::new(vec![Some(track("A", true))]));
        assert_eq!(t.poll(), Some(Some(track("A", true))));
        assert_eq!(t.poll(), None);
        assert_eq!(t.poll(), None);
    }

    #[test]
    fn nothing_playing_at_start_is_not_an_event() {
        let mut t = Tracker::new(FakeApi::new(vec![None]));
        assert_eq!(t.poll(), None);
    }

    #[test]
    fn a_new_track_pause_and_resume_are_each_reported() {
        let mut t = Tracker::new(FakeApi::new(vec![
            Some(track("A", true)),
            Some(track("B", true)),
            Some(track("B", false)),
            Some(track("B", true)),
        ]));
        assert_eq!(t.poll().unwrap().unwrap().title, "A");
        assert_eq!(t.poll().unwrap().unwrap().title, "B");
        assert!(!t.poll().unwrap().unwrap().playing);
        assert!(t.poll().unwrap().unwrap().playing);
    }

    #[test]
    fn closing_the_player_reports_nothing_playing_once() {
        let mut t = Tracker::new(FakeApi::new(vec![Some(track("A", true)), None]));
        t.poll();
        assert_eq!(t.poll(), Some(None));
        assert_eq!(t.poll(), None);
        assert_eq!(t.latest(), None);
    }

    #[test]
    fn latest_is_the_current_track() {
        let mut t = Tracker::new(FakeApi::new(vec![Some(track("A", true))]));
        t.poll();
        assert_eq!(t.latest().map(|n| n.title.as_str()), Some("A"));
    }
}
