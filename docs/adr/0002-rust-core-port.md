# ADR 0002: Rust port of `@swarm/core` for the desktop app

## Status

Accepted — 2026-12-12

## Context

Phase 2 adds a Tauri v2 desktop app (`apps/desktop`) with native system-audio capture and
multi-Bluetooth output (DEF-218…227). That code runs in the audio thread, outside the webview, and
needs the clock estimator, DSP (chirp, matched filter, peak/ToA), layout solver, spatial mixer,
surround engine, trajectory physics and slew controller from `packages/core`.

## Decision

- Port those modules to a pure-Rust crate, `apps/desktop/src-tauri/crates/swarm-core` (no Tauri
  dependency, only `thiserror`). The TypeScript core stays the source of truth.
- Keep **in the webview / TypeScript**: `protocol` (zod), `roles`, `metrics`, `audio` and the
  `ClockService`/`Transport` wrappers around injected transports. They are wire/UI concerns.
- Numerics are `f64`, sample buffers are `f32` (matching `Float32Array`), and no FFT crate is used,
  so results stay comparable with the TS implementation.
- Each module is developed test-first: Rust unit tests mirroring the TS tests, then the port.
- **Parity fixtures**: `scripts/gen-parity-fixtures.ts` runs the TS core on seeded inputs
  (`mulberry32`) and writes `{ name, input, expected }` JSON; `tests/parity.rs` replays them.
  CI regenerates the fixtures and fails on `git diff`, so a TS change forces a Rust update.
- Tolerances: `1e-9` for pure f64 math, `1e-6` for f32 sample output and the iterative layout solver.

## Consequences

- Ported behaviour is **bit-for-bit faithful, including quirks**. Two TS quirks found while porting
  are pinned by tests and should be fixed in TS first (then fixtures regenerated):
  1. `parabolicRefine` (`dsp/peaks.ts`) has the opposite sign to the standard parabolic-vertex
     formula, so sub-sample refinement moves away from the larger neighbour.
  2. `renderSpatialMix` Doppler gives `playbackRate < 1` for a source moving *toward* a device
     (inverse of physical Doppler); the source comment claims the opposite.
  Also: `applyFloorEqualPower` can leave Σg² at ~1.09 for one-sided clusters of many devices,
  because the floor wins over energy conservation.
- `desktop.yml` builds Windows and macOS (arm64 + x64, unsigned) when `apps/web`, `packages/core`
  or `apps/desktop` change and the change targets `main`.

## Alternatives Considered

- **Call the webview's TS core from Rust over IPC**: too slow and not available on the audio thread.
- **Compile `packages/core` to WASM**: keeps one codebase but adds a runtime and GC-free constraints
  to the audio path; a native Rust port is simpler for CoreAudio / WASAPI / PipeWire integration.
- **Third-party FFT/linear-algebra crates**: faster, but would break fixture-level numeric parity.
