//! Local meeting recording. The native owner outlives the requesting webview.
#[cfg(windows)]
mod call_watch;
#[cfg(any(windows, test))]
mod computer_audio;
#[cfg(any(windows, test))]
mod detection;
#[cfg(windows)]
mod extension;
mod library;
mod meet_tab;
#[cfg(windows)]
mod mic_activity;
mod prompts;
pub(crate) mod speakers;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod windows_audio;
#[cfg(windows)]
mod windows_meet;

use library::{Recording, Track};
use meet_tab::{Output, Tab};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Condvar, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::oneshot;
use uuid::Uuid;

type Native<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;
const RATE: u64 = 16_000;
const MAX_FRAMES: u64 = 2 * 3600 * RATE;
const ACTIVE: &str = "vaak://meeting-active";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    id: String,
    name: String,
    is_default: bool,
    is_communications: bool,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum MeetBrowser {
    Chrome,
    Edge,
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Provider {
    Meet,
    Teams,
    Zoom,
}

fn recording_title(title: String, provider: Option<Provider>) -> String {
    if !title.trim().is_empty() {
        return title;
    }
    let name = match provider {
        Some(Provider::Meet) => "Google Meet",
        Some(Provider::Teams) => "Microsoft Teams",
        Some(Provider::Zoom) => "Zoom",
        None => "Meeting",
    };
    format!(
        "{name} {}",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
    )
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    #[default]
    Idle,
    Starting,
    Recording,
    Paused,
    Muted,
    Stopping,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    phase: Phase,
    id: Option<String>,
    frames: u64,
    level: f32,
    tab_level: Option<f32>,
    tab_gap_frames: u64,
    system_audio: bool,
    provider: Option<Provider>,
    #[serde(skip)]
    heard_tab: bool,
    #[serde(skip)]
    heard_mic: bool,
    #[serde(skip)]
    mic_frames: u64,
    #[serde(skip)]
    last_mic_sound: u64,
    #[serde(skip)]
    last_tab_sound: u64,
    error: Option<String>,
    playing_id: Option<String>,
    playback_frames: u64,
}

impl Status {
    fn observe_mic(&mut self, peak: f32, frames: u64) {
        if self.phase == Phase::Recording {
            self.mic_frames += frames;
            self.heard_mic |= peak > 0.001;
        }
        if self.phase != Phase::Recording || peak > 0.001 {
            self.last_mic_sound = self.frames;
        }
    }

    fn missing_mic(&self) -> bool {
        self.mic_frames >= 5 * RATE && !self.heard_mic
    }

    fn stop_playback(&mut self) -> Result<(), String> {
        if self.playing_id.is_some() {
            #[cfg(windows)]
            windows_audio::stop().map_err(|e| e.to_string())?;
            self.playing_id = None;
            self.playback_frames = 0;
        }
        Ok(())
    }

    fn poll(&mut self) -> Self {
        let snapshot = self.clone();
        if self.phase == Phase::Idle {
            self.error = None;
        }
        self.level = 0.;
        self.tab_level = self.tab_level.map(|_| 0.);
        snapshot
    }

    fn missing_remote(&self) -> bool {
        self.tab_level.is_some() && !self.heard_tab
    }

    #[cfg(any(windows, test))]
    fn tab_save_notice(&self) -> &'static str {
        if !self.heard_tab {
            "quiet"
        } else if self.tab_gap_frames > 0 {
            "gaps"
        } else {
            "saved"
        }
    }

    fn tab_warning(&self) -> Option<String> {
        if self.frames > 0 && self.tab_gap_frames > 0 && self.heard_tab {
            return Some(
                "Recording saved, but some tab audio is missing. Check both voices in Meetings."
                    .into(),
            );
        }
        (self.missing_remote() && self.frames > 0)
            .then(|| if self.system_audio {
                "Recording saved, but no computer sound was detected. Check that your call uses the Windows default output.".into()
            } else {
                "Recording saved, but no sound was detected from the shared tab. Check the audio before relying on it.".into()
            })
    }
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Pause,
    Resume,
    Mute,
    Unmute,
    Stop,
}

#[derive(Default)]
struct Owner {
    status: Status,
    hotkey: bool,
    suppressed: bool,
    acknowledged: Option<bool>,
    heartbeat: Option<Instant>,
    pending: Option<(Action, oneshot::Sender<Result<Status, String>>)>,
}

impl Owner {
    fn permit_start(&self) -> Native<bool> {
        if self.status.phase == Phase::Stopping {
            return Ok(false);
        }
        if !matches!(
            self.status.phase,
            Phase::Starting | Phase::Paused | Phase::Muted
        ) || self.acknowledged != Some(true)
            || !self
                .heartbeat
                .is_some_and(|t| t.elapsed() <= Duration::from_secs(12))
        {
            return Err("Recording controls or microphone reservation unavailable.".into());
        }
        Ok(true)
    }
}

#[derive(Default)]
pub struct Recorder {
    state: Mutex<Owner>,
    #[cfg(windows)]
    bridge: extension::Bridge,
    prompts: Mutex<prompts::Prompts>,
    #[cfg(windows)]
    discovery: std::sync::Arc<tokio::sync::Mutex<()>>,
    wake: Condvar,
    files: Mutex<()>,
    transcription: tokio::sync::Mutex<()>,
}

impl Recorder {
    fn lock(&self) -> MutexGuard<'_, Owner> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    // Keep a held shortcut suppressed through mode changes until key-up.
    pub fn hotkey(&self, down: bool) -> bool {
        let mut state = self.lock();
        let allow = state.status.id.is_none() && !state.suppressed;
        state.suppressed = down && !allow;
        state.hotkey = down && allow;
        allow
    }

