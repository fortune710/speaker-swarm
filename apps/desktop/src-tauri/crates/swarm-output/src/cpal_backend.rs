//! Real OS output streams through cpal (WASAPI, CoreAudio, ALSA/PipeWire-Pulse).
//!
//! cpal's `Stream` is not `Send` on every platform, so each endpoint's stream lives on
//! its own thread; `write` only pushes into a shared ring the audio callback drains.
//! Thin on purpose: all timing and delay logic is in the tested, platform-neutral engine.

use crate::engine::{Endpoint, OutputApi, OutputStream};
use crate::OutputError;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::collections::VecDeque;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

/// Cap the ring at 2 s so a stalled device cannot grow memory without bound.
const MAX_BUFFER_SECS: usize = 2;

type Ring = Arc<Mutex<VecDeque<f32>>>;

pub struct CpalApi;

impl CpalApi {
    pub fn new() -> Self {
        Self
    }
}

impl Default for CpalApi {
    fn default() -> Self {
        Self::new()
    }
}

/// Best-effort Bluetooth hint from the device name. The OS transport type is the reliable
/// signal (CoreAudio transport type, the Windows endpoint enumerator, BlueZ sink names);
/// until those are wired in, the UI lists every output and flags the ones named like Bluetooth.
pub fn looks_bluetooth(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.contains("bluez") || n.contains("bluetooth") || n.contains("a2dp")
}

impl OutputApi for CpalApi {
    fn list(&self) -> Vec<Endpoint> {
        let host = cpal::default_host();
        let default = host.default_output_device().and_then(|d| d.name().ok());
        host.output_devices()
            .map(|it| {
                it.filter_map(|d| d.name().ok())
                    .map(|name| Endpoint {
                        id: name.clone(),
                        bluetooth: looks_bluetooth(&name),
                        is_default: default.as_deref() == Some(name.as_str()),
                        name,
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn open(
        &mut self,
        id: &str,
        rate: u32,
        channels: usize,
    ) -> Result<Box<dyn OutputStream>, OutputError> {
        let ring: Ring = Arc::new(Mutex::new(VecDeque::new()));
        let (stop_tx, stop_rx) = channel::<()>();
        let (ready_tx, ready_rx) = channel::<Result<(), OutputError>>();
        let id_owned = id.to_string();
        let cb_ring = ring.clone();
        let handle = std::thread::spawn(move || {
            let built = (|| {
                let host = cpal::default_host();
                let device = host
                    .output_devices()
                    .map_err(|e| OutputError::Stream(e.to_string()))?
                    .find(|d| d.name().ok().as_deref() == Some(id_owned.as_str()))
                    .ok_or_else(|| OutputError::NotFound(id_owned.clone()))?;
                let config = cpal::StreamConfig {
                    channels: channels as u16,
                    sample_rate: cpal::SampleRate(rate),
                    buffer_size: cpal::BufferSize::Default,
                };
                let stream = device
                    .build_output_stream(
                        &config,
                        move |data: &mut [f32], _| {
                            let mut q = cb_ring.lock().unwrap();
                            for s in data.iter_mut() {
                                *s = q.pop_front().unwrap_or(0.0);
                            }
                        },
                        |_e| {},
                        None,
                    )
                    .map_err(|e| OutputError::Stream(e.to_string()))?;
                stream
                    .play()
                    .map_err(|e| OutputError::Stream(e.to_string()))?;
                Ok(stream)
            })();
            match built {
                Ok(stream) => {
                    let _ = ready_tx.send(Ok(()));
                    // Hold the stream until the endpoint is closed.
                    let _ = stop_rx.recv();
                    drop(stream);
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            }
        });
        match ready_rx.recv() {
            Ok(Ok(())) => Ok(Box::new(CpalStream {
                ring,
                cap: rate as usize * channels * MAX_BUFFER_SECS,
                stop: Some(stop_tx),
                thread: Some(handle),
            })),
            Ok(Err(e)) => {
                let _ = handle.join();
                Err(e)
            }
            Err(_) => Err(OutputError::Stream("output thread ended early".into())),
        }
    }
}

struct CpalStream {
    ring: Ring,
    cap: usize,
    stop: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl OutputStream for CpalStream {
    fn write(&mut self, interleaved: &[f32]) -> Result<(), OutputError> {
        let mut q = self.ring.lock().unwrap();
        if q.len() + interleaved.len() > self.cap {
            // The device stopped consuming: drop the oldest audio rather than grow forever.
            let over = q.len() + interleaved.len() - self.cap;
            let n = over.min(q.len());
            q.drain(..n);
        }
        q.extend(interleaved);
        Ok(())
    }
}

impl Drop for CpalStream {
    fn drop(&mut self) {
        if let Some(tx) = self.stop.take() {
            let _ = tx.send(());
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bluetooth_names_are_flagged() {
        assert!(looks_bluetooth("bluez_output.AA_BB.1"));
        assert!(looks_bluetooth("JBL Flip 6 (Bluetooth)"));
        assert!(!looks_bluetooth("MacBook Pro Speakers"));
    }
}
