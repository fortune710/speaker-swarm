//! Parity tests: replay golden fixtures generated from the TypeScript core
//! (`bun run scripts/gen-parity-fixtures.ts`) through the Rust port.

use serde_json::Value;
use std::collections::HashMap;
use swarm_core::clock::*;
use swarm_core::dsp::*;
use swarm_core::playback::*;
use swarm_core::solver::*;
use swarm_core::spatial::*;
use swarm_core::surround::*;
use swarm_core::trajectory::*;

fn load(name: &str) -> Vec<Value> {
    let path = format!("{}/tests/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str(&text).expect("valid fixture json")
}

fn cases<'a>(all: &'a [Value], name: &str) -> Vec<&'a Value> {
    all.iter().filter(|c| c["name"] == name).collect()
}

fn f(v: &Value) -> f64 {
    if v.is_null() {
        f64::NAN
    } else {
        v.as_f64()
            .unwrap_or_else(|| panic!("expected number, got {v}"))
    }
}

fn fv(v: &Value) -> Vec<f64> {
    v.as_array()
        .unwrap_or_else(|| panic!("expected array, got {v}"))
        .iter()
        .map(f)
        .collect()
}

fn fv32(v: &Value) -> Vec<f32> {
    fv(v).into_iter().map(|x| x as f32).collect()
}

fn vec2(v: &Value) -> Vec2 {
    Vec2::new(f(&v["x"]), f(&v["y"]))
}

fn close(actual: f64, expected: f64, tol: f64, what: &str) {
    if actual.is_nan() && expected.is_nan() {
        return;
    }
    assert!(
        (actual - expected).abs() <= tol * expected.abs().max(1.0),
        "{what}: rust {actual} vs ts {expected} (tol {tol})"
    );
}

fn close_all(actual: &[f64], expected: &[f64], tol: f64, what: &str) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (i, (a, e)) in actual.iter().zip(expected).enumerate() {
        close(*a, *e, tol, &format!("{what}[{i}]"));
    }
}

fn close_vec2(a: Vec2, e: Vec2, tol: f64, what: &str) {
    close(a.x, e.x, tol, &format!("{what}.x"));
    close(a.y, e.y, tol, &format!("{what}.y"));
}

fn spec(v: &Value) -> ChirpSpec {
    ChirpSpec {
        kind: ChirpKind::LogSweep,
        f0: v.get("f0").map_or(0.0, f),
        f1: v.get("f1").map_or(0.0, f),
        duration_ms: v.get("durationMs").map_or(0.0, f),
        fade_ms: f(&v["fadeMs"]),
        amplitude: f(&v["amplitude"]),
        golay_order: v.get("golayOrder").map(|o| f(o) as u32),
    }
}

fn measurement(v: &Value) -> PairMeasurement {
    PairMeasurement {
        from_id: v["fromId"].as_str().unwrap().into(),
        to_id: v["toId"].as_str().unwrap().into(),
        delay_ms: f(&v["delayMs"]),
        distance_m: v.get("distanceM").map(f),
        confidence: f(&v["confidence"]),
    }
}

fn ids(v: &Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().to_owned())
        .collect()
}

fn poses(v: &Value) -> Vec<DevicePose> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|d| DevicePose {
            node_id: d["nodeId"].as_str().unwrap().into(),
            position: vec2(&d["position"]),
            active: d["active"].as_bool().unwrap(),
            speaker_type: d
                .get("speakerType")
                .and_then(Value::as_str)
                .and_then(SpeakerType::parse),
        })
        .collect()
}

