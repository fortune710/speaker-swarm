# Hardware acceptance checklist (not covered by CI)

CI proves logic against mocks. The following need real machines. Tick and
record the result next to each line when run.

## First step on every machine
```bash
cd apps/desktop/src-tauri   # the Rust workspace; there is no Cargo.toml at the repo root
cargo run -p swarm-capture --example capture_smoke -- --probe   # no audio, no prompts
cargo run -p swarm-capture --example capture_smoke -- 5         # capture 5 s while audio plays
```
Expect ≈250 frames in 5 s, a peak level while audio plays, and state `Capturing`.

## Per-OS capture (DEF-218/219/220)
- [ ] macOS 14.2+: capture 48 kHz stereo; own output excluded; permission prompt appears, grant → capture starts **without restart**; revoke mid-capture → graceful stop + prompt
- [ ] macOS 13: the "needs macOS 14.2 or later" message appears (no fallback is implemented yet)
- [ ] Windows 10 (≥20348) and 11: loopback works; switch default device → recovers ≤2 s; silent endpoint does not trigger "outage"; exclusive-mode app → actionable message; Bluetooth HFP headset
- [ ] Windows 10 <20348: limitation message shown, capture still works
- [ ] Linux: Ubuntu LTS + Fedora (PipeWire), PulseAudio-only VM; switch source without restart; no feedback with `module-loopback`; Flatpak/portal denial message
- [ ] Capture-side latency ≤30 ms on each OS → fill in `docs/capture-latency.md`

## Stream (DEF-221)
- [ ] ≥5 real nodes: inter-node skew ≤15 ms (≤25 ms with a BT-bridged node)
- [ ] ±30 ms jitter + 2% loss (e.g. `tc netem`): no dropouts beyond concealment
- [ ] Unplug the network for 2 s and 10 s: fade, rebuffer, rejoin in sync, no click, no stale audio
- [ ] 30-minute soak: no cumulative drift (rate within ±0.1%)
- [ ] Web node on iOS Safari and Android Chrome plays without install; backgrounding the tab resyncs on return
- [ ] Opus quality/loss concealment (when the Opus codec lands)

## Tab capture (DEF-222)
- [ ] Chrome and Edge host: pick a tab, ≥3 nodes in sync
- [ ] Safari/Firefox: option hidden, explanation shown
- [ ] "Stop sharing" in the browser bar and closing the tab both end the stream and nodes are notified
