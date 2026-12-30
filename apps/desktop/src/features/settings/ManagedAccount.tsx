import { useEffect, useState } from "react";
import {
  ArrowUpRightIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, CoinsIcon, KeyRoundIcon,
  LoaderCircleIcon, LogOutIcon, RefreshCwIcon, WalletIcon,
} from "lucide-react";
import { VoiceRibbon } from "@/components/app/VoiceRibbon";
import { Button } from "@/components/ui/button";
import { appEnvironment } from "@/config/app-env";
import {
  AccountAvatar, AccountProvider, useAccount,
} from "@/features/account/AccountProvider";
import { creditAmount, creditLabel } from "@/features/account/credits";
import { isManagedSessionError, normalizeError } from "@/lib/errors";
import { cloudUsage, type CloudUsage } from "@/lib/tauri/cloud";
import { cn } from "@/lib/utils";
import { CreditCheckout } from "./CreditCheckout";
import { useSettingsNavigation } from "./SettingsNavigationContext";

type SetupProps = { onReady?: (ready: boolean) => void };

export function ManagedAccount({ onReady }: SetupProps) {
  return (
    <AccountProvider>
      <Setup onReady={onReady} />
    </AccountProvider>
  );
}

function Setup({ onReady }: SetupProps) {
  const { active, busy, capabilities, error } = useAccount();
  const [expanded, setExpanded] = useState(Boolean(onReady));
  if (!expanded && !active && !busy && !capabilities && !error) {
    if (!appEnvironment.cloudBaseUrl) return null;
    return <Button variant="outline" onClick={() => setExpanded(true)}>Set up Managed Vaak</Button>;
  }
  return <AccountDetails onReady={onReady} />;
}

