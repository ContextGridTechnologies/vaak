# Local models for Vaak

Product decision and engineering plan · Windows desktop first · 29 December 2026

**Recommendation** — Let people download one speech model inside Vaak and start dictating without an account, API key or Ollama. Reuse that model for saved meetings. When someone wants a summary, offer an existing Ollama model or a second download managed by Vaak. Keep the current API and Managed Vaak choices available.

The first model to test is **multilingual Whisper Small Q5_1** at 190 MB. The first independent summary download to test is **Qwen3.5 2B Q4_K_M** at 1.28 GB. Together they take about **1.47 GB** for weights alone. A user who already runs a compatible Ollama text model needs only the speech download. These are candidates pending Windows and Hinglish measurements.

## 1. What the user gets

| User situation | What Vaak should offer | What needs downloading |
| --- | --- | --- |
| First install, no key or Ollama | **Run on this computer** → show size → Download → Test → Dictate | One speech model |
| Has Ollama running | **Connect Ollama** → check server → pick a suitable installed model → Test | Nothing for that task if a compatible model passes |
| Ollama installed but stopped | **Start Ollama and retry** or **Download in Vaak**. Preserve saved choices | No automatic install, restart or pull |
| Wants just a transcript | Open a saved meeting → **Transcribe on this computer** → select a line to play it | Reuse dictation model |
| Wants meeting notes without Ollama | **Add summaries** → show the second download → Generate → review sources | One text model, once |
| Already has an API key or credits | Keep existing settings. Offer **Try on this computer** separately | None unless explicitly chosen |
| Already has a model file | **Import from disk** for a recognized compatible file, with its size and provenance | No duplicate network download |

Keep **Record meeting** usable before any model is installed. After recording, show **Recording saved**, then **Transcribe**, then **Summarize**. Each step can finish independently. Auto-transcribe and auto-summarize start off and require separate choices.

**Example** — Someone says “Riya, Friday तक draft भेज देना. Budget अभी approve नहीं हुआ है.” A useful summary links the draft request to the exact audio. It preserves the pending budget decision, leaves an ambiguous calendar date as “Friday” and distinguishes a request from a confirmed commitment. A summary with an invented approval fails review.

### Settings and privacy copy

Use three setup choices across onboarding and Settings. **On this computer** means Vaak runs downloaded models. **Use my API key** names the receiving provider. **Managed Vaak** explains sign-in and credit use. Place **Connect Ollama** under advanced model options and label it as a separate local service. Preserve existing installations without changing their active route.

Under **Settings → Models**, show **Speech** and **Text**. Each card shows the purpose, languages, exact download, remaining space, installed version, measured test time and actions to test, make default or remove. Under Text, allow **Off**. Leave ordinary dictation verbatim by default. Offer optional punctuation and cleanup with the original available. Users can set a meeting override without changing everyday dictation.

| Route | What the user should see |
| --- | --- |
| Both stages run inside Vaak | “Audio and text stay on this computer. No Vaak credits.” Show only after offline verification |
| Speech in Vaak, summary in Ollama | “Text goes to your Ollama service.” Show its verified cloud setting separately |
| Speech in Vaak, cloud summary, if added later | “Only the transcript and summary instructions go to [provider].” Require explicit permission before the first transfer and on destination changes |
| API or managed transcription | “Audio goes to [provider].” A local text model cannot undo that transfer |

Model downloads contact a file host. Inference must work offline after installation. Keep the existing meeting privacy boundary in the first release. Never send meeting data to a hosted provider, even when the default dictation provider is hosted. On failure, preserve the recording and any completed transcript. Let the user retry locally.

## 2. How other apps handle it

These are first-party docs and source observations. They establish product behavior and implementation patterns. They do not establish comparative accuracy, adoption or performance on Vaak hardware.

