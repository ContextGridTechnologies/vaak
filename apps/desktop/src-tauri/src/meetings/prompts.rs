//! Discovery offers recording by default. Only explicit Auto can start a countdown. Only opaque references, the provider and the browser reach the UI.
#[cfg(any(windows, test))]
use super::detection::{Observation, ScanTrace};
#[cfg(windows)]
use super::windows_meet;
use super::{MeetBrowser, Phase, Provider, Recorder, Status, RATE};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Ask,
    // Keep legacy "auto" opt-ins limited to Google Meet.
    Auto,
    AutoAll,
    Manual,
}

impl Mode {
    fn automatic(self, provider: Provider) -> bool {
        self == Self::AutoAll || (self == Self::Auto && provider == Provider::Meet)
    }

    pub(super) fn load(path: &std::path::Path) -> std::io::Result<Self> {
        match std::fs::read(path) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or(Self::Manual)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::Ask),
            Err(e) => Err(e),
        }
    }

    pub(super) fn save(self, path: &std::path::Path) -> std::io::Result<()> {
        std::fs::create_dir_all(path.parent().unwrap())?;
        let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        std::fs::write(&tmp, serde_json::to_vec(&self)?)?;
        let result = std::fs::rename(&tmp, path);
        if result.is_err() {
            let _ = std::fs::remove_file(tmp);
        }
        result
    }
}
use std::time::{Duration, Instant};

#[derive(Clone, Serialize)]
pub(super) struct Call {
    id: String,
    #[serde(rename = "offerId")]
    offer_id: String,
    pub(super) browser: Option<MeetBrowser>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) provider: Option<Provider>,
    #[serde(rename = "micOnly")]
    mic_only: bool,
    #[serde(rename = "toolbarSetup")]
    pub(super) toolbar_setup: bool,
    #[serde(rename = "autoRecord")]
    auto_record: bool,
    #[serde(rename = "computerRequest", skip_serializing_if = "Option::is_none")]
    pub(super) computer_request: Option<String>,
}

impl Call {
    fn new(browser: Option<MeetBrowser>, provider: Option<Provider>) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            offer_id: uuid::Uuid::new_v4().to_string(),
            browser,
            provider,
            mic_only: provider.is_none(),
            toolbar_setup: false,
            auto_record: false,
            computer_request: None,
        }
    }
}

struct MicHint {
    call: Call,
    first: Instant,
    last: Instant,
}

impl MicHint {
    fn visible(&self, now: Instant) -> Option<Call> {
        (now.duration_since(self.last) < Duration::from_secs(5)
            && (6..30).contains(&now.duration_since(self.first).as_secs()))
        .then(|| self.call.clone())
    }
}

// The capsule WebView can reload during a call. Remember the user's choice on
// the native offer, never on the recording grant or in persistent user data.
#[derive(Clone, Copy)]
enum Dismissal {
    Skip,
    RemindAt(Instant),
}

struct Candidate {
    dismissal: Option<Dismissal>,
    call: Call,
    key: u64,
    scope: u64,
    window: isize,
    first: Instant,
    last: Instant,
    offered: bool,
    click: Option<(String, Instant, bool)>,
}

// Remember notification choices across A → B → A without keeping a capture reference.
struct RecentOffer {
    dismissal: Option<Dismissal>,
    browser: Option<MeetBrowser>,
    provider: Option<Provider>,
    scope: u64,
    window: isize,
    last: Instant,
    offer_id: String,
}

#[derive(Default)]
pub(super) struct Prompts {
    pub mode: Option<Mode>,
    candidate: Option<Candidate>,
    recent: Vec<RecentOffer>,
    hint: Option<MicHint>,
    #[cfg(any(windows, test))]
    log: PromptLog,
}

#[cfg(any(windows, test))]
#[derive(Default)]
struct PromptLog {
    last_poll: Option<Instant>,
    last_line: Option<(Instant, ScanTrace, &'static str, Option<Mode>)>,
}

#[cfg(any(windows, test))]
impl PromptLog {
    // One line on transitions, long stalls and at most one heartbeat per minute
    // for an unchanged state. Never log HWNDs, call IDs, text, URLs or errors.
    fn sample(
        &mut self,
        now: Instant,
        trace: ScanTrace,
        state: &'static str,
        mode: Option<Mode>,
    ) -> Option<u128> {
        let gap = self
            .last_poll
            .replace(now)
            .map_or(0, |prev| now.saturating_duration_since(prev).as_millis());
        if let Some((last, prior, outcome, setting)) = self.last_line {
            let age = now.saturating_duration_since(last);
            if age < Duration::from_secs(60)
                && trace == prior
                && state == outcome
                && mode == setting
                && (gap < 3000 || age < Duration::from_secs(10))
            {
                return None;
            }
        }
        self.last_line = Some((now, trace, state, mode));
        Some(gap)
    }
}

#[derive(Serialize)]
pub struct CapsuleStatus {
    call: Option<Call>,
    phase: Phase,
    id: Option<String>,
    frames: u64,
    quiet: bool,
    #[serde(rename = "quietMic")]
    quiet_mic: bool,
    #[serde(rename = "systemAudio")]
    system_audio: bool,
}

impl CapsuleStatus {
    pub(super) fn new(status: &Status, call: Option<Call>) -> Self {
        let quiet = matches!(status.phase, Phase::Recording | Phase::Muted)
            && status.tab_level.is_some()
            && status.frames.saturating_sub(status.last_tab_sound) >= 5 * RATE;
        Self {
            call: if status.id.is_none() && status.playing_id.is_none() {
                call
            } else {
                None
            },
            phase: status.phase,
            id: status.id.clone(),
            frames: status.frames,
            quiet,
            quiet_mic: status.phase == Phase::Recording
                && status.frames.saturating_sub(status.last_mic_sound) >= 5 * RATE,
            system_audio: status.system_audio,
        }
    }
}

impl Recorder {
    pub(super) fn prompts(&self) -> std::sync::MutexGuard<'_, Prompts> {
        self.prompts.lock().unwrap_or_else(|err| err.into_inner())
    }
}

