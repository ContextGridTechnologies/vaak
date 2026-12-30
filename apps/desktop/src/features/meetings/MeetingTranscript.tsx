import { useEffect, useRef, useState, type ReactNode } from "react";
import { Channel } from "@tauri-apps/api/core";
import { Check, Cloud, Copy, Download, HardDrive, LoaderCircle, Pause, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useOptionalAccount } from "@/features/account/AccountProvider";
import { creditLabel } from "@/features/account/credits";
import { useSettingsNavigation } from "@/features/settings/SettingsNavigationContext";
import { getDeviceModels, localModelName, type DeviceInventory } from "@/features/settings/speech-provider/speechDisplay";
import { loadOnboardingProviderTestAudio } from "@/features/settings/speech-provider/onboardingProviderVerification";
import { normalizeError } from "@/lib/errors";
import { deviceAudio } from "@/lib/tauri/providers";
import { invokeTauri } from "@/lib/tauri/runtime";
import { duration, FRAME_RATE } from "./recorder";
import { SpeakerTranscript } from "./SpeakerTranscript";

type Range = { startFrame: number; endFrame: number };
type Transcript = Range & {
  model: string;
  accountId: string | null;
  pending: string | null;
  expired?: boolean;
  parts: (Range & { text: string })[];
};
type Step = "local" | "send" | "check" | "resend" | "renew";

function nextFrame(data: Transcript | null, start: number) {
  return data?.parts[data.parts.length - 1]?.endFrame ?? start;
}

