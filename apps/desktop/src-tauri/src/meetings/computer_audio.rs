// WASAPI loopback uses the render endpoint's mix format. Carry the resampling
// remainder across packets so 44.1 kHz devices keep the same timeline as 48 kHz.
use std::collections::VecDeque;
pub(super) struct Downmix {
    rate: u32,
    pub(super) stride: usize,
    width: usize,
    float: bool,
    remainder: u32,
    sum: f64,
    count: u32,
}

impl Downmix {
    pub(super) fn new(
        rate: u32,
        channels: u16,
        bits: u16,
        float: bool,
        stride: u16,
    ) -> Result<Self, &'static str> {
        if !(8000..=384000).contains(&rate)
            || !(1..=32).contains(&channels)
            || !matches!(bits, 16 | 24 | 32)
            || (float && bits != 32)
            || stride != channels * (bits / 8)
        {
            return Err("Unsupported speaker format. Select a standard Windows audio output.");
        }
        Ok(Self {
            rate,
            stride: stride as usize,
            width: bits as usize / 8,
            float,
            remainder: 0,
            sum: 0.,
            count: 0,
        })
    }

    pub(super) fn convert(&mut self, bytes: &[u8]) -> Vec<u8> {
        let mut pcm =
            Vec::with_capacity(2 * (bytes.len() / self.stride * 16000 / self.rate as usize + 1));
        for frame in bytes.chunks_exact(self.stride) {
            let mut sum = 0.;
            for channel in frame.chunks_exact(self.width) {
                let sample = if self.float {
                    let value = f32::from_le_bytes(channel.try_into().unwrap());
                    if value.is_finite() {
                        value as f64 * 32768.
                    } else {
                        0.
                    }
                } else {
                    let mut wide = [0; 4];
                    wide[4 - self.width..].copy_from_slice(channel);
                    i32::from_le_bytes(wide) as f64 / 65536.
                };
                sum += sample;
            }
            self.sum += sum / (self.stride / self.width) as f64;
            self.count += 1;
            self.remainder += 16000;
            if self.remainder >= self.rate {
                let sample = (self.sum / self.count as f64).round() as i16;
                while self.remainder >= self.rate {
                    pcm.extend_from_slice(&sample.to_le_bytes());
                    self.remainder -= self.rate;
                }
                self.sum = 0.;
                self.count = 0;
            }
        }
        pcm
    }
}

// The microphone supplies the clock. Windows sends no render packets during idle
// periods. Bound render latency across independent clocks and long silences.
pub(super) fn combine(output: &mut VecDeque<i16>, mic: &[i16]) -> (Vec<u8>, f32) {
    let surplus = output.len().saturating_sub(mic.len());
    if surplus > 1600 {
        output.drain(..surplus - 960);
    } else if surplus > 960 {
        if let Some((index, _)) = output
            .iter()
            .take(mic.len())
            .enumerate()
            .min_by_key(|(_, x)| x.unsigned_abs())
        {
            output.remove(index);
        }
    }
    let mut peak = 0;
    let mut pcm = Vec::with_capacity(mic.len() * 2);
    for sample in mic {
        let sound = output.pop_front().unwrap_or(0);
        peak = peak.max(sound.unsigned_abs());
        let mixed = ((i32::from(*sample) + i32::from(sound)) / 2) as i16;
        pcm.extend_from_slice(&mixed.to_le_bytes());
    }
    (pcm, f32::from(peak) / 32768.)
}

use super::{meet_tab::Output, Input, Native, Phase, Remote, RATE};
use std::time::{Duration, Instant};

#[cfg(windows)]
use super::detection::Observation;

#[cfg(windows)]
#[derive(Debug, PartialEq)]
enum CallState {
    Verified,
    Uncertain,
    Stop,
}

#[cfg(windows)]
fn call_state(signal: Observation, key: u64) -> CallState {
    match signal {
        Observation::Active { key: seen, .. } if seen == key => CallState::Verified,
        // Switching to a different joined call is never a presentation.
        Observation::Active { .. } | Observation::Lobby => CallState::Stop,
        // Post-call controls in the watched window have no live Leave ID.
        Observation::Ended { .. } => CallState::Stop,
        _ => CallState::Uncertain,
    }
}

