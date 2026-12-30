import { invokeTauri } from "./runtime";
import type { TranscriptResult } from "./providers";

export type CloudAccount = {id:string; email:string; displayName:string | null; status:string};
export type CloudPrice = {id:string; amountMinor:number; currency:string; creditMs:number};
export type CloudWallet = {balanceMs:number; reservedMs:number; availableMs:number; liveEligible?:boolean; batchEligible?:boolean; price:CloudPrice};
export function canDictateLive(account: CloudAccount | null, wallet: CloudWallet | null) {
  // Older pilot servers report only the available balance.
  return account?.status === "active" && wallet !== null && wallet.availableMs >= 1000 &&
    (wallet.liveEligible === undefined || wallet.liveEligible === true);
}
export type CloudUsage = {items:{requestId:string;status:string;durationMs:number | null;chargedMs:number;createdAt:string}[];nextCursor:string | null};
export type CloudCapabilities = {loginEnabled?:boolean;managedEnabled:boolean;paymentsEnabled:boolean;price:CloudPrice;maxDurationMs:number;model:string};
export const cloudCapabilities = (): Promise<CloudCapabilities> => invokeTauri("cloud_capabilities");
export const cloudAccount = (): Promise<CloudAccount | null> => invokeTauri("cloud_account");
export const cloudLogin = (): Promise<CloudAccount> => invokeTauri("cloud_login");
export const cloudLogout = (): Promise<void> => invokeTauri("cloud_logout");
export const cloudWallet = (): Promise<CloudWallet> => invokeTauri("cloud_wallet");
export type BillingPack = {
  packId: string;
  amountMinor: number;
  currency: "USD";
  creditMs: number;
};
export type BillingOffer = BillingPack & {
  eligible: boolean;
  countries: string[];
  packs?: BillingPack[];
  pendingOrderId: string | null;
};
export type BillingOrder = {
  orderId: string;
  status: "pending" | "credited" | "review" | "failed" | "refunded";
  opened?: boolean;
};
export const billingOffer = () => invokeTauri<BillingOffer>("cloud_billing", { action: { type: "offer" } });
export const billingOrder = (orderId: string) =>
  invokeTauri<BillingOrder>("cloud_billing", { action: { type: "order", orderId } });
export const billingResume = (orderId: string) =>
  invokeTauri<BillingOrder>("cloud_billing", { action: { type: "resume", orderId } });
export const billingCheckout = (packId: string, country: string, key: string) =>
  invokeTauri<BillingOrder>("cloud_billing", { action: { type: "checkout", packId, country, key } });
export const cloudUsage = (): Promise<CloudUsage> => invokeTauri("cloud_usage");
export const cloudPoll = (requestId:string): Promise<TranscriptResult> => invokeTauri("cloud_poll",{requestId});

export function createManagedLiveUpload(language?: string) {
  const requestId = crypto.randomUUID();
  const invoke = <T>(input: { action: string; language?: string; bytes?: number[] }) =>
    invokeTauri<T>("cloud_live", { requestId, input });
  let failure: { error: unknown } | undefined;
  const started = invoke<void>({ action: "start", language }).catch((error) => { failure ??= { error }; });
  let queue = started;
  let response: Promise<TranscriptResult> | undefined;
  let cancellation: Promise<void> | undefined;
  let bytes = 0;
  // 100 ms of mono 16 kHz PCM16. Serial IPC per worklet quantum can lag behind capture.
  const frame = new Uint8Array(3200);
  let buffered = 0;
  let frameCount = 0;
  let closed = false;

  function cancel(error: unknown) {
    closed = true;
    failure ??= { error };
    // Cancel must reach native code even when the audio queue is backpressured.
    cancellation ??= started.then(() => invoke<void>({ action: "cancel" })).catch(() => {});
    return cancellation;
  }

  function flushFrame() {
    if (!buffered || failure) return;
    const payload = Array.from(frame.subarray(0, buffered));
    buffered = 0;
    frameCount++;
    queue = queue.then(async () => {
      if (!failure) await invoke({ action: "audio", bytes: payload });
    }).catch(cancel);
  }

  return {
    requestId,
    send(audio: Uint8Array) {
      if (closed || failure) return;
      bytes += audio.length;
      if (bytes > 60_000 * 32) {
        void cancel(new Error("Managed dictation is limited to 60 seconds."));
        return;
      }
      for (let offset = 0; offset < audio.length;) {
        const count = Math.min(frame.length - buffered, audio.length - offset);
        frame.set(audio.subarray(offset, offset + count), buffered);
        buffered += count;
        offset += count;
        if (buffered === frame.length) flushFrame();
      }
    },
    finish() {
      if (response) return response;
      closed = true;
      const finishRequestedAt = new Date().toISOString();
      const requested = performance.now();
      flushFrame();
      response = queue.then(async () => {
        if (failure) throw failure.error;
        const startedAt = new Date().toISOString();
        const start = performance.now();
        const result = await invoke<TranscriptResult>({ action: "finish" });
        return {
          ...result,
          providerEvents: [
            ...(result.providerEvents ?? []),
            {
              providerId: "vaak",
              providerMode: "streaming" as const,
              eventType: "desktop_audio_queue_drain",
              startedAt: finishRequestedAt,
              completedAt: startedAt,
              durationMs: Math.round(start - requested),
              frameCount,
              bytesSent: bytes,
            },
            {
              providerId: "vaak",
              providerMode: "streaming" as const,
              eventType: "desktop_finish_wait",
              startedAt,
              completedAt: new Date().toISOString(),
              durationMs: Math.round(performance.now() - start),
            },
          ],
        };
      });
      return response;
    },
    cancel() {
      return cancel(new Error("Managed recording was cancelled."));
    },
  };
}
