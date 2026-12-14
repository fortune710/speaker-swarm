//! Real [`WinApi`] over WASAPI loopback (Windows only).
//!
//! Shared-mode loopback on a render endpoint; when own-process exclusion is
//! requested (build 20348+) the process-loopback activation is used instead.
//! Validated on real Windows 10/11 hardware (docs/capture-acceptance.md): CI only
//! proves this compiles.
#![cfg(windows)]

use crate::backend::SourceInfo;
use crate::win::{WinApi, WinError, WinEvent};
use crate::win_format::{decode_packet, PacketFormat};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread::JoinHandle;
use windows::core::{Interface, PCWSTR};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::*;

const POLL_SLEEP_MS: u64 = 5;
const DEFAULT_RESCAN_MS: f64 = 500.0;
/// 20 ms shared-mode buffer, in 100 ns units.
const BUFFER_100NS: i64 = 200_000;

enum Msg {
    Packet(WinEvent),
    Invalidated,
    Fatal(String),
}

pub struct Wasapi {
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    rx: Option<Receiver<Msg>>,
    endpoint: String,
    last_default: Option<String>,
    last_scan: f64,
}

impl Default for Wasapi {
    fn default() -> Self {
        Self::new()
    }
}

impl Wasapi {
    pub fn new() -> Self {
        Self {
            stop: Arc::new(AtomicBool::new(false)),
            worker: None,
            rx: None,
            endpoint: String::new(),
            last_default: None,
            last_scan: f64::MIN,
        }
    }
}

fn enumerator() -> windows::core::Result<IMMDeviceEnumerator> {
    unsafe {
        // Listing sources happens before `start`, so make sure this thread has COM.
        // Already-initialised (even in another mode) is fine; the apartment dies with the thread.
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
    }
}

/// Copy a COM-allocated wide string out, then free it. `GetId` and
/// `PropVariantToStringAlloc` both require the caller to `CoTaskMemFree` the result;
/// `PWSTR::to_string` only copies. Frees even when the conversion fails.
///
/// # Safety
/// `p` must be null or a live `CoTaskMemAlloc` allocation owned by the caller.
unsafe fn take_pwstr(p: windows::core::PWSTR) -> Option<String> {
    if p.is_null() {
        return None;
    }
    let s = unsafe { p.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
    s
}

fn device_id(d: &IMMDevice) -> Option<String> {
    unsafe { d.GetId().ok().and_then(|p| take_pwstr(p)) }
}

// The pure mapping in `win.rs` is tested everywhere; pin its literals to the SDK here.
const _: () = {
    assert!(crate::win::AUDCLNT_E_EXCLUSIVE_MODE_ONLY == AUDCLNT_E_EXCLUSIVE_MODE_ONLY.0);
    assert!(crate::win::AUDCLNT_E_DEVICE_IN_USE == AUDCLNT_E_DEVICE_IN_USE.0);
    assert!(crate::win::AUDCLNT_E_DEVICE_INVALIDATED == AUDCLNT_E_DEVICE_INVALIDATED.0);
};

fn map_err(e: &windows::core::Error) -> WinError {
    match crate::win::classify_hresult(e.code().0) {
        Some(known) => known,
        None => WinError::Other(format!("WASAPI error {e}")),
    }
}

impl WinApi for Wasapi {
    fn build_number(&self) -> u32 {
        use windows::Wdk::System::SystemServices::RtlGetVersion;
        use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
        let mut v = OSVERSIONINFOW {
            dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
            ..Default::default()
        };
        let _ = unsafe { RtlGetVersion(&mut v) };
        v.dwBuildNumber
    }

    fn init_com(&mut self) -> Result<(), WinError> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED)
                .ok()
                .map_err(|e| WinError::Other(e.to_string()))
        }
    }

    fn uninit_com(&mut self) {
        unsafe { CoUninitialize() };
    }

    fn endpoints(&self) -> Vec<SourceInfo> {
        let Ok(en) = enumerator() else { return vec![] };
        let default = self.default_endpoint();
        let Ok(coll) = (unsafe { en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) }) else {
            return vec![];
        };
        let n = unsafe { coll.GetCount() }.unwrap_or(0);
        (0..n)
            .filter_map(|i| {
                let d = unsafe { coll.Item(i) }.ok()?;
                let id = device_id(&d)?;
                Some(SourceInfo {
                    is_default: default.as_deref() == Some(&id),
                    name: friendly_name(&d).unwrap_or_else(|| id.clone()),
                    id,
                })
            })
            .collect()
    }

    fn default_endpoint(&self) -> Option<String> {
        let en = enumerator().ok()?;
        let d = unsafe { en.GetDefaultAudioEndpoint(eRender, eConsole) }.ok()?;
        device_id(&d)
    }

    fn open_loopback(&mut self, endpoint: &str, exclude_pid: Option<u32>) -> Result<(), WinError> {
        self.close_loopback();
        let (client, rate, fmt) = match exclude_pid {
            Some(pid) => open_process_loopback_excluding(pid)?,
            None => open_endpoint_loopback(endpoint)?,
        };
        unsafe { client.Start() }.map_err(|e| map_err(&e))?;

        let (tx, rx) = channel();
        let stop = Arc::new(AtomicBool::new(false));
        self.stop = stop.clone();
        // COM interface pointers are apartment-bound; the worker owns them via its own MTA.
        let sendable = SendPtr(client);
        self.worker = Some(std::thread::spawn(move || {
            let client = sendable.into_inner();
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            {
                // IAudioCaptureClient must be released on the thread that called GetService,
                // and before this thread's COM apartment goes away: scope it here.
                match unsafe { client.GetService::<IAudioCaptureClient>() } {
                    Ok(capture) => run_capture(&client, &capture, fmt, rate, &stop, &tx),
                    Err(e) => {
                        let _ = tx.send(Msg::Fatal(format!("WASAPI error {e}")));
                    }
                }
                unsafe {
                    let _ = client.Stop();
                }
            }
            drop(client);
            unsafe { CoUninitialize() };
        }));
        self.rx = Some(rx);
        self.endpoint = endpoint.to_string();
        self.last_default = self.default_endpoint();
        Ok(())
    }

    fn close_loopback(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.worker.take() {
            let _ = h.join();
        }
        self.rx = None;
    }

    fn poll(&mut self) -> Vec<WinEvent> {
        let mut out = vec![];
        let mut fatal = None;
        if let Some(rx) = &self.rx {
            while let Ok(m) = rx.try_recv() {
                match m {
                    Msg::Packet(e) => out.push(e),
                    Msg::Invalidated => {
                        out.push(WinEvent::EndpointInvalidated(self.endpoint.clone()))
                    }
                    Msg::Fatal(s) => fatal = Some(s),
                }
            }
        }
        if let Some(s) = fatal {
            self.close_loopback();
            let _ = s;
            out.push(WinEvent::AudioServiceRestarted);
            return out;
        }
        if self.worker.is_some() {
            let now = crate::now_ms();
            if now - self.last_scan >= DEFAULT_RESCAN_MS {
                self.last_scan = now;
                let cur = self.default_endpoint();
                if cur != self.last_default {
                    if let Some(c) = &cur {
                        out.push(WinEvent::DefaultRenderChanged(c.clone()));
                    }
                    self.last_default = cur;
                }
            }
        }
        out
    }

    fn device_latency_ms(&self) -> f64 {
        // Shared-mode loopback buffer requested above.
        (BUFFER_100NS as f64) / 10_000.0
    }
}

