//! Linux: any MPRIS player (Spotify, Firefox, VLC...) through `playerctl`.

use crate::{NowPlaying, NowPlayingApi, Runner, SEP};

pub struct LinuxApi<R: Runner> {
    runner: R,
}

impl<R: Runner> LinuxApi<R> {
    pub fn new(runner: R) -> Self {
        Self { runner }
    }
}

impl<R: Runner> NowPlayingApi for LinuxApi<R> {
    fn current(&mut self) -> Option<NowPlaying> {
        let fmt = format!(
            "{{{{status}}}}{SEP}{{{{title}}}}{SEP}{{{{artist}}}}{SEP}{{{{album}}}}{SEP}{{{{mpris:artUrl}}}}{SEP}{{{{playerName}}}}"
        );
        let out = self.runner.run(
            "playerctl",
            &["--all-players", "metadata", "--format", &fmt],
        )?;
        crate::parse_players(&out)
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
    fn playerctl_missing_or_failing_means_nothing_playing() {
        let mut api = LinuxApi::new(Canned(None, Default::default()));
        assert_eq!(api.current(), None);
    }
}
