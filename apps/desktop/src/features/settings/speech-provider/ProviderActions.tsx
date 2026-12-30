import { CheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export type ProviderAction = "active" | "update" | "switch" | "setup";

type ProviderActionsProps = {
  name: string;
  action?: ProviderAction;
  disabled: boolean;
  busy: boolean;
  isSaving: boolean;
  isTesting: boolean;
  onTest?: () => void;
};

export function ProviderActions({
  name, action = "setup", disabled, busy, isSaving, isTesting, onTest,
}: ProviderActionsProps) {
  const labels = {
    active: "In use",
    update: "Save changes",
    switch: `Use ${name}`,
    setup: `Save and use ${name}`,
  };
  const active = action === "active";
  return (
    <div className="flex flex-wrap gap-2 md:pl-[9.5rem]">
      <Button type="submit" variant={active ? "secondary" : "default"}
        disabled={disabled || active} className={active ? "disabled:opacity-100" : undefined}>
        {active && <CheckIcon aria-hidden className="text-success" />}
        {isSaving ? "Saving..." : labels[action]}
      </Button>
      {onTest && (
        <Button type="button" variant="outline" disabled={busy} onClick={onTest}>
          {isTesting ? "Testing..." : "Test provider"}
        </Button>
      )}
    </div>
  );
}
