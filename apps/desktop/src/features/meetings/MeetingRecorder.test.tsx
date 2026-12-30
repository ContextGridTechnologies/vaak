import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTauriCommandHarness, expectTauriCommand } from "@/test/tauri";
import { releaseMeetingMic } from "@/hooks/voiceMicrophone";
import { MeetingRecorder } from "./MeetingRecorder";
import { matchMicrophones } from "./sharedMicrophone";

const idle = { phase: "idle", id: null, frames: 0, level: 0, error: null, playingId: null, playbackFrames: 0 };
const live = { ...idle, phase: "recording", id: "room", frames: 16_000, level: .3 };
const saved = { id: "room", title: "Design review", frames: 960_000, createdAt: 1767000000000, recovered: true };

afterEach(() => { localStorage.removeItem("vaak.meetingMic"); releaseMeetingMic(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function chooseSource(value: string) {
  fireEvent.change(screen.getByLabelText("Recording source"), { target: { value } });
}

function connectTab() {
  chooseSource("tab");
  fireEvent.click(screen.getByRole("button", { name: "Connect with Share" }));
}

function settings() {
  fireEvent.click(screen.getByRole("button", { name: "Recording settings" }));
}

async function saveSettings() {
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

async function selectMic() {
  settings();
  fireEvent.change(screen.getByLabelText("Microphone"), { target: { value: "mic-1" } });
  await saveSettings();
}

async function makeClip() {
  fireEvent.click(await screen.findByRole("button", { name: /More actions for Design review/ }));
  fireEvent.click(screen.getByRole("button", { name: "Make clip" }));
}

function setup(initial: unknown = idle) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  const media = Object.assign(new EventTarget(), {
    enumerateDevices: vi.fn().mockResolvedValue([
      { kind: "audioinput", label: "Studio mic", deviceId: "web-1" },
      { kind: "audioinput", label: "Microphone Array (Intel® Smart Sound)", deviceId: "web-array" },
      { kind: "audioinput", label: "Realtek", deviceId: "web-jack" },
    ]),
    getUserMedia: vi.fn(),
  });
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { mediaDevices: media }));
  const api = createTauriCommandHarness();
  let selected = { mode: "system" };
  api.resolveCommand("get_microphone_selection", () => selected);
  api.resolveCommand("save_microphone_selection", (args: {selection: typeof selected}) => selected = args.selection);
  api.resolveCommand("meeting_status", initial);
  api.resolveCommand("meeting_prompts", "ask");
  api.resolveCommand("meeting_waveform", [0, 4000, 0]);
  api.resolveCommand("meeting_transcript", null);
  api.resolveCommand("device_models", { direct: true, selected: "tiny", runtimeBytes: 0,
    models: [{ id: "tiny", bytes: 77691713, ready: true }] });
  api.resolveCommand("meeting_list", []);
  api.resolveCommand("meeting_devices", [{ id: "mic-1", name: "Studio mic" }]);
  api.resolveCommand("meeting_start", live);
  const lock = vi.fn();
  const { rerender } = render(<MeetingRecorder onActiveChange={lock} />);
  return { api, lock, rerender, media };
}

const endpoints = [
  { id: "jack", name: "Realtek", isDefault: true },
  { id: "array", name: "Microphone Array (Intel® Smart Sound)", isDefault: false },
];
const shared = { mode: "manual", deviceId: "web-array" } as const;

describe("Matching Voice with the Windows capture endpoint", () => {
  const array = { kind: "audioinput", deviceId: "web-array", label: endpoints[1].name + " (abcd:0123)" } as const;
  it("uses the selected physical input and rejects hidden labels, duplicates, and output devices", () => {
    expect(matchMicrophones(shared, endpoints, [array]).mic?.id).toBe("array");
    expect(matchMicrophones(shared, endpoints, [{ ...array, label: "" }]).mic).toBeUndefined();
    expect(matchMicrophones(shared, endpoints, [array, { ...array, deviceId: "another" }]).mic).toBeUndefined();
    expect(matchMicrophones(shared, endpoints, [{ ...array, kind: "audiooutput" }]).mic).toBeUndefined();
  });

  it("resolves default and communications aliases separately, without conflating them with a physical input", () => {
    const inputs = [endpoints[0], { ...endpoints[1], isCommunications: true }];
    const alias = { ...array, deviceId: "default", label: "Default - " + array.label };
    expect(matchMicrophones({ mode: "system" }, inputs, []).mic?.id).toBe("jack");
    expect(matchMicrophones({ mode: "system" }, inputs, [alias]).mic?.id).toBe("array");
    expect(matchMicrophones({ mode: "manual", deviceId: "communications" }, inputs, []).mic?.id).toBe("array");
    expect(matchMicrophones(shared, inputs, [alias]).mic).toBeUndefined();
  });
});

describe("Meeting Recorder", () => {
  it("offers only the chosen clip for transcription and reopens its saved text from the player", async () => {
    const { api } = setup();
    const clip = { startFrame: 32_000, endFrame: 64_000 };
    const result = { model: "tiny", ...clip, parts: [{ ...clip, text: "Two seconds only" }] };
    api.resolveCommand("meeting_list", [saved]);
    fireEvent.click(await screen.findByRole("button", { name: /Open Design review/ }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Transcript range" }), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "00:02" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "00:04" } });
    fireEvent.click(screen.getByRole("button", { name: "Transcribe selection" }));
    expect(await screen.findByRole("combobox", { name: "Transcript range" })).toHaveValue("32000-64000");
    expect(api.calls.some(c => c.command === "meeting_transcribe")).toBe(false);
    api.resolveCommand("meeting_list", [{ ...saved, transcriptRanges: [[32_000, 64_000]] }]);
    api.resolveCommand("meeting_transcribe", result);
    fireEvent.click(await screen.findByRole("button", { name: "Transcribe locally" }));
    await screen.findByText("Two seconds only");
    expectTauriCommand(api, "meeting_transcribe", { ...clip, id: saved.id, model: "tiny", action: "local", offset: 32_000 });
    api.resolveCommand("meeting_transcript", ({ startFrame }: { startFrame: number }) => startFrame === 32_000 ? result : null);
    fireEvent.click(screen.getByRole("button", { name: "Meetings" }));
    fireEvent.click(await screen.findByRole("button", { name: /Open Design review/ }));
    const ranges = await screen.findByRole("combobox", { name: "Transcript range" });
    expect(ranges).toHaveValue("full");
    fireEvent.change(ranges, { target: { value: "32000-64000" } });
    await screen.findByText("Two seconds only");
    expect(api.calls.filter(c => c.command === "meeting_transcribe")).toHaveLength(1);
  });

  it("transcribes a saved recording in local windows without sending audio to a provider", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_list", [{ ...saved, frames: 960_001 }]);
    api.resolveCommand("meeting_transcribe", ({ offset }: { offset: number }) => ({
      model: "tiny", startFrame: 0, endFrame: 960_001,
      parts: [{ startFrame: 0, endFrame: 960_000, text: "first" },
        ...(offset ? [{ startFrame: 960_000, endFrame: 960_001, text: "second" }] : [])],
    }));
    fireEvent.click(await screen.findByRole("button", { name: /Open Design review/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Transcribe locally" }));
    await screen.findByText("second");
    expect(screen.getByText("first")).toBeVisible();
    expectTauriCommand(api, "meeting_transcribe", { id: saved.id, model: "tiny", action: "local",
      startFrame: 0, endFrame: 960_001, offset: 960_000 });
    expect(api.calls.some(c => c.command.startsWith("cloud_") || c.command === "transcribe_recording")).toBe(false);
  });

  it.each(["manual", "prompt", "toolbar"])("uses the Voice mic for a %s start even if Windows and legacy Meetings disagree", async entry => {
    localStorage.setItem("vaak.meetingMic", "jack");
    const { api, lock, rerender, media } = setup();
    api.resolveCommand("get_microphone_selection", shared);
    api.resolveCommand("meeting_devices", endpoints);
    const start = screen.getByRole("button", { name: "Record meeting" });
    await waitFor(() => expect(start).toBeEnabled());
    if (entry === "manual") fireEvent.click(start);
    else rerender(<MeetingRecorder onActiveChange={lock} detectedCall={{
      id: "call", browser: "chrome", ...(entry === "toolbar" ? { fromExtension: true } : { computerRequest: "ticket" }),
    }} />);
    await waitFor(() => expect(api.calls.find(c => c.command === "meeting_start")?.args?.deviceId).toBe("array"));
    expect(media.getUserMedia).not.toHaveBeenCalled();
  });

  it.each(["refresh", "devicechange"])("keeps an unsaved, still-matching microphone through %s", async event => {
    const { api, media } = setup();
    api.resolveCommand("meeting_devices", endpoints);
    await screen.findByText(/Microphone Array/, { selector: "option" });
    settings();
    fireEvent.change(screen.getByLabelText("Microphone"), { target: { value: "array" } });
    api.resolveCommand("meeting_devices", [...endpoints].reverse());
    if (event === "refresh") fireEvent.click(screen.getByRole("button", { name: "Refresh microphones" }));
    else await act(() => { media.dispatchEvent(new Event("devicechange")); });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save settings" })).toBeEnabled());
    expect(screen.getByLabelText("Microphone")).toHaveValue("array");
    await saveSettings();
    expectTauriCommand(api, "save_microphone_selection", { selection: shared });
    expect(media.getUserMedia).not.toHaveBeenCalled();
  });

  it.each(["removed", "remapped", "ambiguous"])("requires another choice when an unsaved microphone is %s", async event => {
    const { api, media } = setup();
    api.resolveCommand("meeting_devices", endpoints);
    await screen.findByText(/Microphone Array/, { selector: "option" });
    settings();
    fireEvent.change(screen.getByLabelText("Microphone"), { target: { value: "array" } });
    if (event === "removed") api.resolveCommand("meeting_devices", [endpoints[0]]);
    if (event === "ambiguous") api.resolveCommand("meeting_devices", [...endpoints, { ...endpoints[1], id: "other" }]);
    if (event === "remapped") media.enumerateDevices.mockResolvedValue([
      { kind: "audioinput", label: endpoints[1].name, deviceId: "different-device" },
    ]);
    await act(() => { media.dispatchEvent(new Event("devicechange")); });
    expect(await screen.findByRole("alert")).toHaveTextContent("This microphone is no longer available");
    expect(screen.getByLabelText("Microphone")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
    expect(api.calls.some(c => c.command === "save_microphone_selection")).toBe(false);
    fireEvent.change(screen.getByLabelText("Microphone"), { target: { value: "system" } });
    await saveSettings();
    expect(api.calls.some(c => c.command === "save_microphone_selection")).toBe(false);
  });

  it("reopens a mic-only recording without labeling it as a Meet tab or starting twice", async () => {
    const { api } = setup({ ...live, tabLevel: null, systemAudio: false });
    expect(await screen.findByText("Room meeting")).toBeVisible();
    expect(screen.queryByText(/Google Meet/)).toBeNull();
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("shows a live warning when some tab audio was late even with both meters active", async () => {
    setup({ ...live, tabLevel: 0.6, provider: "meet", tabGapFrames: 640 });
    expect(await screen.findByRole("alert")).toHaveTextContent(/some tab audio is missing/i);
    expect(screen.getByRole("button", { name: "Stop and save" })).toBeEnabled();
  });

  it("keeps the partial tab warning after reopening a saved meeting", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_list", [{ ...saved, tabGap: true }]);
    fireEvent.click(await screen.findByRole("button", { name: /Open Design review/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/some tab audio is missing/i);
  });

  it("retains a saved tab warning without implying the computer output was captured", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_list", [{ ...saved, quietTab: true }]);
    fireEvent.click(await screen.findByRole("button", { name: /Open Design review/ }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/no sound detected from the shared tab/i);
    expect(alert).not.toHaveTextContent(/computer/i);
  });

  it("explains a partial settings save and retries only the failed recording preference", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_devices", endpoints);
    api.resolveCommand("meeting_set_prompts", vi.fn().mockRejectedValueOnce("Cannot write preference").mockResolvedValue(undefined));
    await screen.findByText(/Microphone Array/, { selector: "option" });
    settings();
    fireEvent.change(screen.getByLabelText("Microphone"), { target: { value: "array" } });
    fireEvent.click(screen.getByRole("radio", { name: "Manual only" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Microphone saved.*recording preference.*Cannot write preference/i);
    expect(screen.getByLabelText("Microphone")).toHaveValue("array");
    await saveSettings();
    expect(api.calls.filter(c => c.command === "save_microphone_selection")).toHaveLength(1);
    expect(api.calls.filter(c => c.command === "meeting_set_prompts")).toHaveLength(2);
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("updates the single Voice preference only on Save and follows Voice changes", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_devices", endpoints);
    await screen.findByText(/Microphone Array/, { selector: "option" });
    settings();
    fireEvent.change(screen.getByLabelText("Microphone"), { target: { value: "array" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.calls.some(c => c.command === "save_microphone_selection")).toBe(false);
    settings();
    fireEvent.change(screen.getByLabelText("Microphone"), { target: { value: "array" } });
    await saveSettings();
    expectTauriCommand(api, "save_microphone_selection", { selection: shared });
    expect(localStorage.getItem("vaak.meetingMic")).toBeNull();
    settings();
    expect(screen.getByLabelText("Microphone")).toHaveValue("array");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    api.resolveCommand("get_microphone_selection", { mode: "system" });
    await act(() => api.emitEvent("vaak://microphone-selection-changed", { mode: "system" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Record meeting" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Record meeting" }));
    await waitFor(() => expect(api.calls.find(c => c.command === "meeting_start")?.args?.deviceId).toBe("jack"));
  });

  it("blocks disconnected or ambiguous Voice mics, recovers on reconnect and never replays a request", async () => {
    const { api, lock, rerender, media } = setup();
    api.resolveCommand("get_microphone_selection", shared);
    api.resolveCommand("meeting_devices", [endpoints[0]]);
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={{ id: "call", browser: "chrome", computerRequest: "ticket" }} />);
    await screen.findByText(/Realtek/, { selector: "option" });
    const start = screen.getByRole("button", { name: "Record meeting" });
    expect(start).toBeDisabled();
    api.resolveCommand("meeting_devices", [...endpoints, { ...endpoints[1], id: "array-2" }]);
    await act(() => { media.dispatchEvent(new Event("devicechange")); });
    expect(start).toBeDisabled();
    api.resolveCommand("meeting_devices", endpoints);
    await act(() => { media.dispatchEvent(new Event("devicechange")); });
    await waitFor(() => expect(start).toBeEnabled());
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("does not silently change inputs on a stale click or a failed settings write", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_devices", endpoints);
    await screen.findByText(/Microphone Array/, { selector: "option" });
    settings();
    api.rejectCommand("save_microphone_selection", "Settings could not be saved");
    fireEvent.change(screen.getByLabelText("Microphone"), { target: { value: "array" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Settings could not be saved");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    api.resolveCommand("get_microphone_selection", shared);
    fireEvent.click(screen.getByRole("button", { name: "Record meeting" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/microphone changed/i);
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("keeps the in-progress mic fixed and applies the next selection after stop", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_devices", endpoints);
    api.resolveCommand("get_microphone_selection", shared);
    api.resolveCommand("meeting_status", idle);
    await screen.findByText(/Microphone Array/, { selector: "option" });
    fireEvent.click(screen.getByRole("button", { name: "Record meeting" }));
    const stop = await screen.findByRole("button", { name: "Stop and save" });
    api.resolveCommand("meeting_status", live);
    api.resolveCommand("get_microphone_selection", { mode: "system" });
    await act(() => api.emitEvent("vaak://microphone-selection-changed", { mode: "system" }));
    expect(api.calls.filter(c => c.command === "meeting_start").map(c => c.args?.deviceId)).toEqual(["array"]);
    api.resolveCommand("meeting_control", idle);
    fireEvent.click(stop);
    await screen.findByRole("button", { name: /Vaak mic · Realtek/ });
    expect(api.calls.filter(c => c.command === "meeting_start")).toHaveLength(1);
  });

  it("shows a persistent warning on silent saved files independently of the PC warning", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_list", [{ ...saved, quietMic: true, quietOutput: true }]);
    fireEvent.click(await screen.findByRole("button", { name: /Open Design review/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/no sound detected/i);
  });

  it("offers one general action and changes recording policy only on Save", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_prompts", "ask");
    api.resolveCommand("meeting_set_prompts", undefined);
    api.resolveCommand("meeting_devices", [{ id: "m", name: "Default mic", isDefault: true }]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Record meeting" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Google Meet" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Room" })).toBeNull();
    expect(screen.queryByText(/Google Meet/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recording settings" }));
    expect(screen.getByText(/Google Meet, Teams and Zoom/)).toBeVisible();
    expect(screen.getByRole("radio", { name: "Ask every time" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Auto-record" }));
    expect(screen.getByText(/10 seconds/)).toBeVisible();
    expect(api.calls.some(c => c.command === "meeting_set_prompts")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expectTauriCommand(api, "meeting_set_prompts", { mode: "auto" }));
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("keeps a previous Meet-only Auto choice scoped until the user opts in and saves", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_prompts", "auto");
    api.resolveCommand("meeting_set_prompts", undefined);
    await screen.findByText("Studio mic");
    settings();
    const include = screen.getByRole("checkbox", { name: /Auto-record Teams and Zoom/ });
    expect(include).not.toBeChecked();
    fireEvent.click(include);
    expect(api.calls.some(c => c.command === "meeting_set_prompts")).toBe(false);
    await saveSettings();
    expectTauriCommand(api, "meeting_set_prompts", { mode: "autoall" });
  });

  it.each([
    ["teams", null, "Microsoft Teams"],
    ["zoom", null, "Zoom"],
    ["teams", "edge", "Microsoft Teams"],
    ["zoom", "chrome", "Zoom"],
  ] as const)("uses the shared mic and computer sound for %s in %s", async (provider, browser, label) => {
    const { api, lock, rerender } = setup();
    api.resolveCommand("meeting_devices", [{ id: "default", name: "Headset", isDefault: true }]);
    api.resolveCommand("meeting_start", { ...live, systemAudio: true, provider });
    await screen.findByText(/Headset/, { selector: "option" });
    const call = { id: "verified", browser, provider, computerRequest: "click" };
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={call} />);
    await screen.findByRole("button", { name: "Stop and save" });
    expectTauriCommand(api, "meeting_start", {
      deviceId: "default", consent: true, title: "", ...(browser ? { browser } : {}),
      callId: "verified", systemAudio: true, computerRequest: "click",
    });
    expect(screen.getByText(label + " · Mic + computer audio")).toBeVisible();
    expect(screen.queryByText(/Google Meet|Share tab audio/)).toBeNull();
  });

  it("records computer sound and the selected microphone directly, without Share", async () => {
    const { api } = setup();
    await screen.findByText("Studio mic");
    await selectMic();
    const start = screen.getByRole("button", { name: "Record meeting" });
    expect(start).toHaveAccessibleDescription(/other tabs and apps/i);
    expect(screen.queryByRole("button", { name: "Connect with Share" })).toBeNull();
    api.resolveCommand("meeting_start", { ...live, systemAudio: true, tabLevel: .45 });
    fireEvent.click(start);
    await screen.findByRole("button", { name: "Stop and save" });
    expectTauriCommand(api, "meeting_start", {
      deviceId: "mic-1", consent: true, title: "", systemAudio: true,
    });
    expect(screen.getByText("Computer audio", { selector: "dt" })).toBeVisible();
    expect(screen.queryByText(/connection page|shared tab|Share tab audio/)).toBeNull();
  });

  it("honors a single confirmed floating click and never retries capture in another mode", async () => {
    const { api, lock, rerender } = setup();
    api.resolveCommand("meeting_devices", [{ id: "default", name: "Headset", isDefault: true }]);
    api.rejectCommand("meeting_start", "Speaker unavailable.");
    await screen.findByText(/Headset/, { selector: "option" });
    const call = { id: "verified", browser: "chrome" as const, computerRequest: "click-a" };
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={call} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Speaker unavailable.");
    expectTauriCommand(api, "meeting_start", {
      deviceId: "default", consent: true, title: "", browser: "chrome", callId: "verified",
      systemAudio: true, computerRequest: "click-a",
    });
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={{ ...call }} />);
    expect(api.calls.filter(c => c.command === "meeting_start")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Record meeting" })).toBeEnabled();
  });

  it("reports missing computer sound without sending the user to a Share picker", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_devices", [{ id: "default", name: "USB", isDefault: true }]);
    api.resolveCommand("meeting_start", { ...live, frames: 100000, systemAudio: true, tabLevel: 0 });
    await screen.findByText(/USB/, { selector: "option" });
    fireEvent.click(screen.getByRole("button", { name: "Record meeting" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Windows default output/i);
    expect(screen.queryByText(/Share tab audio/)).toBeNull();
  });

  it("consumes only the paired toolbar request once, with no name, picker or retry", async () => {
    const { api, lock, rerender } = setup();
    api.resolveCommand("meeting_devices", [{ id: "default", name: "USB headset", isDefault: true }]);
    api.rejectCommand("meeting_start", "Toolbar request expired.");
    await screen.findByText(/USB headset/, { selector: "option" });
    const call = { id: "paired-once", fromExtension: true, browser: "edge" as const };
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={call} />);
    await screen.findByText("Toolbar request expired.");
    expectTauriCommand(api, "meeting_start", {
      deviceId: "default", consent: true, title: "", browser: "edge", extensionId: "paired-once",
    });
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={{ ...call }} />);
    expect(screen.queryByLabelText("Meeting name")).toBeNull();
    expect(api.calls.filter(c => c.command === "meeting_start")).toHaveLength(1);
  });

  it("keeps opt-in setup separate from recording and allows disconnecting", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_extension", ({ action }: { action: string }) =>
      action === "prepare" ? "test-folder" : null);
    chooseSource("tab");
    const prepare = await screen.findByRole("button", { name: "Set up one-click" });
    await waitFor(() => expect(prepare).toBeEnabled());
    fireEvent.click(prepare);
    expect(await screen.findByText("test-folder")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(screen.queryByText("test-folder")).toBeNull());
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it.each(["MacIntel", "Linux x86_64"])("shows recording availability without native setup on %s", platform => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const api = createTauriCommandHarness();
    const onBack = vi.fn();
    render(<MeetingRecorder onBack={onBack} />);
    expect(screen.getByRole("status")).toHaveTextContent(/available only.*Windows/i);
    expect(screen.queryByRole("button", { name: "Connect with Share" })).toBeNull();
    expect(screen.queryByText(/Share tab audio/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Voice setup" }));
    expect(onBack).toHaveBeenCalledOnce();
    expect(api.calls).toHaveLength(0);
  });

  it("requires the desktop app even in a Windows browser", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    render(<MeetingRecorder />);
    expect(screen.getByRole("status")).toHaveTextContent(/Open Vaak for Windows/);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("offers tab isolation separately and only connects the selected browser after consent", async () => {
    const { api, lock } = setup();
    api.resolveCommand("meeting_devices", [
      { id: "other", name: "Virtual audio" },
      { id: "default", name: "USB headset", isDefault: true },
    ]);
    await screen.findByText(/USB headset/, { selector: "option" });
    chooseSource("tab");
    const start = screen.getByRole("button", { name: "Connect with Share" });
    expect(start).toBeEnabled();
    expect(start).toHaveAccessibleDescription(/permission to record this call/i);
    expect(screen.getByText("Preview for short calls.")).toBeVisible();
    settings();
    expect(screen.getByLabelText("Microphone")).toHaveValue("system");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("checkbox", { name: /Everyone/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Meet browser"), { target: { value: "edge" } });
    expect(start).toBeEnabled();
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
    api.resolveCommand("meeting_start", { ...live, phase: "starting", frames: 0, level: 0 });
    api.resolveCommand("meeting_status", { ...live, frames: 100000, tabLevel: 0 });
    fireEvent.click(start);
    await screen.findByRole("button", { name: "Cancel" });
    expect(screen.getByRole("status")).toHaveTextContent("Waiting");
    expect(screen.queryByRole("timer")).toBeNull();
    expectTauriCommand(api, "meeting_start", { deviceId: "default", title: "", consent: true, browser: "edge" });
    await screen.findByText(/No sound from the shared tab/, {}, { timeout: 2500 });
    expect(screen.getByText("Waiting for sound")).toBeVisible();
    expect(screen.queryByText("Live")).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
    const muted = { ...live, phase: "muted", frames: 110000, level: 0, tabLevel: .32 };
    api.resolveCommand("meeting_status", muted);
    api.resolveCommand("meeting_control", muted);
    fireEvent.click(screen.getByRole("button", { name: "Mute my mic in Vaak" }));
    await screen.findByRole("button", { name: "Unmute my mic in Vaak" });
    expect(screen.getByRole("status")).toHaveTextContent("Recording");
    expect(screen.getByRole("status").querySelector("span")).toHaveClass("bg-destructive");
    expect(screen.getByText("Mic muted")).toBeVisible();
    expect(screen.getByText("Sound detected")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Audio details" }));
    expect(screen.getByRole("meter", { name: "Shared tab" })).toHaveAttribute("aria-valuenow", "32");
    expect(screen.getByRole("meter", { name: "Mic level" })).toHaveAttribute("aria-valuenow", "0");
    expect(screen.queryByText(/No sound from the shared tab/)).toBeNull();
    const paused = { ...muted, phase: "paused" };
    api.resolveCommand("meeting_status", paused);
    api.resolveCommand("meeting_control", paused);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await screen.findByRole("button", { name: "Resume" });
    expect(screen.getByRole("status")).toHaveTextContent("Paused");
    expect(screen.getByText("Mic off")).toBeVisible();
    expect(screen.queryByRole("button", { name: /mute my mic/i })).toBeNull();
    expect(screen.getByRole("meter", { name: "Shared tab" })).toHaveAttribute("aria-valuenow", "0");
    api.resolveCommand("meeting_status", muted);
    api.resolveCommand("meeting_control", muted);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await screen.findByRole("button", { name: "Unmute my mic in Vaak" });
    api.resolveCommand("meeting_status", idle);
    api.resolveCommand("meeting_control", idle);
    fireEvent.click(screen.getByRole("button", { name: "Stop and save" }));
    await waitFor(() => expect(lock).toHaveBeenLastCalledWith(false));
  });

  it("requires fresh consent and a chosen microphone, tracks native frames and releases on stop", async () => {
    const { api, lock } = setup();
    await screen.findByText("Studio mic");
    chooseSource("mic");
    const start = screen.getByRole("button", { name: "Start recording" });
    expect(start).toBeDisabled();
    const check = screen.getByRole("checkbox");
    expect(check).toBeDisabled();
    await selectMic();
    fireEvent.click(check);
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
    fireEvent.change(screen.getByLabelText("Meeting name"), { target: { value: "Design review" } });
    api.resolveCommand("meeting_status", live);
    fireEvent.click(start);
    await screen.findByText("00:00:01");
    expect(lock).toHaveBeenCalledWith(true);
    expectTauriCommand(api, "meeting_start", { deviceId: "mic-1", title: "Design review", consent: true });
    for (const [label, action, phase] of [
      ["Mute my mic in Vaak", "mute", "muted"], ["Pause", "pause", "paused"],
      ["Resume", "resume", "muted"], ["Unmute my mic in Vaak", "unmute", "recording"],
      ["Stop and save", "stop", "idle"],
    ]) {
      const status = phase === "idle" ? idle : { ...live, phase };
      api.resolveCommand("meeting_control", status);
      if (phase === "idle") api.resolveCommand("meeting_list", [saved]);
      fireEvent.click(await screen.findByRole("button", { name: label }));
      api.resolveCommand("meeting_status", status);
      await waitFor(() => expectTauriCommand(api, "meeting_control", { id: "room", action }));
    }
    await screen.findByText("Design review");
    expect(screen.getByText("Just saved")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Meetings" }));
    expect(screen.getByLabelText("Meeting name")).toHaveValue("");
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(lock).toHaveBeenLastCalledWith(false);
    expect(api.calls.every(c => c.command.startsWith("meeting_") || ["get_microphone_selection", "save_microphone_selection", "device_models"].includes(c.command))).toBe(true);
  });

  it("warns about silent samples, clears on signal and waits for the save before releasing Voice", async () => {
    const { api, lock } = setup();
    await screen.findByText("Studio mic");
    chooseSource("mic");
    api.resolveCommand("meeting_start", { ...live, phase: "starting", frames: 0, level: 0 });
    api.resolveCommand("meeting_status", { ...live, frames: 80000, level: 0 });
    await selectMic();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await screen.findByRole("button", { name: "Cancel" });
    expect(await screen.findByRole("alert", {}, { timeout: 2500 })).toHaveTextContent("No microphone signal");
    api.resolveCommand("meeting_status", { ...live, frames: 96000 });
    await screen.findByText("00:00:06", {}, { timeout: 2500 });
    expect(screen.queryByRole("alert")).toBeNull();
    api.resolveCommand("meeting_control", { ...live, phase: "stopping" });
    fireEvent.click(screen.getByRole("button", { name: "Stop and save" }));
    await screen.findByText("Saving");
    expect(lock).toHaveBeenLastCalledWith(true);
    api.resolveCommand("meeting_list", [saved]);
    api.resolveCommand("meeting_status", idle);
    await screen.findByText("Design review", {}, { timeout: 2500 });
    expect(lock).toHaveBeenLastCalledWith(false);
  });

  it("keeps denied or missing microphones closed, and never retries after a start failure", async () => {
    const { api, lock } = setup();
    await screen.findByText("Studio mic");
    chooseSource("mic");
    api.rejectCommand("meeting_start", "Finish dictation first.");
    await selectMic();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await screen.findByText("Finish dictation first.");
    expect(lock).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    api.resolveCommand("meeting_devices", []);
    settings();
    fireEvent.click(screen.getByRole("button", { name: "Refresh microphones" }));
    await screen.findByText("No microphone found");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Start recording" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Start recording" })).toHaveAccessibleDescription(/connect a microphone/i);
    expect(api.calls.filter(c => c.command === "meeting_start")).toHaveLength(1);
  });

  it("shows both quiet sources over an hour in, then reports only the matching recovered duration", async () => {
    const { api } = setup();
    const quiet = { ...live, frames: 59_552_000, level: 0, tabLevel: 0 };
    api.resolveCommand("meeting_start", quiet);
    await screen.findByText("Studio mic");
    api.resolveCommand("meeting_status", quiet);
    await selectMic();
    connectTab();
    expect(await screen.findByRole("timer")).toHaveTextContent("01:02:02");
    expect(screen.getByText(/No microphone signal/)).toBeVisible();
    expect(screen.getByText(/No sound from the shared tab/)).toBeVisible();
    expect(screen.queryByText("Live")).toBeNull();
    api.resolveCommand("meeting_list", [{ ...saved, id: "older" }, { ...saved, frames: quiet.frames }]);
    api.resolveCommand("meeting_status", { ...idle, error: "The tab connection closed unexpectedly." });
    await screen.findByText(/Recovered 01:02:02/, {}, { timeout: 2500 });
    expect(screen.getByRole("alert")).toHaveTextContent("The tab connection closed unexpectedly.");
    expect(screen.queryByRole("timer")).toBeNull();
  });

  it("requires fresh confirmation after cancellation or timeout and uses the automatic meeting name", async () => {
    const { api } = setup();
    const waiting = { ...idle, phase: "starting", id: "new" };
    api.resolveCommand("meeting_start", waiting);
    api.resolveCommand("meeting_list", [saved]);
    await screen.findByText("Studio mic");
    api.resolveCommand("meeting_status", waiting);
    expect(screen.queryByLabelText("Meeting name")).toBeNull();
    await selectMic();
    for (const cancel of [true, false]) {
      connectTab();
      const button = await screen.findByRole("button", { name: "Cancel" });
      if (cancel) {
        api.resolveCommand("meeting_control", { ...waiting, phase: "stopping" });
        api.resolveCommand("meeting_status", idle);
        fireEvent.click(button);
      } else {
        api.resolveCommand("meeting_status", { ...idle, error: "Meet connection timed out. No recording was made." });
      }
      await screen.findByText(/No recording was made/, {}, { timeout: 2500 });
      expect(screen.queryByLabelText("Meeting name")).toBeNull();
      expect(api.calls.filter(c => c.command === "meeting_start")).toHaveLength(cancel ? 1 : 2);
      await waitFor(() => expect(screen.getByRole("button", { name: "Connect with Share" })).toBeEnabled());
      expect(screen.getByRole("button", { name: "Connect with Share" })).toHaveAccessibleDescription(/permission/);
    }
    expect(screen.getByRole("alert")).toHaveTextContent("timed out");
    expect(screen.queryByText(/Show a prompt/)).toBeNull();
  });

  it("uses a mic hint only to preselect the browser and waits for explicit confirmation", async () => {
    const { api, lock, rerender } = setup();
    api.resolveCommand("meeting_devices", [{ id: "default", name: "Headset", isDefault: true }]);
    await screen.findByText(/Headset/, { selector: "option" });
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={{ id: "hint", browser: "edge", micOnly: true }} />);
    expect(await screen.findByText(/Browser mic activity detected/)).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: /Everyone/ })).toBeNull();
    expect(screen.queryByText("Connect manually")).toBeNull();
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
    connectTab();
    await waitFor(() => expectTauriCommand(api, "meeting_start", {
      deviceId: "default", title: "", consent: true, browser: "edge",
    }));
  });

  it("keeps the prompt opt-in independent from consent and reviews detected calls before connecting", async () => {
    const { api, lock, rerender } = setup();
    api.resolveCommand("meeting_prompts", "manual");
    api.resolveCommand("meeting_set_prompts", undefined);
    api.resolveCommand("meeting_devices", [{ id: "default", name: "Headset", isDefault: true }]);
    await screen.findByText(/Headset/, { selector: "option" });
    settings();
    expect(screen.getByRole("radio", { name: "Manual only" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Ask every time" }));
    await saveSettings();
    expectTauriCommand(api, "meeting_set_prompts", { mode: "ask" });
    const consent = () => screen.getByRole("checkbox", { name: /Everyone/ });
    chooseSource("mic");
    fireEvent.click(consent());
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={{ id: "selected", browser: "edge" }} />);
    expect(await screen.findByText(/match.*call.*Edge/i)).toBeVisible();
    expect(screen.getByLabelText("Recording source")).toHaveValue("tab");
    chooseSource("tab");
    expect(screen.getByLabelText("Meet browser")).toHaveValue("edge");
    expect(screen.queryByRole("checkbox", { name: /Everyone/ })).toBeNull();
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
    api.rejectCommand("meeting_start", "That Meet call is no longer available.");
    connectTab();
    await screen.findByText(/no longer available/);
    expectTauriCommand(api, "meeting_start", { deviceId: "default", title: "", consent: true, browser: "edge", callId: "selected" });
    fireEvent.click(screen.getByRole("button", { name: "Connect manually" }));
    expect(screen.queryByRole("button", { name: "Connect manually" })).toBeNull();
    expect(api.calls.filter(c => c.command === "meeting_start")).toHaveLength(1);
    connectTab();
    await waitFor(() => expectTauriCommand(api, "meeting_start", {
      deviceId: "default", title: "", consent: true, browser: "edge",
    }));
  });

  it("clears a detected call and requires fresh manual consent after disabling prompts", async () => {
    const { api, lock, rerender } = setup();
    api.resolveCommand("meeting_prompts", "ask");
    api.resolveCommand("meeting_set_prompts", undefined);
    api.resolveCommand("meeting_devices", [{ id: "default", name: "Headset", isDefault: true }]);
    await screen.findByText(/Headset/, { selector: "option" });
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={{ id: "old", browser: "edge" }} />);
    chooseSource("tab");
    const start = screen.getByRole("button", { name: "Connect with Share" });
    expect(start).toBeEnabled();
    settings();
    fireEvent.click(screen.getByRole("radio", { name: "Manual only" }));
    await saveSettings();
    expect(screen.queryByRole("button", { name: "Connect manually" })).toBeNull();
    expectTauriCommand(api, "meeting_set_prompts", { mode: "manual" });
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
    fireEvent.click(start);
    await waitFor(() => expectTauriCommand(api, "meeting_start", {
      deviceId: "default", title: "", consent: true, browser: "edge",
    }));
  });

  it("preserves the prompt preference on a failed update and drops the detected ID on browser changes", async () => {
    const { api, lock, rerender } = setup();
    api.resolveCommand("meeting_prompts", "ask");
    api.rejectCommand("meeting_set_prompts", "Could not save this preference.");
    api.resolveCommand("meeting_devices", [{ id: "mic", name: "Default", isDefault: true }]);
    await screen.findByText(/Default/, { selector: "option" });
    settings();
    expect(screen.getByRole("radio", { name: "Ask every time" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Manual only" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await screen.findByText("Could not save this preference.", { selector: "dialog p" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    settings();
    expect(screen.getByRole("radio", { name: "Ask every time" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    rerender(<MeetingRecorder onActiveChange={lock} detectedCall={{ id: "call", browser: "edge" }} />);
    chooseSource("tab");
    fireEvent.change(screen.getByLabelText("Meet browser"), { target: { value: "chrome" } });
    expect(screen.queryByRole("button", { name: "Connect manually" })).toBeNull();
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
    connectTab();
    await screen.findByRole("timer");
    expectTauriCommand(api, "meeting_start", { deviceId: "mic", title: "", consent: true, browser: "chrome" });
    api.resolveCommand("meeting_control", idle);
    api.resolveCommand("meeting_list", [saved]);
    fireEvent.click(screen.getByRole("button", { name: "Stop and save" }));
    await screen.findByText("Design review");
    expect(lock).toHaveBeenLastCalledWith(false);
  });

  it("previews and exports just the selected frames and blocks reversed or out-of-range clips", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_list", [saved]);
    api.resolveCommand("meeting_play", undefined);
    api.resolveCommand("meeting_export", "Downloads/clip.wav");
    await makeClip();
    const start = screen.getByLabelText("From");
    const end = screen.getByLabelText("To");
    fireEvent.change(start, { target: { value: "00:25" } });
    for (const value of ["00:25", "00:24", "01:01", "-1", "00:60", ""]) {
      fireEvent.change(end, { target: { value } });
      expect(screen.getByRole("button", { name: /Export .*clip/ })).toBeDisabled();
    }
    fireEvent.change(end, { target: { value: "00:40" } });
    api.resolveCommand("meeting_status", { ...idle, playingId: "room", playbackFrames: 400000 });
    fireEvent.click(screen.getByRole("button", { name: "Play selection" }));
    await waitFor(() => expectTauriCommand(api, "meeting_play", { id: "room", offsetFrames: 400000, endFrame: 640000 }));
    await screen.findByRole("button", { name: "Stop playback" });
    expect(screen.queryByRole("slider", { name: "Seek recording" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Export .*clip/ }));
    await screen.findByText(/Downloads\/clip.wav/);
    expectTauriCommand(api, "meeting_export", { id: "room", startFrame: 400000, endFrame: 640000 });
    expect(screen.queryByRole("button", { name: "Export full recording" })).toBeNull();
    expect(api.calls.every(c => c.command.startsWith("meeting_") || c.command === "get_microphone_selection" || c.command === "device_models")).toBe(true);
  });

  it("includes the partial last second without rounding the exported frame count", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_list", [{ ...saved, frames: 960123 }]);
    api.resolveCommand("meeting_export", "Downloads/tail.wav");
    await makeClip();
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "01:00" } });
    expect(screen.getByText("Less than a second selected")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Export .*clip/ }));
    await screen.findByText(/Downloads\/tail.wav/);
    expectTauriCommand(api, "meeting_export", { id: "room", startFrame: 960000, endFrame: 960123 });
  });

  it("opens only a saved ID for playback and export, requires confirmation to delete", async () => {
    const { api } = setup();
    api.resolveCommand("meeting_list", [saved]);
    api.resolveCommand("meeting_play", undefined);
    api.resolveCommand("meeting_export", "Downloads/meeting.wav");
    api.resolveCommand("meeting_stop_playback", undefined);
    api.resolveCommand("meeting_delete", undefined);
    await screen.findByText("Recovered");
    fireEvent.click(screen.getByRole("button", { name: /Play Design review/ }));
    await waitFor(() => expectTauriCommand(api, "meeting_play", { id: "room", offsetFrames: 0 }));
    fireEvent.click(screen.getByRole("button", { name: "Export full recording" }));
    await screen.findByText(/Downloads\/meeting.wav/);
    fireEvent.click(screen.getByRole("button", { name: "Meetings" }));
    fireEvent.click(screen.getByRole("button", { name: /More actions for Design review/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(api.calls.some(c => c.command === "meeting_delete")).toBe(false);
    api.resolveCommand("meeting_list", []);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete recording" })));
    await waitFor(() => expectTauriCommand(api, "meeting_delete", { id: "room" }));
    expect(screen.queryByText("Design review")).toBeNull();
  });
});
