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
          title={managed ? "Sign in to Vaak" : "Connect a speech provider"}
          description={
            managed
              ? "Connect your Google account to use Managed Vaak."
              : "Vaak sends audio only to the provider you choose."
          }
        />
      }
      footerHint={
        managed
          ? "Local setup remains available without an account."
          : "Provider keys stay on this device."
      }
      contentClassName="max-w-[48rem]"
    >
      <Card
        data-testid="provider-setup-card"
        className="mx-auto w-full rounded-lg border border-border/80 bg-card py-0 shadow-sm"
      >
        <CardContent className="flex flex-col gap-4 p-5 sm:p-6">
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
          className="justify-between gap-3 rounded-b-lg border-t border-border/70 bg-muted/35 p-4 sm:px-5"
        >
          <div>
            <Button type="button" size="sm" variant="outline" onClick={onBack}>
              <ArrowLeftIcon data-icon="inline-start" />
              Back
            </Button>
          </div>

          {providerVerified ? (
            <Button type="button" size="sm" onClick={onContinue}>
              Next
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          ) : null}
        </CardFooter>
      </Card>
    </OnboardingShell>
  );
}
