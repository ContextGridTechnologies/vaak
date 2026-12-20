import appIconUrl from "../../../src-tauri/icons/32x32.png?url";
import { LoaderCircleIcon } from "lucide-react";
import { OnboardingShell } from "./components/OnboardingShell";

export function OnboardingLoadingScreen() {
  return (
    <OnboardingShell header={null} contentClassName="items-center justify-center">
      <div className="flex items-center gap-3">
        <img src={appIconUrl} className="size-10 rounded-xl shadow-sm" alt="" />
        <span className="text-3xl font-semibold tracking-tight">Vaak</span>
      </div>
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircleIcon className="size-5 text-primary motion-safe:animate-spin" aria-hidden />
        Opening Vaak…
      </p>
    </OnboardingShell>
  );
}
