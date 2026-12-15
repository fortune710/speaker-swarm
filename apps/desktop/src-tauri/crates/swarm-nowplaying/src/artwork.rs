//! Artwork limits: small enough to send in an event, and only safe URL kinds.

/// Larger images are dropped rather than sent through the event channel.
pub const MAX_ARTWORK_BYTES: usize = 300_000;

/// PNG or JPEG bytes as a `data:` URL; anything else, empty or oversized is `None`.
pub fn data_url(bytes: &[u8]) -> Option<String> {
    let _ = bytes;
    todo!()
}

/// Turn a player's artwork URL into something the page can show:
/// `file://` is read (bounded) and inlined, `https://` passes through, the rest is dropped.
pub fn from_art_url(url: &str) -> Option<String> {
    let _ = url;
    todo!()
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
    const JPG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];

    #[test]
    fn png_and_jpeg_become_data_urls() {
        assert!(data_url(PNG).unwrap().starts_with("data:image/png;base64,"));
        assert!(data_url(JPG).unwrap().starts_with("data:image/jpeg;base64,"));
    }

    #[test]
    fn unknown_empty_or_oversized_images_are_dropped() {
        assert_eq!(data_url(b"<svg onload=alert(1)>"), None);
        assert_eq!(data_url(&[]), None);
        let mut big = PNG.to_vec();
        big.resize(MAX_ARTWORK_BYTES + 1, 0);
        assert_eq!(data_url(&big), None);
    }

    #[test]
    fn only_https_remote_urls_pass_through() {
        assert_eq!(from_art_url("https://i.scdn.co/a.jpg").as_deref(), Some("https://i.scdn.co/a.jpg"));
        assert_eq!(from_art_url("http://example.com/a.jpg"), None);
        assert_eq!(from_art_url("javascript:alert(1)"), None);
        assert_eq!(from_art_url("data:text/html,hi"), None);
        assert_eq!(from_art_url(""), None);
    }

    #[test]
    fn a_local_file_is_inlined_with_spaces_decoded() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("my cover.png");
        std::fs::write(&p, PNG).unwrap();
        let url = format!("file://{}", p.to_string_lossy().replace(' ', "%20"));
        assert!(from_art_url(&url).unwrap().starts_with("data:image/png;base64,"));
    }

    #[test]
    fn a_missing_oversized_or_non_image_file_is_dropped() {
        assert_eq!(from_art_url("file:///definitely/not/here.png"), None);
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big.png");
        let mut bytes = PNG.to_vec();
        bytes.resize(MAX_ARTWORK_BYTES + 10, 0);
        std::fs::write(&big, bytes).unwrap();
        assert_eq!(from_art_url(&format!("file://{}", big.display())), None);
        let txt = dir.path().join("a.png");
        std::fs::write(&txt, b"not an image").unwrap();
        assert_eq!(from_art_url(&format!("file://{}", txt.display())), None);
    }
}
