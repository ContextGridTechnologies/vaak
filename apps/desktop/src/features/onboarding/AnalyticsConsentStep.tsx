import { useEffect, useState } from "react";
import { ArrowLeftIcon, CheckIcon, ChartNoAxesColumnIcon } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { getHotkeyBindings } from "@/lib/tauri";
import { ShortcutKeys } from "./components/ShortcutKeys";
import { OnboardingProgressHeader, OnboardingShell } from "./components";

type AnalyticsConsentStepProps = {
  managed: boolean;
  finishing: boolean;
  error: string | null;
  onBack: () => void;
  onChoice: (enabled: boolean) => void;
};

export function AnalyticsConsentStep({
  managed,
  finishing,
  error,
  onBack,
  onChoice,
}: AnalyticsConsentStepProps) {
  const [sharing, setSharing] = useState(false);
  const [shortcut, setShortcut] = useState("");
  useEffect(() => {
    void getHotkeyBindings().then(({ dictation }) => setShortcut(dictation)).catch(() => {});
  }, []);

  return (
    <OnboardingShell
      header={
        <OnboardingProgressHeader
          step={5}
          totalSteps={5}
          managed={managed}
          title="You’re ready to dictate"
          description="After setup, click in any text field and try your first dictation."
        />
      }
      footerHint="You can change this later in Settings."
    >
      <div data-testid="analytics-consent-card" className="overflow-hidden rounded-2xl border bg-card">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 bg-muted/40 p-6">
          <div className="flex items-center gap-2">
            {shortcut ? <ShortcutKeys shortcut={shortcut} /> : <span className="font-semibold">Your shortcut</span>}
          </div>
          <div className="min-w-48 flex-1 space-y-1">
            <h2 className="font-semibold">Hold to speak</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">Release the keys to insert your words at the cursor.</p>
          </div>
        </div>
        <div className="flex items-start gap-4 border-t p-6">
          <ChartNoAxesColumnIcon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
          <div className="flex-1 space-y-2">
            <label className="cursor-pointer font-medium" htmlFor="setup-analytics">Share usage analytics with Vaak?</label>
            <div id="sharing-info" className="mt-2 space-y-1 text-sm leading-relaxed text-muted-foreground">
              <p>Optional. Help us see which features people use and where dictation fails.</p>
              <p>Shared events exclude audio, transcripts and API keys.</p>
            </div>
          </div>
          <Switch id="setup-analytics" aria-describedby="sharing-info" disabled={finishing}
            checked={sharing} onCheckedChange={setSharing} />
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex items-center justify-between gap-3 border-t px-6 py-4">
          <Button type="button" size="sm" variant="outline" disabled={finishing} onClick={onBack}>
            <ArrowLeftIcon data-icon="inline-start" /> Back
          </Button>
          <Button type="button" className="px-5" disabled={finishing} onClick={() => onChoice(sharing)}>
            <CheckIcon aria-hidden /> {finishing ? "Finishing…" : "Finish setup"}
          </Button>
        </div>
      </div>
    </OnboardingShell>
  );
}
