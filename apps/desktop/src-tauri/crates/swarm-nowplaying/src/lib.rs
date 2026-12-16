//! What the operating system is playing right now, for the host page footer.
//!
//! Everything above the OS call is platform-neutral and tested on every CI runner:
//! parsing, artwork limits and change detection. Each OS only implements
//! [`NowPlayingApi`]. Reading is read-only; the footer buttons can also send play/pause, next
//! and previous to the player that is playing.

pub mod artwork;
pub mod linux;
pub mod mac;
pub mod platform;
pub mod tracker;
#[cfg(windows)]
pub mod win;

use serde::{Deserialize, Serialize};

/// Separator between fields in the one-line-per-player text the Linux and macOS
/// backends ask their helper programs to print.
pub const SEP: &str = "<|>";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub album: String,
    /// A `data:` URL (bounded in size) or an `https:` URL; `None` when the player has none.
    pub artwork: Option<String>,
    pub playing: bool,
    pub source_app: Option<String>,
}

/// What the footer buttons can ask the other app to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Control {
    PlayPause,
    Next,
    Previous,
}

pub trait NowPlayingApi: Send {
    /// The current track, or `None` when nothing is playing or paused.
    fn current(&mut self) -> Option<NowPlaying>;

    /// Ask the app that is playing to do `control`. `false` when there is no player or the
    /// platform cannot do it.
    fn control(&mut self, _control: Control) -> bool {
        false
    }
}

impl NowPlayingApi for Box<dyn NowPlayingApi> {
    fn current(&mut self) -> Option<NowPlaying> {
        (**self).current()
    }
    fn control(&mut self, control: Control) -> bool {
        (**self).control(control)
    }
}

/// Runs a helper program and returns its stdout. A trait so tests need no real programs.
pub trait Runner: Send {
    fn run(&self, program: &str, args: &[&str]) -> Option<String>;
}

/// Parse one line per player: `state<|>title<|>artist<|>album<|>art<|>app`.
/// Prefers a playing player over a paused one; ignores stopped or malformed lines.
pub fn parse_players(output: &str) -> Option<NowPlaying> {
    let mut paused: Option<NowPlaying> = None;
    for line in output.lines() {
        let f: Vec<&str> = line.trim_end_matches('\r').split(SEP).collect();
        let [state, title, artist, album, art, app] = f[..] else {
            continue;
        };
        let playing = match state.to_ascii_lowercase().as_str() {
            "playing" => true,
            "paused" => false,
            _ => continue,
        };
        if title.is_empty() && artist.is_empty() {
            continue;
        }
        let np = NowPlaying {
            title: title.to_string(),
            artist: artist.to_string(),
            album: album.to_string(),
            artwork: artwork::from_art_url(art),
            playing,
            source_app: (!app.is_empty()).then(|| app.to_string()),
        };
        if playing {
            return Some(np);
        }
        paused.get_or_insert(np);
    }
    paused
}

#[cfg(test)]
pub(crate) mod fake {
    use super::*;
    use std::collections::VecDeque;

    /// Scripted answers, one per `current()` call; repeats the last when exhausted.
    pub struct FakeApi {
        pub script: VecDeque<Option<NowPlaying>>,
        last: Option<NowPlaying>,
        pub sent: Vec<Control>,
    }

    impl FakeApi {
        pub fn new(script: Vec<Option<NowPlaying>>) -> Self {
            Self {
                script: script.into(),
                last: None,
                sent: Vec::new(),
            }
        }
    }

    impl NowPlayingApi for FakeApi {
        fn current(&mut self) -> Option<NowPlaying> {
            if let Some(next) = self.script.pop_front() {
                self.last = next;
            }
            self.last.clone()
        }
        fn control(&mut self, control: Control) -> bool {
            self.sent.push(control);
            self.last.is_some()
        }
    }

    pub fn track(title: &str, playing: bool) -> NowPlaying {
        NowPlaying {
            title: title.into(),
            artist: "Artist".into(),
            album: "Album".into(),
            artwork: None,
            playing,
            source_app: Some("Spotify".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(state: &str, title: &str, artist: &str, app: &str) -> String {
        [state, title, artist, "Album", "", app].join(SEP)
    }

    #[test]
    fn a_playing_player_wins_over_a_paused_one_whatever_the_order() {
        let out = format!(
            "{}\n{}\n",
            line("paused", "Old", "A", "Music"),
            line("playing", "New", "B", "Spotify")
        );
        let np = parse_players(&out).unwrap();
        assert_eq!((np.title.as_str(), np.playing), ("New", true));
        assert_eq!(np.source_app.as_deref(), Some("Spotify"));
    }

    #[test]
    fn a_paused_track_is_still_shown_so_the_footer_does_not_blank_on_pause() {
        let np = parse_players(&line("Paused", "Song", "Me", "Music")).unwrap();
        assert!(!np.playing);
        assert_eq!(np.title, "Song");
    }

    #[test]
    fn state_names_are_case_insensitive() {
        assert!(
            parse_players(&line("Playing", "S", "A", "x"))
                .unwrap()
                .playing
        );
    }

    #[test]
    fn stopped_players_and_blank_titles_are_ignored() {
        assert_eq!(parse_players(&line("stopped", "S", "A", "x")), None);
        assert_eq!(parse_players(&line("playing", "", "", "x")), None);
    }

    #[test]
    fn malformed_and_empty_output_is_nothing_playing_not_a_panic() {
        assert_eq!(parse_players(""), None);
        assert_eq!(parse_players("garbage"), None);
        assert_eq!(parse_players(&format!("playing{SEP}only{SEP}three")), None);
    }

    #[test]
    fn a_title_may_contain_the_separator_look_alikes_without_breaking_fields() {
        let np = parse_players(&line("playing", "A | B < C > D", "Me", "x")).unwrap();
        assert_eq!(np.title, "A | B < C > D");
    }

    #[test]
    fn missing_artist_is_fine() {
        let np = parse_players(&line("playing", "Podcast ep 4", "", "Firefox")).unwrap();
        assert_eq!(
            (np.title.as_str(), np.artist.as_str()),
            ("Podcast ep 4", "")
        );
    }
}
