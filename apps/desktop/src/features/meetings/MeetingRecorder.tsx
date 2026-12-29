import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, AudioLines, ChevronDown, Circle, Mic, MicOff, Minimize2, Pause, Play, RefreshCw, SlidersHorizontal, Square, Video } from "lucide-react";

import { Button } from "@/components/ui/button";
import { releaseMeetingMic, reserveMeetingMic } from "@/hooks/voiceMicrophone";
import { currentDesktopPlatform } from "@/lib/desktop-hotkeys";
import { isTauriRuntime, listenToTauriEvent, minimizeCurrentWindow } from "@/lib/tauri/runtime";
import { openMainWindow } from "@/lib/tauri/app-shell";
import { MICROPHONE_SELECTION_CHANGED_EVENT, saveMicrophoneSelection } from "@/lib/tauri/onboarding";
import { readMicrophones, type MicInputs } from "./sharedMicrophone";
import { duration, FRAME_RATE, providerNames, recorder, validMeetingRequest, type Action, type DetectedCall, type MeetBrowser, type Meeting, type RecordingMode, type Status } from "./recorder";
import { MeetingExtension } from "./MeetingExtension";
import { MeetingLibrary } from "./MeetingLibrary";

const labels = {
  idle: "Ready", starting: "Starting", recording: "Recording",
  paused: "Paused", muted: "Recording", stopping: "Saving",
};

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function LevelMeter({ label, level }: { label: string; level: number }) {
  const percent = Math.round(level * 100);
  return (
    <div className="min-w-0 flex-1 basis-56">
      <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums">{level > 0 && !percent ? "<1" : percent}%</span>
      </div>
      <div role="meter" aria-label={label} aria-valuenow={percent}
        aria-valuemin={0} aria-valuemax={100} className="flex h-3.5 gap-[3px]">
        {Array.from({ length: 28 }, (_, index) => (
          <span key={index} className={`flex-1 rounded-[2px] ${index < level * 28 ? "bg-success" : "bg-foreground/15"}`} />
        ))}
      </div>
    </div>
  );
}

// Each column is an actual peak from a recorder poll. Paused time is not part of the file.
function SignalHistory({ status }: { status: Status }) {
  const [levels, setLevels] = useState<number[]>([]);
  useEffect(() => {
    if (status.phase !== "recording" && status.phase !== "muted") return;
    const peak = Math.max(status.phase === "muted" ? 0 : status.level, status.tabLevel ?? 0);
    setLevels(old => [...old.slice(-99), Math.min(1, Math.sqrt(peak))]);
  }, [status]);
  return (
    <div aria-hidden className="flex h-16 items-center justify-end gap-[3px] border-y border-transparent">
      {Array.from({ length: 100 }, (_, i) => {
        const level = levels[i - (100 - levels.length)] ?? 0;
        return <span key={i} className={`flex-1 rounded-full ${level && status.phase !== "paused" ? "bg-primary" : "bg-muted-foreground/35"}`}
          style={{ height: Math.max(2, level * 100) + "%" }} />;
      })}
    </div>
  );
}

type Source = "computer" | "mic" | "tab";
const choices = [
  ["ask", "Ask every time", "Choose Record, Skip this call or Remind in 5 min."],
  ["auto", "Auto-record", "Starts after 10 seconds unless you skip this call."],
  ["manual", "Manual only", "No call detection or prompts. Use Record meeting yourself."],
] as const;

type Props = {
  onActiveChange?: (active: boolean) => void;
  onBack?: () => void;
  detectedCall?: DetectedCall | null;
};

export function MeetingRecorder(props: Props) {
  const isDesktop = isTauriRuntime();
  if (isDesktop && currentDesktopPlatform() === "windows") return <WindowsMeetingRecorder {...props} />;
  return (
    <main className="mx-auto flex w-full max-w-[62rem] flex-col gap-6 px-5 py-6 text-sm sm:px-8 sm:py-8">
      {props.onBack && <Button variant="ghost" className="self-start" onClick={props.onBack}>
        <ArrowLeft /> Back to Voice setup
      </Button>}
      <h1 className="text-[26px] font-semibold tracking-tight">Meeting Recorder</h1>
      <p role="status" className="text-muted-foreground">
        {isDesktop ? "Meeting recording is currently available only on Windows." : "Open Vaak for Windows to record a meeting."}
      </p>
    </main>
  );
}

