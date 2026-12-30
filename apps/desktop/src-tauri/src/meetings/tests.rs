use super::*;
use std::fs;

#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
#[ignore = "Needs isolated VAAK_SPEECH_QA with Whisper Base, runtime and bundled sample as fixture.wav"]
fn base_meeting_clip_smoke() {
    let dir = std::path::PathBuf::from(std::env::var_os("VAAK_SPEECH_QA").unwrap());
    let input = fs::read(dir.join("fixture.wav")).unwrap();
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(&dir, &id, "Bundled speech sample").unwrap();
    track.silence(RATE).unwrap();
    track.push(&input[44..]).unwrap();
    let end = track.frames;
    track.silence(RATE).unwrap();
    track.finish(false).unwrap();

    let audio = speech_window(&dir, &id, RATE, end).unwrap();
    assert_eq!(audio, input);
    let text = tauri::async_runtime::block_on(crate::device::run(&dir, "base", audio)).unwrap();
    println!("Base, {} frames: {text}", end - RATE);
    assert!(text.to_lowercase().contains("wizard"));
    let mut data = library::new_transcript(&dir, &id, RATE, end, "base".into(), None).unwrap();
    data.parts.push(library::TranscriptPart {
        start_frame: RATE,
        end_frame: end,
        text,
    });
    library::save_transcript(&dir, &id, &data).unwrap();
    assert_eq!(
        library::load_transcript(&dir, &id, RATE, end).unwrap(),
        Some(data)
    );
    library::delete(&dir, &id).unwrap();
}

#[cfg(windows)]
#[test]
fn chrome_picker_ignores_other_chromium_browsers_and_requires_an_absolute_path() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let local = root.join("Local");
    let system = root.join("Program Files");
    let other = local.join(r"BrowserOS\BrowserOS\Application\chrome.exe");
    let google = system.join(r"Google\Chrome\Application\chrome.exe");
    let per_user = local.join(r"Google\Chrome\Application\chrome.exe");
    let resolve = || google_chrome_path([system.clone(), local.clone()]);
    for file in [&other, &per_user, &google] {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, []).unwrap();
    }
    assert_eq!(resolve().as_ref(), Some(&google));
    fs::remove_file(google).unwrap();
    assert_eq!(resolve().as_ref(), Some(&per_user));
    fs::remove_file(per_user).unwrap();
    assert_eq!(resolve(), None);
    assert_eq!(google_chrome_path([PathBuf::from(".")]), None);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn only_a_saved_meeting_with_no_tab_signal_warns() {
    let mut status = Status::default();
    assert!(status.tab_warning().is_none());
    status.tab_level = Some(0.);
    assert!(status.tab_warning().is_none());
    status.frames = RATE;
    assert!(status.tab_warning().is_some());
    status.heard_tab = true;
    status.poll();
    assert!(status.tab_warning().is_none());
}

// Exercise the actual local picker, socket, mixer, capture loop and WAV writer together.
#[test]
#[ignore = "Requires Python Playwright and Chrome or Edge. Synthetic audio only."]
fn meet_tab_end_to_end() {
    exercise_browser(false, false, false);
}

#[test]
#[ignore = "Offline synthetic tab, brief recorder-thread stall while both sources keep producing."]
fn meet_tab_backlog() {
    exercise_browser(false, true, false);
}

#[test]
#[ignore = "Two wall-clock hours of isolated browser audio. Synthetic sources only."]
fn meet_tab_two_hour_soak() {
    exercise_browser(true, false, false);
}

fn connect_fixture(recorder: &Recorder, mic: &impl Input, child: &mut std::process::Child) -> Tab {
    use std::io::Write;
    std::thread::scope(|scope| {
        // Poll like the control window while the tester activates the isolated fixture.
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let owner = recorder;
        scope.spawn(move || {
            while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) =
                rx.recv_timeout(Duration::from_millis(500))
            {
                owner.lock().heartbeat = Some(Instant::now());
            }
        });
        let result = Tab::connect(recorder, mic, |url| {
            writeln!(child.stdin.take().unwrap(), "{url}")?;
            Ok(())
        });
        drop(tx);
        result.unwrap().expect("No controlled tab was selected")
    })
}

#[cfg(windows)]
#[test]
#[ignore = "Press the toolbar shortcut in the isolated Chromium test profile. Synthetic sources only."]
fn paired_toolbar_end_to_end() {
    exercise_browser(false, false, true);
}

