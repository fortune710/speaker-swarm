//! Linux: any MPRIS player (Spotify, Firefox, VLC...) through `playerctl`.

use crate::{Control, NowPlaying, NowPlayingApi, Runner, SEP};

pub struct LinuxApi<R: Runner> {
    runner: R,
}

impl<R: Runner> LinuxApi<R> {
    pub fn new(runner: R) -> Self {
        Self { runner }
    }
}

impl<R: Runner> LinuxApi<R> {
    /// One line per player, with `last` in the final slot (the player name or its exact instance).
    fn read(&self, last: &str) -> Option<NowPlaying> {
        let fmt = format!(
            "{{{{status}}}}{SEP}{{{{title}}}}{SEP}{{{{artist}}}}{SEP}{{{{album}}}}{SEP}{{{{mpris:artUrl}}}}{SEP}{{{{{last}}}}}"
        );
        let out = self.runner.run(
            "playerctl",
            &["--all-players", "metadata", "--format", &fmt],
        )?;
        crate::parse_players(&out)
    }
}

impl<R: Runner> NowPlayingApi for LinuxApi<R> {
    fn current(&mut self) -> Option<NowPlaying> {
        self.read("playerName")
    }

    fn control(&mut self, control: Control) -> bool {
        // The instance (e.g. `chromium.instance123`) is exact; the plain name would match every
        // window of the same player and act on the first one.
        let Some(player) = self.read("playerInstance").and_then(|np| np.source_app) else {
            return false;
        };
        let verb = match control {
            Control::PlayPause => "play-pause",
            Control::Next => "next",
            Control::Previous => "previous",
        };
        let target = format!("--player={player}");
        self.runner.run("playerctl", &[&target, verb]).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Canned(Option<String>, std::sync::Mutex<Vec<Vec<String>>>);
    impl Runner for Canned {
        fn run(&self, program: &str, args: &[&str]) -> Option<String> {
            let mut v = vec![program.to_string()];
            v.extend(args.iter().map(|a| a.to_string()));
            self.1.lock().unwrap().push(v);
            self.0.clone()
        }
    }

    #[test]
    fn asks_playerctl_for_every_player_in_the_agreed_format() {
        let r = Canned(Some(String::new()), Default::default());
        let mut api = LinuxApi::new(r);
        api.current();
        let calls = api.runner.1.lock().unwrap();
        assert_eq!(calls[0][0], "playerctl");
        assert!(calls[0].contains(&"--all-players".to_string()));
        let fmt = calls[0].last().unwrap();
        assert!(fmt.contains(
            "{{status}}<|>{{title}}<|>{{artist}}<|>{{album}}<|>{{mpris:artUrl}}<|>{{playerName}}"
        ));
    }

    #[test]
    fn parses_what_playerctl_prints() {
        let out = "Playing<|>Song<|>Band<|>LP<|><|>spotify\n";
        let mut api = LinuxApi::new(Canned(Some(out.into()), Default::default()));
        let np = api.current().unwrap();
        assert_eq!((np.title.as_str(), np.artist.as_str()), ("Song", "Band"));
        assert_eq!(np.source_app.as_deref(), Some("spotify"));
    }

    #[test]
    fn a_button_press_goes_to_the_player_that_is_playing() {
        let out = "Paused<|>Old<|>A<|>L<|><|>vlc\nPlaying<|>S<|>B<|>L<|><|>spotify\n";
        let mut api = LinuxApi::new(Canned(Some(out.into()), Default::default()));
        assert!(api.control(Control::PlayPause));
        assert!(api.control(Control::Next));
        assert!(api.control(Control::Previous));
        let calls = api.runner.1.lock().unwrap();
        let sent: Vec<&Vec<String>> = calls
            .iter()
            .filter(|c| c.contains(&"--player=spotify".to_string()))
            .collect();
        assert_eq!(sent.len(), 3);
        assert_eq!(sent[0].last().unwrap(), "play-pause");
        assert_eq!(sent[1].last().unwrap(), "next");
        assert_eq!(sent[2].last().unwrap(), "previous");
    }

    #[test]
    fn a_press_targets_the_exact_instance_when_two_share_a_player_name() {
        // `chromium` alone would match both windows and act on the first eligible one.
        struct Two(std::sync::Mutex<Vec<Vec<String>>>);
        impl Runner for Two {
            fn run(&self, program: &str, args: &[&str]) -> Option<String> {
                self.0.lock().unwrap().push(
                    std::iter::once(program)
                        .chain(args.iter().copied())
                        .map(String::from)
                        .collect(),
                );
                if args.last().is_some_and(|f| f.contains("playerInstance")) {
                    Some("Paused<|>A<|>x<|>L<|><|>chromium.instance1\nPlaying<|>B<|>y<|>L<|><|>chromium.instance2\n".into())
                } else {
                    Some(
                        "Paused<|>A<|>x<|>L<|><|>chromium\nPlaying<|>B<|>y<|>L<|><|>chromium\n"
                            .into(),
                    )
                }
            }
        }
        let mut api = LinuxApi::new(Two(Default::default()));
        assert!(api.control(Control::PlayPause));
        let calls = api.runner.0.lock().unwrap();
        let sent = calls.last().unwrap();
        assert!(
            sent.contains(&"--player=chromium.instance2".to_string()),
            "{sent:?}"
        );
    }

    #[test]
    fn a_press_with_no_player_is_refused() {
        let mut api = LinuxApi::new(Canned(Some(String::new()), Default::default()));
        assert!(!api.control(Control::PlayPause));
    }

    #[test]
    fn playerctl_missing_or_failing_means_nothing_playing() {
        let mut api = LinuxApi::new(Canned(None, Default::default()));
        assert_eq!(api.current(), None);
    }
}
