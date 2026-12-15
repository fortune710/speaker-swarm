//! One output stream per endpoint, each with its own delay.

use crate::delay::DelayLine;
use crate::schedule;
use crate::OutputError;

#[derive(Debug, Clone, PartialEq)]
pub struct Endpoint {
    pub id: String,
    pub name: String,
    pub bluetooth: bool,
    pub is_default: bool,
}

/// An open output stream on one endpoint.
pub trait OutputStream: Send {
    /// Queue interleaved samples for playback.
    fn write(&mut self, interleaved: &[f32]) -> Result<(), OutputError>;
}

/// The one trait each OS backend implements.
pub trait OutputApi: Send {
    fn list(&self) -> Vec<Endpoint>;
    fn open(
        &mut self,
        id: &str,
        rate: u32,
        channels: usize,
    ) -> Result<Box<dyn OutputStream>, OutputError>;
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// The speaker disappeared (turned off, out of range, unplugged).
    EndpointLost(String),
    /// Its stream failed while playing. Other endpoints keep playing.
    EndpointFailed { id: String, reason: String },
    /// A previously lost endpoint is back; the caller may restart it and re-measure.
    EndpointBack(String),
}

/// Room a frame needs beyond an endpoint's offset (one capture frame of age and jitter).
pub const HEADROOM_MS: f64 = 20.0;

struct Slot {
    id: String,
    stream: Box<dyn OutputStream>,
    delay: DelayLine,
    offset_ms: f64,
    /// Age of the first frame when the delay was set; kept so later offset changes stay consistent.
    anchor_age_ms: Option<f64>,
}

pub struct Engine<A: OutputApi> {
    api: A,
    rate: u32,
    channels: usize,
    playout_delay_ms: f64,
    slots: Vec<Slot>,
    /// Endpoints that vanished while active; announced again when they return.
    lost: Vec<String>,
    pending: Vec<Event>,
}

impl<A: OutputApi> Engine<A> {
    pub fn new(api: A, rate: u32, channels: usize, playout_delay_ms: f64) -> Self {
        Self {
            api,
            rate,
            channels,
            playout_delay_ms,
            slots: Vec::new(),
            lost: Vec::new(),
            pending: Vec::new(),
        }
    }

    /// Open a stream on each endpoint. All or nothing: a missing endpoint opens none.
    /// Calling again with the same ids is a no-op.
    pub fn start(&mut self, ids: &[String]) -> Result<(), OutputError> {
        let mut opened: Vec<Slot> = Vec::new();
        for id in ids {
            if self.slots.iter().any(|s| &s.id == id) || opened.iter().any(|s| &s.id == id) {
                continue;
            }
            // On error `opened` is dropped here, which closes the streams already opened.
            let stream = self.api.open(id, self.rate, self.channels)?;
            opened.push(Slot {
                id: id.clone(),
                stream,
                delay: DelayLine::new(self.rate, self.channels, 0.0),
                offset_ms: 0.0,
                anchor_age_ms: None,
            });
        }
        self.slots.extend(opened);
        Ok(())
    }

    /// Close every stream. Safe to call twice.
    pub fn stop(&mut self) {
        self.slots.clear();
        self.lost.clear();
        self.pending.clear();
    }

    pub fn active(&self) -> Vec<String> {
        self.slots.iter().map(|s| s.id.clone()).collect()
    }

    pub fn offset_ms(&self, id: &str) -> Option<f64> {
        self.slots.iter().find(|s| s.id == id).map(|s| s.offset_ms)
    }