fn exercise_browser(soak: bool, simulate_stall: bool, toolbar: bool) {
    use std::process::{Command, Stdio};
    struct TestMic(Instant, bool);
    impl Input for TestMic {
        fn check(&self) -> Native<()> {
            Ok(())
        }
        fn enable(&mut self, _: bool) -> Native<()> {
            self.0 = Instant::now();
            Ok(())
        }
        fn packet(&mut self) -> Native<Option<Vec<u8>>> {
            if std::mem::take(&mut self.1) {
                std::thread::sleep(Duration::from_millis(1100));
            }
            if self.0.elapsed() < Duration::from_millis(10) {
                return Ok(None);
            }
            self.0 += Duration::from_millis(10);
            Ok(Some(
                (0..160)
                    .flat_map(|n| {
                        (((std::f32::consts::TAU * n as f32 / 40.).sin() * 2000.) as i16)
                            .to_le_bytes()
                    })
                    .collect(),
            ))
        }
    }
    let id = Uuid::new_v4().to_string();
    let root = std::env::temp_dir().join(&id);
    let recorder = Recorder::default();
    recorder.reserve(&id, true).unwrap();
    recorder.acknowledge(&id, true).unwrap();
    let mut mic = TestMic(Instant::now(), simulate_stall);
    let (mut child, mut tab) = if toolbar {
        #[cfg(windows)]
        {
            extension::fixture(&recorder.bridge)
        }
        #[cfg(not(windows))]
        unreachable!()
    } else {
        let mut child = Command::new("python")
            .args(["-B", "-u"])
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../tools/meetings/check_meet.py"
            ))
            .args(soak.then_some("--soak"))
            .args(simulate_stall.then_some("--desktop-stop"))
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let tab = connect_fixture(&recorder, &mic, &mut child);
        (child, tab)
    };
    let mut track = Track::new(&root, &id, "Synthetic Meet").unwrap();
    let started = Instant::now();
    recorder.lock().heartbeat = Some(Instant::now());
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| capture(&recorder, &mut mic, &mut track, Some(&mut tab)));
        if soak {
            let mut report = 0;
            while !worker.is_finished() {
                let elapsed = started.elapsed().as_secs();
                if elapsed > 7500 {
                    recorder.shutdown(false);
                    panic!("Recording did not stop at the duration limit");
                }
                {
                    let mut owner = recorder.lock();
                    owner.heartbeat = Some(Instant::now());
                    if elapsed >= report {
                        println!(
                            "elapsed={elapsed}s frames={} heard_tab={} unpaired_frames={}",
                            owner.status.frames,
                            owner.status.heard_tab,
                            owner.status.tab_gap_frames
                        );
                        report += 60;
                    }
                }
                std::thread::sleep(Duration::from_millis(500));
            }
            let outcome = worker.join().unwrap();
            println!(
                "Captured tab gap frames={}",
                recorder.lock().status.tab_gap_frames
            );
            outcome.unwrap();
            return;
        }
        let change = |action| {
            let (tx, mut rx) = oneshot::channel();
            recorder.lock().pending = Some((action, tx));
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                if let Ok(reply) = rx.try_recv() {
                    break reply.unwrap();
                }
                if Instant::now() > deadline || worker.is_finished() {
                    recorder.shutdown(false);
                    panic!("No response to meeting control");
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        };
        let wait = |frames| {
            let deadline = Instant::now() + Duration::from_secs(5);
            while recorder.lock().status.frames < frames {
                if Instant::now() > deadline || worker.is_finished() {
                    recorder.shutdown(false);
                    panic!("No audio at frame {frames}");
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        wait(2 * RATE);
        let muted = change(Action::Mute);
        wait(muted.frames + RATE);
        let paused = change(Action::Pause);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(recorder.lock().status.frames, paused.frames);
        assert_eq!(change(Action::Resume).phase, Phase::Muted);
        wait(paused.frames + RATE / 2);
        let unmuted = change(Action::Unmute);
        if toolbar || simulate_stall {
            wait(unmuted.frames + 2 * RATE);
            recorder.shutdown(false);
        }
        worker.join().unwrap().unwrap();
    });
    let elapsed = started.elapsed().as_secs_f64();
    let status = recorder.lock().status.clone();
    track.mark_audio_warnings(&status);
    track.finish(false).unwrap();
    if simulate_stall {
        // Automatic stops can have packets in flight while the desktop finalizes the WAV.
        std::thread::sleep(Duration::from_millis(300));
    }
    tab.notice(status.tab_save_notice());
    drop(tab);
    let success = child.wait().unwrap().success();
    let (path, recording) = library::saved(&root, &id).unwrap();
    let bytes = fs::read(path).unwrap();
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
    assert!(status.heard_tab);
    assert_eq!(recording.tab_gap, status.tab_gap_frames != 0);
    assert!(recording.frames >= RATE * 4);
    let level = |start: u64, hz: f64| {
        let start = 44 + 2 * start as usize;
        let mut re = 0.;
        let mut im = 0.;
        for (n, pair) in bytes[start..start + RATE as usize]
            .chunks_exact(2)
            .enumerate()
        {
            let s = f64::from(i16::from_le_bytes([pair[0], pair[1]]));
            let phase = std::f64::consts::TAU * hz * n as f64 / RATE as f64;
            re += phase.cos() * s;
            im += phase.sin() * s;
        }
        re.hypot(im) * 4. / RATE as f64
    };
    if soak {
        println!(
            "elapsed={elapsed:.2}s frames={} bytes={}",
            recording.frames,
            bytes.len()
        );
        assert_eq!(recording.frames, MAX_FRAMES);
        assert_eq!(bytes.len() as u64, 44 + MAX_FRAMES * 2);
        assert!((elapsed - 7200.).abs() < 30.);
        let mut failures = 0;
        for second in 1..7200 {
            let at = second * RATE;
            let (a, b, c) = (level(at, 400.), level(at, 800.), level(at, 1400.));
            let bad = a < 200. || b < 30. || c >= 10.;
            if second % 600 == 0 || second == 7199 || (bad && failures < 10) {
                println!("second={second} mic={a:.2} remote={b:.2} unrelated={c:.2}");
            }
            failures += usize::from(bad);
        }
        println!("7199 half-second windows, {failures} outside thresholds");
        // Sampling only half of each second can miss thousands of short gaps.
        // Keep both measurements, even when the duration and sampled tones pass.
        assert_eq!(
            (failures, status.tab_gap_frames),
            (0, 0),
            "Incomplete tab audio: {failures} bad windows and {:.3} s with mic alone",
            status.tab_gap_frames as f64 / RATE as f64
        );
        assert!(success, "The browser did not confirm the automatic stop");
        return;
    }
    assert!(success, "The browser did not confirm the save");
    assert_eq!(
        status.tab_gap_frames, 0,
        "Mic-only intervals in a continuous test stream"
    );
    for (label, start, muted) in [
        ("both", RATE, false),
        ("mic muted", RATE * 9 / 4, true),
        ("resumed", recording.frames - RATE * 3 / 4, false),
    ] {
        let (a, b, c) = (level(start, 400.), level(start, 800.), level(start, 1400.));
        println!("{label} mic={a:.2}, remote={b:.2}, unrelated={c:.2}");
        assert!(if muted { a < 10. } else { a > 200. });
        assert!(b > 30. && c < 10.);
    }
}

#[cfg(windows)]
#[test]
#[ignore = "Uses Windows audio output with a silent synthetic WAV. No input is opened."]
fn silent_playback_survives_caller_thread_changes() {
    let root = std::env::temp_dir().join(format!("mci-{}", std::process::id()));
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(&root, &id, "Silence").unwrap();
    track.silence(3 * RATE).unwrap();
    track.finish(false).unwrap();
    let (wav, _) = library::saved(&root, &id).unwrap();
    windows_audio::play(&wav, 500, Some(2300)).unwrap();
    std::thread::sleep(Duration::from_millis(120));
    let observed = std::thread::spawn(windows_audio::position).join().unwrap();
    std::thread::spawn(windows_audio::stop)
        .join()
        .unwrap()
        .unwrap();
    // Opening the same alias again also verifies that Stop released it.
    windows_audio::play(&wav, 0, None).unwrap();
    windows_audio::stop().unwrap();
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
    // A timed-out request may have already closed the alias on the worker.
    windows_audio::stop().unwrap();
    assert!(windows_audio::position().is_err());
    assert!((8000..36800).contains(&observed.unwrap().unwrap()));
}

#[test]
fn wav_commit_crash_recovery_and_bounded_export() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&root).unwrap();
    let id = Uuid::new_v4().to_string();
    let mut wav = library::Track::new(&root, &id, "Test").unwrap();
    wav.push(&[1, 2, 3, 4]).unwrap();
    assert!(library::list(&root, Some(&id)).unwrap().is_empty());
    wav.silence(16000).unwrap();
    wav.finish(false).unwrap();
    let saved = library::rename(&root, &id, "नाम").unwrap();
    assert_eq!(saved.title, "नाम");
    assert_eq!(saved.frames, 16002);
    assert!(!saved.recovered);
    let export = library::export(&root, &id, &root, None, None).unwrap();
    let bytes = fs::read(&export).unwrap();
    assert_eq!(&bytes[..4], b"RIFF");
    assert_eq!(&bytes[44..48], &[1, 2, 3, 4]);
    let peaks = library::waveform(&root, &id).unwrap();
    assert_eq!(peaks.len(), 160);
    assert_eq!(peaks[0], 1027);
    assert!(peaks[1..].iter().all(|p| *p == 0));
    assert!(library::waveform(&root, "../outside").is_err());
    assert_eq!(&bytes[24..28], &16000u32.to_le_bytes());
    assert!(bytes[48..].iter().all(|n| *n == 0));
    assert_eq!(bytes.len(), 44 + 2 * 16002);
    assert!(library::delete(&root, "../outside").is_err());
    library::delete(&root, &id).unwrap();
    assert!(export.exists());
    fs::remove_file(export).unwrap();

    let mut partial = library::Track::new(&root, &id, "Partial").unwrap();
    partial.push(&[42, 0, 43, 0]).unwrap();
    drop(partial);
    for _ in 0..2 {
        let found = library::list(&root, None).unwrap();
        assert_eq!(found.len(), 1);
        assert!(found[0].recovered);
        assert_eq!(found[0].frames, 2);
    }
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn export_includes_only_requested_frames_and_rejects_incomplete_ranges() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(&root, &id, "Range").unwrap();
    track.push(&[99, 0, 11, 0, 22, 0, 88, 0]).unwrap();
    track.finish(false).unwrap();
    for (start, end) in [
        (None, Some(3)),
        (Some(1), None),
        (Some(2), Some(2)),
        (Some(3), Some(1)),
        (Some(1), Some(5)),
        (Some(0), Some(u64::MAX)),
    ] {
        assert!(library::export(&root, &id, &root, start, end).is_err());
    }
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    for (start, end, expected) in [(1, 3, &[11, 0, 22, 0][..]), (3, 4, &[88, 0][..])] {
        let path = library::export(&root, &id, &root, Some(start), Some(end)).unwrap();
        let bytes = fs::read(&path).unwrap();
        assert_eq!(&bytes[44..], expected);
        assert_eq!(&bytes[4..8], &((bytes.len() - 8) as u32).to_le_bytes());
        assert_eq!(&bytes[40..44], &(expected.len() as u32).to_le_bytes());
        fs::remove_file(path).unwrap();
    }
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn preview_rounds_inward_and_never_falls_back_to_unbounded_playback() {
    assert_eq!(playback_window(100, 17, Some(81)).unwrap(), (2, Some(5)));
    assert_eq!(playback_window(100, 17, None).unwrap(), (1, None));
    for (start, end) in [
        (0, 15),
        (17, 32),
        (70, 69),
        (30, 30),
        (1, 101),
        (99, u64::MAX),
    ] {
        assert!(playback_window(100, start, Some(end)).is_err());
    }
    assert!(playback_window(100, 100, None).is_err());
}

