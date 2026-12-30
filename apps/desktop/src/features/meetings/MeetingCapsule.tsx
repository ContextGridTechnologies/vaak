import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Clock3Icon, Loader2Icon, Mic, MicOff, Pause, Play, SquareIcon, VideoIcon } from "lucide-react";
import { invoke as invokeTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { Button } from "@/components/ui/button";
import { releaseMeetingMic, reserveMeetingMic } from "@/hooks/voiceMicrophone";
import { isTauriRuntime } from "@/lib/tauri/runtime";
import { openMainWindow, setVoiceCapsuleSizeMode } from "@/lib/tauri";
import { FloatingVoiceWindow } from "@/features/floating/FloatingVoiceWindow";

import { duration, type Action, type DetectedCall, type Status } from "./recorder";

type CapsuleStatus = Pick<Status, "phase" | "id" | "frames" | "systemAudio"> & { call: DetectedCall | null; quiet: boolean; quietMic?: boolean };
type Offer = { id: string; nextAt: number; attempted?: boolean };

// Only fixed event names, elapsed time and visibility. No call data or IPC error bodies.
function promptEvent(checkpoint: string, elapsed = 0) {
  void invokeTauri("record_startup_checkpoint", {
    windowLabel: "voice-capsule", checkpoint: "meeting_prompt_" + checkpoint,
    detail: "at_ms=" + Date.now() + " elapsed_ms=" + Math.max(0, Math.round(elapsed)) + " visibility=" + document.visibilityState,
  }).catch(() => {});
}

export function MeetingCapsule() {
  const canYield = useRef(false);
  // Suppression survives a switch. Only the fresh call.id may open setup.
  const offers = useRef<Offer[]>([]);
  const verified = useRef<string | undefined>(undefined);
  const [status, setStatus] = useState<CapsuleStatus>();
  const [view, setView] = useState<"checking" | "voice" | "meeting">(
    isTauriRuntime() ? "checking" : "voice",
  );
  const [request, setRequest] = useState<string>();

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let closed = false;
    let generation = 0;
    let timer: number;
    let currentOffer: Offer | undefined;
    let pendingOffer: Offer | undefined;
    let pollFailed = false;
    async function poll() {
      const started = generation;
      const checkedAt = Date.now();
      let delay = 750;
      try {
        const next = await invokeTauri<CapsuleStatus>("meeting_capsule_status", { discover: canYield.current });
        if (closed || generation !== started) return;
        if (pollFailed) promptEvent("poll_recovered", Date.now() - checkedAt);
        pollFailed = false;
        // Count scan time toward the normal polling interval. Two joined
        // readings still have to clear the native 600 ms stability check.
        delay = Math.max(610, delay - (Date.now() - checkedAt));
        currentOffer = undefined;
        verified.current = undefined;
        if (next.call && !next.call.micOnly && next.phase === "idle" && !next.id) {
          const id = next.call.offerId ?? next.call.id;
          const offer = offers.current.find(item => item.id === id) ?? { id, nextAt: 0 };
          offers.current = [offer, ...offers.current.filter(item => item !== offer)].slice(0, 16);
          currentOffer = offer;
          if (next.call.autoRecord && !offer.attempted && checkedAt >= offer.nextAt) verified.current = next.call.id;
          const visible = offer.attempted ? { ...next, call: { ...next.call, autoRecord: false } } : next;
          if (checkedAt < offer.nextAt) setStatus(undefined);
          else setStatus(current => current?.call?.id === visible.call?.id &&
            current?.call?.autoRecord === visible.call?.autoRecord && current?.call?.toolbarSetup === visible.call?.toolbarSetup && !current?.id ? current : visible);
        } else {
          if (next.id) {
            delay = next.phase === "starting" ? 250 : 1_000;
            if (pendingOffer && next.frames > 0) {
              pendingOffer.nextAt = Infinity;
              pendingOffer = undefined;
            }
          }
          setStatus(next.id ? next : undefined);
        }
      } catch {
        if (!closed && generation === started) {
          if (!pollFailed) promptEvent("poll_failed", Date.now() - checkedAt);
          pollFailed = true;
          verified.current = undefined;
          setStatus(undefined);
        }
      } finally {
        if (!closed && generation === started) timer = window.setTimeout(poll, delay);
      }
    }
    function changeOwner() {
      verified.current = undefined;
      generation++;
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, 0);
      if (currentOffer) pendingOffer = currentOffer;
      setStatus(undefined);
    }
    timer = window.setTimeout(poll, 0);
    const listeners = [
      listen<string>("vaak://meeting-reserve", ({ payload: id }) => {
        if (closed || !id) return;
        if (!canYield.current) {
          void acknowledge(id, false);
          return;
        }
        changeOwner();
        setView("meeting");
        setRequest(id);
      }),
      listen<boolean>("vaak://meeting-active", ({ payload }) => {
        if (closed) return;
        changeOwner();
        setRequest(undefined);
        if (payload) reserveMeetingMic();
        else {
          releaseMeetingMic();
          pendingOffer = undefined;
        }
        setView(payload ? "meeting" : "voice");
      }),
    ];
    void Promise.all(listeners)
      .then(() => invokeTauri<boolean>("meeting_busy"))
      .then((busy) => {
        if (closed || generation) return;
        if (busy) reserveMeetingMic();
        else releaseMeetingMic();
        setView(busy ? "meeting" : "voice");
      })
      .catch((e) => {
        if (!closed && !generation) {
          promptEvent("voice_unavailable");
          console.warn("Could not confirm microphone availability.", e);
        }
      });
    return () => {
      closed = true;
      window.clearTimeout(timer);
      for (const listener of listeners) void listener.then(off => off()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    // Passive cleanup of the Voice subtree releases its warm tracks before this runs.
    if (request) void acknowledge(request, reserveMeetingMic());
  }, [request]);

  if (view === "voice") {
    const call = status?.phase === "idle" && !status.id ? status.call : null;
    return (
      <FloatingVoiceWindow
        canYield={canYield}
        meetingPrompt={call && (
          <MeetPrompt
            key={call.id + String(call.autoRecord)}
            stillVerified={() => canYield.current && verified.current === call.id}
            onAttempt={() => {
              const offer = offers.current.find(item => item.id === (call.offerId ?? call.id));
              if (offer) {
                offer.attempted = true;
                offer.nextAt = Date.now() + 6_000;
              }
            }}
            call={call}
            dismiss={(remind = false, starting = false) => {
              verified.current = undefined;
              const offer = offers.current.find(item => item.id === (call.offerId ?? call.id));
              if (!offer) return;
              if (!starting) promptEvent(remind ? "remind" : "skip");
              if (!starting && call.offerId) {
                // Native suppression survives a capsule reload. Keep the local
                // suppression too, including while an older poll is in flight.
                void invokeTauri("meeting_dismiss_offer", { offerId: call.offerId, remind }).catch(() => {});
              }
              // A reminder is a request to ask again, even in Auto mode.
              if (remind) offer.attempted = true;
              offer.nextAt = starting ? Date.now() + 6_000 : remind ? Date.now() + 300_000 : Infinity;
              setStatus(current => current?.call?.id === call.id ? undefined : current);
            }}
          />
        )}
      />
    );
  }
  if (view === "meeting") return <MeetingControls status={status} />;
  return (
    <button
      type="button"
      aria-label="Open Vaak"
      title="Open Vaak"
      onClick={() => void openMainWindow()}
      className="flex size-full items-center justify-center rounded-full bg-neutral-950 text-white"
    >
      <Loader2Icon className="size-4 motion-safe:animate-spin" />
    </button>
  );
}

