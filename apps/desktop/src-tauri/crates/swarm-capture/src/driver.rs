//! Runs a [`CaptureSession`] on its own thread against the wall clock. The shell
//! (Tauri) talks to it by message; outputs come back through one callback.

use crate::backend::{CaptureBackend, SourceInfo};
use crate::session::{CaptureSession, Output, SessionConfig};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::thread::JoinHandle;
use std::time::Duration;

enum Cmd {
    Start,
    Stop,
    Select(Option<String>),
    Retry,
    Sources(Sender<Vec<SourceInfo>>),
    Shutdown,
}

/// Tick period: well under a 20 ms frame so frames leave promptly.
const TICK: Duration = Duration::from_millis(5);

pub struct CaptureDriver {
    tx: Option<Sender<Cmd>>,
    handle: Option<JoinHandle<()>>,
}

impl CaptureDriver {
    /// `factory` runs on the capture thread, so thread-bound OS state (COM apartments) is created there.
    pub fn spawn<F, O>(factory: F, cfg: SessionConfig, mut on_output: O) -> Self
    where
        F: FnOnce() -> Box<dyn CaptureBackend> + Send + 'static,
        O: FnMut(Output) + Send + 'static,
    {
        let (tx, rx) = channel::<Cmd>();
        let handle = std::thread::Builder::new()
            .name("swarm-capture".into())
            .spawn(move || {
                let mut session = CaptureSession::new(factory(), cfg);
                loop {
                    // Drain commands, then tick once; recv_timeout doubles as the pacing sleep.
                    match rx.recv_timeout(TICK) {
                        Ok(Cmd::Shutdown) | Err(RecvTimeoutError::Disconnected) => {
                            for o in session.stop(crate::now_ms()) {
                                on_output(o);
                            }
                            return;
                        }
                        Ok(cmd) => {
                            let now = crate::now_ms();
                            let outs = match cmd {
                                Cmd::Start => session.start(now),
                                Cmd::Stop => session.stop(now),
                                Cmd::Select(id) => session.select_source(now, id),
                                Cmd::Retry => session.retry(now),
                                Cmd::Sources(reply) => {
                                    let _ = reply.send(session.sources());
                                    vec![]
                                }
                                Cmd::Shutdown => unreachable!(),
                            };
                            for o in outs {
                                on_output(o);
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                    }
                    for o in session.tick(crate::now_ms()) {
                        on_output(o);
                    }
                }
            })
            .expect("spawn capture thread");
        Self {
            tx: Some(tx),
            handle: Some(handle),
        }
    }

    fn send(&self, c: Cmd) {
        if let Some(tx) = &self.tx {
            let _ = tx.send(c);
        }
    }

    pub fn start(&self) {
        self.send(Cmd::Start);
    }
    pub fn stop(&self) {
        self.send(Cmd::Stop);
    }
    pub fn select_source(&self, id: Option<String>) {
        self.send(Cmd::Select(id));
    }
    /// Re-attempt capture after the user changed an OS permission.
    pub fn retry(&self) {
        self.send(Cmd::Retry);
    }

    /// Blocks briefly for the capture thread's answer; empty if it has shut down.
    pub fn sources(&self) -> Vec<SourceInfo> {
        let Some(tx) = &self.tx else { return vec![] };
        let (rtx, rrx) = channel();
        if tx.send(Cmd::Sources(rtx)).is_err() {
            return vec![];
        }
        rrx.recv_timeout(Duration::from_secs(2)).unwrap_or_default()
    }

    /// Stops capture and joins the thread. Idempotent.
    pub fn shutdown(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Cmd::Shutdown);
        }
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for CaptureDriver {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl<T: CaptureBackend + ?Sized> CaptureBackend for Box<T> {
    fn list_sources(&self) -> Vec<SourceInfo> {
        (**self).list_sources()
    }
    fn permission(&self) -> crate::permission::PermissionState {
        (**self).permission()
    }
    fn start(
        &mut self,
        p: &crate::backend::StartParams,
        now_ms: f64,
    ) -> Result<(), crate::CaptureError> {
        (**self).start(p, now_ms)
    }
    fn stop(&mut self) {
        (**self).stop()
    }
    fn poll(&mut self, now_ms: f64) -> Vec<crate::backend::BackendEvent> {
        (**self).poll(now_ms)
    }
    fn device_latency_ms(&self) -> f64 {
        (**self).device_latency_ms()
    }
    fn release(&mut self) {
        (**self).release()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::FakeBackend;
    use crate::device_watch::WatchConfig;
    use crate::exclusion::ExclusionPolicy;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    fn cfg() -> SessionConfig {
        SessionConfig {
            device: None,
            exclusion: ExclusionPolicy::new(std::process::id()),
            watch: WatchConfig::default(),
            permission_settings_name: "Settings".into(),
            permission_deep_link: None,
        }
    }

    fn spawn_fake() -> (CaptureDriver, Arc<Mutex<Vec<Output>>>) {
        let outs = Arc::new(Mutex::new(vec![]));
        let o2 = outs.clone();
        let d = CaptureDriver::spawn(
            || Box::new(FakeBackend::new()),
            cfg(),
            move |o| o2.lock().unwrap().push(o),
        );
        (d, outs)
    }

    fn frames(outs: &Arc<Mutex<Vec<Output>>>) -> Vec<u32> {
        outs.lock()
            .unwrap()
            .iter()
            .filter_map(|o| {
                if let Output::Frame(f) = o {
                    Some(f.seq)
                } else {
                    None
                }
            })
            .collect()
    }

    #[test]
    fn running_capture_produces_frames_in_real_time() {
        let (mut d, outs) = spawn_fake();
        d.start();
        std::thread::sleep(Duration::from_millis(600));
        d.shutdown();
        let seqs = frames(&outs);
        assert!(
            // 30 expected; a loaded CI runner can oversleep the 600 ms, so the ceiling is generous.
            seqs.len() >= 15 && seqs.len() <= 45,
            "{} frames in 600 ms",
            seqs.len()
        );
        assert!(
            seqs.windows(2).all(|w| w[1] == w[0] + 1),
            "contiguous seq: {seqs:?}"
        );
    }

    #[test]
    fn levels_and_state_are_reported() {
        let (mut d, outs) = spawn_fake();
        d.start();
        std::thread::sleep(Duration::from_millis(300));
        d.shutdown();
        let o = outs.lock().unwrap();
        assert!(o.iter().any(|x| matches!(x, Output::Level(_))));
        assert!(o
            .iter()
            .any(|x| matches!(x, Output::State(crate::session::SessionState::Capturing))));
    }

    #[test]
    fn stop_ends_the_flow_of_frames() {
        let (mut d, outs) = spawn_fake();
        d.start();
        std::thread::sleep(Duration::from_millis(300));
        d.stop();
        std::thread::sleep(Duration::from_millis(100));
        let n = frames(&outs).len();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(frames(&outs).len(), n, "no frames after stop");
        d.shutdown();
    }

    #[test]
    fn sources_come_back_from_the_capture_thread() {
        let (mut d, _) = spawn_fake();
        let s = d.sources();
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].id, "A");
        d.shutdown();
        assert!(
            d.sources().is_empty(),
            "after shutdown there is no thread to ask"
        );
    }

    #[test]
    fn shutdown_is_idempotent_and_drop_joins() {
        let (mut d, _) = spawn_fake();
        d.start();
        d.shutdown();
        d.shutdown();
        let (d2, _) = spawn_fake();
        drop(d2); // must not hang or panic
    }

    #[test]
    fn commands_after_shutdown_are_ignored_not_panics() {
        let (mut d, _) = spawn_fake();
        d.shutdown();
        d.start();
        d.stop();
        d.select_source(Some("A".into()));
    }

    #[test]
    fn a_start_error_is_surfaced_as_state_not_a_crash() {
        let outs = Arc::new(Mutex::new(vec![]));
        let o2 = outs.clone();
        let mut d = CaptureDriver::spawn(
            || {
                let mut b = FakeBackend::new();
                b.start_error = Some(crate::CaptureError::NoDevice);
                Box::new(b)
            },
            cfg(),
            move |o| o2.lock().unwrap().push(o),
        );
        d.start();
        std::thread::sleep(Duration::from_millis(200));
        d.shutdown();
        assert!(outs.lock().unwrap().iter().any(|x| matches!(
            x,
            // A failed start is retried (Recovering) before giving up (NoDevice).
            Output::State(
                crate::session::SessionState::Recovering | crate::session::SessionState::NoDevice
            )
        )));
    }
}
