import { getMicrophoneSelection, type MicrophoneSelection } from "@/lib/tauri/onboarding";
import { microphoneDisplayName } from "../dictation/components/microphoneLabels";
import { recorder, type Microphone } from "./recorder";

type Input = Microphone & { voiceId?: string };
export type MicInputs = { devices: Input[]; mic?: Input; key: string };

// WebView device IDs are opaque to WASAPI. Only accept a unique match in both
// lists. Chromium sometimes adds a USB vendor/product suffix to the same name.
function nameKey(label: string) {
  return label.normalize("NFC").trim().replace(/\s+\([\da-f]{4}:[\da-f]{4}\)$/i, "")
    .replace(/\s+/g, " ").toLowerCase();
}

export function matchMicrophones(selected: MicrophoneSelection, native: Microphone[],
  web: Pick<MediaDeviceInfo, "label" | "kind" | "deviceId">[]): MicInputs {
  const physical = web.filter(d => d.kind === "audioinput" && d.deviceId && d.label &&
    d.deviceId !== "default" && d.deviceId !== "communications");
  const devices = native.map(d => {
    const name = nameKey(d.name);
    const matches = physical.filter(input => nameKey(input.label) === name);
    const unique = name && matches.length === 1 && native.filter(input => nameKey(input.name) === name).length === 1;
    return { ...d, voiceId: unique ? matches[0].deviceId : undefined };
  });
  const id = selected.mode === "manual" ? selected.deviceId : "default";
  if (id === "communications") {
    return { devices, mic: devices.find(d => d.isCommunications), key: id };
  }
  if (id === "default") {
    const alias = web.find(d => d.kind === "audioinput" && d.deviceId === "default");
    const matches = alias?.label ? devices.filter(d => nameKey(d.name) === nameKey(microphoneDisplayName(alias.label))) : [];
    const mic = matches.length === 1 ? matches[0] : devices.find(d => d.isDefault);
    return { devices, mic, key: "system" };
  }
  const mic = devices.find(d => d.voiceId && d.voiceId === id);
  return { devices, mic, key: mic?.id ?? "" };
}

export async function readMicrophones(): Promise<MicInputs> {
  // Enumeration does not open the mic. Never fall back from a pinned device.
  let timer: number | undefined;
  try {
    // A background WebView can defer enumeration past the single-use start request.
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error("Microphone check timed out. Open Meetings and retry.")), 2500);
    });
    const [selection, native, web] = await Promise.race([timeout, Promise.all([
      getMicrophoneSelection(), recorder.devices(), navigator.mediaDevices?.enumerateDevices?.() ?? [],
    ])]);
    return matchMicrophones(selection, native, web);
  } finally {
    window.clearTimeout(timer);
  }
}
