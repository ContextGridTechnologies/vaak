//! Verify the foreground call before starting and keep its window under observation.
//! UI Automation runs off the audio thread. A stale or hung observer cannot approve new audio.
use super::{
    windows_meet::{self, Observation},
    MeetBrowser, Native, Recorder, Track,
};
use std::{
    collections::VecDeque,
    sync::mpsc::{self, Receiver, RecvTimeoutError, TryRecvError},
    thread,
    time::{Duration, Instant},
};

const CHECK_INTERVAL: Duration = Duration::from_millis(550);
const LIMIT: Duration = Duration::from_secs(4);
pub(super) const WRONG_CALL: &str = "Could not confirm this Google Meet call. Share the active call tab in Chrome or Edge and keep it selected. No recording was made.";
const ENDED: &str = "Recording stopped because the Meet call ended or its tab changed.";
const LOST: &str = "Recording stopped because Vaak could no longer verify the Meet call. Keep the call selected in a visible browser window.";

type Check = Result<Instant, &'static str>;

pub(super) struct CallWatch {
    checks: Receiver<Check>,
    verified: Instant,
    pending: VecDeque<(Instant, Vec<u8>)>,
}

fn initial(
    observation: Observation,
    browser: MeetBrowser,
    expected: Option<u64>,
) -> Option<(isize, u64)> {
    match observation {
        Observation::Active {
            provider: super::Provider::Meet,
            browser: Some(seen),
            key,
            window,
            ..
        } if seen == browser && expected.is_none_or(|e| e == key) => Some((window, key)),
        _ => None,
    }
}

fn confirm(observation: Observation, browser: MeetBrowser, key: u64, at: Instant) -> Check {
    match observation {
        Observation::Active {
            provider: super::Provider::Meet,
            browser: Some(seen),
            key: current,
            ..
        } if seen == browser && current == key => Ok(at),
        Observation::Unknown => Err(LOST),
        Observation::Other { browser: seen } if seen != browser => Err(LOST),
        _ => Err(ENDED),
    }
}

impl CallWatch {
    pub(super) fn start(
        recorder: &Recorder,
        browser: MeetBrowser,
        expected: Option<u64>,
    ) -> Native<Option<Self>> {
        // Allow a full verification window of updates while a slow device prepares.
        let (tx, checks) =
            mpsc::sync_channel(1 + (LIMIT.as_millis() / CHECK_INTERVAL.as_millis()) as usize);
        thread::Builder::new()
            .name("meet-window".into())
            .spawn(move || {
                // Chrome may need a moment to expose its accessibility tree. Never
                // retry a different foreground window or a positively wrong page.
                let foreground =
                    || unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
                let selected = foreground();
                let mut observed = windows_meet::scan();
                for _ in 0..4 {
                    if !matches!(observed, Observation::Unknown) || foreground() != selected {
                        break;
                    }
                    thread::sleep(Duration::from_millis(160));
                    if foreground() != selected {
                        break;
                    }
                    observed = windows_meet::scan();
                }
                let Some((window, key)) = initial(observed, browser, expected)
                    .filter(|(w, _)| *w == selected.0 && foreground() == selected)
                else {
                    let _ = tx.send(Err(WRONG_CALL));
                    return;
                };
                loop {
                    let at = Instant::now();
                    let result = confirm(windows_meet::scan_window(window), browser, key, at);
                    if tx.send(result).is_err() || result.is_err() {
                        break;
                    }
                    thread::sleep(CHECK_INTERVAL);
                }
            })?;
        let start = Instant::now();
        while start.elapsed() < LIMIT {
            if !recorder.lock().permit_start()? {
                return Ok(None);
            }
            match checks.recv_timeout(Duration::from_millis(80)) {
                Ok(Ok(verified)) if verified.elapsed() < LIMIT => {
                    return Ok(Some(Self {
                        checks,
                        verified,
                        pending: VecDeque::new(),
                    }));
                }
                Err(RecvTimeoutError::Timeout) => continue,
                _ => break,
            }
        }
        Err(WRONG_CALL.into())
    }

    // Do not write the last, unverified interval when navigation or hang-up is observed.
    pub(super) fn queue(&mut self, pcm: Vec<u8>) -> Native<()> {
        if self.pending.len() >= 100 {
            return Err(LOST.into());
        }
        self.pending.push_back((Instant::now(), pcm));
        Ok(())
    }

