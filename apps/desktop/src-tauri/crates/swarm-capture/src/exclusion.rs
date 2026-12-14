//! Self-output exclusion: never capture our own playback, or the swarm would
//! feed itself and howl.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Origin {
    /// Audio rendered by a specific process (macOS process tap, Windows process loopback).
    Process(u32),
    /// A whole endpoint/sink (Linux monitor of a sink we play to).
    Endpoint(String),
    /// Unattributed system mix.
    System,
}

#[derive(Debug, Clone)]
pub struct ExclusionPolicy {
    pub enabled: bool,
    pub own_pid: u32,
    /// Endpoints that carry only our own output (e.g. a dedicated null sink).
    pub own_endpoints: Vec<String>,
}

impl ExclusionPolicy {
    pub fn new(own_pid: u32) -> Self {
        Self {
            enabled: true,
            own_pid,
            own_endpoints: Vec::new(),
        }
    }

    /// True if audio from `origin` may be captured.
    pub fn allows(&self, origin: &Origin) -> bool {
        if !self.enabled {
            return true;
        }
        match origin {
            Origin::Process(pid) => *pid != self.own_pid,
            Origin::Endpoint(id) => !self.own_endpoints.contains(id),
            Origin::System => true,
        }
    }

    /// Filter a list of sources (by endpoint id) before capture starts.
    pub fn filter_endpoints<'a>(&self, ids: &'a [String]) -> Vec<&'a String> {
        ids.iter()
            .filter(|id| self.allows(&Origin::Endpoint((*id).clone())))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_process_is_excluded_when_enabled() {
        let p = ExclusionPolicy::new(42);
        assert!(!p.allows(&Origin::Process(42)));
        assert!(p.allows(&Origin::Process(7)));
        assert!(p.allows(&Origin::System));
    }

    #[test]
    fn disabled_policy_allows_everything() {
        let mut p = ExclusionPolicy::new(42);
        p.enabled = false;
        assert!(p.allows(&Origin::Process(42)));
    }

    #[test]
    fn own_endpoints_are_excluded() {
        let mut p = ExclusionPolicy::new(1);
        p.own_endpoints.push("swarm-sink.monitor".into());
        assert!(!p.allows(&Origin::Endpoint("swarm-sink.monitor".into())));
        assert!(p.allows(&Origin::Endpoint("alsa_output.pci.monitor".into())));
        let ids = vec![
            "swarm-sink.monitor".to_string(),
            "alsa_output.pci.monitor".to_string(),
        ];
        assert_eq!(p.filter_endpoints(&ids), vec![&ids[1]]);
    }

    /// Regression model of the feedback loop: our playback is re-captured with
    /// loop gain > 1. Without exclusion the level explodes; with it, it is bounded.
    fn simulate(policy: &ExclusionPolicy, rounds: usize) -> f64 {
        let system = 0.1f64;
        let loop_gain = 1.3f64;
        let mut our_output = 0.0f64;
        for _ in 0..rounds {
            let mut captured = system;
            if policy.allows(&Origin::Process(policy.own_pid)) {
                captured += our_output;
            }
            our_output = captured * loop_gain;
        }
        our_output
    }

    #[test]
    fn feedback_grows_without_exclusion_and_stays_bounded_with_it() {
        let mut off = ExclusionPolicy::new(42);
        off.enabled = false;
        let on = ExclusionPolicy::new(42);
        assert!(simulate(&off, 30) > 100.0);
        assert!((simulate(&on, 30) - 0.13).abs() < 1e-9);
    }
}
