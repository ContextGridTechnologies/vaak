import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "@/test/render";
import type { DictationRecord, DictationTimeline } from "@/lib/tauri";

import {
  AnalyticsPanel,
  buildAnalyticsSummary,
  resetAnalyticsSnapshotCacheForTests,
} from "./AnalyticsPanel";

const {
  getAllRecentDictationRecords,
  getDiagnosticsLocations,
  getRecentDictationRecords,
  isTauriRuntime,
} = vi.hoisted(() => ({
  getAllRecentDictationRecords: vi.fn(),
  getDiagnosticsLocations: vi.fn(),
  getRecentDictationRecords: vi.fn(),
  isTauriRuntime: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({
  getAllRecentDictationRecords,
  getDiagnosticsLocations,
  getRecentDictationRecords,
  isTauriRuntime,
}));

describe("AnalyticsPanel", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetAnalyticsSnapshotCacheForTests();
    vi.spyOn(Date, "now").mockReturnValue(
      new Date("2026-06-12T12:00:00.000Z").getTime(),
    );
    isTauriRuntime.mockReturnValue(true);
    getDiagnosticsLocations.mockResolvedValue({
      appDataDir: "C:\\Users\\nikhi\\AppData\\Roaming\\Vaak",
      configDir: "C:\\Users\\nikhi\\AppData\\Roaming\\Vaak",
      logDir: "C:\\Users\\nikhi\\AppData\\Local\\Vaak\\logs",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders user-facing local dictation analytics", async () => {
    getAllRecentDictationRecords.mockResolvedValue([
      createRecord({
        recordId: "record-1",
        status: "inserted",
        providerId: "openai",
        modelId: "gpt-4o-transcribe",
        capturedAt: "2026-06-12T09:00:00.000Z",
        startedAt: "2026-06-12T09:00:00.000Z",
        endedAt: "2026-06-12T09:00:02.000Z",
        windowTitle: "Visual Studio Code",
        finalText: "Implementing the user analytics dashboard with a focused weekly productivity view",
      }),
      createRecord({
        recordId: "record-2",
        status: "failed",
        providerId: "deepgram",
        modelId: "nova-3",
        capturedAt: "2026-06-12T10:00:00.000Z",
        startedAt: "2026-06-12T10:00:00.000Z",
        endedAt: "2026-06-12T10:00:03.000Z",
        errorMessage: "Insertion target rejected text.",
        windowTitle: "Notepad",
        finalText: "This failed dictation should not count toward user productivity totals",
      }),
      createRecord({
        recordId: "record-3",
        status: "recovered",
        providerId: "openai",
        modelId: "gpt-4o-transcribe",
        capturedAt: "2026-06-11T10:00:00.000Z",
        startedAt: "2026-06-11T10:00:00.000Z",
        endedAt: "2026-06-11T10:00:01.000Z",
        windowTitle: "Chrome",
        finalText: "Research notes for a cleaner analytics dashboard design",
      }),
    ]);

    renderApp(<AnalyticsPanel />);

    await waitFor(() =>
      expect(screen.getByText("Est. time saved")).toBeInTheDocument(),
    );
    expect(screen.getByText("Words dictated")).toBeInTheDocument();
    expect(screen.getByText("Dictations")).toBeInTheDocument();
    expect(screen.getByText("Active days")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /^Words dictated:.*Fri 11/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("Most used apps")).toBeInTheDocument();
    expect(screen.getByText("VS Code")).toBeInTheDocument();
    expect(screen.getByText("Chrome")).toBeInTheDocument();
    expect(screen.queryByText("Recent activity")).not.toBeInTheDocument();
    expect(screen.queryByText("Recent dictations")).not.toBeInTheDocument();
    expect(screen.queryByText("Insertion target rejected text.")).not.toBeInTheDocument();
  });

  it("gives every chart an accessible data summary", async () => {
    getAllRecentDictationRecords.mockResolvedValue([
      createRecord({
        recordId: "record-1",
        status: "inserted",
        providerId: "openai",
        modelId: "gpt-4o-transcribe",
        capturedAt: "2026-06-12T09:00:00.000Z",
        startedAt: "2026-06-12T09:00:00.000Z",
        endedAt: "2026-06-12T09:00:02.000Z",
        windowTitle: "Visual Studio Code",
      }),
    ]);

    renderApp(<AnalyticsPanel />);

    await waitFor(() => expect(screen.getByText("VS Code")).toBeInTheDocument());
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: /Dictations/ }));
    expect(screen.getByRole("img", { name: /^Dictations:.*Fri 1/ })).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("img", { name: /^Est. time saved:.*Fri 1 sec/ })).toBeInTheDocument();
    expect(screen.getByText(/40 words per minute/)).toBeInTheDocument();
    expect(
      screen.getByRole("img", {
        name: "App usage: VS Code 100%, 1 dictation.",
      }),
    ).toBeInTheDocument();
  });

  it("reuses the loaded analytics snapshot across remounts", async () => {
    const records = [
      createRecord({
        recordId: "record-1",
        status: "inserted",
        providerId: "openai",
        modelId: "gpt-4o-transcribe",
        capturedAt: "2026-06-12T09:00:00.000Z",
        startedAt: "2026-06-12T09:00:00.000Z",
        endedAt: "2026-06-12T09:00:02.000Z",
        windowTitle: "Visual Studio Code",
      }),
    ];
    getAllRecentDictationRecords.mockResolvedValue(records);
    getRecentDictationRecords.mockResolvedValue(records);

    const { unmount } = renderApp(<AnalyticsPanel />);

    await waitFor(() => expect(screen.getByText("1 of 7")).toBeInTheDocument());
    expect(getAllRecentDictationRecords).toHaveBeenCalledTimes(1);

    unmount();
    renderApp(<AnalyticsPanel />);

    expect(await screen.findByText("1 of 7")).toBeInTheDocument();
    expect(getAllRecentDictationRecords).toHaveBeenCalledTimes(1);
  });

  it("updates on focus after a new dictation and after midnight", async () => {
    const first = createRecord({
      recordId: "first", status: "inserted", providerId: "vaak", modelId: "",
      capturedAt: "2026-06-06T09:00:00Z", startedAt: "2026-06-06T09:00:00Z",
      endedAt: "2026-06-06T09:00:01Z", windowTitle: "Notepad",
    });
    getAllRecentDictationRecords.mockResolvedValue([first]);
    renderApp(<AnalyticsPanel />);
    expect(await screen.findByText("1 of 7")).toBeInTheDocument();

    const latest = { ...first, recordId: "second", capturedAt: "2026-06-12T09:00:00Z" };
    getRecentDictationRecords.mockResolvedValue([latest]);
    getAllRecentDictationRecords.mockResolvedValue([latest, first]);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByText("2 of 7")).toBeInTheDocument();

    vi.spyOn(Date, "now").mockReturnValue(new Date("2026-06-13T12:00:00Z").getTime());
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByText("1 of 7")).toBeInTheDocument();
  });

  it("shows a desktop-runtime error outside Tauri", async () => {
    isTauriRuntime.mockReturnValue(false);

    renderApp(<AnalyticsPanel />);

    await waitFor(() =>
      expect(
        screen.getByText("Analytics reads local activity only in the desktop runtime."),
      ).toBeInTheDocument(),
    );
    expect(getRecentDictationRecords).not.toHaveBeenCalled();
    expect(getAllRecentDictationRecords).not.toHaveBeenCalled();
  });

  it("normalizes local app labels for the most-used apps list", async () => {
    getAllRecentDictationRecords.mockResolvedValue([
      createRecord({
        recordId: "record-1",
        status: "inserted",
        providerId: "openai",
        modelId: "gpt-4o-transcribe",
        capturedAt: "2026-06-12T09:00:00.000Z",
        startedAt: "2026-06-12T09:00:00.000Z",
        endedAt: "2026-06-12T09:00:02.000Z",
        windowTitle: "\u1361 vaak",
      }),
    ]);

    renderApp(<AnalyticsPanel />);

    await waitFor(() => expect(screen.getByText("Vaak")).toBeInTheDocument());
    expect(screen.queryByText("\u1361 vaak")).not.toBeInTheDocument();
  });

  it("limits weekly analytics totals to the displayed seven-day range", async () => {
    vi.spyOn(Date, "now").mockReturnValue(
      new Date("2026-06-12T12:00:00.000Z").getTime(),
    );
    getAllRecentDictationRecords.mockResolvedValue([
      ...Array.from({ length: 7 }, (_, index) => {
        const day = String(12 - index).padStart(2, "0");

        return createRecord({
          recordId: `record-${index + 1}`,
          status: "inserted",
          providerId: "openai",
          modelId: "gpt-4o-transcribe",
          capturedAt: `2026-06-${day}T09:00:00.000Z`,
          startedAt: `2026-06-${day}T09:00:00.000Z`,
          endedAt: `2026-06-${day}T09:00:01.000Z`,
          windowTitle: "Visual Studio Code",
        });
      }),
      createRecord({
        recordId: "record-8",
        status: "inserted",
        providerId: "openai",
        modelId: "gpt-4o-transcribe",
        capturedAt: "2026-06-05T09:00:00.000Z",
        startedAt: "2026-06-05T09:00:00.000Z",
        endedAt: "2026-06-05T09:00:01.000Z",
        windowTitle: "Legacy Editor",
      }),
    ]);

    renderApp(<AnalyticsPanel />);

    await waitFor(() => expect(screen.getByText("7 of 7")).toBeInTheDocument());
    expect(screen.queryByText("8 of 7")).not.toBeInTheDocument();
    expect(screen.queryByText("Legacy Editor")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("radio", { name: "30 days" }));
    expect(screen.getByText("8 of 30")).toBeInTheDocument();
    expect(screen.getByText("Other")).toBeInTheDocument();
    expect(screen.queryByText("Legacy Editor")).not.toBeInTheDocument();
    expect(getAllRecentDictationRecords).toHaveBeenCalledTimes(1);
  });

  it("offers a longer range for quiet weeks without showing misleading totals", async () => {
    getAllRecentDictationRecords.mockResolvedValue([
      createRecord({
        recordId: "old", status: "inserted", providerId: "vaak", modelId: "",
        capturedAt: "2026-06-03T09:00:00Z", startedAt: "2026-06-03T09:00:00Z",
        endedAt: "2026-06-03T09:00:01Z", windowTitle: "Private meeting",
      }),
    ]);
    renderApp(<AnalyticsPanel />);
    expect(await screen.findByText("No completed dictations in the last 7 days")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("radio", { name: "30 days" }));
    expect(screen.getByText("1 of 30")).toBeInTheDocument();
    expect(screen.queryByText("Private meeting")).not.toBeInTheDocument();
  });

  it("measures median stop-to-insert only for timed insertions on this device", () => {
    const record = createRecord({
      recordId: "base", status: "inserted", providerId: "vaak", modelId: "",
      capturedAt: "2026-06-12T09:00:00Z", startedAt: "2026-06-12T09:00:00Z",
      endedAt: "2026-06-12T09:00:01Z", windowTitle: "Notepad",
    });
    const timed = (ms: number) => ({
      ...record,
      timeline: {
        recordingStoppedAt: record.endedAt,
        insertionCompletedAt: new Date(Date.parse(record.endedAt!) + ms).toISOString(),
        providerRequests: [],
      },
    });
    const summary = buildAnalyticsSummary([
      record, timed(500), timed(1500), timed(-100),
      { ...timed(9000), insertion: { ...record.insertion, status: "recovered" } },
      { ...timed(9000), mode: "command" },
      { ...timed(9000), capturedAt: "2030-12-01T00:00:00Z" },
    ]);
    expect(summary.medianInsertionMs).toBe(1000);
    expect(summary.dictations).toBe(5);
    expect(buildAnalyticsSummary([record]).medianInsertionMs).toBeNull();
  });

  it("calculates time saved against the full speak-to-insert duration", () => {
    const finalText = Array.from({ length: 80 }, (_, index) => `word${index}`).join(
      " ",
    );
    const summary = buildAnalyticsSummary([
      createRecord({
        recordId: "record-1",
        status: "inserted",
        providerId: "openai",
        modelId: "gpt-4o-transcribe",
        capturedAt: "2026-06-12T09:00:00.000Z",
        startedAt: "2026-06-12T09:00:00.000Z",
        endedAt: "2026-06-12T09:00:10.000Z",
        windowTitle: "Visual Studio Code",
        finalText,
        timeline: {
          recordingStartedAt: "2026-06-12T09:00:00.000Z",
          insertionCompletedAt: "2026-06-12T09:01:10.000Z",
          providerRequests: [],
        },
      }),
    ]);

    expect(summary.timeSavedMs).toBe(50_000);
  });
});