    fn reserve(&self, id: &str, consent: bool) -> Result<Status, String> {
        if !consent {
            return Err("Confirm everyone's consent before recording.".into());
        }
        let _files = self
            .files
            .try_lock()
            .map_err(|_| "Meeting library is busy.")?;
        let mut owner = self.lock();
        if owner.hotkey || owner.suppressed || owner.status.id.is_some() {
            return Err("Finish the active recording or voice shortcut first.".into());
        }
        owner.status.stop_playback()?;
        owner.status = Status {
            phase: Phase::Starting,
            id: Some(id.into()),
            ..Default::default()
        };
        owner.heartbeat = Some(Instant::now());
        owner.acknowledged = None;
        Ok(owner.status.clone())
    }

    fn acknowledge(&self, id: &str, ready: bool) -> Result<(), String> {
        let mut owner = self.lock();
        if owner.status.id.as_deref() != Some(id)
            || owner.status.phase != Phase::Starting
            || owner.acknowledged.is_some()
        {
            return Err("This microphone reservation has expired.".into());
        }
        owner.acknowledged = Some(ready);
        self.wake.notify_all();
        Ok(())
    }

    fn wait_for_capsule(&self) -> Native<()> {
        let (owner, _) = self
            .wake
            .wait_timeout_while(self.lock(), Duration::from_secs(4), |s| {
                s.status.phase == Phase::Starting && s.acknowledged.is_none()
            })
            .map_err(|_| "Microphone reservation failed.")?;
        if owner.status.phase != Phase::Starting {
            return Err("Recording cancelled.".into());
        }
        match owner.acknowledged {
            Some(true) => Ok(()),
            Some(false) => Err("Finish the active voice session or pending approval first.".into()),
            None => Err("Voice capsule did not confirm microphone release. Try again.".into()),
        }
    }

    fn stop(&self, id: Option<&str>) -> Result<Status, String> {
        let mut owner = self.lock();
        if id.is_some() && owner.status.id.as_deref() != id {
            return Err("This meeting is no longer active.".into());
        }
        owner.status.stop_playback()?;
        if owner.status.id.is_some() {
            owner.status.phase = Phase::Stopping;
            owner.status.level = 0.;
            self.wake.notify_all();
        }
        Ok(owner.status.clone())
    }

    pub fn shutdown(&self, wait: bool) {
        if let Err(error) = self.stop(None) {
            log::warn!("Could not close meeting playback: {error}");
        }
        if wait {
            let _ = self
                .wake
                .wait_timeout_while(self.lock(), Duration::from_secs(4), |s| {
                    s.status.id.is_some()
                });
        }
    }

    fn release(&self, app: &AppHandle, error: Option<String>) {
        // Keep the reservation until release is dispatched, before another start is allowed.
        let _ = app.emit(ACTIVE, false);
        let mut owner = self.lock();
        owner.status = Status {
            error: error
                .or_else(|| owner.status.error.take())
                .or_else(|| owner.status.tab_warning()),
            ..Default::default()
        };
        owner.pending = None;
        owner.heartbeat = None;
        self.wake.notify_all();
    }
}

trait Input {
    fn prepare(&mut self) -> Native<()> {
        Ok(())
    }
    fn enable(&mut self, enabled: bool) -> Native<()>;
    fn packet(&mut self) -> Native<Option<Vec<u8>>>;
    fn check(&self) -> Native<()>;
}

// Both browser capture and computer audio share the microphone reservation,
// recording state machine, metering, duration cap and recoverable WAV writer.
trait Remote {
    fn still_sharing(&mut self) -> Native<bool> {
        Ok(true)
    }
    fn set_phase(&mut self, phase: Phase) -> Native<()>;
    fn push_mic(&mut self, pcm: &[u8]) -> Native<bool>;
    fn tab_gap_frames(&self) -> u64 {
        0
    }
    fn poll(&mut self, phase: Phase) -> Native<Output>;
    #[cfg(windows)]
    fn watch(&mut self) -> Option<&mut call_watch::CallWatch> {
        None
    }
}

impl Remote for Tab {
    fn still_sharing(&mut self) -> Native<bool> {
        Tab::still_sharing(self)
    }
    fn set_phase(&mut self, phase: Phase) -> Native<()> {
        Tab::set_phase(self, phase)
    }
    fn push_mic(&mut self, pcm: &[u8]) -> Native<bool> {
        Tab::push_mic(self, pcm)
    }
    fn tab_gap_frames(&self) -> u64 {
        Tab::tab_gap_frames(self)
    }
    fn poll(&mut self, phase: Phase) -> Native<Output> {
        Tab::poll(self, phase)
    }
    #[cfg(windows)]
    fn watch(&mut self) -> Option<&mut call_watch::CallWatch> {
        self.watch.as_mut()
    }
}