#[test]
fn meeting_commands_have_one_authorized_window() {
    for name in [
        "devices",
        "start",
        "control",
        "status",
        "list",
        "waveform",
        "delete",
        "rename",
        "export",
        "play",
        "stop_playback",
        "acknowledge",
        "busy",
        "prompts",
        "set_prompts",
        "open_detected",
        "dismiss_offer",
        "capsule_status",
        "capsule_control",
    ] {
        let command = format!("meeting_{name}");
        let capsule = matches!(
            name,
            "acknowledge"
                | "busy"
                | "capsule_status"
                | "capsule_control"
                | "open_detected"
                | "dismiss_offer"
        );
        for window in ["main", "voice-capsule", "unknown"] {
            assert_eq!(
                crate::commands::ensure_command_allowed_for_window(&command, window).is_ok(),
                window == if capsule { "voice-capsule" } else { "main" }
            );
        }
    }
}

#[test]
fn pause_resume_and_mic_controls_only_allow_valid_transitions() {
    use Phase::*;
    for previous in [Recording, Muted] {
        for phase in [Idle, Starting, Recording, Paused, Muted, Stopping] {
            // Stop has its own id-checked path and must not pass through the mixer.
            let controls = [
                Action::Pause,
                Action::Resume,
                Action::Mute,
                Action::Unmute,
                Action::Stop,
            ];
            let expected = match phase {
                Recording => [Some(Paused), None, Some(Muted), None, None],
                Muted => [Some(Paused), None, None, Some(Recording), None],
                Paused => [None, Some(previous), None, None, None],
                Idle | Starting | Stopping => [None; 5],
            };
            assert_eq!(
                controls.map(|action| transition(phase, action, previous)),
                expected,
                "while {phase:?} after {previous:?}"
            );
        }
    }
}

