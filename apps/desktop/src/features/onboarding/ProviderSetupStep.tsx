import { ManagedAccount } from "@/features/settings/ManagedAccount";
import { useState } from "react";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { SpeechProviderSettings } from "@/features/settings/speech-provider";

import {
  OnboardingProgressHeader,
  OnboardingShell,
} from "./components";

type ProviderSetupStepProps = {
  managed?: boolean;
  error: string | null;
  onBack: () => void;
  onContinue: () => void;
};

export function ProviderSetupStep({
  managed = false,
  error,
  onBack,
  onContinue,
}: ProviderSetupStepProps) {
  const [providerVerified, setProviderVerified] = useState(false);

  return (
    <OnboardingShell
      header={
        <OnboardingProgressHeader
          step={managed ? 2 : 3}
          totalSteps={5}
          managed={managed}
          title={managed ? "Connect your Vaak account" : "Connect a speech provider"}
          description={
            managed
              ? "Check your credit balance and select Managed Vaak for dictation."
              : "Saving your key sends a short test clip to your chosen provider."
          }
        />
      }
      footerHint={
        managed
          ? "Prefer your own API key? Go back and choose Local setup."
          : "Provider keys stay on this device."
      }
    >
      <Card
        data-testid="provider-setup-card"
        className="mx-auto w-full gap-0 rounded-2xl border bg-card py-0 shadow-none ring-0"
      >
        <CardContent className="flex flex-col gap-4 p-5 sm:p-6 [@media(max-height:660px)]:py-4">
          {managed ? <ManagedAccount onReady={setProviderVerified} /> : <SpeechProviderSettings
            variant="onboarding"
            onOnboardingVerifiedChange={setProviderVerified}
          />}

          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </CardContent>

        <CardFooter
          data-testid="provider-setup-card-footer"
          className="justify-between gap-3 border-t bg-transparent px-6 py-4 [@media(max-height:660px)]:py-3"
        >
          <div>
            <Button type="button" size="sm" className="h-9 px-4" variant="outline" onClick={onBack}>
              <ArrowLeftIcon data-icon="inline-start" />
              Back
            </Button>
          </div>

          {providerVerified ? (
            <Button type="button" size="sm" className="h-9 px-4" onClick={onContinue}>
              Next
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          ) : null}
        </CardFooter>
      </Card>
    </OnboardingShell>
  );
}
