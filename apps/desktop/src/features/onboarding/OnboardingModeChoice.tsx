import { useState } from "react";
import { appEnvironment } from "@/config/app-env";
import { cloudCapabilities } from "@/lib/tauri/cloud";
import { TriangleAlertIcon } from "lucide-react";

import { ChoiceCard } from "@/components/app";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { OnboardingMode } from "@/lib/tauri";

import { OnboardingProgressHeader } from "./components/OnboardingProgressHeader";
import { OnboardingShell } from "./components/OnboardingShell";
import { onboardingModeCards } from "./onboardingContent";

type OnboardingModeChoiceProps = {
  error: string | null;
  savingMode: OnboardingMode | null;
  onSelectMode: (mode: OnboardingMode) => void;
};

export function OnboardingModeChoice({
  error,
  savingMode,
  onSelectMode,
}: OnboardingModeChoiceProps) {
  const managedEnabled = Boolean(appEnvironment.cloudBaseUrl);
  const [checkingManaged, setCheckingManaged] = useState(false);
  const [managedError, setManagedError] = useState<string | null>(null);
  async function selectManaged() {
    setCheckingManaged(true);setManagedError(null);
    try {
      const capability = await cloudCapabilities();
      if (capability.loginEnabled || capability.managedEnabled) onSelectMode("managed");
      else setManagedError("Managed Vaak is unavailable. You can continue with local setup.");
    } catch {setManagedError("Unable to reach Managed Vaak. You can continue with local setup.");}
    finally {setCheckingManaged(false);}
  }
  return (
    <OnboardingShell
      header={
        <OnboardingProgressHeader
          step={1}
          totalSteps={5}
          title="Choose how to use Vaak"
          description="Set up desktop dictation without changing how you work."
        />
      }
      footerHint="You can change this later in Settings."
    >
        <section className="mx-auto grid w-full max-w-[56rem] justify-center grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),23.75rem))] gap-5 lg:gap-6">
          {onboardingModeCards.map((mode) => (
            <ChoiceCard
              key={mode.id}
              icon={mode.icon}
              title={mode.title}
              badge={mode.id === "managed" && managedEnabled ? "Optional account" : mode.badge}
              description={mode.description}
              points={mode.points}
              actionLabel={mode.id === "managed" && managedEnabled ? "Continue with Managed Vaak" : mode.actionLabel}
              selected={mode.selected}
              future={mode.id === "managed" ? !managedEnabled : mode.future}
              disabled={checkingManaged || Boolean(savingMode) || (mode.id === "managed" && !managedEnabled)}
              loading={savingMode === mode.id || (mode.id === "managed" && checkingManaged)}
              onClick={
                mode.id === "managed" ? () => void selectManaged() : () => onSelectMode("local")
              }
            />
          ))}
        </section>

        {(error || managedError) ? (
          <Alert variant="destructive">
            <TriangleAlertIcon aria-hidden={true} />
            <AlertDescription>{error || managedError}</AlertDescription>
          </Alert>
        ) : null}
    </OnboardingShell>
  );
}
