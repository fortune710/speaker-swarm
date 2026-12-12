# Mobile browser background suspension (DEF-206)

Mobile browsers aggressively suspend background tabs:

- **iOS Safari:** AudioContext suspends when the screen locks or the tab is
  backgrounded; timers throttle; WebSocket may disconnect after ~30–60 s.
- **Android Chrome:** Similar AudioContext suspension; MediaSession / Wake Lock
  help but do not fully prevent OS audio focus loss.

Swarm Speaker mitigates with:

1. Screen Wake Lock while joined (best-effort).
2. Visibility → `node.health` (`degraded` when hidden).
3. Heartbeat / last-seen offline detection ≤3 s on the signaling server.
4. Spatial energy redistribution over remaining active nodes (crossfade via
   equal-power re-render; node-side Web Audio ramps).
5. Resume tokens so a returning node re-syncs clock + asset without restarting
   the room transport.

Expected: locking a phone mid-session marks it degraded/offline and other
speakers continue without an audible gap.