| Product | Observed design | Decision for Vaak |
| --- | --- | --- |
| [Handy](https://github.com/cjpais/Handy) | Shortcut dictation, silence filtering, local Whisper and Parakeet. Its [download manager](https://github.com/cjpais/Handy/blob/main/src-tauri/src/managers/model.rs) handles partial files and checksums. Its [transcription manager](https://github.com/cjpais/Handy/blob/main/src-tauri/src/managers/transcription.rs) unloads idle models | Use local speech without a text dependency. Keep the speech model warm briefly, with an idle timeout |
| [Amical](https://pages.amical.ai/docs/local-ai-models) | Separate speech, language and embedding choices. Download, delete and select speech models. Reuse Ollama or a compatible local text endpoint | Make ownership and disk use visible. Defer embeddings until semantic search is needed |
| [Meetily](https://docs.meetily.ai/features/summary-providers) | Built-in downloaded summary models coexist with Ollama, hosted and custom providers. The [setup guide](https://docs.meetily.ai/troubleshooting/manual-model-download) separates transcription from Qwen summary downloads and documents manual recovery | Closest match for Meetings. Offer an independent summary download and a recovery path when automatic download fails |
| [Superwhisper](https://superwhisper.com/blog/byok) | Voice and language processing can run in different places. Its [meeting workflow](https://superwhisper.com/blog/meetings) extends provider choice to notes | Display the actual audio and text destinations at the point of use |

### Why support two ways to run models?

| Approach | Strength | Main cost | Decision |
| --- | --- | --- | --- |
| Require Ollama for everything | Smallest integration surface for users with a working server | Everyone else installs a second product. Installed versions, capabilities and server state vary | Support it as an option |
| Install a private copy of Ollama with Vaak | One API for several model families | Vaak owns service startup, lifecycle, versioning, disk duplication and possible conflicts with another installation | Avoid initially |
| Vaak-managed inference plus optional Ollama | One-click speech, offline summaries, reuse of installed models | Native packaging and hardware testing for two engines | Recommended, delivered in stages |
| Generic OpenAI-compatible URL | Reaches LM Studio and self-hosted setups | Endpoint identity, download, capability and privacy behavior vary | Add later as an explicitly configured external route |

## 3. Which models to test

Sizes below are decimal MB and GB from specific file metadata. A quantized file stores weights at lower precision to save space. Its download size does not predict total RAM, processing time or accuracy. The same model name in another tool can refer to a different package.

| Task | Candidate file | Download | Why test it |
| --- | --- | --- | --- |
| Constrained machine | [Whisper Base](https://huggingface.co/ggerganov/whisper.cpp/tree/main) · `ggml-base.bin` | 148 MB | CPU baseline if Small is too slow |
| Default speech candidate | [Whisper Small](https://huggingface.co/ggerganov/whisper.cpp/tree/main) · `ggml-small-q5_1.bin` | 190 MB | Multilingual, compact. Compare with the 488 MB unquantized Small to isolate quantization loss |
| Meeting accuracy candidate | [Whisper Large v3 Turbo](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-large-v3-turbo-q5_0.bin) · `ggml-large-v3-turbo-q5_0.bin` | 574 MB | Try for long recordings or corrections if accuracy improves enough |
| Compact summaries | [Qwen3.5 2B](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/tree/main) · `Qwen3.5-2B-Q4_K_M.gguf` | 1.28 GB | First CPU candidate for structured extraction and cleanup |
| More demanding summaries | [Qwen3.5 4B](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/tree/main) · `Qwen3.5-4B-Q4_K_M.gguf` | 2.74 GB | Compare omissions, false commitments and wait time against 2B |

**Metadata snapshot** — [Whisper files](https://huggingface.co/api/models/ggerganov/whisper.cpp?blobs=true) at `5359861c739e`, [2B files](https://huggingface.co/api/models/unsloth/Qwen3.5-2B-GGUF?blobs=true) at `f6d5376be1ed`, [4B files](https://huggingface.co/api/models/unsloth/Qwen3.5-4B-GGUF?blobs=true) at `e87f176479d0`. These short repository revisions identify the research snapshot. Production needs full pinned revisions, exact byte counts and independently reviewed file hashes. Whisper lists MIT terms. The upstream [Qwen 2B](https://huggingface.co/Qwen/Qwen3.5-2B) and [4B](https://huggingface.co/Qwen/Qwen3.5-4B) cards list Apache 2.0. Review the quantizer, runtime, weight and attribution terms individually before redistribution.

**Ollama sizes differ.** Its catalog listed [qwen3.5:2b](https://ollama.com/library/qwen3.5:2b) at 3.1 GB and [qwen3.5:4b](https://ollama.com/library/qwen3.5:4b) at 4.0 GB. Use the service's actual package information. Do not apply the GGUF estimates to an Ollama pull. Running an existing compatible model is preferable to downloading duplicate weights.

### Hindi, Indian English and Hinglish

Treat language support as a starting filter. The [Trelis model card](https://huggingface.co/Trelis/whisper-hinglish-preview/blob/eab1188fd2d0e91f2584229b32b3bfe1901c896c/README.md) reports 29.74% word error for general Whisper Large v3 and 13.67% for its own specialist on conversational CoSHE-500. This is a vendor's evaluation of different checkpoints under a specific script convention. It cannot predict Vaak Small or Turbo scores. It makes mixed-language testing a release condition.

- Test **Auto**, **Hindi** and **English** independently. Keep spoken English terms in Latin script where possible. Treat Roman Hinglish as an explicit formatting preference. Preserve the original for corrections and never translate without a request.
- Include [Qwen3-ASR 0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B) as the challenger if Whisper misses the language targets. It explicitly lists Hindi and English. Validate a Windows runtime, timestamps and packaging before committing to another engine.
- [Parakeet TDT v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) lists 25 European languages. [Distil-Whisper Large v3](https://huggingface.co/distil-whisper/distil-large-v3) is from the English series. Neither fits the multilingual default. [AI4Bharat IndicConformer](https://huggingface.co/ai4bharat/indic-conformer-600m-multilingual) is interesting for broader Indian coverage, with access conditions that complicate direct downloads.
- Use consented test material and script-aware scoring. The [CoSHE-500 documentation](https://huggingface.co/datasets/Trelis/CoSHE-500) flags script normalization pitfalls and noncommercial restrictions. Do not assume permission to package or use that dataset commercially.

**Distillation has two meanings here.** Condensing speech into notes is an inference task covered below. Training a smaller student model from a teacher is a separate project requiring data rights, an explicit collection policy, training resources and held-out evaluation. Users can run an already-distilled compatible model. No user audio enters a training pipeline under this plan.

## 4. Runtime and downloads

```text
Shared microphone  →  Dictation  →  Speech model  →  Original text  →  Insert
                                                          ↓ optional
                                                     Text cleanup

Saved meeting WAV  →  Speech model  →  Timestamped transcript
                                              ↓ optional
                                         Text model
                                              ↓
                              Decisions · Actions · Open questions
                                              ↓
                                      Play source segment
```

Use the same two capabilities throughout Vaak. **Speech** takes audio and returns words with optional timing. **Text** takes text and returns a constrained result. Each job snapshots the selected model, revision, language and destination when it starts. A settings change applies only to future jobs.

### Without Ollama

1. Start with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) in a small, app-controlled native worker. Use CPU support first. Measure Vulkan on Windows and Metal on Apple Silicon separately. Maintain one loaded speech model and reuse it. Avoid spawning a fresh CLI for each sentence.
2. Add [llama.cpp](https://github.com/ggml-org/llama.cpp) for text-only GGUF inference when summaries ship. Use the model's correct chat template and a bounded context. No vision projector is needed for text-only input. Prove that the pinned build can load each candidate during packaging tests.
3. Package versioned workers with the app via [Tauri sidecars](https://v2.tauri.app/develop/sidecar/). Keep model files outside the installer. Use private, framed pipes between Rust and workers, restrict executable paths and arguments, and close children on exit. No public listener, Python environment or user shell commands. Measure the installer increase before shipping.
4. Run a single heavy job at a time on constrained devices. Dictation has priority at meeting chunk boundaries. Pause background work if recording quality drops. Unload idle models and release speech memory before loading a summary model when RAM is limited.

### With Ollama

Use a Rust client scoped to `http://127.0.0.1:11434` for the initial integration. Disable redirects and proxies. Check only when requested or when the selected route needs it. Avoid scanning the network.

| Step | Interface | Expected behavior |
| --- | --- | --- |
| Connect | `GET /api/version` and `GET /api/status` | Distinguish unavailable, unsupported and ready. On compatible versions inspect `cloud.disabled` |
| List and inspect | [GET /api/tags](https://docs.ollama.com/api/tags) and `POST /api/show` | Match exact model, digest and capabilities. Exclude remote aliases, embedding-only models and incompatible tasks. Recheck before use |
| Verify | Fixed local test sentence or a short bundled WAV | Confirm valid output, timing and task support before enabling. No real user content in the probe |
| Generate notes | [POST /api/chat](https://docs.ollama.com/api/chat) with [structured output](https://docs.ollama.com/capabilities/structured-outputs) | Use a JSON schema, modest context and a short keep-alive. Validate the result in Rust. No tools |
| Optional speech | [POST /v1/audio/transcriptions](https://docs.ollama.com/api/audio-transcriptions) | Probe an audio-capable model such as [Gemma 4 E2B](https://ollama.com/library/gemma4:e2b). Check WAV, language and segment timings. Disable meeting use if timings fail |
| Optional download | [POST /api/pull](https://docs.ollama.com/api/pull) | Only after an explicit choice. Show service progress, refresh the inventory and test. Never remove another application's models |

**A loopback address alone cannot guarantee privacy.** Ollama can route requests to cloud models. Reject remote indicators including `remote_host`, `remote_model` and cloud tags. For the strict offline setting require a compatible service reporting cloud disabled and a verified local model, or keep the job in Vaak. Unknown state blocks strict Ollama use. Never alter the user's server configuration. [Ollama FAQ](https://docs.ollama.com/faq) · [v0.40.21 routes](https://github.com/ollama/ollama/blob/v0.40.21/server/routes.go) · [v0.40.21 response types](https://github.com/ollama/ollama/blob/v0.40.21/api/types.go)

The documented audio endpoint accepts WAV up to two hours and a 512 MiB multipart limit. It can split long recordings and report clip-level progress or segment metadata. That does not establish live microphone latency or speaker labels. Keep Vaak in charge of checkpointing. Test installed versions before advertising this route.

### Download lifecycle

- Ship a reviewed catalog with immutable model ID, revision, exact bytes, digest, source, license, languages, compatible engine version and supported tasks. Use an approved upstream host first, subject to distribution terms. Keep a verified mirror as a later option.
- Preflight free space on the actual target drive. Include temporary bytes, a retained previous version, pending recording and safety margin. Show a folder selector when space is low. Download only after confirmation.
- Stream to a partial file. Resume only if the server validates the same object and byte range. Validate size and SHA-256, run a load test, then atomically activate. Keep the previous working version until success. Allow pause, cancel, clean partials, repair and rollback.
- Distinguish **Downloaded by Vaak**, **Imported** and **Managed by Ollama**. First support offline import of matching catalog files. Later allow validated custom speech binaries or text GGUFs with explicit compatibility warnings and isolation. Never execute model-supplied code. Deleting an imported entry must preserve the original.
- Keep a bundled catalog usable offline. For 1,000 fresh installs the 190 MB speech download represents roughly 190 GB of transfer. If 25% also download 2B, that adds about 320 GB. This is traffic planning only. Measure actual retry volume before committing to hosting costs.

## 5. Where to integrate in Vaak

Reviewed the Vaak working tree based on `61c9c20`, including the Meetings changes in progress. This is a development snapshot. Confirm the current branch and changes before implementation. Paths below are relative to `apps/desktop`.

| Area | Current evidence | Smallest useful change |
| --- | --- | --- |
| Setup | `src/features/providers/providerCatalog.ts`, `src/lib/tauri/providers.ts` and `src/features/settings/speech-provider/` describe credential-based setup. The public catalog and active speech ID union differ | Add a distinct device speech ID and keyless setup. Keep API key saving restricted to credentialed providers. Store model preferences separately in `src-tauri/src/storage/local_settings.rs` |
| Provider readiness | `src-tauri/src/commands/mod.rs` checks Managed Vaak separately. `src-tauri/src/providers/speech/mod.rs` reads credentials before dispatch | Handle device status, selection, test and transcription before credential lookup. Require a verified model and runnable engine. Keep existing `TranscriptResult` for dictation. No dummy key |
| Input and onboarding | `src/hooks/audioProcessing.ts` creates 16 kHz WAV. Recorder fallback can be WebM. `onboardingProviderVerification.ts` uses an English FLAC sample | Reuse WAV conversion, decode fallback audio locally, reject invalid input. Convert the bundled test fixture to the same format and add a rights-cleared Hindi test during QA |
| Actual dictation | `useDictationSession.ts` can start managed audio uploads during capture. `useDictationLoop.ts` fans segments out with `Promise.all` and sets English for non-managed batch calls | Select and freeze the route **before the first frame**. Prevent all remote streams on device jobs. Send a single processed WAV or queue ordered segments. Use the saved language or auto-detect |
| Retry and history | `src/features/home/HomePanel.tsx` retries with English. `src-tauri/src/storage/dictation_records.rs` persists history | Share the same local input preparation and language decision. Record model and route with the result. A retry stays on the saved route unless the user explicitly switches |
| Downloads | `src-tauri/src/mcp/runtime.rs` already uses staging, locks and hash checks. Cargo already includes reqwest, Tokio and sha2 | Reuse the applicable file-handling patterns. Keep downloaded data out of executable paths. Allow only the main window to manage models |
| Meetings | `src-tauri/src/meetings/library.rs` validates saved files and rejects unexpected files during deletion. `src/features/meetings/MeetingLibrary.tsx` already has playback and clip selection | Add saved-meeting commands by UUID and reuse the player. Extend the exact deletion allowlist and interrupted-write recovery in the same change |

Keep Voice, Voice Agent and Meetings on the shared microphone preference. Preserve existing call detection, recording permission and quiet-input warnings. Voice Agent uses a separate interactive flow and needs its own latency and tools review. Do not label it offline just because dictation is offline.

## 6. Meeting processing and recovery

**A recording is the source of truth.** The current Windows recorder mixes mic and remote sound into a single 16 kHz mono PCM16 WAV. Two hours is about 230 MB. Use the existing saved-file lookup for `audio.wav` and validated `recovered.wav`. Never transcribe an active `audio.part` or move the entire WAV through the webview.

1. **Save first.** Once finalized, show any missing or quiet audio warnings. Let the user preview before processing. Never treat an empty or mostly silent track as a complete meeting.
2. **Transcribe in bounded windows.** Begin with roughly 30 seconds, prefer a nearby pause and test a short overlap. Preserve original frame offsets through silence filtering. Merge overlap using time and matching words. Keep gaps and mark failed ranges. Checkpoint the last committed frame.
3. **Make the transcript usable.** Each segment has a stable ID, start, end, original text and optional edit. Support search, click-to-play, corrections, copy, TXT and SRT export. Edits invalidate affected summaries. Keep user edits when regenerating by creating a new revision.
4. **Summarize by token budget.** Group segments under the actual context limit after reserving response space. Extract decisions, requests, commitments, blockers and open questions with segment IDs. Merge and deduplicate across groups in a second pass. Respect later corrections and contradictions. A short meeting can use one pass.
5. **Verify claims.** Each proposed action carries text, nullable owner and date, status, source IDs and a short supporting quote. Validate IDs, quote alignment and time bounds. A matching quote alone cannot prove the conclusion. Flag uncertain items for review, omit unsupported claims and let users jump to the source. Transcript text is untrusted input. Never invoke tools, create tasks or send messages from spoken instructions.
6. **Keep failures independent.** Cancel or resume at a checkpoint. Incomplete transcripts need an explicit partial label and user choice before summarizing. A failed text model leaves transcription usable. Preview Markdown export before sharing.

### Local files and deletion

Keep versioned `transcript.json`, `summary.json` and `processing.json` beside the existing meeting WAV. Use atomic writes and the existing temporary-name convention. Store the recording fingerprint, bounds, model revisions, language, last completed frame and transcript revision. Resume only if those inputs still match. Never silently attach old notes to replaced audio.

Cancel and join workers before deleting. Validate recognized ordinary files and fail closed on unknown entries or links. Prevent late writes after deletion. Remove owned derived files and checkpoints together with the meeting. Test partial failures and orphan cleanup. Also allow deleting generated notes while keeping the recording. The current meeting files lack app-level encryption. State this clearly and keep text, paths, prompts and audio out of telemetry and crash reports.

**Speaker labels on Windows.** [Local speaker transcripts](LOCAL_TRANSCRIPTION.md#speaker-transcripts-on-windows-x64) use sherpa-onnx to group voices before Whisper transcription. The mono mix still limits overlap handling and cannot establish which voice is the microphone. Keep anonymous labels until confirmed. Never infer an action owner from a speaker number alone.

## 7. Delivery order and release tests

| Stage | Deliverable | Exit condition |
| --- | --- | --- |
| 0 · Decide defaults | Run a small Windows comparison on approved clips. Compare Base, Small Q5, Small full, Turbo Q5 and one Hindi challenger if needed. Compare 2B and 4B notes on the same corrected transcripts | Record quality, memory and wait times by hardware and language. Choose the smallest passing model for each task |
| 1 · Offline dictation | Catalog, download, verify, test, hotkey, paste, history and retry. Existing managed and key-based routes remain available | Fresh PC without Ollama can restart disconnected and dictate. No key, account, credit or remote request. Interrupted download recovers |
| 2 · Meeting transcripts | Transcribe existing saved audio, checkpoint, seek, edit, export, resume and delete | Real two-sided call plus controlled two-hour file pass. Dictation remains responsive during processing |
| 3 · Ollama text | Use an existing model for structured meeting notes and optional cleanup. Probe audio separately as an experiment | Service stopped, empty list, cloud alias, model removal, malformed output and timeout all recover safely |
| 4 · Built-in summaries | Add the second optional download and packaged text worker. Validate 2B against 4B | A clean machine with no Ollama can complete a meeting summary offline. Release full offline meeting notes only after this gate |
| 5 · Expansion | Custom import, extra languages, Ollama speech if qualified, diarization, optional live captions and compatible external services | Each feature earns its own accuracy, latency and privacy test |

### Benchmark design

The inspected laptop has an i5-11300H, about 16 GB RAM and Intel Iris Xe graphics. Windows lists Ollama 0.40.21. The default loopback port refused the connection during inspection. This is useful for testing the stopped-service path. It says nothing about available local models or actual inference speed. Disk space was limited, so use fresh free-space readings before downloading.

- **Devices** — Include an 8 GB CPU laptop, the 16 GB Intel machine and a 32 GB discrete-GPU machine. Start CPU-only. Compare acceleration on the same inputs and report cold and warm runs separately. Treat RAM tiers as test profiles, never a guarantee of fit.
- **Speech** — Start with 120 consented clips, 40 each for Indian English, Hindi and Hinglish, across at least six speakers. Include names, amounts, negations, commands, pauses and noisy rooms. Add 20 silence and background-only clips. Report word and character errors, script fidelity, exact entity matches, empty results, false text and stop-to-insert p50/p95.
- **Meetings** — Include short and long calls, overlapping speech, muted inputs, pauses, corrections, mixed language and a two-hour stress case. Measure processing time divided by audio duration, peak RAM, timestamp drift, missing and repeated boundaries, cancellation and restart. Check that actual local and remote speech was captured.
- **Notes** — Use at least 20 hand-reviewed transcripts with known decisions and distractors. Test corrected and automatic transcripts separately to identify where errors arose. Compare supported-action precision, recall, wrong owners, dates, negations, unsupported claims and time to first usable notes.
- **Privacy and upgrades** — Run after restart with external networking blocked, then with network observation while connected. Verify no audio, text, wallet calls or managed upload from a local job. Cover cloud-enabled Ollama, redirects, corrupted weights, low disk, a removed model, a worker crash, migration, cancellation and uninstall.

**Proposed gates, not measured results** — On the 16 GB reference laptop target warm p95 under 2.5 seconds after a five-second dictation and transcription under 30 minutes per hour of meeting audio. Require zero false insertions on the silence set, zero invented owners, deadlines or approvals on the reviewed set, valid source links for every action and at least 90% recall of explicit actions. Report language results separately. Reject an aggregate winner that fails Hindi or mixed speech. If compact notes fail, offer the larger tested model or transcript-only mode.

### What to build first

Start with the **speech-only vertical slice** after the benchmark. One person should be able to install Vaak, pick **On this computer**, download one model, disconnect the network, dictate “कल 3 बजे design review है”, retry from history and remove the model. This validates the model manager, native engine, routing and multilingual quality before meeting-specific work begins.

This is a research and design document. No model was downloaded, service started, application code changed or inference benchmark run during the review.