    /// Set how late this endpoint sounds (measured by calibration or nudged by the user).
    pub fn set_offset_ms(&mut self, id: &str, offset_ms: f64) -> Result<(), OutputError> {
        schedule::check_offset(offset_ms, self.playout_delay_ms, HEADROOM_MS)?;
        let playout = self.playout_delay_ms;
        let slot = self
            .slots
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| OutputError::NotFound(id.to_string()))?;
        slot.offset_ms = offset_ms;
        if let Some(age) = slot.anchor_age_ms {
            slot.delay
                .set_delay_ms((playout - offset_ms - age).max(0.0));
        }
        Ok(())
    }

    /// Feed one captured frame (interleaved) to every active endpoint.
    pub fn feed(&mut self, capture_host_ms: f64, now_host_ms: f64, interleaved: &[f32]) {
        let frames = interleaved.len() / self.channels;
        let playout = self.playout_delay_ms;
        let mut failed: Vec<(String, String)> = Vec::new();
        for slot in &mut self.slots {
            if slot.anchor_age_ms.is_none() {
                let age = (now_host_ms - capture_host_ms).max(0.0);
                slot.anchor_age_ms = Some(age);
                let d = schedule::endpoint_delay_ms(
                    capture_host_ms,
                    now_host_ms,
                    playout,
                    slot.offset_ms,
                )
                .unwrap_or(0.0);
                slot.delay.set_delay_ms(d);
            }
            slot.delay.push(interleaved);
            let out = slot.delay.pop(frames);
            if let Err(e) = slot.stream.write(&out) {
                failed.push((slot.id.clone(), e.to_string()));
            }
        }
        for (id, reason) in failed {
            self.slots.retain(|s| s.id != id);
            self.pending.push(Event::EndpointFailed { id, reason });
        }
    }

    /// Check for endpoints that appeared or vanished since the last call.
    pub fn poll(&mut self) -> Vec<Event> {
        let mut events = std::mem::take(&mut self.pending);
        let present: Vec<String> = self.api.list().into_iter().map(|e| e.id).collect();
        let gone: Vec<String> = self
            .slots
            .iter()
            .filter(|s| !present.contains(&s.id))
            .map(|s| s.id.clone())
            .collect();
        for id in gone {
            self.slots.retain(|s| s.id != id);
            self.lost.push(id.clone());
            events.push(Event::EndpointLost(id));
        }
        let back: Vec<String> = self
            .lost
            .iter()
            .filter(|id| present.contains(id))
            .cloned()
            .collect();
        for id in back {
            self.lost.retain(|l| l != &id);
            events.push(Event::EndpointBack(id));
        }
        events
    }
}

#[cfg(test)]
pub(crate) mod mock {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    pub struct Shared {
        pub present: Vec<String>,
        /// Everything written, per endpoint.
        pub written: HashMap<String, Vec<f32>>,
        pub failing: Vec<String>,
        pub opened: Vec<String>,
        pub closed: usize,
    }

    #[derive(Clone, Default)]
    pub struct MockApi(pub Arc<Mutex<Shared>>);

    impl MockApi {
        pub fn with(ids: &[&str]) -> Self {
            let m = MockApi::default();
            m.0.lock().unwrap().present = ids.iter().map(|s| s.to_string()).collect();
            m
        }
    }

    struct MockStream {
        id: String,
        shared: Arc<Mutex<Shared>>,
    }

    impl OutputStream for MockStream {
        fn write(&mut self, s: &[f32]) -> Result<(), OutputError> {
            let mut g = self.shared.lock().unwrap();
            if g.failing.contains(&self.id) {
                return Err(OutputError::Stream("device gone".into()));
            }
            g.written
                .entry(self.id.clone())
                .or_default()
                .extend_from_slice(s);
            Ok(())
        }
    }

    impl Drop for MockStream {
        fn drop(&mut self) {
            self.shared.lock().unwrap().closed += 1;
        }
    }