    pub(super) fn check(
        &mut self,
        track: &mut Track,
        finishing: bool,
    ) -> Native<Option<&'static str>> {
        loop {
            if self.verified.elapsed() > LIMIT {
                return Ok(Some(LOST));
            }
            if finishing && self.pending.is_empty() {
                return Ok(None);
            }
            let update = if finishing {
                self.checks
                    .recv_timeout(LIMIT.saturating_sub(self.verified.elapsed()))
                    .unwrap_or(Err(LOST))
            } else {
                match self.checks.try_recv() {
                    Ok(check) => check,
                    Err(TryRecvError::Empty) => return Ok(None),
                    Err(TryRecvError::Disconnected) => Err(LOST),
                }
            };
            match update {
                Ok(at) if at.elapsed() <= LIMIT => self.verified = at,
                Ok(_) => return Ok(Some(LOST)),
                Err(reason) => return Ok(Some(reason)),
            }
            while self
                .pending
                .front()
                .is_some_and(|(at, _)| *at <= self.verified)
            {
                if let Some((_, pcm)) = self.pending.pop_front() {
                    track.push(&pcm)?;
                }
            }
            // Drain every queued result. A success may already be followed by a hang-up.
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use MeetBrowser::{Chrome, Edge};

    fn active(key: u64) -> Observation {
        Observation::Active {
            provider: super::super::Provider::Meet,
            browser: Some(Chrome),
            key,
            scope: key,
            window: 7,
        }
    }

    #[test]
    fn selected_call_browser_and_session_must_match() {
        assert_eq!(initial(active(1), Chrome, None), Some((7, 1)));
        for provider in [super::super::Provider::Teams, super::super::Provider::Zoom] {
            let other = || Observation::Active {
                provider,
                browser: Some(Chrome),
                key: 1,
                scope: 1,
                window: 7,
            };
            assert_eq!(initial(other(), Chrome, None), None);
            assert!(confirm(other(), Chrome, 1, Instant::now()).is_err());
        }
        assert_eq!(initial(active(1), Edge, None), None);
        assert_eq!(initial(active(1), Chrome, Some(2)), None);
        assert_eq!(initial(Observation::Unknown, Chrome, None), None);
        assert_eq!(
            initial(Observation::Other { browser: Chrome }, Chrome, None),
            None
        );
        let now = Instant::now();
        assert_eq!(confirm(active(1), Chrome, 1, now), Ok(now));
        for signal in [
            active(2),
            Observation::Ended {
                browser: Some(Chrome),
                key: 1,
            },
            Observation::Other { browser: Chrome },
            Observation::Unknown,
        ] {
            assert!(confirm(signal, Chrome, 1, now).is_err());
        }
    }

    #[test]
    fn a_queued_success_cannot_hide_a_hang_up_during_device_setup() {
        let id = uuid::Uuid::new_v4().to_string();
        let root = std::env::temp_dir().join(&id);
        let mut track = Track::new(&root, &id, "Slow device").unwrap();
        let (tx, checks) = mpsc::sync_channel(2);
        let mut watch = CallWatch {
            checks,
            verified: Instant::now(),
            pending: VecDeque::new(),
        };
        tx.send(Ok(Instant::now())).unwrap();
        tx.send(Err(ENDED)).unwrap();
        assert_eq!(watch.check(&mut track, false).unwrap(), Some(ENDED));
        assert_eq!(track.frames, 0);
        assert!(track.finish(true).is_err());
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn audio_after_the_last_confirmed_check_never_reaches_the_file() {
        let id = uuid::Uuid::new_v4().to_string();
        let root = std::env::temp_dir().join(&id);
        let mut track = Track::new(&root, &id, "Boundary check").unwrap();
        let (tx, checks) = mpsc::sync_channel(1);
        let mut watch = CallWatch {
            checks,
            verified: Instant::now(),
            pending: VecDeque::new(),
        };
        watch.queue(vec![9, 0]).unwrap();
        tx.send(Ok(Instant::now())).unwrap();
        watch.check(&mut track, false).unwrap();
        watch.queue(vec![99, 0]).unwrap();
        tx.send(Err(ENDED)).unwrap();
        assert_eq!(watch.check(&mut track, false).unwrap(), Some(ENDED));
        assert_eq!(track.frames, 1);
        track.finish(false).unwrap();
        let (path, _) = super::super::library::saved(&root, &id).unwrap();
        assert_eq!(&std::fs::read(path).unwrap()[44..], &[9, 0]);
        super::super::library::delete(&root, &id).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