pub(super) const STALE: &str =
    "That call is no longer available. Return to the call or reconnect manually.";

impl Prompts {
    #[cfg(any(windows, test))]
    pub(super) fn log_poll(&mut self, trace: ScanTrace, result: &'static str, start: Instant) {
        let now = Instant::now();
        if let Some(gap) = self.log.sample(now, trace, result, self.mode) {
            let first_ms = self
                .candidate
                .as_ref()
                .map_or(0, |c| now.saturating_duration_since(c.first).as_millis());
            log::info!("meeting_detection mode={:?} browser={:?} provider={:?} stage={} tracked={} warmed={} result={} scan_ms={} gap_ms={} since_first_ms={}",
                self.mode, trace.browser, trace.provider, trace.stage, trace.tracked, trace.warmed,
                result, now.saturating_duration_since(start).as_millis(), gap, first_ms);
        }
    }

    #[cfg(any(windows, test))]
    pub(super) fn suggest_logged(
        &mut self,
        signal: Observation,
        mic: Option<MeetBrowser>,
        trace: ScanTrace,
        start: Instant,
    ) -> Option<Call> {
        let observed = match &signal {
            Observation::Active { .. } => "confirmed_once",
            Observation::Ended { .. } => "ended",
            Observation::Other { .. } => "not_call",
            Observation::Lobby => "lobby",
            Observation::Unknown => "unknown",
        };
        let call = self.suggest(signal, mic, Instant::now());
        let result = match call.as_ref() {
            Some(c) if c.mic_only => "mic_only_ignored",
            Some(_) if observed == "unknown" => "offer_grace",
            Some(c) if c.auto_record => "countdown",
            Some(_) => "offer",
            None if observed == "confirmed_once" => {
                match self.candidate.as_ref().and_then(|c| c.dismissal) {
                    Some(Dismissal::Skip) => "skipped",
                    Some(Dismissal::RemindAt(_)) => "reminder_pending",
                    None => observed,
                }
            }
            None => observed,
        };
        self.log_poll(trace, result, start);
        call
    }

    fn enabled(&self) -> bool {
        matches!(self.mode, Some(Mode::Ask | Mode::Auto | Mode::AutoAll))
    }

    pub(super) fn set(&mut self, mode: Mode) {
        if self.mode == Some(mode) {
            return;
        }
        self.mode = Some(mode);
        self.candidate = None;
        self.recent.clear();
        self.hint = None;
    }

    #[cfg(any(windows, test))]
    pub(super) fn previous(&self) -> Option<(isize, u64)> {
        self.candidate
            .as_ref()
            .filter(|c| c.last.elapsed() < Duration::from_secs(6))
            .map(|c| (c.window, c.key))
    }

    // A browser microphone can also be dictation or a device test. Its short-lived
    // suggestion can open setup only. It never enters current() or recheck().
    #[cfg(any(windows, test))]
    pub(super) fn suggest(
        &mut self,
        signal: Observation,
        mic: Option<MeetBrowser>,
        now: Instant,
    ) -> Option<Call> {
        // Keep an existing offer through a transient UI Automation miss. This
        // never extends its lifetime, starts capture or skips the click recheck.
        if matches!(signal, Observation::Unknown) && self.mode == Some(Mode::Ask) {
            if let Some(c) = &self.candidate {
                if now.duration_since(c.last) < Duration::from_secs(6) {
                    return (c.offered && c.dismissal.is_none()).then(|| c.call.clone());
                }
            }
        }
        let uncertain = matches!(signal, Observation::Unknown | Observation::Other { .. });
        let verified = self.observe(signal, now);
        if !uncertain || !self.enabled() {
            self.hint = None;
            return verified;
        }
        let Some(browser) = mic else {
            if self
                .hint
                .as_ref()
                .is_some_and(|hint| now.duration_since(hint.first) < Duration::from_secs(6))
            {
                self.hint = None;
            }
            return None;
        };
        if self.candidate.as_ref().is_some_and(|c| {
            c.call.browser == Some(browser) && now.duration_since(c.last) < Duration::from_secs(90)
        }) {
            return None;
        }
        let hint = self.hint.get_or_insert_with(|| MicHint {
            call: Call::new(Some(browser), None),
            first: now,
            last: now,
        });
        if hint.call.browser != Some(browser)
            || now.duration_since(hint.last) > Duration::from_secs(6)
        {
            hint.call = Call::new(Some(browser), None);
            hint.first = now;
        }
        hint.last = now;
        hint.visible(now)
    }

