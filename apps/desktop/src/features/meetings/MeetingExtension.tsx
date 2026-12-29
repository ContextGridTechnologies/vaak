import { useEffect, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Puzzle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { recorder } from "./recorder";

export function MeetingExtension({ browser, disabled }: { browser: string; disabled: boolean }) {
  const [folder, setFolder] = useState<string | null>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let closed = false;
    void recorder.extension("status").then(path => {
      if (!closed) setFolder(path);
    }).catch(() => { if (!closed) setFolder(null); });
    return () => { closed = true; };
  }, []);

  async function configure(action: "prepare" | "disconnect") {
    setError("");
    setWorking(true);
    try {
      setFolder(await recorder.extension(action));
      setExpanded(action === "prepare");
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  }

  return (
    <section aria-label="One-click recording" className="space-y-3 rounded-xl border bg-muted/20 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Puzzle aria-hidden="true" className="size-5 shrink-0 text-primary" />
        <div className="min-w-48 flex-1">
          <h2 className="font-semibold">Record from your Meet tab</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {folder ? "Once installed, click Vaak in the browser toolbar to start. Click again to stop." :
              "One-time setup for Chrome or Edge. Skip the Share picker and extra tab."}
          </p>
        </div>
        {folder ? <Button size="sm" variant="outline" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>Setup instructions</Button> :
          <Button size="sm" disabled={disabled || working || folder === undefined}
            onClick={() => void configure("prepare")}>Set up one-click</Button>}
      </div>
      <p className="text-[13px] text-muted-foreground">
        A click confirms permission for this call and records this tab plus your selected Vaak mic.
        {" "}Meet and Vaak have separate mute controls.
      </p>
      {folder && expanded && <div className="space-y-2 border-t pt-3 text-[13px]">
        <p className="font-medium">Local preview · Install once in each browser profile</p>
        <ol className="list-decimal space-y-1.5 pl-5">
          <li>Open <code>{browser === "Edge" ? "edge" : "chrome"}://extensions</code> in {browser}.</li>
          <li>Enable Developer mode and choose <strong>Load unpacked</strong>. Select the folder below.</li>
          <li>Pin Vaak Meetings. Join a Meet call and click the Vaak icon. Wait for REC.</li>
        </ol>
        <p className="select-text break-all rounded-md bg-background p-2 font-mono text-xs">{folder}</p>
        <p className="text-muted-foreground">Keep this folder private. It pairs this browser with Vaak on this PC. Disconnect to revoke access.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => void revealItemInDir(folder).catch(e => setError(String(e)))}>Show folder</Button>
          <Button size="sm" variant="ghost" disabled={disabled || working}
            onClick={() => void configure("disconnect")}>Disconnect</Button>
        </div>
      </div>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  );
}