fn layout_node(v: &Value) -> LayoutNode {
    LayoutNode {
        node_id: v["nodeId"].as_str().unwrap().into(),
        position: vec2(&v["position"]),
        uncertainty_m: f(&v["uncertaintyM"]),
        calibrated: v["calibrated"].as_bool().unwrap(),
        manual_override: v
            .get("manualOverride")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

// ------------------------------------------------------------------ clock

#[test]
fn clock_parity() {
    let all = load("clock");
    for c in cases(&all, "ntp") {
        let i = &c["input"];
        let r = compute_ntp(NtpSample {
            t0: f(&i["t0"]),
            t1: f(&i["t1"]),
            t2: f(&i["t2"]),
            t3: f(&i["t3"]),
        });
        close(
            r.offset_ms,
            f(&c["expected"]["offsetMs"]),
            1e-12,
            "ntp.offset",
        );
        close(r.rtt_ms, f(&c["expected"]["rttMs"]), 1e-12, "ntp.rtt");
    }

    for c in cases(&all, "estimator") {
        let mut est = ClockEstimator::default();
        let offsets = fv(&c["expected"]["offsets"]);
        for (k, s) in c["input"]["samples"].as_array().unwrap().iter().enumerate() {
            est.push(NtpSample {
                t0: f(&s["t0"]),
                t1: f(&s["t1"]),
                t2: f(&s["t2"]),
                t3: f(&s["t3"]),
            });
            close(
                est.offset_ms(),
                offsets[k],
                1e-9,
                &format!("estimator.offset[{k}]"),
            );
        }
        close(
            est.drift_ppm(),
            f(&c["expected"]["driftPpm"]),
            1e-6,
            "estimator.drift",
        );
        let q = est.quality();
        assert_eq!(q.samples as f64, f(&c["expected"]["quality"]["samples"]));
        close(
            q.median_rtt_ms,
            f(&c["expected"]["quality"]["medianRttMs"]),
            1e-9,
            "estimator.medianRtt",
        );
    }

    for c in cases(&all, "audioClockMap") {
        let i = &c["input"];
        let r = &i["reading"];
        let reading = AudioTimestampReading {
            context_time: f(&r["contextTime"]),
            performance_time: f(&r["performanceTime"]),
            output_latency_sec: Some(f(&r["outputLatencySec"])),
            base_latency_sec: Some(f(&r["baseLatencySec"])),
        };
        let state = AudioClockMapState {
            host_offset_ms: f(&i["state"]["hostOffsetMs"]),
        };
        let t = host_ms_to_context_time(f(&i["hostMs"]), &reading, &state);
        close(t, f(&c["expected"]["contextTime"]), 1e-12, "contextTime");
        close(
            context_time_to_host_ms(t, &reading, &state),
            f(&c["expected"]["roundTripHostMs"]),
            1e-9,
            "roundTrip",
        );
    }
}

// -------------------------------------------------------------------- dsp

#[test]
fn dsp_parity() {
    let all = load("dsp");

    for c in cases(&all, "fft") {
        let mut re = fv(&c["input"]["re"]);
        let mut im = vec![0.0; re.len()];
        Fft::new(re.len()).unwrap().forward(&mut re, &mut im);
        close_all(&re, &fv(&c["expected"]["re"]), 1e-9, "fft.re");
        close_all(&im, &fv(&c["expected"]["im"]), 1e-9, "fft.im");
    }

    for c in cases(&all, "logSweep") {
        let s = spec(&c["input"]["spec"]);
        let out = render_log_sweep(&s, f(&c["input"]["sampleRate"]));
        let exp = fv32(&c["expected"]["samples"]);
        assert_eq!(out.len(), exp.len());
        for (i, (a, e)) in out.iter().zip(&exp).enumerate() {
            assert!((a - e).abs() <= 1e-6, "logSweep[{i}] {a} vs {e}");
        }
    }

    for c in cases(&all, "golay") {
        let s = spec(&c["input"]["spec"]);
        let (a, b) = render_golay(
            &s,
            f(&c["input"]["sampleRate"]),
            f(&c["input"]["samplesPerChip"]) as usize,
        );
        for (got, key) in [(&a, "a"), (&b, "b")] {
            let exp = fv32(&c["expected"][key]);
            assert_eq!(got.len(), exp.len());
            for (i, (x, y)) in got.iter().zip(&exp).enumerate() {
                assert!((x - y).abs() <= 1e-6, "golay.{key}[{i}]");
            }
        }
    }

    for c in cases(&all, "pipeline") {
        let i = &c["input"];
        let tpl = render_log_sweep(&spec(&i["templateSpec"]), f(&i["sampleRate"]));
        let sig = fv32(&i["signal"]);
        let corr = MatchedFilter::new(&tpl, None).unwrap().correlate_full(&sig);
        close_all(&corr, &fv(&c["expected"]["corr"]), 1e-6, "corr");

        let peak = pick_first_strong_peak(&corr, PeakOptions::default()).expect("peak");
        let ep = &c["expected"]["peak"];
        assert_eq!(peak.index as f64, f(&ep["index"]));
        close(
            peak.refined_index,
            f(&ep["refinedIndex"]),
            1e-6,
            "peak.refined",
        );
        close(peak.value, f(&ep["value"]), 1e-6, "peak.value");
        close(peak.noise_floor, f(&ep["noiseFloor"]), 1e-6, "peak.noise");

        let conf = confidence_from_peak(&corr, &peak, ConfidenceOptions::default());
        let ec = &c["expected"]["confidence"];
        close(conf.score, f(&ec["score"]), 1e-6, "conf.score");
        close(
            conf.peak_to_sidelobe,
            f(&ec["peakToSidelobe"]),
            1e-6,
            "conf.pts",
        );
        assert_eq!(conf.accepted, ec["accepted"].as_bool().unwrap());

        let toa = toa_from_peak(
            &peak,
            f(&i["sampleRate"]),
            f(&i["currentFrame"]),
            f(&i["emitTimeSec"]),
        );
        close(
            toa.toa_sec,
            f(&c["expected"]["toa"]["toaSec"]),
            1e-9,
            "toa.sec",
        );
        close(
            toa.tdoa_sec,
            f(&c["expected"]["toa"]["tdoaSec"]),
            1e-9,
            "toa.tdoa",
        );
    }

    for c in cases(&all, "parabolic") {
        let corr = fv(&c["input"]["corr"]);
        let r = parabolic_refine(&corr, f(&c["input"]["index"]) as usize);
        close(r, f(&c["expected"]["refined"]), 1e-12, "parabolic");
    }

    for c in cases(&all, "aggregate") {
        let a = aggregate_toas(&fv(&c["input"]["toas"]));
        close(
            a.median_toa_sec,
            f(&c["expected"]["medianToaSec"]),
            1e-12,
            "agg.median",
        );
        close(
            a.mad_spread_sec,
            f(&c["expected"]["madSpreadSec"]),
            1e-12,
            "agg.mad",
        );
        assert_eq!(a.count as f64, f(&c["expected"]["count"]));
    }
}

// ----------------------------------------------------------------- solver

#[test]
fn solver_parity() {
    let all = load("solver");

    for c in cases(&all, "distanceMatrix") {
        let i = &c["input"];
        let meas: Vec<_> = i["measurements"]
            .as_array()
            .unwrap()
            .iter()
            .map(measurement)
            .collect();
        let dm = build_distance_matrix(&ids(&i["ids"]), &meas, f(&i["temperatureC"]));
        let e = &c["expected"];
        for (r, row) in e["distances"].as_array().unwrap().iter().enumerate() {
            close_all(&dm.distances[r], &fv(row), 1e-12, "distances");
        }
        for (r, row) in e["weights"].as_array().unwrap().iter().enumerate() {
            close_all(&dm.weights[r], &fv(row), 1e-12, "weights");
        }
        let edges = e["edges"].as_array().unwrap();
        assert_eq!(dm.edges.len(), edges.len());
        for (a, b) in dm.edges.iter().zip(edges) {
            assert_eq!((a.i as f64, a.j as f64), (f(&b["i"]), f(&b["j"])));
            close(a.distance_m, f(&b["distanceM"]), 1e-12, "edge.distance");
        }
    }

    for c in cases(&all, "mds") {
        let d: Vec<Vec<f64>> = c["input"]["distances"]
            .as_array()
            .unwrap()
            .iter()
            .map(fv)
            .collect();
        let out = classical_mds(&d, 2);
        for (p, e) in out
            .iter()
            .zip(c["expected"]["positions"].as_array().unwrap())
        {
            close_vec2(*p, vec2(e), 1e-7, "mds");
        }
    }

    for c in cases(&all, "solve") {
        let i = &c["input"];
        let manual: HashMap<String, Vec2> = i
            .get("manualOverrides")
            .and_then(Value::as_object)
            .map(|o| o.iter().map(|(k, v)| (k.clone(), vec2(v))).collect())
            .unwrap_or_default();
        let r = solve_layout(&SolverInput {
            node_ids: ids(&i["ids"]),
            measurements: i["measurements"]
                .as_array()
                .unwrap()
                .iter()
                .map(measurement)
                .collect(),
            manual_overrides: manual,
            options: SolveOptions::default(),
        });
        let e = &c["expected"];
        assert_eq!(
            format!("{:?}", r.mode).to_lowercase(),
            e["mode"].as_str().unwrap(),
            "solve mode"
        );
        close(
            r.median_residual_m,
            f(&e["medianResidualM"]),
            1e-6,
            "solve.residual",
        );
        for (n, en) in r.nodes.iter().zip(e["nodes"].as_array().unwrap()) {
            assert_eq!(n.node_id, en["nodeId"].as_str().unwrap());
            close_vec2(
                n.position,
                vec2(&en["position"]),
                1e-6,
                &format!("solve.{}", n.node_id),
            );
            close(
                n.uncertainty_m,
                f(&en["uncertaintyM"]),
                1e-6,
                "solve.uncertainty",
            );
            assert_eq!(n.calibrated, en["calibrated"].as_bool().unwrap());
            assert_eq!(
                n.manual_override,
                en.get("manualOverride")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            );
        }
    }

    for c in cases(&all, "transform") {
        let nodes: Vec<LayoutNode> = c["input"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(layout_node)
            .collect();
        let t = &c["input"]["transform"];
        let out = apply_layout_transform(
            &nodes,
            LayoutTransform {
                rotation_rad: f(&t["rotationRad"]),
                flip_x: t["flipX"].as_bool().unwrap(),
                flip_y: t["flipY"].as_bool().unwrap(),
            },
        );
        for (n, e) in out.iter().zip(c["expected"]["nodes"].as_array().unwrap()) {
            close_vec2(n.position, vec2(&e["position"]), 1e-9, "transform");
        }
    }

    for c in cases(&all, "latency") {
        let samples: Vec<LatencySample> = c["input"]["samples"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| LatencySample {
                emit_host_ms: f(&s["emitHostMs"]),
                detect_host_ms: f(&s["detectHostMs"]),
                confidence: f(&s["confidence"]),
            })
            .collect();
        close(
            estimate_output_latency_ms(&samples),
            f(&c["expected"]["estimate"]),
            1e-12,
            "latency",
        );
        for (t, e) in fv(&c["input"]["trims"])
            .iter()
            .zip(fv(&c["expected"]["trims"]))
        {
            close(clamp_trim(*t), e, 0.0, "clampTrim");
        }
    }

    for c in cases(&all, "skew") {
        let states: Vec<NodeLatencyState> = c["input"]["states"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| NodeLatencyState {
                node_id: s["nodeId"].as_str().unwrap().into(),
                measured_output_latency_ms: f(&s["measuredOutputLatencyMs"]),
                delay_trim_ms: f(&s["delayTrimMs"]),
                calibrated_at_host_ms: 0.0,
                session_id: "s".into(),
                skew_warning: false,
            })
            .collect();
        for (o, e) in apply_skew_warnings(&states)
            .iter()
            .zip(c["expected"]["states"].as_array().unwrap())
        {
            assert_eq!(o.skew_warning, e["skewWarning"].as_bool().unwrap());
            close(o.delay_trim_ms, f(&e["delayTrimMs"]), 0.0, "skew.trim");
        }
    }
}

// ---------------------------------------------------------------- spatial

#[test]
fn spatial_parity() {
    let all = load("spatial");
    for c in cases(&all, "mix") {
        let i = &c["input"];
        let s = &i["sound"];
        let sound = SoundObject {
            id: "s".into(),
            position: vec2(&s["position"]),
            velocity: Some(vec2(&s["velocity"])),
        };
        let o = &i["options"];
        let opts = SpatialMixOptions {
            floor: f(&o["floor"]),
            doppler: o["doppler"].as_bool().unwrap(),
            rolloff: f(&o["rolloff"]),
            ..Default::default()
        };
        let out = render_spatial_mix(&sound, &poses(&i["devices"]), &opts);
        let exp = c["expected"]["mixes"].as_array().unwrap();
        assert_eq!(out.len(), exp.len());
        for (m, e) in out.iter().zip(exp) {
            assert_eq!(m.node_id, e["nodeId"].as_str().unwrap());
            close(m.gain, f(&e["gain"]), 1e-9, "mix.gain");
            close(m.pan, f(&e["pan"]), 1e-9, "mix.pan");
            close(m.delay_ms, f(&e["delayMs"]), 1e-9, "mix.delay");
            close(m.playback_rate, f(&e["playbackRate"]), 1e-9, "mix.rate");
        }
    }
    for c in cases(&all, "floor") {
        let out = apply_floor_equal_power(&fv(&c["input"]["gains"]), f(&c["input"]["floor"]));
        close_all(&out, &fv(&c["expected"]["gains"]), 1e-12, "floorEqualPower");
    }
}

// ------------------------------------------------------------- trajectory

fn traj(v: &Value) -> TrajectoryState {
    TrajectoryState {
        position: vec2(&v["position"]),
        velocity: vec2(&v["velocity"]),
        energy: f(&v["energy"]),
        alive: v["alive"].as_bool().unwrap(),
    }
}

#[test]
fn trajectory_parity() {
    let all = load("trajectory");
    for c in cases(&all, "steps") {
        let i = &c["input"];
        let b = &i["bounds"];
        let opts = TrajectoryOptions {
            bounds: Some(Bounds {
                min_x: f(&b["minX"]),
                min_y: f(&b["minY"]),
                max_x: f(&b["maxX"]),
                max_y: f(&b["maxY"]),
            }),
            ..Default::default()
        };
        let it = &i["intent"];
        let mut s = launch_throw(
            &ThrowIntent {
                origin: vec2(&it["origin"]),
                velocity: vec2(&it["velocity"]),
                target: None,
            },
            1.0,
        );
        let states = c["expected"]["states"].as_array().unwrap();
        for (k, e) in states.iter().enumerate() {
            if k > 0 {
                s = step_trajectory(&s, f(&i["dt"]), &opts);
            }
            let e = traj(e);
            close_vec2(s.position, e.position, 1e-9, &format!("traj.pos[{k}]"));
            close_vec2(s.velocity, e.velocity, 1e-9, &format!("traj.vel[{k}]"));
            close(s.energy, e.energy, 1e-9, "traj.energy");
            assert_eq!(s.alive, e.alive, "alive[{k}]");
        }
    }
    for c in cases(&all, "launchTarget") {
        let i = &c["input"];
        let s = launch_throw(
            &ThrowIntent {
                origin: vec2(&i["origin"]),
                velocity: vec2(&i["velocity"]),
                target: Some(vec2(&i["target"])),
            },
            f(&c["expected"]["energy"]),
        );
        let e = traj(&c["expected"]["state"]);
        close_vec2(s.velocity, e.velocity, 1e-12, "launch.vel");
        close(s.energy, e.energy, 1e-12, "launch.energy");
    }
    for c in cases(&all, "swipe") {
        let i = &c["input"];
        let v = swipe_to_velocity(
            f(&i["dx"]),
            f(&i["dy"]),
            f(&i["dt"]),
            f(&i["mpp"]),
            f(&i["gain"]),
        );
        close_vec2(v, vec2(&c["expected"]["v"]), 1e-12, "swipe");
    }
    for c in cases(&all, "flick") {
        let i = &c["input"];
        let devs: Vec<(String, Vec2)> = i["devices"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| {
                (
                    d["nodeId"].as_str().unwrap().to_owned(),
                    vec2(&d["position"]),
                )
            })
            .collect();
        let got = flick_target_device(
            vec2(&i["origin"]),
            vec2(&i["direction"]),
            &devs,
            f(&i["maxAngleDeg"]),
        );
        assert_eq!(got.as_deref(), c["expected"]["id"].as_str());
    }
}

// ------------------------------------------------------------------- slew

#[test]
fn slew_parity() {
    let all = load("slew");
    let c = &all[0];
    let mut s = SlewController::default();
    let rates = c["expected"]["rates"].as_array().unwrap();
    for (k, (e, r)) in c["input"]["errors"]
        .as_array()
        .unwrap()
        .iter()
        .zip(rates)
        .enumerate()
    {
        let (rate, hard) = s.update(f(e));
        close(rate, f(&r["rate"]), 1e-12, &format!("slew.rate[{k}]"));
        assert_eq!(hard, r["hardResync"].as_bool().unwrap(), "slew.hard[{k}]");
    }
}

// --------------------------------------------------------------- surround

fn intensity(s: &str) -> SurroundIntensity {
    match s {
        "subtle" => SurroundIntensity::Subtle,
        "balanced" => SurroundIntensity::Balanced,
        _ => SurroundIntensity::Dramatic,
    }
}

fn speed(s: &str) -> SurroundSpeed {
    match s {
        "slow" => SurroundSpeed::Slow,
        "medium" => SurroundSpeed::Medium,
        _ => SurroundSpeed::Dynamic,
    }
}

fn preset(s: &str) -> SurroundPresetId {
    match s {
        "noop" => SurroundPresetId::Noop,
        "gentle_drift" => SurroundPresetId::GentleDrift,
        "zone_split" => SurroundPresetId::ZoneSplit,
        "energy_reactive" => SurroundPresetId::EnergyReactive,
        _ => SurroundPresetId::RoomOrbit,
    }
}

fn check_frame(frame: &SurroundFrame, e: &Value, what: &str) {
    close(
        frame.enable_mix,
        f(&e["enableMix"]),
        1e-9,
        &format!("{what}.enableMix"),
    );
    close(frame.floor, f(&e["floor"]), 1e-9, &format!("{what}.floor"));
    close_vec2(
        frame.sound_position,
        vec2(&e["soundPosition"]),
        1e-9,
        &format!("{what}.pos"),
    );
    let mixes = e["mixes"].as_array().unwrap();
    assert_eq!(frame.mixes.len(), mixes.len(), "{what}: mix count");
    for (m, em) in frame.mixes.iter().zip(mixes) {
        assert_eq!(m.node_id, em["nodeId"].as_str().unwrap());
        close(m.gain, f(&em["gain"]), 1e-9, &format!("{what}.gain"));
        close(m.pan, f(&em["pan"]), 1e-9, &format!("{what}.pan"));
        close(
            m.delay_ms,
            f(&em["delayMs"]),
            1e-9,
            &format!("{what}.delay"),
        );
        close(
            m.playback_rate,
            f(&em["playbackRate"]),
            1e-9,
            &format!("{what}.rate"),
        );
        // Zone presets add band gains; every other preset must leave them out.
        for (got, key) in [(m.low_gain, "lowGain"), (m.high_gain, "highGain")] {
            match (got, em.get(key).and_then(Value::as_f64)) {
                (None, None) => {}
                (Some(g), Some(e)) => close(g, e, 1e-9, &format!("{what}.{key}")),
                (g, e) => panic!("{what}.{key}: rust {g:?} vs ts {e:?}"),
            }
        }
    }
}

#[test]
fn surround_parity() {
    let all = load("surround");
    for c in cases(&all, "engine") {
        let i = &c["input"];
        let devices = poses(&i["devices"]);
        let mut eng = SurroundEngine::default();
        eng.set_preset(preset(i["presetId"].as_str().unwrap()));
        eng.set_intensity(intensity(i["intensity"].as_str().unwrap()));
        eng.set_speed(speed(i["speed"].as_str().unwrap()));
        eng.set_enabled(true, f(&i["enableAtMs"]));
        let label = format!("{}/{}/{}", i["presetId"], i["intensity"], i["speed"]);
        for (t, e) in fv(&i["times"])
            .iter()
            .zip(c["expected"]["frames"].as_array().unwrap())
        {
            let en = i.get("energies").and_then(|v| v.as_array()).map(|a| {
                let k = fv(&i["times"]).iter().position(|x| x == t).unwrap();
                EnergyState {
                    level: f(&a[k]["level"]),
                    beat_count: a[k]["beatCount"].as_u64().unwrap(),
                }
            });
            check_frame(
                &eng.tick_with_energy(*t, &devices, en),
                e,
                &format!("{label}@{t}"),
            );
        }
        eng.set_enabled(false, f(&i["disableAtMs"]));
        for (t, e) in fv(&i["reverseTimes"])
            .iter()
            .zip(c["expected"]["afterReverse"].as_array().unwrap())
        {
            check_frame(&eng.tick(*t, &devices), e, &format!("{label}@{t} reverse"));
        }
    }
    for c in cases(&all, "hull") {
        let pts: Vec<Vec2> = c["input"]["points"]
            .as_array()
            .unwrap()
            .iter()
            .map(vec2)
            .collect();
        let hull = convex_hull(&pts);
        let exp = c["expected"]["hull"].as_array().unwrap();
        assert_eq!(hull.len(), exp.len());
        for (h, e) in hull.iter().zip(exp) {
            close_vec2(*h, vec2(e), 1e-12, "hull");
        }
    }
}
