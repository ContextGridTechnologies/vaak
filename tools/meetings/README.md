# Windows process audio checks

The Windows [Meeting Recorder](../../docs/MEETINGS.md) defaults to the shared Vaak microphone and computer audio, which can include other apps. The [browser test](check_meet.py) exercises the optional selected Google Meet tab through the native `meet_tab_end_to_end` test. It detects both sources in a temporary WAV and checks that an unrelated tab stays out of that recording.

The separate process-loopback experiment below measures a potential future desktop app source and models prompts. It never selects another app, starts a meeting, opens the microphone or saves PCM to disk.

## Run the checks

From this folder, use Python 3.11+, Windows x64, Rust MSVC with Clippy and rustfmt, Visual Studio 2022 Build Tools and a Windows SDK. The Python policy and scoring tests work without Windows audio.

```powershell
python -B -m unittest test_evidence test_prompts test_challenge
.\build.cmd fetch
.\build.cmd qa
```

The first build needs the locked Cargo dependencies fetched once. Cargo downloads and compiler files go in `target/`. A normal `.\build.cmd` builds the developer copy. The QA command builds a separate binary and runs all checks. Neither build plays audio.

On a test machine with a render device, `python -B run.py qa` plays five pairs of quiet 600 ms tones on the default console output. Windows may temporarily attenuate other playback. The test does not change mute, volume or routing. Use `python -B run.py build` for the developer copy. Each run writes `audio.json`, `packets.json` and `prompts.json` to a new directory under the repository's ignored `output/meetings/<tag>/<UTC>/`.

| Exit | Meaning |
| --- | --- |
| 0 | Synthetic checks met their thresholds. No client is automatically enabled. |
| 1 | Invalid measurement, incomplete run or incorrect authorization behavior. |
| 2 | Measurements completed and audio or prompt requirements were missed. |

Use `python -B recount.py <result-directory>` to independently check a reproduction of the known Windows failure. This check expects the missing Communications signal. An unexpected improvement also needs investigation. It reads the peaks and packet rows independently of the verdicts. Raw audio is discarded after measuring both channels in memory.

## What is measured

- [worker.rs](worker.rs) uses [wasapi 0.28.0](https://docs.rs/wasapi/0.28.0/src/wasapi/api.rs.html#949-962) with its own PID and `true`, which selects [INCLUDE](https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ne-audioclientactivationparams-process_loopback_mode). Never change that flag to `false` as a fallback. The C++ fixture measures the same playback on the child itself. A separate worker plays a different marker.
- Stereo PCM16, 48 kHz, 1,000 and 1,740 Hz, nominal amplitude 64. Both workers must be ready, render 28,800 frames, show positive session meters and drain the queues. Require less than 100 ms start skew. Compare half-overlapping 2,400-frame Hann windows. Each target peak must exceed 6.4 and the unrelated peak must stay at or below 0.64. C++ measures the left channel, Rust both. The ten playbacks are shared between readers.
- [Packet timestamps](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudiocaptureclient-getbuffer) mark the first frame in units of 100 ns. Rust checks timing and position continuity. All-zero device positions leave exact losses unknown. The C++ aggregate comparison allows 1 ms of error against the frame duration excluding one mean packet. `fixtures/` holds the reference source, the original five pairs and a fixed QA pair for regression tests with no personal audio.
- [prompts.py](prompts.py) uses a fictional desktop client and a simulated clock. User opt-in, matching session identity, a five-second activity check and a visible capsule only allow suggesting a review. Remind rechecks at five minutes. A separate hypothetical one-use, call-specific consent is required for a countdown. Cancel, lock, identity loss or hidden controls invalidate that grant. None of these simulations triggers capture.

The earlier Windows build 26300 experiment found both readers detected 6 of 6 Other signals and 0 of 4 Communications signals. The prompt simulation showed 11 questions for 20 calls, six intentional suppressions and three other misses. Lobby and device tests caused two alerts among 20 non-calls. There were no duplicate prompts. Do not infer real client accuracy from these fixtures.
