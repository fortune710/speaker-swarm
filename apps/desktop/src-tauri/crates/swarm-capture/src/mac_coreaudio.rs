//! Real [`MacApi`] over CoreAudio process taps (macOS 14.2+).
//!
//! A global stereo tap (optionally excluding our own process) is attached to a
//! private aggregate device whose IOProc delivers the mixed system audio.
//! ScreenCaptureKit (macOS 13) is not implemented: `sck_available()` is false so
//! strategy selection falls back to the BlackHole guidance. Validated on real
//! hardware only (docs/capture-acceptance.md); CI proves it compiles.
#![cfg(target_os = "macos")]

use crate::backend::SourceInfo;
use crate::mac::{MacApi, MacEvent, MacVersion, Strategy, TccStatus};
use crate::CaptureError;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::AnyThread;
use objc2_core_audio::*;
use objc2_core_audio_types::*;
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString};
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::mpsc::{channel, Receiver, Sender};

const SYSTEM_SOURCE_ID: &str = "system";
/// kAudioHardwareIllegalOperationError ('nope'): what CoreAudio returns when the
/// audio-capture permission is refused.
const STATUS_NOPE: i32 = 0x6e6f_7065;

struct Shared {
    tx: Sender<MacEvent>,
    rate: u32,
    channels: usize,
}

pub struct CoreAudioMac {
    tap: AudioObjectID,
    agg: AudioObjectID,
    proc_id: AudioDeviceIOProcID,
    shared: *mut Shared,
    rx: Option<Receiver<MacEvent>>,
    tcc: TccStatus,
}

// SAFETY: `shared` is only dereferenced by the CoreAudio IO thread while the
// proc is registered, and freed after the proc is destroyed.
unsafe impl Send for CoreAudioMac {}

impl Default for CoreAudioMac {
    fn default() -> Self {
        Self::new()
    }
}

impl CoreAudioMac {
    pub fn new() -> Self {
        Self {
            tap: 0,
            agg: 0,
            proc_id: None,
            shared: std::ptr::null_mut(),
            rx: None,
            tcc: TccStatus::NotDetermined,
        }
    }
}

/// Upcast any Objective-C object for use as a dictionary value.
fn obj<T: objc2::Message>(x: Retained<T>) -> Retained<AnyObject> {
    // SAFETY: every Objective-C object is an AnyObject.
    unsafe { Retained::cast_unchecked(x) }
}

fn prop(selector: u32) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    }
}

unsafe fn get_prop<T>(obj: AudioObjectID, selector: u32) -> Result<T, i32> {
    let addr = prop(selector);
    // SAFETY: only plain C data (ints, floats, ASBD) is read this way.
    let mut v: T = std::mem::zeroed();
    let mut size = std::mem::size_of::<T>() as u32;
    let st = AudioObjectGetPropertyData(
        obj,
        NonNull::from(&addr),
        0,
        std::ptr::null(),
        NonNull::from(&mut size),
        NonNull::new_unchecked(&mut v as *mut T as *mut c_void),
    );
    if st == 0 {
        Ok(v)
    } else {
        Err(st)
    }
}

fn os_version() -> MacVersion {
    let mut buf = [0u8; 32];
    let mut len = buf.len();
    let name = c"kern.osproductversion";
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            buf.as_mut_ptr() as *mut c_void,
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    let s = if rc == 0 {
        String::from_utf8_lossy(&buf[..len.saturating_sub(1)]).into_owned()
    } else {
        String::new()
    };
    let mut it = s.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    MacVersion {
        major: it.next().unwrap_or(0),
        minor: it.next().unwrap_or(0),
    }
}

fn default_output_uid() -> Option<Retained<NSString>> {
    unsafe {
        let dev: AudioObjectID = get_prop(
            kAudioObjectSystemObject as u32,
            kAudioHardwarePropertyDefaultOutputDevice,
        )
        .ok()?;
        // The UID property is a +1 retained CFString, toll-free bridged to NSString.
        let addr = prop(kAudioDevicePropertyDeviceUID);
        let mut cf: *mut AnyObject = std::ptr::null_mut();
        let mut size = std::mem::size_of::<*mut AnyObject>() as u32;
        let st = AudioObjectGetPropertyData(
            dev,
            NonNull::from(&addr),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
            NonNull::new_unchecked(&mut cf as *mut _ as *mut c_void),
        );
        if st != 0 || cf.is_null() {
            return None;
        }
        Retained::from_raw(cf as *mut NSString)
    }
}

