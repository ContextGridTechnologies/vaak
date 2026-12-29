# Vaak Meetings design review

[Try the proposed screens](MEETINGS-REDESIGN.html#home) · [Current Windows behavior](MEETINGS.md)

**Decision for review**

Lead with **Record meeting**. Show what goes into the file next to the button. A service name belongs on a detected call, in the prompt preference, or on a source that really is restricted to that service. Leave names optional.

This is an interactive design proposal. Audio, calls, files, device names and account settings are simulated. Refresh to start over. The Windows development build now has the single recording action, compact controls, saved recording view and clip editor. It also has three recording preferences in [Recording settings](MEETINGS.md#recording-settings). The earlier simulated preference switch in this preview remains a design reference.

## What three independent reviewers found

Each agent walked through the interface from a different user perspective using the current 1043 × 771 Windows screenshot, the React flow and controlled tests. These are usability hypotheses to validate with people. The test suites overlap and count once.

| User goal | Friction observed | Proposed change |
| --- | --- | --- |
| Start quickly after joining | The first choice is Google Meet or Room. The default action actually records the microphone and Windows output. The button sits about 475 px down the window. | [Home](MEETINGS-REDESIGN.html#home) puts the button and audio scope first. Keep microphone-only and selected-tab options in the source menu. |
| Switch between calls and accounts | The PC-wide preference competes with the current call. Muting in the meeting leaves the Vaak mic running. The compact timer requires opening the app to pause or mute. | [Call prompt](MEETINGS-REDESIGN.html#prompt) keeps the choice specific to this call. Put the rule in [settings](MEETINGS-REDESIGN.html#settings). Give the [recording controls](MEETINGS-REDESIGN.html#recording) separate mic mute and all-audio pause. |
| Check the right recording and save a clip | Only two of four rows fit in the initial view. Two files shared the same name and minute. Five actions competed on every row. | Open [the exact saved item](MEETINGS-REDESIGN.html#saved) with time down to seconds, duration, playback and rename. Move occasional actions into a menu. Give [clip export](MEETINGS-REDESIGN.html#clip) a clear range and duration. |

## Walk through the proposal

1. On **Meetings**, check the source. Click **Record meeting** once. A manual recording uses a generic name. No service picker, title field or tab sharing is needed for computer audio.
2. On **Call prompt**, skip one call, then revisit the prompt and record. The recording choice applies to that call. Browser prompts are a preference on this PC across profiles. A detected service cannot identify which account the user wants to record.
3. Mute the Vaak mic, pause, then resume. Check that the clock stops during pause and the microphone stays muted after resume. Stop and save.
4. Try [Quiet audio](MEETINGS-REDESIGN.html#quiet), mute the mic and save again. Check for a flat line while both inputs are silent and a warning on the saved item. A computer signal could come from another app. Listening is how the user checks the other speaker.
5. Rename the saved recording and select a short clip. Confirm the selected duration before exporting. The prototype creates no files.

## Design targets

| Task starting from the stated screen | Earlier build | New Windows build |
| --- | --- | --- |
| Start from Meetings with a ready default mic | 1 click | 1 click, visible at the top |
| Start from the detected-call offer | 1 click | 1 click |
| Mute or pause from the floating recording control | 2 clicks | 1 click |
| Confirm which file was just saved | Match a notice to the list | The saved item opens directly |

Keep the source explicit. A computer recording includes sounds from other apps routed to the Windows default output. The call's mute control and Vaak's mic control are independent. If selected-tab capture fails, stay in that mode and explain how to retry. Ask by default. Automatic recording requires an explicit setting and a verified call.

The [Windows recorder](../apps/desktop/src-tauri/src/meetings/mod.rs) now uses a generic name for a manual computer audio start. The [library](../apps/desktop/src/features/meetings/MeetingLibrary.tsx) associates saved output and quiet computer audio warnings with the file ID. The [floating control](../apps/desktop/src/features/meetings/MeetingCapsule.tsx) can mute, pause, resume and stop the active recording.

## Windows development build

At 1043 × 771, the actual desktop app showed the button center about 189 px down, with four complete saved rows visible. **Recording settings** showed **Ask every time** selected. The local verification report at `output/meetings/usability/verification/RESULTS.md` separates controlled browser tests from live call requirements.

## Earlier design verification

The existing Windows screen was inspected in the running desktop app. Its Meetings component was also rendered with a simulated device and four sample recordings. In the current 1043 × 771 window the center of Record sits about 475 px below the top. In the proposed 1043 × 771 preview it sits about 167 px down. Two complete rows were visible before and four fit now. The current window includes a Windows title bar and the proposal includes a separate preview navigation bar.

All 38 existing Meetings UI tests passed with mocked native commands. The standalone design and the local preview passed in isolated Chrome 159 and Edge 159 across seven views at widths of 320, 375, 768, 1043 and 1366 px. Checks covered direct start, cancelled Share, dismissing the prompt, the preference switch, compact controls, mute through pause, a silent input, rename, cancelling delete, both clip handles and a 15-second selection. The browsers made no additional page requests or downloads.

Local review evidence is under `output/meetings/ux-review/` in this checkout. It includes the current component with sample data in `old/current.png`, the proposed view in `1043-home.png` and the test logs. No live call or audio was used.

## Reproduce the preview

Open the HTML file directly or run `python -B tools/meetings/preview.py --redesign` and open [the local preview](http://127.0.0.1:4174/). Run `python -B tools/meetings/test_meeting_redesign.py` for the file or add `--local` to check the local server. These checks exercise simulated states. Live capture, speech quality and real meeting detection have separate acceptance tests.