function MeetPrompt({ call, dismiss, onAttempt, stillVerified }: {
  call: DetectedCall;
  onAttempt: () => void;
  stillVerified: () => boolean;
  dismiss: (remind?: boolean, starting?: boolean) => void;
}) {
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);

  const dialog = useRef<HTMLElement>(null);
  useEffect(() => {
    const mounted = performance.now();
    let previous = "";
    // StrictMode replays the initial effect before paint. Only count the
    // committed dialog, once, even when React runs the effect twice.
    function reportLayout() {
      const bounds = dialog.current?.getBoundingClientRect();
      if (!bounds) return;
      if (!previous) promptEvent("mounted", performance.now() - mounted);
      const fits = bounds.width > 0 && bounds.height > 0 && bounds.left >= -1 && bounds.top >= -1 &&
        bounds.right <= window.innerWidth + 1 && bounds.bottom <= window.innerHeight + 1;
      const state = document.hidden ? "hidden" : fits ? "in_view" : "clipped";
      if (state !== previous) promptEvent(state, performance.now() - mounted);
      previous = state;
    }
    const frame = window.requestAnimationFrame(reportLayout);
    const fallback = window.setTimeout(reportLayout, 250);
    window.addEventListener("resize", reportLayout);
    document.addEventListener("visibilitychange", reportLayout);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
      window.removeEventListener("resize", reportLayout);
      document.removeEventListener("visibilitychange", reportLayout);
      if (previous) promptEvent("unmounted", performance.now() - mounted);
    };
  }, []);

  const [seconds, setSeconds] = useState(10);
  const sending = useRef(false);
  const provider = call.provider === "teams" ? "Teams" : call.provider === "zoom" ? "Zoom" : "Meet";
  const location = call.browser ? `in ${call.browser === "chrome" ? "Chrome" : "Edge"}` : "desktop";
  const countdown = call.autoRecord && !opening && !failed;
  const autoStart = useEffectEvent(() => {
    if (countdown && stillVerified() && document.visibilityState === "visible") void review(true);
  });

  useEffect(() => {
    if (!countdown) return;
    let left = 10;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") {
        left = 10;
        setSeconds(left);
        return;
      }
      setSeconds(--left);
      if (!left) {
        window.clearInterval(timer);
        autoStart();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [countdown]);

  async function review(automatic = false) {
    if (sending.current) return;
    sending.current = true;
    onAttempt();
    promptEvent(automatic ? "auto_requested" : "record_clicked");
    setOpening(true);
    try {
      await invokeTauri<void>("meeting_open_detected", { id: call.id, systemAudio: true, ...(automatic ? { automatic } : {}) });
      dismiss(false, true);
    } catch {
      promptEvent("recheck_failed");
      sending.current = false;
      setFailed(true);
      setOpening(false);
    }
  }

  return (
    <section
      ref={dialog}
      role="dialog"
      aria-labelledby="meet-question"
      aria-describedby="meet-hint"
      onKeyDown={event => { if (event.key === "Escape" && !opening) dismiss(); }}
      className="mx-[3px] flex w-[calc(100%-6px)] flex-col gap-4 rounded-2xl bg-popover p-3.5 text-popover-foreground shadow-sm ring-1 ring-border/80"
    >
      <div className="flex items-center gap-2.5">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-capsule-accent/10 text-capsule-accent">
          <VideoIcon aria-hidden="true" className="size-5" />
        </span>
        <div>
          <h2 id="meet-question" className="text-[15px] leading-5 font-semibold tracking-tight">{opening ? "Checking call…" : countdown ? `Recording in ${seconds}s` : "Record this meeting?"}</h2>
          <p id="meet-hint" aria-live="polite" className="mt-1 text-xs leading-4 text-muted-foreground">
            {failed ? "Call unavailable. Check Meetings in Vaak." :
              `${provider} ${location} · Mic + computer audio, including other tabs and apps. Call mute leaves your Vaak mic on.`}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <Button type="button" size="sm" className="flex-1 rounded-lg bg-capsule-accent font-semibold text-background hover:bg-capsule-accent-hover" disabled={opening} onClick={() => void review()}>
          Record
        </Button>
        <Button type="button" size="sm" variant="secondary" className="rounded-lg px-2 text-xs" disabled={opening} onClick={() => dismiss()}>
          Skip this call
        </Button>
        <Button type="button" size="sm" variant="ghost" className="gap-1 rounded-lg px-1 text-xs" disabled={opening} onClick={() => dismiss(true)}>
          <Clock3Icon aria-hidden="true" className="size-3.5" />
          Remind in 5 min
        </Button>
      </div>
    </section>
  );
}

