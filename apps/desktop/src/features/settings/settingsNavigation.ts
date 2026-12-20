import {
  AudioLinesIcon,
  KeyboardIcon,
  MicIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  StethoscopeIcon,
  type LucideIcon,
} from "lucide-react";

export type SettingsSectionId =
  | "speech-provider"
  | "microphone"
  | "keyboard-shortcut"
  | "voice-capsule"
  | "system"
  | "diagnostics";

export type SettingsSectionConfig = {
  value: SettingsSectionId;
  label: string;
  description: string;
  icon: LucideIcon;
};

export const defaultSettingsSection: SettingsSectionId = "speech-provider";

export const allSettingsSections: readonly SettingsSectionConfig[] = [
  {
    value: "speech-provider",
    label: "Speech provider",
    description: "Choose the transcription provider Vaak uses for dictation.",
    icon: AudioLinesIcon,
  },
  {
    value: "microphone",
    label: "Microphone",
    description: "Choose the input device Vaak uses for dictation.",
    icon: MicIcon,
  },
  {
    value: "keyboard-shortcut",
    label: "Keyboard shortcut",
    description: "Hold these keys while you speak, then release to insert text.",
    icon: KeyboardIcon,
  },
  {
    value: "voice-capsule",
    label: "Voice capsule",
    description: "Control the floating voice control used for dictation.",
    icon: SlidersHorizontalIcon,
  },
  {
    value: "system",
    label: "System",
    description: "Choose how Vaak starts, what appears in history and what you share.",
    icon: SettingsIcon,
  },
  {
    value: "diagnostics",
    label: "Diagnostics",
    description: "Review local logs and support files before sharing them.",
    icon: StethoscopeIcon,
  },
] as const;

export const settingsSections: readonly SettingsSectionConfig[] =
  allSettingsSections.filter((section) => section.value !== "diagnostics");