    #[cfg(any(windows, test))]
    pub(super) fn mic_hint(&self, id: &str, now: Instant) -> Option<Call> {
        let hint = self.hint.as_ref()?;
        if !self.enabled() || hint.call.id != id {
            return None;
        }
        hint.visible(now)
    }

    #[cfg(any(windows, test))]
    pub(super) fn observe(&mut self, signal: Observation, now: Instant) -> Option<Call> {
        if !self.enabled() {
            return None;
        }
        self.recent
            .retain(|c| now.saturating_duration_since(c.last) < Duration::from_secs(600));
        let (browser, provider, key, scope, window) = match signal {
            Observation::Active {
                provider,
                browser,
                key,
                scope,
                window,
            } => (browser, provider, key, scope, window),
            Observation::Ended { browser, key } => {
                self.retire_candidate();
                self.recent
                    .retain(|c| c.scope != key || c.browser != browser);
                return None;
            }
            Observation::Other { .. } | Observation::Lobby => {
                // A subsequent UIA miss must not resurrect the card from the previous call.
                self.retire_candidate();
                return None;
            }
            Observation::Unknown => {
                if self.candidate.as_ref().is_some_and(|c| !c.offered) {
                    self.retire_candidate();
                }
                return None;
            }
        };
        if let Some(c) = self.candidate.as_mut() {
            if c.key == key
                && c.scope == scope
                && c.call.provider == Some(provider)
                && c.call.browser == browser
                && c.window == window
            {
                if !c.offered && now.duration_since(c.last) >= Duration::from_secs(6) {
                    c.first = now;
                }
                c.last = now;
                // Require two matching joined-call readings. Login, device
                // checks, a lobby and microphone activity alone do not qualify.
                c.offered |= now.duration_since(c.first) >= Duration::from_millis(600);
                // Only a fresh positive reading may release a reminder.
                if matches!(c.dismissal, Some(Dismissal::RemindAt(at)) if now >= at) {
                    c.dismissal = None;
                }
                return (c.offered && c.dismissal.is_none()).then(|| c.call.clone());
            }
        }
        // A replaced control invalidates any click and requires two fresh
        // readings. Within the same window and route we may carry a refusal
        // or reminder, never a grant or a second automatic countdown.
        self.retire_candidate();
        let mut call = Call::new(browser, Some(provider));
        call.auto_record = self.mode.is_some_and(|m| m.automatic(provider));
        let mut dismissal = None;
        if let Some(previous) = self.recent.iter().find(|c| {
            c.scope == scope
                && c.provider == Some(provider)
                && c.browser == browser
                && c.window == window
        }) {
            dismissal = previous.dismissal;
            call.offer_id.clone_from(&previous.offer_id);
            call.auto_record = false;
        }
        self.candidate = Some(Candidate {
            dismissal,
            call,
            key,
            scope,
            window,
            first: now,
            last: now,
            offered: false,
            click: None,
        });
        None
    }

    // Preserve Skip/Remind across focus changes, never a click or a stale visible card.
    #[cfg(any(windows, test))]
    fn retire_candidate(&mut self) {
        // A click from the visible card can arrive while a new control is
        // still waiting for its second reading. Preserve that refusal too.
        if let Some(old) = self
            .candidate
            .take()
            .filter(|c| c.offered || c.dismissal.is_some())
        {
            self.recent.retain(|c| c.offer_id != old.call.offer_id);
            if self.recent.len() >= 16 {
                self.recent.remove(0);
            }
            self.recent.push(RecentOffer {
                dismissal: old.dismissal,
                browser: old.call.browser,
                provider: old.call.provider,
                scope: old.scope,
                window: old.window,
                last: old.last,
                offer_id: old.call.offer_id,
            });
        }
    }

    pub(super) fn dismiss(
        &mut self,
        offer_id: &str,
        remind: bool,
        now: Instant,
    ) -> Result<(), String> {
        let choice = if remind {
            Dismissal::RemindAt(now + Duration::from_secs(300))
        } else {
            Dismissal::Skip
        };
        let dismissal = if let Some(c) = self
            .candidate
            .as_mut()
            .filter(|c| c.call.offer_id == offer_id)
        {
            c.click = None;
            c.call.auto_record = false;
            &mut c.dismissal
        } else {
            // A focus change may retire the prompt just before its click arrives.
            &mut self
                .recent
                .iter_mut()
                .find(|c| c.offer_id == offer_id)
                .ok_or(STALE)?
                .dismissal
        };
        if !matches!(dismissal, Some(Dismissal::Skip)) {
            *dismissal = Some(choice);
        }
        Ok(())
    }

    // A request is bound to one verified call and expires during handoff.
    pub(super) fn grant(&mut self, id: &str, automatic: bool) -> Result<String, String> {
        let (call, _, _) = self.current(id)?;
        let candidate = self.candidate.as_mut().ok_or(STALE)?;
        if automatic
            && (!call.auto_record
                || !self
                    .mode
                    .zip(call.provider)
                    .is_some_and(|(m, p)| m.automatic(p))
                || candidate.last.elapsed() > Duration::from_secs(3)
                || candidate.first.elapsed() < Duration::from_secs(10))
        {
            return Err(STALE.into());
        }
        // A failed start must never loop back into another automatic attempt.
        candidate.call.auto_record = false;
        let token = uuid::Uuid::new_v4().to_string();
        self.candidate.as_mut().ok_or(STALE)?.click =
            Some((token.clone(), Instant::now(), automatic));
        Ok(token)
    }

