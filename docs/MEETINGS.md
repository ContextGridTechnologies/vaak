# Vaak Meeting Recorder

Open **Vaak → Meetings** in the Windows desktop app. The [design preview](MEETINGS-REDESIGN.html) simulates the earlier proposal. Only the desktop app controls the recorder.

## Google Meet, Teams and Zoom on Windows

Join the call yourself and keep it in front briefly. Vaak stays on your PC. It never joins as a participant or reads your calendar. **Record**, **Skip this call** and **Remind in 5 min** work the same way for all three. The card identifies the service and the browser or desktop app. Muted joins can qualify. Sign-in, an open calendar, an invitation link and mic activity alone cannot trigger a recording.

| Service | Where the Windows development build looks | Evidence needed for the offer |
| --- | --- | --- |
| Google Meet | Chrome or Edge | A call link and the Leave call control in English or Hindi |
| Microsoft Teams | Chrome or Edge on teams.microsoft.com, [teams.cloud.microsoft](https://learn.microsoft.com/en-us/ecdn/how-to/configure-local-network-access-policy) or teams.live.com, or the installed Windows MSTeams package | An enabled Leave or Hang up button and a microphone toggle, both visible |
| Zoom | Chrome or Edge on a zoom.us web client meeting route, or the installed Windows Zoom client | An enabled Leave or End button and a microphone toggle, both visible |

**Preview limits.** Teams and Zoom recognition currently uses English button labels. Keep browser calls selected with the address bar visible. In a desktop client, reveal the call controls. Hidden controls, different languages or layouts, custom install paths, a vendor update or a different speaker can affect detection or sound. If the card stays hidden, use **Meetings → Record meeting** and stop manually. Real calls including both speakers still need validation.

### Recording settings

Open **Meetings → Recording settings**, choose your microphone and recording preference, then **Save settings**. **Cancel** discards edits. The recording preference applies across browser profiles and Windows meeting apps on this PC. Use **Ask every time** if some accounts or calls should stay private.

**One Vaak microphone.** The microphone shown under the recording source is shared by Voice, Voice Agent, manual recordings, the floating card and the optional browser toolbar. Click its name to change it. A change in Voice also updates Meetings. Choose **Follow Windows default** or pin a physical input. Old per-meeting browser storage is ignored. Windows and meeting app settings stay unchanged.

**Before saving.** A refresh or a reordered device list keeps an unsaved microphone choice if both device IDs still match. If a selected device disappears or becomes ambiguous, reconnect it or choose again. Save stays disabled while the pending choice is unavailable.

**When a mic is missing.** Reconnect it or choose a new one. A pin survives disconnection. Reconnecting never replays a start request. A change takes effect on the next recording. During capture the device stays fixed and losing it can stop the recording. If two inputs have indistinguishable names, rename one in Windows or explicitly select the system default.

The [input lookup](../apps/desktop/src/features/meetings/sharedMicrophone.ts) reads the shared Voice setting and lists WebView and Windows devices without opening a test stream. WebView and native endpoint IDs differ. Physical pins require a unique name match in both lists after normalizing whitespace, case and an optional USB identifier. Windows default and communications roles are handled separately. The app checks the endpoint again just before reserving the microphone.

| Preference | What happens on a verified join |
| --- | --- |
| **Ask every time** (default) | A floating card offers **Record**, **Skip this call** or **Remind in 5 min**. Ignoring it leaves recording off. |
| **Auto-record** (opt-in) | The same card counts down for 10 seconds. Record immediately, skip or ask for a reminder. The reminder returns as a question if the call is still verified. A failed start requires a new decision. |
| **Manual only** | No background call checks or offers. Start recording from Meetings. |

**Auto-record** by itself covers Google Meet. Check **Auto-record Teams and Zoom too** and save to include them. Until then they still ask. Existing Meet-only Auto choices retain their original scope. The app stores the mode in its local data folder. Existing installations without a saved mode start on Ask. An unreadable setting cannot enable Auto. These preferences control the floating offer. The optional pinned toolbar action still requires a click.

**Skip and reminders.** The running app keeps your decision for that call when you switch windows or the floating controls reload. A reminder needs a fresh detection after five minutes and always asks, even in Auto. Skipping revokes any pending click on that offer. A detected end or a change of recording mode clears the choice. The last 16 inactive offers expire after ten minutes away. Exiting Vaak clears them.

In Teams and Zoom, replacing the Leave or End control invalidates recording permission and can stop an active recording. If the window, renderer and route are still the same, a redraw keeps Skip or the original reminder deadline and cannot restart an automatic countdown. A new recording needs fresh confirmation. A verified Rejoin screen clears the previous decision for that call. Two calls in a reused client window with no detectable end or route change can look identical. If a prompt is suppressed, use **Meetings → Record meeting**.

### Record with one click in Vaak · Windows

1. **Check permission before recording.** Choose **Record** on the floating card, or use **Record meeting** on the Meetings page. The manual button works without detection. The default needs no browser Share, extension, calendar, call link or meeting name.
2. **Mic + computer audio** includes your microphone and everything playing on the Windows default output, including other tabs, apps and notifications. Match the speaker in your meeting app to that output. Headphones help prevent echo. **Muting the call leaves the Vaak microphone on.**
3. Look for an advancing timer and check both sources in **Audio details**. Quiet computer sound may mean the call uses another output. Use **Mute my mic in Vaak** to stop the mic only. Pause excludes both inputs. The floating controls offer **Cancel recording** during startup, then mute, pause, resume and stop.
4. Use **Stop and save** when you leave. Vaak checks the original call again after the floating card hands over the microphone. A confirmed end, window closure, a recognized lobby or a different verified call in that window stops capture started from the card. Countdown starts and all Teams or Zoom card starts also stop after 30 seconds without confirmation. Clicking **Record** on a Meet card allows switching tabs to present, so stop manually if the end is hidden. A manual start from the Meetings page always requires an explicit stop. A partial file can remain.
5. Check the saved file and play it back. Manual starts get a timestamped **Meeting** name. Detected calls use **Google Meet**, **Microsoft Teams** or **Zoom** with the local time. The selected Meet tab uses **Google Meet**. Change it with **Rename**.

For **Google Meet only**, open the source selector next to **Mic + computer audio** and choose **Mic + selected Meet tab (preview)**. The two options below use browser tab capture. Neither falls back to computer audio. Only the pinned-icon method requires an extension.

### Record from the browser toolbar · optional Windows preview

1. In **Vaak → Meetings**, select **Mic + selected Meet tab (preview)** and choose **Set up one-click**. This pairs the local desktop app with a private, unpacked extension folder on this PC. It does not install anything into a profile or grant browser permission.
2. In the browser profile that you use for Meet, open `chrome://extensions` or `edge://extensions`. For a development build, enable Developer mode, select **Load unpacked**, choose the folder shown by Vaak and pin **Vaak Meetings**. Only use the folder generated by your own app. Keep it on this PC and private because it contains the pairing key. After updating the extension sources reload the extension.
3. With Vaak running and the call joined, click the pinned **Vaak Meetings** button in that call tab. This click confirms that you have permission to record the current call and your selected Vaak microphone. Wait for **REC** and a running timer. No Share picker, separate connection tab, pasted link or typed title. The floating Record action selects computer audio. Use the pinned icon for the selected tab.
4. Use the toolbar again or Vaak’s **Stop and save**. Check the actual file in **Saved recordings**. **Disconnect** in **Setup instructions** revokes the local pairing for all profiles. Remove the extension separately in the browser if desired.

The [extension](../apps/meetings-extension/) has no permanent site access. It uses the browser’s [tabCapture action](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) and an [offscreen document](https://developer.chrome.com/docs/extensions/reference/api/offscreen). It checks the selected Google Meet route and Leave call control, pins the original tab and document, and holds each batch until it can recheck the call. The audio stream is fed back to the speakers because tab capture otherwise suppresses local playback. Pausing recording preserves listening. Changing the captured document or losing the check stops audio. Keep the meeting in front through startup. A second tab can be used after startup. Simultaneous live Meet presentation still needs a real test.

[Desktop pairing](../apps/desktop/src-tauri/src/meetings/extension.rs) is off by default. On opt-in, the listener binds only to a random loopback port. Both ends prove possession of the per-PC key with fresh nonces and HMAC-SHA256. A matching extension origin and an active Windows call check precede a six-second, single-use browser ticket. The normal main-window and Voice reservation checks still apply. An invalid request cannot fall back to another audio source. A pairing folder confirms setup on disk only. It does not verify extension installation in the active browser profile. Keep the private pairing folder out of source control and backups shared with others.

### Record only the chosen tab · browser Share

1. Open **Meetings** in Vaak and select **Mic + selected Meet tab (preview)**.
2. Choose the browser in that section. Keep the call selected in a separate browser window.
3. **Connect with Share** confirms permission for this call. On the local page press **Choose Meet tab**, select the call with **Share tab audio** on and click **Share**. This gives the local recorder access to tab audio. It does not present anything to other participants. You have two minutes to connect. Leave the connection page open in the background.
4. Wait for the timer. Present from a separate window if needed. Switching tabs within the Meet window, minimizing it, editing the address bar or closing the connection page may interrupt capture. Use **Stop and save** before leaving. The helper waits for the native save result and distinguishes a verified save, missing sound and a dropped connection.

**All online modes.** The timer and file are shared across inputs. **Audio details** shows separate meters. **Mute my mic in Vaak** keeps recording the other side. **Muting yourself only in Meet leaves the Vaak mic on.** Pause excludes both sources from the file and Resume preserves the previous mic setting.

To record in person, select **Mic only**, choose a physical microphone in **Recording settings**, confirm consent and press **Start recording**. This mode only records the mic. Muting it saves silence.

After five seconds of low signal the floating recorder distinguishes **Mic quiet**, **PC quiet**, **Tab quiet** and **No sound detected**. Intentional mute and pause suppress the microphone warning. Check the selected input if you are speaking. A solo call can legitimately have no computer audio. New files retain the mic warning when at least five seconds were unmuted and no mic signal was ever detected. The saved warning distinguishes a quiet shared tab from quiet computer audio and flags gaps when tab packets arrive too slowly. These warnings survive a rename and reopening the library. These signals cannot establish whether speech was intelligible. The floating Voice control reopens the recorder. Voice shortcuts stay suspended until recording ends. Closing or reloading the main window requests a stop.

**Windows preview.** Selected-tab recording passed the [two-hour synthetic checks](#verification) in Chrome and Edge. A real two-person call with physical audio devices still needs verification. Check any **Some tab audio is missing** warning and listen to both voices before relying on a recording. The default Windows computer audio path uses a separate mixer and needs its own hardware test.

If a valid recording loses its title file, look for **Meeting** or **Recovered meeting** and rename it. A missing title does not bypass the WAV, folder or file safety checks.

Open a title in **Saved recordings** to play or seek. Use the row menu to rename, make a clip, export or delete. In **Make clip**, drag both handles or type the start and end in `mm:ss` or `hh:mm:ss`. Choose **Play selection** or export the displayed duration. **Export full recording** saves the whole WAV. Exports go to Downloads and survive deletion from the library.

### How it works

| Area | Implementation |
| --- | --- |
| [Recorder and library](../apps/desktop/src/features/meetings/) | The main window owns consent and controls. It polls native status during capture or playback. The floating capsule releases idle Voice tracks before acknowledging the current recording ID. An active task, a pending microphone open or a missing acknowledgement blocks startup. |
| [Native recorder](../apps/desktop/src-tauri/src/meetings/mod.rs) | One active recording. The native worker checks for a lost device, a locked desktop, stalled packets, sleep and missing controls. It stops on failure and never silently changes inputs. Only the main window can request a start, access files or export. |
| [Floating prompt](../apps/desktop/src-tauri/src/meetings/prompts.rs) | With the preference on and Voice idle, Vaak aims to start a scan every 750 ms and waits at least 610 ms after each response. A recognized call can be followed in its visible window behind another app. In Ask mode a brief unknown result can retain an existing offer for up to six seconds from the last positive observation. In Auto mode a lost check withdraws the countdown. A confirmed end removes it. A lobby or another tab revokes the previous action immediately and keeps only the notification choice for a possible return. A click is rechecked. Its single-use request expires after six seconds. |
| [Browser mic activity](../apps/desktop/src-tauri/src/meetings/mic_activity.rs) | With discovery enabled, Windows may supply local mic-session metadata when call evidence is missing. The capsule ignores a mic-only hint. It does not open a stream, infer a meeting identity or show a question at login. Muted joins can qualify using visible call controls. |
| [Browser connection](../apps/desktop/src-tauri/src/meetings/meet.html) | The [browser picker](https://developer.chrome.com/docs/web-platform/screen-sharing-controls) needs a user gesture. The helper rejects window, screen and audio-less selections. It asks for [focus on the selected tab](https://developer.chrome.com/docs/web-platform/conditional-focus), disables video immediately and stops the video track after a short focus handoff. It never reads or saves images. Only audio from the selected tab goes to Vaak. |
| [Call detection](../apps/desktop/src-tauri/src/meetings/windows_meet.rs) | Windows UI Automation checks installed executable paths and enabled call controls. Browser checks also match the selected document to the visible, unfocused address bar. A temporary key combines the provider, window, process, renderer and recognized route. Teams and Zoom also bind to the Leave or End control's runtime ID. Recreating that control can interrupt tracking. The UI receives opaque references, the provider and an optional browser. No link, title, account or participant data is saved by detection. |
| [Shared tab monitoring](../apps/desktop/src-tauri/src/meetings/call_watch.rs) | Before mic start, Vaak checks the focused call and any pending cancellation. During capture it checks the same browser window, renderer and call about every 550 ms. It buffers audio until the next successful check. A failed or stale check stops recording and discards the unconfirmed tail. |
| [Tab audio and mixing](../apps/desktop/src-tauri/src/meetings/meet_tab.rs) | The helper connects to a temporary 127.0.0.1 port using a one-use key and a matching origin. The [shared reader](../apps/meetings-extension/tab-audio.js) uses the captured tab’s 48 kHz clock to produce 40 ms mono PCM16 blocks at 16 kHz. If the browser lacks an audio track processor or uses a different input rate, the helper uses a Web Audio worklet. The native worker starts the mic once the tab is ready. It mixes both inputs into one mono track, discards stale blocks on control changes and stops on connection loss. |
| [Computer audio](../apps/desktop/src-tauri/src/meetings/computer_audio.rs) | [WASAPI loopback](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording) reads the default render endpoint mix. The mixer converts to mono PCM16 at 16 kHz, bounds clock drift, fills silent playback intervals and uses elapsed time during mic mute. Pause releases both streams. |
| [Windows audio](../apps/desktop/src-tauri/src/meetings/windows_audio.rs) | WASAPI shared input, 16 kHz mono PCM16. The duration counter uses saved frames. The cap is 115,200,000 frames, which is two hours of audio or about 230 MB. Two-hour hardware reliability remains to be measured. |
| [Local storage](../apps/desktop/src-tauri/src/meetings/library.rs) | One directory per UUID under the app's local data `Meetings` folder. A title and a single `audio.part` are written locally. The writer checkpoints about every two seconds and finalizes to `audio.wav`. Opening the library can repair complete frames from an interrupted file as `recovered.wav`. This cannot restore unwritten data. |
| Clip boundaries | Intervals include the first frame and exclude the end frame. An end at the rounded-up duration includes the last partial second. Export writes the exact new WAV header and selected samples only. Windows preview rounds inward to whole milliseconds. |

Discovery requires no calendar, pasted URL or extension. The prompt preference and any optional extension pairing survive restart. Detection never grants consent or relaxes verification during recording.

Recordings, titles and transcript text are ordinary local files without additional app encryption. Keep exports private. A full drive or abrupt power loss can still leave a damaged file.

The built-in Windows player uses a single thread for opening, querying and closing audio. On the test machine it rejected WAV paths of 128 characters or more. If that happens, use **Export WAV** and play the exported copy in another player. This limit affects built-in playback, including preview.

### Transcribe a saved meeting on Windows

**With speakers** runs on Windows x64 after saving. Open **Meetings**, open the recording, then pick the full file or a section. Choose **With speakers**. Select a **Speaker model** for grouping voices and a **Speech model** for the words. Check the language, then press **Transcribe with speakers**. For a Hindi conversation with English words, try **Hindi / Hinglish** to keep the language fixed for each short turn. Auto detection on short or faint sounds can select the wrong language.

- **3D-Speaker** uses about 50 MB on first use. **NVIDIA TitaNet Small** uses about 64 MB, or 41 MB if you already have 3D-Speaker. Both use the local CPU. No NVIDIA graphics card is required. Whisper downloads separately if it is missing.
- Switching the speaker model opens its own result for this selection. To compare, keep the same speech model and language. Exact matches in all turn boundaries let Vaak reuse words already saved. Names stay with their own result. Reopening a selection shows the most recently saved speaker result. The player shows the total before processing. This mode uses no credits and keeps audio local. It does not change the dictation model. **Plain text** and **Vaak credits** remain separate options.
- Play a timestamp to check a voice. Use the pencil next to a speaker to label all that speaker’s turns in this selection. Saving an empty name resets the label. **Copy with speakers** includes the time and label for each transcribed line.
- **Pause after step** stops before the next turn. Reopen the same selection and resume. The new speaker transcript stays beside the WAV in a separate file. **Original transcript** opens earlier text. An unfinished credit request is kept intact.
- Speaker numbers are estimates within one selection. The app does not read participant names, match identities across meetings or infer which voice is yours. Check the audio before trusting a name. Short, faint or overlapping speech may be marked **Speaker unclear**. A mixed track cannot recover speech that never reached the recorder.

### Plain text and managed transcription

1. In **Meetings → Saved recordings**, open the recording. Recording, playback and export do not start transcription or spend credits.
2. In **Transcript**, keep **Full recording** or select **Choose a section…**, set the times and click **Transcribe selection**. You can also start from **Make clip**. Both paths show the method and cost before processing. No clip export is required.
3. **Plain text** uses the last tested local model. Windows x64 can download and verify Whisper Base in the player. This preserves the dictation provider. Local transcription never uploads audio to a hosted service. See [local models](LOCAL_TRANSCRIPTION.md).
4. **Vaak credits** shows the signed-in balance and estimated cost. **Send & transcribe** sends the selected audio to Managed Vaak for hosted processing. The rate is one credit per minute, rounded up to the next second. Ten minutes from an hour costs ten credits. Different overlapping selections are separate jobs and can charge for the overlap. A failed local job never switches to Managed Vaak automatically.
5. Each finished section is saved next to the WAV. Reopen its exact range from the transcript menu to read, copy or resume it. Click a time to play that section. These times mark audio windows of up to one minute locally or five minutes on Managed Vaak. They do not identify individual speakers or words. Pausing or leaving the player prevents the next section from starting. Deleting the recording removes its local transcripts.

Managed processing needs an updated backend with the wallet field `batchEligible` and sufficient `availableMs` for all remaining audio. Live dictation eligibility is independent. The native process rechecks the account and balance, saves the request UUID before sending each section, and uses that UUID to check pending results. After a missing request is confirmed, **Resend this section** reuses the UUID. The backend caches successful results for 15 minutes. If a paid result expires before it can be saved, the player warns about the earlier charge and requires a new approval before another billable request.

## macOS implementation and test matrix

**Meeting recording is unavailable on macOS.** No Mac build, permission flow or recording was tested in this stage. The [desktop preview](MACOS_SUPPORT_PLAN.md) includes Voice support. The [Meetings backend](../apps/desktop/src-tauri/src/meetings/mod.rs) still limits microphone discovery, Room and Meet capture, reminders and playback to Windows. The [dictation focus reader](../apps/desktop/src-tauri/src/platform/macos/focus.rs) identifies a text target. It cannot verify which browser tab is in a call.

**Portable code.** [Route and button classification](../apps/desktop/src-tauri/src/meetings/detection.rs) and [prompt timing and invalidation](../apps/desktop/src-tauri/src/meetings/prompts.rs) now build in unit tests independently of Windows UI Automation. Native start rejects unsupported platforms before reserving the mic. The desktop shows recording availability before setup. Reuse the consent and Voice reservation flow, local browser helper, PCM mixer, WAV writer, recovery and frame-based export. Exercise these with [fake input and known samples](../apps/desktop/src-tauri/src/meetings/tests.rs). Keep recording disabled until the platform can verify the source.

| Area | macOS implementation needed | Check on a Mac |
| --- | --- | --- |
| Call discovery | Identify the [frontmost app](https://developer.apple.com/documentation/appkit/nsworkspace/frontmostapplication). Check [Accessibility trust](https://developer.apple.com/documentation/applicationservices/1459186-axisprocesstrustedwithoptions) before reading the selected document, exact Meet route and Leave button. Keep only a temporary call reference. | Test Chrome and Edge separately. Join muted, cover the window, switch Spaces and enter full screen. Check dismissal, five-minute reminders and access to the floating Stop button. Reject the lobby, lookalikes, a second tab at the same URL and missing or revoked access. |
| Optional mic hint | On macOS 15 or later, evaluate Core Audio’s [process list](https://developer.apple.com/documentation/coreaudio/audiohardwaresystem/processes) and [input activity](https://developer.apple.com/documentation/coreaudio/audiohardwareprocess/isrunninginput). A single recognized browser can offer setup only. Omit this hint when unavailable or ambiguous. | Try browser dictation, device tests, Vaak Voice, multiple browser helpers and concurrent calls. Confirm no audio stream opens and no hint authorizes capture. |
| Selected tab | Open the helper in the [chosen browser](https://developer.apple.com/documentation/appkit/nsworkspace/open%28_%3Awithapplicationat%3Aconfiguration%3Acompletionhandler%3A%29). Verify the same call after Share and throughout recording. Never substitute system audio. | Check [macOS sharing permissions](https://support.apple.com/guide/mac-help/mchld6aa7d23/mac) separately from the browser picker. Try denial, cancellation, wrong tab, no audio, hang-up and navigation. Reject an unverifiable start and discard unconfirmed audio on loss. |
| Microphone | Expand the dictation-only [usage description](../apps/desktop/src-tauri/Info.plist). Check [microphone authorization](https://developer.apple.com/documentation/avfoundation/requesting-authorization-to-capture-and-save-media) and the signed app’s [Audio Input entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.device.audio-input). Enumerate devices, keep the selected input fixed, implement the native `Input` interface and [convert](https://developer.apple.com/documentation/avfaudio/avaudioconverter) to 16 kHz mono PCM16. | Test Room and Meet with built-in, USB and Bluetooth mics. Cover denial, revocation, disconnect, lock, sleep, pause, unmute and Stop during setup. Confirm Voice regains the mic and the app never silently changes inputs. |
| Playback and files | Replace the Windows player with native [segment playback](https://developer.apple.com/documentation/avfaudio/avaudioplayernode/schedulesegment%28_%3Astartingframe%3Aframecount%3Aat%3Acompletionhandler%3A%29). Reuse local file and clip boundaries. | Check seek, Stop, interrupted-file recovery, denied Downloads access and exact clip export. Listen for excluded audio immediately before and after the selection. |

**Evidence needed for release.** Run [desktop builds](../.github/workflows/desktop-ci.yml) for Apple silicon and Intel. The [unsigned preview workflow](../.github/workflows/macos-preview-build.yml) checks bundle metadata. Verify permissions again in the intended distribution build. Record OS, architecture, browser version and device route for each result. Repeat the two-person isolation and two-hour checks below on Mac hardware. Keep call links, page text and participant details out of test logs.

## Proposed meeting experience

**Decision.** Keep the floating Vaak control. Let the user decide about the current call immediately. Keep preferences for future meetings in **Recording settings**. Use one recorder and one set of controls for every supported source. The [interactive preview](MEETINGS-UX.html) shows the proposal. Its settings never reach the desktop app.

### Why the login prompt appeared

The earlier [Voice window](../apps/desktop/src/features/meetings/MeetingCapsule.tsx) displayed **In a Google Meet?** on browser mic activity alone. Voice search or a device check could trigger it. There is no trace for the reported login. The Windows development build now keeps this case quiet and offers recording only on a verified join.

Two consistent joined-call readings at least 600 ms apart can qualify. Muted calls qualify. The floating **Record** button requests computer audio plus mic immediately. Retry is available if startup fails. **Mic only** retains its separate confirmation.

### One flow across providers

| Stage | What the user sees | Required behavior |
| --- | --- | --- |
| Idle or uncertain | Compact Voice control with a Meeting action | Login and a mic signal alone never name a provider or interrupt. On demand explain the evidence and offer Check again. |
| Joined | Record this meeting? · provider and browser, with a trusted profile label when available | Show one card. Offer **Record…**, **Skip this call** and **Remind in 5 min**. A muted join is eligible. |
| Multiple candidates | Which call? | Require a deliberate choice. If another call is already recording, keep its controls and refuse a silent transfer. |
| User decision | Mic + computer audio, including other tabs and apps. | A click is a single recording request. |
| Connect and check | Opening the microphone and Windows output | Confirm the same call when prompted. Manual start needs no tab. A tab-only request must remain tab-only. |
| Recording | One timer, Mute my mic, Pause, Stop & save | Show input levels in Audio details. Warn on a quiet source and explain the difference between muting the meeting mic and the Vaak mic. Pause excludes both. |
| Finish or interrupt | Verifying file, then Saved, Partial or Save not confirmed | Show duration, Play and Export only after file verification. Source loss stops capture and discards the unverified tail. |

**Joining is independent.** On Windows the person joins the call. Vaak can prepare local capture without appearing as a participant. A future **Join** link would open a supported meeting for the user. It would confer no recording permission. A participant bot would require a separate product decision. The current Auto preference covers recording after a verified join only. The optional browser Share flow requires the user to choose the source each time under the [screen capture specification](https://www.w3.org/TR/screen-capture/#dom-mediadevices-getdisplaymedia).

**Sources.** A recording started from the card uses **Mic + computer audio**. This includes other apps on the Windows default output. **Mic only** is an explicit manual choice. The optional Share and toolbar paths verify Google Meet specifically and reject Teams and Zoom. They never switch to computer audio on failure.

### Decisions for one call and future calls

- **Ask every time** is the default. **Manual only** disables discovery. Auto requires a saved choice. A skip or reminder applies to that occurrence. Changing modes clears any pending recording request.
- The [current event](../apps/desktop/src/features/meetings/recorder.ts) has opaque call and notification references, the service for a verified call, an optional browser and a mic-only flag. Do not infer an account from a tab title, browser, window or meeting URL. Keep preferences device-wide until verified identities are available. Fall back to manual selection when account rules cannot be resolved.
- In the future, use verified provider and account IDs, plus a trusted series ID for exceptions. A decision about this occurrence overrides the series, then the account, then the device default. For example, ask on Work, use manual on Personal, prepare the connection page on Client, and suppress prompts for Work / Private 1-on-1. Preparation cannot approve sharing. Clear pending choices on account change or sign-out.
- Remember a skip or reminder per active occurrence through focus changes. A five-minute reminder must recheck the same call. An observed end invalidates its reminder. A newly joined occurrence, even on the same recurring link, needs a fresh decision. Use a short-lived notification identity separate from the revocable capture reference. Never revive an old recording grant to recover a reminder.
- Route a positive click through the existing native recheck and main window. Bind the one-time confirmation to the selected call, source and user session. Consume once and invalidate on timeout, cancellation, change of source, sign-out or call end. Do not persist consent, pre-check a box or send an unconditional true flag.

### Stronger testing and diagnostics

**Tracing a late Windows prompt.** In `%LOCALAPPDATA%\ai.vaak.desktop\logs\backend-<PID>.log`, find the UTC time of the incident. Filter for `meeting_detection`, `meeting_prompt_` and `capsule_popup_resize_failed`. The detector logs state changes, long gaps and a heartbeat after about 60 seconds of unchanged polling. These events use fixed labels and timings. They omit meeting links, titles, identifiers, names, chat and audio. Filter out unrelated application log entries before sharing.

- A typical Ask flow is `confirmed_once` → `offer` → `meeting_prompt_mounted` → `meeting_prompt_in_view` → `ended` → `meeting_prompt_unmounted`. `scan_ms` measures the scan, `gap_ms` the interval between completed polls and `since_first_ms` the age of the current candidate. The detector cannot timestamp the user's actual join before it sees the first signal.
- `renderer_unavailable` or `document_missing` means the browser has yet to expose the selected page to Windows. `warmed=true` indicates an accessibility request succeeded. A later scan must still verify the route, address and call controls. `document_route`, `address_unconfirmed` and `controls` identify the last check reached. `scan_timeout` discards a slow result after 1.5 seconds. `worker_busy` prevents overlapping scans while that worker finishes.
- Check `voice_busy`, `manual`, `skipped` and `reminder_pending` for reasons an offer may be withheld. Compare `offer` with the renderer's `at_ms` (Unix milliseconds) and `elapsed_ms` (since mount for layout events). A brief `clipped` can occur during resize. Persistent clipping, `hidden`, `capsule_popup_resize_failed` or a missing `in_view` warrant a window check. `in_view` verifies the dialog fits in the visible webview. It cannot tell if another app covered the window.

1. **Explain the outcome.** Add a local **Why?** control in Meetings with the last state, elapsed time and an actionable reason. Examples include mic activity only, waiting for the call tab, Voice busy, skipped, reminder pending, unsupported source or audio missing. Use an opt-in short-lived trace with relative time, browser, reason and a disposable attempt number only. Exclude links, titles, email addresses, account IDs, participants and audio.
2. **Exercise transitions.** The first audit reproduced repeated prompts on A → B → A. Separate native and desktop regression tests now cover rotating call references, Skip and five-minute reminders. Switching back requires a fresh call check. Notification identity survives a switch for up to ten minutes from the last observation, bounded to 16 recent offers. A confirmed end or disabling prompts clears it. A real two-account switching test is still needed.
3. **Measure discovery.** Preserve the existing pilot of 10 real instant and 10 scheduled Meet joins across Chrome and Edge. Require at least 9/10 within ten seconds in each group. Score 10 other-app calls separately for discovery. Of 30 negatives allow at most one false verified offer. Report weak hints separately and require zero login-only interruptions. Include muted users, focus changes, failed dictation, sign-out and overlapping windows. Require zero duplicate offers and unintended starts.
4. **Measure capture separately.** Test both voices, mute, pause, recovery and two full two-hour runs. For computer capture verify the stated output scope, a quiet source, device changes and manual stop. For Share verify explicit selection, wrong-tab rejection and zero unrelated audio. Require zero unpaired frames and a browser save confirmation at the duration limit. Include a 1.1-second recorder stall and a separate 1.32-second browser delivery delay. A prompt pass cannot release the recorder. Keep release of all three behind the live Meet criteria and validate each provider separately.

Run `python -B tools/meetings/test_meeting_design.py` with Python Playwright and installed Chrome and Edge. It tests the offline preview only. The [desktop tests](../apps/desktop/src/features/meetings/MeetingCapsule.test.tsx) use mock native status events. Neither proves real-call accuracy or recording fidelity.

## Follow-up work and release criteria

**Live Google Meet validation for tab-only mode.** In Chrome and Edge separately, use two consenting participants with headphones. Record different phrases and numbers from each side while a third unrelated tab plays a distinct sound. Play the saved WAV and check that both phrases are intelligible and the third sound is absent. Repeat with Vaak mic mute, pause, a silent participant, share cancellation, the browser in the background and the chosen tab closing. Confirm that stopping sharing ends the recording. A real Google Meet call and a two-hour live capture still need this check.

**Isolated Zoom and Teams audio.** The floating action uses the disclosed Windows mix. Capture restricted to a single desktop process remains disabled. The older Windows process-loopback test recovered 6 of 6 Other signals and 0 of 4 Communications signals with both Rust and C++. That capture path is separate from browser sharing. [Run the checks and examine the fixtures](../tools/meetings/README.md).

- Use two consenting endpoints for Zoom and Teams separately. Cover wired, USB and Bluetooth headsets and laptop speakers. Verify the exact version, output route and selected application before each call.
- For computer audio, check both voices in the saved mix and verify the effect of a mismatched output. For a future isolated source, listen to the saved application track in isolation. A second person should be able to repeat the far-end phrase and numbers without seeing them. Include an unrelated source as a negative control and verify it is absent. Repeat with mute, route changes, reconnection, overlapping meetings and a call ending.
- Stop on source ambiguity. Do not fall back to whole-computer audio. Test macOS independently before exposing that option.

**Call detection limits.** The picker can share any tab. The helper rejects a non-Meet origin when the selected page exposes one via [Capture Handle](https://developer.chrome.com/docs/web-platform/capture-handle). Otherwise the app relies on browser focus and observed call controls. This cannot prove the identity of every selected stream. Rapid switches between samples can be missed. Verify your selection and stop before navigating the shared tab. A changed Meet layout, hidden controls, other languages or a browser policy can prevent detection. Test live sessions, dismissal and five-minute reminders before release. The [older simulation](../tools/meetings/prompts.py) covers a separate approach.

**Transcription release checks.** Use an authorized test wallet and a synthetic recording to verify actual billing, interruption recovery and cache expiry against the target backend before rollout. Compare Hindi, English and code-switched audio across section boundaries. Validate both local speaker models against consented reference turns before release, including overlap and short replies. Live captions, notes and cross-meeting tasks remain separate work.

## Verification

A Windows native test passed a selected 78,480-frame clip from the bundled English sample through the installed Whisper Base worker. It excluded one second of silence on each side, compared the extracted WAV byte for byte, then saved and reopened the transcript. A separate Chromium walkthrough used the real Meetings UI with simulated desktop commands. It checked a 10-minute quote on an hour-long recording, the bundled sample decoder, two local windows and reopening a saved clip without a repeat request. No personal recording, cloud provider or paid wallet was used for these checks.

The browser audio check used a local WebRTC peer, the real tab picker in isolated Chrome and Edge profiles and a simulated microphone. It measured the saved WAV for both source signals and an unrelated tab's marker. No live Google account or physical microphone was used. On 29 December, sampled tones passed despite 154.24 seconds of unpaired microphone audio in Chrome and 0.48 seconds in Edge. This is why the test also counts unpaired frames.

On 30 December 2026 the Windows rerun used the captured tab’s clock and allowed incoming packets to drain after the desktop saved the file. Chrome 159 ran for 7,200.29 seconds and Edge 159 for 7,200.25 seconds. Both confirmed **Recording saved** at the duration limit. Each WAV had 115,200,000 frames (230,400,044 bytes), zero unpaired frames and all 7,199 half-second samples within the thresholds for the two sources and the unrelated tab.

The separate desktop layout check used a simulated desktop bridge. The ten-minute export contained 19,200,044 bytes and excluded the surrounding markers.

Run from the repository root with desktop dependencies installed. The separate [probe tests](../tools/meetings/) do not require a live client.

```powershell
npm.cmd --prefix apps/desktop run typecheck
npm.cmd --prefix apps/desktop run lint
npm.cmd --prefix apps/desktop run test -- --maxWorkers=2 --testTimeout=15000
python -B -m unittest discover -s tools/meetings -p "test_*.py"
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --lib -j 2
```

For the **toolbar integration test**, use Windows, Python Playwright with its matching Chromium, and Python websockets. The [isolated fixture](../tools/meetings/check_extension.py) uses a temporary profile, local synthetic sources and a test-only shortcut. When the window titled **Vaak offline extension test** is ready, press **Ctrl+Shift+9** there once. The production extension does not register that shortcut. For an automated run with Microsoft Edge installed, set `$env:VAAK_MEET_TEST_BROWSER = "msedge"` before the command. Edge triggers the toolbar action on the test tab in an isolated profile.

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --lib paired_toolbar_end_to_end -- --ignored --nocapture
```

The native fixture uses the actual pairing handshake, ticket, tab transport, mixer and WAV writer with a generated 400 Hz mic, an 800 Hz call tab and an unrelated 1400 Hz tab. It deliberately omits the interactive Windows foreground scan, the desktop UI event and the user's microphone. Run `python -B tools/meetings/check_extension.py` separately for the document-change test using a local stub receiver. Neither check exercises a live call.

The optional [tab audio check](../tools/meetings/check_meet.py) requires Python with Playwright and the selected browser installed. It uses a local WebRTC connection, isolated browser tabs and synthetic tones with physical playback disabled.

```powershell
foreach ($browser in 'chrome', 'msedge') {
    $env:VAAK_MEET_TEST_BROWSER = $browser
    cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --lib meet_tab_end_to_end -- --ignored --nocapture
}
```

To test a brief scheduling delay use `meet_tab_backlog` in place of `meet_tab_end_to_end` above. This keeps both sources running while the recording worker stalls for 1.1 seconds. The desktop then stops capture while the browser is still sending packets. The test waits 300 ms to simulate a slow save and checks that the browser receives the confirmation. To delay the browser alone, set `$env:VAAK_MEET_TEST_DELIVERY_GAP = "1"` and run `meet_tab_end_to_end`. The test holds the first 33 tab packets for 1.32 seconds and then releases them in order. Remove the variable before an ordinary run.

A separate queue now holds at most three seconds of mic samples while waiting for delayed tab packets. The tab still provides the recording timeline. Above a 120 ms backlog the mixer removes one low-amplitude mic sample per 40 ms block. Above 240 ms it removes up to two, spread across the two halves of the block. If the tab keeps delivering too slowly, some microphone samples have no matching tab audio. Once the mic backlog reaches 240 ms for at least half a second, the mixer can retain one extra 40 ms mic block with each fresh tab packet. It does this only when the packets are at least 20 ms apart, avoiding catch-up bursts. **Some tab audio is missing** appears during recording and in the saved library. Verify playback before relying on either voice. A three-second outage or a full queue still stops capture. No missing tab speech is synthesized, and no other audio source is opened.

For a two-hour wall-clock run use `meet_tab_two_hour_soak` in place of `meet_tab_end_to_end` above. Each run needs space for a 230,400,044-byte WAV and the temporary browser profile. It drives the actual local browser audio path with a generated mic, a WebRTC tone and an unrelated tab. The test reads back and removes the synthetic file, then checks the frame cap, sampled audio and the count of microphone frames without matching tab audio. For a continuous synthetic source, require zero such frames even when every sampled tone meets its threshold. The log reports the cumulative count each minute. Distinguish these intervals from a deliberately silent participant. It omits discovery, the foreground check, physical audio hardware and live Meet.

The [guarded capture check](../tools/meetings/check_window.py) also requires an unlocked Windows desktop. It opens four isolated browser windows in sequence with simulated pages served locally, synthetic audio and a fake mic. If needed, bring only the **Vaak test capture fixture** window to the front within 40 seconds. Let the test select its own fixture. It checks rejection of an unrelated page, hanging up, navigating away, replacing one call with another in the same document and the saved audio around each boundary. No personal browser profile or live Meet account is required.

```powershell
foreach ($browser in 'chrome', 'msedge') {
    $env:VAAK_MEET_TEST_BROWSER = $browser
    cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --lib guarded_browser_capture -- --ignored --nocapture
}
```

The optional Windows playback check uses the current output with a silent WAV. It starts, polls, stops and reopens the player from different callers without opening an input.

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline --lib silent_playback_survives_caller_thread_changes -- --ignored
```

Before release, verify a consenting room recording with an actual microphone, denied access, an unplugged device, quiet speech, five seconds of silence, Voice shortcut contention, lock and unlock, window close, reload, sleep, crash recovery, low disk space and a full two-hour session. Compare elapsed time and saved audio, listen across pause and mute boundaries, then check that clip playback and WAV export omit both surrounding phrases. Verify that closing the application stops playback and capture. Repeat the recording checks during onboarding and after Voice setup.
