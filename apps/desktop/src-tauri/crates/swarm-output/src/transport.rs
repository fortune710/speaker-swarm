//! How an output device is connected: the reliable way to tell a Bluetooth speaker from
//! a wired one. Everything here is pure (fourcc, enumerator-name and `pactl` parsing,
//! resolution against a name hint) so it is tested on every OS; the per-OS probes that
//! feed it live in `os_transport`.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transport {
    Bluetooth,
    BuiltIn,
    Usb,
    Hdmi,
    Virtual,
    Other,
    /// The OS did not say (and the name gave no hint).
    Unknown,
}

impl Transport {
    pub fn as_str(self) -> &'static str {
        match self {
            Transport::Bluetooth => "bluetooth",
            Transport::BuiltIn => "builtin",
            Transport::Usb => "usb",
            Transport::Hdmi => "hdmi",
            Transport::Virtual => "virtual",
            Transport::Other => "other",
            Transport::Unknown => "unknown",
        }
    }
}

/// CoreAudio `kAudioDevicePropertyTransportType` value (a four-character code).
pub fn from_coreaudio_fourcc(code: u32) -> Transport {
    match &code.to_be_bytes() {
        b"blue" | b"blea" => Transport::Bluetooth,
        b"bltn" => Transport::BuiltIn,
        b"usb " => Transport::Usb,
        b"hdmi" | b"dprt" => Transport::Hdmi,
        b"virt" | b"grup" => Transport::Virtual,
        b"\0\0\0\0" => Transport::Unknown,
        _ => Transport::Other,
    }
}

/// Windows `PKEY_Device_EnumeratorName` of an audio endpoint.
pub fn from_windows_enumerator(name: &str) -> Transport {
    let n = name.trim().to_ascii_uppercase();
    if n.is_empty() {
        Transport::Unknown
    } else if n.starts_with("BTH") {
        // BTHENUM (classic A2DP), BTHHFENUM (hands-free), BTHLE / BTHLEENUM (LE Audio)
        Transport::Bluetooth
    } else if n == "HDAUDIO" {
        Transport::BuiltIn
    } else if n == "USB" {
        Transport::Usb
    } else if n == "SWD" || n == "ROOT" {
        Transport::Virtual
    } else {
        Transport::Other
    }
}

fn from_pulse_bus(bus: &str) -> Transport {
    match bus {
        "bluetooth" => Transport::Bluetooth,
        "usb" => Transport::Usb,
        _ => Transport::Other,
    }
}

/// Parse `pactl list sinks` into (name, transport) pairs. Both the sink `Name` and its
/// `Description` are returned, because different audio hosts report either as the id.
/// `device.bus` is authoritative; a `bluez` sink name is the fallback for old PulseAudio
/// that does not set it. Words in descriptions are never used.
pub fn parse_pactl_sinks(text: &str) -> Vec<(String, Transport)> {
    let mut out = Vec::new();
    let mut block: Vec<&str> = Vec::new();
    for line in text.lines().chain(std::iter::once("Sink #")) {
        if line.starts_with("Sink #") {
            if !block.is_empty() {
                flush_sink(&block, &mut out);
                block.clear();
            }
            block.push(line);
        } else if !block.is_empty() {
            block.push(line);
        }
    }
    out
}

fn flush_sink(block: &[&str], out: &mut Vec<(String, Transport)>) {
    let mut name = None;
    let mut desc = None;
    let mut bus = None;
    for l in block {
        let l = l.trim();
        if let Some(v) = l.strip_prefix("Name:") {
            name = Some(v.trim().to_string());
        } else if let Some(v) = l.strip_prefix("Description:") {
            desc = Some(v.trim().to_string());
        } else if let Some(v) = l.strip_prefix("device.bus =") {
            bus = Some(v.trim().trim_matches('"').to_string());
        }
    }
    let Some(name) = name else { return };
    let transport = match bus {
        Some(b) => from_pulse_bus(&b),
        None if name.to_ascii_lowercase().starts_with("bluez") => Transport::Bluetooth,
        None => Transport::Other,
    };
    out.push((name, transport));
    if let Some(d) = desc.filter(|d| !d.is_empty()) {
        out.push((d, transport));
    }
}

