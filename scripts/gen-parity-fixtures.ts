/**
 * Generates golden parity fixtures for the Rust port of @swarm/core.
 *
 * Runs the TypeScript core on seeded inputs and writes `{ name, input, expected }`
 * cases to apps/desktop/src-tauri/crates/swarm-core/tests/fixtures/*.json.
 * `tests/parity.rs` replays the same inputs through Rust and compares.
 *
 * Usage:
 *   bun run scripts/gen-parity-fixtures.ts           write fixtures
 *   bun run scripts/gen-parity-fixtures.ts --check   fail if committed fixtures drifted
 *
 * `--check` is what CI runs. It compares numbers with a relative tolerance
 * (1e-9) because libm differs by a few ULPs across platforms (e.g. Linux x64
 * vs macOS arm64), so a byte-exact diff would be flaky. TS changes that move
 * results beyond that tolerance still fail, forcing a Rust update.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ClockEstimator,
  FFT,
  MatchedFilter,
  SlewController,
  SurroundEngine,
  aggregateToAs,
  applyFloorEqualPower,
  applyLayoutTransform,
  applySkewWarnings,
  buildDistanceMatrix,
  classicalMds,
  clampTrim,
  computeNtp,
  confidenceFromPeak,
  contextTimeToHostMs,
  convexHull,
  estimateOutputLatencyMs,
  flickTargetDevice,
  hostMsToContextTime,
  lr4Coefficients,
  launchThrow,
  parabolicRefine,
  pickFirstStrongPeak,
  renderGolay,
  renderLogSweep,
  renderSpatialMix,
  solveLayout,
  stepTrajectory,
  swipeToVelocity,
  toaFromPeak,
  type DevicePose,
  type PairMeasurement,
  type Vec2,
} from "../packages/core/src";
import { metersToDelayMs } from "../packages/core/src/solver/speedOfSound";

const OUT = resolve(
  import.meta.dir,
  "../apps/desktop/src-tauri/crates/swarm-core/tests/fixtures",
);

function mulberry32(seed: number): () => number {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** JSON can't carry NaN/Infinity: encode as null (Rust maps null → NaN). */
function clean(v: unknown): unknown {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof Float32Array || v instanceof Float64Array) return Array.from(v, (x) => clean(x));
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .map(([k, x]) => [k, clean(x)]),
    );
  }
  return v;
}

const CHECK = process.argv.includes("--check");
const drift: string[] = [];

const CHECK_TOL = 1e-9;

