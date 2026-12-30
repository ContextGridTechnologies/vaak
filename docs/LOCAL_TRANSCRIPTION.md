# On-device transcription · first implementation

Work in the current Vaak main checkout. Preserve the in-progress meeting recorder, existing API key setup and managed credit path. This phase implements speech recognition. For the broader model comparison and subsequent summary work see [the research report](VAAK_LOCAL_MODELS.md).

1. Add **On this computer** as a third onboarding mode and an option in speech settings. Reuse the existing microphone, sample-clip test, hotkey, transcript, history and retry paths. Keep API setup distinct. Download and test before activation. Store a validated device choice in native settings so a cold launch works without network discovery.
2. **Direct** on Windows x64. Use the upstream whisper.cpp CPU release from GitHub, a pinned release digest and an allowlist of required runtime files. Use revision-pinned multilingual ggml models from ggerganov/whisper.cpp on Hugging Face. Tiny for verification, Base and Small Q5 for everyday machines, Turbo Q5 for users who want to try a larger model. Show download size, progress, errors and retry. Stage and verify before making a download usable. Keep weights outside the repo and installer, under app-local data. No shell, arbitrary URL or model path from the UI.
3. **Ollama** as an alternative for installed audio models. Query 127.0.0.1 port 11434 only after the user chooses it. Check version, cloud status, model list, capability and remote indicators. Require cloud disabled for local-only inference. Recheck the selected model before sending WAV to /v1/audio/transcriptions. Do not install, update or reconfigure the user's service. A stopped service must leave the direct route available. Ollama owns its own downloads.
4. Normalize audio locally to 16 kHz mono WAV, use automatic language detection, serialize CPU work and handle cancellation, silence and process errors. Never route a failed local call to a hosted service. For saved meetings read the finalized WAV natively by ID. Transcribe bounded chunks, return text without changing original recordings, and keep meeting capture independent of model installation. Handle speaker labels in the separate saved-meeting workflow. Defer notes, summaries and live streaming.
5. Check the Rust implementation against the bundled speech sample using the smallest real download. Reopen settings and run inference again using cached files. Check offline and damaged-cache behavior, blocked Ollama cloud routing, onboarding and settings states, retry, meeting handling and existing provider regressions. Record what was and was not exercised.

## Using the development build