/// Last-resort guess from the device name.
pub fn name_hint(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.contains("bluez") || n.contains("bluetooth") || n.contains("a2dp") || n.contains("bluealsa")
}

/// The OS answer for `name` if there is a useful one, else the name hint.
pub fn resolve(name: &str, known: &[(String, Transport)]) -> Transport {
    match known.iter().find(|(n, _)| n == name) {
        Some((_, t)) if *t != Transport::Unknown => *t,
        _ if name_hint(name) => Transport::Bluetooth,
        _ => Transport::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fourcc(s: &[u8; 4]) -> u32 {
        u32::from_be_bytes(*s)
    }

    #[test]
    fn coreaudio_fourcc_maps_bluetooth_classic_and_le() {
        assert_eq!(from_coreaudio_fourcc(fourcc(b"blue")), Transport::Bluetooth);
        assert_eq!(from_coreaudio_fourcc(fourcc(b"blea")), Transport::Bluetooth);
        assert_eq!(from_coreaudio_fourcc(0x626c7565), Transport::Bluetooth);
    }

    #[test]
    fn coreaudio_fourcc_maps_the_other_transports() {
        assert_eq!(from_coreaudio_fourcc(fourcc(b"bltn")), Transport::BuiltIn);
        assert_eq!(from_coreaudio_fourcc(fourcc(b"usb ")), Transport::Usb);
        assert_eq!(from_coreaudio_fourcc(fourcc(b"hdmi")), Transport::Hdmi);
        assert_eq!(from_coreaudio_fourcc(fourcc(b"dprt")), Transport::Hdmi);
        assert_eq!(from_coreaudio_fourcc(fourcc(b"virt")), Transport::Virtual);
        assert_eq!(from_coreaudio_fourcc(fourcc(b"grup")), Transport::Virtual);
        assert_eq!(from_coreaudio_fourcc(fourcc(b"airp")), Transport::Other);
        assert_eq!(from_coreaudio_fourcc(0), Transport::Unknown);
    }

    #[test]
    fn windows_enumerators_for_bluetooth_are_recognised_in_any_case() {
        for n in ["BTHENUM", "BTHLE", "BTHHFENUM", "bthenum", "BTHLEENUM"] {
            assert_eq!(from_windows_enumerator(n), Transport::Bluetooth, "{n}");
        }
    }

    #[test]
    fn windows_enumerators_for_other_buses() {
        assert_eq!(from_windows_enumerator("HDAUDIO"), Transport::BuiltIn);
        assert_eq!(from_windows_enumerator("USB"), Transport::Usb);
        assert_eq!(from_windows_enumerator("SWD"), Transport::Virtual);
        assert_eq!(from_windows_enumerator("ROOT"), Transport::Virtual);
        assert_eq!(from_windows_enumerator("  "), Transport::Unknown);
        assert_eq!(from_windows_enumerator("PCI"), Transport::Other);
    }

    const PACTL: &str = "\
Sink #0
\tState: SUSPENDED
\tName: alsa_output.pci-0000_00_1f.3.analog-stereo
\tDescription: Built-in Audio Analog Stereo
\tDriver: PipeWire
\tProperties:
\t\talsa.card_name = \"HDA Intel PCH\"
\t\tdevice.bus = \"pci\"
\t\tdevice.form_factor = \"internal\"
\t\tdevice.description = \"Built-in Audio\"

Sink #57
\tState: RUNNING
\tName: bluez_output.38_18_4C_12_34_56.1
\tDescription: WH-1000XM4
\tDriver: PipeWire
\tProperties:
\t\tapi.bluez5.address = \"38:18:4C:12:34:56\"
\t\tdevice.api = \"bluez5\"
\t\tdevice.bus = \"bluetooth\"
\t\tdevice.form_factor = \"headphone\"

Sink #61
\tState: IDLE
\tName: alsa_output.usb-Focusrite_Scarlett_2i2-00.analog-stereo
\tDescription: Scarlett 2i2 Analog Stereo
\tProperties:
\t\tdevice.bus = \"usb\"
\t\tdevice.description = \"Bluetooth Tester\"

Sink #70
\tName: bluez_sink.AA_BB_CC_DD_EE_FF.a2dp_sink
\tDescription: JBL Flip 6
\tProperties:
\t\tdevice.api = \"bluez\"
\t\tdevice.string = \"AA:BB:CC:DD:EE:FF\"

Sink #71
\tName: my_renamed_sink
\tDescription: Kitchen speaker
\tProperties:
\t\tdevice.bus = \"bluetooth\"
";

    fn lookup(v: &[(String, Transport)], name: &str) -> Option<Transport> {
        v.iter().find(|(n, _)| n == name).map(|(_, t)| *t)
    }

    #[test]
    fn pactl_sinks_are_classified_by_bus_then_by_bluez_name() {
        let v = parse_pactl_sinks(PACTL);
        assert_eq!(
            lookup(&v, "alsa_output.pci-0000_00_1f.3.analog-stereo"),
            Some(Transport::Other)
        );
        assert_eq!(
            lookup(&v, "bluez_output.38_18_4C_12_34_56.1"),
            Some(Transport::Bluetooth)
        );
        assert_eq!(
            lookup(
                &v,
                "alsa_output.usb-Focusrite_Scarlett_2i2-00.analog-stereo"
            ),
            Some(Transport::Usb)
        );
        // old PulseAudio: no device.bus, bluez name and device.api
        assert_eq!(
            lookup(&v, "bluez_sink.AA_BB_CC_DD_EE_FF.a2dp_sink"),
            Some(Transport::Bluetooth)
        );
        // renamed sink: only device.bus says bluetooth
        assert_eq!(lookup(&v, "my_renamed_sink"), Some(Transport::Bluetooth));
    }

    #[test]
    fn pactl_descriptions_are_returned_too_and_a_bluetooth_word_in_one_does_not_mislead() {
        let v = parse_pactl_sinks(PACTL);
        assert_eq!(lookup(&v, "WH-1000XM4"), Some(Transport::Bluetooth));
        assert_eq!(lookup(&v, "JBL Flip 6"), Some(Transport::Bluetooth));
        // the USB sink's device.description says "Bluetooth Tester": bus wins, not the words
        assert_eq!(
            lookup(&v, "Scarlett 2i2 Analog Stereo"),
            Some(Transport::Usb)
        );
        assert_eq!(v.len(), 10);
    }

    #[test]
    fn pactl_garbage_or_empty_output_parses_to_nothing() {
        assert!(parse_pactl_sinks("").is_empty());
        assert!(parse_pactl_sinks("Failed to connect to PulseAudio").is_empty());
    }

    #[test]
    fn name_hint_is_only_a_fallback_guess() {
        assert!(name_hint("bluez_output.AA_BB.1"));
        assert!(name_hint("JBL Flip 6 (Bluetooth)"));
        assert!(name_hint("bluealsa:DEV=AA:BB"));
        assert!(!name_hint("MacBook Pro Speakers"));
    }

    #[test]
    fn the_os_answer_beats_the_name() {
        let known = vec![
            ("Bluetooth Tester".to_string(), Transport::Usb),
            ("Soundbar".to_string(), Transport::Bluetooth),
        ];
        // name says bluetooth, OS says USB: trust the OS
        assert_eq!(resolve("Bluetooth Tester", &known), Transport::Usb);
        // name says nothing, OS says bluetooth
        assert_eq!(resolve("Soundbar", &known), Transport::Bluetooth);
    }

    #[test]
    fn without_an_os_answer_the_name_hint_decides() {
        assert_eq!(resolve("JBL (Bluetooth)", &[]), Transport::Bluetooth);
        assert_eq!(resolve("Speakers", &[]), Transport::Unknown);
        let known = vec![("X".to_string(), Transport::Unknown)];
        assert_eq!(resolve("bluez_output.1", &known), Transport::Bluetooth);
    }
}
