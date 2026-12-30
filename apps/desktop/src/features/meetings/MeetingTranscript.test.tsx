import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createTauriCommandHarness, expectTauriCommand } from "@/test/tauri";
import { MeetingTranscript } from "./MeetingTranscript";

vi.mock("@/features/account/AccountProvider", () => ({ useOptionalAccount: () => session }));
vi.mock("@/lib/tauri/providers", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/tauri/providers")>(),
  deviceAudio: async () => [1, 2, 3],
}));
vi.mock("@/features/settings/speech-provider/onboardingProviderVerification", () => ({
  loadOnboardingProviderTestAudio: async () => new Blob(),
}));

const range = { startFrame: 32_000, endFrame: 992_000 };
const clip = { id: "review", ...range };
const part = { ...range, text: "Friday is tentative." };
const saved = { model: "base", accountId: null, pending: null, ...range, parts: [part] };
const paid = { ...saved, model: "vaak", accountId: "user-a" };
const send = /Send.*transcribe/i;
const click = async (name: RegExp) => fireEvent.click(await screen.findByRole("button", { name }));

function account(signedIn: boolean) {
  return {
    account: signedIn ? { id: "user-a", email: "a@example.com", status: "active" } : null,
    wallet: signedIn ? { availableMs: 120_000, reservedMs: 0, liveEligible: false, batchEligible: true } : null,
    enabled: true, loginEnabled: true, active: false, ready: false, busy: null, error: "",
    capabilities: { managedEnabled: true, maxDurationMs: 60_000 }, run: vi.fn(async () => undefined),
  };
}
let session: ReturnType<typeof account>;

function setup(signedIn = true) {
  session = account(signedIn);
  const api = createTauriCommandHarness();
  const play = vi.fn();
  const base = { id: "base", bytes: 147951465, ready: true };
  const inventory = { direct: true, selected: "base" as string | null, runtimeBytes: 0, models: [base] };
  api.resolveCommand("device_models", () => inventory);
  api.resolveCommand("meeting_transcript", null);
  api.resolveCommand("meeting_transcribe", saved);
  const requests = () => api.calls.filter(c => c.command === "meeting_transcribe").map(c => c.args);
  const open = (endFrame = clip.endFrame) => render(<MeetingTranscript {...clip} endFrame={endFrame} play={play} />);
  return { api, inventory, base, requests, open, play };
}