#[test]
fn reservation_blocks_both_shortcuts_until_key_release() {
    let recorder = Recorder::default();
    assert!(recorder.hotkey(true));
    assert!(recorder.reserve("test", true).is_err());
    assert!(recorder.hotkey(false));
    assert!(recorder.reserve("test", false).is_err());
    recorder.reserve("test", true).unwrap();
    assert!(recorder.reserve("other", true).is_err());
    assert!(!recorder.hotkey(true));
    recorder.lock().status = Status::default();
    assert!(!recorder.hotkey(true));
    recorder.hotkey(false);
    assert!(recorder.hotkey(true));
}

#[test]
fn capsule_ack_cannot_be_replayed_or_bypass_cancel() {
    let recorder = Recorder::default();
    recorder.reserve("current", true).unwrap();
    assert!(recorder.acknowledge("stale", true).is_err());
    assert!(recorder.stop(Some("stale")).is_err());
    recorder.acknowledge("current", false).unwrap();
    assert!(recorder.acknowledge("current", true).is_err());
    assert!(recorder.wait_for_capsule().is_err());
    recorder.stop(Some("current")).unwrap();
    assert!(recorder.acknowledge("current", true).is_err());
    assert!(recorder.wait_for_capsule().is_err());
}

#[test]
fn losing_the_main_view_cancels_recording_until_the_worker_finishes() {
    let recorder = Recorder::default();
    recorder.shutdown(false);
    assert_eq!(recorder.lock().status.phase, Phase::Idle);
    for phase in [
        Phase::Starting,
        Phase::Recording,
        Phase::Muted,
        Phase::Paused,
    ] {
        let recorder = Recorder::default();
        recorder.reserve("active", true).unwrap();
        recorder.acknowledge("active", true).unwrap();
        recorder.lock().status.phase = phase;
        recorder.shutdown(false);
        assert_eq!(recorder.lock().status.phase, Phase::Stopping);
        assert!(!recorder.lock().permit_start().unwrap());
        assert!(recorder.reserve("new", true).is_err());
    }
}

#[test]
fn stop_during_microphone_setup_prevents_start_resume_and_unmute() {
    struct Cancel<'a>(&'a Recorder);
    impl Input for Cancel<'_> {
        fn prepare(&mut self) -> Native<()> {
            self.0.stop(None)?;
            Ok(())
        }
        fn enable(&mut self, _: bool) -> Native<()> {
            panic!("Opened after stop")
        }
        fn packet(&mut self) -> Native<Option<Vec<u8>>> {
            unreachable!()
        }
        fn check(&self) -> Native<()> {
            Ok(())
        }
    }
    for phase in [Phase::Starting, Phase::Paused, Phase::Muted] {
        let r = Recorder::default();
        r.reserve("id", true).unwrap();
        assert!(set_input(&r, &mut FakeMic::default(), true, None).is_err());
        r.acknowledge("id", true).unwrap();
        r.lock().status.phase = phase;
        assert!(!set_input(&r, &mut Cancel(&r), true, None).unwrap());
    }
}

