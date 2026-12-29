import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createTauriCommandHarness, expectTauriCommand } from "@/test/tauri";
import { MeetingCapsule } from "./MeetingCapsule";

const startMic = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  listenToTauriEvent: async () => () => {},
}));
vi.mock("@/hooks/useAudioRecorder", () => ({
  useAudioRecorder: () => ({ status: "idle", start: startMic, audioBlob: null }),
}));
vi.mock("@/hooks/useMicrophoneSelection", () => ({
  useMicrophoneSelection: () => ({ selection: { mode: "system" }, devices: [] }),
}));

it("offers an instant Meet after a failed Voice click without remounting the capsule", async () => {
  const api = createTauriCommandHarness();
  api.resolveCommand("meeting_busy", false);
  api.resolveCommand("get_onboarding_state", { completed: true });
  api.resolveCommand("get_selected_speech_provider", "vaak");
  api.resolveCommand("set_voice_capsule_size_mode", { popupPlacement: "below" });
  api.rejectCommand("capture_dictation_target", new Error("no_focused_target"));
  let joined = false;
  api.resolveCommand("meeting_capsule_status", (args: { discover: boolean }) => ({
    phase: "idle", id: null, frames: 0, quiet: false,
    call: joined && args.discover ? { id: "test-call", browser: "chrome" } : null,
  }));
  render(<MeetingCapsule />);
  await waitFor(() => expectTauriCommand(api, "get_onboarding_state", undefined));
  const voice = screen.getByRole("button", { name: "Start dictation" });
  fireEvent.click(voice);
  await waitFor(() => expectTauriCommand(api, "capture_dictation_target", undefined));
  await waitFor(() => expect(voice).toHaveAttribute("title", "no_focused_target"));
  expect(startMic).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();

  joined = true;
  expect(await screen.findByRole("dialog", { name: "Record this meeting?" }, { timeout: 3_500 })).toBeVisible();
  expect(screen.getByRole("button", { name: "Start dictation" })).toBe(voice);
  expect(api.calls.some(({ command }) => command === "meeting_start")).toBe(false);
});
