import { appEnvironment } from "@/config/app-env";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isManagedSessionError, normalizeError } from "@/lib/errors";
import { cloudAccount, cloudCapabilities, cloudLogin, cloudLogout, cloudUsage, cloudWallet, type CloudAccount, type CloudUsage, type CloudWallet } from "@/lib/tauri/cloud";
import { getSelectedSpeechProvider, saveSelectedSpeechProvider } from "@/lib/tauri/providers";

export function ManagedAccount({onReady}:{onReady?:(ready:boolean)=>void}) {
  const [expanded,setExpanded] = useState(Boolean(onReady));
  const [checking, setChecking] = useState(true);
  const [enabled,setEnabled] = useState(false);
  const [loginEnabled,setLoginEnabled] = useState(false);
  const [account,setAccount] = useState<CloudAccount | null>(null);
  const [wallet,setWallet] = useState<CloudWallet | null>(null);
  const [usage,setUsage] = useState<CloudUsage | null>(null);
  const [busy,setBusy] = useState(false);
  const [active,setActive] = useState(false);
  const [error,setError] = useState("");
  const showError = useCallback((err: unknown) => {
    if (isManagedSessionError(err)) {
      setAccount(null);
      setWallet(null);
      setUsage(null);
    }
    onReady?.(false);
    setError(normalizeError(err));
  }, [onReady]);
  const load = useCallback(async () => {
    const capabilities = await cloudCapabilities();
    setEnabled(capabilities.managedEnabled);
    const canLogin = capabilities.loginEnabled ?? capabilities.managedEnabled;
    setLoginEnabled(canLogin);
    if (!canLogin && !capabilities.managedEnabled) { setAccount(null);setWallet(null);setUsage(null);onReady?.(false); return; }
    const current = await cloudAccount();
    setAccount(current);
    if (current) {
      const [balance,recent,selected] = await Promise.all([cloudWallet(),cloudUsage(),getSelectedSpeechProvider()]);
      setWallet(balance); setUsage(recent); setActive(selected === "vaak");
      onReady?.(capabilities.managedEnabled && selected === "vaak" && balance.availableMs > 0 && current.status === "active");
    } else {setWallet(null);setUsage(null);onReady?.(false);}
  },[onReady]);
  useEffect(() => {
    // Reading the local selection is safe in BYOK mode; service calls require managed intent.
    void getSelectedSpeechProvider().then(selected => {
      setActive(selected === "vaak");
      if (selected === "vaak") setExpanded(true);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!expanded) return;
    let mounted = true;
    void load().catch(e => {
      if (mounted) showError(e);
    }).finally(() => {
      if (mounted) setChecking(false);
    });
    return () => { mounted = false; };
  }, [load, expanded, showError]);
  async function run(action:()=>Promise<unknown>) {
    setBusy(true);setError("");
    try {await action();await load();} catch(e) {showError(e);} finally {setBusy(false);}
  }
  if (!expanded && !active && !onReady && !appEnvironment.cloudBaseUrl) return null;
  if (!expanded) return <Card className="mb-4">
    <CardHeader><CardTitle>Managed Vaak</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">Optional account and paid transcription through Vaak. Local setup keeps using your own provider.</p>
      <Button variant="outline" onClick={() => setExpanded(true)}>Set up Managed Vaak</Button>
    </CardContent>
  </Card>;
  return <Card className="mb-4">
    <CardHeader><CardTitle>Managed Vaak</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">Optional Google sign-in. Your audio is sent to Vaak for transcription. Local setup remains available without an account.</p>
      {checking ? <p role="status">Connecting to Managed Vaak…</p> : <>
      {!enabled && <p role="status">{loginEnabled ? "Sign-in is available. Managed transcription is not enabled yet." : "Managed Vaak is unavailable. Check your connection or choose local setup."}</p>}
      {account ? <>
        <p>{account.displayName || account.email} · {account.email}</p>
        {wallet && <p>{(wallet.availableMs / 60000).toFixed(1)} minutes available · {(wallet.reservedMs / 60000).toFixed(1)} reserved</p>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !enabled || !wallet || wallet.availableMs <= 0 || account.status !== "active"} onClick={() => void run(async () => {await saveSelectedSpeechProvider("vaak");})}>{active ? "Managed Vaak selected" : "Use Managed Vaak"}</Button>
          <Button variant="outline" disabled={busy} onClick={() => void run(async () => {try {await cloudLogout();} finally {setAccount(null);setWallet(null);setUsage(null);setActive(false);onReady?.(false);}})}>Sign out</Button>
          <Button variant="outline" disabled={busy} onClick={() => void run(async () => {})}>Refresh balance</Button>
        </div>
        {usage && <div><h3 className="text-sm font-medium">Recent usage</h3>{usage.items.length ? <ul className="text-sm text-muted-foreground">{usage.items.map(item => <li key={item.requestId}>{new Date(item.createdAt).toLocaleString()} · {item.status} · {(item.chargedMs/60000).toFixed(2)} minutes charged</li>)}</ul> : <p className="text-sm text-muted-foreground">No managed transcriptions yet.</p>}</div>}
      </> : loginEnabled && <Button disabled={busy} onClick={() => void run(cloudLogin)}>{busy ? "Waiting for Google sign-in…" : "Sign in with Google"}</Button>}
      {!enabled && !account && <Button variant="outline" disabled={busy} onClick={() => void run(async () => {setAccount(null);setWallet(null);setUsage(null);setActive(false);onReady?.(false);await cloudLogout();})}>Sign out on this device</Button>}
      <div className="space-y-2"><Button variant="outline" disabled>Recharge unavailable</Button><p className="text-sm text-muted-foreground">$5 for 500 minutes ($1 per 100 minutes). Submitted processed audio is billed in whole seconds, rounded up for each recording. Payments are not enabled yet. Sign-in does not add credits; managed dictation requires an available balance.</p></div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </>}
    </CardContent>
  </Card>;
}
