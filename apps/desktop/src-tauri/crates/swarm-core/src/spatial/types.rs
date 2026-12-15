use crate::solver::Vec2;

#[derive(Debug, Clone, PartialEq)]
pub struct DevicePose {
    pub node_id: String,
    pub position: Vec2,
    /// False when offline / degraded — excluded from energy redistribution.
    pub active: bool,
    /// What kind of speaker this is; Smart Zone Split uses it to pick who plays the bass.
    pub speaker_type: Option<SpeakerType>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpeakerType {
    Phone,
    Tablet,
    Laptop,
    BluetoothSpeaker,
}

impl SpeakerType {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "phone" => Some(Self::Phone),
            "tablet" => Some(Self::Tablet),
            "laptop" => Some(Self::Laptop),
            "bluetooth_speaker" => Some(Self::BluetoothSpeaker),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SoundObject {
    pub id: String,
    pub position: Vec2,
    pub velocity: Option<Vec2>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NodeMix {
    pub node_id: String,
    /// Linear gain 0–1 after floor + equal-power normalization.
    pub gain: f64,
    /// Stereo pan -1..1.
    pub pan: f64,
    pub delay_ms: f64,
    /// Doppler playback rate (1 = none).
    pub playback_rate: f64,
    /// Absolute bass-band gain, present only for zone presets (replaces `gain`).
    pub low_gain: Option<f64>,
    /// Absolute mid/high-band gain, present only for zone presets.
    pub high_gain: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub struct SpatialMixOptions {
    pub floor: f64,
    pub ref_distance_m: f64,
    pub rolloff: f64,
    pub doppler: bool,
    pub speed_of_sound_ms: f64,
    pub max_delay_ms: f64,
}

impl Default for SpatialMixOptions {
    fn default() -> Self {
        Self {
            floor: 0.3,
            ref_distance_m: 1.0,
            rolloff: 1.0,
            doppler: false,
            speed_of_sound_ms: 343.0,
            max_delay_ms: 40.0,
        }
    }
}