/** Deep compare; numbers match within a relative tolerance. Records the first mismatch path. */
function approxEqual(a: unknown, b: unknown, path: string): boolean {
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) <= CHECK_TOL * Math.max(1, Math.abs(b))) return true;
    drift.push(`${path}: generated ${a} vs committed ${b}`);
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      drift.push(`${path}: length ${a.length} vs ${b.length}`);
      return false;
    }
    return a.every((x, i) => approxEqual(x, b[i], `${path}[${i}]`));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as object).sort();
    const kb = Object.keys(b as object).sort();
    if (ka.join() !== kb.join()) {
      drift.push(`${path}: keys ${ka.join()} vs ${kb.join()}`);
      return false;
    }
    return ka.every((k) => approxEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`));
  }
  if (a === b) return true;
  drift.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  return false;
}

function write(name: string, cases: { name: string; input: unknown; expected: unknown }[]): void {
  const cleaned = clean(cases);
  const file = `${OUT}/${name}.json`;
  if (CHECK) {
    if (!existsSync(file)) {
      drift.push(`${name}.json: missing (run without --check and commit)`);
      return;
    }
    // Round-trip through JSON so -0, undefined etc. normalise like the written file.
    const generated = JSON.parse(JSON.stringify(cleaned));
    approxEqual(generated, JSON.parse(readFileSync(file, "utf8")), name);
    return;
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(file, JSON.stringify(cleaned, null, 1) + "\n");
}

// ---------------------------------------------------------------- clock
function clockCases() {
  const rng = mulberry32(11);
  const ntp = Array.from({ length: 12 }, () => {
    const t0 = rng() * 1e5;
    const t1 = t0 + rng() * 40 + 50;
    const t2 = t1 + rng() * 3;
    const t3 = t2 + rng() * 40 - 45 + 50;
    return { name: "ntp", input: { t0, t1, t2, t3 }, expected: computeNtp({ t0, t1, t2, t3 }) };
  });

  const est = new ClockEstimator();
  const samples: { t0: number; t1: number; t2: number; t3: number }[] = [];
  const offsets: number[] = [];
  for (let i = 0; i < 60; i++) {
    const local = i * 1000;
    const oneWay = 2 + rng() * 3;
    const spike = i % 17 === 9 ? 60 + rng() * 80 : 0;
    const trueOffset = 12 + local * 30e-6;
    const t0 = local;
    const t1 = t0 + oneWay + trueOffset;
    const t2 = t1 + 0.5;
    const t3 = t0 + oneWay * 2 + 0.5 + spike;
    samples.push({ t0, t1, t2, t3 });
    est.push({ t0, t1, t2, t3 });
    offsets.push(est.getOffsetMs());
  }
  const estimator = {
    name: "estimator",
    input: { samples },
    expected: { offsets, driftPpm: est.getDriftPpm(), quality: est.quality() },
  };

  const reading = { contextTime: 10, performanceTime: 5000, outputLatencySec: 0.02, baseLatencySec: 0.01 };
  const state = { hostOffsetMs: 100 };
  const map = [5100, 7500, 12345.5].map((hostMs) => ({
    name: "audioClockMap",
    input: { hostMs, reading, state },
    expected: {
      contextTime: hostMsToContextTime(hostMs, reading, state),
      roundTripHostMs: contextTimeToHostMs(hostMsToContextTime(hostMs, reading, state), reading, state),
    },
  }));
  return [...ntp, estimator, ...map];
}

// ------------------------------------------------------------------ dsp
function dspCases() {
  const rng = mulberry32(21);
  const out: { name: string; input: unknown; expected: unknown }[] = [];

  const n = 64;
  const re = Float64Array.from({ length: n }, () => rng() - 0.5);
  const im = new Float64Array(n);
  const fRe = Float64Array.from(re);
  const fIm = Float64Array.from(im);
  new FFT(n).forward(fRe, fIm);
  out.push({ name: "fft", input: { re: Array.from(re) }, expected: { re: Array.from(fRe), im: Array.from(fIm) } });

  const sweepSpec = { f0: 2000, f1: 8000, durationMs: 40, fadeMs: 3, amplitude: 0.8 };
  const sweep = renderLogSweep(sweepSpec, 16000);
  out.push({ name: "logSweep", input: { spec: sweepSpec, sampleRate: 16000 }, expected: { samples: Array.from(sweep) } });

  const golaySpec = { amplitude: 0.9, golayOrder: 4, fadeMs: 1 };
  const g = renderGolay(golaySpec, 16000, 4);
  out.push({
    name: "golay",
    input: { spec: golaySpec, sampleRate: 16000, samplesPerChip: 4 },
    expected: { a: Array.from(g.a), b: Array.from(g.b) },
  });

  // Matched filter + peak + confidence + ToA pipeline
  const tpl = renderLogSweep({ f0: 2000, f1: 8000, durationMs: 20, fadeMs: 2, amplitude: 0.8 }, 16000);
  const sig = new Float32Array(2400);
  for (let i = 0; i < sig.length; i++) sig[i] = (rng() - 0.5) * 0.02;
  for (let i = 0; i < tpl.length; i++) sig[700 + i]! += tpl[i]! * 0.5;
  for (let i = 0; i < tpl.length; i++) sig[1500 + i]! += tpl[i]! * 0.9; // stronger echo
  const mf = new MatchedFilter(tpl);
  const corr = mf.correlateFull(sig);
  const peak = pickFirstStrongPeak(corr)!;
  const conf = confidenceFromPeak(corr, peak);
  const toa = toaFromPeak(peak, 16000, { currentFrame: 4800, emitTimeSec: 0.05 });
  out.push({
    name: "pipeline",
    input: {
      templateSpec: { f0: 2000, f1: 8000, durationMs: 20, fadeMs: 2, amplitude: 0.8 },
      sampleRate: 16000,
      signal: Array.from(sig),
      currentFrame: 4800,
      emitTimeSec: 0.05,
    },
    expected: { corr: Array.from(corr), peak, confidence: conf, toa },
  });

  const corrSmall = Float64Array.from([0, 0.1, 0.8, 1, 0.9, 0.2, 0]);
  out.push({ name: "parabolic", input: { corr: Array.from(corrSmall), index: 3 }, expected: { refined: parabolicRefine(corrSmall, 3) } });

  const toas = [1.01, 0.99, 1.2, 1.0, NaN, 1.05];
  out.push({ name: "aggregate", input: { toas }, expected: aggregateToAs(toas) });
  return out;
}

// --------------------------------------------------------------- solver
function room(rng: () => number, n: number) {
  const truth: Record<string, Vec2> = {};
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = `n${i}`;
    ids.push(id);
    truth[id] = { x: rng() * 10, y: rng() * 10 };
  }
  const measurements: PairMeasurement[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = Math.hypot(truth[ids[i]!]!.x - truth[ids[j]!]!.x, truth[ids[i]!]!.y - truth[ids[j]!]!.y) + (rng() - 0.5) * 0.16;
      measurements.push({
        fromId: ids[i]!,
        toId: ids[j]!,
        delayMs: metersToDelayMs(Math.max(0.01, d)),
        confidence: 0.7 + rng() * 0.3,
      });
      if (rng() < 0.1) {
        measurements.push({
          fromId: ids[j]!,
          toId: ids[i]!,
          delayMs: metersToDelayMs(Math.max(0.01, d + 2)),
          confidence: 0.2,
        });
      }
    }
  }
  return { ids, measurements };
}

function solverCases() {
  const out: { name: string; input: unknown; expected: unknown }[] = [];
  for (const [seed, n] of [[1, 3], [2, 4], [3, 6], [4, 9], [5, 12]] as const) {
    const { ids, measurements } = room(mulberry32(100 + seed), n);
    const matrix = buildDistanceMatrix(ids, measurements, 20);
    out.push({ name: "distanceMatrix", input: { ids, measurements, temperatureC: 20 }, expected: matrix });
    out.push({ name: "mds", input: { distances: matrix.distances }, expected: { positions: classicalMds(matrix.distances, 2) } });
    const solved = solveLayout({ nodeIds: ids, measurements });
    const { solveTimeMs: _t, ...rest } = solved;
    out.push({ name: "solve", input: { ids, measurements }, expected: rest });
  }
  // manual override case
  const { ids, measurements } = room(mulberry32(777), 5);
  const manualOverrides = { n1: { x: 3, y: 4 } };
  const solved = solveLayout({ nodeIds: ids, measurements, manualOverrides });
  const { solveTimeMs: _t2, ...rest2 } = solved;
  out.push({ name: "solve", input: { ids, measurements, manualOverrides }, expected: rest2 });

  const transform = { rotationRad: 0.7, flipX: true, flipY: false };
  out.push({
    name: "transform",
    input: { nodes: solved.nodes, transform },
    expected: { nodes: applyLayoutTransform(solved.nodes, transform) },
  });

  const lat = [
    { emitHostMs: 0, detectHostMs: 120, confidence: 0.9 },
    { emitHostMs: 0, detectHostMs: 125, confidence: 0.8 },
    { emitHostMs: 0, detectHostMs: 400, confidence: 0.1 },
    { emitHostMs: 0, detectHostMs: 133, confidence: 0.7 },
  ];
  out.push({ name: "latency", input: { samples: lat, trims: [80, -80, 12.4, 2.5, -2.5] }, expected: { estimate: estimateOutputLatencyMs(lat), trims: [80, -80, 12.4, 2.5, -2.5].map(clampTrim) } });

  const states = [100, 110, 220].map((m, i) => ({
    nodeId: `n${i}`, measuredOutputLatencyMs: m, delayTrimMs: 99, calibratedAtHostMs: 0, sessionId: "s", skewWarning: false,
  }));
  out.push({ name: "skew", input: { states }, expected: { states: applySkewWarnings(states) } });
  return out;
}

// -------------------------------------------------------------- spatial
function spatialCases() {
  const rng = mulberry32(31);
  const out: { name: string; input: unknown; expected: unknown }[] = [];
  for (let k = 0; k < 8; k++) {
    const n = 2 + Math.floor(rng() * 10);
    const devices: DevicePose[] = Array.from({ length: n }, (_, i) => ({
      nodeId: `d${i}`,
      position: { x: rng() * 8, y: rng() * 6 },
      active: rng() > 0.15 || i === 0,
    }));
    const sound = { id: "s", position: { x: rng() * 8, y: rng() * 6 }, velocity: { x: (rng() - 0.5) * 10, y: (rng() - 0.5) * 10 } };
    const options = { floor: 0.2 + rng() * 0.15, doppler: k % 2 === 0, rolloff: 1 + rng() };
    out.push({ name: "mix", input: { sound, devices, options }, expected: { mixes: renderSpatialMix(sound, devices, options) } });
  }
  const gains = [0.9, 0.05, 0.02, 0.4, 0.01];
  out.push({ name: "floor", input: { gains, floor: 0.3 }, expected: { gains: applyFloorEqualPower(gains, 0.3) } });
  return out;
}

// ----------------------------------------------------------- trajectory
function trajectoryCases() {
  const out: { name: string; input: unknown; expected: unknown }[] = [];
  const bounds = { minX: 0, minY: 0, maxX: 8, maxY: 6 };
  const intent = { origin: { x: 1, y: 1 }, velocity: { x: 6, y: 3.5 } };
  let s = launchThrow(intent, 1);
  const states = [s];
  for (let i = 0; i < 120; i++) {
    s = stepTrajectory(s, 1 / 30, { bounds });
    states.push(s);
  }
  out.push({ name: "steps", input: { intent, bounds, dt: 1 / 30, steps: 120 }, expected: { states } });
  const target = { origin: { x: 0, y: 0 }, velocity: { x: 3, y: 4 }, target: { x: 0, y: 10 } };
  out.push({ name: "launchTarget", input: target, expected: { state: launchThrow(target, 0.8), energy: 0.8 } });
  out.push({ name: "swipe", input: { dx: 120, dy: -40, dt: 90, mpp: 0.012, gain: 1.8 }, expected: { v: swipeToVelocity(120, -40, 90, 0.012, 1.8) } });
  const devices = [
    { nodeId: "front", position: { x: 5, y: 0.5 } },
    { nodeId: "far", position: { x: 9, y: -1 } },
    { nodeId: "side", position: { x: 0, y: 5 } },
  ];
  out.push({ name: "flick", input: { origin: { x: 0, y: 0 }, direction: { x: 1, y: 0 }, devices, maxAngleDeg: 35 }, expected: { id: flickTargetDevice({ x: 0, y: 0 }, { x: 1, y: 0 }, devices, 35) } });
  return out;
}

// ----------------------------------------------------------------- slew
function slewCases() {
  const rng = mulberry32(41);
  const errors = Array.from({ length: 200 }, (_, i) => (i < 60 ? -25 : i < 120 ? 18 : i < 140 ? 0.4 : (rng() - 0.5) * 90));
  const c = new SlewController();
  const rates = errors.map((e) => c.update(e));
  return [{ name: "slew", input: { errors }, expected: { rates } }];
}

// ------------------------------------------------------------- surround
function surroundCases() {
  const devices: DevicePose[] = [
    { nodeId: "a", position: { x: 0, y: 0 }, active: true },
    { nodeId: "b", position: { x: 4, y: 0.5 }, active: true },
    { nodeId: "c", position: { x: 4.5, y: 3 }, active: true },
    { nodeId: "d", position: { x: 0.3, y: 3.2 }, active: true },
    { nodeId: "e", position: { x: 2, y: 1.4 }, active: false },
  ];
  const out: { name: string; input: unknown; expected: unknown }[] = [];
  for (const presetId of ["noop", "gentle_drift", "room_orbit"] as const) {
    for (const [intensity, speed] of [["subtle", "medium"], ["balanced", "slow"], ["dramatic", "dynamic"]] as const) {
      const eng = new SurroundEngine();
      eng.setPreset(presetId);
      eng.setIntensity(intensity);
      eng.setSpeed(speed);
      eng.setEnabled(true, 1000);
      const times = [1000, 1100, 1250, 1500, 2000, 7300, 90_000, 602_250];
      const frames = times.map((t) => eng.tick(t, devices));
      // mid-ramp reversal
      eng.setEnabled(false, 602_500);
      const afterReverse = [602_500, 602_700, 603_100].map((t) => eng.tick(t, devices));
      out.push({
        name: "engine",
        input: { presetId, intensity, speed, devices, enableAtMs: 1000, times, disableAtMs: 602_500, reverseTimes: [602_500, 602_700, 603_100] },
        expected: { frames, afterReverse },
      });
    }
  }
  // Smart Zone Split needs speaker types to pick who carries the bass.
  const typed: DevicePose[] = [
    { nodeId: "a", position: { x: 0, y: 0 }, active: true, speakerType: "laptop" },
    { nodeId: "b", position: { x: 4, y: 0.5 }, active: true, speakerType: "phone" },
    { nodeId: "c", position: { x: 4.5, y: 3 }, active: true, speakerType: "bluetooth_speaker" },
    { nodeId: "d", position: { x: 0.3, y: 3.2 }, active: true, speakerType: "tablet" },
    { nodeId: "e", position: { x: 2, y: 1.4 }, active: false, speakerType: "laptop" },
  ];
  const noBass = typed.map((d) => ({ ...d, speakerType: d.speakerType === "laptop" || d.speakerType === "bluetooth_speaker" ? ("phone" as const) : d.speakerType }));
  for (const [label, devs] of [["typed", typed], ["noBass", noBass]] as const) {
    for (const [intensity, speed] of [["subtle", "medium"], ["dramatic", "dynamic"]] as const) {
      const eng = new SurroundEngine();
      eng.setPreset("zone_split");
      eng.setIntensity(intensity);
      eng.setSpeed(speed);
      eng.setEnabled(true, 1000);
      const times = [1000, 1100, 1250, 1500, 2000, 7300, 90_000];
      const frames = times.map((t) => eng.tick(t, devs));
      eng.setEnabled(false, 90_500);
      const afterReverse = [90_500, 90_700, 91_100].map((t) => eng.tick(t, devs));
      out.push({
        name: "engine",
        input: { presetId: "zone_split", intensity, speed, devices: devs, enableAtMs: 1000, times, disableAtMs: 90_500, reverseTimes: [90_500, 90_700, 91_100], label },
        expected: { frames, afterReverse },
      });
    }
  }
  // Energy-Reactive follows the host's reading of the music (level and beat count per tick).
  for (const [intensity, speed] of [["subtle", "slow"], ["balanced", "medium"], ["dramatic", "dynamic"]] as const) {
    const eng = new SurroundEngine();
    eng.setPreset("energy_reactive");
    eng.setIntensity(intensity);
    eng.setSpeed(speed);
    eng.setEnabled(true, 1000);
    const times = [1000, 1100, 1250, 1500, 2000, 3300, 7300, 30_000, 90_000];
    const energies = [
      { level: 0, beatCount: 0 },
      { level: 0.2, beatCount: 0 },
      { level: 0.5, beatCount: 1 },
      { level: 1, beatCount: 2 },
      { level: 0.8, beatCount: 3 },
      { level: 0.35, beatCount: 4 },
      { level: 1, beatCount: 5 },
      { level: 0.6, beatCount: 11 },
      { level: 0, beatCount: 12 },
    ];
    const frames = times.map((t, k) => eng.tick(t, devices, energies[k]));
    out.push({
      name: "engine",
      input: { presetId: "energy_reactive", intensity, speed, devices, enableAtMs: 1000, times, energies, disableAtMs: 90_500, reverseTimes: [] },
      expected: { frames, afterReverse: [] },
    });
  }
  out.push({ name: "hull", input: { points: devices.map((d) => d.position) }, expected: { hull: convexHull(devices.map((d) => d.position)) } });
  return out;
}

write("clock", clockCases());
write("dsp", dspCases());
write("solver", solverCases());
write("spatial", spatialCases());
write("trajectory", trajectoryCases());
write("slew", slewCases());
// ------------------------------------------------------------- crossover
function crossoverCases() {
  return [48000, 44100, 96000].flatMap((fs) =>
    [120, 160, 200].map((fc) => ({
      name: "lr4",
      input: { fc, fs },
      expected: lr4Coefficients(fc, fs),
    })),
  );
}

write("surround", surroundCases());
write("crossover", crossoverCases());
if (CHECK) {
  if (drift.length > 0) {
    console.error(`Parity fixtures are out of date with the TS core (${drift.length} mismatches):`);
    for (const d of drift.slice(0, 20)) console.error(`  ${d}`);
    console.error("Run `bun run scripts/gen-parity-fixtures.ts`, update the Rust port, and commit.");
    process.exit(1);
  }
  console.log("parity fixtures match the TS core");
} else {
  console.log(`parity fixtures written to ${OUT}`);
}
