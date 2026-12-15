//! One output stream per endpoint, each with its own delay.

use crate::chirp::ChirpMixer;
use crate::delay::DelayLine;
use crate::drift::DriftController;
use crate::mix::MixStage;
use crate::resampler::Resampler;
use crate::schedule;
use crate::transport::Transport;
use crate::OutputError;

#[derive(Debug, Clone, PartialEq)]
pub struct Endpoint {
    pub id: String,
    pub name: String,
    pub transport: Transport,
    pub bluetooth: bool,
    pub is_default: bool,
}

/// An open output stream on one endpoint.
pub trait OutputStream: Send {
    /// Queue interleaved samples for playback.
    fn write(&mut self, interleaved: &[f32]) -> Result<(), OutputError>;
    /// Frames queued for the device but not yet played, in the engine's frame rate.
    /// The drift controller keeps this near its target.
    fn queued_frames(&self) -> usize;
}

/// The one trait each OS backend implements.
pub trait OutputApi: Send {
    fn list(&self) -> Vec<Endpoint>;
    /// Like `list`, but `None` when the OS could not be asked. A failed scan is not the same as
    /// "no speakers": the engine keeps its streams open when it cannot tell.
    fn try_list(&self) -> Option<Vec<Endpoint>> {
        Some(self.list())
    }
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
/// How full each endpoint's device queue is held, in ms.
pub const DRIFT_TARGET_MS: f64 = 100.0;

struct Slot {
    id: String,
    stream: Box<dyn OutputStream>,
    delay: DelayLine,
    offset_ms: f64,
    /// Age of the first frame when the delay was set; kept so later offset changes stay consistent.
    anchor_age_ms: Option<f64>,
    /// Device queue level this endpoint is held at (set on the first frame).
    target_ms: f64,
    drift: DriftController,
    /// Applies the drift controller's ratio to what is written to this endpoint.
    resampler: Resampler,
    /// Calibration chirps, mixed in after the delay so the raw device delay is what is measured.
    chirps: ChirpMixer,
    /// The host's gate, spatial gain and optional band split for this endpoint.
    mix: MixStage,
}

/// `tick` feeds silence only if no frame arrived for this long.
const TICK_MS: f64 = 20.0;

/// The longest playout delay accepted. Bounds the memory the delay lines can ask for.
pub const MAX_PLAYOUT_MS: f64 = 10_000.0;

/// Capture silent for this long means it stopped; the next frame re-establishes the delay.
const GAP_REANCHOR_MS: f64 = 100.0;

pub struct Engine<A: OutputApi> {
    api: A,
    rate: u32,
    channels: usize,
    playout_delay_ms: f64,
    slots: Vec<Slot>,
    /// Endpoints that vanished while active; announced again when they return.
    lost: Vec<String>,
    pending: Vec<Event>,
    /// Host time of the last `feed`, so `tick` knows whether capture is running.
    last_feed_ms: Option<f64>,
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
            last_feed_ms: None,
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
                target_ms: 0.0,
                drift: DriftController::new(0.0),
                resampler: Resampler::new(self.channels),
                chirps: ChirpMixer::new(self.rate, self.channels),
                mix: MixStage::new(self.rate, self.channels),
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

    /// Set how loud this endpoint plays and, optionally, split its sound into bass and mid/high
    /// bands (Smart Zone Split). `gain` is the broadband level; `low` / `high` are absolute band
    /// gains. Takes effect with a short ramp. Calibration chirps are not affected.
    pub fn set_mix(
        &mut self,
        id: &str,
        gain: f32,
        low: Option<f32>,
        high: Option<f32>,
    ) -> Result<(), OutputError> {
        let slot = self
            .slots
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| OutputError::NotFound(id.to_string()))?;
        slot.mix.set(gain, low, high);
        Ok(())
    }

    pub fn offset_ms(&self, id: &str) -> Option<f64> {
        self.slots.iter().find(|s| s.id == id).map(|s| s.offset_ms)
    }

