import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTauriCommandHarness } from "@/test/tauri";
import { FloatingVoiceWindow } from "./FloatingVoiceWindow";

const {
  useDictationLoop,
  useDictationSession,
  useAssemblyAiVoiceAgent,
  startVoiceAgent,
  stopVoiceAgent,
  respondToApproval,
  getOnboardingState,
  moveFloatingWindow,
  getFloatingWindowStartState,
  recordStartupCheckpoint,
  getFloatingMonitorWorkArea,
  saveVoiceCapsulePlacement,
  setVoiceCapsuleSizeMode,
  insertIntoActiveTarget,
  openMainWindow,
  getVoiceCapsuleReadyChallenge,
  recordVoiceCapsuleReady,
} = vi.hoisted(() => ({
  useDictationLoop: vi.fn(),
  useDictationSession: vi.fn(),
  useAssemblyAiVoiceAgent: vi.fn(),
  startVoiceAgent: vi.fn(),
  stopVoiceAgent: vi.fn(),
  respondToApproval: vi.fn(),
  getOnboardingState: vi.fn(),
  moveFloatingWindow: vi.fn(),
  getFloatingWindowStartState: vi.fn(),
  recordStartupCheckpoint: vi.fn(),
  getFloatingMonitorWorkArea: vi.fn(),
  saveVoiceCapsulePlacement: vi.fn(),
  setVoiceCapsuleSizeMode: vi.fn(),
  insertIntoActiveTarget: vi.fn(),
  openMainWindow: vi.fn(),
  getVoiceCapsuleReadyChallenge: vi.fn(),
  recordVoiceCapsuleReady: vi.fn(),
}));

vi.mock("@/features/dictation/hooks/useDictationLoop", () => ({
  useDictationLoop,
}));

vi.mock("@/features/dictation/hooks/useDictationSession", () => ({
  useDictationSession,
}));

vi.mock("./useAssemblyAiVoiceAgent", () => ({
  useAssemblyAiVoiceAgent,
}));

vi.mock("@/lib/tauri", () => ({
  getOnboardingState,
  isTauriRuntime: () => true,
  insertIntoActiveTarget,
  openMainWindow,
  getVoiceCapsuleReadyChallenge,
  listenToTauriEvent: vi.fn(async () => () => {}),
  recordStartupCheckpoint,
  recordVoiceCapsuleReady,
  saveVoiceCapsulePlacement,
  setVoiceCapsuleSizeMode,
  voiceCapsuleAnchors: [
    "bottomCenter",
    "bottomLeft",
    "bottomRight",
    "centerLeft",
    "centerRight",
    "topCenter",
  ],
}));

vi.mock("./window-controller", () => ({
  moveFloatingWindow,
  getFloatingWindowStartState,
  getFloatingMonitorWorkArea,
}));

function mockClipboardWrite() {
  userEvent.setup(); // Install the jsdom clipboard before spying on it.
  return vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
}

