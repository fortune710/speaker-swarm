//! Hardware smoke test for the real capture backend on this OS.
//!
//!   cargo run -p swarm-capture --example capture_smoke -- --probe     # no audio, no prompts
//!   cargo run -p swarm-capture --example capture_smoke -- 5           # capture 5 s, print levels
//!
//! `--probe` lists sources and permission state only. Capturing may make the OS ask
//! for an audio-capture permission (macOS) — that prompt is yours to answer.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use swarm_capture::device_watch::WatchConfig;
use swarm_capture::driver::CaptureDriver;
use swarm_capture::exclusion::ExclusionPolicy;
use swarm_capture::platform::{permission_settings, platform_backend};
use swarm_capture::session::{Output, SessionConfig};

fn main() {
    let arg = std::env::args().nth(1).unwrap_or_else(|| "--probe".into());
    let policy = ExclusionPolicy::new(std::process::id());
    let Some(b) = platform_backend(&policy) else {
        eprintln!("no capture backend for this OS");
        std::process::exit(2);
    };
    if arg == "--probe" {
        println!("permission: {:?}", b.permission());
        println!("sources:");
        for s in b.list_sources() {
            println!(
                "  {} ({}){}",
                s.name,
                s.id,
                if s.is_default { " [default]" } else { "" }
            );
        }
        return;
    }
    let secs: u64 = arg.parse().unwrap_or(5);
    let (name, link) = permission_settings();
    let cfg = SessionConfig {
        device: None,
        exclusion: policy,
        watch: WatchConfig::default(),
        permission_settings_name: name.to_string(),
        permission_deep_link: link.map(str::to_string),
    };
    let stats = Arc::new(Mutex::new((
        0u32,
        0u32,
        f32::NEG_INFINITY,
        Vec::<String>::new(),
    )));
    let s2 = stats.clone();
    let mut d = CaptureDriver::spawn(
        move || platform_backend(&ExclusionPolicy::new(std::process::id())).unwrap(),
        cfg,
        move |o| {
            let mut s = s2.lock().unwrap();
            match o {
                Output::Frame(f) => {
                    s.0 += 1;
                    if f.silence {
                        s.1 += 1;
                    }
                }
                Output::Level(l) => s.2 = s.2.max(l.peak_db),
                Output::State(st) => s.3.push(format!("{st:?}")),
                Output::Prompt(p) => s.3.push(format!("PROMPT: {} — {}", p.title, p.body)),
                Output::ClearPrompt => {}
                Output::Warning(m) => s.3.push(format!("WARNING: {m}")),
                Output::Failure(m) => s.3.push(format!("FAILED: {m}")),
            }
        },
    );
    d.start();
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(secs) {
        std::thread::sleep(Duration::from_millis(500));
    }
    d.shutdown();
    let s = stats.lock().unwrap();
    println!(
        "frames: {} ({} silent), peak level: {:.1} dB",
        s.0, s.1, s.2
    );
    println!("states/prompts: {:?}", s.3);
    println!("expected ≈{} frames in {secs}s", secs * 50);
}
