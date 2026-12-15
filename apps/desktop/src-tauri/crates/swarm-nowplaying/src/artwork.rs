//! Artwork limits: small enough to send in an event, and only safe URL kinds.

/// The cover sent to the page is at most this many bytes, after resizing.
pub const MAX_ARTWORK_BYTES: usize = 300_000;
/// The cover sent to the page fits inside this many pixels per side.
pub const MAX_ARTWORK_DIM: u32 = 256;
/// Largest source file we will read and decode.
pub const MAX_SOURCE_BYTES: usize = 8_000_000;
/// Source images wider or taller than this are refused (decompression-bomb guard).
pub const MAX_SOURCE_DIM: u32 = 4096;

/// PNG or JPEG bytes as a `data:` URL, shrunk to fit `MAX_ARTWORK_DIM`. Anything that is not a
/// valid PNG or JPEG, or is too large to decode safely, is `None`.
pub fn data_url(bytes: &[u8]) -> Option<String> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    use std::sync::Mutex;

    // The footer polls every 2 s and the same cover comes back each time; decoding and
    // resizing it again would burn CPU for nothing. Remember the last answer.
    static LAST: Mutex<Option<(u64, Option<String>)>> = Mutex::new(None);
    let mut h = DefaultHasher::new();
    bytes.hash(&mut h);
    let key = h.finish();
    if let Some((k, v)) = LAST.lock().ok()?.as_ref() {
        if *k == key {
            return v.clone();
        }
    }
    let out = shrink(bytes);
    if let Ok(mut g) = LAST.lock() {
        *g = Some((key, out.clone()));
    }
    out
}

fn shrink(bytes: &[u8]) -> Option<String> {
    use base64::Engine;
    use image::codecs::jpeg::JpegEncoder;
    use image::{ImageFormat, ImageReader, Limits};
    use std::io::Cursor;

    if bytes.is_empty() || bytes.len() > MAX_SOURCE_BYTES {
        return None;
    }
    // Never decode something that is not a known image (an SVG can carry script).
    let (format, mime) = if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        (ImageFormat::Png, "image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        (ImageFormat::Jpeg, "image/jpeg")
    } else {
        return None;
    };
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SOURCE_DIM);
    limits.max_image_height = Some(MAX_SOURCE_DIM);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let mut img = reader.decode().ok()?;
    if img.width() > MAX_ARTWORK_DIM || img.height() > MAX_ARTWORK_DIM {
        // `resize` fits inside the box and keeps the aspect ratio; it is only called to shrink.
        img = img.resize(
            MAX_ARTWORK_DIM,
            MAX_ARTWORK_DIM,
            image::imageops::FilterType::Lanczos3,
        );
    }
    let mut out = Vec::new();
    match format {
        ImageFormat::Jpeg => JpegEncoder::new_with_quality(&mut out, 85)
            .encode_image(&img.to_rgb8())
            .ok()?,
        _ => img
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .ok()?,
    }
    if out.len() > MAX_ARTWORK_BYTES {
        return None;
    }
    Some(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&out)
    ))
}