- In existing installations open **Settings → Speech provider → On this computer → Choose a model**. In first-run setup choose **On this computer**, check the shared microphone, and select a model. Start with Tiny and click **Test and use model**. A successful test changes dictation for the whole app. A download alone leaves the current selection intact.
- Direct downloads use the [whisper.cpp b5907 Windows x64 release](https://github.com/ggml-org/whisper.cpp/releases/tag/b5907) and [multilingual ggml weights](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1). The runtime archive is 9.17 MB. Tiny is 77.69 MB, Base 147.95 MB, Small Q5 190.09 MB and Turbo Q5 574.04 MB. The app stores these in `%LOCALAPPDATA%\ai.vaak.desktop\SpeechModels`. Leave extra room for unpacking. A second download resumes a valid partial file. Hash failures require a fresh download.
- For **Use Ollama**, start an installed local service that supports [WAV transcription](https://docs.ollama.com/api/audio-transcriptions) with [cloud features disabled](https://docs.ollama.com/faq). Pick an installed audio-capable model. The app checks the local service again for each request. It never pulls a multi-GB model or starts a service on login. After restart the Ollama route requires the user's server to be running. Direct Whisper can run disconnected.
- In **Meetings**, open a saved recording and select **Plain text** under **Transcript**. The last tested device model is available even when dictation uses a hosted provider. Windows x64 also offers Whisper Base if no local model is set. **Download & transcribe** fetches missing files and checks a sample without activating a different dictation provider. With the model ready, choose **Transcribe locally**.
- Each finished one-minute section is saved locally. Pause takes effect after the current section. Reopen the saved selection to resume with the same model. The original recording stays intact. See [recording, selection and Managed Vaak](MEETINGS.md#transcribe-a-saved-meeting-on-windows) for the separate credit-based route.
- Plain text sends audio over stdin to the verified Whisper worker. One-minute windows may split words and the CPU model reloads between windows. There is no automatic managed fallback. Recording and export require no model.

### Speaker transcripts on Windows x64

[Whisper](https://github.com/openai/whisper) recognizes words. For **With speakers**, [sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html) first detects speech with pyannote segmentation 3.0 and clusters voice embeddings from 3D-Speaker ERes2Net or [NVIDIA TitaNet Small](https://catalog.ngc.nvidia.com/orgs/nvidia/nemo/models/titanet_small/1.19.0) within the selection. The local clustering distance thresholds are 0.92 and 0.84 respectively. They are model-specific settings, not confidence scores. Whisper then receives only the resulting turns, with short context bounded to the selected audio and neighboring turns. No voice embedding is saved. The speaker IDs, times, optional names and text are local data. Protect them as you would the audio.

Windows uses the [pinned CPU build](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v1.13.8), [segmentation model](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models) and [embedding model](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models). The app verifies their SHA-256 digests. It uses Windows tar to unpack selected files in a per-job directory. Speaker analysis opens the finalized WAV, or a temporary WAV of just the selected clip. The directory is removed when the worker exits normally. Extra disk space is required for clip analysis. A forced process exit can leave temporary files.

Labels are provisional. The current mono recording does not isolate people who speak at the same time. Short or weak clusters can remain unattributed. A larger Whisper model may improve the words but does not identify people. [Using and correcting labels](MEETINGS.md#transcribe-a-saved-meeting-on-windows).

The original `speakers-<start>-<end>.json` remains the 3D-Speaker result. The separate `speakers-titanet-<start>-<end>.json` contains TitaNet results. Old files without an engine field load as 3D-Speaker. When the exact recording, selection, Whisper model, language and all turn boundaries match, the new analysis can reuse decoded words. Speaker numbers and names never transfer. The built-in recording deletion operation covers both results.

### GPU validation on Windows

The desktop worker uses CPU inference. Enabling a provider flag on the pinned Windows binary falls back to CPU. [DirectML](https://learn.microsoft.com/windows/ai/directml) is a separate path to test on DirectX 12 hardware. Do not infer acceleration from an installed DLL or a provider list.

For a developer-only TitaNet check, download the model in Vaak. In an isolated Python 3.11 environment with NumPy and `onnxruntime-directml==1.23.0`, run `python scripts/check-meeting-directml.py --device 0` from the repo root. Choose the intended DXGI adapter and record the GPU name and driver independently, especially on hybrid laptops. The script verifies the cached model, generates synthetic inputs in memory, measures cold and warm runs and checks for actual DirectML kernel events and embedding cosine similarity of at least 0.999 to CPU. It reads no recording. A pass only covers the embedding submodel. Before enabling GPU in the app, validate the packaged worker, actual adapter selection, variable utterance lengths, both end-to-end timings and accuracy, memory pressure and safe CPU recovery on supported hardware.

## Verification notes

The Windows test used the repository's 4.9-second LibriSpeech FLAC. The actual onboarding audio code in Chromium decoded it to 157,004 bytes of WAV. A separate native test wrote those samples through the meeting recorder's Track, reopened the finalized window, checked byte equality, and ran Tiny on it. The test recognized all expected English words. A second process reopened saved settings and the cache with the download flag absent. One run took 1.42 seconds. This is a smoke test, not a speed benchmark.

For the Windows Base clip test, put the verified `ggml-base.bin` and `whisper-b5907.zip` in the same isolated `VAAK_SPEECH_QA` folder as `fixture.wav` described below. Run `cargo test --offline --lib base_meeting_clip_smoke -- --ignored --nocapture` from `apps/desktop/src-tauri`. It uses the real model, verifies the exact clip and reloads the text from disk. This test passed on Windows x64 with the English sample.

The Rust loopback HTTP test covers listing, filtering remote and text-only entries, multipart WAV submission, and refusal when cloud access is enabled. The UI tests exercise the unavailable service and failed activation. No installed Ollama audio model or Hindi/Hinglish accuracy was validated. Real microphone insertion and a long two-sided meeting remain manual QA.

To repeat the opt-in native smoke test, place a 16 kHz mono PCM16 WAV conversion of the bundled clip at `fixture.wav` in an isolated writable folder. Run the following in PowerShell from `apps/desktop/src-tauri` with the folder path set in `VAAK_SPEECH_QA`. The test uses that folder for model files and test settings.

```powershell
$env:VAAK_SPEECH_INSTALL = "1"
cargo test --lib device::tests::tiny_smoke -- --ignored --nocapture
Remove-Item Env:\VAAK_SPEECH_INSTALL
cargo test --lib device::tests::tiny_smoke -- --ignored --nocapture
```


The direct smoke also passed after starting from a 65 MiB partial Tiny file. An isolated invalid file of the same size was rejected during verification. The application cache holds the verified Tiny weights and ZIP. No user's provider preference was changed for QA.

**Original onboarding verification** — The desktop frontend suite passed 652 tests. The final onboarding, model and permission checks passed 68 tests after copy edits. TypeScript and targeted lint passed. The native suite passed 484 tests with 11 opt-in tests excluded. The real model smoke is one of those opt-in tests and was run separately. The Chromium component walkthrough used a simulated Tauri response and real browser audio decoding. The native smoke took the WAV produced by that walkthrough as input. This is not a full microphone-to-keystroke test.