unsafe extern "C-unwind" fn io_proc(
    _dev: AudioObjectID,
    _now: NonNull<AudioTimeStamp>,
    input: NonNull<AudioBufferList>,
    _in_time: NonNull<AudioTimeStamp>,
    _output: NonNull<AudioBufferList>,
    _out_time: NonNull<AudioTimeStamp>,
    client: *mut c_void,
) -> i32 {
    let shared = &*(client as *const Shared);
    let list = input.as_ref();
    let bufs = std::slice::from_raw_parts(list.mBuffers.as_ptr(), list.mNumberBuffers as usize);
    let ch = shared.channels;
    let data: Vec<f32> = match bufs {
        [] => return 0,
        // Interleaved: one buffer carrying every channel.
        [b] if b.mNumberChannels as usize == ch => {
            let n = b.mDataByteSize as usize / 4;
            std::slice::from_raw_parts(b.mData as *const f32, n).to_vec()
        }
        // Planar: one mono buffer per channel.
        planes => {
            let frames = planes[0].mDataByteSize as usize / 4;
            let mut out = vec![0.0f32; frames * planes.len().min(ch)];
            for (c, b) in planes.iter().take(ch).enumerate() {
                let p = std::slice::from_raw_parts(b.mData as *const f32, frames);
                for (i, v) in p.iter().enumerate() {
                    out[i * planes.len().min(ch) + c] = *v;
                }
            }
            out
        }
    };
    let _ = shared.tx.send(MacEvent::Buffer {
        host_ms: crate::now_ms(),
        data,
        rate: shared.rate,
        channels: ch,
        pid: None,
    });
    0
}

impl MacApi for CoreAudioMac {
    fn version(&self) -> MacVersion {
        os_version()
    }

    /// ScreenCaptureKit audio is not implemented; macOS 13 falls back to BlackHole guidance.
    fn sck_available(&self) -> bool {
        false
    }

    fn virtual_driver_installed(&self) -> bool {
        std::fs::read_dir("/Library/Audio/Plug-Ins/HAL")
            .map(|d| {
                d.flatten().any(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .to_lowercase()
                        .contains("blackhole")
                })
            })
            .unwrap_or(false)
    }

    /// macOS exposes no query for the audio-capture permission: it is learned from
    /// the outcome of creating the tap (the system prompts on first use).
    fn tcc_status(&self) -> TccStatus {
        self.tcc
    }

    fn output_devices(&self) -> Vec<SourceInfo> {
        // A global tap captures every process regardless of output device.
        vec![SourceInfo {
            id: SYSTEM_SOURCE_ID.into(),
            name: "System audio".into(),
            is_default: true,
        }]
    }

    fn create_capture(
        &mut self,
        strategy: Strategy,
        _device: Option<&str>,
        excluded_pids: &[u32],
    ) -> Result<(), CaptureError> {
        self.destroy_capture();
        if strategy != Strategy::ProcessTap {
            return Err(CaptureError::Unsupported(
                "only the CoreAudio process tap is implemented, so system audio capture needs macOS 14.2 or later (installing BlackHole will not help yet)"
                    .into(),
            ));
        }
        unsafe {
            // PIDs → audio process objects. A process that has produced no audio has none
            // yet, so it is simply skipped (nothing of ours to exclude).
            let mut excluded: Vec<Retained<NSNumber>> = vec![];
            for pid in excluded_pids {
                let addr = prop(kAudioHardwarePropertyTranslatePIDToProcessObject);
                let mut obj: AudioObjectID = 0;
                let mut size = std::mem::size_of::<AudioObjectID>() as u32;
                let st = AudioObjectGetPropertyData(
                    kAudioObjectSystemObject as u32,
                    NonNull::from(&addr),
                    std::mem::size_of::<u32>() as u32,
                    pid as *const u32 as *const c_void,
                    NonNull::from(&mut size),
                    NonNull::new_unchecked(&mut obj as *mut _ as *mut c_void),
                );
                if st == 0 && obj != 0 {
                    excluded.push(NSNumber::new_u32(obj));
                }
            }
            let arr = NSArray::from_retained_slice(&excluded);
            let desc = CATapDescription::initStereoGlobalTapButExcludeProcesses(
                CATapDescription::alloc(),
                &arr,
            );
            desc.setPrivate(true);
            desc.setMuteBehavior(CATapMuteBehavior::Unmuted);
            let tap_uid = desc.UUID().UUIDString();

            let mut tap: AudioObjectID = 0;
            let st = AudioHardwareCreateProcessTap(Some(&desc), &mut tap);
            if st != 0 {
                if st == STATUS_NOPE {
                    self.tcc = TccStatus::Denied;
                    return Err(CaptureError::PermissionDenied);
                }
                return Err(CaptureError::Backend(format!(
                    "AudioHardwareCreateProcessTap failed (OSStatus {st})"
                )));
            }
            self.tap = tap;
            self.tcc = TccStatus::Authorized;

            // Private aggregate device carrying the tap, clocked by the default output.
            let out_uid = default_output_uid().ok_or(CaptureError::NoDevice)?;
            let agg_uid = NSString::from_str(&format!("swarm-tap-{}", std::process::id()));
            let tap_entry = NSDictionary::from_retained_objects(
                &[&*NSString::from_str("uid"), &*NSString::from_str("drift")],
                &[obj(tap_uid), obj(NSNumber::new_bool(true))],
            );
            let subs = NSArray::from_retained_slice(&[NSDictionary::from_retained_objects(
                &[&*NSString::from_str("uid")],
                &[Retained::into_super(Retained::into_super(out_uid.clone()))],
            )]);
            let taps = NSArray::from_retained_slice(&[tap_entry]);
            let dict: Retained<NSDictionary<NSString, AnyObject>> =
                NSDictionary::from_retained_objects(
                    &[
                        &*NSString::from_str("uid"),
                        &*NSString::from_str("name"),
                        &*NSString::from_str("private"),
                        &*NSString::from_str("master"),
                        &*NSString::from_str("subdevices"),
                        &*NSString::from_str("taps"),
                        &*NSString::from_str("tapautostart"),
                    ],
                    &[
                        obj(agg_uid),
                        obj(NSString::from_str("Swarm capture")),
                        obj(NSNumber::new_bool(true)),
                        obj(out_uid),
                        obj(subs),
                        obj(taps),
                        obj(NSNumber::new_bool(true)),
                    ],
                );
            let mut agg: AudioObjectID = 0;
            let st = AudioHardwareCreateAggregateDevice(
                &*(Retained::as_ptr(&dict) as *const _),
                NonNull::from(&mut agg),
            );
            if st != 0 {
                return Err(CaptureError::Backend(format!(
                    "AudioHardwareCreateAggregateDevice failed (OSStatus {st})"
                )));
            }
            self.agg = agg;

            // The tap's own format tells us rate/channels/layout.
            let fmt: AudioStreamBasicDescription =
                get_prop(tap, kAudioTapPropertyFormat).map_err(|st| {
                    CaptureError::Backend(format!("tap format unavailable (OSStatus {st})"))
                })?;
            let (tx, rx) = channel();
            let shared = Box::into_raw(Box::new(Shared {
                tx,
                rate: fmt.mSampleRate as u32,
                channels: fmt.mChannelsPerFrame.max(1) as usize,
            }));
            self.shared = shared;
            self.rx = Some(rx);
            let mut proc_id: AudioDeviceIOProcID = None;
            let st = AudioDeviceCreateIOProcID(
                agg,
                Some(io_proc),
                shared as *mut c_void,
                NonNull::from(&mut proc_id),
            );
            if st != 0 {
                return Err(CaptureError::Backend(format!(
                    "AudioDeviceCreateIOProcID failed (OSStatus {st})"
                )));
            }
            self.proc_id = proc_id;
            let st = AudioDeviceStart(agg, proc_id);
            if st != 0 {
                return Err(CaptureError::Backend(format!(
                    "AudioDeviceStart failed (OSStatus {st})"
                )));
            }
        }
        Ok(())
    }

    fn destroy_capture(&mut self) {
        unsafe {
            if self.agg != 0 {
                if self.proc_id.is_some() {
                    let _ = AudioDeviceStop(self.agg, self.proc_id);
                    let _ = AudioDeviceDestroyIOProcID(self.agg, self.proc_id);
                }
                let _ = AudioHardwareDestroyAggregateDevice(self.agg);
            }
            if self.tap != 0 {
                let _ = AudioHardwareDestroyProcessTap(self.tap);
            }
            if !self.shared.is_null() {
                drop(Box::from_raw(self.shared));
            }
        }
        self.tap = 0;
        self.agg = 0;
        self.proc_id = None;
        self.shared = std::ptr::null_mut();
        self.rx = None;
    }

    fn poll(&mut self) -> Vec<MacEvent> {
        self.rx
            .as_ref()
            .map(|rx| rx.try_iter().collect())
            .unwrap_or_default()
    }

    fn device_latency_ms(&self) -> f64 {
        unsafe {
            if self.agg == 0 {
                return 0.0;
            }
            let frames: u32 = get_prop(self.agg, kAudioDevicePropertyBufferFrameSize).unwrap_or(0);
            let rate: f64 =
                get_prop(self.agg, kAudioDevicePropertyNominalSampleRate).unwrap_or(48_000.0);
            f64::from(frames) / rate * 1000.0
        }
    }
}

