//! Real OS output streams through cpal (WASAPI, CoreAudio, ALSA/PipeWire-Pulse).
//!
//! cpal's `Stream` is not `Send` on every platform, so each endpoint's stream lives on
//! its own thread; `write` only pushes into a shared ring the audio callback drains.
//! Thin on purpose: all timing and delay logic is in the tested, platform-neutral engine.

use crate::engine::{Endpoint, OutputApi, OutputStream};
use crate::format::{choose_config, queued_engine_frames, ConfigRange, FormatAdapter};
use crate::transport::{resolve, Transport};
use crate::{os_transport, OutputError};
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

impl OutputApi for CpalApi {
    fn list(&self) -> Vec<Endpoint> {
        let host = cpal::default_host();
        let default = host.default_output_device().and_then(|d| d.name().ok());
        // Ask the OS how each device is connected; the name is only the fallback.
        let known = os_transport::probe();
        host.output_devices()
            .map(|it| {
                it.filter_map(|d| d.name().ok())
                    .map(|name| {
                        let transport = resolve(&name, &known);
                        Endpoint {
                            id: name.clone(),
                            bluetooth: transport == Transport::Bluetooth,
                            transport,
                            is_default: default.as_deref() == Some(name.as_str()),
                            name,
                        }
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
        let (ready_tx, ready_rx) = channel::<Result<(u32, u16), OutputError>>();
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
                // Prefer the requested format; otherwise take what the device supports and let
                // the stream convert (see `FormatAdapter`).
                let ranges: Vec<ConfigRange> = device
                    .supported_output_configs()
                    .map_err(|e| OutputError::Stream(e.to_string()))?
                    .filter(|c| c.sample_format() == cpal::SampleFormat::F32)
                    .map(|c| ConfigRange {
                        channels: c.channels(),
                        min_rate: c.min_sample_rate().0,
                        max_rate: c.max_sample_rate().0,
                    })
                    .collect();
                let (dev_rate, dev_ch) =
                    choose_config(&ranges, rate, channels as u16).ok_or_else(|| {
                        OutputError::Stream("device offers no 32-bit float output format".into())
                    })?;
                let config = cpal::StreamConfig {
                    channels: dev_ch,
                    sample_rate: cpal::SampleRate(dev_rate),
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
                Ok((stream, dev_rate, dev_ch))
            })();
            match built {
                Ok((stream, dev_rate, dev_ch)) => {
                    let _ = ready_tx.send(Ok((dev_rate, dev_ch)));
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
            Ok(Ok((dev_rate, dev_ch))) => Ok(Box::new(CpalStream {
                ring,
                cap: dev_rate as usize * dev_ch as usize * MAX_BUFFER_SECS,
                adapter: FormatAdapter::new(rate, channels, dev_rate, dev_ch as usize),
                scratch: Vec::new(),
                dev_ch: dev_ch as usize,
                dev_rate,
                engine_rate: rate,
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
    /// Ring capacity in device samples.
    cap: usize,
    adapter: FormatAdapter,
    scratch: Vec<f32>,
    dev_ch: usize,
    dev_rate: u32,
    engine_rate: u32,
    stop: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl OutputStream for CpalStream {
    fn write(&mut self, interleaved: &[f32]) -> Result<(), OutputError> {
        self.scratch.clear();
        self.adapter.process(interleaved, &mut self.scratch);
        let mut q = self.ring.lock().unwrap();
        if q.len() + self.scratch.len() > self.cap {
            // The device stopped consuming: drop the oldest audio rather than grow forever.
            let over = q.len() + self.scratch.len() - self.cap;
            let n = over.min(q.len());
            q.drain(..n);
        }
        q.extend(self.scratch.iter());
        Ok(())
    }

    fn queued_frames(&self) -> usize {
        let samples = self.ring.lock().unwrap().len();
        queued_engine_frames(samples, self.dev_ch, self.dev_rate, self.engine_rate)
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
