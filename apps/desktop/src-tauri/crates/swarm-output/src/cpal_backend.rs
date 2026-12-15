//! Real OS output streams through cpal (WASAPI, CoreAudio, ALSA/PipeWire-Pulse).
//!
//! cpal's `Stream` is not `Send` on every platform, so each endpoint's stream lives on
//! its own thread; `write` only pushes into a shared ring the audio callback drains.
//! Thin on purpose: all timing and delay logic is in the tested, platform-neutral engine.

use crate::engine::{Endpoint, OutputApi, OutputStream};
use crate::format::{
    assign_ids, choose_format, queued_engine_frames, to_i16, to_u16, ConfigRange, FormatAdapter,
    SampleKind,
};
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

/// Every output device with its stable id, or `None` if the OS could not be asked.
fn named_devices() -> Option<Vec<(String, String, cpal::Device)>> {
    let host = cpal::default_host();
    let devices: Vec<(String, cpal::Device)> = host
        .output_devices()
        .ok()?
        .filter_map(|d| d.name().ok().map(|n| (n, d)))
        .collect();
    let names: Vec<String> = devices.iter().map(|(n, _)| n.clone()).collect();
    let ids = assign_ids(&names);
    Some(
        devices
            .into_iter()
            .zip(ids)
            .map(|((name, dev), id)| (id, name, dev))
            .collect(),
    )
}

/// Ask the device for what it supports, grouped by sample type.
fn offered(device: &cpal::Device) -> Result<Vec<(SampleKind, Vec<ConfigRange>)>, OutputError> {
    let mut out: Vec<(SampleKind, Vec<ConfigRange>)> = Vec::new();
    for c in device
        .supported_output_configs()
        .map_err(|e| OutputError::Stream(e.to_string()))?
    {
        let kind = match c.sample_format() {
            cpal::SampleFormat::F32 => SampleKind::F32,
            cpal::SampleFormat::I16 => SampleKind::I16,
            cpal::SampleFormat::U16 => SampleKind::U16,
            _ => continue,
        };
        out.push((
            kind,
            vec![ConfigRange {
                channels: c.channels(),
                min_rate: c.min_sample_rate().0,
                max_rate: c.max_sample_rate().0,
            }],
        ));
    }
    Ok(out)
}

/// A terminal error reported by the device after it started (unplugged, driver reset).
type Failure = Arc<Mutex<Option<String>>>;

fn build<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    ring: Ring,
    failure: Failure,
    conv: fn(f32) -> T,
) -> Result<cpal::Stream, OutputError>
where
    T: cpal::SizedSample + Send + 'static,
{
    device
        .build_output_stream(
            config,
            move |data: &mut [T], _| {
                let mut q = ring.lock().unwrap_or_else(|p| p.into_inner());
                for s in data.iter_mut() {
                    *s = conv(q.pop_front().unwrap_or(0.0));
                }
            },
            move |e| {
                let mut f = failure.lock().unwrap_or_else(|p| p.into_inner());
                f.get_or_insert_with(|| e.to_string());
            },
            None,
        )
        .map_err(|e| OutputError::Stream(e.to_string()))
}

/// cpal's `play()` only queues the start on some hosts (WASAPI); a failed start arrives later
/// through the error callback. Wait briefly so that case is reported instead of ignored.
const START_CONFIRM: std::time::Duration = std::time::Duration::from_millis(150);

impl OutputApi for CpalApi {
    fn try_list(&self) -> Option<Vec<Endpoint>> {
        let devices = named_devices()?;
        let default = cpal::default_host()
            .default_output_device()
            .and_then(|d| d.name().ok());
        // Ask the OS how each device is connected; the name is only the fallback.
        let known = os_transport::probe();
        let mut default_taken = false;
        Some(
            devices
                .into_iter()
                .map(|(id, name, _)| {
                    let transport = resolve(&name, &known);
                    let is_default = !default_taken && default.as_deref() == Some(name.as_str());
                    default_taken |= is_default;
                    Endpoint {
                        id,
                        bluetooth: transport == Transport::Bluetooth,
                        transport,
                        is_default,
                        name,
                    }
                })
                .collect(),
        )
    }

    fn list(&self) -> Vec<Endpoint> {
        self.try_list().unwrap_or_default()
    }

    fn open(
        &mut self,
        id: &str,
        rate: u32,
        channels: usize,
    ) -> Result<Box<dyn OutputStream>, OutputError> {
        let ring: Ring = Arc::new(Mutex::new(VecDeque::new()));
        let failure: Failure = Arc::new(Mutex::new(None));
        let (stop_tx, stop_rx) = channel::<()>();
        let (ready_tx, ready_rx) = channel::<Result<(u32, u16), OutputError>>();
        let id_owned = id.to_string();
        let cb_ring = ring.clone();
        let cb_failure = failure.clone();
        let handle = std::thread::spawn(move || {
            let built = (|| {
                let device = named_devices()
                    .ok_or_else(|| OutputError::Stream("could not list output devices".into()))?
                    .into_iter()
                    .find(|(did, _, _)| did == &id_owned)
                    .map(|(_, _, d)| d)
                    .ok_or_else(|| OutputError::NotFound(id_owned.clone()))?;
                // Prefer the requested format; take what the device supports otherwise and let
                // the stream convert (see `FormatAdapter`). Float is preferred, not required.
                let offered = offered(&device)?;
                let (kind, dev_rate, dev_ch) = choose_format(&offered, rate, channels as u16)
                    .ok_or_else(|| {
                        OutputError::Stream("device offers no usable output format".into())
                    })?;
                let config = cpal::StreamConfig {
                    channels: dev_ch,
                    sample_rate: cpal::SampleRate(dev_rate),
                    buffer_size: cpal::BufferSize::Default,
                };
                let stream = match kind {
                    SampleKind::F32 => {
                        build::<f32>(&device, &config, cb_ring, cb_failure.clone(), |v| v)?
                    }
                    SampleKind::I16 => {
                        build::<i16>(&device, &config, cb_ring, cb_failure.clone(), to_i16)?
                    }
                    SampleKind::U16 => {
                        build::<u16>(&device, &config, cb_ring, cb_failure.clone(), to_u16)?
                    }
                };
                stream
                    .play()
                    .map_err(|e| OutputError::Stream(e.to_string()))?;
                let deadline = std::time::Instant::now() + START_CONFIRM;
                while std::time::Instant::now() < deadline {
                    if let Some(msg) = cb_failure.lock().unwrap_or_else(|p| p.into_inner()).clone()
                    {
                        return Err(OutputError::Stream(msg));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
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
                failure,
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
    /// Set by the device callback when playback has died; `write` then reports it.
    failure: Failure,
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
        if let Some(msg) = self
            .failure
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
        {
            return Err(OutputError::Stream(msg));
        }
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