describe("FloatingVoiceWindow", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  beforeEach(() => {
    document.documentElement.removeAttribute("data-window");
    document.body.removeAttribute("data-window");
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
    moveFloatingWindow.mockReset();
    setVoiceCapsuleSizeMode.mockReset();
    setVoiceCapsuleSizeMode.mockResolvedValue({ popupPlacement: "below" });
    insertIntoActiveTarget.mockReset();
    insertIntoActiveTarget.mockResolvedValue({
      characters: 5,
      method: "send_input",
    });
    openMainWindow.mockReset();
    openMainWindow.mockResolvedValue(undefined);
    getVoiceCapsuleReadyChallenge.mockReset();
    getVoiceCapsuleReadyChallenge.mockResolvedValue({
      runId: "run-1",
      attemptId: "attempt-1",
      nonce: "nonce-1",
    });
    recordVoiceCapsuleReady.mockReset();
    recordVoiceCapsuleReady.mockResolvedValue(undefined);
    recordStartupCheckpoint.mockReset();
    recordStartupCheckpoint.mockResolvedValue(undefined);
    saveVoiceCapsulePlacement.mockReset();
    saveVoiceCapsulePlacement.mockResolvedValue({});
    getFloatingWindowStartState.mockReset();
    getFloatingMonitorWorkArea.mockReset();
    getFloatingWindowStartState.mockResolvedValue({ x: 320, y: 640 });
    getFloatingMonitorWorkArea.mockResolvedValue({
      x: 0,
      y: 0,
      width: 1440,
      height: 860,
    });
    getOnboardingState.mockResolvedValue({
      completed: true,
      currentStep: "hotkeyReadiness",
      selectedMode: "local",
    });

    useDictationSession.mockReturnValue({
      activeMode: "idle",
      audioBlob: null,
      audioUrl: null,
      focusedField: null,
      focusedFieldError: null,
      isRecording: false,
      recorderError: null,
      startManualDictation: vi.fn(),
      status: "idle",
      stopManualRecording: vi.fn(),
    });
    useDictationLoop.mockReturnValue({
      error: null,
      insertResult: null,
      message: "Recorder ready.",
      state: "idle",
      transcript: null,
    });
    startVoiceAgent.mockReset();
    startVoiceAgent.mockResolvedValue(undefined);
    stopVoiceAgent.mockReset();
    stopVoiceAgent.mockResolvedValue(undefined);
    useAssemblyAiVoiceAgent.mockReset();
    useAssemblyAiVoiceAgent.mockReturnValue({
      isActive: false,
      message: "Voice agent ready.",
      pendingApproval: null,
      respondToApproval,
      start: startVoiceAgent,
      state: "idle",
      stop: stopVoiceAgent,
    });
    recordStartupCheckpoint.mockReset();
    recordStartupCheckpoint.mockResolvedValue(undefined);
  });

  it("anchors the Meet prompt to the idle capsule and gives Voice and recovery priority", async () => {
    setVoiceCapsuleSizeMode.mockResolvedValue({
      popupPlacement: "above", popupHorizontalPlacement: "right",
    });
    const prompt = <span>Meet prompt</span>;
    const { rerender } = render(<FloatingVoiceWindow meetingPrompt={prompt} />);
    await waitFor(() => expect(screen.getByText("Meet prompt").closest("main"))
      .toHaveClass("items-end", "flex-col-reverse"));
    expect(screen.getByRole("button", { name: "Start dictation" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Start voice agent" })).toBeEnabled();
    rerender(<FloatingVoiceWindow meetingPrompt={prompt} />);
    expect(setVoiceCapsuleSizeMode).toHaveBeenCalledExactlyOnceWith("insertionRecoveryOpen");

    useDictationSession.mockReturnValue({ activeMode: "dictation", isRecording: true });
    rerender(<FloatingVoiceWindow meetingPrompt={prompt} />);
    expect(screen.queryByText("Meet prompt")).toBeNull();
    await waitFor(() => expect(setVoiceCapsuleSizeMode)
      .toHaveBeenLastCalledWith("compactFromRecoveryAboveRight"));

    useDictationSession.mockReturnValue({ activeMode: "idle", isRecording: false });
    useAssemblyAiVoiceAgent.mockReturnValueOnce({ isActive: true, state: "listening" });
    rerender(<FloatingVoiceWindow meetingPrompt={prompt} />);
    expect(screen.queryByText("Meet prompt")).toBeNull();

    useDictationLoop.mockReturnValue({
      state: "error", error: { kind: "insertion" }, transcript: "Keep this text.",
    });
    rerender(<FloatingVoiceWindow meetingPrompt={prompt} />);
    expect(screen.getByRole("button", { name: "Copy text" })).toBeEnabled();
    expect(screen.queryByText("Meet prompt")).toBeNull();
  });

  it("records the waveform button click before applying agent guards", async () => {
    const user = userEvent.setup();
    render(<FloatingVoiceWindow />);

    await user.click(screen.getByRole("button", { name: "Start voice agent" }));

    expect(recordStartupCheckpoint).toHaveBeenCalledWith({
      windowLabel: "voice-capsule",
      checkpoint: "voice_agent_button_clicked",
      detail: "agentState=idle_isRecording=false_isBusy=false_dragSuppressed=false",
    });
  });

  it("shows a pending MCP approval without hiding the voice controls", async () => {
    useAssemblyAiVoiceAgent.mockReturnValue({
      isActive: true,
      message: "Voice agent needs approval.",
      pendingApproval: {
        approvalId: "approval_opaque",
        callId: "call-1",
        toolName: "windows_click",
        risk: "mutating",
        arguments: { ref: "button-4" },
      },
      respondToApproval,
      start: startVoiceAgent,
      state: "approval",
      stop: stopVoiceAgent,
    });
    render(<FloatingVoiceWindow />);

    expect(await screen.findByText("Approve windows_click?")).toBeInTheDocument();
    expect(screen.getByText('{"ref":"button-4"}')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve once" }));
    expect(respondToApproval).toHaveBeenCalledWith(true);
    expect(screen.getByRole("button", { name: "Stop voice agent" })).toBeInTheDocument();
  });

  it("records whether the rendered voice-agent control is available", async () => {
    render(<FloatingVoiceWindow />);

    await waitFor(() => {
      expect(recordStartupCheckpoint).toHaveBeenCalledWith({
        windowLabel: "voice-capsule",
        checkpoint: "voice_agent_control_state",
        detail: "agentState=idle_isRecording=false_isBusy=false",
      });
    });
  });

  it("makes the waveform button fill the capsule space beside the microphone", () => {
    render(<FloatingVoiceWindow />);

    expect(screen.getByRole("button", { name: "Start voice agent" })).toHaveClass(
      "flex-1",
    );
  });

  it("starts the voice agent from the waveform button", async () => {
    const user = userEvent.setup();
    render(<FloatingVoiceWindow />);

    await user.click(screen.getByRole("button", { name: "Start voice agent" }));

    expect(startVoiceAgent).toHaveBeenCalledTimes(1);
  });

  it("stops an active voice agent and prevents dictation from starting", async () => {
    const user = userEvent.setup();
    useAssemblyAiVoiceAgent.mockReturnValue({
      isActive: true,
      message: "Voice agent is listening.",
      start: startVoiceAgent,
      state: "listening",
      stop: stopVoiceAgent,
    });
    render(<FloatingVoiceWindow />);

    const mic = screen.getByRole("button", { name: "Start dictation" });
    expect(mic).toBeDisabled();
    expect(mic).toHaveAttribute("title", "Stop the voice agent to dictate");
    await user.click(screen.getByRole("button", { name: "Stop voice agent" }));

    expect(stopVoiceAgent).toHaveBeenCalledTimes(1);
  });

  it("keeps the voice agent disabled while dictation is recording", () => {
    useDictationLoop.mockReturnValue({
      error: null,
      insertResult: null,
      message: "Recording...",
      state: "recording",
      transcript: null,
    });

    render(<FloatingVoiceWindow />);

    const agent = screen.getByRole("button", { name: "Start voice agent" });
    expect(agent).toBeDisabled();
    expect(agent).toHaveAttribute("title", "Stop dictation to use the voice agent");
  });

  it("shows the voice-agent failure reason on the waveform control", () => {
    useAssemblyAiVoiceAgent.mockReturnValue({
      isActive: false,
      message: "Microphone access was denied.",
      start: startVoiceAgent,
      state: "error",
      stop: stopVoiceAgent,
    });

    render(<FloatingVoiceWindow />);

    expect(screen.getByRole("button", { name: "Start voice agent" })).toHaveAttribute(
      "title",
      "Microphone access was denied.",
    );
  });

  it("keeps the hidden capsule hotkey session disabled until onboarding is complete", async () => {
    getOnboardingState.mockResolvedValue({
      completed: false,
      currentStep: "modeChoice",
      selectedMode: null,
    });

    render(<FloatingVoiceWindow />);

    expect(useDictationSession).toHaveBeenCalledWith({ enabled: false });
  });

  it("records a typed voice capsule ready ack after onboarding is loaded", async () => {
    render(<FloatingVoiceWindow />);

    await waitFor(() => {
      expect(recordVoiceCapsuleReady).toHaveBeenCalledWith({
        runId: "run-1",
        attemptId: "attempt-1",
        nonce: "nonce-1",
        rendererInstanceId: expect.any(String),
        sessionEnabled: true,
      });
    });
  });

  it("records a sanitized ready ack failure and retries once for a stale challenge", async () => {
    getVoiceCapsuleReadyChallenge
      .mockResolvedValueOnce({
        runId: "run-1",
        attemptId: "attempt-old",
        nonce: "nonce-old",
      })
      .mockResolvedValueOnce({
        runId: "run-1",
        attemptId: "attempt-new",
        nonce: "nonce-new",
      });
    recordVoiceCapsuleReady
      .mockRejectedValueOnce(new Error("voice capsule ready ack rejected: stale_attempt"))
      .mockResolvedValueOnce(undefined);

    render(<FloatingVoiceWindow />);

    await waitFor(() => {
      expect(recordVoiceCapsuleReady).toHaveBeenCalledTimes(2);
    });
    expect(recordVoiceCapsuleReady).toHaveBeenLastCalledWith({
      runId: "run-1",
      attemptId: "attempt-new",
      nonce: "nonce-new",
      rendererInstanceId: expect.any(String),
      sessionEnabled: true,
    });
    expect(recordStartupCheckpoint).toHaveBeenCalledWith({
      windowLabel: "voice-capsule",
      checkpoint: "voice_capsule_ready_ack_send_failed",
      detail: "category=stale_challenge",
    });
  });

  it("renders a compact record button and starts recording when pressed", async () => {
    const user = userEvent.setup();
    const startManualDictation = vi.fn();

    useDictationSession.mockReturnValue({
      audioBlob: null,
      audioUrl: null,
      focusedField: null,
      focusedFieldError: null,
      isRecording: false,
      recorderError: null,
      startManualDictation,
      status: "idle",
      stopManualRecording: vi.fn(),
    });
    useDictationLoop.mockReturnValue({
      error: null,
      insertResult: null,
      message: "Recorder ready.",
      state: "idle",
      transcript: null,
    });

    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Start dictation",
    });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByLabelText("Recording wave")).not.toBeInTheDocument();

    await user.click(button);

    expect(startManualDictation).toHaveBeenCalledTimes(1);
  });

  it("labels both compact controls on hover and captures presses on the button being used", () => {
    render(<FloatingVoiceWindow />);

    for (const name of ["Start dictation", "Start voice agent"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveAttribute("title", name);
      button.setPointerCapture = vi.fn();
      fireEvent.pointerDown(button.firstElementChild!, { button: 0, pointerId: 7 });
      expect(button.setPointerCapture).toHaveBeenCalledWith(7);
      fireEvent.pointerUp(button, { pointerId: 7 });
    }
  });

  it("does not opt into Tauri native dragging while custom snap dragging is active", async () => {
    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Start dictation",
    });
    const capsule = button.closest("section");

    expect(capsule).not.toHaveAttribute("data-tauri-drag-region");
  });

  it("shows an animated wave and stops recording when pressed again", async () => {
    const user = userEvent.setup();
    const stopManualRecording = vi.fn();

    useDictationSession.mockReturnValue({
      audioBlob: null,
      audioUrl: null,
      focusedField: null,
      focusedFieldError: null,
      isRecording: true,
      recorderError: null,
      startManualDictation: vi.fn(),
      status: "recording",
      stopManualRecording,
    });
    useDictationLoop.mockReturnValue({
      error: null,
      insertResult: null,
      message: "Recording in progress.",
      state: "recording",
      transcript: null,
    });

    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Stop dictation",
    });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Recording wave")).toBeInTheDocument();

    await user.click(button);

    expect(stopManualRecording).toHaveBeenCalledTimes(1);
  });

  it("shows transcription and insertion progress without allowing another start", async () => {
    const user = userEvent.setup();
    const startManualDictation = vi.fn();

    useDictationSession.mockReturnValue({
      audioBlob: new Blob([new Uint8Array([1])], { type: "audio/webm" }),
      audioUrl: null,
      focusedField: null,
      focusedFieldError: null,
      isRecording: false,
      recorderError: null,
      startManualDictation,
      status: "stopped",
      stopManualRecording: vi.fn(),
    });
    useDictationLoop.mockReturnValue({
      error: null,
      insertResult: null,
      message: "Sending audio to OpenAI",
      state: "transcribing",
      transcript: null,
    });

    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Dictation busy",
    });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "Transcribing audio…");
    expect(screen.getByLabelText("Transcribing audio")).toBeInTheDocument();
    expect(screen.getByText("Sending audio to OpenAI")).toBeInTheDocument();

    await user.click(button);

    expect(startManualDictation).not.toHaveBeenCalled();
  });

  it("shows successful insertion as a ready start control", async () => {
    useDictationLoop.mockReturnValue({
      error: null,
      insertResult: { characters: 5, method: "send_input" },
      message: "Inserted transcript.",
      state: "inserted",
      transcript: "hello",
    });

    render(<FloatingVoiceWindow />);

    expect(
      await screen.findByRole("button", { name: "Start dictation" }),
    ).toBeEnabled();
    expect(screen.getByText("Inserted transcript.")).toBeInTheDocument();
  });

  it("exposes dictation errors as accessible status text", async () => {
    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed: target changed" },
      insertResult: null,
      message: "Insertion failed: target changed",
      state: "error",
      transcript: "hello",
    });

    render(<FloatingVoiceWindow />);

    expect(
      await screen.findByText("Insertion failed: target changed"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Start dictation" }),
    ).toBeEnabled();
  });

  it("shows insertion recovery actions and auto-restores the compact capsule after the timeout", async () => {
    vi.useFakeTimers();
    const startManualDictation = vi.fn();
    useDictationSession.mockReturnValue({ startManualDictation });

    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed: target changed" },
      insertResult: null,
      message: "Insertion failed: target changed",
      state: "error",
      transcript: "hello from voice",
    });

    render(<FloatingVoiceWindow />);

    expect(screen.getByText("Couldn’t insert text")).toBeInTheDocument();
    expect(screen.getByText("Ctrl+V")).toBeInTheDocument();
    expect(screen.queryByText(/hello from voice/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy text" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Retry insertion" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Vaak" })).toBeEnabled();

    await Promise.resolve();
    expect(setVoiceCapsuleSizeMode).toHaveBeenCalledWith(
      "insertionRecoveryOpen",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(screen.queryByText("Couldn’t insert text")).not.toBeInTheDocument();
    expect(setVoiceCapsuleSizeMode).toHaveBeenLastCalledWith("compact");

    const record = screen.getByRole("button", { name: "Start dictation" });
    fireEvent.pointerEnter(record);
    expect(screen.getByRole("button", { name: "Copy text" })).toBeEnabled();
    expect(startManualDictation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    fireEvent.pointerLeave(record);
    fireEvent.pointerEnter(record);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(record);
    expect(startManualDictation).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(insertIntoActiveTarget).not.toHaveBeenCalled();

    vi.useRealTimers();
  });

  it("uses pointer cursors for the clickable recovery surface and actions", async () => {
    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "clickable text",
    });

    render(<FloatingVoiceWindow />);

    const copyButton = screen.getByRole("button", { name: "Copy text" });
    const openVaakButton = screen.getByRole("button", { name: "Open Vaak" });
    const capsule = screen.getByRole("button", { name: "Start dictation" }).closest("section");

    expect(capsule).toHaveClass("cursor-pointer");
    expect(copyButton).toHaveClass("cursor-pointer");
    expect(openVaakButton).toHaveClass("cursor-pointer");
  });

  it("renders the recovery tray with app theme tokens and shadcn-style controls", async () => {
    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "theme aligned text",
    });

    render(<FloatingVoiceWindow />);

    const tray = screen.getByRole("dialog", { name: "Couldn’t insert text" });
    const copyButton = screen.getByRole("button", { name: "Copy text" });
    const openVaakButton = screen.getByRole("button", { name: "Open Vaak" });

    expect(tray).toHaveClass(
      "bg-popover",
      "text-popover-foreground",
      "ring-border/80",
    );
    expect(tray).not.toHaveClass("bg-neutral-950/96", "text-white");
    expect(tray).toHaveAccessibleDescription("Copy it, then paste with Ctrl+V.");
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeEnabled();
    expect(copyButton).toHaveAttribute("data-slot", "button");
    expect(copyButton).toHaveAttribute("data-variant", "default");
    expect(screen.queryByRole("button", { name: "Retry insertion" })).not.toBeInTheDocument();
    expect(openVaakButton).toHaveAttribute("data-variant", "ghost");
  });

  it("keeps the bottom capsule compact while the recovery tray is open", async () => {
    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "compact capsule",
    });

    render(<FloatingVoiceWindow />);

    const capsule = screen.getByRole("button", { name: "Start dictation" }).closest("section");

    expect(screen.getByRole("dialog", { name: "Couldn’t insert text" })).toBeInTheDocument();
    expect(capsule).toHaveClass("h-[30px]", "w-[50px]", "shrink-0");
    expect(capsule).not.toHaveClass("h-full", "w-full", "w-[12.75rem]");
  });

  it("renders the recovery tray above the capsule when the resize command chooses above placement", async () => {
    vi.useFakeTimers();
    setVoiceCapsuleSizeMode.mockImplementation(async (mode: string) => ({
      popupPlacement: mode === "insertionRecoveryOpen" ? "above" : "below",
    }));

    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "bottom edge text",
    });

    render(<FloatingVoiceWindow />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("dialog", { name: "Couldn’t insert text" })).toHaveAttribute(
      "data-side",
      "above",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(setVoiceCapsuleSizeMode).toHaveBeenLastCalledWith(
      "compactFromRecoveryAbove",
    );
  });

  it("right-aligns the compact capsule when the clamped recovery window opens from the right edge", async () => {
    vi.useFakeTimers();
    setVoiceCapsuleSizeMode.mockImplementation(async (mode: string) => ({
      popupPlacement: mode === "insertionRecoveryOpen" ? "above" : "below",
      popupHorizontalPlacement:
        mode === "insertionRecoveryOpen" ? "right" : "left",
    }));

    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "right edge text",
    });

    render(<FloatingVoiceWindow />);

    await act(async () => {
      await Promise.resolve();
    });

    const capsule = screen.getByRole("button", { name: "Start dictation" }).closest("section");
    const main = capsule?.closest("main");

    expect(main).toHaveClass("items-end");
    expect(setVoiceCapsuleSizeMode).toHaveBeenCalledExactlyOnceWith(
      "insertionRecoveryOpen",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(setVoiceCapsuleSizeMode).toHaveBeenLastCalledWith(
      "compactFromRecoveryAboveRight",
    );
  });

  it("keeps recovery usable when resizing the native popup window fails", async () => {
    const writeText = mockClipboardWrite();
    setVoiceCapsuleSizeMode.mockRejectedValueOnce(new Error("resize failed"));

    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "still copyable",
    });

    render(<FloatingVoiceWindow />);

    expect(await screen.findByTitle("Copy text")).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Copy text" }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("still copyable");
    });
  });

  it("copies the failed insertion transcript before the recovery popup closes", async () => {
    vi.useFakeTimers();
    const writeText = mockClipboardWrite();

    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "copy me",
    });

    render(<FloatingVoiceWindow />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith("copy me");
    expect(screen.getByText("Copied")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Ready to paste");
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription("Press Ctrl+V in your app.");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });

    await Promise.resolve();
    expect(setVoiceCapsuleSizeMode).toHaveBeenLastCalledWith("compact");
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Start dictation" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    vi.useRealTimers();
  });

  it("waits for a slow clipboard write before confirming or closing", async () => {
    vi.useFakeTimers();
    const writeText = mockClipboardWrite().mockImplementationOnce(
      () => new Promise<void>((resolve) => window.setTimeout(resolve, 12_000)),
    );
    useDictationLoop.mockReturnValue({
      state: "error",
      error: { kind: "insertion" },
      transcript: "नमस्ते Vaak",
    });
    render(<FloatingVoiceWindow />);

    const copy = screen.getByRole("button", { name: "Copy text" });
    fireEvent.click(copy);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(copy).toHaveAccessibleName("Copying…");
    expect(copy).toBeDisabled();
    expect(screen.getByRole("button", { name: "Open Vaak" })).toBeDisabled();
    expect(screen.queryByText("Copied")).not.toBeInTheDocument();
    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledExactlyOnceWith("नमस्ते Vaak");

    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Ready to paste");
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not let a previous copy confirmation close the next dictation's popup", async () => {
    vi.useFakeTimers();
    const writeText = mockClipboardWrite();
    const failure = { state: "error", error: { kind: "insertion" } };
    useDictationLoop.mockReturnValue({ ...failure, transcript: "first" });
    const { rerender } = render(<FloatingVoiceWindow />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    });
    expect(screen.getByText("Copied")).toBeInTheDocument();
    useDictationLoop.mockReturnValue({ state: "recording", transcript: null });
    rerender(<FloatingVoiceWindow />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    useDictationLoop.mockReturnValue({ ...failure, transcript: "second" });
    rerender(<FloatingVoiceWindow />);
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Couldn’t insert text");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    });
    expect(writeText.mock.calls).toEqual([["first"], ["second"]]);
  });

  it.each([
    { kind: "insertion", transcript: "   " },
    { kind: "transcription", transcript: "previous dictation" },
  ])("skips recovery for a $kind error without usable text", ({ kind, transcript }) => {
    useDictationLoop.mockReturnValue({ state: "error", error: { kind }, transcript });
    render(<FloatingVoiceWindow />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy text" })).not.toBeInTheDocument();
    expect(setVoiceCapsuleSizeMode).not.toHaveBeenCalledWith("insertionRecoveryOpen");
  });

  it("keeps copy options open during interaction and dismisses them without recording", async () => {
    vi.useFakeTimers();
    const startManualDictation = vi.fn();
    useDictationSession.mockReturnValue({ startManualDictation });
    useDictationLoop.mockReturnValue({
      state: "error",
      error: { kind: "insertion" },
      transcript: "private text",
    });
    render(<FloatingVoiceWindow />);

    const tray = screen.getByRole("dialog");
    fireEvent.pointerEnter(tray);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(tray).toBeInTheDocument();
    fireEvent.focus(screen.getByRole("button", { name: "Copy text" }));
    fireEvent.pointerLeave(tray);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(tray).toBeInTheDocument();

    fireEvent.keyDown(tray, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(startManualDictation).not.toHaveBeenCalled();
    expect(startVoiceAgent).not.toHaveBeenCalled();
  });

  it("keeps the alternative action usable if copying or opening Vaak fails", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error());
    openMainWindow.mockRejectedValueOnce(new Error());
    useDictationLoop.mockReturnValue({
      state: "error",
      error: { kind: "insertion" },
      transcript: "private text",
    });
    render(<FloatingVoiceWindow />);

    await user.click(screen.getByRole("button", { name: "Copy text" }));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Couldn’t copy text");
    await user.click(screen.getByRole("button", { name: "Open Vaak" }));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Couldn’t open Vaak");
    expect(screen.getByRole("button", { name: "Copy text" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not show retry insertion in the recovery popup", async () => {
    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "copy instead",
    });

    render(<FloatingVoiceWindow />);

    expect(screen.getByText("Couldn’t insert text")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry insertion" })).not.toBeInTheDocument();
    expect(insertIntoActiveTarget).not.toHaveBeenCalled();
  });

  it("opens the main Vaak window from the recovery popup", async () => {
    const user = userEvent.setup();

    useDictationLoop.mockReturnValue({
      error: { kind: "insertion", message: "Insertion failed" },
      insertResult: null,
      message: "Insertion failed",
      state: "error",
      transcript: "open me",
    });

    render(<FloatingVoiceWindow />);

    await user.click(screen.getByRole("button", { name: "Open Vaak" }));

    expect(openMainWindow).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(setVoiceCapsuleSizeMode).toHaveBeenLastCalledWith("compact");
    });
  });

  it("does not toggle recording when the press turns into a drag gesture", async () => {
    const startManualDictation = vi.fn();
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("save_voice_capsule_placement", {
      anchor: "bottomRight",
      offsetX: 992,
      offsetY: 112,
    });

    useDictationSession.mockReturnValue({
      audioBlob: null,
      audioUrl: null,
      focusedField: null,
      focusedFieldError: null,
      isRecording: false,
      recorderError: null,
      startManualDictation,
      status: "idle",
      stopManualRecording: vi.fn(),
    });

    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Start dictation",
    });

    button.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 340,
        clientY: 680,
        screenX: 340,
        screenY: 680,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        button: 0,
        clientX: 392,
        clientY: 712,
        screenX: 392,
        screenY: 712,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        button: 0,
        clientX: 392,
        clientY: 712,
        screenX: 392,
        screenY: 712,
        pointerId: 1,
      }),
    );
    button.click();

    expect(startManualDictation).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(moveFloatingWindow).toHaveBeenCalled();
    });
  });

  it("uses screen coordinates so moving the window does not feed back into drag deltas", async () => {
    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Start dictation",
    });

    button.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 10,
        clientY: 10,
        screenX: 340,
        screenY: 680,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        button: 0,
        clientX: 10,
        clientY: 10,
        screenX: 392,
        screenY: 712,
        pointerId: 1,
      }),
    );

    await waitFor(() => {
      expect(moveFloatingWindow).toHaveBeenCalledWith({
        x: 372,
        y: 672,
      });
    });
  });

  it("stops dragging on pointer cancel", async () => {
    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Start dictation",
    });

    button.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        screenX: 340,
        screenY: 680,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointercancel", {
        bubbles: true,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        button: 0,
        screenX: 392,
        screenY: 712,
        pointerId: 1,
      }),
    );

    await Promise.resolve();

    expect(moveFloatingWindow).not.toHaveBeenCalled();
  });

  it("ignores stale move callbacks after the pointer is released", async () => {
    let resolveStartState: (position: { x: number; y: number }) => void;
    getFloatingWindowStartState.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStartState = resolve;
      }),
    );

    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Start dictation",
    });

    button.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        screenX: 340,
        screenY: 680,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        button: 0,
        screenX: 392,
        screenY: 712,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        button: 0,
        screenX: 704,
        screenY: 28,
        pointerId: 1,
      }),
    );

    resolveStartState!({ x: 320, y: 640 });

    await waitFor(() => {
      expect(saveVoiceCapsulePlacement).toHaveBeenCalled();
    });
    expect(moveFloatingWindow).not.toHaveBeenCalledWith({
      x: 372,
      y: 672,
    });
  });

  it("persists a top-center snap when dropped near the top center", async () => {
    render(<FloatingVoiceWindow />);

    const button = await screen.findByRole("button", {
      name: "Start dictation",
    });

    button.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 320,
        clientY: 640,
        screenX: 320,
        screenY: 640,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        button: 0,
        clientX: 704,
        clientY: 28,
        screenX: 704,
        screenY: 28,
        pointerId: 1,
      }),
    );
    button.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        button: 0,
        clientX: 704,
        clientY: 28,
        screenX: 704,
        screenY: 28,
        pointerId: 1,
      }),
    );

    await waitFor(() => {
      expect(saveVoiceCapsulePlacement).toHaveBeenCalledWith({
        anchor: "topCenter",
        offsetX: 12,
        offsetY: 28,
      });
    });
  });
});