type CreateRecordInput = {
  recordId: string;
  status: "inserted" | "skipped" | "failed" | "recovered";
  providerId: string;
  modelId: string;
  capturedAt: string;
  startedAt: string;
  endedAt: string;
  windowTitle: string;
  errorMessage?: string;
  finalText?: string;
  timeline?: Partial<DictationTimeline>;
};

function createRecord(input: CreateRecordInput): DictationRecord {
  return {
    schemaVersion: 1,
    recordId: input.recordId,
    userId: "local-user",
    installationId: "installation-1",
    deviceId: "device-1",
    sessionId: "session-1",
    platform: "windows",
    mode: "dictation",
    trigger: "hotkey",
    capturedAt: input.capturedAt,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    recording: {
      startupMs: 80,
      streamAcquisitionMs: 120,
      reusedWarmStream: true,
      analysisMs: 30,
      transcriptionMs: 700,
      insertionMs: 90,
      postProcessingMs: 25,
    },
    audio: null,
    processedAudio: null,
    target: {
      stableId: "target-1",
      windowTitle: input.windowTitle,
      controlName: "Editor",
      controlType: "Edit",
      controlTypeId: 50004,
      automationId: "",
      frameworkId: "Win32",
      className: "",
      nativeWindowHandle: 100,
      inputKind: "editor",
      currentValue: null,
    },
    provider: {
      providerId: input.providerId,
      modelId: input.modelId,
    },
    transcript: {
      rawText: "hello world",
      finalText: input.finalText ?? "hello world",
      characterCount: input.finalText?.length ?? 11,
    },
    insertion: {
      status: input.status,
      method: "clipboard",
      errorCode: input.status === "failed" ? "insert_failed" : null,
      errorMessage: input.errorMessage ?? null,
    },
    timeline: input.timeline
      ? {
          providerRequests: [],
          ...input.timeline,
        }
      : null,
  };
}
