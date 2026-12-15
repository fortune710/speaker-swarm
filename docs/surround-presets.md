# Surround presets (DEF-208 / DEF-209)

Pluggable preset interface: `SurroundPreset` in `@swarm/core` —
`sample(ctx) → { position, velocity }` from shared host time.

## Sample no-op

`noop` holds emphasis at the room centroid (unit-tested).

## Intensity → depth / floor

| Intensity | Modulation depth | Floor |
| --- | --- | --- |
| Subtle | 0.25 | 0.30 |
| Balanced | 0.50 | 0.25 |
| Dramatic | 0.85 | 0.20 |

For large N, equal-power caps the effective floor at `1/√N`.

## Speed → period

| Speed | Period |
| --- | --- |
| Slow | 24 s |
| Medium | 12 s |
| Dynamic | 6 s |

## Presets

- **Gentle Drift** — organic L↔R and front↔back sine emphasis.
- **Room Orbit** — virtual source along the convex hull perimeter.

- **Smart Zone Split** (DEF-229) — bass stays steady on speakers that can carry it (laptops and
  Bluetooth speakers); phones and tablets get only mids and highs, which drift like Gentle Drift.
  The split is a Linkwitz-Riley 4th-order crossover at 160 Hz (`ZONE_SPLIT_HZ`), so the two
  bands add back flat. `NodeMix.lowGain` / `highGain` are *absolute* band gains and replace
  `gain`; nodes then run their broadband gain at 1. If no speaker can carry bass, everyone does.
- **Energy-Reactive** (DEF-228) — the emphasis follows the music. The host reads loudness and
  beats (`EnergyAnalyzer`, 10 ms hops, no FFT) and sends about 15 `audio.energy` messages a second
  (a level and a beat count, never audio). Quiet: the emphasis rests mid-room. Louder: it reaches
  toward the speakers, and each beat hands it to the next one. Intensity sets the reach, Speed the
  background drift. Energy that stops arriving fades to calm within ~2.5 s.

## Hand-off spotlight (DEF-232)

A `throw.intent` with `soundId: "program"` (the "Hand off the music" choice in the sound list)
does not throw a sound. The server gives the spotlight to the speaker named, or the one the swipe
points toward: 250 ms ramp, 3 s hold, 2.5 s ease back (`SPOTLIGHT_TIMING`). It blends the current
mix toward "target on, others at the floor" by power, so loudness and the floor guard hold, and the
ease back stays under 3 dB per 100 ms. It reuses the host's "allow throwing" switch and the 4/s
rate limit. Clients get `spotlight.state` for the pulse on the map.

Host-only controls for now via the shared permission matrix
(`surround.set`). Co-Controller enablement is listed in
`FUTURE_CONTROLLER_CONTROLS`.
