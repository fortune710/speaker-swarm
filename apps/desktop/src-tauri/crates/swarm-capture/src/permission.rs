//! OS audio-capture permission flow (macOS Screen/System Audio Recording, Linux
//! portal). The point: a missing permission is an actionable prompt, and the
//! grant is picked up live — no app restart.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PermissionState {
    NotDetermined,
    Denied,
    Granted,
    /// Was granted, then withdrawn while we were running.
    Revoked,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Prompt {
    pub title: String,
    pub body: String,
    pub action_label: String,
    /// Deep link to the OS settings pane, when the OS has one.
    pub deep_link: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PermAction {
    StartCapture,
    StopCapture,
    ShowPrompt(Prompt),
    ClearPrompt,
}

pub struct PermissionFlow {
    settings_name: String,
    deep_link: Option<String>,
    state: PermissionState,
    want: bool,
    prompt_shown: bool,
}

impl PermissionFlow {
    /// `settings_name` e.g. "System Settings → Privacy & Security → Screen & System Audio Recording".
    pub fn new(settings_name: &str, deep_link: Option<&str>) -> Self {
        Self {
            settings_name: settings_name.to_string(),
            deep_link: deep_link.map(str::to_string),
            state: PermissionState::NotDetermined,
            want: false,
            prompt_shown: false,
        }
    }

    fn prompt(&self, kind: PermissionState) -> Prompt {
        let (title, lead) = match kind {
            PermissionState::NotDetermined => (
                "Swarm needs access to system audio",
                "To share what your computer is playing, Swarm needs permission to record system audio.",
            ),
            PermissionState::Revoked => (
                "System audio access was turned off",
                "Capture stopped because the permission was removed.",
            ),
            _ => (
                "Allow Swarm to capture system audio",
                "Swarm can't record your computer's audio without permission.",
            ),
        };
        Prompt {
            title: title.to_string(),
            body: format!(
                "{lead} Open {} and turn on Swarm. Capture begins automatically as soon as you do.",
                self.settings_name
            ),
            action_label: if self.deep_link.is_some() {
                "Open Settings"
            } else {
                "OK"
            }
            .to_string(),
            deep_link: self.deep_link.clone(),
        }
    }

    /// The user (or app) asked to start capturing.
    ///
    /// `NotDetermined` still attempts capture: some OSes (macOS audio taps) can only learn
    /// the permission from the attempt, which also makes the OS show its own dialog. A
    /// refusal then arrives through `on_state(Denied)` and only that shows our prompt. A
    /// repeat request after a refusal re-attempts too, since the user may have just
    /// changed Settings and the cached state is stale.
    pub fn request_start(&mut self, current: PermissionState) -> Vec<PermAction> {
        let retry = self.prompt_shown
            && matches!(
                self.state,
                PermissionState::Denied | PermissionState::Revoked
            );
        self.want = true;
        self.state = current;
        match current {
            PermissionState::Granted => {
                let mut out = Vec::new();
                if std::mem::take(&mut self.prompt_shown) {
                    out.push(PermAction::ClearPrompt);
                }
                out.push(PermAction::StartCapture);
                out
            }
            PermissionState::NotDetermined => vec![PermAction::StartCapture],
            _ if retry => {
                // forget the cached refusal so a repeat refusal re-prompts
                // The attempt may succeed without any grant event (the OS only reveals it
                // through the attempt), so the old prompt goes now; a failure re-shows it.
                self.state = PermissionState::NotDetermined;
                self.prompt_shown = false;
                vec![PermAction::ClearPrompt, PermAction::StartCapture]
            }
            other => {
                self.prompt_shown = true;
                vec![PermAction::ShowPrompt(self.prompt(other))]
            }
        }
    }

    /// The user cancelled / stopped the session.
    pub fn cancel(&mut self) {
        self.want = false;
    }

    /// The OS permission state changed (or was re-polled).
    pub fn on_state(&mut self, new: PermissionState) -> Vec<PermAction> {
        if new == self.state {
            return Vec::new();
        }
        let old = std::mem::replace(&mut self.state, new);
        let mut out = Vec::new();
        match new {
            PermissionState::Granted => {
                if std::mem::take(&mut self.prompt_shown) {
                    out.push(PermAction::ClearPrompt);
                }
                if self.want {
                    out.push(PermAction::StartCapture);
                }
            }
            PermissionState::Revoked => {
                if old == PermissionState::Granted && self.want {
                    out.push(PermAction::StopCapture);
                    self.prompt_shown = true;
                    out.push(PermAction::ShowPrompt(
                        self.prompt(PermissionState::Revoked),
                    ));
                }
            }
            PermissionState::Denied => {
                if self.want {
                    out.push(PermAction::StopCapture);
                    self.prompt_shown = true;
                    out.push(PermAction::ShowPrompt(self.prompt(PermissionState::Denied)));
                }
            }
            PermissionState::NotDetermined => {}
        }
        out
    }

    pub fn state(&self) -> PermissionState {
        self.state
    }

    pub fn wants_capture(&self) -> bool {
        self.want
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SETTINGS: &str = "System Settings → Privacy & Security → Screen & System Audio Recording";
    const LINK: &str =
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

    fn flow() -> PermissionFlow {
        PermissionFlow::new(SETTINGS, Some(LINK))
    }

    fn prompt_of(a: &[PermAction]) -> Option<&Prompt> {
        a.iter().find_map(|x| {
            if let PermAction::ShowPrompt(p) = x {
                Some(p)
            } else {
                None
            }
        })
    }

    #[test]
    fn granted_starts_immediately() {
        let mut f = flow();
        assert_eq!(
            f.request_start(PermissionState::Granted),
            vec![PermAction::StartCapture]
        );
    }

    #[test]
    fn denied_shows_an_actionable_prompt_with_the_settings_path_and_link() {
        let mut f = flow();
        let a = f.request_start(PermissionState::Denied);
        assert!(!a.contains(&PermAction::StartCapture));
        let p = prompt_of(&a).expect("prompt");
        assert!(
            p.body.contains(SETTINGS),
            "body must say where to go: {}",
            p.body
        );
        assert!(
            !p.body.to_lowercase().contains("restart"),
            "must not tell the user to restart"
        );
        assert_eq!(p.deep_link.as_deref(), Some(LINK));
        assert!(!p.action_label.is_empty() && !p.title.is_empty());
    }

    #[test]
    fn not_determined_lets_the_first_attempt_reach_the_os_which_decides() {
        // macOS cannot be queried for audio-capture permission: only creating the tap
        // tells us (and makes the OS show its own dialog). Prompting here would never start.
        let mut f = flow();
        assert_eq!(
            f.request_start(PermissionState::NotDetermined),
            vec![PermAction::StartCapture]
        );
        // the attempt came back refused: only now is it an actual denial
        let a = f.on_state(PermissionState::Denied);
        assert!(a.contains(&PermAction::StopCapture));
        let p = prompt_of(&a).expect("prompt on actual denial");
        assert!(p.body.contains(SETTINGS));
    }

    #[test]
    fn asking_again_after_a_denial_retries_the_attempt_and_re_prompts_if_still_refused() {
        let mut f = flow();
        assert!(prompt_of(&f.request_start(PermissionState::Denied)).is_some());
        // user changed Settings and presses Start again: the cached "denied" may be stale
        assert_eq!(
            f.request_start(PermissionState::Denied),
            vec![PermAction::ClearPrompt, PermAction::StartCapture],
            "the attempt may succeed with no grant event, so the old prompt goes first"
        );
        let again = f.on_state(PermissionState::Denied);
        assert!(prompt_of(&again).is_some(), "still refused → prompt again");
    }

    #[test]
    fn a_direct_grant_after_a_denied_prompt_clears_that_prompt() {
        let mut f = flow();
        f.request_start(PermissionState::Denied);
        f.cancel();
        assert_eq!(
            f.request_start(PermissionState::Granted),
            vec![PermAction::ClearPrompt, PermAction::StartCapture]
        );
        // and the later state event does not clear twice
        assert!(f.on_state(PermissionState::Granted).is_empty());
    }

    #[test]
    fn grant_after_denial_starts_capture_without_a_restart_and_clears_the_prompt() {
        let mut f = flow();
        f.request_start(PermissionState::Denied);
        let a = f.on_state(PermissionState::Granted);
        assert_eq!(a, vec![PermAction::ClearPrompt, PermAction::StartCapture]);
        assert_eq!(f.state(), PermissionState::Granted);
    }

    #[test]
    fn a_grant_nobody_asked_for_does_not_start_capture() {
        let mut f = flow();
        assert!(!f
            .on_state(PermissionState::Granted)
            .contains(&PermAction::StartCapture));
    }

    #[test]
    fn revoked_mid_capture_stops_and_prompts_then_regrant_resumes() {
        let mut f = flow();
        f.request_start(PermissionState::Granted);
        let a = f.on_state(PermissionState::Revoked);
        assert!(a.contains(&PermAction::StopCapture));
        assert!(prompt_of(&a).is_some());
        let b = f.on_state(PermissionState::Granted);
        assert_eq!(b, vec![PermAction::ClearPrompt, PermAction::StartCapture]);
    }

    #[test]
    fn repeated_identical_states_do_not_repeat_actions() {
        let mut f = flow();
        f.request_start(PermissionState::Denied);
        assert!(f.on_state(PermissionState::Denied).is_empty());
    }

    #[test]
    fn prompt_has_no_deep_link_when_the_os_has_none() {
        let mut f = PermissionFlow::new("your desktop's sound permissions", None);
        let a = f.request_start(PermissionState::Denied);
        assert_eq!(prompt_of(&a).unwrap().deep_link, None);
    }
}