    /// Set how late this endpoint sounds (measured by calibration or nudged by the user).
    pub fn set_offset_ms(&mut self, id: &str, offset_ms: f64) -> Result<(), OutputError> {
        if !offset_ms.is_finite() || offset_ms < 0.0 {
            return Err(OutputError::InvalidSetting(
                "offset must be zero or more".into(),
            ));
        }
        schedule::check_offset(offset_ms, self.playout_delay_ms, HEADROOM_MS)?;
        let playout = self.playout_delay_ms;
        let slot = self
            .slots
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| OutputError::NotFound(id.to_string()))?;
        slot.offset_ms = offset_ms;
        if let Some(age) = slot.anchor_age_ms {
            // Both parts of the delay move: the device queue shrinks if little time is left.
            let total = (playout - offset_ms - age).max(0.0);
            let target = DRIFT_TARGET_MS.min(total);
            if target != slot.target_ms {
                slot.target_ms = target;
                slot.drift = DriftController::new(target);
            }
            slot.delay.set_delay_ms(total - target);
        }
        Ok(())
    }

    /// The device queue length this endpoint is held at, in ms (set when the first frame arrives).
    pub fn queue_target_ms(&self, id: &str) -> Option<f64> {
        self.slots.iter().find(|s| s.id == id).map(|s| s.target_ms)
    }

    /// Whether live capture has set this endpoint's delay yet.
    pub fn is_anchored(&self, id: &str) -> bool {
        self.slots
            .iter()
            .find(|s| s.id == id)
            .is_some_and(|s| s.anchor_age_ms.is_some())
    }

    /// Refuse a playout delay that is not a sane positive number or would need a huge buffer.
    pub fn validate_playout(playout_ms: f64) -> Result<(), OutputError> {
        if !playout_ms.is_finite() || playout_ms <= 0.0 || playout_ms > MAX_PLAYOUT_MS {
            return Err(OutputError::InvalidSetting(format!(
                "playout delay must be between 0 and {MAX_PLAYOUT_MS} ms"
            )));
        }
        Ok(())
    }

    /// Current drift-correction ratio for an endpoint (input frames per output frame).
    pub fn drift_ratio(&self, id: &str) -> Option<f64> {
        self.slots
            .iter()
            .find(|s| s.id == id)
            .map(|s| s.resampler.ratio())
    }

    /// Feed one captured frame (interleaved) to every active endpoint.
    ///
    /// Each endpoint's device queue is held near [`DRIFT_TARGET_MS`] (or the whole delay,
    /// if that is shorter) by resampling what is written to it by a few ppm. The target is
    /// filled with silence on the first frame and taken off the delay line, so when sound
    /// plays is unchanged.
    pub fn feed(&mut self, capture_host_ms: f64, now_host_ms: f64, interleaved: &[f32]) {
        let gap = self.last_feed_ms.map(|t| now_host_ms - t);
        self.last_feed_ms = Some(now_host_ms);
        let frames = interleaved.len() / self.channels;
        if gap.is_some_and(|g| g > GAP_REANCHOR_MS) {
            // Capture stopped and came back: the device queues drained meanwhile, so rebuild
            // each endpoint's delay and prefill from this frame.
            for slot in &mut self.slots {
                slot.anchor_age_ms = None;
                slot.delay = DelayLine::new(self.rate, self.channels, 0.0);
            }
        }
        let playout = self.playout_delay_ms;
        let rate = self.rate as f64;
        let dt_ms = frames as f64 * 1000.0 / rate;
        let mut failed: Vec<(String, String)> = Vec::new();
        let mut out = Vec::new();
        for slot in &mut self.slots {
            if slot.anchor_age_ms.is_none() {
                let age = (now_host_ms - capture_host_ms).max(0.0);
                // A frame that is already too late cannot set the delay; wait for one that can.
                let Some(d) = schedule::endpoint_delay_ms(
                    capture_host_ms,
                    now_host_ms,
                    playout,
                    slot.offset_ms,
                ) else {
                    continue;
                };
                slot.anchor_age_ms = Some(age);
                slot.target_ms = DRIFT_TARGET_MS.min(d);
                slot.drift = DriftController::new(slot.target_ms);
                slot.delay.set_delay_ms(d - slot.target_ms);
                let prefill = (slot.target_ms * rate / 1000.0).round() as usize;
                if prefill > 0 {
                    let silence = vec![0.0; prefill * self.channels];
                    if let Err(e) = slot.stream.write(&silence) {
                        failed.push((slot.id.clone(), e.to_string()));
                        continue;
                    }
                }
            }
            slot.delay.push(interleaved);
            let popped = slot.delay.pop(frames);
            let level_ms = slot.stream.queued_frames() as f64 * 1000.0 / rate;
            slot.resampler.set_ratio(slot.drift.update(level_ms, dt_ms));
            out.clear();
            slot.resampler.process(&popped, &mut out);
            if out.is_empty() {
                continue;
            }
            // Mute / solo / level and the band split shape the music, not the calibration chirp.
            slot.mix.process(&mut out);
            // What is written now sounds `level_ms` later: whatever is already queued plays first.
            slot.chirps.mix(now_host_ms + level_ms, &mut out);
            if let Err(e) = slot.stream.write(&out) {
                failed.push((slot.id.clone(), e.to_string()));
            }
        }
        for (id, reason) in failed {
            self.slots.retain(|s| s.id != id);
            self.pending.push(Event::EndpointFailed { id, reason });
        }
    }

    /// Play a mono calibration chirp through one endpoint so it *sounds* at `sound_at_host_ms`,
    /// ignoring the endpoint's delay compensation (calibration measures that delay).
    pub fn play_chirp(
        &mut self,
        id: &str,
        sound_at_host_ms: f64,
        mono: Vec<f32>,
    ) -> Result<(), OutputError> {
        let slot = self
            .slots
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| OutputError::NotFound(id.to_string()))?;
        slot.chirps.schedule(sound_at_host_ms, mono);
        Ok(())
    }

    /// Keep the streams moving while system-audio capture is idle, so a chirp can still play.
    /// Call about every 20 ms; does nothing unless a chirp is waiting and no frame has been
    /// fed for a while.
    pub fn tick(&mut self, now_host_ms: f64) {
        if !self.has_pending_chirps() {
            return;
        }
        let since = match self.last_feed_ms {
            Some(t) => now_host_ms - t,
            None => TICK_MS,
        };
        if since < TICK_MS {
            return; // capture is feeding
        }
        let since = since.min(100.0);
        let frames = ((since * self.rate as f64 / 1000.0).round() as usize).max(1);
        let rate = self.rate as f64;
        let mut failed: Vec<(String, String)> = Vec::new();
        for slot in &mut self.slots {
            if slot.chirps.is_idle() {
                continue;
            }
            // Idle audio only: this never touches the live delay, drift or the capture anchor.
            let level_ms = slot.stream.queued_frames() as f64 * 1000.0 / rate;
            let mut out = vec![0.0; frames * self.channels];
            slot.chirps.mix(now_host_ms + level_ms, &mut out);
            if let Err(e) = slot.stream.write(&out) {
                failed.push((slot.id.clone(), e.to_string()));
            }
        }
        for (id, reason) in failed {
            self.slots.retain(|s| s.id != id);
            self.pending.push(Event::EndpointFailed { id, reason });
        }
    }

    /// True while any chirp is waiting to play or still playing.
    pub fn has_pending_chirps(&self) -> bool {
        self.slots.iter().any(|s| !s.chirps.is_idle())
    }

    /// Check for endpoints that appeared or vanished since the last call.
    pub fn poll(&mut self) -> Vec<Event> {
        let snapshot = self.api.try_list();
        self.apply_snapshot(snapshot)
    }

    /// Apply a device scan taken elsewhere (without holding the engine's lock). `None` means the
    /// scan failed: keep every stream and report nothing.
    pub fn apply_snapshot(&mut self, snapshot: Option<Vec<Endpoint>>) -> Vec<Event> {
        let mut events = std::mem::take(&mut self.pending);
        let Some(snapshot) = snapshot else {
            return events;
        };
        let present: Vec<String> = snapshot.into_iter().map(|e| e.id).collect();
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
        /// Pretend the OS could not enumerate devices.
        pub fail_list: bool,
        pub opened: Vec<String>,
        pub closed: usize,
        /// Streams with a simulated device clock: id -> (queued frames, clock speed factor).
        pub sim: HashMap<String, (f64, f64)>,
        /// Length of the first write per endpoint: for a stream without a simulated clock the
        /// device is an ideal consumer, so its queue stays where the first write left it.
        pub first_write: HashMap<String, usize>,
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

    impl MockApi {
        /// Give `id` a device clock running at `factor` x nominal (1.00005 = +50 ppm fast).
        pub fn set_clock(&self, id: &str, factor: f64) {
            self.0
                .lock()
                .unwrap()
                .sim
                .insert(id.to_string(), (0.0, factor));
        }

        /// Let every simulated device play for `dt_ms` of wall time.
        pub fn advance_ms(&self, dt_ms: f64, rate: u32) {
            let mut g = self.0.lock().unwrap();
            for (q, factor) in g.sim.values_mut() {
                *q = (*q - dt_ms * rate as f64 / 1000.0 * *factor).max(0.0);
            }
        }

        pub fn queue_ms(&self, id: &str, rate: u32) -> f64 {
            let g = self.0.lock().unwrap();
            g.sim.get(id).map_or(0.0, |(q, _)| q * 1000.0 / rate as f64)
        }

        pub fn set_queue_frames(&self, id: &str, frames: f64) {
            self.0.lock().unwrap().sim.get_mut(id).expect("no clock").0 = frames;
        }
    }

    struct MockStream {
        id: String,
        channels: usize,
        shared: Arc<Mutex<Shared>>,
    }

    impl OutputStream for MockStream {
        fn write(&mut self, s: &[f32]) -> Result<(), OutputError> {
            let mut g = self.shared.lock().unwrap();
            if g.failing.contains(&self.id) {
                return Err(OutputError::Stream("device gone".into()));
            }
            let frames = s.len() / self.channels;
            g.first_write.entry(self.id.clone()).or_insert(frames);
            if let Some((q, _)) = g.sim.get_mut(&self.id) {
                *q += frames as f64;
            }
            g.written
                .entry(self.id.clone())
                .or_default()
                .extend_from_slice(s);
            Ok(())
        }

        fn queued_frames(&self) -> usize {
            let g = self.shared.lock().unwrap();
            match g.sim.get(&self.id) {
                Some((q, _)) => q.round() as usize,
                None => g.first_write.get(&self.id).copied().unwrap_or(0),
            }
        }
    }

    impl Drop for MockStream {
        fn drop(&mut self) {
            if let Ok(mut g) = self.shared.lock() {
                g.closed += 1;
            }
        }
    }

    impl OutputApi for MockApi {
        fn try_list(&self) -> Option<Vec<Endpoint>> {
            if self.0.lock().unwrap().fail_list {
                None
            } else {
                Some(self.list())
            }
        }

        fn list(&self) -> Vec<Endpoint> {
            if self.0.lock().unwrap().fail_list {
                return Vec::new();
            }
            self.0
                .lock()
                .unwrap()
                .present
                .iter()
                .map(|id| Endpoint {
                    id: id.clone(),
                    name: id.clone(),
                    transport: Transport::Bluetooth,
                    bluetooth: true,
                    is_default: false,
                })
                .collect()
        }
        fn open(
            &mut self,
            id: &str,
            _rate: u32,
            ch: usize,
        ) -> Result<Box<dyn OutputStream>, OutputError> {
            let mut g = self.0.lock().unwrap();
            if !g.present.iter().any(|p| p == id) {
                return Err(OutputError::NotFound(id.to_string()));
            }
            g.opened.push(id.to_string());
            Ok(Box::new(MockStream {
                id: id.to_string(),
                channels: ch,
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

    fn feed_silence(e: &mut Engine<MockApi>, from: f64, count: usize) {
        for i in 0..count {
            e.feed(from + i as f64, from + i as f64, &[0.0]);
        }
    }

    #[test]
    fn a_chirp_sounds_at_the_requested_time_whatever_the_offset() {
        for offset in [0.0, 100.0] {
            let api = MockApi::with(&["a"]);
            let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
            e.start(&ids(&["a"])).unwrap();
            e.set_offset_ms("a", offset).unwrap();
            // sound at t=1500; the device queue holds 100 ms, so it is written at t=1400
            e.play_chirp("a", 1500.0, vec![0.5]).unwrap();
            feed_silence(&mut e, 1000.0, 700);
            let at = first_sound(&api, "a");
            assert!(
                (498..=502).contains(&at),
                "offset {offset}: first sound at {at}"
            );
        }
    }

    #[test]
    fn setting_a_mix_for_an_unknown_endpoint_is_refused() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api, RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        assert_eq!(
            e.set_mix("nope", 0.0, None, None),
            Err(OutputError::NotFound("nope".into()))
        );
        assert!(e.set_mix("a", 0.5, None, None).is_ok());
    }

    #[test]
    fn muting_one_endpoint_silences_it_and_leaves_its_neighbour_alone() {
        let api = MockApi::with(&["a", "b"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a", "b"])).unwrap();
        e.set_mix("a", 0.0, None, None).unwrap();
        for i in 0..800 {
            e.feed(1000.0 + i as f64, 1000.0 + i as f64, &[0.5]);
        }
        let g = api.0.lock().unwrap();
        let a = &g.written["a"];
        let b = &g.written["b"];
        assert!(
            a[a.len() - 100..].iter().all(|v| v.abs() < 1e-6),
            "a is silent"
        );
        assert!(
            b[b.len() - 100..].iter().all(|v| (*v - 0.5).abs() < 1e-6),
            "b still plays"
        );
    }

    #[test]
    fn a_band_split_reaches_the_sound_written_to_the_endpoint() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), 48_000, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.set_mix("a", 1.0, Some(0.0), Some(1.0)).unwrap();
        // A constant (0 Hz, pure bass) signal must be removed once the bass band is off.
        for i in 0..200 {
            e.feed(
                1000.0 + i as f64 * 10.0,
                1000.0 + i as f64 * 10.0,
                &vec![0.5; 480],
            );
        }
        let g = api.0.lock().unwrap();
        let a = &g.written["a"];
        assert!(
            a[a.len() - 200..].iter().all(|v| v.abs() < 0.01),
            "bass is gone"
        );
    }

    #[test]
    fn a_calibration_chirp_is_not_muted_along_with_the_speaker() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.set_mix("a", 0.0, None, None).unwrap();
        e.play_chirp("a", 1500.0, vec![0.25]).unwrap();
        feed_silence(&mut e, 1000.0, 700);
        let g = api.0.lock().unwrap();
        assert!(
            g.written["a"].iter().any(|v| (*v - 0.25).abs() < 1e-6),
            "chirp still sounds"
        );
    }

    #[test]
    fn the_chirp_is_added_on_top_of_music_that_is_playing() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.play_chirp("a", 1500.0, vec![0.25]).unwrap();
        for i in 0..700 {
            e.feed(1000.0 + i as f64, 1000.0 + i as f64, &[0.5]);
        }
        let g = api.0.lock().unwrap();
        assert!(g.written["a"].iter().any(|v| (*v - 0.75).abs() < 1e-6));
    }

    #[test]
    fn only_the_named_endpoint_gets_the_chirp() {
        let api = MockApi::with(&["a", "b"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a", "b"])).unwrap();
        e.play_chirp("b", 1500.0, vec![0.5]).unwrap();
        feed_silence(&mut e, 1000.0, 700);
        let g = api.0.lock().unwrap();
        assert!(g.written["a"].iter().all(|v| *v == 0.0));
        assert!(g.written["b"].iter().any(|v| *v != 0.0));
    }

    #[test]
    fn a_chirp_for_an_unknown_endpoint_is_an_error() {
        let mut e = Engine::new(MockApi::with(&["a"]), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        assert!(matches!(
            e.play_chirp("zzz", 1500.0, vec![0.5]),
            Err(OutputError::NotFound(_))
        ));
    }

    #[test]
    fn a_live_offset_change_shrinks_the_device_queue_target_too() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api, RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.feed(980.0, 1000.0, &[0.0]); // 20 ms old
        assert_eq!(e.queue_target_ms("a"), Some(100.0));
        e.set_offset_ms("a", 200.0).unwrap(); // only 30 ms of buffering is left
        assert_eq!(e.queue_target_ms("a"), Some(30.0));
        e.set_offset_ms("a", 0.0).unwrap();
        assert_eq!(e.queue_target_ms("a"), Some(100.0));
    }

    #[test]
    fn negative_offsets_and_absurd_playout_delays_are_refused() {
        let mut e = Engine::new(MockApi::with(&["a"]), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        assert!(matches!(
            e.set_offset_ms("a", -5.0),
            Err(OutputError::InvalidSetting(_))
        ));
        assert_eq!(e.offset_ms("a"), Some(0.0));
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY, 10_001.0] {
            assert!(Engine::<MockApi>::validate_playout(bad).is_err(), "{bad}");
        }
        assert!(Engine::<MockApi>::validate_playout(250.0).is_ok());
        assert!(Engine::<MockApi>::validate_playout(10_000.0).is_ok());
    }

    #[test]
    fn an_idle_chirp_does_not_set_the_live_delay() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api, RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.play_chirp("a", 1100.0, vec![0.5]).unwrap();
        for i in 0..40 {
            e.tick(1000.0 + i as f64 * 20.0);
        }
        assert!(
            !e.is_anchored("a"),
            "calibration must not anchor live timing"
        );
        e.feed(1780.0, 1800.0, &[0.0]); // the first live frame, 20 ms old
        assert!(e.is_anchored("a"));
        assert_eq!(e.queue_target_ms("a"), Some(100.0));
    }

    #[test]
    fn a_chirp_follows_the_real_queue_not_the_target() {
        let api = MockApi::with(&["a"]);
        api.set_clock("a", 1.0);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.feed(1000.0, 1000.0, &[0.0]); // prefill 100 ms
        api.advance_ms(41.0, RATE); // the device drained it to about 60 ms
        let before = api.0.lock().unwrap().written["a"].len();
        // sound at now + the real queue (60 ms), not at now + the 100 ms target
        e.play_chirp("a", 1001.0 + 60.0, vec![0.5]).unwrap();
        e.feed(1001.0, 1001.0, &[0.0]);
        let g = api.0.lock().unwrap();
        let at = g.written["a"]
            .iter()
            .position(|v| *v != 0.0)
            .expect("chirp dropped");
        assert!(
            (before..=before + 1).contains(&at),
            "chirp at {at}, write began at {before}"
        );
    }

    #[test]
    fn a_frame_that_is_already_too_old_does_not_set_the_delay() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.feed(700.0, 1000.0, &[0.0]); // 300 ms old with a 250 ms playout delay
        assert!(!e.is_anchored("a"));
        assert!(api
            .0
            .lock()
            .unwrap()
            .written
            .get("a")
            .is_none_or(|v| v.is_empty()));
        e.feed(990.0, 1000.0, &[0.0]); // 10 ms old: schedulable
        assert!(e.is_anchored("a"));
        assert_eq!(e.queue_target_ms("a"), Some(100.0));
    }

    #[test]
    fn capture_resuming_after_a_gap_refills_the_device_queue() {
        let api = MockApi::with(&["a"]);
        api.set_clock("a", 1.0);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        for i in 0..50 {
            e.feed(1000.0 + i as f64, 1000.0 + i as f64, &[0.0]);
            api.advance_ms(1.0, RATE);
        }
        api.advance_ms(2000.0, RATE); // capture stopped; the device drained everything
        let before = api.0.lock().unwrap().written["a"].len();
        e.feed(4000.0, 4000.0, &[0.0]); // capture is back
        let after = api.0.lock().unwrap().written["a"].len();
        assert!(
            after - before >= 100,
            "queue was not refilled: wrote {}",
            after - before
        );
    }

    #[test]
    fn a_failed_device_scan_keeps_the_streams_open() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        api.0.lock().unwrap().fail_list = true;
        assert!(e.poll().is_empty());
        assert_eq!(e.active(), ids(&["a"]));
        api.0.lock().unwrap().fail_list = false;
        assert!(
            e.poll().is_empty(),
            "nothing was lost, so nothing comes back"
        );
        assert_eq!(e.active(), ids(&["a"]));
    }

    #[test]
    fn tick_plays_a_chirp_when_capture_is_idle() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.play_chirp("a", 1100.0, vec![0.5]).unwrap();
        for i in 0..40 {
            e.tick(1000.0 + i as f64 * 20.0);
        }
        assert!(!e.has_pending_chirps());
        assert!(api.0.lock().unwrap().written["a"].iter().any(|v| *v != 0.0));
    }

    #[test]
    fn tick_leaves_the_streams_alone_when_nothing_is_waiting() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        for i in 0..40 {
            e.tick(1000.0 + i as f64 * 20.0);
        }
        assert!(api
            .0
            .lock()
            .unwrap()
            .written
            .get("a")
            .is_none_or(|v| v.is_empty()));
    }

    #[test]
    fn tick_does_not_interfere_while_capture_is_feeding() {
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.play_chirp("a", 5000.0, vec![0.5]).unwrap();
        e.feed(1000.0, 1000.0, &[0.0]);
        let before = api.0.lock().unwrap().written["a"].len();
        e.tick(1010.0); // capture fed 10 ms ago: still running
        assert_eq!(api.0.lock().unwrap().written["a"].len(), before);
    }

    #[test]
    fn pending_chirps_are_reported_until_they_have_played() {
        let mut e = Engine::new(MockApi::with(&["a"]), RATE, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        assert!(!e.has_pending_chirps());
        e.play_chirp("a", 1500.0, vec![0.5]).unwrap();
        assert!(e.has_pending_chirps());
        feed_silence(&mut e, 1000.0, 700);
        assert!(!e.has_pending_chirps());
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
    fn opposite_device_clocks_stay_within_25_ms_of_target_and_of_each_other_over_30_minutes() {
        const R: u32 = 8000;
        const TICK_MS: f64 = 20.0;
        let api = MockApi::with(&["fast", "slow"]);
        api.set_clock("fast", 1.0 + 50e-6);
        api.set_clock("slow", 1.0 - 50e-6);
        let mut e = Engine::new(api.clone(), R, 1, 250.0);
        e.start(&ids(&["fast", "slow"])).unwrap();
        let frames = (TICK_MS * R as f64 / 1000.0) as usize;
        let chunk = vec![0.1f32; frames];
        let ticks = (30.0 * 60_000.0 / TICK_MS) as usize;
        let (mut worst_target, mut worst_gap) = (0.0_f64, 0.0_f64);
        for i in 0..ticks {
            let t = 1000.0 + i as f64 * TICK_MS;
            api.advance_ms(TICK_MS, R);
            // The level the controller regulates is the one just before a write, right after
            // the device has played this tick; the write then adds one tick on top.
            let (f, s) = (api.queue_ms("fast", R), api.queue_ms("slow", R));
            e.feed(t, t, &chunk);
            if i == 0 {
                continue; // the first feed only fills the buffer to its target
            }
            worst_target = worst_target
                .max((f - DRIFT_TARGET_MS).abs())
                .max((s - DRIFT_TARGET_MS).abs());
            worst_gap = worst_gap.max((f - s).abs());
        }
        assert!(
            worst_target <= 25.0,
            "endpoint left its target by {worst_target} ms"
        );
        assert!(worst_gap <= 25.0, "endpoints drifted {worst_gap} ms apart");
        // each clock really is being compensated, in opposite directions
        assert!(e.drift_ratio("fast").unwrap() < 1.0);
        assert!(e.drift_ratio("slow").unwrap() > 1.0);
    }

    #[test]
    fn a_buffer_that_is_too_full_squeezes_the_stream_and_one_too_empty_stretches_it() {
        const R: u32 = 1000;
        let api = MockApi::with(&["a"]);
        api.set_clock("a", 1.0);
        let mut e = Engine::new(api.clone(), R, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.feed(0.0, 0.0, &[0.0; 20]); // prefill happens here
        api.set_queue_frames("a", 140.0);
        e.feed(20.0, 20.0, &[0.0; 20]);
        assert!(e.drift_ratio("a").unwrap() > 1.0);
        api.set_queue_frames("a", 60.0);
        e.feed(40.0, 40.0, &[0.0; 20]);
        assert!(e.drift_ratio("a").unwrap() < 1.0);
    }

    #[test]
    fn the_first_feed_fills_the_buffer_to_the_target_without_changing_when_sound_plays() {
        const R: u32 = 1000;
        let api = MockApi::with(&["a"]);
        api.set_clock("a", 1.0);
        let mut e = Engine::new(api.clone(), R, 1, 250.0);
        e.start(&ids(&["a"])).unwrap();
        e.feed(1000.0, 1000.0, &[1.0]);
        assert_eq!(api.0.lock().unwrap().first_write["a"], 100); // 100 ms of prefill
        for i in 1..400 {
            api.advance_ms(1.0, R); // the device plays 1 ms between feeds
            e.feed(1000.0 + i as f64, 1000.0 + i as f64, &[0.0]);
        }
        assert_eq!(first_sound(&api, "a"), 250);
    }

    #[test]
    fn a_short_playout_delay_prefills_only_as_far_as_the_delay_allows() {
        const R: u32 = 1000;
        let api = MockApi::with(&["a"]);
        let mut e = Engine::new(api.clone(), R, 1, 40.0);
        e.start(&ids(&["a"])).unwrap();
        e.feed(0.0, 0.0, &[1.0]);
        for i in 1..100 {
            e.feed(i as f64, i as f64, &[0.0]);
        }
        assert_eq!(api.0.lock().unwrap().first_write["a"], 40);
        assert_eq!(first_sound(&api, "a"), 40);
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