function WindowsMeetingRecorder({ onActiveChange, onBack, detectedCall }: Props) {
  const [status, setStatus] = useState<Status>();
  const [inputs, setInputs] = useState<MicInputs>({ devices: [], key: "" });
  const deviceRevision = useRef(0);
  const { devices, mic } = inputs;
  const [source, setSource] = useState<Source>("computer");
  const online = source !== "mic";
  const [selected, setSelected] = useState<string>();
  const [justSaved, setJustSaved] = useState<string>();
  const [browser, setBrowser] = useState<MeetBrowser>("chrome");
  const [callId, setCallId] = useState<string>();
  const [request, setRequest] = useState<DetectedCall>();
  const [devicesReady, setDevicesReady] = useState(false);
  const [direct, setDirect] = useState(false);
  const usedRequest = useRef<string | undefined>(undefined);
  const [mode, setMode] = useState<RecordingMode>();
  const [draft, setDraft] = useState<RecordingMode>("ask");
  const auto = draft === "auto" || draft === "autoall";
  // A hot-plug may reorder native endpoints or change the WebView mapping.
  // A pending selection is valid only while the same pair is still available.
  const [micChoice, setMicChoice] = useState<{ key: string; voiceId?: string }>();
  const invalidChoice = !!micChoice && (micChoice.key === "system"
    ? !devices.some(d => d.isDefault)
    : !micChoice.voiceId || !devices.some(d => d.id === micChoice.key && d.voiceId === micChoice.voiceId));
  const draftMic = invalidChoice ? "" : micChoice?.key ?? inputs.key;
  const settings = useRef<HTMLDialogElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [details, setDetails] = useState<boolean>();
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [title, setTitle] = useState("");
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  const active = useRef(false);
  const session = useRef<Status | undefined>(undefined);
  const lastSignal = useRef(0);
  const lastTabSignal = useRef(0);
  const phase = status?.phase ?? "idle";
  const recording = phase !== "idle";
  const muted = phase === "muted";
  const paused = phase === "paused";
  const starting = phase === "starting";
  const stopping = phase === "stopping";
  const frames = status?.frames ?? 0;
  const cancelling = stopping && frames === 0;
  const capturing = phase === "recording" || muted;
  const sharing = online && capturing;
  const computer = online && status?.systemAudio;
  const quietMic = phase === "recording" && frames - lastSignal.current >= 5 * FRAME_RATE;
  const tabGap = (status?.tabGapFrames ?? 0) > 0;
  const quietTab = sharing && frames - lastTabSignal.current >= 5 * FRAME_RATE;
  const browserName = browser === "edge" ? "Edge" : "Chrome";
  const expanded = details ?? false;
  const startHint = !status ? "Waiting for the recorder." :
    !devicesReady ? "Checking the Vaak microphone." :
    !devices.length ? "Connect a microphone and refresh the list in Recording settings." :
    !mic ? "Vaak cannot identify your selected mic. Check Recording settings." :
    !online && !consent ? "Confirm everyone’s consent to continue." : "";
  const name = "Room meeting";

  useEffect(() => {
    if (!detectedCall || active.current || !validMeetingRequest(detectedCall)) return;
    setSource(detectedCall.computerRequest ? "computer" : "tab");
    setSelected(undefined);
    closeSettings();
    if (detectedCall.browser) setBrowser(detectedCall.browser);
    // A browser mic hint can preselect a browser but cannot identify a call.
    setCallId(detectedCall.micOnly || detectedCall.fromExtension ? undefined : detectedCall.id);
    setRequest(!detectedCall.micOnly && (detectedCall.fromExtension || detectedCall.computerRequest)
      ? detectedCall : undefined);
    setDetails(undefined);
    setConsent(false);
    setError("");
    setNotice(detectedCall.micOnly ? "Browser mic activity detected. Choose your Google Meet tab to verify the call." : "");
  }, [detectedCall]);

  function selectSource(next: Source) {
    if (next === source) return;
    setRequest(undefined);
    setSource(next);
    setCallId(undefined);
    setDetails(undefined);
    setConsent(false);
    setError("");
    setNotice("");
  }

  const reload = useCallback(async (finished?: Status, reason?: string | null) => {
    const current = generation.current;
    const rows = await recorder.list();
    if (finished && current !== generation.current) return;
    setMeetings(rows);
    if (!finished) return;
    const saved = rows.find(row => row.id === finished.id);
    if (saved) {
      setSelected(saved.id);
      setJustSaved(saved.id);
      setTitle("");
      setCallId(undefined);
      const interrupted = reason && !reason.startsWith("Recording saved,");
      const outcome = saved.recovered ? "Recovered" : interrupted ? "Stopped early. Saved" : "";
      if ((saved.quietOutput || saved.quietTab || saved.tabGap) && reason?.startsWith("Recording saved,")) setError("");
      setNotice(outcome ? `${outcome} ${duration(saved.frames)} on this device.` : "");
    } else if (!reason) {
      if (finished.frames) setError("Could not verify the saved recording. Check Saved meetings.");
      else setNotice("Cancelled. No recording was made.");
    }
  }, []);

  const showStatus = useCallback((next: Status) => {
    const running = next.phase !== "idle";
    if (running) session.current = next;
    if (running !== active.current) {
      active.current = running;
      onActiveChange?.(running);
      if (running) {
        reserveMeetingMic();
      } else {
        releaseMeetingMic();
        setConsent(false);
        void reload(session.current, next.error).catch(e => setError(message(e)));
        session.current = undefined;
      }
    }
    if (next.error) setError(next.error);
    if (next.phase !== "recording" || next.level > 0.001) lastSignal.current = next.frames;
    if (next.phase === "paused" || (next.tabLevel ?? 0) > 0.0003) lastTabSignal.current = next.frames;
    setStatus(next);
  }, [onActiveChange, reload]);

  const refreshDevices = useCallback(async () => {
    const revision = ++deviceRevision.current;
    setDevicesReady(false);
    setConsent(false);
    try {
      const next = await readMicrophones();
      if (revision !== deviceRevision.current) return;
      setInputs(next);
    } catch (e) {
      if (revision !== deviceRevision.current) return;
      setInputs({ devices: [], key: "" });
      setError(message(e));
    } finally {
      if (revision === deviceRevision.current) setDevicesReady(true);
    }
  }, []);

  useEffect(() => {
    if (recording) return;
    const refresh = () => { if (!active.current) void refreshDevices(); };
    const onVisible = () => {
      if (document.visibilityState === "visible" && !settings.current?.open && !pending.current) refresh();
    };
    const listener = listenToTauriEvent(MICROPHONE_SELECTION_CHANGED_EVENT, refresh);
    navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
    document.addEventListener("visibilitychange", onVisible);
    refresh();
    return () => {
      deviceRevision.current++;
      navigator.mediaDevices?.removeEventListener?.("devicechange", refresh);
      document.removeEventListener("visibilitychange", onVisible);
      void listener.then(detach => detach()).catch(() => {});
    };
  }, [recording, refreshDevices]);

  useEffect(() => {
    let disposed = false;
    const report = (e: unknown) => { if (!disposed) setError(message(e)); };
    void recorder.status().then(next => {
      if (disposed) return;
      if (next.id && next.phase !== "idle") {
        setSource(next.systemAudio ? "computer" : next.tabLevel != null || next.provider === "meet" ? "tab" : "mic");
      }
      showStatus(next);
    }).catch(report);
    void reload().catch(report);
    void recorder.prompts().then(value => {
      if (!disposed) setMode(value);
    }).catch(() => {}); // Unsupported systems can still use manual recording.
    return () => {
      disposed = true;
      generation.current++;
      void recorder.stopPlayback().catch(() => {});
    };
  }, [reload, showStatus]);

  useEffect(() => {
    if (!recording && !status?.playingId) return;
    let polling = false;
    const timer = setInterval(async () => {
      if (pending.current || polling) return;
      const current = generation.current;
      polling = true;
      try {
        const next = await recorder.status();
        if (current === generation.current) showStatus(next);
      } catch (e) {
        if (current === generation.current) setError(message(e));
      } finally {
        polling = false;
      }
    }, 500);
    return () => clearInterval(timer);
  }, [recording, showStatus, status?.playingId]);

  async function run(task: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    generation.current++;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await task();
    } catch (e) {
      setError(message(e));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  // A floating click or an opted-in, verified countdown delivers a single-use request.
  useEffect(() => {
    if (!request || !status || !devicesReady) return;
    const token = request.computerRequest ?? request.id;
    setRequest(undefined);
    if (usedRequest.current === token || !online || (request.browser && request.browser !== browser) || recording || busy) return;
    usedRequest.current = token;
    if (!mic) {
      setError("The selected Vaak microphone is unavailable. Check Recording settings, then try again.");
      void openMainWindow().catch(() => {});
      return;
    }
    if (request.computerRequest && !request.fromExtension && callId === request.id) {
      start("computer", request.computerRequest, request.browser);
    } else if (request.fromExtension && !request.computerRequest) {
      start("toolbar", request.id);
    }
  });

  function start(action: "computer" | "share" | "room" | "toolbar", ticket?: string, detectedBrowser?: MeetBrowser | null) {
    const toolbar = action === "toolbar" && !!ticket;
    const system = action === "computer";
    const confirmed = online ? action === "share" || toolbar || system : action === "room" && consent;
    if (!mic || !confirmed || !status || phase !== "idle") return;
    void run(async () => {
      setConsent(false);
      setDirect(toolbar);
      setSelected(undefined);
      setJustSaved(undefined);
      // A USB device or the shared preference can change between rendering and a click.
      const revision = deviceRevision.current;
      const current = await readMicrophones().catch(e => {
        if (ticket) void openMainWindow().catch(() => {});
        throw e;
      });
      if (revision !== deviceRevision.current || current.mic?.id !== mic.id) {
        await refreshDevices();
        if (ticket) void openMainWindow().catch(() => {});
        throw new Error("Your microphone changed. Check the input and record again.");
      }
      if (!reserveMeetingMic()) throw new Error("Finish using the microphone in Voice, then try again.");
      active.current = true;
      onActiveChange?.(true);
      lastSignal.current = 0;
      lastTabSignal.current = 0;
      try {
        if (status?.playingId) await recorder.stopPlayback();
        const next = await recorder.start(mic.id, confirmed, online ? "" : title.trim(),
          system ? detectedBrowser ?? undefined : online ? browser : undefined, toolbar || (system && !ticket) ? undefined : callId, toolbar ? ticket : undefined,
          system, system ? ticket : undefined);
        setDetails(undefined);
        showStatus(next);
      } catch (e) {
        active.current = false;
        if (system) setCallId(undefined);
        releaseMeetingMic();
        onActiveChange?.(false);
        if (ticket) void openMainWindow().catch(() => {});
        throw e;
      }
    });
  }

  function control(action: Action) {
    const id = status?.id;
    if (id) void run(async () => showStatus(await recorder.control(id, action)));
  }

  function openSettings() {
    setSettingsOpen(true);
    setDraft(mode ?? "ask");
    setMicChoice(undefined);
    setError("");
    const dialog = settings.current;
    if (dialog?.showModal) dialog.showModal();
    else dialog?.setAttribute("open", "");
  }

  function closeSettings() {
    setSettingsOpen(false);
    if (settings.current?.close) settings.current.close();
    else settings.current?.removeAttribute("open");
  }

  function saveSettings() {
    if (invalidChoice || !devicesReady) return;
    void run(async () => {
      const changeMic = draftMic && draftMic !== inputs.key;
      if (changeMic) {
        const id = devices.find(d => d.id === draftMic)?.voiceId;
        if (draftMic !== "system" && !id) throw new Error("Choose an available Vaak microphone.");
        await saveMicrophoneSelection(id ? { mode: "manual", deviceId: id } : { mode: "system" });
        setMicChoice(undefined);
        await refreshDevices();
      }
      if (mode && draft !== mode) {
        try {
          await recorder.setPrompts(draft);
        } catch (e) {
          if (!changeMic) throw e;
          setError("Microphone saved. Could not save the recording preference. " + message(e));
          return;
        }
        setMode(draft);
        setRequest(undefined);
        setCallId(undefined);
      }
      setConsent(false);
      closeSettings();
    });
  }

  const reviewing = !recording && meetings.some(row => row.id === selected);
  const micPicker = (
    <div className="min-w-0 flex-1">
      <label htmlFor="meeting-mic" className="mb-1.5 block font-medium">Microphone</label>
      <div className="flex gap-1.5">
        <select id="meeting-mic" value={draftMic}
          disabled={busy || !devicesReady || !devices.length} className="h-10 min-w-0 flex-1 truncate rounded-lg border bg-background px-2"
          onChange={e => {
            const key = e.target.value;
            setMicChoice(key === inputs.key ? undefined : { key, voiceId: devices.find(d => d.id === key)?.voiceId });
          }}>
          {!devices.length ? <option value={draftMic}>No microphone found</option> : <>
            {!draftMic && <option value="" disabled>Selected mic unavailable</option>}
            <option value="system" disabled={!devices.some(d => d.isDefault)}>Follow Windows default</option>
            {inputs.key === "communications" && <option value="communications">Windows communications mic</option>}
          </>}
          {devices.map(d => <option key={d.id} value={d.id} disabled={!d.voiceId}>{d.name}{d.isDefault ? " (Windows default)" : ""}</option>)}
        </select>
        <Button variant="outline" size="icon" aria-label="Refresh microphones" disabled={busy}
          onClick={() => void run(refreshDevices)}><RefreshCw /></Button>
      </div>
    </div>
  );

  return (
    <main className="mx-auto flex w-full max-w-[66rem] flex-col gap-6 px-5 py-6 text-sm sm:px-9 sm:py-9">
      {onBack && <Button variant="ghost" className="self-start" disabled={recording || busy} onClick={onBack}>
        <ArrowLeft /> Back to Voice setup
      </Button>}
      {!reviewing && <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-[28px] font-semibold tracking-tight">Meetings</h1>
        {recording ? (
          <Button variant="ghost" className="text-muted-foreground" onClick={() => void minimizeCurrentWindow().catch(e => setError(message(e)))}>
            <Minimize2 /> Compact view
          </Button>
        ) : <Button variant="ghost" disabled={busy} onClick={openSettings} className="text-muted-foreground">
          <SlidersHorizontal /> Recording settings
        </Button>}
      </header>}
      {!recording && !reviewing && <>
        <dialog ref={settings} aria-labelledby="recording-settings-title" onCancel={e => { if (busy) e.preventDefault(); else setSettingsOpen(false); }}
          className="fixed inset-0 m-auto w-[min(30rem,94vw)] max-h-[90vh] rounded-2xl border bg-card p-6 text-card-foreground shadow-xl backdrop:bg-black/25">
          <h2 id="recording-settings-title" className="text-lg font-semibold tracking-tight">Recording settings</h2>
          <div className="my-4 border-y py-4">
            {micPicker}
            <p className="mt-2 text-[13px] text-muted-foreground">Shared by Voice and Meetings. Changes apply to your next recording.</p>
            {invalidChoice ? <p role="alert" className="mt-2 text-[13px] text-destructive">This microphone is no longer available. Reconnect it or choose another input before saving.</p> :
              devices.length > 0 && !mic && <p className="mt-2 text-[13px] text-destructive">Reconnect the selected mic or choose another input. If names are missing, check microphone access in Voice.</p>}
          </div>
          {settingsOpen && <fieldset disabled={!mode || busy}>
            <legend className="font-semibold">When I join a call</legend>
            <p className="mt-1 mb-3 text-[13px] text-muted-foreground">Google Meet, Teams and Zoom in Chrome or Edge, plus the Teams and Zoom desktop apps. Applies to all profiles on this PC.</p>
            {choices.map(([value, label, info]) => <label key={value} className="flex cursor-pointer items-start gap-3 rounded-xl px-2 py-2.5 hover:bg-muted/60">
              <input type="radio" className="mt-0.5 size-4 shrink-0 accent-primary" aria-label={label} name="meeting-mode" checked={value === "auto" ? auto : draft === value} onChange={() => setDraft(value)} />
              <span><span className="block font-medium">{label}</span><span className="text-[13px] text-muted-foreground">{info}</span></span>
            </label>)}
          </fieldset>}
          {auto && <div className="mt-2 space-y-2 rounded-xl bg-warning/15 p-3 text-[13px]">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input type="checkbox" className="size-4 accent-primary" disabled={busy} checked={draft === "autoall"}
                onChange={e => setDraft(e.target.checked ? "autoall" : "auto")} />
              Auto-record Teams and Zoom too
            </label>
            <p>{draft === "auto" ? "Auto-record Google Meet only. Ask before recording Teams or Zoom." : "Auto-record all three services."}
              {" "}Only enable this with permission. Includes your mic and other apps. Call mute leaves the Vaak mic on. Auto-record stops after 30 seconds without verification.</p>
          </div>}
          {!mode && <p className="text-xs text-muted-foreground">Meeting preferences unavailable. You can still record manually.</p>}
          {settingsOpen && error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={closeSettings}>Cancel</Button>
            <Button disabled={busy || !devicesReady || invalidChoice} onClick={saveSettings}>Save settings</Button>
          </div>
        </dialog>
        <section aria-label="Meeting recording" className="space-y-4 rounded-2xl border bg-muted/25 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-5">
            <div className="min-w-0 flex-1 basis-72">
              <div className="relative inline-flex max-w-full items-center gap-2 rounded-lg py-1 font-semibold focus-within:ring-2 focus-within:ring-ring">
                {source === "computer" ? <AudioLines className="size-5" /> : online ? <Video className="size-5" /> : <Mic className="size-5" />}
                <span className="truncate text-[17px] tracking-tight">{source === "computer" ? "Mic + computer audio" : online ? "Mic + selected Meet tab" : "Mic only"}</span>
                <ChevronDown className="size-4 text-muted-foreground" />
                <select aria-label="Recording source" disabled={busy} value={source}
                  className="absolute inset-0 size-full cursor-pointer bg-card text-card-foreground opacity-0"
                  onChange={e => selectSource(e.target.value as Source)}>
                  <option value="computer">Mic + computer audio</option>
                  <option value="mic">Mic only</option>
                  <option value="tab">Mic + selected Meet tab (preview)</option>
                </select>
              </div>
              {mic && <button type="button" disabled={busy} onClick={openSettings} title={mic.name}
                className="mt-1 flex max-w-full items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
                <Mic className="size-3.5 shrink-0" /><span className="truncate">Vaak mic · {mic.name}</span>
              </button>}
              {source === "computer" ? <p id="meeting-confirm-call" className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
                Includes other tabs and apps. Record only with permission.<br />Muting the call leaves your Vaak mic on.
              </p> : source === "mic" ? <label className="mt-2 flex cursor-pointer items-start gap-2">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={consent}
                  disabled={busy || !mic} onChange={e => setConsent(e.target.checked)} />
                Everyone in this meeting has agreed to be recorded.
              </label> : <p id="meeting-tab-confirm" className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
                Confirm you have permission to record this call. Choose the call tab with Share tab audio on and keep the connection page open.
                {" "}<strong>Preview for short calls.</strong> Long tab recordings may end early.
              </p>}
            </div>
            <div className="space-y-1.5 sm:text-right">
              <Button type="button" className="h-12 rounded-xl px-6 text-base font-semibold" disabled={busy || !!startHint}
                aria-describedby={startHint ? "meeting-start-hint" : source === "tab" ? "meeting-tab-confirm" : online ? "meeting-confirm-call" : undefined}
                onClick={() => start(source === "computer" ? "computer" : online ? "share" : "room")}>
                {source === "tab" ? <><Video /> Connect with Share</> :
                  <><Circle className="size-3 fill-current" /> {online ? "Record meeting" : "Start recording"}</>}
              </Button>
              {startHint && <p id="meeting-start-hint" className="max-w-64 text-xs text-muted-foreground">{startHint}</p>}
            </div>
          </div>
          {!online && <label className="grid gap-1 text-[13px]">Meeting name
            <input className="h-9 rounded-lg border bg-background px-3" disabled={busy}
              value={title} maxLength={100} placeholder="Optional" onChange={e => setTitle(e.target.value)} />
          </label>}
          {source === "tab" && <>
            {callId && <div className="flex flex-wrap items-center gap-2">
              <p role="status" className="mr-auto">Choose the tab that matches your call in {browserName}.</p>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setCallId(undefined)}>Connect manually</Button>
            </div>}
            <label className="flex items-center gap-3 font-medium">Meet browser
              <select value={browser} disabled={busy} className="h-10 rounded-lg border bg-background px-2 font-normal"
                onChange={e => { setBrowser(e.target.value as MeetBrowser); setCallId(undefined); }}>
                <option value="chrome">Chrome</option><option value="edge">Edge</option>
              </select>
            </label>
            <MeetingExtension browser={browserName} disabled={busy} />
          </>}
        </section>
      </>}
      {recording && <section aria-label="Meeting recording" className="rounded-2xl border bg-muted/25">
      <div className="space-y-4 p-5 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p role="status" className="flex items-center gap-2 text-base font-semibold">
              <span aria-hidden className={capturing ? "size-2.5 rounded-full bg-destructive" : "size-2.5 rounded-full bg-muted-foreground/60"} />
              {starting && online ? (computer ? "Starting recording" : direct ? "Checking your Meet tab" : "Waiting for your Meet tab") : cancelling ? "Cancelling" : labels[phase]}
            </p>
            {!starting && !cancelling && (
              <time role="timer" aria-label="Recorded time"
                className="block text-[clamp(2rem,5vw,3rem)] leading-tight font-medium tracking-tight tabular-nums">
                {duration(frames)}
              </time>
            )}
            <h2 className="mt-1 truncate text-muted-foreground">
              {computer ? `${status?.provider ? providerNames[status.provider] + " · " : ""}Mic + computer audio` : online ? "Google Meet · Tab audio and microphone" : title.trim() || name}
            </h2>
          </div>
          {!stopping && <Button size="lg" variant={starting ? "outline" : "default"} disabled={busy}
            onClick={() => control("stop")}>
            {!starting && <Square className="fill-current" />} {starting ? "Cancel" : "Stop and save"}
          </Button>}
        </div>
        {starting || stopping ? (
          <p className="text-muted-foreground">
            {stopping ? (frames ? "Finishing the local WAV file…" : "Closing the connection…") :
              computer ? "Opening the microphone and Windows default output…" :
              direct ? "Checking the selected call and Vaak mic. Wait for the timer." :
              online ? `In ${browserName}, choose the tab that matches your call and turn on Share tab audio. You have two minutes. Recording starts only after sharing.` :
              "Waiting for Voice to release the microphone…"}
          </p>
        ) : (
          <>
            {status && <SignalHistory status={status} />}
            <dl className="flex flex-wrap gap-x-8 gap-y-2 border-y py-4">
              <div className="flex items-center gap-2">
                {muted || paused ? <MicOff className="size-4" /> : <Mic className="size-4" />}
                <dt className="font-medium">{online ? "Vaak mic" : "Room"}</dt>
                <dd className="text-muted-foreground">{paused ? "Mic off" : muted ? "Mic muted" : quietMic ? "Mic quiet" : "Mic on"}</dd>
              </div>
              {online && <div className="flex items-center gap-2">
                <Video className="size-4" />
                <dt className="font-medium">{computer ? "Computer audio" : "Tab audio"}</dt>
                <dd className="text-muted-foreground">
                  {paused ? "Paused" : (status?.tabLevel ?? 0) > 0.0003 ? "Sound detected" :
                    lastTabSignal.current ? "Quiet" : "Waiting for sound"}
                </dd>
              </div>}
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy} onClick={() => control(paused ? "resume" : "pause")}>
                {paused ? <Play /> : <Pause />} {paused ? "Resume" : "Pause"}
              </Button>
              {!paused && <Button variant="outline" disabled={busy} onClick={() => control(muted ? "unmute" : "mute")}>
                {muted ? <Mic /> : <MicOff />} {muted ? "Unmute my mic in Vaak" : "Mute my mic in Vaak"}
              </Button>}
            </div>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {paused ? (online ? "Both sources and the timer are paused. Resume keeps your previous mic setting." :
                "The microphone and timer are paused. Resume keeps your previous mic setting.") :
                muted && quietTab ? "Mic muted. No other sound detected. Silence is being saved." :
                muted && computer ? "Vaak is still recording computer audio. Pause stops both sources." :
                muted && online ? "Vaak is still recording the shared tab. Pause stops both sources." :
                muted ? "The timer keeps running. Silence is saved until you unmute." :
                online ? "Muting the call leaves your Vaak mic on. Pause stops both sources." :
                "Voice shortcuts are off. Stop and save to leave this screen."}
              {computer ? " Stop and save when you leave." :
                online && (direct ? " Click Vaak in the browser again to stop and save." :
                " Closing or refreshing the connection page ends recording. Stop before leaving the call.")}
            </p>
            {(quietTab || quietMic || tabGap) && (
              <div role="alert" className="space-y-1 rounded-lg bg-warning/15 px-3 py-2 text-[13px] text-warning-foreground">
                {tabGap && <p>Some tab audio is missing. Check both voices in the saved recording.</p>}
                {quietTab && <p>{computer ? "No computer sound detected. If someone is speaking, use the Windows default output in your call." :
                  direct ? "No sound from the Meet tab. Check whether you can hear the call." :
                  "No sound from the shared tab. If someone is speaking, check the tab and Share tab audio."}</p>}
                {quietMic && <p>No microphone signal detected. Check your input or stop and choose another mic.</p>}
              </div>
            )}
          </>
        )}
      </div>
        {!starting && !stopping && <div className="border-t px-5 sm:px-6">
          <button type="button" aria-label="Audio details" aria-expanded={expanded} aria-controls="meeting-audio"
            className="flex w-full items-center gap-3 rounded-lg py-3 text-left focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setDetails(!expanded)}>
            <span className="shrink-0 font-medium">Audio details</span>
            <span className="ml-auto truncate text-muted-foreground">{mic?.name}</span>
            <ChevronDown className={`size-4 shrink-0 ${expanded ? "rotate-180" : ""}`} />
          </button>
          <div id="meeting-audio" hidden={!expanded}>
            <div className="flex flex-wrap gap-4 pb-4">
              <LevelMeter label="Mic level" level={phase === "recording" ? status?.level ?? 0 : 0} />
              {online && <LevelMeter label={computer ? "Computer audio" : "Shared tab"} level={sharing ? status?.tabLevel ?? 0 : 0} />}
            </div>
          </div>
        </div>}
      </section>}
      {!settingsOpen && error && <p role="alert" className="break-words text-destructive">{error}</p>}
      {notice && <p role="status" className="break-words text-muted-foreground">{notice}</p>}
      {!recording && <MeetingLibrary meetings={meetings} busy={busy} status={status} selected={selected}
        select={id => { setSelected(id); setNotice(""); setJustSaved(undefined); }} justSaved={justSaved}
        run={run} reload={reload} showStatus={showStatus} notify={setNotice} />}
    </main>
  );
}
