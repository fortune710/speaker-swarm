//! The real backend for the OS this build targets.

use crate::backend::CaptureBackend;
use crate::exclusion::ExclusionPolicy;

/// Settings pane name and deep link for the capture permission on this OS.
pub fn permission_settings() -> (&'static str, Option<&'static str>) {
    if cfg!(target_os = "macos") {
        (
            "System Settings → Privacy & Security → Screen & System Audio Recording",
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture"),
        )
    } else if cfg!(target_os = "windows") {
        ("Settings → Privacy → Microphone", None)
    } else {
        ("your sound settings", None)
    }
}

/// Backend for the current OS. Call on the capture thread (COM apartments are per thread).
pub fn platform_backend(exclusion: &ExclusionPolicy) -> Option<Box<dyn CaptureBackend>> {
    #[cfg(target_os = "macos")]
    {
        let _ = exclusion;
        return Some(Box::new(crate::mac::MacBackend::new(
            crate::mac_coreaudio::CoreAudioMac::new(),
        )));
    }
    #[cfg(target_os = "windows")]
    {
        let _ = exclusion;
        return Some(Box::new(crate::win::WinBackend::new(
            crate::win_wasapi::Wasapi::new(),
        )));
    }
    #[cfg(target_os = "linux")]
    {
        return Some(Box::new(crate::linux::LinuxBackend::new(
            crate::linux_cli::LinuxCli::new(),
            exclusion.clone(),
        )));
    }
    #[allow(unreachable_code)]
    {
        let _ = exclusion;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_os_has_a_backend_and_a_permission_hint() {
        let b = platform_backend(&ExclusionPolicy::new(1));
        assert!(
            b.is_some(),
            "macOS, Windows and Linux builds must provide a backend"
        );
        assert!(!permission_settings().0.is_empty());
    }

    #[test]
    fn the_backend_can_be_queried_without_starting_capture() {
        // Listing sources must never prompt or open a device.
        let b = platform_backend(&ExclusionPolicy::new(1)).unwrap();
        let _ = b.list_sources();
        let _ = b.permission();
    }
}
