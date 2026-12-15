//! macOS: Spotify and Music through AppleScript.
//!
//! The system-wide MediaRemote framework would cover every app, but Apple restricted
//! it for third-party apps in macOS 15.4, so this reads the two most common players
//! directly. The first read asks the user for Automation permission per player.

use crate::{NowPlaying, NowPlayingApi, Runner};

pub const SCRIPT: &str = r#"
set sep to "<|>"
set out to ""
if application "Spotify" is running then
  tell application "Spotify"
    if player state is playing or player state is paused then
      set out to out & (player state as string) & sep & (name of current track) & sep & (artist of current track) & sep & (album of current track) & sep & (artwork url of current track) & sep & "Spotify" & linefeed
    end if
  end tell
end if
if application "Music" is running then
  tell application "Music"
    if player state is playing or player state is paused then
      set out to out & (player state as string) & sep & (name of current track) & sep & (artist of current track) & sep & (album of current track) & sep & "" & sep & "Music" & linefeed
    end if
  end tell
end if
return out
"#;

pub struct MacApi<R: Runner> {
    runner: R,
}

impl<R: Runner> MacApi<R> {
    pub fn new(runner: R) -> Self {
        Self { runner }
    }
}

impl<R: Runner> NowPlayingApi for MacApi<R> {
    fn current(&mut self) -> Option<NowPlaying> {
        let out = self.runner.run("osascript", &["-e", SCRIPT])?;
        crate::parse_players(&out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Canned(Option<String>);
    impl Runner for Canned {
        fn run(&self, program: &str, args: &[&str]) -> Option<String> {
            assert_eq!(program, "osascript");
            assert_eq!(args[0], "-e");
            self.0.clone()
        }
    }

    #[test]
    fn script_only_touches_players_that_are_already_running() {
        // Asking an app that is not running to do anything would launch it.
        assert!(SCRIPT.contains(r#"application "Spotify" is running"#));
        assert!(SCRIPT.contains(r#"application "Music" is running"#));
    }

    #[test]
    fn reads_spotify_and_keeps_its_https_artwork() {
        let out = "playing<|>Song<|>Band<|>LP<|>https://i.scdn.co/image/x<|>Spotify\n";
        let np = MacApi::new(Canned(Some(out.into()))).current().unwrap();
        assert_eq!(np.title, "Song");
        assert_eq!(np.artwork.as_deref(), Some("https://i.scdn.co/image/x"));
    }

    #[test]
    fn prefers_the_player_that_is_actually_playing() {
        let out = "paused<|>Old<|>A<|>L<|><|>Spotify\nplaying<|>Live<|>B<|>L<|><|>Music\n";
        let np = MacApi::new(Canned(Some(out.into()))).current().unwrap();
        assert_eq!(
            (np.title.as_str(), np.source_app.as_deref()),
            ("Live", Some("Music"))
        );
    }

    #[test]
    fn no_player_or_a_denied_permission_is_nothing_playing() {
        assert_eq!(MacApi::new(Canned(None)).current(), None);
        assert_eq!(MacApi::new(Canned(Some(String::new()))).current(), None);
    }
}