fn set_input<'source>(
    recorder: &Recorder,
    input: &mut impl Input,
    enable: bool,
    preflight: Option<(&mut (dyn Remote + 'source), &mut Track)>,
) -> Native<bool> {
    if enable {
        if !recorder.lock().permit_start()? {
            return Ok(false);
        }
        input.prepare()?;
        if let Some((tab, _track)) = preflight {
            if !tab.still_sharing()? {
                return Ok(false);
            }
            // Device setup can take longer than a call check, including on resume.
            #[cfg(windows)]
            if let Some(watch) = tab.watch() {
                if let Some(reason) = watch.check(_track, false)? {
                    recorder.lock().status.error = Some(reason.into());
                    return Ok(false);
                }
            }
        }
    }
    // Stop can cancel during device setup. Serialize only the final Start with Stop.
    let owner = recorder.lock();
    if owner.status.phase == Phase::Stopping || (enable && !owner.permit_start()?) {
        return Ok(false);
    }
    input.enable(enable)?;
    Ok(true)
}

fn transition(phase: Phase, action: Action, before_pause: Phase) -> Option<Phase> {
    match (phase, action) {
        (Phase::Recording | Phase::Muted, Action::Pause) => Some(Phase::Paused),
        (Phase::Paused, Action::Resume) => Some(before_pause),
        (Phase::Recording, Action::Mute) => Some(Phase::Muted),
        (Phase::Muted, Action::Unmute) => Some(Phase::Recording),
        _ => None,
    }
}

fn capture(
    recorder: &Recorder,
    input: &mut impl Input,
    track: &mut Track,
    mut tab: Option<&mut dyn Remote>,
) -> Native<()> {
    if let Some(tab) = tab.as_mut() {
        if !tab.still_sharing()? {
            return Ok(());
        }
    }
    if !set_input(
        recorder,
        input,
        true,
        tab.as_deref_mut().map(|t| (t, &mut *track)),
    )
    .map_err(|e| {
        format!("Could not start the selected microphone. Check Windows microphone access. {e}")
    })? {
        return Ok(());
    }
    let mut phase = Phase::Recording;
    if let Some(tab) = &mut tab {
        tab.set_phase(phase)?;
    }
    let mut before_pause = phase;
    let mut last_packet = Instant::now();
    let mut last_check = last_packet;
    let mut last_tick = SystemTime::now();
    let mut mute = (Instant::now(), 0);
    let mut peak = 0f32;
    let mut tab_peak = 0f32;
    loop {
        #[cfg(windows)]
        if let Some(watch) = tab.as_mut().and_then(|t| t.watch()) {
            if let Some(reason) = watch.check(track, false)? {
                recorder.lock().status.error = Some(reason.into());
                return Ok(());
            }
        }
        let (request, heartbeat) = {
            let mut owner = recorder.lock();
            if owner.status.phase == Phase::Stopping {
                return Ok(());
            }
            owner.status.phase = phase;
            let written = track.frames.saturating_sub(owner.status.frames);
            owner.status.frames = track.frames;
            owner.status.observe_mic(peak, written);
            owner.status.level = owner.status.level.max(peak);
            if let Some(source) = tab.as_deref() {
                owner.status.tab_gap_frames = source.tab_gap_frames();
                if tab_peak > 0.0003 || phase == Phase::Paused {
                    owner.status.last_tab_sound = track.frames;
                    owner.status.heard_tab |= tab_peak > 0.0003;
                }
                owner.status.tab_level =
                    Some(owner.status.tab_level.unwrap_or_default().max(tab_peak));
                tab_peak = 0.;
            }
            peak = 0.;
            (
                owner.pending.take(),
                owner.heartbeat.ok_or("Recording controls unavailable.")?,
            )
        };
        if heartbeat.elapsed() > Duration::from_secs(12) {
            return Err("Recording stopped because the controls are unavailable.".into());
        }
        if last_tick.elapsed().unwrap_or(Duration::MAX) > Duration::from_secs(2) {
            return Err("Recording stopped after a sleep or stalled audio stream.".into());
        }
        last_tick = SystemTime::now();
        if last_check.elapsed() >= Duration::from_millis(250) {
            input.check()?;
            last_check = Instant::now();
        }
        if phase == Phase::Muted && tab.is_none() {
            let due = (mute.0.elapsed().as_nanos() * RATE as u128 / 1_000_000_000) as u64;
            track.silence(due.saturating_sub(mute.1))?;
            mute.1 = due;
        }
        if track.frames >= MAX_FRAMES {
            return Ok(());
        }
        if let Some((action, ack)) = request {
            let Some(next) = transition(phase, action, before_pause) else {
                let _ = ack.send(Err(
                    "That action is unavailable in this recording state.".into()
                ));
                continue;
            };
            if next == Phase::Paused {
                before_pause = phase
            }
            if !set_input(
                recorder,
                input,
                next == Phase::Recording,
                tab.as_deref_mut().map(|t| (t, &mut *track)),
            )? {
                return Ok(());
            }
            if let Some(tab) = &mut tab {
                tab.set_phase(next)?;
                #[cfg(windows)]
                if next == Phase::Paused {
                    if let Some(watch) = tab.watch() {
                        if let Some(reason) = watch.check(track, true)? {
                            recorder.lock().status.error = Some(reason.into());
                            return Ok(());
                        }
                    }
                }
            }
            phase = next;
            peak = 0.;
            last_packet = Instant::now();
            mute = (last_packet, 0);
            let mut owner = recorder.lock();
            if owner.status.phase == Phase::Stopping {
                return Ok(());
            }
            owner.status.phase = phase;
            owner.status.level = 0.;
            owner.status.tab_level = tab.as_ref().map(|_| 0.);
            owner.status.frames = track.frames;
            let _ = ack.send(Ok(owner.status.clone()));
            continue;
        }
        if phase == Phase::Recording {
            if let Some(bytes) = input.packet()? {
                last_packet = Instant::now();
                peak = bytes
                    .chunks_exact(2)
                    .map(|s| i16::from_le_bytes([s[0], s[1]]).unsigned_abs())
                    .max()
                    .unwrap_or_default() as f32
                    / 32768.;
                if let Some(tab) = &mut tab {
                    // After a scheduling delay both queues can be full. Poll the
                    // tab at each complete block instead of draining the mic first.
                    if !tab.push_mic(&bytes)? {
                        continue;
                    }
                } else {
                    track.push(&bytes)?;
                    continue;
                }
            }
            if last_packet.elapsed() > Duration::from_secs(3) {
                return Err("The microphone stopped delivering audio.".into());
            }
        }
        if let Some(tab) = &mut tab {
            match tab.poll(phase)? {
                Output::Waiting => {}
                Output::Ended => return Ok(()),
                Output::Audio(pcm, level) => {
                    tab_peak = level;
                    #[cfg(windows)]
                    if let Some(watch) = tab.watch() {
                        watch.queue(pcm)?;
                        continue;
                    }
                    track.push(&pcm)?;
                    continue;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(if phase != Phase::Paused {
            4
        } else {
            20
        }));
    }
}

#[cfg(windows)]
fn google_chrome_path(roots: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    // Other Chromium browsers can register "chrome.exe" under Windows App Paths.
    // Their tab picker cannot see a call running in Google Chrome.
    roots
        .into_iter()
        .filter(|root| root.is_absolute())
        .map(|root| root.join(r"Google\Chrome\Application\chrome.exe"))
        .find(|path| path.is_file())
}

struct Source {
    browser: Option<MeetBrowser>,
    expected: Option<(u64, isize)>,
    connected: Option<Tab>,
    system_audio: bool,
    #[cfg(windows)]
    require_verification: bool,
}

fn run(app: &AppHandle, id: &str, device_id: &str, title: &str, source: Source) -> Native<()> {
    let recorder = app.state::<Recorder>();
    let capsule = app
        .get_webview_window(crate::stability::VOICE_CAPSULE_LABEL)
        .ok_or("The Voice capsule is unavailable. Restart Vaak before recording.")?;
    capsule.emit_to(
        crate::stability::VOICE_CAPSULE_LABEL,
        "vaak://meeting-reserve",
        id,
    )?;
    recorder.wait_for_capsule()?;
    if recorder.lock().status.phase != Phase::Starting {
        return Ok(());
    }
    app.emit(ACTIVE, true)?;
    #[cfg(windows)]
    {
        let Source {
            browser,
            expected,
            connected,
            system_audio,
            require_verification,
        } = source;
        let mut input = windows_audio::Microphone::select(device_id)?;
        let mut computer = if system_audio {
            let mut computer =
                computer_audio::Computer::new(windows_audio::ComputerOutput::select()?);
            if let Some((key, window)) = expected {
                computer.follow(window, key, require_verification)?;
            }
            Some(computer)
        } else {
            None
        };
        let mut tab = if system_audio {
            None
        } else if let Some(mut tab) = connected {
            // Authenticated tabCapture is pinned to the user-selected document by the
            // extension. Its audio is rechecked there before each batch is released.
            if !tab.still_sharing()? {
                return Ok(());
            }
            Some(tab)
        } else if let Some(browser) = browser {
            use tauri_plugin_opener::OpenerExt;
            let program = match browser {
                MeetBrowser::Chrome => {
                    let roots = [
                        "ProgramW6432",
                        "ProgramFiles",
                        "ProgramFiles(x86)",
                        "LOCALAPPDATA",
                    ]
                    .into_iter()
                    .filter_map(std::env::var_os)
                    .map(PathBuf::from);
                    google_chrome_path(roots)
                        .and_then(|path| path.into_os_string().into_string().ok())
                        .ok_or("Google Chrome was not found. Install Google Chrome or join the call in Edge and select Edge in Vaak.")?
                }
                MeetBrowser::Edge => "msedge.exe".to_owned(),
            };
            let Some(mut tab) = Tab::connect(&recorder, &input, |url| {
                app.opener()
                    .open_url(url, Some(program))
                    .map_err(|_| "Could not open the browser. Try the other Meet browser.")?;
                Ok(())
            })?
            else {
                return Ok(());
            };
            if !tab.verify(&recorder, browser, expected.map(|(key, _)| key))? {
                return Ok(());
            }
            Some(tab)
        } else {
            None
        };
        if !recorder.lock().permit_start()? {
            return Ok(());
        }
        let mut track = Track::new(&root(app)?, id, title)?;
        let remote = if let Some(output) = computer.as_mut() {
            Some(output as &mut dyn Remote)
        } else {
            tab.as_mut().map(|t| t as &mut dyn Remote)
        };
        let mut outcome = capture(&recorder, &mut input, &mut track, remote);
        drop(computer);
        drop(input);
        if let Some(tab) = tab.as_mut() {
            if outcome.is_ok() && recorder.lock().status.error.is_none() {
                if let Some(watch) = &mut tab.watch {
                    match watch.check(&mut track, true) {
                        Ok(Some(reason)) => recorder.lock().status.error = Some(reason.into()),
                        Ok(None) => {}
                        Err(err) => outcome = Err(err),
                    }
                }
            }
            if recorder.lock().status.error.is_some() {
                tab.notice("ended");
            }
        }
        if track.frames > 0 {
            let status = recorder.lock().status.clone();
            track.mark_audio_warnings(&status);
            track
                .finish(outcome.is_err())
                .map_err(|e| format!("Meeting save failed. Check disk space. {e}"))?;
            if let Some(tab) = &mut tab {
                if outcome.is_ok() && recorder.lock().status.error.is_none() {
                    tab.notice(status.tab_save_notice());
                }
            }
        } else {
            let _ = track.finish(true);
            if outcome.is_ok() {
                let mut owner = recorder.lock();
                if owner.status.error.is_some() {
                    owner.status.error = Some("Call verification ended before any audio could be saved. No recording was made.".into());
                }
            }
        }
        outcome
    }
    #[cfg(not(windows))]
    {
        let _ = (device_id, title, source);
        Err("Meeting recording currently requires Windows.".into())
    }
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("Meetings"))
}

fn guard(window: &WebviewWindow, command: &str) -> Result<(), String> {
    crate::commands::ensure_command_allowed_for_window(command, window.label())
        .map_err(|e| e.message)
}

fn preference_path(window: &WebviewWindow) -> Result<PathBuf, String> {
    if !cfg!(windows) {
        return Err("Meeting prompts currently require Windows.".into());
    }
    window
        .path()
        .app_local_data_dir()
        .map(|dir| dir.join("meeting-recording-mode.json"))
        .map_err(|e| e.to_string())
}

fn recording_mode(window: &WebviewWindow) -> Result<prompts::Mode, String> {
    let recorder = window.state::<Recorder>();
    let mut prefs = recorder.prompts();
    if let Some(mode) = prefs.mode {
        return Ok(mode);
    }
    // Legacy on/off builds never opted a user into automatic recording.
    let mode = prompts::Mode::load(&preference_path(window)?)
        .map_err(|_| "Could not read the recording preference.".to_string())?;
    prefs.set(mode);
    Ok(mode)
}

#[tauri::command]
pub fn meeting_prompts(window: WebviewWindow) -> Result<prompts::Mode, String> {
    guard(&window, "meeting_prompts")?;
    recording_mode(&window)
}

#[tauri::command]
pub fn meeting_set_prompts(window: WebviewWindow, mode: prompts::Mode) -> Result<(), String> {
    guard(&window, "meeting_set_prompts")?;
    let recorder = window.state::<Recorder>();
    let mut prefs = recorder.prompts();
    mode.save(&preference_path(&window)?)
        .map_err(|_| "Could not save the recording preference.".to_string())?;
    prefs.set(mode);
    Ok(())
}

#[tauri::command]
pub async fn meeting_capsule_status(
    window: WebviewWindow,
    discover: bool,
) -> Result<prompts::CapsuleStatus, String> {
    guard(&window, "meeting_capsule_status")?;
    let recorder = window.state::<Recorder>();
    #[cfg(windows)]
    let call = {
        use detection::{Observation, ScanTrace};
        let start = Instant::now();
        let blocked = {
            let owner = recorder.lock();
            if owner.status.id.is_some() {
                Some("recorder_busy")
            } else if owner.status.playing_id.is_some() {
                Some("playback")
            } else if owner.hotkey || !discover {
                Some("voice_busy")
            } else {
                None
            }
        };
        let blocked = blocked.or_else(|| match recording_mode(&window) {
            Err(_) => Some("preference_error"),
            Ok(prompts::Mode::Manual) => Some("manual"),
            Ok(_) => None,
        });
        if let Some(stage) = blocked {
            recorder.prompts().log_poll(
                ScanTrace {
                    stage,
                    ..Default::default()
                },
                "paused",
                start,
            );
            None
        } else if let Ok(permit) = recorder.discovery.clone().try_lock_owned() {
            let previous = recorder.prompts().previous();
            let scan = tauri::async_runtime::spawn_blocking(move || {
                // A timeout does not cancel synchronous UI Automation. Keep a
                // single worker until it returns, ignoring its late result.
                let _permit = permit;
                let mut trace = ScanTrace::default();
                let observation = windows_meet::discover(previous, &mut trace);
                let mic = match observation {
                    Observation::Unknown | Observation::Other { .. } => {
                        mic_activity::browser_using_mic()
                    }
                    _ => None,
                };
                (observation, mic, trace)
            });
            let (observation, mic, trace) =
                match tokio::time::timeout(Duration::from_millis(1500), scan).await {
                    Ok(Ok(result)) => result,
                    result => {
                        let stage = if result.is_err() {
                            "scan_timeout"
                        } else {
                            "worker_error"
                        };
                        (
                            Observation::Unknown,
                            None,
                            ScanTrace {
                                stage,
                                ..Default::default()
                            },
                        )
                    }
                };
            let call = recorder
                .prompts()
                .suggest_logged(observation, mic, trace, start);
            call.map(|mut call| {
                call.toolbar_setup =
                    call.provider == Some(Provider::Meet) && recorder.bridge.enabled();
                call
            })
        } else {
            recorder.prompts().log_poll(
                ScanTrace {
                    stage: "worker_busy",
                    ..Default::default()
                },
                "paused",
                start,
            );
            None
        }
    };
    #[cfg(not(windows))]
    let call = {
        let _ = discover;
        None
    };
    // Do not consume meter peaks or update the main control window's heartbeat here.
    let snapshot = prompts::CapsuleStatus::new(&recorder.lock().status, call);
    Ok(snapshot)
}

#[tauri::command]
pub fn meeting_dismiss_offer(
    window: WebviewWindow,
    offer_id: String,
    remind: bool,
) -> Result<(), String> {
    guard(&window, "meeting_dismiss_offer")?;
    let recorder = window.state::<Recorder>();
    let mut prompts = recorder.prompts();
    prompts.dismiss(&offer_id, remind, Instant::now())
}

#[tauri::command]
pub async fn meeting_open_detected(
    window: WebviewWindow,
    id: String,
    system_audio: Option<bool>,
    automatic: Option<bool>,
) -> Result<(), String> {
    guard(&window, "meeting_open_detected")?;
    #[cfg(windows)]
    {
        let app = window.app_handle().clone();
        let recorder = app.state::<Recorder>();
        if automatic == Some(true)
            && (system_audio != Some(true) || !window.is_visible().unwrap_or(false))
        {
            return Err(prompts::STALE.into());
        }
        let hint = recorder.prompts().mic_hint(&id, Instant::now());
        let mut call = match hint {
            Some(hint) => hint,
            None => prompts::recheck(&recorder, &id).await?.0,
        };
        if call
            .provider
            .is_some_and(|provider| provider != Provider::Meet)
            && system_audio != Some(true)
        {
            return Err(prompts::STALE.into());
        }
        if system_audio == Some(true) {
            call.computer_request = Some(recorder.prompts().grant(&id, automatic == Some(true))?);
        }
        if recorder.lock().status.id.is_some() {
            return Err(prompts::STALE.into());
        }
        // Keep the call in front when the floating controls can handle it.
        if system_audio != Some(true) {
            crate::commands::open_main_window(window, app.clone()).map_err(|e| e.message)?;
        }
        app.emit_to("main", "vaak://meeting-detected", call)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = id;
        Err(prompts::STALE.into())
    }
}

#[tauri::command]
pub async fn meeting_capsule_control(
    window: WebviewWindow,
    id: String,
    action: Action,
) -> Result<Status, String> {
    guard(&window, "meeting_capsule_control")?;
    control(window, id, action).await
}

#[cfg(windows)]
pub(crate) fn restore_extension(app: &AppHandle) {
    if extension::configure(app, "restore").is_err() {
        log::warn!("Could not restore the optional meeting extension.");
    }
}

#[tauri::command]
pub fn meeting_extension(window: WebviewWindow, action: String) -> Result<Option<String>, String> {
    guard(&window, "meeting_extension")?;
    #[cfg(windows)]
    return extension::configure(window.app_handle(), &action).map_err(|e| e.to_string());
    #[cfg(not(windows))]
    {
        let _ = action;
        Ok(None)
    }
}

#[tauri::command]
pub async fn meeting_devices(window: WebviewWindow) -> Result<Vec<Device>, String> {
    guard(&window, "meeting_devices")?;
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(|| {
        windows_audio::devices().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    Err("Meeting recording currently requires Windows.".into())
}

#[tauri::command]
pub async fn meeting_start(
    window: WebviewWindow,
    device_id: String,
    consent: bool,
    title: String,
    browser: Option<MeetBrowser>,
    call_id: Option<String>,
    extension_id: Option<String>,
    system_audio: Option<bool>,
    computer_request: Option<String>,
) -> Result<Status, String> {
    guard(&window, "meeting_start")?;
    if !cfg!(windows) {
        return Err("Meeting recording currently requires Windows.".into());
    }
    if device_id.is_empty() || device_id.len() > 4096 {
        return Err("Select a microphone.".into());
    }
    let id = Uuid::new_v4().to_string();
    let recorder = window.state::<Recorder>();
    let system_audio = system_audio.unwrap_or(false);
    if (extension_id.is_some() && (call_id.is_some() || browser.is_none() || system_audio))
        || (system_audio && call_id.is_some() && computer_request.is_none())
        || (computer_request.is_some() && (!system_audio || call_id.is_none()))
    {
        return Err("Choose one recording source.".into());
    }
    #[cfg(windows)]
    let connected = extension_id
        .as_deref()
        .map(|ticket| recorder.bridge.take(ticket, browser))
        .transpose()?;
    #[cfg(not(windows))]
    let connected = None;
    #[cfg(windows)]
    let mut automatic = false;
    #[cfg(windows)]
    let (expected, detected) = if let Some(call_id) = call_id {
        let (call, key) = prompts::recheck(&recorder, &call_id).await?;
        if browser != call.browser || (!system_audio && call.provider != Some(Provider::Meet)) {
            return Err(prompts::STALE.into());
        }
        let mut prompts = recorder.prompts();
        let (_, _, handle) = prompts.current(&call_id)?;
        if let Some(token) = computer_request {
            automatic = prompts.consume(&call_id, &token)?;
        }
        (Some((key, handle)), call.provider)
    } else {
        (None, None)
    };
    #[cfg(not(windows))]
    let (expected, detected) = (call_id.map(|_| (0, 0)), None);
    // Only the native recheck can name a detected call. The isolated tab path is Meet only.
    let provider =
        detected.or_else(|| (!system_audio && browser.is_some()).then_some(Provider::Meet));
    let title = recording_title(title, provider);
    library::valid_title(&title).map_err(|e| e.to_string())?;
    let mut status = recorder.reserve(&id, consent)?;
    status.system_audio = system_audio;
    status.provider = provider;
    {
        let mut owner = recorder.lock();
        owner.status.system_audio = system_audio;
        owner.status.provider = provider;
    }
    let source = Source {
        browser,
        expected,
        connected,
        system_audio,
        #[cfg(windows)]
        require_verification: automatic
            || matches!(provider, Some(Provider::Teams | Provider::Zoom)),
    };
    let app = window.app_handle().clone();
    if let Err(e) = std::thread::Builder::new()
        .name("meeting-audio".into())
        .spawn(move || {
            let error = run(&app, &id, &device_id, &title, source)
                .err()
                .map(|e| e.to_string());
            app.state::<Recorder>().release(&app, error);
        })
    {
        recorder.release(window.app_handle(), Some(e.to_string()));
        return Err(e.to_string());
    }
    Ok(status)
}

#[tauri::command]
pub fn meeting_acknowledge(window: WebviewWindow, id: String, ready: bool) -> Result<(), String> {
    guard(&window, "meeting_acknowledge")?;
    window.state::<Recorder>().acknowledge(&id, ready)
}

#[tauri::command]
pub fn meeting_busy(window: WebviewWindow) -> Result<bool, String> {
    guard(&window, "meeting_busy")?;
    Ok(window.state::<Recorder>().lock().status.id.is_some())
}

#[tauri::command]
pub async fn meeting_status(window: WebviewWindow, peek: Option<bool>) -> Result<Status, String> {
    guard(&window, "meeting_status")?;
    let recorder = window.state::<Recorder>();
    // Shell restoration must not consume an error, reset peaks or claim the heartbeat.
    if peek == Some(true) {
        return Ok(recorder.lock().status.clone());
    }
    let mut owner = recorder.lock();
    if owner.status.id.is_some() {
        owner.heartbeat = Some(Instant::now())
    }
    #[cfg(windows)]
    if owner.status.playing_id.is_some() {
        match windows_audio::position() {
            Ok(Some(position)) => owner.status.playback_frames = position,
            Ok(None) => owner.status.stop_playback()?,
            Err(e) => {
                owner.status.stop_playback()?;
                owner.status.error = Some(e.to_string());
            }
        }
    }
    Ok(owner.status.poll())
}

#[tauri::command]
pub async fn meeting_control(
    window: WebviewWindow,
    id: String,
    action: Action,
) -> Result<Status, String> {
    guard(&window, "meeting_control")?;
    control(window, id, action).await
}

async fn control(window: WebviewWindow, id: String, action: Action) -> Result<Status, String> {
    let recorder = window.state::<Recorder>();
    if action == Action::Stop {
        return recorder.stop(Some(&id));
    }
    let (tx, rx) = oneshot::channel();
    {
        let mut owner = recorder.lock();
        if owner.status.id.as_deref() != Some(&id)
            || owner.pending.is_some()
            || !matches!(
                owner.status.phase,
                Phase::Recording | Phase::Paused | Phase::Muted
            )
        {
            return Err("This meeting cannot accept a command right now.".into());
        }
        owner.pending = Some((action, tx));
    }
    match tokio::time::timeout(Duration::from_secs(4), rx).await {
        Ok(Ok(reply)) => reply,
        _ => {
            let _ = recorder.stop(Some(&id));
            Err("Recording stopped before the command completed.".into())
        }
    }
}

// vaak: one section runs at a time across all recordings. Use per-recording
// locks if parallel jobs are needed. Capture stays independent during inference.
#[tauri::command]
pub async fn meeting_transcript(
    window: WebviewWindow,
    id: String,
    start_frame: u64,
    end_frame: u64,
) -> Result<serde_json::Value, String> {
    guard(&window, "meeting_transcript")?;
    let recorder = window.state::<Recorder>();
    let _job = recorder.transcription.lock().await;
    let _files = recorder.files.lock().map_err(|e| e.to_string())?;
    let data = library::load_transcript(&root(window.app_handle())?, &id, start_frame, end_frame)
        .map_err(|e| e.to_string())?;
    serde_json::to_value(data).map_err(|e| e.to_string())
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptAction {
    Local,
    Send,
    Check,
    Resend,
    Renew,
}

fn validate_step(
    data: &library::Transcript,
    model: &str,
    account: Option<&str>,
    offset: u64,
    action: TranscriptAction,
) -> Result<u64, String> {
    if data.model != model
        || data.account_id.as_deref() != account
        || data.next_frame() != offset
        || offset >= data.end_frame
    {
        return Err("The saved transcript changed. Reopen the recording to continue.".into());
    }
    if data.expired != (action == TranscriptAction::Renew) {
        return Err("Review the additional charge before requesting expired text again.".into());
    }
    match (action, model == "vaak", data.pending.is_some()) {
        (TranscriptAction::Local, false, false)
        | (TranscriptAction::Send | TranscriptAction::Renew, true, false)
        | (TranscriptAction::Check | TranscriptAction::Resend, true, true) => (),
        _ => return Err("Check the saved transcription status before continuing.".into()),
    }
    Ok((offset + library::transcript_window(model)).min(data.end_frame))
}

fn authorized_local_model(model: &str, selected: Option<&str>) -> bool {
    model != "vaak" && (model == "base" || selected == Some(model))
}

fn meeting_cost_ms(frames: u64) -> u64 {
    frames.div_ceil(RATE) * 1000
}

fn released_or_rejected(code: &str) -> bool {
    matches!(
        code,
        "provider_failed"
            | "provider_timeout"
            | "client_disconnected"
            | "insufficient_credits"
            | "concurrency_limit"
            | "rate_limit"
            | "billing_hold"
            | "batch_unavailable"
            | "cloud_transcription_failed"
            | "invalid_audio"
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn meeting_transcribe(
    window: WebviewWindow,
    id: String,
    start_frame: u64,
    end_frame: u64,
    offset: u64,
    model: String,
    account_id: Option<String>,
    action: TranscriptAction,
) -> Result<serde_json::Value, String> {
    guard(&window, "meeting_transcribe")?;
    let recorder = window.state::<Recorder>();
    let _job = recorder
        .transcription
        .try_lock()
        .map_err(|_| "Another meeting section is still being transcribed. Try again shortly.")?;
    let dir = root(window.app_handle())?;
    let mut data = {
        let _files = recorder.files.lock().map_err(|e| e.to_string())?;
        match library::load_transcript(&dir, &id, start_frame, end_frame)
            .map_err(|e| e.to_string())?
        {
            Some(saved)
                if saved.pending.is_some()
                    || !saved.parts.is_empty()
                    || (saved.expired && action != TranscriptAction::Local) =>
            {
                saved
            }
            _ => library::new_transcript(
                &dir,
                &id,
                start_frame,
                end_frame,
                model.clone(),
                account_id.clone(),
            )
            .map_err(|e| e.to_string())?,
        }
    };
    let end = validate_step(&data, &model, account_id.as_deref(), offset, action)?;
    let checkpoint = |value: &library::Transcript| -> Result<(), String> {
        let _files = recorder.files.lock().map_err(|e| e.to_string())?;
        library::save_transcript(&dir, &id, value).map_err(|e| e.to_string())
    };
    let text = if action == TranscriptAction::Local {
        let settings = window.state::<crate::storage::LocalSettingsStore>();
        let selected = settings.device_model().map_err(|e| e.message)?;
        if !authorized_local_model(&model, selected.as_deref()) {
            return Err(
                "Your speech model changed. Select the original model in Settings to resume."
                    .into(),
            );
        }
        let audio = speech_window(&dir, &id, offset, end)?;
        crate::device::transcribe(&window, model, audio)
            .await
            .map_err(|e| e.message)?
            .text
    } else {
        let account = account_id
            .as_deref()
            .ok_or("Sign in to use Vaak credits.")?;
        let response = if action == TranscriptAction::Check {
            let owner = crate::cloud::account().await.map_err(|e| e.message)?;
            if owner["id"].as_str() != Some(account) {
                return Err("Sign in with the original Vaak account to check this request.".into());
            }
            crate::cloud::poll(data.pending.as_deref().ok_or("No pending request.")?).await
        } else {
            let upload =
                crate::cloud::MeetingUpload::prepare(account, meeting_cost_ms(end_frame - offset))
                    .await
                    .map_err(|e| e.message)?;
            let audio = speech_window(&dir, &id, offset, end)?;
            // A lost response never starts a new charge. A user-requested resend
            // after a missing status uses the exact same idempotency key.
            let key = data
                .pending
                .clone()
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            data.expired = false;
            data.pending = Some(key.clone());
            checkpoint(&data)?;
            upload.send(&key, audio).await
        };
        match response {
            Ok(value) => value["text"]
                .as_str()
                .ok_or("The result is incomplete. Check status.")?
                .to_owned(),
            Err(e) => {
                if e.code == "result_expired" {
                    // The service already settled this charge. Persist the warning
                    // across restarts and require a new, explicit approval.
                    data.pending = None;
                    data.expired = true;
                    checkpoint(&data)?;
                    return Ok(serde_json::json!({ "status": "result_expired" }));
                }
                if released_or_rejected(&e.code) {
                    data.pending = None;
                    checkpoint(&data)?;
                }
                if e.code == "request_not_found" {
                    // Only a confirmed missing request can offer an explicit resend.
                    return Ok(serde_json::json!({ "status": "request_not_found" }));
                }
                return Err(e.message);
            }
        }
    };
    data.pending = None;
    data.parts.push(library::TranscriptPart {
        start_frame: offset,
        end_frame: end,
        text,
    });
    checkpoint(&data)?;
    serde_json::to_value(data).map_err(|e| e.to_string())
}

#[cfg(test)]
pub(crate) fn fixture_window(dir: &std::path::Path, wav: &[u8]) -> Vec<u8> {
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(dir, &id, "Sample").unwrap();
    track.push(&wav[44..]).unwrap();
    track.finish(false).unwrap();
    let result = speech_window(dir, &id, 0, (wav.len() as u64 - 44) / 2).unwrap();
    library::delete(dir, &id).unwrap();
    result
}

fn speech_window(
    dir: &std::path::Path,
    id: &str,
    offset: u64,
    end: u64,
) -> Result<Vec<u8>, String> {
    use std::io::{Read, Seek, SeekFrom};
    let (path, row) = library::saved(dir, id).map_err(|e| e.to_string())?;
    if offset >= end || end > row.frames || end - offset > 300 * RATE {
        return Err("Invalid recording position.".into());
    }
    let frames = end - offset;
    let mut audio = library::header(frames).to_vec();
    let header_len = audio.len();
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(header_len as u64 + offset * 2))
        .map_err(|e| e.to_string())?;
    audio.resize(header_len + frames as usize * 2, 0);
    file.read_exact(&mut audio[header_len..])
        .map_err(|e| e.to_string())?;
    Ok(audio)
}

#[tauri::command]
pub async fn meeting_waveform(window: WebviewWindow, id: String) -> Result<Vec<u16>, String> {
    guard(&window, "meeting_waveform")?;
    let dir = root(window.app_handle())?;
    tauri::async_runtime::spawn_blocking(move || {
        library::waveform(&dir, &id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn meeting_list(window: WebviewWindow) -> Result<Vec<Recording>, String> {
    guard(&window, "meeting_list")?;
    let recorder = window.state::<Recorder>();
    let _files = recorder.files.lock().map_err(|e| e.to_string())?;
    let active = recorder.lock().status.id.clone();
    library::list(&root(window.app_handle())?, active.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn meeting_rename(
    window: WebviewWindow,
    id: String,
    title: String,
) -> Result<Recording, String> {
    guard(&window, "meeting_rename")?;
    let recorder = window.state::<Recorder>();
    let _files = recorder.files.lock().map_err(|e| e.to_string())?;
    library::rename(&root(window.app_handle())?, &id, &title).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn meeting_delete(window: WebviewWindow, id: String) -> Result<(), String> {
    guard(&window, "meeting_delete")?;
    let recorder = window.state::<Recorder>();
    let _job = recorder.transcription.try_lock().map_err(|_| {
        "A transcript is being saved. Wait for the section to finish before deleting."
    })?;
    let _files = recorder.files.lock().map_err(|e| e.to_string())?;
    {
        let mut owner = recorder.lock();
        if owner.status.playing_id.as_deref() == Some(&id) {
            owner.status.stop_playback()?;
        }
    }
    library::delete(&root(window.app_handle())?, &id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn meeting_export(
    window: WebviewWindow,
    id: String,
    start_frame: Option<u64>,
    end_frame: Option<u64>,
) -> Result<String, String> {
    guard(&window, "meeting_export")?;
    tauri::async_runtime::spawn_blocking(move || {
        let recorder = window.state::<Recorder>();
        let _files = recorder.files.lock().map_err(|e| e.to_string())?;
        let dest = window.path().download_dir().map_err(|e| e.to_string())?;
        library::export(
            &root(window.app_handle())?,
            &id,
            &dest,
            start_frame,
            end_frame,
        )
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// MCI uses milliseconds. Round both preview boundaries toward the selection.
fn playback_window(
    total: u64,
    offset: u64,
    end: Option<u64>,
) -> Result<(u64, Option<u64>), String> {
    let frames_per_ms = RATE / 1000;
    if offset >= total {
        return Err("Playback position is out of range.".into());
    }
    match end {
        None => Ok((offset / frames_per_ms, None)),
        Some(last) if last <= total && offset.div_ceil(frames_per_ms) < last / frames_per_ms => {
            Ok((offset.div_ceil(frames_per_ms), Some(last / frames_per_ms)))
        }
        _ => Err("Choose a preview that includes at least one full millisecond.".into()),
    }
}

#[tauri::command]
pub async fn meeting_play(
    window: WebviewWindow,
    id: String,
    offset_frames: u64,
    end_frame: Option<u64>,
) -> Result<(), String> {
    guard(&window, "meeting_play")?;
    let recorder = window.state::<Recorder>();
    let _files = recorder.files.lock().map_err(|e| e.to_string())?;
    let mut owner = recorder.lock();
    if owner.status.id.is_some() {
        return Err("Stop recording before playback.".into());
    }
    let (path, row) =
        library::saved(&root(window.app_handle())?, &id).map_err(|e| e.to_string())?;
    let (from_ms, to_ms) = playback_window(row.frames, offset_frames, end_frame)?;
    owner.status.stop_playback()?;
    #[cfg(windows)]
    {
        windows_audio::play(&path, from_ms, to_ms).map_err(|e| e.to_string())?;
        owner.status.playing_id = Some(id);
        owner.status.playback_frames = from_ms * (RATE / 1000);
        owner.status.error = None;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (path, from_ms, to_ms);
        Err("Playback currently requires Windows.".into())
    }
}

#[tauri::command]
pub async fn meeting_stop_playback(window: WebviewWindow) -> Result<(), String> {
    guard(&window, "meeting_stop_playback")?;
    window.state::<Recorder>().lock().status.stop_playback()
}
