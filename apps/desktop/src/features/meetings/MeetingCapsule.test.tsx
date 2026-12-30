import { StrictMode, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTauriCommandHarness, expectTauriCommand } from "@/test/tauri";
import { openVoiceMicrophone, releaseMeetingMic, reserveMeetingMic } from "@/hooks/voiceMicrophone";
import { MeetingCapsule } from "./MeetingCapsule";

const voice = vi.hoisted(() => ({ busy: false, release: vi.fn() }));

vi.mock("@/features/floating/FloatingVoiceWindow", async () => {
  const { useEffect, useLayoutEffect } = await import("react");
  return {
    FloatingVoiceWindow({ canYield, meetingPrompt }: { canYield: { current: boolean }; meetingPrompt?: ReactNode }) {
      useLayoutEffect(() => { canYield.current = !voice.busy; });
      useEffect(() => () => voice.release(), []);
      return <><span>Voice ready</span>{!voice.busy && meetingPrompt}</>;
    },
  };
});

afterEach(() => {
  releaseMeetingMic();
  voice.busy = false;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Voice and Meetings microphone ownership", () => {
  it("unmounts Voice and releases the warm mic before acknowledging the exact request", async () => {
    const api = createTauriCommandHarness();
    api.resolveCommand("meeting_busy", false);
    api.resolveCommand("meeting_acknowledge", undefined);
    const track = { readyState: "live" };
    const open = vi.fn().mockResolvedValue({ getTracks: () => [track] });
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: open } });
    await openVoiceMicrophone({ audio: true });
    voice.release.mockImplementation(() => { track.readyState = "ended"; });
    render(<MeetingCapsule />);
    await screen.findByText("Voice ready");
    await act(() => api.emitEvent("vaak://meeting-reserve", "meeting-1"));
    await waitFor(() => expectTauriCommand(api, "meeting_acknowledge", { id: "meeting-1", ready: true }));
    expect(screen.getByRole("button", { name: "Open Meeting Recorder" })).toBeVisible();
    await expect(openVoiceMicrophone({ audio: true })).rejects.toThrow("Stop the meeting");
    expect(open).toHaveBeenCalledTimes(1);
    await act(() => api.emitEvent("vaak://meeting-active", false));
    expect(await screen.findByText("Voice ready")).toBeVisible();
  });

  it("rejects a competing meeting without interrupting an active Voice session", async () => {
    voice.busy = true;
    const api = createTauriCommandHarness();
    api.resolveCommand("meeting_busy", false);
    api.resolveCommand("meeting_acknowledge", undefined);
    render(<MeetingCapsule />);
    await screen.findByText("Voice ready");
    await act(() => api.emitEvent("vaak://meeting-reserve", "meeting-2"));
    await waitFor(() => expectTauriCommand(api, "meeting_acknowledge", { id: "meeting-2", ready: false }));
    expect(screen.getByText("Voice ready")).toBeVisible();
  });

  it("keeps a reloaded capsule out of the microphone until recording is released", async () => {
    const api = createTauriCommandHarness();
    api.resolveCommand("meeting_busy", true);
    render(<MeetingCapsule />);
    await screen.findByRole("button", { name: "Open Meeting Recorder" });
    expect(screen.queryByText("Voice ready")).toBeNull();
    await act(() => api.emitEvent("vaak://meeting-active", false));
    expect(await screen.findByText("Voice ready")).toBeVisible();
  });

  it("refuses to reserve during an in-flight permission probe or a live track", async () => {
    const track = { readyState: "live" };
    const getUserMedia = async () => ({ getTracks: () => [track] });
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const opening = openVoiceMicrophone({ audio: true });
    expect(reserveMeetingMic()).toBe(false);
    await opening;
    expect(reserveMeetingMic()).toBe(false);
    track.readyState = "ended";
    expect(reserveMeetingMic()).toBe(true);
  });
});

const detected = {
  call: { id: "call-1", browser: "chrome" },
  phase: "idle", id: null, frames: 0, quiet: false,
};

