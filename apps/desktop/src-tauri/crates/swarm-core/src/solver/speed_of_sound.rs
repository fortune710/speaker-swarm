/// Speed of sound (m/s) from air temperature in °C (20 °C → ~343.4 m/s).
pub fn speed_of_sound_ms(temperature_c: f64) -> f64 {
    331.3 + 0.606 * temperature_c
}

/// One-way acoustic delay (ms) to distance (m).
pub fn delay_ms_to_meters(delay_ms: f64, temperature_c: f64) -> f64 {
    (delay_ms / 1000.0) * speed_of_sound_ms(temperature_c)
}

/// Distance (m) to one-way acoustic delay (ms).
pub fn meters_to_delay_ms(meters: f64, temperature_c: f64) -> f64 {
    (meters / speed_of_sound_ms(temperature_c)) * 1000.0
}