    impl OutputApi for MockApi {
        fn list(&self) -> Vec<Endpoint> {
            self.0
                .lock()
                .unwrap()
                .present
                .iter()
                .map(|id| Endpoint {
                    id: id.clone(),
                    name: id.clone(),
                    bluetooth: true,
                    is_default: false,
                })
                .collect()
        }
        fn open(
            &mut self,
            id: &str,
            _rate: u32,
            _ch: usize,
        ) -> Result<Box<dyn OutputStream>, OutputError> {
            let mut g = self.0.lock().unwrap();
            if !g.present.iter().any(|p| p == id) {
                return Err(OutputError::NotFound(id.to_string()));
            }
            g.opened.push(id.to_string());
            Ok(Box::new(MockStream {
                id: id.to_string(),
                shared: self.0.clone(),
            }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::mock::*;
    use super::*;

    const RATE: u32 = 1000; // 1 frame = 1 ms

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    /// One impulse frame followed by silence, captured at t=1000 and fed at t=1000.
    fn feed_impulse(e: &mut Engine<MockApi>) {
        e.feed(1000.0, 1000.0, &[1.0]);
        // keep time moving so delay lines release what they hold
        for i in 1..400 {
            e.feed(1000.0 + i as f64, 1000.0 + i as f64, &[0.0]);
        }
    }

    fn first_sound(api: &MockApi, id: &str) -> usize {
        let g = api.0.lock().unwrap();
        g.written[id]
            .iter()
            .position(|v| *v != 0.0)
            .expect("no sound written")
    }

    #[test]
    fn two_endpoints_with_different_offsets_play_the_same_frame_apart_by_the_difference() {
        let api = MockApi::with(&["a", "b"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a", "b"])).unwrap();
        e.set_offset_ms("b", 100.0).unwrap(); // b sounds 100 ms late on its own
        feed_impulse(&mut e);
        // a waits 250 ms; b waits 150 ms: b is fed 100 ms earlier so both sound together.
        assert_eq!(first_sound(&api, "a"), 250);
        assert_eq!(first_sound(&api, "b"), 150);
    }

    #[test]
    fn changing_an_offset_while_playing_moves_only_that_endpoint() {
        let api = MockApi::with(&["a", "b"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a", "b"])).unwrap();
        e.set_offset_ms("b", 50.0).unwrap();
        assert_eq!(e.offset_ms("a"), Some(0.0));
        assert_eq!(e.offset_ms("b"), Some(50.0));
    }

    #[test]
    fn an_offset_larger_than_the_playout_delay_is_refused_with_the_fix() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api, RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        assert!(matches!(
            e.set_offset_ms("a", 400.0),
            Err(OutputError::OffsetTooLarge { .. })
        ));
        assert_eq!(e.offset_ms("a"), Some(0.0));
    }

    #[test]
    fn a_speaker_that_disappears_is_reported_and_the_others_keep_playing() {
        let api = MockApi::with(&["a", "b"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 10.0);
        e.start(&ids(&["a", "b"])).unwrap();
        api.0.lock().unwrap().present.retain(|p| p != "b");
        assert_eq!(e.poll(), vec![Event::EndpointLost("b".into())]);
        assert_eq!(e.active(), vec!["a".to_string()]);
        let before = api
            .0
            .lock()
            .unwrap()
            .written
            .get("a")
            .map_or(0, |v| v.len());
        e.feed(0.0, 0.0, &[0.5; 20]);
        let after = api.0.lock().unwrap().written["a"].len();
        assert!(after > before, "a stopped playing");
    }

    #[test]
    fn a_stream_error_drops_only_that_endpoint() {
        let api = MockApi::with(&["a", "b"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 10.0);
        e.start(&ids(&["a", "b"])).unwrap();
        api.0.lock().unwrap().failing.push("b".into());
        e.feed(0.0, 0.0, &[0.5; 40]);
        let ev = e.poll();
        assert!(ev
            .iter()
            .any(|x| matches!(x, Event::EndpointFailed { id, .. } if id == "b")));
        assert_eq!(e.active(), vec!["a".to_string()]);
    }

    #[test]
    fn a_speaker_that_returns_is_announced_so_the_caller_can_re_measure() {
        let api = MockApi::with(&["a", "b"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 10.0);
        e.start(&ids(&["a", "b"])).unwrap();
        api.0.lock().unwrap().present.retain(|p| p != "b");
        e.poll();
        api.0.lock().unwrap().present.push("b".into());
        assert_eq!(e.poll(), vec![Event::EndpointBack("b".into())]);
    }

    #[test]
    fn starting_with_a_missing_speaker_opens_none() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 10.0);
        assert_eq!(
            e.start(&ids(&["a", "ghost"])),
            Err(OutputError::NotFound("ghost".into()))
        );
        assert!(e.active().is_empty());
        let g = api.0.lock().unwrap();
        assert_eq!(g.closed, g.opened.len());
    }

    #[test]
    fn start_twice_does_not_open_a_second_stream() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 10.0);
        e.start(&ids(&["a"])).unwrap();
        e.start(&ids(&["a"])).unwrap();
        assert_eq!(api.0.lock().unwrap().opened.len(), 1);
    }

    #[test]
    fn stop_closes_every_stream_and_is_safe_twice() {
        let api = MockApi::with(&["a", "b"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 10.0);
        e.start(&ids(&["a", "b"])).unwrap();
        e.stop();
        e.stop();
        assert_eq!(api.0.lock().unwrap().closed, 2);
        assert!(e.active().is_empty());
    }
}