#[cfg(windows)]
#[test]
fn locked_partial_does_not_hide_saved_audio_or_prevent_safe_delete() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let first = Uuid::new_v4().to_string();
    let second = Uuid::new_v4().to_string();
    for id in [&first, &second] {
        let mut track = Track::new(&root, id, "Saved").unwrap();
        track.push(&[9, 0]).unwrap();
        if id == &first {
            track.finish(false).unwrap();
        }
    }
    let file = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(root.join(&second).join("audio.part"))
        .unwrap();
    assert_eq!(library::list(&root, None).unwrap().len(), 1);
    drop(file);
    assert_eq!(library::list(&root, None).unwrap().len(), 2);
    let extra = root.join(&first).join("unrelated.tmp");
    fs::write(&extra, "preserve").unwrap();
    assert!(library::delete(&root, &first).is_err());
    assert!(library::saved(&root, &first).is_ok());
    fs::remove_file(extra).unwrap();
    fs::write(
        root.join(&first).join(format!("{}.tmp", Uuid::new_v4())),
        "title",
    )
    .unwrap();
    library::delete(&root, &first).unwrap();
    library::delete(&root, &second).unwrap();
    fs::remove_dir(root).unwrap();
}

#[cfg(windows)]
#[test]
#[ignore = "Opens isolated Chrome or Edge windows. Uses synthetic tones and a fake microphone."]
fn guarded_browser_capture() {
    use std::process::{Command, Stdio};
    let browser = match std::env::var("VAAK_MEET_TEST_BROWSER").as_deref() {
        Ok("msedge") => MeetBrowser::Edge,
        _ => MeetBrowser::Chrome,
    };
    for case in ["wrong", "leave", "navigate", "replace"] {
        let recorder = Recorder::default();
        let id = Uuid::new_v4().to_string();
        let root = std::env::temp_dir().join(&id);
        recorder.reserve(&id, true).unwrap();
        recorder.acknowledge(&id, true).unwrap();
        let mut mic = FakeMic::default();
        let mut child = Command::new("python")
            .args([
                "-B",
                "-u",
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../tools/meetings/check_window.py"
                ),
                case,
            ])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let mut tab = connect_fixture(&recorder, &mic, &mut child);
        recorder.lock().heartbeat = Some(Instant::now());
        let verified = tab.verify(&recorder, browser, None);
        if case == "wrong" {
            assert!(verified.is_err());
            assert!(mic.opened.is_empty());
            assert!(!root.exists());
        } else {
            assert!(verified.unwrap());
            let mut track = Track::new(&root, &id, "Offline call fixture").unwrap();
            capture(&recorder, &mut mic, &mut track, Some(&mut tab)).unwrap();
            assert!(
                recorder.lock().status.error.is_some(),
                "guard did not stop the recording"
            );
            tab.notice("ended");
            assert!(recorder.lock().status.heard_tab);
            assert!(
                (RATE / 2..2 * RATE).contains(&track.frames),
                "bad stop boundary: {}",
                track.frames
            );
            track.finish(false).unwrap();
            let (wav, _) = library::saved(&root, &id).unwrap();
            let data = fs::read(wav).unwrap();
            library::delete(&root, &id).unwrap();
            fs::remove_dir(root).unwrap();
            // Even a short interval with the distinctive new-page tone should fail.
            let peak = |freq: f64| {
                data[44..]
                    .chunks_exact(640)
                    .map(|block| {
                        let (mut re, mut im) = (0., 0.);
                        for (i, bytes) in block.chunks_exact(2).enumerate() {
                            let amplitude = f64::from(i16::from_le_bytes([bytes[0], bytes[1]]));
                            let angle = std::f64::consts::TAU * freq * i as f64 / RATE as f64;
                            re += amplitude * angle.cos();
                            im += amplitude * angle.sin();
                        }
                        re.hypot(im) / 160.
                    })
                    .fold(0., f64::max)
            };
            println!(
                "{case} 800Hz call {:.1}, 2100Hz next page {:.1}",
                peak(800.),
                peak(2100.)
            );
            assert!(peak(800.) > 1000. && peak(2100.) < 500.);
        }
        assert!(child.wait().unwrap().success());
    }
}