    pub(super) fn consume(&mut self, id: &str, token: &str) -> Result<bool, String> {
        self.current(id)?;
        let click = &mut self.candidate.as_mut().ok_or(STALE)?.click;
        if let Some((_, _, automatic)) =
            click.take_if(|(key, time, _)| key == token && time.elapsed() < Duration::from_secs(6))
        {
            return Ok(automatic);
        }
        Err("That recording request expired. Click Record again.".into())
    }

    pub(super) fn current(&self, id: &str) -> Result<(Call, u64, isize), String> {
        self.candidate
            .as_ref()
            .filter(|c| {
                self.enabled()
                    && c.offered
                    && c.dismissal.is_none()
                    && c.call.id == id
                    && c.last.elapsed() < Duration::from_secs(90)
            })
            .map(|c| (c.call.clone(), c.key, c.window))
            .ok_or_else(|| STALE.to_owned())
    }
}

#[cfg(windows)]
pub(super) async fn recheck(recorder: &Recorder, id: &str) -> Result<(Call, u64), String> {
    let (call, expected, window) = recorder.prompts().current(id)?;
    let scan = tauri::async_runtime::spawn_blocking(move || windows_meet::scan_window(window));
    let result = tokio::time::timeout(Duration::from_secs(4), scan).await;
    if matches!(result, Ok(Ok(Observation::Active { key, browser, provider, .. })) if key == expected && browser == call.browser && Some(provider) == call.provider)
        && recorder.prompts().current(id).is_ok()
    {
        Ok((call, expected))
    } else {
        Err(STALE.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn diagnostic_events_cover_offer_suppression_and_poll_gaps_without_call_details() {
        let now = Instant::now();
        let trace = ScanTrace {
            stage: "controls",
            browser: Some(MeetBrowser::Chrome),
            provider: Some(Provider::Meet),
            ..Default::default()
        };
        let mut p = Prompts::default();
        p.set(Mode::Ask);
        assert!(p.suggest_logged(active(870123), None, trace, now).is_none());
        assert_eq!(p.log.last_line.unwrap().2, "confirmed_once");
        p.candidate.as_mut().unwrap().first = now - Duration::from_secs(1);
        let call = p.suggest_logged(active(870123), None, trace, now).unwrap();
        assert_eq!(p.log.last_line.unwrap().2, "offer");
        p.dismiss(&call.offer_id, false, Instant::now()).unwrap();
        assert!(p.suggest_logged(active(870123), None, trace, now).is_none());
        assert_eq!(p.log.last_line.unwrap().2, "skipped");
        let sample = |p: &mut Prompts, secs| {
            p.log.sample(
                now + Duration::from_secs(secs),
                trace,
                "skipped",
                Some(Mode::Ask),
            )
        };
        assert_eq!(sample(&mut p, 1), None);
        assert_eq!(sample(&mut p, 13), Some(12000));
        for i in 14..73 {
            assert_eq!(sample(&mut p, i), None);
        }
        assert_eq!(sample(&mut p, 73), Some(1000));
    }

    fn active(key: u64) -> Observation {
        Observation::Active {
            provider: Provider::Meet,
            browser: Some(MeetBrowser::Chrome),
            key,
            scope: key,
            window: 1,
        }
    }

    // Simulate a provider recreating its Leave control on a mute toggle.
    fn refreshed(provider: Provider, surface: u64, control: i32) -> Observation {
        super::super::detection::decide(
            provider,
            Some(MeetBrowser::Edge),
            1,
            surface,
            Some(&[control]),
            &["Leave".into(), "Mute".into()],
        )
    }

    #[test]
    fn refreshing_call_controls_cannot_bypass_skip_or_restart_auto() {
        for provider in [Provider::Teams, Provider::Zoom] {
            let mut p = Prompts::default();
            p.set(Mode::AutoAll);
            let now = Instant::now();
            let at = |s| now + Duration::from_secs(s);
            let joined = |n| refreshed(provider, 41, n);
            p.observe(joined(1), now);
            let offer = p.observe(joined(1), at(1)).unwrap();
            assert!(offer.auto_record);
            p.dismiss(&offer.offer_id, false, at(2)).unwrap();
            assert!(p.observe(joined(2), at(3)).is_none());
            assert!(p.observe(joined(2), at(4)).is_none());
            assert!(p.observe(joined(3), at(5)).is_none());
            assert!(p.observe(joined(3), at(310)).is_none());
            assert!(p.current(&offer.id).is_err());
            // Different route in the very same window is independent.
            p.observe(refreshed(provider, 42, 3), at(311));
            let next = p.observe(refreshed(provider, 42, 3), at(312)).unwrap();
            assert_ne!(offer.offer_id, next.offer_id);
            assert!(next.auto_record);
        }
    }

    #[test]
    fn reminder_survives_control_refresh_and_requires_a_fresh_question() {
        for provider in [Provider::Teams, Provider::Zoom] {
            let mut p = Prompts::default();
            p.set(Mode::AutoAll);
            let now = Instant::now();
            let at = |s| now + Duration::from_secs(s);
            let joined = |n| refreshed(provider, 41, n);
            p.observe(joined(1), now);
            let a = p.observe(joined(1), at(1)).unwrap();
            p.dismiss(&a.offer_id, true, at(2)).unwrap();
            p.observe(
                Observation::Other {
                    browser: MeetBrowser::Edge,
                },
                at(3),
            );
            p.observe(joined(2), at(4));
            assert!(p.observe(joined(2), at(5)).is_none());
            assert!(p.observe(joined(2), at(301)).is_none());
            assert!(p.observe(Observation::Unknown, at(302)).is_none());
            let reminder = p.observe(joined(2), at(303)).unwrap();
            assert_eq!(a.offer_id, reminder.offer_id);
            assert_ne!(a.id, reminder.id);
            assert!(!reminder.auto_record);
            assert!(p.grant(&reminder.id, true).is_err());
        }
    }

    #[test]
    fn a_skip_in_flight_survives_another_toolbar_redraw_before_confirmation() {
        for provider in [Provider::Teams, Provider::Zoom] {
            for missed_reading in [false, true] {
                let mut p = Prompts::default();
                p.set(Mode::AutoAll);
                let now = Instant::now();
                let at = |s| now + Duration::from_secs(s);
                let joined = |n| refreshed(provider, 41, n);
                p.observe(joined(1), now);
                let a = p.observe(joined(1), at(1)).unwrap();
                p.observe(joined(2), at(2));
                // The click from the previous renderer arrives between scans.
                p.dismiss(&a.offer_id, false, at(2)).unwrap();
                if missed_reading {
                    p.observe(Observation::Unknown, at(3));
                }
                p.observe(joined(3), at(4));
                assert!(p.observe(joined(3), at(5)).is_none());
            }
        }
    }

    #[test]
    fn control_replacement_invalidates_the_click_and_rejoin_resets_the_choice() {
        for provider in [Provider::Teams, Provider::Zoom] {
            let mut p = Prompts::default();
            p.set(Mode::AutoAll);
            let now = Instant::now();
            let at = |s| now + Duration::from_secs(s);
            let joined = |n| refreshed(provider, 41, n);
            p.observe(joined(1), now);
            let a = p.observe(joined(1), at(1)).unwrap();
            let token = p.grant(&a.id, false).unwrap();
            p.observe(joined(2), at(2));
            let b = p.observe(joined(2), at(3)).unwrap();
            assert_ne!(a.id, b.id);
            assert!(p.consume(&a.id, &token).is_err());
            assert!(p.consume(&b.id, &token).is_err());
            assert!(!b.auto_record);
            p.dismiss(&b.offer_id, false, at(4)).unwrap();
            let ended = super::super::detection::decide(
                provider,
                Some(MeetBrowser::Edge),
                1,
                41,
                None,
                &["Rejoin".into()],
            );
            p.observe(ended, at(5));
            p.observe(joined(3), at(6));
            let c = p.observe(joined(3), at(7)).unwrap();
            assert_ne!(b.offer_id, c.offer_id);
            assert!(c.auto_record);
        }
    }

    #[test]
    fn skip_blocks_reload_grants_and_old_clicks_until_a_new_call() {
        for mode in [Mode::Ask, Mode::Auto, Mode::AutoAll] {
            let mut p = Prompts::default();
            p.set(mode);
            let now = Instant::now();
            p.observe(active(7), now - Duration::from_secs(12));
            p.observe(active(7), now - Duration::from_secs(10)).unwrap();
            let a = p.observe(active(7), now).unwrap();
            assert!(p.dismiss(&a.id, false, now).is_err());
            let token = p.grant(&a.id, false).unwrap();
            p.dismiss(&a.offer_id, false, now).unwrap();
            assert!(p.suggest(Observation::Unknown, None, now).is_none());
            assert!(p.observe(active(7), now).is_none());
            assert!(p.grant(&a.id, true).is_err());
            assert!(p.consume(&a.id, &token).is_err());
            p.observe(
                Observation::Ended {
                    browser: a.browser,
                    key: 7,
                },
                now,
            );
            assert!(p.dismiss(&a.offer_id, false, now).is_err());
            p.observe(active(7), now);
            let fresh = p.observe(active(7), now + Duration::from_secs(1)).unwrap();
            assert_ne!(a.offer_id, fresh.offer_id);
            assert_eq!(fresh.auto_record, mode != Mode::Ask);
        }
    }

    #[test]
    fn reminder_across_focus_and_capsule_reload_never_auto_starts() {
        let mut p = Prompts::default();
        p.set(Mode::AutoAll);
        let start = Instant::now() - Duration::from_secs(305);
        let at = |s| start + Duration::from_secs(s);
        p.observe(active(1), at(0));
        let a = p.observe(active(1), at(1)).unwrap();
        p.observe(active(2), at(2));
        p.dismiss(&a.offer_id, true, at(3)).unwrap();
        assert!(p.observe(active(2), at(4)).unwrap().auto_record);
        assert!(p.observe(active(1), at(290)).is_none());
        assert!(p.observe(active(1), at(291)).is_none());
        assert!(p.observe(active(1), at(302)).is_none());
        assert!(p.suggest(Observation::Unknown, None, at(303)).is_none());
        let returned = p.observe(active(1), at(303)).unwrap();
        assert_eq!(returned.offer_id, a.offer_id);
        assert_ne!(returned.id, a.id);
        assert!(!returned.auto_record);
        assert!(p.grant(&returned.id, true).is_err());
        assert!(p.grant(&returned.id, false).is_ok());
    }

    #[test]
    fn a_late_reminder_cannot_weaken_skip_or_follow_a_different_offer() {
        let mut p = Prompts::default();
        p.set(Mode::Ask);
        let now = Instant::now();
        p.observe(active(7), now);
        let a = p.observe(active(7), now + Duration::from_secs(1)).unwrap();
        p.dismiss(&a.offer_id, false, now).unwrap();
        p.dismiss(&a.offer_id, true, now).unwrap();
        assert!(p
            .observe(active(7), now + Duration::from_secs(301))
            .is_none());
        p.observe(active(8), now + Duration::from_secs(302));
        assert!(p
            .observe(active(8), now + Duration::from_secs(303))
            .is_some());
        assert!(p
            .observe(active(7), now + Duration::from_secs(304))
            .is_none());
        assert!(p
            .observe(active(7), now + Duration::from_secs(305))
            .is_none());
    }

    #[test]
    fn mode_defaults_to_ask_persists_and_never_infers_auto_from_invalid_data() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let path = dir.join("mode");
        assert_eq!(Mode::load(&path).unwrap(), Mode::Ask);
        for mode in [Mode::Auto, Mode::AutoAll, Mode::Manual, Mode::Ask] {
            mode.save(&path).unwrap();
            assert_eq!(Mode::load(&path).unwrap(), mode);
        }
        std::fs::write(&path, b"broken").unwrap();
        assert_eq!(Mode::load(&path).unwrap(), Mode::Manual);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn automatic_request_needs_opt_in_time_freshness_and_is_single_use() {
        let mut p = Prompts::default();
        let now = Instant::now();
        p.set(Mode::Ask);
        p.observe(active(1), now - Duration::from_secs(2));
        let ask = p.observe(active(1), now).unwrap();
        assert!(!ask.auto_record);
        assert!(p.grant(&ask.id, true).is_err());
        p.set(Mode::Auto);
        p.observe(active(1), now - Duration::from_secs(2));
        let call = p.observe(active(1), now).unwrap();
        assert!(call.auto_record);
        assert!(p.grant(&call.id, true).is_err());
        let current = p.candidate.as_mut().unwrap();
        current.first -= Duration::from_secs(12);
        current.last -= Duration::from_secs(4);
        assert!(p.grant(&call.id, true).is_err());
        assert!(p.suggest(Observation::Unknown, None, now).is_none());
        p.observe(active(1), now);
        let ticket = p.grant(&call.id, true).unwrap();
        assert!(p.grant(&call.id, true).is_err());
        assert!(p.consume(&call.id, &ticket).unwrap());
        assert!(p.consume(&call.id, &ticket).is_err());
        let ticket = p.grant(&call.id, false).unwrap();
        p.set(Mode::Manual);
        assert!(p.consume(&call.id, &ticket).is_err());
        assert!(p.observe(active(1), now).is_none());
    }

    #[test]
    fn new_clients_need_a_fresh_opt_in_and_cannot_borrow_a_meet_grant() {
        for provider in [Provider::Teams, Provider::Zoom] {
            for browser in [None, Some(MeetBrowser::Chrome), Some(MeetBrowser::Edge)] {
                let joined = || Observation::Active {
                    provider,
                    browser,
                    window: 1,
                    key: 7,
                    scope: 7,
                };
                let mut p = Prompts::default();
                let now = Instant::now();
                let start = now - Duration::from_secs(12);
                p.set(serde_json::from_str(r#""auto""#).unwrap());
                p.observe(active(7), start);
                let meet = p
                    .observe(active(7), start + Duration::from_secs(1))
                    .unwrap();
                let ticket = p.grant(&meet.id, false).unwrap();
                assert!(p
                    .observe(joined(), start + Duration::from_secs(2))
                    .is_none());
                let ask = p.observe(joined(), start + Duration::from_secs(3)).unwrap();
                assert_ne!(ask.offer_id, meet.offer_id);
                assert!(!ask.auto_record);
                assert!(p.consume(&meet.id, &ticket).is_err());
                assert!(p.grant(&ask.id, true).is_err());
                let ticket = p.grant(&ask.id, false).unwrap();
                assert!(!p.consume(&ask.id, &ticket).unwrap());
                p.set(Mode::AutoAll);
                p.observe(joined(), start);
                p.observe(joined(), start + Duration::from_secs(1));
                let auto = p.observe(joined(), now).unwrap();
                assert!(auto.auto_record);
                let ticket = p.grant(&auto.id, true).unwrap();
                assert!(p.consume(&auto.id, &ticket).unwrap());
                p.set(Mode::Manual);
                assert!(p.observe(joined(), now).is_none());
            }
        }
    }

    #[test]
    fn confirmed_join_can_offer_within_two_seconds() {
        let mut p = Prompts::default();
        p.set(Mode::Ask);
        let now = Instant::now();
        assert!(p.suggest(active(7), None, now).is_none());
        assert!(p
            .suggest(active(8), None, now + Duration::from_millis(250))
            .is_none());
        assert!(p
            .suggest(active(8), None, now + Duration::from_millis(350))
            .is_none());
        let offer = p.suggest(active(8), None, now + Duration::from_millis(1100));
        let offer = offer.expect("Two consistent samples should be enough");
        assert!(p.grant("unverified", false).is_err());
        let first = p.grant(&offer.id, false).unwrap();
        let next = p.grant(&offer.id, false).unwrap();
        assert!(p.consume(&offer.id, &first).is_err());
        assert!(!p.consume(&offer.id, &next).unwrap());
        assert!(p.consume(&offer.id, &next).is_err());
        let expired = p.grant(&offer.id, false).unwrap();
        p.candidate.as_mut().unwrap().click.as_mut().unwrap().1 -= Duration::from_secs(7);
        assert!(p.consume(&offer.id, &expired).is_err());
        p.set(Mode::Manual);
        assert!(p.grant(&offer.id, false).is_err());
    }

    #[test]
    fn prompt_needs_opt_in_and_a_stable_call_and_expires_on_leave() {
        let mut p = Prompts::default();
        let start = Instant::now() - Duration::from_secs(15);
        let t = |s| start + Duration::from_secs(s);
        assert!(p.observe(active(7), t(0)).is_none());
        p.set(Mode::Ask);
        assert!(p.observe(active(7), t(1)).is_none());
        let first = p.observe(active(7), t(3)).unwrap();
        assert_eq!(p.observe(active(7), t(7)).unwrap().id, first.id);
        assert!(p.current(&first.id).is_ok());
        assert!(p.observe(Observation::Unknown, t(8)).is_none());
        assert_eq!(p.observe(active(7), t(9)).unwrap().id, first.id);
        p.observe(
            Observation::Ended {
                browser: Some(MeetBrowser::Chrome),
                key: 7,
            },
            t(10),
        );
        assert!(p.current(&first.id).is_err());
        assert!(p.observe(active(7), t(11)).is_none());
        assert!(p.observe(active(8), t(13)).is_none());
        p.set(Mode::Manual);
        assert!(p.observe(active(8), t(15)).is_none());
    }

    #[test]
    fn replacement_call_and_opt_out_invalidate_open_setup() {
        let mut p = Prompts::default();
        p.set(Mode::Ask);
        let now = Instant::now();
        let ago = |s| now - Duration::from_secs(s);
        p.suggest(active(7), None, ago(11));
        let first = p.suggest(active(7), None, ago(6)).unwrap();
        assert!(p.suggest(active(8), None, ago(5)).is_none());
        assert!(p.current(&first.id).is_err());
        let second = p.suggest(active(8), None, now).unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(p.previous(), Some((1, 8)));
        assert!(p.current(&second.id).is_ok());
        p.set(Mode::Manual);
        assert!(p.previous().is_none());
        assert!(p.current(&second.id).is_err());
    }

    #[test]
    fn switching_calls_preserves_only_the_offer_until_leave_or_opt_out() {
        let mut p = Prompts::default();
        p.set(Mode::Ask);
        let now = Instant::now() - Duration::from_secs(48);
        let at = |s| now + Duration::from_secs(s);
        let visit = |p: &mut Prompts, key, s| {
            assert!(p.observe(active(key), at(s)).is_none());
            p.observe(active(key), at(s + 5)).unwrap()
        };
        let a = visit(&mut p, 7, 0);
        let b = visit(&mut p, 8, 6);
        assert_ne!(a.offer_id, b.offer_id);
        let again = visit(&mut p, 7, 12);
        assert_eq!(a.offer_id, again.offer_id);
        assert_ne!(a.id, again.id);
        assert!(p.current(&a.id).is_err());
        assert!(p.current(&a.offer_id).is_err());
        assert!(p.current(&again.id).is_ok());
        p.observe(
            Observation::Ended {
                browser: Some(MeetBrowser::Chrome),
                key: 8,
            },
            at(18),
        );
        assert_ne!(b.offer_id, visit(&mut p, 8, 19).offer_id);
        p.set(Mode::Manual);
        p.set(Mode::Ask);
        assert_ne!(a.offer_id, visit(&mut p, 7, 30).offer_id);
    }

    #[test]
    fn mic_activity_only_suggests_setup_for_one_short_interval() {
        let mut p = Prompts::default();
        let start = Instant::now();
        let tick = |p: &mut Prompts, secs, mic| {
            p.suggest(Observation::Unknown, mic, start + Duration::from_secs(secs))
        };
        let chrome = Some(MeetBrowser::Chrome);
        assert!(tick(&mut p, 0, chrome).is_none());
        p.set(Mode::Ask);
        for s in [1, 3, 5] {
            assert!(tick(&mut p, s, chrome).is_none());
        }
        assert!(tick(&mut p, 6, None).is_none());
        for s in [7, 9, 11] {
            assert!(tick(&mut p, s, chrome).is_none());
        }
        let first = tick(&mut p, 13, chrome).unwrap();
        assert!(first.mic_only);
        assert!(p.current(&first.id).is_err());
        assert!(p
            .mic_hint(&first.id, start + Duration::from_secs(14))
            .is_some());
        for s in (15..37).step_by(2) {
            assert_eq!(tick(&mut p, s, chrome).unwrap().id, first.id);
        }
        assert!(tick(&mut p, 37, chrome).is_none());
        assert!(p
            .mic_hint(&first.id, start + Duration::from_secs(37))
            .is_none());
        assert!(tick(&mut p, 39, Some(MeetBrowser::Edge)).is_none());
        p.set(Mode::Manual);
        assert!(tick(&mut p, 45, chrome).is_none());
    }

    #[test]
    fn a_lobby_or_other_tab_cannot_revive_the_previous_offer_on_a_missed_check() {
        for signal in [
            Observation::Lobby,
            Observation::Other {
                browser: MeetBrowser::Edge,
            },
        ] {
            let mut p = Prompts::default();
            p.set(Mode::Ask);
            let now = Instant::now();
            let ago = |s| now - Duration::from_secs(s);
            let teams = || Observation::Active {
                provider: Provider::Teams,
                browser: Some(MeetBrowser::Edge),
                key: 2,
                scope: 2,
                window: 7,
            };
            p.suggest(teams(), None, ago(6));
            let call = p.suggest(teams(), None, ago(5)).unwrap();
            let token = p.grant(&call.id, false).unwrap();
            assert!(p.suggest(signal, None, ago(4)).is_none());
            assert!(p.suggest(Observation::Unknown, None, ago(3)).is_none());
            assert!(p.consume(&call.id, &token).is_err());
            assert!(p.suggest(teams(), None, ago(1)).is_none());
            let again = p.suggest(teams(), None, now).unwrap();
            assert_eq!(call.offer_id, again.offer_id);
            assert_ne!(call.id, again.id);
        }
    }

    #[test]
    fn missed_checks_have_a_bounded_grace_period_for_prompts_only() {
        let mut p = Prompts::default();
        p.set(Mode::Ask);
        let start = Instant::now();
        let mut tick = |s, signal| p.suggest(signal, None, start + Duration::from_secs(s));
        assert!(tick(0, active(2)).is_none());
        assert!(tick(2, Observation::Unknown).is_none());
        assert!(tick(4, active(2)).is_some());
        let call = tick(6, active(2)).unwrap();
        assert_eq!(tick(10, Observation::Unknown).unwrap().id, call.id);
        assert!(tick(12, Observation::Unknown).is_none());
        assert_eq!(tick(14, active(2)).unwrap().id, call.id);
        assert!(tick(
            15,
            Observation::Ended {
                browser: Some(MeetBrowser::Chrome),
                key: 2
            }
        )
        .is_none());
        assert!(tick(16, Observation::Unknown).is_none());
        assert!(p.current(&call.id).is_err());
    }

    #[test]
    fn lobby_suppresses_mic_hint_and_verified_muted_meet_still_works() {
        let mut p = Prompts::default();
        p.set(Mode::Ask);
        let start = Instant::now();
        let t = |s| start + Duration::from_secs(s);
        for s in 0..10 {
            assert!(p
                .suggest(Observation::Lobby, Some(MeetBrowser::Chrome), t(s))
                .is_none());
        }
        assert!(p.suggest(active(7), None, t(10)).is_none());
        assert_eq!(p.previous(), Some((1, 7)));
        let call = p.suggest(active(7), None, t(12)).unwrap();
        assert_eq!(p.suggest(active(7), None, t(16)).unwrap().id, call.id);
        assert!(!call.mic_only);
        assert!(p.current(&call.id).is_ok());
        for s in [22, 24, 26, 28] {
            assert!(p
                .suggest(Observation::Unknown, Some(MeetBrowser::Chrome), t(s))
                .is_none());
        }
    }

    #[test]
    fn quiet_mic_is_independent_of_computer_sound_and_ignores_intentional_mute() {
        let mut status = Status {
            phase: Phase::Recording,
            frames: 5 * RATE,
            tab_level: Some(0.4),
            last_tab_sound: 5 * RATE,
            ..Default::default()
        };
        status.observe_mic(0.0006, 5 * RATE);
        let live = CapsuleStatus::new(&status, None);
        assert!(live.quiet_mic && !live.quiet);
        assert!(status.missing_mic());
        status.phase = Phase::Muted;
        assert!(!CapsuleStatus::new(&status, None).quiet_mic);
        status.phase = Phase::Paused;
        assert!(!CapsuleStatus::new(&status, None).quiet_mic);
        status.phase = Phase::Recording;
        status.observe_mic(0.02, 160);
        assert!(!status.missing_mic());
        assert!(!CapsuleStatus::new(&status, None).quiet_mic);
        status.frames += 6 * RATE;
        assert!(CapsuleStatus::new(&status, None).quiet_mic);
        assert!(!status.missing_mic());
    }

    #[test]
    fn capsule_does_not_consume_meter_values_or_restart_a_recording() {
        let mut s = Status {
            phase: Phase::Muted,
            id: Some("current".into()),
            frames: 6 * RATE,
            tab_level: Some(0.1),
            ..Default::default()
        };
        assert!(CapsuleStatus::new(&s, None).quiet);
        s.last_tab_sound = s.frames;
        assert!(!CapsuleStatus::new(&s, None).quiet);
        assert_eq!(s.tab_level, Some(0.1));
    }
}