async function tick(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function capsule(status: unknown = detected, busy = false) {
  vi.useFakeTimers();
  const api = createTauriCommandHarness();
  api.resolveCommand("meeting_busy", busy);
  api.resolveCommand("meeting_dismiss_offer", undefined);
  api.resolveCommand("meeting_capsule_status", status);
  api.resolveCommand("set_voice_capsule_size_mode", { popupPlacement: "below" });
  api.resolveCommand("open_main_window", undefined);
  render(<MeetingCapsule />);
  await tick(0);
  return api;
}

describe("Meeting capsule", () => {
  it("logs first display, layout and dismissal without identifiers, with no repeated mount on polls", async () => {
    vi.useFakeTimers();
    const api = createTauriCommandHarness();
    api.resolveCommand("meeting_busy", false);
    api.resolveCommand("meeting_capsule_status", { ...detected, call: { ...detected.call, id: "private-call", offerId: "private-offer" } });
    api.resolveCommand("record_startup_checkpoint", undefined);
    api.resolveCommand("meeting_dismiss_offer", undefined);
    render(<StrictMode><MeetingCapsule /></StrictMode>);
    await tick(0);
    await tick(2300);
    fireEvent.click(screen.getByRole("button", { name: "Skip this call" }));
    await tick(1000);
    const events = api.calls.filter(c => c.command === "record_startup_checkpoint").map(c => c.args);
    expect(events.map(e => e?.checkpoint)).toEqual(["meeting_prompt_mounted", "meeting_prompt_clipped", "meeting_prompt_skip", "meeting_prompt_unmounted"]);
    expect(JSON.stringify(events)).not.toContain("private-");
  });

  it("logs a failed polling period only once and reports recovery without the error body", async () => {
    let failed = true;
    const api = await capsule(() => failed ? Promise.reject(new Error("private-url")) : detected);
    await tick(2600);
    failed = false;
    await tick(1200);
    const events = api.calls.filter(c => c.command === "record_startup_checkpoint").map(c => c.args);
    const polls = events.map(e => e?.checkpoint).filter(name => String(name).includes("poll_"));
    expect(polls).toEqual(["meeting_prompt_poll_failed", "meeting_prompt_poll_recovered"]);
    expect(JSON.stringify(events)).not.toContain("private-url");
  });

  it.each([
    ["teams", "edge", "Teams in Edge"],
    ["teams", null, "Teams desktop"],
    ["zoom", "chrome", "Zoom in Chrome"],
    ["zoom", null, "Zoom desktop"],
  ])("offers the same explicit recording decision for %s in %s", async (provider, browser, label) => {
    const api = await capsule({ ...detected, call: { ...detected.call, provider, browser } });
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(label!);
    expect(dialog).toHaveTextContent("other tabs and apps");
    expect(api.calls.some(c => c.command === "meeting_open_detected")).toBe(false);
    api.resolveCommand("meeting_open_detected", undefined);
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    await tick(0);
    expectTauriCommand(api, "meeting_open_detected", { id: "call-1", systemAudio: true });
  });

  it("asks for a decision after a reminder even when auto-record is on", async () => {
    const api = await capsule({ ...detected, call: { ...detected.call, autoRecord: true } });
    fireEvent.click(screen.getByRole("button", { name: "Remind in 5 min" }));
    await tick(299_000);
    expect(screen.queryByRole("dialog")).toBeNull();
    await tick(15_000);
    expect(screen.getByText("Record this meeting?")).toBeVisible();
    expect(api.calls.some(cmd => cmd.command === "meeting_open_detected")).toBe(false);
  });

  it("counts down only for an opted-in joined call, once, with a chance to skip", async () => {
    const auto = { ...detected, call: { ...detected.call, autoRecord: true } };
    const api = await capsule(auto);
    api.resolveCommand("meeting_open_detected", undefined);
    expect(screen.getByText(/Recording in 10/)).toBeVisible();
    await tick(9000);
    fireEvent.click(screen.getByRole("button", { name: "Skip this call" }));
    await tick(15000);
    const attempts = () => api.calls.filter(c => c.command === "meeting_open_detected");
    expect(attempts()).toHaveLength(0);
    api.resolveCommand("meeting_capsule_status", { ...auto, call: { ...auto.call, id: "next" } });
    await tick(1000);
    expect(screen.getByText(/Recording in 10/)).toBeVisible();
    await tick(10000);
    expectTauriCommand(api, "meeting_open_detected", { id: "next", systemAudio: true, automatic: true });
    await tick(25000);
    expect(attempts()).toHaveLength(1);
  });

  it("cancels the countdown on loss of a verified call", async () => {
    const api = await capsule({ ...detected, call: { ...detected.call, autoRecord: true } });
    await tick(7000);
    api.resolveCommand("meeting_capsule_status", { ...detected, call: null });
    await tick(15000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.calls.some(c => c.command === "meeting_open_detected")).toBe(false);
  });

  it("warns about both quiet sources without blaming a muted mic", async () => {
    const silent = { ...detected, quietMic: true, quiet: true, systemAudio: true, frames: 96000, id: "live", phase: "recording", call: null };
    const api = await capsule(silent, true);
    expect(screen.getByText("No sound detected")).toBeVisible();
    api.resolveCommand("meeting_capsule_status", { ...silent, quiet: false });
    await tick(1100);
    expect(screen.getByText("Mic quiet")).toBeVisible();
    api.resolveCommand("meeting_capsule_status", { ...silent, phase: "muted" });
    await tick(1100);
    expect(screen.getByText("Mic muted")).toBeVisible();
    expect(screen.queryByText("Mic quiet")).toBeNull();
  });

  it("can cancel from the capsule while the devices are starting", async () => {
    const api = await capsule({ ...detected, id: "starting-id", call: null, phase: "starting" }, true);
    api.resolveCommand("meeting_capsule_control", undefined);
    fireEvent.click(screen.getByRole("button", { name: "Cancel recording" }));
    await tick(0);
    expectTauriCommand(api, "meeting_capsule_control", { id: "starting-id", action: "stop" });
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("mutes and pauses directly from the recording capsule using only its active ID", async () => {
    const live = { ...detected, id: "active", call: null, phase: "recording", frames: 32000 };
    const api = await capsule(live, true);
    api.resolveCommand("meeting_capsule_control", { ...live, phase: "muted" });
    fireEvent.click(screen.getByRole("button", { name: "Mute mic" }));
    await tick(0);
    expectTauriCommand(api, "meeting_capsule_control", { id: "active", action: "mute" });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await tick(0);
    expectTauriCommand(api, "meeting_capsule_control", { id: "active", action: "pause" });
  });

  it("offers computer recording in the capsule even with a paired browser", async () => {
    const api = await capsule({ ...detected, call: { ...detected.call, toolbarSetup: true } });
    expect(screen.getByText(/other tabs and apps/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Record" })).toBeEnabled();
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("checks a joined call again within a second and allows retry if startup never completes", async () => {
    const api = await capsule({ ...detected, call: null });
    api.resolveCommand("meeting_capsule_status", detected);
    api.resolveCommand("meeting_open_detected", undefined);
    await tick(950);
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    await tick(0);
    expectTauriCommand(api, "meeting_open_detected", { id: "call-1", systemAudio: true });
    await tick(8_000);
    expect(screen.getByRole("button", { name: "Record" })).toBeEnabled();
  });

  it.each(["chrome", "edge"])("stays quiet on %s mic activity until a call is verified", async browser => {
    const api = await capsule({ ...detected, call: { browser, id: "mic", micOnly: true } });
    await tick(8_000);
    expect(screen.queryByText("In a Google Meet?")).toBeNull();
    expect(screen.queryByRole("group", { name: "Browser microphone activity" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Record" })).toBeNull();

    api.resolveCommand("meeting_capsule_status", { ...detected, call: { browser, id: "verified" } });
    await tick(2_000);
    expect(screen.queryByRole("button", { name: "Open Meetings" })).toBeNull();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(api.calls.some(c => c.command === "meeting_open_detected")).toBe(false);

    api.resolveCommand("meeting_open_detected", undefined);
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    await tick(0);
    expectTauriCommand(api, "meeting_open_detected", { id: "verified", systemAudio: true });
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it.each(["Skip this call", "Remind in 5 min"])("keeps %s specific to A after visiting B", async choice => {
    const a = { ...detected.call, offerId: "offer-a" };
    const api = await capsule({ ...detected, call: a });
    fireEvent.click(screen.getByRole("button", { name: choice }));
    await tick(0);
    expectTauriCommand(api, "meeting_dismiss_offer", { offerId: "offer-a", remind: choice === "Remind in 5 min" });
    api.resolveCommand("meeting_capsule_status", { ...detected, call: { id: "b", browser: "edge", offerId: "offer-b" } });
    await tick(2_000);
    expect(screen.getByText(/Edge/)).toBeVisible();
    api.resolveCommand("meeting_capsule_status", { ...detected, call: { ...a, id: "fresh-a" } });
    await tick(297_999);
    expect(screen.queryByRole("dialog")).toBeNull();
    await tick(2_001);
    if (choice === "Skip this call") {
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      api.resolveCommand("meeting_open_detected", undefined);
      fireEvent.click(screen.getByRole("button", { name: "Record" }));
      await tick(0);
      expectTauriCommand(api, "meeting_open_detected", { id: "fresh-a", systemAudio: true });
    }
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("passes the confirmed click to the main window once while it starts", async () => {
    const api = await capsule();
    api.resolveCommand("meeting_open_detected", undefined);
    expect(screen.getByRole("dialog", { name: "Record this meeting?" })).toBeVisible();
    expect(screen.getByText(/Chrome/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    await tick(3_000);
    expectTauriCommand(api, "meeting_open_detected", { id: "call-1", systemAudio: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.calls.some(({ command }) => command === "meeting_start")).toBe(false);
  });

  it("dismisses one call, offers the next, and reminds only after a fresh same-call check", async () => {
    const api = await capsule();
    fireEvent.click(screen.getByRole("button", { name: "Skip this call" }));
    await tick(3_000);
    expect(screen.queryByRole("dialog")).toBeNull();
    api.resolveCommand("meeting_capsule_status", { ...detected, call: { id: "call-2", browser: "edge" } });
    await tick(2_000);
    expect(screen.getByText(/Edge/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Remind in 5 min" }));
    await tick(299_999);
    expect(screen.queryByRole("dialog")).toBeNull();
    await tick(2_001);
    expect(screen.getByRole("dialog")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Remind in 5 min" }));
    api.resolveCommand("meeting_capsule_status", { ...detected, call: null });
    await tick(302_000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.calls.some(({ command }) => ["meeting_open_detected", "meeting_start"].includes(command))).toBe(false);
  });

  it("keeps a call snoozed across a mic hint from the other browser", async () => {
    const api = await capsule();
    fireEvent.click(screen.getByRole("button", { name: "Remind in 5 min" }));
    api.resolveCommand("meeting_capsule_status", { ...detected, call: null });
    await tick(8_000);
    api.resolveCommand("meeting_capsule_status", {
      ...detected, call: { id: "hint", browser: "edge", micOnly: true },
    });
    await tick(2_000);
    expect(screen.queryByRole("dialog")).toBeNull();
    api.resolveCommand("meeting_capsule_status", detected);
    await tick(289_999);
    expect(screen.queryByRole("dialog")).toBeNull();
    await tick(1);
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(api.calls.some(c => c.command === "meeting_start")).toBe(false);
  });

  it("never overlaps polls or displays a stale prompt after status fails", async () => {
    let finish!: (value: typeof detected) => void;
    const pending = new Promise(resolve => { finish = resolve; });
    const api = await capsule(pending);
    await tick(6_000);
    expect(api.calls.filter(({ command }) => command === "meeting_capsule_status")).toHaveLength(1);
    await act(async () => finish(detected));
    expect(screen.getByRole("dialog")).toBeVisible();
    api.rejectCommand("meeting_capsule_status", "Unavailable");
    await tick(2_000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Voice ready")).toBeVisible();
  });

  it("fails closed on a stale call and never starts a recorder", async () => {
    const api = await capsule();
    api.rejectCommand("meeting_open_detected", "Call expired");
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    await tick(0);
    expect(screen.getByText(/Call unavailable/)).toBeVisible();
    expect(api.calls.some(({ command }) => ["meeting_start", "open_main_window"].includes(command))).toBe(false);
    api.resolveCommand("meeting_capsule_status", { ...detected, call: null });
    await tick(2_000);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps waiting distinct from recording and stops just the current recording", async () => {
    const active = { ...detected, id: "recording-1", phase: "starting" };
    const api = await capsule(active, true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(/Waiting/)).toBeVisible();
    expect(screen.queryByText("Recording")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop and save" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Meeting Recorder" }));
    await tick(0);
    expectTauriCommand(api, "open_main_window", undefined);

    for (const [phase, label] of [["recording", "Recording"], ["muted", "Mic muted"], ["paused", "Paused"]]) {
      api.resolveCommand("meeting_capsule_status", { ...active, phase, frames: 16_000 * 73, quiet: phase === "recording" });
      await tick(2_000);
      expect(screen.getByText(label)).toBeVisible();
      expect(screen.getByText("00:01:13")).toBeVisible();
      if (phase === "recording") expect(screen.getByText("Tab quiet")).toBeVisible();
      expect(screen.getByRole("button", { name: "Stop and save" })).toBeEnabled();
    }
    api.resolveCommand("meeting_capsule_control", undefined);
    fireEvent.click(screen.getByRole("button", { name: "Stop and save" }));
    await tick(0);
    expectTauriCommand(api, "meeting_capsule_control", { id: "recording-1", action: "stop" });
    expect(api.calls.some(({ command }) => command === "meeting_start")).toBe(false);
    await act(() => api.emitEvent("vaak://meeting-active", false));
    expect(screen.getByText("Voice ready")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Stop and save" })).toBeNull();
  });
});