#[cfg(windows)]
struct CallWatch {
    updates: std::sync::mpsc::Receiver<Option<Instant>>,
    // A click on a Meet prompt may continue while presenting a different tab.
    last_verified: Option<Instant>,
}

#[cfg(windows)]
impl CallWatch {
    fn publish(
        tx: &std::sync::mpsc::SyncSender<Option<Instant>>,
        state: CallState,
        checked: Instant,
    ) -> bool {
        let verified = match state {
            CallState::Verified => Some(checked),
            CallState::Stop => return false,
            CallState::Uncertain => None,
        };
        // Never let a slow device setup block the next scan. A full queue
        // already holds a sample. A hangup closes the channel independently.
        !matches!(
            tx.try_send(verified),
            Err(std::sync::mpsc::TrySendError::Disconnected(_))
        )
    }

    fn attach(updates: std::sync::mpsc::Receiver<Option<Instant>>, strict: bool) -> Native<Self> {
        // The prompt check predates the handoff from Voice. Require a new match
        // before enabling either input, even for a manually accepted prompt.
        let timeout = Duration::from_secs(3);
        let verified = updates
            .recv_timeout(timeout)
            .ok()
            .flatten()
            .filter(|seen| seen.elapsed() < timeout)
            .ok_or("Could not confirm the same call. Return to your call and try again.")?;
        Ok(Self {
            updates,
            last_verified: strict.then_some(verified),
        })
    }

    fn running(&mut self) -> Native<bool> {
        // A queued match can precede a hangup while a device is opening.
        loop {
            match self.updates.try_recv() {
                Err(std::sync::mpsc::TryRecvError::Disconnected) => return Ok(false),
                Err(std::sync::mpsc::TryRecvError::Empty) => break,
                Ok(Some(verified)) if self.last_verified.is_some() => {
                    self.last_verified = Some(verified)
                }
                _ => {}
            }
        }
        // Check on the audio thread so a stalled browser scan cannot extend recording.
        if self
            .last_verified
            .is_some_and(|seen| seen.elapsed() >= Duration::from_secs(30))
        {
            return Err("Recording stopped. Vaak could not verify this call for 30 seconds. Check the saved recording.".into());
        }
        Ok(true)
    }
}

pub(super) struct Computer<T> {
    render: T,
    mic: Vec<i16>,
    output: VecDeque<i16>,
    muted_at: Instant,
    muted_frames: u64,
    paused: bool,
    checked: Instant,
    #[cfg(windows)]
    watch: Option<CallWatch>,
}

impl<T: Input> Computer<T> {
    pub(super) fn new(render: T) -> Self {
        Self {
            render,
            mic: Vec::new(),
            output: VecDeque::new(),
            muted_at: Instant::now(),
            muted_frames: 0,
            paused: true,
            checked: Instant::now(),
            #[cfg(windows)]
            watch: None,
        }
    }

    #[cfg(windows)]
    pub(super) fn follow(
        &mut self,
        window: isize,
        key: u64,
        require_verification: bool,
    ) -> Native<()> {
        use super::windows_meet;
        use windows::Win32::{Foundation::HWND, UI::WindowsAndMessaging::IsWindow};
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("meeting-end".into())
            .spawn(move || loop {
                if !unsafe { IsWindow(HWND(window)).as_bool() } {
                    break;
                }
                let checked = Instant::now();
                let state = call_state(windows_meet::scan_window(window), key);
                if !CallWatch::publish(&tx, state, checked) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(750));
            })?;
        self.watch = Some(CallWatch::attach(rx, require_verification)?);
        Ok(())
    }
}

impl<T: Input> Remote for Computer<T> {
    fn still_sharing(&mut self) -> Native<bool> {
        #[cfg(windows)]
        if let Some(watch) = &mut self.watch {
            return watch.running();
        }
        Ok(true)
    }