// Keys in the player isolate changes of recording and clip. Closing the player
// lets the current section finish but never schedules another paid upload.
export function MeetingTranscript({ id, startFrame, endFrame, play, onSaved, children }: Range & {
  children?: ReactNode;
  id: string;
  onSaved?: () => void;
  play: (start: number, end: number) => void;
}) {
  const account = useOptionalAccount();
  const { openSpeechProvider } = useSettingsNavigation();
  const [saved, setSaved] = useState<Transcript | null>();
  const [inventory, setInventory] = useState<DeviceInventory>();
  const [choice, setChoice] = useState<"local" | "managed">();
  const [base, setBase] = useState(false);
  const [speakerView, setSpeakerView] = useState<boolean>();
  const [stage, setStage] = useState("");
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState("");
  const [localError, setLocalError] = useState("");
  const [copied, setCopied] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [canResend, setCanResend] = useState(false);
  const [retry, setRetry] = useState(0);
  const alive = useRef(false);
  const running = useRef(false);
  const stop = useRef(false);

  useEffect(() => {
    let current = true;
    alive.current = true;
    void invokeTauri<Transcript | null>("meeting_transcript", { id, startFrame, endFrame })
      .then(value => {
        if (!current) return;
        setSaved(value);
        setError("");
      }).catch(e => { if (current) setError(normalizeError(e)); });
    void getDeviceModels().then(data => {
      if (!current) return;
      setInventory(data);
      setLocalError("");
    }).catch(e => { if (current) setLocalError(normalizeError(e)); });
    return () => { current = false; alive.current = false; stop.current = true; };
  }, [id, startFrame, endFrame, retry]);

  const range = { id, startFrame, endFrame };
  const offset = nextFrame(saved ?? null, startFrame);
  const complete = offset === endFrame;
  const locked = !!saved?.pending || !!saved?.parts.length;
  const managed = locked ? saved?.model === "vaak" : choice ? choice === "managed" : !!saved?.expired || !!account?.active;
  const model = locked ? saved!.model : managed ? "vaak" : (!base && inventory?.selected) || "base";
  const item = inventory?.models.find(m => m.id === model);
  const ollama = model.startsWith("ollama/");
  const needsDownload = !!item && !item.ready;
  const changed = locked && !managed && model !== "base" && inventory?.selected !== model;
  const supported = !changed && (ollama || (inventory?.direct && !!item));
  const downloadMb = Math.ceil(((item?.bytes ?? 0) + (item?.runtimeBytes ?? inventory?.runtimeBytes ?? 0)) / 1_000_000);
  const checking = !!saved?.pending && !canResend;
  const user = account?.account;
  const wallet = account?.wallet;
  const wrongAccount = !!saved?.accountId && (locked || saved.expired) && user?.id !== saved.accountId;
  // The backend rounds the last partial second up. Each prior window is an
  // integral number of seconds. This is an estimate, never a ledger entry.
  const costMs = Math.ceil((endFrame - offset) / FRAME_RATE) * 1000;
  const canSend = user?.status === "active" && account?.enabled && !wrongAccount &&
    wallet?.batchEligible === true && wallet.availableMs >= costMs;
  const action: Step = !managed ? "local" : checking ? "check" : saved?.pending ? "resend" : saved?.expired ? "renew" : "send";
  const transcriptText = saved?.parts.map(p => p.text).filter(Boolean).join("\n\n") ?? "";

  function choose(mode: "local" | "managed") {
    setChoice(mode);
    setError("");
    if (mode === "managed") void account?.run("refresh");
  }

  async function start() {
    if (running.current || saved === undefined || complete) return;
    if (managed && !checking && !canSend) return;
    running.current = true;
    stop.current = false;
    setPausing(false);
    setCanResend(false);
    setError("");
    setCopied(false);
    let next = offset;
    try {
      if (!managed && needsDownload) {
        setStage("Downloading " + localModelName(model));
        setPercent(0);
        const events = new Channel<number>();
        events.onmessage = value => { if (alive.current) setPercent(value); };
        await invokeTauri("device_download", { model, events });
        if (stop.current) return;
        const data = await getDeviceModels();
        if (stop.current) return;
        setInventory(data);
        if (!data.models.some(m => m.id === model && m.ready)) throw new Error("Download incomplete. Try again.");
      }
      if (!managed && needsDownload) {
        setStage("Checking " + localModelName(model));
        const audioBytes = await deviceAudio(await loadOnboardingProviderTestAudio());
        if (stop.current) return;
        await invokeTauri("device_test_and_use", { model, audioBytes, testOnly: true });
      }
      // A status check can recover one prior result. Continuing beyond that
      // range needs a fresh user action with an updated credit preview.
      if (stop.current) return;
      setStage(checking ? "Checking status" : "Transcribing");
      while (next < endFrame && !stop.current) {
        const result = await invokeTauri<Transcript | { status: "request_not_found" | "result_expired" }>("meeting_transcribe", {
          ...range, model, offset: next, action: action === "renew" && next !== offset ? "send" : action,
          ...(managed ? { accountId: locked ? saved?.accountId : user?.id } : {}),
        });
        if ("status" in result) {
          if (result.status === "result_expired") {
            const latest = await invokeTauri<Transcript>("meeting_transcript", range);
            if (alive.current) setSaved(latest);
            onSaved?.();
            return;
          }
          if (alive.current && managed) setCanResend(true);
          throw new Error("Request not found. Resending will use the same request ID.");
        }
        const frame = nextFrame(result, startFrame);
        if (result.model !== model || result.startFrame !== startFrame || result.endFrame !== endFrame ||
            frame <= next || frame > endFrame) throw new Error("Unexpected transcript position. Reopen this recording.");
        if (next === startFrame) onSaved?.();
        if (alive.current) setSaved(result);
        next = frame;
        if (action === "check" || action === "resend") break;
      }
    } catch (e) {
      if (alive.current) {
        setError(normalizeError(e));
        // A request ID may have been saved before a network interruption.
        if (managed) {
          try {
            const latest = await invokeTauri<Transcript | null>("meeting_transcript", range);
            if (latest?.pending) onSaved?.();
            if (alive.current) setSaved(latest);
          } catch (readError) {
            if (!alive.current) return;
            setCanResend(false);
            setSaved(undefined);
            setError(normalizeError(readError));
          }
        }
      }
    } finally {
      running.current = false;
      if (managed) {
        window.dispatchEvent(new Event("vaak:managed-usage-changed"));
        if (alive.current && !account?.active) void account?.run("refresh");
      }
      if (alive.current) { setStage(""); setPausing(false); }
    }
  }

  const isDownloading = stage.startsWith("Downloading");
  const cost = creditLabel(costMs);
  const supportsSpeakers = saved !== undefined && inventory?.direct && inventory.speakerBytes !== undefined;
  const withSpeakers = supportsSpeakers && (speakerView ?? (!saved || complete));
  return <article className="space-y-3 rounded-2xl border bg-card p-5 text-sm" aria-label="Meeting transcript">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold">Transcript</h3>
        {!stage && children}
      </div>
      {supportsSpeakers && !stage ? <div role="group" aria-label="Transcript format" className="flex flex-wrap gap-1 rounded-xl bg-muted p-1">
        <Button size="sm" variant={withSpeakers ? "outline" : "ghost"} aria-pressed={withSpeakers} onClick={() => setSpeakerView(true)}>With speakers</Button>
        {locked || saved?.expired ? <Button size="sm" variant={!withSpeakers ? "outline" : "ghost"} aria-pressed={!withSpeakers} onClick={() => setSpeakerView(false)}>
          {complete ? "Original transcript" : "Continue original"}
        </Button> : <>
          <Button size="sm" variant={!withSpeakers && !managed ? "outline" : "ghost"} aria-pressed={!withSpeakers && !managed} onClick={() => { setSpeakerView(false); choose("local"); }}>Plain text</Button>
          <Button size="sm" variant={!withSpeakers && managed ? "outline" : "ghost"} aria-pressed={!withSpeakers && managed} onClick={() => { setSpeakerView(false); choose("managed"); }}><Cloud /> Vaak credits</Button>
        </>}
      </div> : complete ? <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Check className="size-4 text-success" /> Saved on this device
      </span> : saved !== undefined && !locked && !stage && <div role="group" aria-label="Transcription method" className="flex flex-wrap gap-1 rounded-xl bg-muted p-1">
        <Button size="sm" variant={managed ? "ghost" : "outline"} aria-pressed={!managed} onClick={() => choose("local")}><HardDrive /> On this computer</Button>
        <Button size="sm" variant={managed ? "outline" : "ghost"} aria-pressed={managed} onClick={() => choose("managed")}><Cloud /> Vaak credits</Button>
      </div>}
    </div>
    {withSpeakers && inventory ? <SpeakerTranscript {...range} inventory={inventory} play={play} onSaved={onSaved} setInventory={setInventory} /> : <>
    {saved === undefined && (error
      ? <Button variant="outline" size="sm" onClick={() => setRetry(n => n + 1)}>Reload transcript</Button>
      : <p role="status">Opening transcript…</p>)}
    {saved !== undefined && !complete && !stage && (managed ? <div className="space-y-2">
      {checking ? <p>Check the previous request without sending audio again.</p> : <>
        {saved?.expired && <p role="alert" className="font-medium">You paid for this section. Its text expired before it was saved. Sending it again will use more credits.</p>}
        <p className="font-medium">Estimated {cost} {offset > startFrame && "for the remaining audio"}
          {wallet && <span className="font-normal text-muted-foreground"> · {creditLabel(wallet.availableMs)} available</span>}
        </p>
        <p className="text-muted-foreground">Managed Vaak receives the selected audio. 1 credit per minute, rounded up to the next second.</p>
      </>}
      {account?.busy ? <p role="status">Checking your account…</p>
        : account && !account.capabilities && (locked || saved?.expired) ? <p>Refresh your account to continue this transcript.</p>
        : !account || !account.enabled && !checking ? <p>{locked ? "Managed transcription is unavailable. Refresh your account to try again." : "Managed transcription is unavailable. You can transcribe on this computer."}</p>
        : !user ? account.loginEnabled ? <Button variant="outline" onClick={() => void account.run("login")}>Sign in to Vaak</Button>
          : <p>Sign-in is unavailable on this server.</p>
        : wrongAccount ? <p>Sign in with the account that started this transcript.</p>
        : <>
          {!checking && !canSend && <p className="text-muted-foreground">{!wallet?.batchEligible || user.status !== "active"
            ? "Saved audio transcription is unavailable for this account or server."
            : locked ? "Not enough credits to finish this transcript." : "Not enough credits. Choose a shorter clip or transcribe on this computer."}</p>}
          <Button disabled={!checking && !canSend} onClick={start}>
            {checking ? "Check status" : saved?.pending ? "Resend this section" : saved?.expired ? "Send again · " + cost : (locked ? "Resume · " : "") + "Send & transcribe"}
          </Button>
        </>}
      {account?.error && <p role="alert" className="text-destructive">{account.error}</p>}
      {account && !account.busy && (!account.enabled || !user || !wallet || !canSend || account.error) &&
        <Button variant="ghost" size="sm" onClick={() => void account.run("refresh")}>Refresh account</Button>}
    </div> : localError ? <div><p role="alert">{localError}</p><Button variant="outline" onClick={() => setRetry(n => n + 1)}>Retry</Button></div>
      : !inventory ? <p role="status">Checking local models…</p> : <div className="space-y-3">
        <p><span className="font-medium">{localModelName(model)}</span> · No credits
          <span className="block text-muted-foreground">{changed ? "Select the original model in Speech settings to resume." :
            !supported ? "Choose a compatible audio model in Speech settings." :
            ollama ? "Uses Ollama on this computer." :
            needsDownload ? "Download once to transcribe offline. Your dictation settings stay the same." :
            "Audio stays on this computer."}</span>
        </p>
        <div className="flex flex-wrap gap-2">
          {supported && <Button onClick={start}>
            {needsDownload && <Download />}{needsDownload ? "Download & transcribe · " + downloadMb + " MB" :
              locked ? "Resume transcription" : "Transcribe locally"}
          </Button>}
          {!locked && model !== "base" && inventory.direct &&
            <Button variant="outline" onClick={() => { setBase(true); setError(""); }}>Use Whisper Base</Button>}
          {!locked && base && inventory.selected && inventory.selected !== "base" &&
            <Button variant="outline" onClick={() => { setBase(false); setError(""); }}>Use {localModelName(inventory.selected)}</Button>}
          {openSpeechProvider && <Button variant="ghost" onClick={openSpeechProvider}>Speech settings</Button>}
        </div>
      </div>)}
    {stage && <div className="flex flex-wrap items-center gap-2" role="status">
      <LoaderCircle className="size-4 animate-spin" /> {pausing ? "Pausing after this section…" : stage}
      {isDownloading && <><progress className="max-w-32" aria-label="Download progress" value={percent} max={100} />{percent}%
        <Button variant="outline" size="sm" onClick={() => void invokeTauri("device_pause").catch(e => setError(normalizeError(e)))}>
          <Pause /> Pause download
        </Button>
      </>}
      {stage === "Transcribing" && <Button variant="outline" size="sm" disabled={pausing}
        onClick={() => { stop.current = true; setPausing(true); }}><Pause /> Pause after section</Button>}
    </div>}
    {(!complete && (stage === "Transcribing" || offset > startFrame)) && <div className="space-y-1 text-xs text-muted-foreground">
      <progress aria-label="Transcription progress" className="block w-full accent-primary" value={offset - startFrame} max={endFrame - startFrame} />
      {duration(offset - startFrame)} / {duration(endFrame - startFrame)} · {stage ? "Leaving pauses after this section." : "Progress saved."}
    </div>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {saved && saved.parts.length > 0 && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{managed ? "Managed Vaak" : localModelName(model)} · Section start times</span>
        {transcriptText && <Button variant="ghost" size="sm" onClick={async () => {
          try { await navigator.clipboard.writeText(transcriptText); setCopied(true); }
          catch { setError("Copy failed. Select the text and copy it manually."); }
        }}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy text"}</Button>}
      </div>
      <div className="max-h-96 space-y-3 overflow-y-auto" aria-label="Transcript sections">
        {saved.parts.map(part => <div key={part.startFrame} className="flex flex-wrap items-start gap-x-3 gap-y-1">
          <Button size="sm" variant="secondary" className="text-xs tabular-nums" onClick={() => play(part.startFrame, part.endFrame)}>
            <Play />{duration(part.startFrame)}
          </Button>
          <p className="min-w-40 flex-1 whitespace-pre-wrap py-1 leading-relaxed wrap-anywhere">{part.text || "No speech detected."}</p>
        </div>)}
      </div>
    </>}
    </>}
  </article>;
}