impl Drop for CoreAudioMac {
    fn drop(&mut self) {
        self.destroy_capture();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs no permission and opens no device: safe on any macOS CI runner.
    #[test]
    fn reads_the_real_os_version_and_probes_without_side_effects() {
        let api = CoreAudioMac::new();
        let v = api.version();
        assert!(
            v.major >= 13,
            "this crate supports macOS 13+, got {}.{}",
            v.major,
            v.minor
        );
        assert_eq!(api.tcc_status(), TccStatus::NotDetermined);
        assert!(!api.sck_available());
        let _ = api.virtual_driver_installed();
        assert_eq!(api.output_devices().len(), 1);
    }

    #[test]
    fn destroy_without_create_is_a_safe_no_op() {
        let mut api = CoreAudioMac::new();
        api.destroy_capture();
        api.destroy_capture();
        assert!(api.poll().is_empty());
        assert_eq!(api.device_latency_ms(), 0.0);
    }

    #[test]
    fn non_process_tap_strategies_are_refused_with_guidance() {
        let mut api = CoreAudioMac::new();
        match api.create_capture(Strategy::ScreenCaptureKit, None, &[]) {
            Err(CaptureError::Unsupported(m)) => assert!(m.contains("BlackHole")),
            r => panic!("{r:?}"),
        }
    }
}