export function AccountDetails({ onReady, onSelected }: SetupProps & { onSelected?: () => void }) {
  const { account, wallet, busy, active, ready, error, loginEnabled, canClearSession, enabled, capabilities, run } = useAccount();
  const { openSpeechProvider } = useSettingsNavigation();
  const [opened, setOpened] = useState(false);
  const [showCheckout, setShowCheckout] = useState(false);
  useEffect(() => {
    void run("refresh");
    setOpened(true);
  }, [run]);
  useEffect(() => {
    onReady?.(active && ready && !busy && !error);
  }, [active, busy, error, onReady, ready]);

  if (!opened || (!account && (busy === "refresh" || busy === "logout"))) return (
    <p role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
      <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" /> Connecting to Managed Vaak…
    </p>
  );
  const testingPayments = import.meta.env.DEV && enabled && capabilities?.paymentsEnabled === true;
  const canAddCredits = testingPayments && account?.status === "active";
  const price = wallet?.price ?? capabilities?.price;

  return (
    <>
      <section className={cn("flex flex-col gap-4 text-sm", !onReady && account && "rounded-xl border bg-card p-5")}>
        {!enabled && (
          <p role="status" className="text-muted-foreground">
            {loginEnabled
              ? "Sign-in is available. Managed transcription is not enabled yet."
              : "Managed Vaak is unavailable. Check your connection or choose local setup."}
          </p>
        )}
        {account ? (
          <>
            <div className="flex items-center gap-3">
              <AccountAvatar user={account} />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-base font-semibold">{account.displayName || account.email}</h2>
                {account.displayName && <p className="truncate text-muted-foreground">{account.email}</p>}
              </div>
              <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void run("logout")}>
                <LogOutIcon aria-hidden="true" /> Sign out
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-4">
              <div>
                <h3 className="flex items-center gap-1.5 font-medium text-muted-foreground">
                  <CoinsIcon className="size-4 text-primary" aria-hidden="true" /> Available credits
                </h3>
                <div className="mt-1 flex flex-wrap items-baseline gap-2 tabular-nums">
                  <span className="text-3xl font-semibold tracking-tight">
                    {wallet ? creditAmount(wallet.availableMs) : "—"}
                  </span>
                  {wallet && wallet.reservedMs > 0 && (
                    <span className="ml-2 text-xs text-muted-foreground">{creditLabel(wallet.reservedMs)} reserved</span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={!!busy} onClick={() => void run("refresh")}>
                  <RefreshCwIcon className={busy === "refresh" ? "animate-spin" : undefined} aria-hidden="true" />
                  Refresh balance
                </Button>
                {onSelected && canAddCredits && (
                  <Button variant="outline" size="sm" aria-expanded={showCheckout}
                    onClick={() => setShowCheckout(current => !current)}>
                    <WalletIcon aria-hidden /> Add credits
                  </Button>
                )}
                <Button size="sm" variant={active ? "secondary" : "default"}
                  className={active ? "disabled:opacity-100" : undefined}
                  disabled={!!busy || !ready || active} onClick={async () => {
                    if (await run("select")) onSelected?.();
                  }}>
                  {active && <CheckIcon aria-hidden="true" />}
                  {active ? "Using Vaak credits" : "Use Vaak credits"}
                </Button>
              </div>
            </div>
            {account.status !== "active" ? (
              <p role="status">Your account is inactive. Managed dictation is unavailable.</p>
            ) : enabled && wallet && !ready && (
              <p role="status">{wallet.availableMs < 1000 ? "You need credits to use Managed Vaak." : "Managed dictation is unavailable for this account."}</p>
            )}
            {canAddCredits && (!onSelected || showCheckout) && <CreditCheckout key={account.id} />}
            <p className="text-xs text-muted-foreground">
              {onSelected ? "Vaak transcribes your audio in the cloud for 1 credit per minute."
                : "Managed Vaak sends your audio to Vaak for transcription."}
            </p>
          </>
        ) : (
          <div className={cn("relative isolate flex flex-col items-start gap-5 overflow-hidden",
            !onReady && "rounded-2xl bg-[#FFF3EE] p-8 dark:bg-[#30221F]")}>
            {!onReady && <VoiceRibbon />}
            <div className={cn("space-y-2", !onReady && "w-[65%]")}>
              <h2 className="text-[22px] font-semibold tracking-tight">
                {loginEnabled ? (onReady ? "Managed dictation" : "Sign in to Managed Vaak") : "Managed Vaak"}
              </h2>
              <p className="max-w-prose text-[14px] leading-relaxed text-foreground/75">
                {onReady ? (
                  "Vaak transcribes your audio using prepaid credits. Sign in to see your balance."
                ) : (
                  <>
                    {loginEnabled && "Check your credits and recent usage. "}
                    Managed dictation sends your audio to Vaak for transcription.
                  </>
                )}
              </p>
            </div>
            {loginEnabled ? (
              <div className={cn("space-y-2", !onReady && "max-w-[65%]")}>
                <Button className="h-11 rounded-lg px-5 text-[14px]" disabled={!!busy} onClick={() => void run("login")}>
                  {busy === "login" ? (
                    <><LoaderCircleIcon className="motion-safe:animate-spin" aria-hidden /> Waiting for Google…</>
                  ) : (
                    <>Sign in with Google <ArrowUpRightIcon aria-hidden /></>
                  )}
                </Button>
                {busy === "login" ? (
                  <p role="status" className="text-[13px] text-foreground/80">
                    Finish signing in with Google in your browser. Vaak will update automatically.
                  </p>
                ) : (
                  <p className="text-[13px] text-muted-foreground">Opens your default browser.</p>
                )}
              </div>
            ) : (
              <Button variant="outline" size="sm" disabled={!!busy} onClick={() => void run("logout")}>
                Sign out on this device
              </Button>
            )}
          </div>
        )}
        {!account && loginEnabled && canClearSession && (
          <Button variant="outline" size="sm" disabled={!!busy} onClick={() => void run("logout")}>
            Sign out on this device
          </Button>
        )}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!account && !loginEnabled && (
          <Button className="self-start" size="sm" variant="outline" disabled={!!busy} onClick={() => void run("refresh")}>
            Try again
          </Button>
        )}
        {!account && !onReady && !onSelected && openSpeechProvider && (
          <Button
            variant="ghost"
            disabled={!!busy}
            onClick={openSpeechProvider}
            className="h-auto w-full justify-start gap-3 rounded-xl border-border bg-card px-4 py-4 text-left whitespace-normal"
          >
            <KeyRoundIcon className="size-5 text-muted-foreground" aria-hidden />
            <span className="flex-1">
              <span className="block text-[14px] font-medium">Use a local model or your own API key</span>
              <span className="block text-[13px] font-normal text-muted-foreground">Open Speech provider to set up dictation without signing in.</span>
            </span>
            <ChevronRightIcon aria-hidden className="text-muted-foreground" />
          </Button>
        )}
        <details className={cn("group/billing text-[13px] text-muted-foreground",
          account || onReady ? "border-t pt-3" : "rounded-xl border bg-card px-4 py-4")}>
          <summary className="flex cursor-pointer list-none items-center gap-3 font-medium text-foreground">
            {!account && !onReady && <WalletIcon className="size-5 text-muted-foreground" aria-hidden />}
            Credits and billing
            <ChevronDownIcon className="ml-auto size-4 text-muted-foreground group-open/billing:rotate-180" aria-hidden />
          </summary>
          <p className="mt-2 max-w-prose leading-relaxed">
            {price && price.currency === "USD" && `From $${price.amountMinor / 100} for ${creditLabel(price.creditMs)}. `}
            Managed dictation uses 1 credit per minute. Each recording rounds up to the next whole second.
            Other features may use credits at different rates.
            Signing in does not add credits. {testingPayments ? "Only test payments are enabled." : "Payments are not enabled yet."}
          </p>
        </details>
      </section>
      {!onReady && account && wallet && !busy && <UsageTable />}
    </>
  );
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const statusLabels: Record<string, string> = { succeeded: "Completed", processing: "Processing", failed: "Failed", expired: "Expired" };

function UsageTable() {
  const { expire, wallet } = useAccount();
  const [usage, setUsage] = useState<CloudUsage | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    void cloudUsage().then(result => {
      if (cancelled) return;
      setUsage(result);
      setError("");
    }).catch(err => {
      if (cancelled) return;
      if (isManagedSessionError(err)) expire();
      else setError(normalizeError(err));
    });
    return () => { cancelled = true; };
  }, [expire, wallet]);

  return (
    <section className="mt-2 space-y-3">
      <h2 className="text-lg font-semibold tracking-tight">Recent usage</h2>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p>
        : !usage ? <p role="status" className="text-sm text-muted-foreground">Loading usage…</p>
        : !usage.items.length ? <p className="text-sm text-muted-foreground">No managed transcriptions yet.</p>
        : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full text-left text-sm" aria-label="Recent usage">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr className="[&>th]:px-4 [&>th]:py-2.5 [&>th]:font-medium">
                  <th scope="col">Date and time</th>
                  <th scope="col">Feature</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="text-right">Credits used</th>
                </tr>
              </thead>
              <tbody>
                {usage.items.map(item => (
                  <tr key={item.requestId} className="border-t [&>td]:px-4 [&>td]:py-3">
                    <td><time dateTime={item.createdAt}>{dateFormat.format(new Date(item.createdAt))}</time></td>
                    <td>Dictation</td>
                    <td>
                      <span className={cn("mr-2 inline-block size-1.5 rounded-full bg-muted-foreground",
                        item.status === "succeeded" && "bg-success", item.status === "failed" && "bg-destructive")} />
                      {statusLabels[item.status] ?? item.status}
                    </td>
                    <td className="text-right font-medium tabular-nums">{creditAmount(item.chargedMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}
