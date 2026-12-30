import { invokeTauri } from "@/lib/tauri/runtime";

export type Microphone = { id: string; name: string; isDefault: boolean; isCommunications?: boolean };
export type MeetBrowser = "chrome" | "edge";
export const providerNames = { meet: "Google Meet", teams: "Microsoft Teams", zoom: "Zoom" } as const;
type Provider = keyof typeof providerNames;
export type DetectedCall = {
  id: string;
  offerId?: string;
  browser: MeetBrowser | null;
  provider?: Provider;
  micOnly?: boolean;
  fromExtension?: boolean;
  computerRequest?: string;
  autoRecord?: boolean;
  toolbarSetup?: boolean;
};

export function validMeetingRequest(call: DetectedCall) {
  if (!call || typeof call.id !== "string" || !call.id) return false;
  const web = call.browser === "chrome" || call.browser === "edge";
  if (call.provider === "teams" || call.provider === "zoom") {
    return (web || call.browser === null) && !call.fromExtension && !call.micOnly &&
      typeof call.computerRequest === "string" && !!call.computerRequest;
  }
  return web && (call.provider === undefined || call.provider === "meet");
}
export type Meeting = {
  id: string;
  title: string;
  frames: number;
  createdAt: number;
  recovered: boolean;
  transcriptRanges?: [number, number][];
  quietOutput?: boolean;
  quietTab?: boolean;
  tabGap?: boolean;
  quietMic?: boolean;
};

export type Status = {
  phase: "idle" | "starting" | "recording" | "muted" | "paused" | "stopping";
  id: string | null;
  frames: number;
  level: number;
  tabLevel: number | null;
  tabGapFrames?: number;
  systemAudio?: boolean;
  provider?: Provider | null;
  error: string | null;
  playingId: string | null;
  playbackFrames: number;
};

export const FRAME_RATE = 16_000;
export function duration(frames: number) {
  const seconds = Math.floor(frames / FRAME_RATE);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}

export type RecordingMode = "ask" | "auto" | "autoall" | "manual";
export type Action = "pause" | "resume" | "mute" | "unmute" | "stop";
export const recorder = {
  extension: (action: "status" | "prepare" | "disconnect") =>
    invokeTauri<string | null>("meeting_extension", { action }),
  prompts: () => invokeTauri<RecordingMode>("meeting_prompts"),
  setPrompts: (mode: RecordingMode) => invokeTauri<void>("meeting_set_prompts", { mode }),
  devices: () => invokeTauri<Microphone[]>("meeting_devices"),
  status: () => invokeTauri<Status>("meeting_status"),
  peekStatus: () => invokeTauri<Status>("meeting_status", { peek: true }),
  start: (deviceId: string, consent: boolean, title: string, browser?: MeetBrowser, callId?: string,
    extensionId?: string, systemAudio = false, computerRequest?: string) =>
    invokeTauri<Status>("meeting_start", {
      deviceId, consent, title, ...(browser ? { browser } : {}), ...(callId ? { callId } : {}), ...(extensionId ? { extensionId } : {}),
      ...(systemAudio ? { systemAudio: true } : {}), ...(computerRequest ? { computerRequest } : {}),
    }),
  control: (id: string, action: Action) => invokeTauri<Status>("meeting_control", { id, action }),
  waveform: (id: string) => invokeTauri<number[]>("meeting_waveform", { id }),
  list: () => invokeTauri<Meeting[]>("meeting_list"),
  rename: (id: string, title: string) => invokeTauri<Meeting>("meeting_rename", { id, title }),
  remove: (id: string) => invokeTauri<void>("meeting_delete", { id }),
  exportWav: (id: string, clip?: { startFrame: number; endFrame: number }) =>
    invokeTauri<string>("meeting_export", { id, ...clip }),
  play: (id: string, offsetFrames: number, endFrame?: number) =>
    invokeTauri<void>("meeting_play", endFrame === undefined ? { id, offsetFrames } : { id, offsetFrames, endFrame }),
  stopPlayback: () => invokeTauri<void>("meeting_stop_playback"),
};
