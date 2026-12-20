import {
  CloudCogIcon,
  LaptopMinimalCheckIcon,
  type LucideIcon,
} from "lucide-react";

export type OnboardingModeCardConfig = {
  id: "local" | "managed";
  icon: LucideIcon;
  title: string;
  badge?: string;
  description?: string;
  points?: string[];
  actionLabel: string;
  selected?: boolean;
  future?: boolean;
};

export function onboardingModeCards(managedEnabled: boolean): OnboardingModeCardConfig[] {
  const local: OnboardingModeCardConfig = {
    id: "local",
    icon: LaptopMinimalCheckIcon,
    title: "Local setup",
    description: "Send audio directly to your provider.",
    points: [
      "Bring your own provider key",
      "No Vaak account required",
      "Settings stay on this device",
    ],
    actionLabel: "Continue locally",
    selected: !managedEnabled,
  };
  const managed: OnboardingModeCardConfig = {
    id: "managed",
    icon: CloudCogIcon,
    title: "Managed Vaak",
    description: managedEnabled
      ? "Send audio to Vaak for transcription."
      : "Managed Vaak is unavailable in this build.",
    points: ["Sign in with Google", "No API key needed", "Uses prepaid Vaak credits"],
    actionLabel: managedEnabled ? "Continue with Managed Vaak" : "Unavailable",
    selected: managedEnabled,
    future: !managedEnabled,
  };
  return managedEnabled ? [managed, local] : [local, managed];
}