#[test]
fn computer_capture_records_both_sources_and_respects_mute_and_pause() {
    struct Ticks(Instant, i16, bool);
    impl Input for Ticks {
        fn check(&self) -> Native<()> {
            Ok(())
        }
        fn enable(&mut self, on: bool) -> Native<()> {
            self.0 = Instant::now();
            self.2 = on;
            Ok(())
        }
        fn packet(&mut self) -> Native<Option<Vec<u8>>> {
            assert!(self.2);
            if self.0.elapsed() < Duration::from_millis(10) {
                return Ok(None);
            }
            self.0 += Duration::from_millis(10);
            Ok(Some(self.1.to_le_bytes().repeat(160)))
        }
    }
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let recorder = Recorder::default();
    recorder.reserve(&id, true).unwrap();
    recorder.acknowledge(&id, true).unwrap();
    let mut wav = Track::new(&root, &id, "Computer test").unwrap();
    let mut mic = Ticks(Instant::now(), 3000, false);
    let mut computer = computer_audio::Computer::new(Ticks(Instant::now(), 1200, false));
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| capture(&recorder, &mut mic, &mut wav, Some(&mut computer)));
        let deadline = Instant::now() + Duration::from_secs(5);
        let wait = || {
            if Instant::now() > deadline {
                recorder.shutdown(false);
                panic!("native computer audio stalled");
            }
            std::thread::sleep(Duration::from_millis(3));
        };
        let advance = |after| {
            while recorder.lock().status.frames < after + 2400 {
                wait();
            }
        };
        let change = |action| {
            let (tx, mut rx) = oneshot::channel();
            recorder.lock().pending = Some((action, tx));
            loop {
                match rx.try_recv() {
                    Ok(ack) => break ack.unwrap(),
                    Err(oneshot::error::TryRecvError::Empty) => wait(),
                    Err(_) => panic!("capture thread exited"),
                }
            }
        };
        advance(0);
        assert!(recorder.lock().status.heard_tab);
        let muted = change(Action::Mute);
        advance(muted.frames);
        let paused = change(Action::Pause);
        std::thread::sleep(Duration::from_millis(80));
        assert_eq!(recorder.lock().status.frames, paused.frames);
        let resumed = change(Action::Resume);
        assert_eq!(resumed.phase, Phase::Muted);
        advance(resumed.frames);
        assert_eq!(recorder.lock().status.level, 0.);
        let normal = change(Action::Unmute);
        advance(normal.frames);
        recorder.stop(Some(&id)).unwrap();
        worker.join().unwrap().unwrap();
    });
    wav.finish(false).unwrap();
    let (path, _) = library::saved(&root, &id).unwrap();
    let data = fs::read(path).unwrap();
    let samples: Vec<_> = data[44..]
        .chunks_exact(2)
        .map(|p| i16::from_le_bytes([p[0], p[1]]))
        .collect();
    assert!(samples.iter().filter(|&&v| v == 2100).count() >= 2400);
    assert!(samples.iter().filter(|&&v| v == 600).count() >= 2400);
    assert!(samples[..2400].contains(&2100));
    assert!(samples[samples.len() - 2400..].contains(&2100));
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn unavailable_output_fails_before_mic_packets_and_never_falls_back() {
    let recorder = Recorder::default();
    recorder.reserve("synthetic", true).unwrap();
    recorder.acknowledge("synthetic", true).unwrap();
    let mut mic = FakeMic::default();
    let mut computer = computer_audio::Computer::new(FakeMic {
        disconnect: true,
        ..Default::default()
    });
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let mut wav = Track::new(&root, &Uuid::new_v4().to_string(), "Interrupted").unwrap();
    assert!(capture(&recorder, &mut mic, &mut wav, Some(&mut computer)).is_err());
    assert_eq!(wav.frames, 0);
    let _ = wav.finish(true);
    fs::remove_dir(root).unwrap();
}

#[cfg(windows)]
#[test]
#[ignore = "Validates the Windows default output mix format without starting or reading a stream."]
fn computer_audio_initialization_only() {
    let _com = windows_audio::Apartment::enter().unwrap();
    let mut render = windows_audio::ComputerOutput::select().unwrap();
    render.prepare().unwrap();
    render.check().unwrap();
}

#[derive(Default)]
struct FakeMic {
    opened: Vec<bool>,
    fresh: bool,
    disconnect: bool,
}

impl Input for FakeMic {
    fn enable(&mut self, active: bool) -> Native<()> {
        self.opened.push(active);
        self.fresh = active;
        Ok(())
    }
    fn packet(&mut self) -> Native<Option<Vec<u8>>> {
        assert_eq!(self.opened.last(), Some(&true));
        if std::mem::take(&mut self.fresh) {
            return Ok(Some(vec![0, 64]));
        }
        if self.disconnect {
            return Err("Device lost".into());
        }
        Ok(None)
    }
    fn check(&self) -> Native<()> {
        Ok(())
    }
}

