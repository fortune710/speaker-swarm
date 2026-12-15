//! Per-OS probes that report how each output device is connected. Thin FFI over the pure
//! mapping in [`crate::transport`]; every probe returns `(device name, transport)` pairs
//! and an empty list when the OS cannot be asked, in which case the name hint decides.
//!
//! NOT exercised on real Bluetooth hardware (see docs/bluetooth-output.md).

use crate::transport::Transport;

/// Ask the OS how every output device is connected.
pub fn probe() -> Vec<(String, Transport)> {
    imp::probe()
}

#[cfg(target_os = "macos")]
mod imp {
    use super::Transport;
    use crate::transport::from_coreaudio_fourcc;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_core_audio::*;
    use objc2_foundation::NSString;
    use std::ffi::c_void;
    use std::ptr::NonNull;

    fn addr(selector: u32, scope: u32) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress {
            mSelector: selector,
            mScope: scope,
            mElement: kAudioObjectPropertyElementMain,
        }
    }

    unsafe fn get<T>(obj: AudioObjectID, a: &AudioObjectPropertyAddress) -> Option<T> {
        let mut v: T = std::mem::zeroed();
        let mut size = std::mem::size_of::<T>() as u32;
        let st = AudioObjectGetPropertyData(
            obj,
            NonNull::from(a),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
            NonNull::new_unchecked(&mut v as *mut T as *mut c_void),
        );
        (st == 0).then_some(v)
    }

    unsafe fn device_ids() -> Vec<AudioObjectID> {
        let a = addr(
            kAudioHardwarePropertyDevices,
            kAudioObjectPropertyScopeGlobal,
        );
        let sys = kAudioObjectSystemObject as AudioObjectID;
        let mut size = 0u32;
        if AudioObjectGetPropertyDataSize(
            sys,
            NonNull::from(&a),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
        ) != 0
        {
            return Vec::new();
        }
        let mut ids =
            vec![0 as AudioObjectID; size as usize / std::mem::size_of::<AudioObjectID>()];
        if ids.is_empty() {
            return ids;
        }
        let st = AudioObjectGetPropertyData(
            sys,
            NonNull::from(&a),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
            NonNull::new_unchecked(ids.as_mut_ptr() as *mut c_void),
        );
        if st != 0 {
            return Vec::new();
        }
        ids.truncate(size as usize / std::mem::size_of::<AudioObjectID>());
        ids
    }

    unsafe fn name(dev: AudioObjectID) -> Option<String> {
        // kAudioObjectPropertyName is a +1 retained CFString, toll-free bridged to NSString.
        let a = addr(kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal);
        let cf: *mut AnyObject = get(dev, &a)?;
        if cf.is_null() {
            return None;
        }
        Some(Retained::from_raw(cf as *mut NSString)?.to_string())
    }

    pub fn probe() -> Vec<(String, Transport)> {
        // SAFETY: only plain C data and one retained CFString are read; sizes come from CoreAudio.
        unsafe {
            device_ids()
                .into_iter()
                .filter_map(|dev| {
                    let t = addr(
                        kAudioDevicePropertyTransportType,
                        kAudioObjectPropertyScopeGlobal,
                    );
                    let code: u32 = get(dev, &t)?;
                    Some((name(dev)?, from_coreaudio_fourcc(code)))
                })
                .collect()
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::Transport;
    use crate::transport::from_windows_enumerator;
    use windows::core::GUID;
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::Media::Audio::{
        eRender, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED,
        STGM_READ,
    };

    // PKEY_Device_FriendlyName {a45c254e-df1c-4efd-8020-67d146a850e0}, 14
    // PKEY_Device_EnumeratorName {a45c254e-df1c-4efd-8020-67d146a850e0}, 24
    const FMTID: GUID = GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0);
    const FRIENDLY_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: FMTID,
        pid: 14,
    };
    const ENUMERATOR_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: FMTID,
        pid: 24,
    };

    unsafe fn string_prop(d: &IMMDevice, key: &PROPERTYKEY) -> Option<String> {
        let store = d.OpenPropertyStore(STGM_READ).ok()?;
        let v = store.GetValue(key).ok()?;
        let p = PropVariantToStringAlloc(&v).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.as_ptr() as *const _));
        s
    }

    pub fn probe() -> Vec<(String, Transport)> {
        // SAFETY: COM calls on this thread; every returned string is freed after copying.
        unsafe {
            // S_FALSE / RPC_E_CHANGED_MODE just mean COM is already set up on this thread.
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let Ok(en) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return Vec::new();
            };
            let Ok(coll) = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
                return Vec::new();
            };
            let n = coll.GetCount().unwrap_or(0);
            (0..n)
                .filter_map(|i| {
                    let d = coll.Item(i).ok()?;
                    let name = string_prop(&d, &FRIENDLY_NAME)?;
                    let e = string_prop(&d, &ENUMERATOR_NAME)?;
                    Some((name, from_windows_enumerator(&e)))
                })
                .collect()
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod imp {
    use super::Transport;
    use crate::transport::parse_pactl_sinks;

    pub fn probe() -> Vec<(String, Transport)> {
        // PulseAudio and PipeWire-Pulse both answer `pactl`; no `pactl` means no answer.
        match std::process::Command::new("pactl")
            .args(["list", "sinks"])
            .output()
        {
            Ok(o) if o.status.success() => parse_pactl_sinks(&String::from_utf8_lossy(&o.stdout)),
            _ => Vec::new(),
        }
    }
}

#[cfg(not(any(unix, windows)))]
mod imp {
    use super::Transport;
    pub fn probe() -> Vec<(String, Transport)> {
        Vec::new()
    }
}
