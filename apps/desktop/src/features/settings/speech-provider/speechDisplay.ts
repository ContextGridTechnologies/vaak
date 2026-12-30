import type { ProviderConfig, ProviderStatus, SpeechProviderId } from "@/lib/tauri";
import { languageName } from "@/features/dictation/dictationLanguage";
import { invokeTauri } from "@/lib/tauri/runtime";

import {
  ASSEMBLYAI_MODELS,
  DEFAULT_ASSEMBLYAI_MODEL,
  DEFAULT_AZURE_OPENAI_DEPLOYMENT,
  DEFAULT_DEEPGRAM_MODEL,
  DEFAULT_ELEVENLABS_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_SMALLEST_MODEL,
  ELEVENLABS_MODELS,
  OPENAI_MODELS,
  SMALLEST_MODELS,
  providerLabels,
} from "./types";

const whisperNames: Record<string, string> = {
  tiny: "Whisper Tiny",
  base: "Whisper Base",
  "small-q5_1": "Whisper Small",
  "large-v3-turbo-q5_0": "Whisper Large v3 Turbo",
};

const models = [
  ...OPENAI_MODELS,
  ...ASSEMBLYAI_MODELS,
  ...ELEVENLABS_MODELS,
  ...SMALLEST_MODELS,
  { value: "nova-3", label: "Nova-3" },
  { value: "universal-3-pro", label: "Universal-3 Pro" },
];

export function localModelName(model: string) {
  if (model.startsWith("tinyasr-")) {
    const codes = model === "tinyasr-uz" ? ["uz", "en"] : model.slice(8).split("-");
    return "TinyASR · " + codes.map(languageName).join(", ");
  }
  return model.startsWith("ollama/")
    ? `Ollama · ${model.slice(7)}`
    : whisperNames[model] ?? model;
}

// History describes the actual recording. Never fill in a missing model from today's settings.
export function recordingModel(provider?: { providerId: string; modelId: string | null } | null) {
  const model = provider?.modelId?.trim();
  if (!provider || !model || /^(?:managed(?:-v\d+)?|unknown|default)$/i.test(model)) return null;
  const id = provider.providerId.replace(/_/g, "-");
  if (id === "device") return `${localModelName(model)} · Local`;
  const name = models.find(option => option.value === model)?.label ?? model;
  if (id === model.toLowerCase()) return null;
  if (id === "vaak" || !id) return name;
  const service = providerLabels[id as SpeechProviderId] ?? id[0].toUpperCase() + id.slice(1);
  return `${service} · ${name}`;
}

export type DeviceInventory = {
  direct: boolean;
  selected: string | null;
  runtimeBytes: number;
  speakerBytes?: number;
  titanetBytes?: number;
  preferredLanguage?: string | null;
  models: { id: string; bytes: number; ready: boolean; languages?: string[]; runtimeBytes?: number; tested?: boolean }[];
};

export function getDeviceModels() {
  return invokeTauri<DeviceInventory>("device_models");
}

export type SpeechSelection = {
  providerId: SpeechProviderId;
  modelId: string | null;
  packs?: DeviceInventory["models"];
  configured: boolean;
};

export function localSelection(inventory: DeviceInventory): SpeechSelection {
  const modelId = inventory.selected;
  const configured = Boolean(modelId?.startsWith("ollama/") ||
    (inventory.direct && inventory.models.some(model => model.id === modelId && model.ready)));
  const packs = modelId?.startsWith("tinyasr-")
    ? inventory.models.filter(m => m.ready && m.tested && m.languages) : [];
  return { providerId: "device", modelId, configured, ...(packs.length > 1 && { packs }) };
}

export function savedModel(id: SpeechProviderId, config?: ProviderConfig | null) {
  switch (id) {
    case "openai": return config?.model ?? DEFAULT_OPENAI_MODEL;
    case "azure-openai": return config?.deploymentId ?? DEFAULT_AZURE_OPENAI_DEPLOYMENT;
    case "assemblyai": return config?.model === "universal-3-pro"
      ? DEFAULT_ASSEMBLYAI_MODEL : config?.model ?? DEFAULT_ASSEMBLYAI_MODEL;
    case "elevenlabs": return config?.model ?? DEFAULT_ELEVENLABS_MODEL;
    case "smallest": return config?.model ?? DEFAULT_SMALLEST_MODEL;
    case "deepgram": return DEFAULT_DEEPGRAM_MODEL;
    default: return null;
  }
}

export function speechSelection(
  providerId: SpeechProviderId,
  status?: ProviderStatus,
  config?: ProviderConfig | null,
): SpeechSelection {
  return {
    providerId,
    modelId: savedModel(providerId, config),
    configured: providerId === "vaak" || Boolean(status?.configured && status.configComplete),
  };
}

export function describeSpeech(selection: SpeechSelection) {
  const { providerId, configured, modelId } = selection;
  if (providerId === "vaak") {
    return { name: "Vaak credits", detail: "Vaak transcribes your audio in the cloud and deducts credits from your balance." };
  }
  if (providerId === "device") {
    return {
      name: modelId ? localModelName(modelId) : "On this computer",
      detail: !configured
        ? "Install and test a local model to start dictating."
        : modelId?.startsWith("ollama/")
          ? "Keep Ollama running on this computer. No Vaak credits are spent."
          : "Audio stays on this computer. No API key or Vaak credits needed.",
    };
  }
  const service = providerLabels[providerId];
  return {
    name: recordingModel(selection) ?? service,
    detail: configured
      ? `Audio goes to ${service} using your API key. No Vaak credits are spent.`
      : `Finish setting up ${service} or choose another option below.`,
  };
}
