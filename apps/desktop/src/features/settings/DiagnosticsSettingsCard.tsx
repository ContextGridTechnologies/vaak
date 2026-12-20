import { useState } from "react";
import { FolderOpenIcon, ShieldAlertIcon } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import { PermissionCallout } from "@/components/app";
import { Button } from "@/components/ui/button";
import { normalizeError } from "@/lib/errors";
import {
  getDiagnosticsLocations,
  isTauriRuntime,
  type DiagnosticsLocations,
} from "@/lib/tauri";

export function DiagnosticsSettingsCard() {
  const [locations, setLocations] = useState<DiagnosticsLocations | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleOpenLogs() {
    if (!isTauriRuntime()) {
      return;
    }

    setIsOpening(true);
    setError(null);
    try {
      const nextLocations = await getDiagnosticsLocations();
      setLocations(nextLocations);
      await revealItemInDir(nextLocations.logDir);
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setIsOpening(false);
    }
  }

  return (
    <section aria-labelledby="system-diagnostics">
      <h3 id="system-diagnostics" className="mb-2 font-semibold">Diagnostics</h3>
      <div className="divide-y divide-border rounded-xl border border-border bg-card px-4">
        <div data-testid="diagnostics-local-logs-row" className="flex items-center justify-between gap-4 py-3.5">
          <div>
            <p className="text-[14px] font-medium">Local logs are not sent automatically</p>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              Review local logs and support files before sharing them.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!isTauriRuntime() || isOpening}
            onClick={() => void handleOpenLogs()}
          >
            <FolderOpenIcon data-icon="inline-start" />
            {isOpening ? "Opening…" : "Open logs"}
          </Button>
        </div>

        <div
          data-testid="diagnostics-sensitive-context-row"
          className="flex items-start gap-2 py-3 text-[13px] text-muted-foreground"
        >
          <ShieldAlertIcon
            data-icon="inline-start"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <p>
            Logs may include device details, app activity and error messages.
            Only attach the relevant logs to a GitHub issue or support thread.
          </p>
        </div>
      </div>

      {locations ? (
        <p className="break-all rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          Log folder: {locations.logDir}
        </p>
      ) : null}

      {error ? (
        <PermissionCallout tone="warning" title="Could not open logs">
          {error}
        </PermissionCallout>
      ) : null}
    </section>
  );
}
