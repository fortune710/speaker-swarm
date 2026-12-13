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
    _priv: (),
}

impl PermissionFlow {
    /// `settings_name` e.g. "System Settings → Privacy & Security → Screen & System Audio Recording".
    pub fn new(_settings_name: &str, _deep_link: Option<&str>) -> Self {
        todo!()
    }
    /// The user (or app) asked to start capturing.
    pub fn request_start(&mut self, _current: PermissionState) -> Vec<PermAction> {
        todo!()
    }
    /// The OS permission state changed (or was re-polled).
    pub fn on_state(&mut self, _new: PermissionState) -> Vec<PermAction> {
        todo!()
    }
    pub fn state(&self) -> PermissionState {
        todo!()
    }
    pub fn wants_capture(&self) -> bool {
        todo!()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SETTINGS: &str = "System Settings → Privacy & Security → Screen & System Audio Recording";
    const LINK: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

    fn flow() -> PermissionFlow {
        PermissionFlow::new(SETTINGS, Some(LINK))
    }

    fn prompt_of(a: &[PermAction]) -> Option<&Prompt> {
        a.iter().find_map(|x| if let PermAction::ShowPrompt(p) = x { Some(p) } else { None })
    }

    #[test]
    fn granted_starts_immediately() {
        let mut f = flow();
        assert_eq!(f.request_start(PermissionState::Granted), vec![PermAction::StartCapture]);
    }

    #[test]
    fn denied_shows_an_actionable_prompt_with_the_settings_path_and_link() {
        let mut f = flow();
        let a = f.request_start(PermissionState::Denied);
        assert!(!a.contains(&PermAction::StartCapture));
        let p = prompt_of(&a).expect("prompt");
        assert!(p.body.contains(SETTINGS), "body must say where to go: {}", p.body);
        assert!(p.body.to_lowercase().contains("restart") == false, "must not tell the user to restart");
        assert_eq!(p.deep_link.as_deref(), Some(LINK));
        assert!(!p.action_label.is_empty() && !p.title.is_empty());
    }

    #[test]
    fn not_determined_asks_the_user_without_claiming_denial() {
        let mut f = flow();
        let p = prompt_of(&f.request_start(PermissionState::NotDetermined)).cloned().expect("prompt");
        assert!(!p.title.to_lowercase().contains("denied"));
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
        assert!(!f.on_state(PermissionState::Granted).contains(&PermAction::StartCapture));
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
