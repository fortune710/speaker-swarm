//! Windows: the system media session (SMTC), which every media app publishes to.

use crate::{artwork, Control, NowPlaying, NowPlayingApi};

pub struct WinApi {
    com_ready: bool,
}

impl WinApi {
    pub fn new() -> Self {
        Self { com_ready: false }
    }
}

impl Default for WinApi {
    fn default() -> Self {
        Self::new()
    }
}

impl NowPlayingApi for WinApi {
    fn current(&mut self) -> Option<NowPlaying> {
        if !self.com_ready {
            // Once per polling thread; a repeat call or a different mode is harmless.
            unsafe {
                let _ = windows::Win32::System::Com::CoInitializeEx(
                    None,
                    windows::Win32::System::Com::COINIT_MULTITHREADED,
                );
            }
            self.com_ready = true;
        }
        read().ok().flatten()
    }

    fn control(&mut self, control: Control) -> bool {
        // `current()` has already set COM up on this thread.
        send(control).unwrap_or(false)
    }
}

fn send(control: Control) -> windows::core::Result<bool> {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager as Manager;
    let session = Manager::RequestAsync()?.get()?.GetCurrentSession()?;
    match control {
        Control::PlayPause => session.TryTogglePlayPauseAsync()?.get(),
        Control::Next => session.TrySkipNextAsync()?.get(),
        Control::Previous => session.TrySkipPreviousAsync()?.get(),
    }
}

fn read() -> windows::core::Result<Option<NowPlaying>> {
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    let manager = Manager::RequestAsync()?.get()?;
    let session = match manager.GetCurrentSession() {
        Ok(s) => s,
        Err(_) => return Ok(None),
    };
    let status = session.GetPlaybackInfo()?.PlaybackStatus()?;
    let playing = status == Status::Playing;
    if !playing && status != Status::Paused {
        return Ok(None);
    }
    let props = session.TryGetMediaPropertiesAsync()?.get()?;
    let title = props.Title()?.to_string();
    let artist = props.Artist()?.to_string();
    if title.is_empty() && artist.is_empty() {
        return Ok(None);
    }
    Ok(Some(NowPlaying {
        title,
        artist,
        album: props.AlbumTitle()?.to_string(),
        artwork: thumbnail(&props).and_then(|b| artwork::data_url(&b)),
        playing,
        source_app: session.SourceAppUserModelId().ok().map(|s| s.to_string()),
    }))
}

fn thumbnail(
    props: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties,
) -> Option<Vec<u8>> {
    use windows::Storage::Streams::DataReader;
    let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok()? as usize;
    if size == 0 || size > artwork::MAX_SOURCE_BYTES {
        return None;
    }
    let reader = DataReader::CreateDataReader(&stream).ok()?;
    reader.LoadAsync(size as u32).ok()?.get().ok()?;
    let mut buf = vec![0u8; size];
    reader.ReadBytes(&mut buf).ok()?;
    Some(buf)
}
