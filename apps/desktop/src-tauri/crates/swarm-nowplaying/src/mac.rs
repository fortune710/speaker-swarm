//! macOS: Spotify and Music through AppleScript.
//!
//! The system-wide MediaRemote framework would cover every app, but Apple restricted
//! it for third-party apps in macOS 15.4, so this reads the two most common players
//! directly. The first read asks the user for Automation permission per player.

use crate::{Control, NowPlaying, NowPlayingApi, Runner};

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

    fn control(&mut self, control: Control) -> bool {
        let Some(np) = self.current() else {
            return false;
        };
        // Only the two players the read script knows are ever scripted.
        let app = match np.source_app.as_deref() {
            Some(a @ ("Spotify" | "Music")) => a,
            _ => return false,
        };
        let verb = match control {
            Control::PlayPause => "playpause",
            Control::Next => "next track",
            Control::Previous => "previous track",
        };
        let script = format!(r#"tell application "{app}" to {verb}"#);
        self.runner.run("osascript", &["-e", &script]).is_some()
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

    /// Answers the first call (the read) with `reply`, records every script that is run.
    struct Recording(String, std::sync::Mutex<Vec<String>>);
    impl Runner for Recording {
        fn run(&self, _program: &str, args: &[&str]) -> Option<String> {
            let mut calls = self.1.lock().unwrap();
            calls.push(args[1].to_string());
            Some(if calls.len() == 1 {
                self.0.clone()
            } else {
                String::new()
            })
        }
    }

    fn press(out: &str, control: Control) -> (bool, Vec<String>) {
        let mut api = MacApi::new(Recording(out.into(), Default::default()));
        let ok = api.control(control);
        let calls = api.runner.1.lock().unwrap().clone();
        (ok, calls)
    }

    #[test]
    fn play_pause_goes_to_the_player_that_is_playing() {
        let out = "paused<|>Old<|>A<|>L<|><|>Music\nplaying<|>Live<|>B<|>L<|><|>Spotify\n";
        let (ok, calls) = press(out, Control::PlayPause);
        assert!(ok);
        assert_eq!(
            calls.last().unwrap(),
            r#"tell application "Spotify" to playpause"#
        );
    }

    #[test]
    fn next_and_previous_use_the_track_commands_of_the_music_app() {
        let out = "playing<|>Live<|>B<|>L<|><|>Music\n";
        assert_eq!(
            press(out, Control::Next).1.last().unwrap(),
            r#"tell application "Music" to next track"#
        );
        assert_eq!(
            press(out, Control::Previous).1.last().unwrap(),
            r#"tell application "Music" to previous track"#
        );
    }

    #[test]
    fn with_no_player_nothing_is_sent() {
        let (ok, calls) = press("", Control::PlayPause);
        assert!(!ok);
        assert_eq!(calls.len(), 1, "only the read, no command");
    }

    #[test]
    fn a_source_app_that_is_not_spotify_or_music_is_never_scripted() {
        let out = "playing<|>S<|>A<|>L<|><|>Evil\" & do shell script \"x\n";
        let (ok, calls) = press(out, Control::PlayPause);
        assert!(!ok);
        assert_eq!(calls.len(), 1);
    }

    #[test]
    fn no_player_or_a_denied_permission_is_nothing_playing() {
        assert_eq!(MacApi::new(Canned(None)).current(), None);
        assert_eq!(MacApi::new(Canned(Some(String::new()))).current(), None);
    }
}