function MeetingControls({ status }: { status?: CapsuleStatus }) {
  const [wide, setWide] = useState(false);
  const [pending, setPending] = useState<Action>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    document.documentElement.dataset.window = "voice-capsule";
    document.body.dataset.window = "voice-capsule";
    let closed = false;
    void setVoiceCapsuleSizeMode("meetingControls")
      .then(() => { if (!closed) setWide(true); })
      .catch(() => {});
    return () => {
      closed = true;
      void setVoiceCapsuleSizeMode("compact").catch(() => {});
    };
  }, []);

  async function control(action: Action) {
    if (!status?.id || pending) return;
    setPending(action);
    setFailed(false);
    try {
      await invokeTauri("meeting_capsule_control", { id: status.id, action });
    } catch {
      setFailed(true);
    } finally {
      setPending(undefined);
    }
  }

  const phase = status?.phase;
  const recording = phase === "recording" || phase === "muted";
  const active = status?.id && (recording || phase === "paused");
  const label = pending === "stop" || phase === "stopping" ? "Stopping…" :
    recording ? "Recording" : phase === "paused" ? "Paused" :
    phase === "starting" ? "Waiting to start" : "Check status";
  const muted = phase === "muted";
  const paused = phase === "paused";
  const quiet = recording && status?.quiet;
  const quietMic = phase === "recording" && status?.quietMic;
  const detail = failed ? "Check recorder" : paused ? "Audio paused" : muted ? "Mic muted" :
    quietMic ? (quiet ? "No sound detected" : "Mic quiet") : recording ? "Vaak mic on" : "";
  const button = "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium hover:bg-white/15 disabled:opacity-50";

  return (
    <main className="flex size-full flex-col justify-center rounded-2xl border border-white/15 bg-neutral-950 px-2 text-white">
      <button type="button" aria-label="Open Meeting Recorder" title="Open Meeting Recorder"
        aria-describedby={wide ? "meeting-progress" : undefined} onClick={() => void openMainWindow()}
        className="flex min-h-7 items-center gap-2 rounded-lg px-1 text-xs hover:bg-white/10">
        {recording ? <span className="size-2 rounded-full bg-red-500" /> : <Clock3Icon className="size-3.5" />}
        {wide && <span id="meeting-progress" className="flex flex-1 items-center gap-2 font-medium">
          <span>{label}</span>
          {active && <span className="tabular-nums">{duration(status.frames)}</span>}
          <span aria-live="polite" className={quietMic || failed ? "ml-auto text-amber-200" : "ml-auto text-white/80"}>{detail}</span>
          {quiet && !quietMic && <span className="text-amber-200">{status.systemAudio ? "PC quiet" : "Tab quiet"}</span>}
        </span>}
      </button>
      {wide && status?.id && phase === "starting" && (
        <button type="button" disabled={!!pending} className={button + " bg-white/10"} onClick={() => void control("stop")}>
          Cancel recording
        </button>
      )}
      {wide && active && <div className="flex items-center justify-between gap-1">
        <button type="button" disabled={!!pending || paused} className={button} onClick={() => void control(muted ? "unmute" : "mute")}>
          {muted ? <Mic className="size-3.5" /> : <MicOff className="size-3.5" />}{muted ? "Unmute mic" : "Mute mic"}
        </button>
        <button type="button" disabled={!!pending} className={button} onClick={() => void control(paused ? "resume" : "pause")}>
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}{paused ? "Resume" : "Pause"}
        </button>
        <button type="button" disabled={!!pending} className={button + " bg-white/10"} onClick={() => void control("stop")}>
          <SquareIcon className="size-3 fill-red-400 text-red-400" /> Stop and save
        </button>
      </div>}
    </main>
  );
}

function acknowledge(id: string, ready: boolean) {
  // The native reservation expires if the window cannot acknowledge it.
  return invokeTauri<void>("meeting_acknowledge", { id, ready }).catch(() => {});
}
