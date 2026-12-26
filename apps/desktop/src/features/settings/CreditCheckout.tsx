import { useCallback, useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AudioLines, ArrowUpRight, CircleCheck, Clock3, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAccount } from "@/features/account/AccountProvider";
import { creditLabel } from "@/features/account/credits";
import { isManagedSessionError } from "@/lib/errors";
import {
  billingCheckout, billingOffer, billingOrder, billingResume, type BillingOffer, type BillingOrder,
} from "@/lib/tauri/cloud";

const statuses = {
  pending: "Waiting for payment confirmation. If you already paid, check the status before trying again.",
  credited: "Test credits added. Check your updated balance above.",
  review: "Payment is under review. Contact support before trying again.",
  failed: "Checkout ended without payment confirmation. No credits were added.",
  refunded: "Payment refunded. Check your updated balance above.",
};

const regions = new Intl.DisplayNames(["en"], { type: "region" });
const policies = { Terms: "terms", Refunds: "refunds", Support: "support" };

export function CreditCheckout() {
  const { busy, expire, run } = useAccount();
  const [offer, setOffer] = useState<BillingOffer | null>(null);
  const [selected, setSelected] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [country, setCountry] = useState("");
  const [order, setOrder] = useState<BillingOrder | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [key, setKey] = useState("");
  const [checkVersion, setCheckVersion] = useState(0);
  const mounted = useRef(false);

  const fail = useCallback((err: unknown, message: string) => {
    if (isManagedSessionError(err)) expire();
    else setError(message);
  }, [expire]);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    setError("");
    void billingOffer().then(value => {
      if (cancelled) return;
      setOffer(value);
      if (value.pendingOrderId) setOrder({ orderId: value.pendingOrderId, status: "pending" });
    }).catch(err => {
      if (!cancelled) fail(err, "Could not load the credit pack.");
    });
    return () => { cancelled = true; mounted.current = false; };
  }, [fail, refresh]);

  const pendingId = !opening && order?.status === "pending" ? order.orderId : null;
  useEffect(() => {
    if (!pendingId) return;
    let cancelled = false;
    let checking = false;
    let timer: number;
    let attempts = 0;
    const check = async () => {
      if (checking) return;
      checking = true;
      window.clearTimeout(timer);
      try {
        const next = await billingOrder(pendingId);
        if (cancelled) return;
        setError("");
        if (next.status !== "pending") {
          setOrder(next);
          return;
        }
      } catch (err) {
        if (cancelled) return;
        fail(err, "Payment status unavailable. Check again after reconnecting.");
      } finally {
        checking = false;
      }
      if (attempts < 5) timer = window.setTimeout(check, 2000 * 2 ** attempts++);
    };
    void check();
    window.addEventListener("focus", check);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", check);
    };
  }, [pendingId, checkVersion, fail]);

  useEffect(() => {
    if (order?.status === "credited" || order?.status === "refunded" || order?.status === "review") void run("refresh");
  }, [order, run]);

  const packs = offer?.packs?.length ? offer.packs : offer ? [offer] : [];
  const chosen = packs.find(pack => pack.packId === selected) ?? packs[0];

  async function checkout() {
    if (!offer?.eligible || !chosen || (!pendingId && (!country || !accepted)) || opening || busy) return;
    setOpening(true);
    setError("");
    try {
      let next: BillingOrder;
      if (pendingId) {
        next = await billingResume(pendingId);
      } else {
        // Preserve the key and pack on an ambiguous first response.
        const requestKey = key || crypto.randomUUID();
        setKey(requestKey);
        next = await billingCheckout(chosen.packId, country, requestKey);
      }
      if (mounted.current) setOrder(next);
    } catch (err) {
      if (mounted.current) fail(err, "Checkout unavailable. Retry the same order or check for a pending payment.");
    } finally {
      if (mounted.current) setOpening(false);
    }
  }

  function reload() {
    setOrder(null);
    setOffer(null);
    setSelected("");
    setAccepted(false);
    setCountry("");
    setKey("");
    setRefresh(value => value + 1);
  }

  const StateIcon = pendingId ? Clock3 : order?.status === "credited" ? CircleCheck : TriangleAlert;
  return (
    <section aria-label="Credit purchase" className="overflow-hidden rounded-xl border bg-background">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#162025] px-5 py-4 text-white">
        <h3 className="flex items-center gap-2 text-base font-semibold"><AudioLines aria-hidden className="size-5 text-[#ffb398]" /> Add credits</h3>
        <span className="rounded-full bg-white/10 px-3 py-1 text-xs text-[#ffd1bf]">Test mode · Dodo Payments</span>
      </div>
      <div className="space-y-4 p-5">
      {order ? (
        <>
          <p role="status" className="flex items-center gap-3 font-medium"><StateIcon aria-hidden className="size-5 shrink-0 text-primary" />{statuses[order.status]}</p>
          <p className="break-all text-xs text-muted-foreground">Order {order.orderId}</p>
          {pendingId && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={opening || !!busy}
                onClick={() => setCheckVersion(value => value + 1)}>Check status</Button>
              {offer?.eligible && <Button size="sm" disabled={opening || !!busy} onClick={checkout}>
                Reopen checkout
              </Button>}
            </div>
          )}
          {order.opened === false && <p role="alert">Could not open checkout. Check the order before retrying.</p>}
          {order.status !== "pending" && order.status !== "review" && <Button variant="outline" size="sm" onClick={reload}>Back to credit packs</Button>}
        </>
      ) : !offer ? (
        error ? <Button variant="outline" size="sm" onClick={reload}>Retry</Button> : <p role="status">Loading credit pack…</p>
      ) : !offer.eligible || !offer.countries.length ? (
        <p>Credit purchases are unavailable for this account.</p>
      ) : (
        <>
          <fieldset disabled={opening || !!key}>
            <legend className="mb-2 font-medium">Choose a credit pack</legend>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,138px),1fr))] gap-2">
              {packs.map(pack => {
                const bonus = Math.round(pack.creditMs / 60_000 / pack.amountMinor * 100 - 100);
                return (
                  <label key={pack.packId} className="cursor-pointer rounded-xl border p-3 has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:ring-2 has-disabled:cursor-default">
                    <span className="flex items-center justify-between gap-1">
                      <span className="text-xl font-semibold">${pack.amountMinor / 100} <small className="text-xs">USD</small></span>
                      <input type="radio" name="credit-pack" className="size-4 accent-primary"
                        checked={chosen?.packId === pack.packId}
                        onChange={() => { setSelected(pack.packId); setAccepted(false); }} />
                    </span>
                    <span className="my-1 block font-medium">{creditLabel(pack.creditMs)}</span>
                    {packs.length > 1 && <span className="text-xs text-muted-foreground">{bonus > 0 ? `+${bonus}% credits` : "Base rate"}</span>}
                  </label>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">1 credit per minute of dictation · One-time purchase, plus applicable tax</p>
          </fieldset>
          <label className="block space-y-1">
            <span className="font-medium">Billing country</span>
            <select className="block h-10 w-full rounded-lg border bg-background px-3 focus-visible:outline-primary" value={country}
              disabled={opening || !!key} onChange={event => setCountry(event.target.value)}>
              <option value="">Choose your billing country</option>
              {offer.countries.map(code => <option key={code} value={code}>{regions.of(code)}</option>)}
            </select>
          </label>
          <p className="text-xs text-muted-foreground">Use test details only. India is not available yet.</p>
          <label className="flex items-start gap-2 text-[13px]">
            <input className="mt-0.5 size-4 accent-primary" type="checkbox" checked={accepted}
              disabled={opening || !!key} onChange={event => setAccepted(event.target.checked)} />
            I agree to the Terms and Refund Policy for this test purchase.
          </label>
          <Button className="h-10 w-full" disabled={!country || !accepted || opening || !!busy} onClick={checkout}>
            {opening ? "Opening…" : key ? "Retry checkout" : "Open test checkout"}<ArrowUpRight aria-hidden />
          </Button>
          {error && <Button variant="ghost" size="sm" onClick={reload}>Check pending orders</Button>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-3 border-t pt-3 text-xs text-muted-foreground">
        <span className="mr-auto flex items-center gap-1"><ShieldCheck className="size-4" aria-hidden /> No automatic renewal</span>
        {Object.entries(policies).map(([label, path]) => (
          <button key={path} className="underline underline-offset-2" type="button"
            onClick={() => void openUrl(`https://vaak.dev/${path}.html`).catch(() => setError("Visit vaak.dev for help."))}>{label}</button>
        ))}
      </div>
      </div>
    </section>
  );
}