describe("Saved meeting transcript", () => {
  it("keeps playback but excludes a loop of combining marks from display and clipboard", async () => {
    const { api, inventory, open, play } = setup();
    Object.assign(inventory, { speakerBytes: 0 });
    const broken = "ह" + "\u0902".repeat(13);
    api.resolveCommand("meeting_speakers", { model: "base", language: "hi", names: {}, turns: [{ ...part, speaker: 1, text: broken }] });
    open();
    await screen.findByText("Unclear speech · Play to check");
    expect(screen.queryByText(broken)).toBeNull();
    expect(screen.queryByRole("button", { name: /Copy with speakers/ })).toBeNull();
    await click(/0:02/);
    expect(play).toHaveBeenCalledWith(clip.startFrame, clip.endFrame);
  });

  it("does not retry a completed turn or start an upload when reopening a partial speaker transcript", async () => {
    const { api, inventory, requests, open } = setup();
    Object.assign(inventory, { speakerBytes: 0 });
    const turns = [
      { speaker: 1, startFrame: clip.startFrame, endFrame: 120000, text: "First sentence" },
      { speaker: 2, startFrame: 140000, endFrame: clip.endFrame, text: null },
    ];
    const local = { model: "base", language: "en", names: { 1: "Guest" }, turns };
    api.resolveCommand("meeting_speakers", (args: { request: { kind: string } }) =>
      args.request.kind === "load" ? local : { ...local, turns: [turns[0], { ...turns[1], text: "Second sentence" }] });
    open();
    await screen.findByText("First sentence");
    expect(screen.getByRole("button", { name: "Name Guest" })).toBeEnabled();
    await click(/Resume speaker transcript/);
    await screen.findByText("Second sentence");
    expect(api.calls.filter(c => c.command === "meeting_speakers").map(c => c.args?.request))
      .toEqual([{ kind: "load" }, { kind: "next", index: 1 }]);
    expect(requests()).toEqual([]);
  });

  it("keeps the original text usable when segmentation finds no distinct speech", async () => {
    const { api, inventory, requests, open } = setup();
    Object.assign(inventory, { speakerBytes: 0 });
    api.resolveCommand("meeting_transcript", saved);
    api.resolveCommand("meeting_speakers", { model: "base", language: "auto", names: {}, turns: [] });
    open();
    await screen.findByText(/No distinct speech detected/);
    expect(screen.queryByRole("button", { name: /Name Speaker/i })).toBeNull();
    await click(/Original transcript/);
    await screen.findByText(part.text);
    expect(requests()).toEqual([]);
  });

  it("runs local diarization before decoding each turn and never submits a credit request", async () => {
    const { api, inventory, requests, open, play } = setup();
    Object.assign(inventory, { speakerBytes: 0 });
    const turn = { ...range, text: null, speaker: 1 };
    let result: { model: string; language: string; names: object; turns: (typeof range & { text: string | null; speaker: number })[] } | null = null;
    api.resolveCommand("meeting_speakers", (args: Record<string, unknown>) => {
      const request = args.request as { kind: string; name?: string };
      if (request.kind === "scan") result = { model: "base", language: "hi", names: {}, turns: [turn] };
      if (request.kind === "next" && result) result.turns = [{ ...turn, text: "कल मिलते हैं" }];
      if (request.kind === "name" && result) result.names = { "1": request.name };
      return result;
    });
    open();
    fireEvent.change(await screen.findByLabelText("Language"), { target: { value: "hi" } });
    await click(/Transcribe with speakers/);
    await screen.findByText("कल मिलते हैं");
    expectTauriCommand(api, "meeting_speakers", { ...clip, request: { kind: "scan", model: "base", language: "hi" } });
    expectTauriCommand(api, "meeting_speakers", { ...clip, request: { kind: "next", index: 0 } });
    await click(/Name Speaker 1/);
    fireEvent.change(screen.getByLabelText("Speaker name"), { target: { value: "Guest" } });
    await click(/Save name/);
    await screen.findByRole("button", { name: /Name Guest/ });
    await click(/0:02/);
    expect(play).toHaveBeenCalledWith(clip.startFrame,clip.endFrame);
    expect(requests()).toEqual([]);
  });

  it("reopens an existing speaker view alongside the original saved text without reprocessing", async () => {
    const { api, inventory, requests, open } = setup();
    Object.assign(inventory, { speakerBytes: 0 });
    api.resolveCommand("meeting_transcript", saved);
    api.resolveCommand("meeting_speakers", { model: "base", language: "en", names: {}, turns: [{ ...part, speaker: 0, text: "Rechecked" }] });
    open();
    await screen.findByText("Speaker unclear");
    expect(screen.queryByRole("button", { name: /Name Speaker/ })).toBeNull();
    await click(/Original transcript/);
    await screen.findByText(part.text);
    expect(requests()).toEqual([]);
  });

  it("does not submit any audio or spend credits when the speaker download fails", async () => {
    const { api, inventory, requests, open } = setup();
    Object.assign(inventory, { speakerBytes: 49_612_052 });
    api.resolveCommand("meeting_speakers", null);
    api.rejectCommand("device_download", "Download interrupted");
    open();
    await click(/Download.*transcribe.*50 MB/);
    await screen.findByText(/Download interrupted/);
    expect(requests()).toEqual([]);
    expect(api.calls.filter(c => c.command === "meeting_speakers")).toHaveLength(1);
  });

  it("keeps both analyses and reuses exact Whisper turns without renaming or retranscribing", async () => {
    const { api, inventory, requests, open } = setup();
    Object.assign(inventory, { speakerBytes: 0, titanetBytes: 0 });
    const existing = { model: "base", language: "hi", names: { 1: "Original" }, turns: [{ ...part, speaker: 1 }] };
    const compared = { ...existing, engine: "titanet", names: {}, turns: [{ ...part, speaker: 2 }] };
    api.resolveCommand("meeting_speakers", (args: { engine?: string; request: { kind: string } }) =>
      args.engine !== "titanet" ? existing : args.request.kind === "scan" ? compared : null);
    open();
    await screen.findByRole("button", { name: "Name Original" });
    const choose = (value: string) => fireEvent.change(screen.getByLabelText("Speaker model"), { target: { value } });
    choose("titanet");
    expect(await screen.findByLabelText("Language")).toHaveValue("hi");
    await click(/Transcribe with speakers/);
    await screen.findByRole("button", { name: "Name Speaker 2" });
    expectTauriCommand(api, "meeting_speakers", { ...clip, engine: "titanet", request: { kind: "scan", model: "base", language: "hi" } });
    expect(api.calls.some(c => (c.args?.request as { kind?: string })?.kind === "next")).toBe(false);
    choose("standard");
    await screen.findByRole("button", { name: "Name Original" });
    expect(requests()).toEqual([]);
  });

  it("shows only the missing NVIDIA bytes and keeps the original available if its download fails", async () => {
    const { api, inventory, open, requests } = setup();
    Object.assign(inventory, { speakerBytes: 0, titanetBytes: 40_257_283 });
    api.resolveCommand("meeting_speakers", null);
    api.rejectCommand("device_download", "Download interrupted");
    open();
    fireEvent.change(await screen.findByLabelText("Speaker model"), { target: { value: "titanet" } });
    await click(/Download.*transcribe.*41 MB/);
    await screen.findByText("Download interrupted");
    expect(api.calls.filter(c => c.command === "device_download").map(c => c.args?.model)).toEqual(["meeting-speakers-titanet"]);
    fireEvent.change(screen.getByLabelText("Speaker model"), { target: { value: "standard" } });
    await screen.findByRole("button", { name: /Transcribe with speakers/ });
    expect(requests()).toEqual([]);
  });

  it("reopens a saved NVIDIA result and directs resume and renames to that file", async () => {
    const { api, inventory, requests, open } = setup();
    Object.assign(inventory, { speakerBytes: 26_485_264, titanetBytes: 0 });
    const result = { engine: "titanet", model: "base", language: "en", names: {}, turns: [{ ...part, speaker: 1 }] };
    api.resolveCommand("meeting_speakers", (args: { request: { kind: string } }) =>
      args.request.kind === "load" ? { ...result, turns: [{ ...part, speaker: 1, text: null }] } : result);
    open();
    expect(await screen.findByLabelText("Speaker model")).toHaveValue("titanet");
    await click(/Resume speaker transcript/);
    await screen.findByText(part.text);
    await click(/Name Speaker 1/);
    fireEvent.change(screen.getByLabelText("Speaker name"), { target: { value: "Speaker A" } });
    await click(/Save name/);
    await waitFor(() => expect(screen.queryByLabelText("Speaker name")).toBeNull());
    expectTauriCommand(api, "meeting_speakers", { ...clip, engine: "titanet", request: { kind: "next", index: 0 } });
    expectTauriCommand(api, "meeting_speakers", { ...clip, engine: "titanet", request: { kind: "name", speaker: 1, name: "Speaker A" } });
    expect(requests()).toEqual([]);
  });

  it("downloads Base once and verifies the sample without changing dictation", async () => {
    const { api, inventory, base, open, requests } = setup();
    inventory.selected = null;
    inventory.runtimeBytes = 9168428;
    base.ready = false;
    api.resolveCommand("device_download", () => { base.ready = true; inventory.runtimeBytes = 0; });
    api.resolveCommand("device_test_and_use", "verified");
    open();
    await click(/Download.*transcribe/i);
    await screen.findByText(part.text);
    expect(api.calls.filter(c => c.command === "device_download").map(c => c.args?.model)).toEqual(["base"]);
    expectTauriCommand(api, "device_test_and_use", { testOnly: true, model: "base", audioBytes: [1, 2, 3] });
    expect(requests()).toEqual([expect.objectContaining({ ...clip, action: "local", model: "base", offset: clip.startFrame })]);
    expect(api.calls.some(c => c.command.startsWith("cloud_") || c.command === "save_selected_speech_provider")).toBe(false);
  });

  it("reuses cached Base without testing dictation again and lets the user go back to their selected model", async () => {
    const { api, inventory, requests, open } = setup();
    inventory.selected = "tiny";
    inventory.models.push({ id: "tiny", bytes: 77_691_713, ready: true });
    open();
    await click(/Use Whisper Base/i);
    await click(/Use Whisper Tiny/i);
    await click(/Use Whisper Base/i);
    await click(/Transcribe locally/i);
    await screen.findByText(part.text);
    expect(requests()).toEqual([expect.objectContaining({ model: "base", action: "local" })]);
    expect(api.calls.some(c => c.command === "device_test_and_use" || c.command === "device_download")).toBe(false);
  });

  it("stays local and keeps the clip intact if the model download is paused", async () => {
    const { api, base, requests, open } = setup();
    base.ready = false;
    let pause!: () => void;
    api.resolveCommand("device_download", () => new Promise((_, reject) => {
      pause = () => reject(new Error("Download paused"));
    }));
    api.resolveCommand("device_pause", () => pause());
    open();
    await click(/Download.*transcribe/i);
    await click(/Pause download/i);
    await screen.findByText("Download paused");
    expect(screen.getByRole("button", { name: /Download.*transcribe/i })).toBeEnabled();
    expect(requests()).toEqual([]);
  });

  it("explains how to resume if the active local model changed", async () => {
    const { api, requests, open } = setup();
    api.resolveCommand("meeting_transcript", { ...saved, endFrame: clip.endFrame + 1, model: "tiny" });
    open(clip.endFrame + 1);
    await screen.findByText(/Select the original model/i);
    expect(screen.queryByRole("button", { name: /Resume transcription/i })).toBeNull();
    expect(requests()).toEqual([]);
  });

  it("keeps the recording local and offers retry after a failed download", async () => {
    const { api, inventory, base, open, requests } = setup();
    inventory.selected = null;
    base.ready = false;
    api.rejectCommand("device_download", new Error("Download interrupted"));
    open();
    await click(/Download.*transcribe/i);
    await screen.findByText(/Download interrupted/i);
    expect(screen.getByRole("button", { name: /Download.*transcribe|Retry/i })).toBeEnabled();
    expect(requests()).toEqual([]);
  });

  it("reopens the saved range and plays only its source without reprocessing", async () => {
    const { api, open, play, requests } = setup();
    api.resolveCommand("meeting_transcript", saved);
    open();
    await screen.findByText(part.text);
    expectTauriCommand(api, "meeting_transcript", clip);
    await click(/0:02/);
    expect(play).toHaveBeenCalledWith(clip.startFrame, clip.endFrame);
    expect(requests()).toEqual([]);
  });

  it("resumes a partial transcript at the first unfinished frame", async () => {
    const { api, open, requests } = setup();
    const last = { startFrame: part.endFrame, endFrame: part.endFrame + 16_000, text: "Monday is final." };
    api.resolveCommand("meeting_transcript", { ...saved, endFrame: last.endFrame });
    api.resolveCommand("meeting_transcribe", { ...saved, endFrame: last.endFrame, parts: [part, last] });
    open(last.endFrame);
    await click(/Resume/i);
    await screen.findByText(last.text);
    expect(screen.getAllByText(part.text)).toHaveLength(1);
    expect(requests()).toEqual([expect.objectContaining({ action: "local", offset: part.endFrame, endFrame: last.endFrame })]);
  });

  it("previews the clip cost and sends only on explicit approval even if live dictation is disabled", async () => {
    const { api, open, requests } = setup();
    api.resolveCommand("meeting_transcribe", paid);
    open();
    await click(/Vaak credits/i);
    await waitFor(() => expect(screen.getByRole("button", { name: send })).toBeEnabled());
    expect(document.body).toHaveTextContent(/\b1 credit\b/i);
    expect(requests()).toEqual([]);
    await click(send);
    await screen.findByText(part.text);
    expect(requests()).toEqual([expect.objectContaining({ ...clip, offset: clip.startFrame, action: "send", model: "vaak", accountId: "user-a" })]);
  });

  it("allows signed-out users to return to local transcription without uploading", async () => {
    const { open, requests } = setup(false);
    open();
    await click(/Vaak credits/i);
    await waitFor(() => expect(document.body).toHaveTextContent(/Sign in/i));
    const submit = screen.queryByRole("button", { name: send });
    if (submit) expect(submit).toBeDisabled();
    await click(/On this computer|^Local$/i);
    await click(/Transcribe locally/i);
    await screen.findByText(part.text);
    expect(requests()).toEqual([expect.objectContaining({ action: "local" })]);
  });

  it("blocks a clip that exceeds the available balance by one frame", async () => {
    const { open, requests } = setup();
    session.wallet!.availableMs = 60_000;
    open(clip.endFrame + 1);
    await click(/Vaak credits/i);
    expect(await screen.findByRole("button", { name: send })).toBeDisabled();
    expect(requests()).toEqual([]);
  });

  it("uses the active managed preference for preview only and never falls back from local to hosted", async () => {
    const { api, requests, open } = setup();
    session.active = true;
    api.rejectCommand("meeting_transcribe", new Error("Local worker stopped"));
    open();
    expect(await screen.findByRole("button", { name: send })).toBeEnabled();
    expect(requests()).toEqual([]);
    await click(/On this computer/i);
    await click(/Transcribe locally/i);
    await screen.findByText("Local worker stopped");
    expect(requests()).toEqual([expect.objectContaining({ action: "local" })]);
  });

  it("blocks a user with live access but no batch capability and previews a partial second", async () => {
    const { open, requests } = setup();
    session.wallet!.liveEligible = true;
    session.wallet!.batchEligible = false;
    open(range.startFrame + 1);
    await click(/Vaak credits/i);
    expect(await screen.findByRole("button", { name: send })).toBeDisabled();
    expect(document.body).toHaveTextContent("Estimated 0.017 credits");
    expect(requests()).toEqual([]);
  });

  it("keeps a pending section on the original account", async () => {
    const { api, open, requests } = setup();
    api.resolveCommand("meeting_transcript", { ...paid, accountId: "user-b", pending: "request", parts: [] });
    open();
    await screen.findByText(/account that started this transcript/i);
    expect(screen.queryByRole("button", { name: /Check status|Resend|Send.*transcribe/i })).toBeNull();
    expect(requests()).toEqual([]);
  });

  it("asks before resending a missing request and does not upload the following section", async () => {
    const { api, open, requests } = setup();
    const endFrame = range.startFrame + 301 * 16_000;
    const first = { ...part, endFrame: endFrame - 16_000 };
    session.wallet!.availableMs = 360_000;
    api.resolveCommand("meeting_transcript", { ...paid, endFrame, pending: "req", parts: [] });
    api.resolveCommand("meeting_transcribe", { status: "request_not_found" });
    open(endFrame);
    await click(/Check status/i);
    await screen.findByRole("button", { name: /Resend this section/i });
    expect(requests().map(c => c?.action)).toEqual(["check"]);
    api.resolveCommand("meeting_transcribe", { ...paid, endFrame, parts: [first] });
    await click(/Resend this section/i);
    await screen.findByText(first.text);
    expect(requests().map(c => c?.action)).toEqual(["check", "resend"]);
    expect(screen.getByRole("button", { name: /Resume.*send/i })).toBeEnabled();
  });

  it("requires a new approval when already charged text has expired, even after reopening", async () => {
    const { api, open, requests } = setup();
    const pending = { ...paid, parts: [], pending: "request" };
    api.resolveCommand("meeting_transcript", pending);
    api.resolveCommand("meeting_transcribe", { status: "result_expired" });
    const view = open();
    await screen.findByRole("button", { name: "Check status" });
    api.resolveCommand("meeting_transcript", { ...paid, expired: true, parts: [] });
    await click(/Check status/i);
    await screen.findByText(/text expired/i);
    view.unmount();
    open();
    await click(/Vaak credits/i);
    await screen.findByText(/text expired/i);
    expect(requests().map(c => c?.action)).toEqual(["check"]);
    api.resolveCommand("meeting_transcribe", paid);
    await click(/Send again.*1 credit/i);
    await screen.findByText(part.text);
    expect(requests().map(c => c?.action)).toEqual(["check", "renew"]);
  });

  it("never offers resend based on free-form network error text", async () => {
    const { api, open, requests } = setup();
    api.resolveCommand("meeting_transcript", { ...paid, pending: "req", parts: [] });
    api.rejectCommand("meeting_transcribe", new Error("Request not found. Connection unavailable."));
    open();
    await click(/Check status/i);
    await screen.findByText(/Connection unavailable/i);
    expect(screen.queryByRole("button", { name: /Resend/i })).toBeNull();
    expect(requests().map(c => c?.action)).toEqual(["check"]);
  });

  it("pauses after the in-flight section instead of starting another paid upload", async () => {
    const { api, open, requests } = setup();
    const endFrame = range.startFrame + 301 * 16_000;
    session.wallet!.availableMs = 360_000;
    const first = { ...part, endFrame: endFrame - 16_000 };
    let finish!: () => void;
    api.resolveCommand("meeting_transcribe", () => new Promise(resolve => {
      finish = () => resolve({ ...paid, endFrame, parts: [first] });
    }));
    open(endFrame);
    await click(/Vaak credits/i);
    await click(send);
    await click(/Pause after section/i);
    finish();
    await screen.findByText(first.text);
    expect(screen.getByRole("button", { name: /Resume.*send/i })).toBeEnabled();
    expect(requests().map(c => c?.action)).toEqual(["send"]);
  });

  it("checks an already submitted request without charging a second time", async () => {
    const { api, open, requests } = setup();
    session.wallet!.availableMs = 0;
    api.resolveCommand("meeting_transcript", { ...paid, pending: "submitted-1", parts: [] });
    api.resolveCommand("meeting_transcribe", paid);
    open();
    await click(/Check status/i);
    await screen.findByText(part.text);
    expect(requests()).toEqual([expect.objectContaining({ ...clip, action: "check", accountId: "user-a" })]);
  });
});