/// Turn a player's artwork URL into something the page can show:
/// `file://` is read (bounded) and inlined, `https://` passes through, the rest is dropped.
pub fn from_art_url(url: &str) -> Option<String> {
    use std::io::Read;
    if let Some(rest) = url.strip_prefix("file://") {
        let path = percent_decode(rest)?;
        let mut bytes = Vec::new();
        std::fs::File::open(path)
            .ok()?
            .take(MAX_SOURCE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        return data_url(&bytes);
    }
    let remote_ok =
        url.starts_with("https://") && url.len() <= 2048 && !url.chars().any(char::is_whitespace);
    remote_ok.then(|| url.to_string())
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use std::io::Cursor;

    /// A noisy RGB image, so it does not compress to nothing.
    fn noisy(w: u32, h: u32) -> image::RgbImage {
        image::RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([
                ((x * 7 + y * 13) % 256) as u8,
                ((x ^ y.wrapping_mul(31)) % 256) as u8,
                ((x * y + 5) % 256) as u8,
            ])
        })
    }

    fn encode(img: &image::RgbImage, fmt: image::ImageFormat) -> Vec<u8> {
        let mut out = Vec::new();
        image::DynamicImage::ImageRgb8(img.clone())
            .write_to(&mut Cursor::new(&mut out), fmt)
            .unwrap();
        out
    }
    fn png(w: u32, h: u32) -> Vec<u8> {
        encode(&noisy(w, h), image::ImageFormat::Png)
    }
    fn jpg(w: u32, h: u32) -> Vec<u8> {
        encode(&noisy(w, h), image::ImageFormat::Jpeg)
    }

    /// (mime, width, height) of a data URL this module produced.
    fn inspect(url: &str) -> (String, u32, u32) {
        let (head, b64) = url.split_once(";base64,").unwrap();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .unwrap();
        assert!(bytes.len() <= MAX_ARTWORK_BYTES, "{} bytes", bytes.len());
        let img = image::load_from_memory(&bytes).unwrap();
        (
            head.trim_start_matches("data:").to_string(),
            img.width(),
            img.height(),
        )
    }

    #[test]
    fn a_big_square_cover_is_shrunk_to_the_limit() {
        let url = data_url(&png(1000, 1000)).unwrap();
        assert_eq!(inspect(&url), ("image/png".into(), 256, 256));
    }

    #[test]
    fn the_aspect_ratio_is_kept() {
        assert_eq!(
            inspect(&data_url(&png(400, 200)).unwrap()),
            ("image/png".into(), 256, 128)
        );
        assert_eq!(
            inspect(&data_url(&png(200, 400)).unwrap()),
            ("image/png".into(), 128, 256)
        );
    }

    #[test]
    fn a_small_cover_is_never_enlarged() {
        assert_eq!(
            inspect(&data_url(&png(64, 48)).unwrap()),
            ("image/png".into(), 64, 48)
        );
    }

    #[test]
    fn a_jpeg_stays_a_jpeg_and_a_png_stays_a_png() {
        assert_eq!(
            inspect(&data_url(&jpg(900, 900)).unwrap()),
            ("image/jpeg".into(), 256, 256)
        );
        assert_eq!(inspect(&data_url(&png(900, 900)).unwrap()).0, "image/png");
    }

    #[test]
    fn a_cover_that_was_too_big_in_bytes_now_fits() {
        let big = png(1000, 1000);
        assert!(
            big.len() > MAX_ARTWORK_BYTES,
            "fixture should exceed the old limit"
        );
        assert!(data_url(&big).is_some());
    }

    #[test]
    fn an_image_with_a_valid_signature_but_broken_data_is_dropped() {
        let mut bad = png(100, 100);
        bad.truncate(bad.len() / 2);
        assert_eq!(data_url(&bad), None);
        assert_eq!(
            data_url(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
            None
        );
        assert_eq!(data_url(&[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), None);
    }

    #[test]
    fn an_image_far_larger_than_any_cover_is_refused_rather_than_decoded() {
        // 5000 x 5000 grey: tiny on disk, 25 MB in memory.
        let img = image::GrayImage::from_pixel(5000, 5000, image::Luma([200]));
        let mut out = Vec::new();
        image::DynamicImage::ImageLuma8(img)
            .write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
            .unwrap();
        assert!(out.len() < MAX_SOURCE_BYTES);
        assert_eq!(data_url(&out), None);
    }

    #[test]
    fn unknown_empty_or_oversized_files_are_dropped() {
        assert_eq!(data_url(b"<svg onload=alert(1)>"), None);
        assert_eq!(data_url(&[]), None);
        let mut huge = png(10, 10);
        huge.resize(MAX_SOURCE_BYTES + 1, 0);
        assert_eq!(data_url(&huge), None);
    }

    #[test]
    fn the_same_bytes_give_the_same_answer_again() {
        // The footer polls every 2 s; repeating work on an unchanged cover would waste CPU.
        let bytes = png(800, 800);
        assert_eq!(data_url(&bytes), data_url(&bytes));
    }

    #[test]
    fn only_https_remote_urls_pass_through() {
        assert_eq!(
            from_art_url("https://i.scdn.co/a.jpg").as_deref(),
            Some("https://i.scdn.co/a.jpg")
        );
        assert_eq!(from_art_url("http://example.com/a.jpg"), None);
        assert_eq!(from_art_url("javascript:alert(1)"), None);
        assert_eq!(from_art_url("data:text/html,hi"), None);
        assert_eq!(from_art_url(""), None);
    }

    #[test]
    fn a_local_file_is_resized_and_inlined_with_spaces_decoded() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("my cover.png");
        std::fs::write(&p, png(1200, 800)).unwrap();
        let url = format!("file://{}", p.to_string_lossy().replace(' ', "%20"));
        assert_eq!(
            inspect(&from_art_url(&url).unwrap()),
            ("image/png".into(), 256, 171)
        );
    }

    #[test]
    fn a_missing_or_non_image_file_is_dropped() {
        assert_eq!(from_art_url("file:///definitely/not/here.png"), None);
        let dir = tempfile::tempdir().unwrap();
        let txt = dir.path().join("a.png");
        std::fs::write(&txt, b"not an image").unwrap();
        assert_eq!(from_art_url(&format!("file://{}", txt.display())), None);
    }
}