    fn set_phase(&mut self, phase: Phase) -> Native<()> {
        if phase == Phase::Paused {
            self.render.enable(false)?;
            self.output.clear();
            self.paused = true;
        } else if self.paused {
            let output_error = |e| {
                format!("Could not start computer audio. Check the Windows default output. {e}")
            };
            self.render.prepare().map_err(output_error)?;
            if !self.still_sharing()? {
                return Err("The call ended while computer audio was starting.".into());
            }
            self.render.enable(true).map_err(output_error)?;
            self.paused = false;
        }
        // Muting the microphone leaves queued computer sound in order.
        self.mic.clear();
        self.muted_at = Instant::now();
        self.muted_frames = 0;
        Ok(())
    }

    fn push_mic(&mut self, bytes: &[u8]) -> Native<bool> {
        self.mic.extend(
            bytes
                .chunks_exact(2)
                .map(|p| i16::from_le_bytes([p[0], p[1]])),
        );
        Ok(true)
    }

    fn poll(&mut self, phase: Phase) -> Native<Output> {
        if !self.still_sharing()? {
            return Ok(Output::Ended);
        }
        if phase == Phase::Paused {
            return Ok(Output::Waiting);
        }
        if self.checked.elapsed() >= Duration::from_secs(1) {
            self.render.check()?;
            self.checked = Instant::now();
        }
        // No system audio packets are expected while Windows has no playback.
        for _ in 0..64 {
            let Some(packet) = self.render.packet()? else {
                break;
            };
            self.output.extend(
                packet
                    .chunks_exact(2)
                    .map(|p| i16::from_le_bytes([p[0], p[1]])),
            );
            if self.output.len() > RATE as usize {
                return Err("Computer sound lost sync. Check the saved audio.".into());
            }
        }
        if phase == Phase::Muted {
            let elapsed =
                (self.muted_at.elapsed().as_nanos() * RATE as u128 / 1_000_000_000) as u64;
            let due = elapsed.saturating_sub(self.muted_frames);
            if due < RATE / 100 {
                return Ok(Output::Waiting);
            }
            let frames = due.min(RATE / 25);
            self.mic.resize(frames as usize, 0);
            self.muted_frames += frames;
        }
        if self.mic.is_empty() {
            return Ok(Output::Waiting);
        }
        let (bytes, peak) = combine(&mut self.output, &self.mic);
        self.mic.clear();
        Ok(Output::Audio(bytes, peak))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct SilentOutput;
    impl Input for SilentOutput {
        fn enable(&mut self, _: bool) -> Native<()> {
            Ok(())
        }
        fn packet(&mut self) -> Native<Option<Vec<u8>>> {
            Ok(None)
        }
        fn check(&self) -> Native<()> {
            Ok(())
        }
    }

    #[test]
    fn microphone_toggles_preserve_queued_remote_speech_but_pause_discards_it() {
        let mut mix = Computer::new(SilentOutput);
        mix.set_phase(Phase::Recording).unwrap();
        mix.output.extend([2400, -3200]);
        mix.push_mic(&9000i16.to_le_bytes()).unwrap();
        mix.set_phase(Phase::Muted).unwrap();
        assert!(mix.mic.is_empty());
        assert_eq!(mix.output.len(), 2);
        mix.set_phase(Phase::Recording).unwrap();
        mix.push_mic(&[0; 4]).unwrap();
        let Output::Audio(pcm, _) = mix.poll(Phase::Recording).unwrap() else {
            panic!("no audio")
        };
        assert_eq!(
            pcm,
            [1200i16.to_le_bytes(), (-1600i16).to_le_bytes()].concat()
        );
        mix.output.push_back(7000);
        mix.set_phase(Phase::Paused).unwrap();
        mix.set_phase(Phase::Recording).unwrap();
        assert!(mix.output.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn a_different_verified_call_or_lobby_ends_even_manually_accepted_capture() {
        use super::super::{MeetBrowser, Provider};
        for provider in [Provider::Meet, Provider::Teams, Provider::Zoom] {
            let active = |key| Observation::Active {
                key,
                scope: 42,
                window: 7,
                provider,
                browser: Some(MeetBrowser::Chrome),
            };
            assert_eq!(call_state(active(7), 7), CallState::Verified);
            assert_eq!(call_state(active(8), 7), CallState::Stop);
        }
        assert_eq!(call_state(Observation::Lobby, 7), CallState::Stop);
        assert_eq!(
            call_state(
                Observation::Ended {
                    key: 42,
                    browser: None
                },
                7
            ),
            CallState::Stop
        );
        assert_eq!(
            call_state(
                Observation::Other {
                    browser: MeetBrowser::Chrome
                },
                7
            ),
            CallState::Uncertain
        );
        assert_eq!(call_state(Observation::Unknown, 7), CallState::Uncertain);
    }

    #[cfg(windows)]
    #[test]
    fn startup_needs_a_fresh_positive_reading_in_both_modes() {
        for strict in [false, true] {
            for initial in [None, Some(Instant::now() - Duration::from_secs(4))] {
                let (tx, rx) = std::sync::mpsc::sync_channel(1);
                tx.send(initial).unwrap();
                assert!(CallWatch::attach(rx, strict).is_err());
            }
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            let now = Instant::now();
            tx.send(Some(now)).unwrap();
            let mut watch = CallWatch::attach(rx, strict).unwrap();
            assert_eq!(watch.last_verified, strict.then_some(now));
            tx.send(None).unwrap();
            assert!(watch.running().unwrap());
            drop(tx);
            assert!(!watch.running().unwrap());
        }
    }

    #[test]
    fn high_resolution_pcm_and_fractional_packet_boundaries_preserve_the_timeline() {
        let mut pcm = Downmix::new(16000, 1, 24, false, 3).unwrap();
        assert_eq!(pcm.convert(&[0, 0, 128, 255, 255, 127]), [0, 128, 255, 127]);
        let input: Vec<_> = (0..44_100).flat_map(|i| (i as i16).to_le_bytes()).collect();
        let mut split = Downmix::new(44_100, 1, 16, false, 2).unwrap();
        let chunks: Vec<u8> = input
            .chunks(274)
            .flat_map(|bytes| split.convert(bytes))
            .collect();
        assert_eq!(chunks.len(), 32_000);
        assert_eq!(
            chunks,
            Downmix::new(44_100, 1, 16, false, 2)
                .unwrap()
                .convert(&input)
        );
    }

    #[cfg(windows)]
    #[test]
    fn no_recording_if_the_call_window_closed_during_startup() {
        for strict in [false, true] {
            let mut mix = Computer::new(SilentOutput);
            assert!(mix.follow(0, 42, strict).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_full_queue_cannot_delay_a_call_switch_during_device_setup() {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let publish = |state| CallWatch::publish(&tx, state, Instant::now());
        assert!(publish(CallState::Verified));
        let mut watch = CallWatch::attach(rx, true).unwrap();
        assert!(publish(CallState::Verified));
        assert!(publish(CallState::Uncertain));
        assert!(publish(CallState::Verified));
        assert!(!publish(CallState::Stop));
        drop(tx);
        assert!(!watch.running().unwrap());
    }

    #[cfg(windows)]
    #[test]
    fn hangup_while_opening_output_prevents_enabling_render() {
        struct SlowOpen(Option<std::sync::mpsc::SyncSender<Option<Instant>>>);
        impl Input for SlowOpen {
            fn prepare(&mut self) -> Native<()> {
                drop(self.0.take());
                Ok(())
            }
            fn enable(&mut self, _: bool) -> Native<()> {
                panic!("call already ended")
            }
            fn packet(&mut self) -> Native<Option<Vec<u8>>> {
                panic!("no samples expected")
            }
            fn check(&self) -> Native<()> {
                Ok(())
            }
        }
        for phase in [Phase::Recording, Phase::Muted] {
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            tx.send(Some(Instant::now())).unwrap();
            let mut mix = Computer::new(SlowOpen(Some(tx)));
            mix.watch = Some(CallWatch::attach(rx, false).unwrap());
            assert!(mix.still_sharing().unwrap());
            assert!(mix.set_phase(phase).is_err());
            assert!(mix.paused);
        }
    }

    #[cfg(windows)]
    #[test]
    fn queued_verification_cannot_override_hangup_at_mic_preflight() {
        let (tx, updates) = std::sync::mpsc::sync_channel(1);
        let mut mix = Computer::new(SilentOutput);
        mix.watch = Some(CallWatch {
            updates,
            last_verified: Some(Instant::now()),
        });
        tx.send(Some(Instant::now())).unwrap();
        drop(tx);
        assert!(!mix.still_sharing().unwrap());
        assert!(matches!(mix.poll(Phase::Recording).unwrap(), Output::Ended));
    }

    #[cfg(windows)]
    #[test]
    fn automatic_capture_needs_recent_confirmation_even_if_scanning_stalls() {
        let (tx, updates) = std::sync::mpsc::sync_channel(1);
        let mut watch = CallWatch {
            updates,
            last_verified: Some(Instant::now()),
        };
        tx.send(None).unwrap();
        assert!(watch.running().unwrap());
        watch.last_verified = Some(Instant::now() - Duration::from_secs(31));
        assert!(watch.running().is_err());
        tx.send(Some(Instant::now())).unwrap();
        assert!(watch.running().unwrap());
        // A delayed negative sample cannot keep automatic recording alive.
        watch.last_verified = Some(Instant::now() - Duration::from_secs(30));
        tx.send(None).unwrap();
        assert!(watch.running().is_err());
        // A manual start can stay active when switching tabs to present.
        watch.last_verified = None;
        tx.send(Some(Instant::now())).unwrap();
        assert!(watch.running().unwrap());
        assert_eq!(watch.last_verified, None);
        drop(tx);
        assert!(!watch.running().unwrap());
    }
    #[test]
    fn output_uses_native_format_and_keeps_fractional_frames_across_packets() {
        for rate in [44_100, 48_000, 96_000] {
            let mut format = Downmix::new(rate, 2, 32, true, 8).unwrap();
            let mut data = Vec::new();
            for _ in 0..rate {
                data.extend(0.25f32.to_le_bytes());
                data.extend(0.75f32.to_le_bytes());
            }
            let samples: Vec<_> = data
                .chunks(137 * 8)
                .flat_map(|b| format.convert(b))
                .collect();
            assert_eq!(samples.len(), 32_000);
            assert!(samples
                .chunks_exact(2)
                .all(|b| i16::from_le_bytes([b[0], b[1]]) == 16384));
        }
    }
    #[test]
    fn pcm_endpoints_and_bad_formats() {
        for bits in [16, 24, 32] {
            let n = bits / 8;
            let mut format = Downmix::new(48_000, 1, bits, false, n).unwrap();
            let frame = &i32::MIN.to_le_bytes()[4 - n as usize..];
            assert_eq!(format.convert(&frame.repeat(3)), i16::MIN.to_le_bytes());
        }
        assert!(Downmix::new(48_000, 2, 32, true, 2).is_err());
        assert!(Downmix::new(0, 2, 32, true, 8).is_err());
        assert!(Downmix::new(48_000, 0, 32, true, 0).is_err());
    }
    #[test]
    fn silence_and_device_drift_do_not_build_up_delay() {
        let mut backlog = VecDeque::new();
        assert_eq!(
            combine(&mut backlog, &[2000; 160]).0,
            1000i16.to_le_bytes().repeat(160)
        );
        // Two hours of 10 ms input packets, with a faster output device.
        let blocks = if cfg!(debug_assertions) {
            30_000
        } else {
            720_000
        };
        for n in 0..blocks {
            backlog.extend(std::iter::repeat_n(1200, 160 + usize::from(n % 20 == 0)));
            let (block, peak) = combine(&mut backlog, &[400; 160]);
            assert_eq!(block.len(), 320);
            assert_eq!(i16::from_le_bytes([block[0], block[1]]), 800);
            assert!(peak > 0.03);
            assert!(backlog.len() <= 1600);
        }
        let (muted, _) = combine(&mut VecDeque::from([32767i16; 160]), &[0; 160]);
        assert_eq!(&muted[0..2], &16383i16.to_le_bytes());
    }
}
