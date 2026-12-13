//! Platform-neutral conversion of WASAPI capture packets to f32 (tested on every OS).

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PacketFormat {
    pub channels: usize,
    pub bits: u16,
    pub float: bool,
}

#[derive(Debug, PartialEq)]
pub enum FormatError {
    Unsupported(String),
    /// Byte length is not a whole number of frames.
    Ragged,
}

/// Decode one packet. `silent` is AUDCLNT_BUFFERFLAGS_SILENT: the data bytes are
/// undefined and must be treated as zeros.
pub fn decode_packet(
    bytes: &[u8],
    frames: usize,
    fmt: PacketFormat,
    silent: bool,
) -> Result<Vec<f32>, FormatError> {
    if fmt.channels == 0 {
        return Err(FormatError::Unsupported("zero channels".into()));
    }
    let bytes_per = match (fmt.bits, fmt.float) {
        (32, true) | (32, false) => 4,
        (16, false) => 2,
        (24, false) => 3,
        (b, f) => {
            return Err(FormatError::Unsupported(format!(
                "{b}-bit {}",
                if f { "float" } else { "integer" }
            )))
        }
    };
    let values = frames * fmt.channels;
    if silent {
        return Ok(vec![0.0; values]);
    }
    if bytes.len() != values * bytes_per {
        return Err(FormatError::Ragged);
    }
    let clean = |v: f32| if v.is_finite() { v } else { 0.0 };
    Ok(match (fmt.bits, fmt.float) {
        (32, true) => bytes
            .chunks(4)
            .map(|c| clean(f32::from_le_bytes([c[0], c[1], c[2], c[3]])))
            .collect(),
        (32, false) => bytes
            .chunks(4)
            .map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]]) as f32 / 2_147_483_648.0)
            .collect(),
        (16, _) => bytes
            .chunks(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32_768.0)
            .collect(),
        _ => bytes
            .chunks(3)
            .map(|c| {
                // Place the 24 bits in the top of an i32 so the sign extends.
                let v = i32::from_le_bytes([0, c[0], c[1], c[2]]);
                v as f32 / 2_147_483_648.0
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(channels: usize, bits: u16, float: bool) -> PacketFormat {
        PacketFormat {
            channels,
            bits,
            float,
        }
    }

    #[test]
    fn float32_passes_through() {
        let b: Vec<u8> = [0.5f32, -0.5, 0.25, 1.0]
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .collect();
        assert_eq!(
            decode_packet(&b, 2, f(2, 32, true), false).unwrap(),
            vec![0.5, -0.5, 0.25, 1.0]
        );
    }

    #[test]
    fn int16_scales_to_unit_range() {
        let b: Vec<u8> = [i16::MAX, i16::MIN, 0, 16384]
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .collect();
        let v = decode_packet(&b, 2, f(2, 16, false), false).unwrap();
        assert!((v[0] - 0.99997).abs() < 1e-4);
        assert_eq!(v[1], -1.0);
        assert_eq!(v[2], 0.0);
        assert_eq!(v[3], 0.5);
    }

    #[test]
    fn int24_packed_is_sign_extended() {
        // +0.5 = 0x400000, -0.5 = 0xC00000 (3 bytes LE)
        let b = [0x00, 0x00, 0x40, 0x00, 0x00, 0xC0];
        let v = decode_packet(&b, 1, f(2, 24, false), false).unwrap();
        assert_eq!(v, vec![0.5, -0.5]);
    }

    #[test]
    fn int32_scales_to_unit_range() {
        let b: Vec<u8> = [i32::MIN, 1 << 30]
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .collect();
        assert_eq!(
            decode_packet(&b, 1, f(2, 32, false), false).unwrap(),
            vec![-1.0, 0.5]
        );
    }

    #[test]
    fn silent_flag_yields_zeros_even_if_bytes_are_garbage() {
        let v = decode_packet(
            &[0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4],
            1,
            f(2, 32, true),
            true,
        )
        .unwrap();
        assert_eq!(v, vec![0.0, 0.0]);
        // and the silent packet may carry no bytes at all
        assert_eq!(
            decode_packet(&[], 480, f(2, 32, true), true).unwrap().len(),
            960
        );
    }

    #[test]
    fn non_finite_floats_are_zeroed() {
        let b: Vec<u8> = [f32::NAN, f32::NEG_INFINITY]
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .collect();
        assert_eq!(
            decode_packet(&b, 1, f(2, 32, true), false).unwrap(),
            vec![0.0, 0.0]
        );
    }

    #[test]
    fn surround_and_mono_layouts_keep_their_channel_count() {
        let b = vec![0u8; 6 * 4 * 3];
        assert_eq!(
            decode_packet(&b, 3, f(6, 32, true), false).unwrap().len(),
            18
        );
        let m = vec![0u8; 2 * 5];
        assert_eq!(
            decode_packet(&m, 5, f(1, 16, false), false).unwrap().len(),
            5
        );
    }

    #[test]
    fn wrong_length_and_unsupported_depths_are_errors_not_panics() {
        assert_eq!(
            decode_packet(&[0; 7], 1, f(2, 32, true), false),
            Err(FormatError::Ragged)
        );
        assert!(matches!(
            decode_packet(&[0; 8], 1, f(2, 8, false), false),
            Err(FormatError::Unsupported(_))
        ));
        assert!(
            matches!(
                decode_packet(&[0; 8], 1, f(2, 16, true), false),
                Err(FormatError::Unsupported(_))
            ),
            "16-bit float is not a thing"
        );
        assert!(
            matches!(
                decode_packet(&[], 0, f(0, 32, true), false),
                Err(FormatError::Unsupported(_))
            ),
            "zero channels"
        );
    }
}