#[test]
fn capture_saves_muted_silence_and_excludes_pause_without_reopening_mic() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let recorder = Recorder::default();
    recorder.reserve(&id, true).unwrap();
    recorder.acknowledge(&id, true).unwrap();
    let mut wav = Track::new(&root, &id, "Synthetic").unwrap();
    let mut mic = FakeMic::default();
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| capture(&recorder, &mut mic, &mut wav, None));
        let deadline = Instant::now() + Duration::from_secs(4);
        let wait = || {
            if Instant::now() > deadline {
                recorder.shutdown(false);
                panic!("capture worker timed out");
            }
            std::thread::sleep(Duration::from_millis(3));
        };
        let change = |action| {
            let (tx, mut rx) = oneshot::channel();
            recorder.lock().pending = Some((action, tx));
            loop {
                match rx.try_recv() {
                    Ok(ack) => break ack.unwrap(),
                    Err(oneshot::error::TryRecvError::Empty) => wait(),
                    Err(_) => panic!("Unexpected worker exit"),
                }
            }
        };
        while recorder.lock().status.frames == 0 {
            wait();
        }
        assert_eq!(recorder.lock().status.poll().level, 0.5);
        assert_eq!(recorder.lock().status.poll().level, 0.);
        assert_eq!(change(Action::Mute).phase, Phase::Muted);
        while recorder.lock().status.frames <= 1 {
            wait();
        }
        let paused = change(Action::Pause);
        assert_eq!(paused.phase, Phase::Paused);
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(recorder.lock().status.frames, paused.frames);
        assert_eq!(change(Action::Resume).phase, Phase::Muted);
        let resumed = change(Action::Unmute);
        while recorder.lock().status.frames == resumed.frames {
            wait();
        }
        recorder.stop(Some(&id)).unwrap();
        worker.join().unwrap().unwrap();
    });
    assert_eq!(mic.opened, [true, false, false, false, true]);
    wav.finish(false).unwrap();
    let (path, record) = library::saved(&root, &id).unwrap();
    assert!(record.frames > 2);
    let bytes = fs::read(path).unwrap();
    assert_eq!(&bytes[44..46], &[0, 64]);
    assert!(bytes[46..bytes.len() - 2].iter().all(|&n| n == 0));
    assert_eq!(&bytes[bytes.len() - 2..], &[0, 64]);
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn watchdog_prevents_open_and_disconnect_preserves_reviewable_audio() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let recorder = Recorder::default();
    recorder.reserve(&id, true).unwrap();
    recorder.acknowledge(&id, true).unwrap();
    let mut wav = Track::new(&root, &id, "Synthetic").unwrap();
    let mut mic = FakeMic {
        disconnect: true,
        ..Default::default()
    };
    recorder.lock().heartbeat = Some(Instant::now() - Duration::from_secs(13));
    assert!(capture(&recorder, &mut mic, &mut wav, None).is_err());
    assert!(mic.opened.is_empty());
    recorder.lock().heartbeat = Some(Instant::now());
    assert_eq!(
        capture(&recorder, &mut mic, &mut wav, None)
            .unwrap_err()
            .to_string(),
        "Device lost"
    );
    wav.finish(true).unwrap();
    let (_, record) = library::saved(&root, &id).unwrap();
    assert!(record.recovered);
    assert_eq!(record.frames, 1);
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn quiet_warning_follows_saved_id_through_rename_and_delete() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(&root, &id, "Meeting").unwrap();
    track.push(&[0; 320]).unwrap();
    track.mark_audio_warnings(&Status {
        system_audio: true,
        mic_frames: 5 * RATE,
        tab_level: Some(0.),
        ..Status::default()
    });
    track.finish(false).unwrap();
    assert!(
        library::rename(&root, &id, "Planning")
            .unwrap()
            .quiet_output
    );
    assert!(library::saved(&root, &id).unwrap().1.quiet_output);
    assert!(library::saved(&root, &id).unwrap().1.quiet_mic);
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn hearing_both_sources_does_not_hide_gaps_in_a_complete_length_file() {
    let mut status = Status {
        frames: MAX_FRAMES,
        heard_tab: true,
        heard_mic: true,
        tab_level: Some(0.5),
        ..Status::default()
    };
    assert_eq!(status.tab_save_notice(), "saved");
    assert!(status.tab_warning().is_none());
    // Include the measured Edge and Chrome regressions, plus a single frame.
    for frames in [1, 7_680, 2_467_840] {
        status.tab_gap_frames = frames;
        assert_eq!(status.tab_save_notice(), "gaps");
        assert!(status.tab_warning().is_some());
    }
    status.heard_tab = false;
    assert_eq!(status.tab_save_notice(), "quiet");
}

#[test]
fn a_tab_gap_is_flagged_separately_from_a_silent_source() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(&root, &id, "Delayed tab").unwrap();
    track.push(&[0; 320]).unwrap();
    let status = Status {
        frames: 160,
        tab_level: Some(0.2),
        heard_tab: true,
        tab_gap_frames: 80,
        ..Status::default()
    };
    assert!(status
        .tab_warning()
        .unwrap()
        .contains("some tab audio is missing"));
    track.mark_audio_warnings(&status);
    track.finish(false).unwrap();
    let saved = library::rename(&root, &id, "Review").unwrap();
    assert!(saved.tab_gap && !saved.quiet_tab && !saved.quiet_output);
    assert!(library::list(&root, None).unwrap()[0].tab_gap);
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn saved_silence_warnings_distinguish_tab_mic_only_and_audible_tab() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    for (tab_level, heard_tab, warn) in [
        (Some(0.), false, true),
        (None, false, false),
        (Some(0.), true, false),
    ] {
        let id = Uuid::new_v4().to_string();
        let mut track = Track::new(&root, &id, "Call").unwrap();
        track.push(&[0; 320]).unwrap();
        track.mark_audio_warnings(&Status {
            tab_level,
            heard_tab,
            ..Status::default()
        });
        track.finish(false).unwrap();
        assert_eq!(
            library::rename(&root, &id, "Renamed").unwrap().quiet_tab,
            warn
        );
        let rows = library::list(&root, None).unwrap();
        assert_eq!(rows[0].quiet_tab, warn);
        assert!(!rows[0].quiet_mic && !rows[0].quiet_output);
        library::delete(&root, &id).unwrap();
    }
    fs::remove_dir(root).unwrap();
}