/// Standard shared-mode loopback of one render endpoint (follows the endpoint's mix format).
fn open_endpoint_loopback(endpoint: &str) -> Result<(IAudioClient, u32, PacketFormat), WinError> {
    let en = enumerator().map_err(|e| map_err(&e))?;
    let wide: Vec<u16> = endpoint.encode_utf16().chain(std::iter::once(0)).collect();
    let device = unsafe { en.GetDevice(PCWSTR(wide.as_ptr())) }.map_err(|e| map_err(&e))?;
    let client: IAudioClient =
        unsafe { device.Activate(CLSCTX_ALL, None) }.map_err(|e| map_err(&e))?;
    let fmt_ptr = unsafe { client.GetMixFormat() }.map_err(|e| map_err(&e))?;
    let (rate, fmt) = unsafe {
        let f = &*fmt_ptr;
        let tag = f.wFormatTag;
        let float = tag == 3 /* IEEE_FLOAT */ || (tag == 0xFFFE && is_float_extensible(fmt_ptr));
        (
            f.nSamplesPerSec,
            PacketFormat {
                channels: f.nChannels as usize,
                bits: f.wBitsPerSample,
                float,
            },
        )
    };
    unsafe {
        client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                BUFFER_100NS,
                0,
                fmt_ptr,
                None,
            )
            .map_err(|e| map_err(&e))?;
        CoTaskMemFree(Some(fmt_ptr as *const _));
    }
    Ok((client, rate, fmt))
}

/// Completion handler that hands the async activation result back over a channel.
#[windows::core::implement(IActivateAudioInterfaceCompletionHandler)]
struct ActivationDone(Sender<()>);

impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationDone_Impl {
    fn ActivateCompleted(
        &self,
        _op: windows::core::Ref<'_, IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

/// System-wide loopback that excludes `pid`'s process tree (build 20348+).
/// This path requires an explicit format, so 48 kHz stereo f32 is requested and
/// the OS converts (AUTOCONVERTPCM).
fn open_process_loopback_excluding(
    pid: u32,
) -> Result<(IAudioClient, u32, PacketFormat), WinError> {
    use std::mem::ManuallyDrop;
    use windows::Win32::System::Com::StructuredStorage::{
        PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
    };
    use windows::Win32::System::Variant::VT_BLOB;

    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };
    // The blob points at stack-local `params`. `PROPVARIANT` owns its contents and its Drop
    // calls `PropVariantClear`, which would try to free that stack memory: the whole variant
    // must never be dropped (the inner ManuallyDrop alone does not suppress the outer Drop).
    let prop = ManuallyDrop::new(PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 {
                    blob: windows::Win32::System::Com::BLOB {
                        cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                        pBlobData: &mut params as *mut _ as *mut u8,
                    },
                },
            }),
        },
    });
    let (tx, rx) = channel();
    let handler: IActivateAudioInterfaceCompletionHandler = ActivationDone(tx).into();
    let op = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*prop),
            &handler,
        )
    }
    .map_err(|e| map_err(&e))?;
    rx.recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| WinError::Other("process loopback activation timed out".into()))?;
    let mut hr = windows::core::HRESULT(0);
    let mut unk: Option<windows::core::IUnknown> = None;
    unsafe { op.GetActivateResult(&mut hr, &mut unk) }.map_err(|e| map_err(&e))?;
    hr.ok().map_err(|e| map_err(&e))?;
    let client: IAudioClient = unk
        .ok_or_else(|| WinError::Other("activation returned no client".into()))?
        .cast()
        .map_err(|e| map_err(&e))?;

    let wf = WAVEFORMATEX {
        wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
        nChannels: 2,
        nSamplesPerSec: 48_000,
        nAvgBytesPerSec: 48_000 * 8,
        nBlockAlign: 8,
        wBitsPerSample: 32,
        cbSize: 0,
    };
    unsafe {
        client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK
                    | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                    | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                BUFFER_100NS,
                0,
                &wf,
                None,
            )
            .map_err(|e| map_err(&e))?;
    }
    Ok((
        client,
        48_000,
        PacketFormat {
            channels: 2,
            bits: 32,
            float: true,
        },
    ))
}

struct SendPtr<T>(T);
impl<T> SendPtr<T> {
    fn into_inner(self) -> T {
        self.0
    }
}
// SAFETY: the COM objects are moved to the single worker thread and used only there.
unsafe impl<T> Send for SendPtr<T> {}

fn run_capture(
    client: &IAudioClient,
    capture: &IAudioCaptureClient,
    fmt: PacketFormat,
    rate: u32,
    stop: &AtomicBool,
    tx: &Sender<Msg>,
) {
    let _ = client;
    while !stop.load(Ordering::SeqCst) {
        loop {
            let frames_avail = match unsafe { capture.GetNextPacketSize() } {
                Ok(n) => n,
                Err(e) => {
                    let _ = tx.send(match map_err(&e) {
                        WinError::DeviceInvalidated => Msg::Invalidated,
                        other => Msg::Fatal(format!("{other:?}")),
                    });
                    return;
                }
            };
            if frames_avail == 0 {
                break;
            }
            let mut data = std::ptr::null_mut();
            let (mut frames, mut flags) = (0u32, 0u32);
            if let Err(e) =
                unsafe { capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None) }
            {
                let _ = tx.send(if matches!(map_err(&e), WinError::DeviceInvalidated) {
                    Msg::Invalidated
                } else {
                    Msg::Fatal(e.to_string())
                });
                return;
            }
            let silent = flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0;
            let bytes = if silent || data.is_null() {
                &[][..]
            } else {
                unsafe {
                    std::slice::from_raw_parts(
                        data,
                        frames as usize * fmt.channels * (fmt.bits as usize / 8),
                    )
                }
            };
            let decoded = decode_packet(bytes, frames as usize, fmt, silent || data.is_null());
            unsafe {
                let _ = capture.ReleaseBuffer(frames);
            }
            if let Ok(samples) = decoded {
                let _ = tx.send(Msg::Packet(WinEvent::Packet {
                    host_ms: crate::now_ms(),
                    data: samples,
                    rate,
                    channels: fmt.channels,
                }));
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(POLL_SLEEP_MS));
    }
}

unsafe fn is_float_extensible(f: *const WAVEFORMATEX) -> bool {
    // WAVEFORMATEXTENSIBLE.SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
    use windows::Win32::Media::Multimedia::KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
    let ext = &*(f as *const WAVEFORMATEXTENSIBLE);
    let sub = std::ptr::addr_of!(ext.SubFormat).read_unaligned();
    sub == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
}

fn friendly_name(d: &IMMDevice) -> Option<String> {
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
    // PKEY_Device_FriendlyName {a45c254e-df1c-4efd-8020-67d146a850e0}, 14
    const KEY: PROPERTYKEY = PROPERTYKEY {
        fmtid: windows::core::GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };
    unsafe {
        let store = d.OpenPropertyStore(STGM_READ).ok()?;
        let v = store.GetValue(&KEY).ok()?;
        take_pwstr(PropVariantToStringAlloc(&v).ok()?)
    }
}
