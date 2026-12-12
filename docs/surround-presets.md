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

Host-only controls for now via the shared permission matrix
(`surround.set`). Co-Controller enablement is listed in
`FUTURE_CONTROLLER_CONTROLS`.