#[test]
fn missing_title_fallback_cannot_bypass_file_checks() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(&root, &id, "Call").unwrap();
    track.push(&[0; 320]).unwrap();
    track.finish(false).unwrap();
    let dir = root.join(&id);
    let title = dir.join("title.txt");
    fs::write(&title, [0; 481]).unwrap();
    assert!(library::saved(&root, &id).is_err());
    fs::remove_file(&title).unwrap();
    fs::create_dir(&title).unwrap();
    assert!(library::delete(&root, &id).is_err());
    fs::remove_dir(&title).unwrap();
    assert_eq!(library::saved(&root, &id).unwrap().1.title, "Meeting");
    fs::write(dir.join("unrelated"), b"keep").unwrap();
    assert!(library::delete(&root, &id).is_err());
    assert_eq!(fs::read(dir.join("unrelated")).unwrap(), b"keep");
    let wav = dir.join("audio.wav");
    assert!(wav.is_file());
    fs::write(&wav, b"RIFF").unwrap();
    assert!(library::saved(&root, &id).is_err());
    fs::remove_file(wav).unwrap();
    fs::remove_file(dir.join("unrelated")).unwrap();
    fs::remove_dir(dir).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn a_missing_title_does_not_hide_valid_recovered_audio() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(&root, &id, "Interrupted").unwrap();
    track.push(&[2, 1, 4, 3, 6]).unwrap_err();
    track.push(&[2, 1, 4, 3]).unwrap();
    drop(track);
    let dir = root.join(&id);
    fs::remove_file(dir.join("title.txt")).unwrap();
    assert!(library::list(&root, Some(&id)).unwrap().is_empty());
    assert!(dir.join("audio.part").is_file());
    let rows = library::list(&root, None).unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].recovered && !rows[0].title.is_empty());
    assert_eq!(rows[0].frames, 2);
    let exported = library::export(&root, &id, &root, None, None).unwrap();
    assert_eq!(&fs::read(&exported).unwrap()[44..], &[2, 1, 4, 3]);
    fs::remove_file(exported).unwrap();
    assert_eq!(
        library::rename(&root, &id, "Restored").unwrap().title,
        "Restored"
    );
    fs::remove_file(dir.join("title.txt")).unwrap();
    library::delete(&root, &id).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn automatic_titles_follow_the_verified_provider() {
    for (provider, prefix) in [
        (None, "Meeting "),
        (Some(Provider::Meet), "Google Meet "),
        (Some(Provider::Teams), "Microsoft Teams "),
        (Some(Provider::Zoom), "Zoom "),
    ] {
        assert!(recording_title(String::new(), provider).starts_with(prefix));
        assert_eq!(recording_title("Custom".into(), provider), "Custom");
    }
}

#[test]
fn selected_meeting_audio_is_bounded_and_partial_seconds_keep_their_cost() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let mut track = Track::new(&root, &id, "Window selection").unwrap();
    track.push(&[7, 0, 8, 0, 9, 0, 10, 0]).unwrap();
    track.finish(false).unwrap();
    let wav = speech_window(&root, &id, 1, 3).unwrap();
    assert_eq!(wav[..44], library::header(2));
    assert_eq!(&wav[44..], &[8, 0, 9, 0]);
    assert!(speech_window(&root, &id, 2, 2).is_err());
    assert!(speech_window(&root, &id, 3, 5).is_err());
    assert_eq!(meeting_cost_ms(RATE * 60), 60000);
    assert_eq!(meeting_cost_ms(RATE * 60 + 1), 61000);
    library::delete(&root, &id).unwrap();
    fs::remove_dir(&root).unwrap();
}

#[test]
fn saved_transcripts_bind_the_route_account_and_next_window() {
    use TranscriptAction::*;
    assert!(authorized_local_model("base", None));
    assert!(authorized_local_model("ollama/test", Some("ollama/test")));
    assert!(!authorized_local_model("ollama/other", Some("tiny")));
    assert!(!authorized_local_model("vaak", Some("vaak")));
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4().to_string();
    let account = Uuid::new_v4().to_string();
    let frames = 300 * RATE + 1;
    let mut track = Track::new(&root, &id, "Managed").unwrap();
    track.silence(frames).unwrap();
    track.finish(false).unwrap();
    let mut data =
        library::new_transcript(&root, &id, 0, frames, "vaak".into(), Some(account.clone()))
            .unwrap();
    let step = |t: &library::Transcript, offset, action| {
        validate_step(t, "vaak", Some(&account), offset, action)
    };
    assert!(step(&data, 0, Check).is_err());
    assert!(step(&data, 0, Local).is_err());
    assert!(step(&data, 1, Send).is_err());
    assert!(validate_step(&data, "vaak", Some("different"), 0, Send).is_err());
    let end = step(&data, 0, Send).unwrap();
    assert_eq!(end, RATE * 300);
    data.pending = Some(Uuid::new_v4().to_string());
    assert!(step(&data, 0, Send).is_err());
    assert_eq!(step(&data, 0, Check).unwrap(), end);
    assert_eq!(step(&data, 0, Resend).unwrap(), end);
    assert!(!released_or_rejected("cloud_network"));
    assert!(!released_or_rejected("result_expired"));
    assert!(!released_or_rejected("request_not_found"));
    assert!(released_or_rejected("provider_failed"));
    data.pending = None;
    assert!(step(&data, 0, Renew).is_err());
    data.expired = true;
    library::save_transcript(&root, &id, &data).unwrap();
    let expired = library::load_transcript(&root, &id, 0, frames)
        .unwrap()
        .unwrap();
    assert!(step(&expired, 0, Send).is_err());
    assert!(step(&expired, 0, Resend).is_err());
    assert_eq!(step(&expired, 0, Renew).unwrap(), end);
    data.expired = false;
    data.parts.push(library::TranscriptPart {
        start_frame: 0,
        end_frame: end,
        text: "done".into(),
    });
    assert!(step(&data, 0, Send).is_err());
    assert_eq!(step(&data, end, Send).unwrap(), frames);
    library::delete(&root, &id).unwrap();
    fs::remove_dir(&root).unwrap();
}
