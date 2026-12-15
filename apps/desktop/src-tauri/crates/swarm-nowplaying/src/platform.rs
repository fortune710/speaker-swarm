//! Picks the backend for this OS and runs helper programs with a timeout.

use crate::{NowPlayingApi, Runner};
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// A helper that has not answered by now is probably waiting on a permission prompt.
const RUN_TIMEOUT: Duration = Duration::from_secs(3);

pub struct SystemRunner;

impl Runner for SystemRunner {
    fn run(&self, program: &str, args: &[&str]) -> Option<String> {
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let start = Instant::now();
        loop {
            match child.try_wait().ok()? {
                Some(status) if status.success() => {
                    let mut s = String::new();
                    child.stdout.take()?.read_to_string(&mut s).ok()?;
                    return Some(s);
                }
                Some(_) => return None,
                None if start.elapsed() > RUN_TIMEOUT => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                None => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }
}

/// The backend for this OS, or `None` where there is none.
pub fn platform_api() -> Option<Box<dyn NowPlayingApi>> {
    #[cfg(target_os = "macos")]
    return Some(Box::new(crate::mac::MacApi::new(SystemRunner)));
    #[cfg(target_os = "linux")]
    return Some(Box::new(crate::linux::LinuxApi::new(SystemRunner)));
    #[cfg(windows)]
    return Some(Box::new(crate::win::WinApi::new()));
    #[allow(unreachable_code)]
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn captures_stdout_of_a_successful_program() {
        assert_eq!(SystemRunner.run("echo", &["hi"]).as_deref(), Some("hi\n"));
    }

    #[cfg(unix)]
    #[test]
    fn a_failing_or_missing_program_is_none() {
        assert_eq!(SystemRunner.run("false", &[]), None);
        assert_eq!(SystemRunner.run("definitely-not-a-program-xyz", &[]), None);
    }
}
