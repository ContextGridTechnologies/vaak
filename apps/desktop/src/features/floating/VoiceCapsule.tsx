import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ClipboardCheckIcon,
  CopyIcon,
  Loader2Icon,
  MicIcon,
  SquareIcon,
  TextCursorInputIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";

import { Button } from "@/components/ui/button";
import type { DictationLifecycleState } from "@/features/dictation/hooks/useDictationLoop";
import { currentDesktopPlatform } from "@/lib/desktop-hotkeys";
import {
  openMainWindow,
  setVoiceCapsuleSizeMode,
  type VoiceCapsuleSizeModeResult,
} from "@/lib/tauri";
import { recordStartupCheckpoint } from "@/lib/tauri/runtime";
import { cn } from "@/lib/utils";
import type { VoiceAgentState } from "./useAssemblyAiVoiceAgent";

type VoiceCapsuleProps = {
  audioLevel: number;
  agentDisabled: boolean;
  agentState: VoiceAgentState;
  canRecoverInsertion: boolean;
  meetingPrompt?: ReactNode;
  message: string;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onToggleAgent: () => void;
  onToggleRecording: () => void;
  recordingDisabled: boolean;
  state: DictationLifecycleState;
  transcript: string | null;
};

type RecoveryStatus = "idle" | "copying" | "copied" | "copyFailed" | "openFailed";
type RecoveryOutcome = "dismissed" | "timedOut" | "copied";

const RECOVERY_AUTO_CLOSE_MS = 10_000;
const RECOVERY_SUCCESS_CLOSE_MS = 1_500;

export function VoiceCapsule({
  audioLevel,
  agentDisabled,
  agentState,
  canRecoverInsertion,
  meetingPrompt,
  message,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onToggleAgent,
  onToggleRecording,
  recordingDisabled,
  state,
  transcript,
}: VoiceCapsuleProps) {
  const recoverableTranscript = canRecoverInsertion ? transcript?.trim() : "";
  const [recovery, setRecovery] = useState<"open" | RecoveryOutcome>("dismissed");
  const [placement, setPlacement] = useState<VoiceCapsuleSizeModeResult | null>({
    popupPlacement: "below",
  });
  const agentActive = agentState !== "idle" && agentState !== "error";
  const recoveryVisible =
    Boolean(recoverableTranscript) && recovery === "open" && !agentActive;
  const expanded = recoveryVisible || Boolean(meetingPrompt);
  const above = expanded && placement?.popupPlacement === "above";
  const right = expanded && placement?.popupHorizontalPlacement === "right";
  const isRecording = state === "recording";
  const progress =
    state === "transcribing"
      ? "Transcribing audio…"
      : state === "inserting"
        ? "Inserting text…"
        : null;
  const isBusy = progress !== null;
  const confirmed =
    state === "inserted" || (recoverableTranscript && recovery === "copied");
  const failed = state === "error" && !recoverableTranscript;
  const recordLabel = isRecording
    ? "Stop dictation"
    : isBusy
      ? "Dictation busy"
      : "Start dictation";
  const agentLabel = agentActive ? "Stop voice agent" : "Start voice agent";
  const recordHint = recordingDisabled
    ? "Stop the voice agent to dictate"
    : failed
      ? message
      : recordLabel;
  const agentHint = isRecording
    ? "Stop dictation to use the voice agent"
    : agentState === "error"
      ? message
      : agentLabel;
  const Icon = isRecording
    ? SquareIcon
    : isBusy
      ? Loader2Icon
      : confirmed
        ? CheckIcon
        : failed
          ? AlertCircleIcon
          : MicIcon;

  useEffect(() => {
    setRecovery(recoverableTranscript ? "open" : "dismissed");
  }, [recoverableTranscript]);

  useEffect(() => {
    if (!expanded) return;

    // Each native resize is relative to the current position. Open only once,
    // then use the returned edges to put the capsule back in the same spot.
    let closed = false;
    const popup = setVoiceCapsuleSizeMode("insertionRecoveryOpen");
    void popup.then(
      (result) => {
        if (!closed) setPlacement(result);
      },
      () => {
        if (!closed) {
          void recordStartupCheckpoint({ windowLabel: "voice-capsule", checkpoint: "capsule_popup_resize_failed" }).catch(() => {});
          setPlacement(null);
        }
      },
    );

    return () => {
      closed = true;
      void popup
        .then((result) => setVoiceCapsuleSizeMode(compactModeForRecovery(result)))
        .catch(() => {});
    };
  }, [expanded]);

  const reopenAfterTimeout = () => {
    if (recovery === "timedOut" && !agentActive) setRecovery("open");
  };

  return (
    <main
      className={cn(
        "flex size-full flex-col gap-2 bg-transparent p-[3px] select-none",
        right ? "items-end" : "items-start",
        above && "flex-col-reverse",
      )}
      onKeyDown={(event) => {
        if (recoveryVisible && event.key === "Escape") setRecovery("dismissed");
      }}
    >
      <section
        className={cn(
          "flex h-[30px] w-[50px] shrink-0 items-center rounded-full border border-white/20 bg-popover text-popover-foreground shadow-[0_1px_3px_#0004,inset_0_1px_0_#ffffff0d]",
          recoverableTranscript && "cursor-pointer",
          recoveryVisible && !placement && "hidden",
          isRecording && "border-capsule-accent/60",
          agentActive && "border-sky-300/60",
          failed && "border-rose-400/65",
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerEnter={reopenAfterTimeout}
        onFocus={reopenAfterTimeout}
        onClick={(event) => {
          if (
            event.target === event.currentTarget &&
            recoverableTranscript &&
            !agentActive
          ) {
            setRecovery("open");
          }
        }}
      >
        <button
          type="button"
          className={cn(
            "ml-0.5 grid size-[24px] shrink-0 cursor-pointer place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:outline-1 disabled:cursor-default",
            isRecording &&
              "bg-capsule-accent text-background hover:bg-capsule-accent-hover",
            isBusy && "text-sky-200",
            confirmed && "bg-emerald-300/15 text-emerald-300",
            recovery === "timedOut" && "text-capsule-accent",
            failed && "bg-rose-400/15 text-rose-300",
            recordingDisabled && "opacity-55",
          )}
          onClick={onToggleRecording}
          disabled={isBusy || recordingDisabled}
          title={progress ?? recordHint}
          aria-label={recordLabel}
          aria-pressed={isRecording}
        >
          <Icon
            className={cn(
              "size-[14px]",
              isRecording && "size-[10px] fill-current",
              isBusy && "motion-safe:animate-spin",
            )}
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          className={cn(
            "mr-0.5 grid h-[24px] flex-1 cursor-pointer place-items-center rounded-full text-white/75 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-1 disabled:cursor-default",
            agentActive && "text-sky-300",
            agentState === "error" && "text-rose-300",
            isRecording && "text-capsule-accent",
            isBusy && "text-sky-200",
          )}
          onClick={onToggleAgent}
          disabled={agentDisabled}
          aria-label={agentLabel}
          aria-pressed={agentActive}
          title={progress ?? agentHint}
        >
          <VoiceCapsuleMeter
            active={agentActive}
            audioLevel={audioLevel}
            state={state}
          />
        </button>

        <span className="sr-only" aria-live="polite">
          {message}
        </span>
      </section>

      {placement && meetingPrompt}
      {recoveryVisible && recoverableTranscript && (
        <RecoveryTray
          transcript={recoverableTranscript}
          placement={placement}
          onClose={setRecovery}
        />
      )}
    </main>
  );
}

function RecoveryTray({
  transcript,
  placement,
  onClose,
}: {
  transcript: string;
  placement: VoiceCapsuleSizeModeResult | null;
  onClose: (outcome: RecoveryOutcome) => void;
}) {
  const [status, setStatus] = useState<RecoveryStatus>("idle");
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const busy = status === "copying";
  const copied = status === "copied";
  const paused = busy || (!copied && (hovered || focused));
  const compact = !placement;

  useEffect(() => {
    if (paused) return;
    const timeout = window.setTimeout(
      () => onClose(copied ? "copied" : "timedOut"),
      copied ? RECOVERY_SUCCESS_CLOSE_MS : RECOVERY_AUTO_CLOSE_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [copied, onClose, paused, status]);

  const copyText = async () => {
    setStatus("copying");
    try {
      await navigator.clipboard.writeText(transcript);
      setStatus("copied");
    } catch {
      setStatus("copyFailed");
    }
  };

  const openVaak = async () => {
    try {
      await openMainWindow();
      onClose("dismissed");
    } catch {
      setStatus("openFailed");
    }
  };

  const StatusIcon = copied ? ClipboardCheckIcon : TextCursorInputIcon;
  const ActionIcon = busy ? Loader2Icon : copied ? CheckIcon : CopyIcon;
  const copyLabel = busy ? "Copying…" : copied ? "Copied" : "Copy text";
  const { title, hint } = getRecoveryMessage(status);

  return (
    <div
      role="dialog"
      aria-labelledby="recovery-title"
      aria-describedby="recovery-hint"
      data-side={placement?.popupPlacement}
      className={cn(
        "relative flex overflow-hidden bg-popover text-popover-foreground ring-1 ring-border/80 shadow-sm",
        compact
          ? "h-[30px] w-[50px] items-center rounded-full"
          : "mx-[3px] w-[calc(100%-6px)] flex-col gap-3.5 rounded-[16px] p-4",
      )}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <div
        className={cn("flex items-center gap-2.5", compact && "sr-only")}
        aria-live="polite"
      >
        <div
          className={cn(
            "grid size-10 shrink-0 place-items-center rounded-[11px]",
            copied
              ? "bg-emerald-300/10 text-emerald-300"
              : "bg-primary/15 text-capsule-accent",
          )}
        >
          <StatusIcon className="size-5" aria-hidden="true" />
        </div>
        <div>
          <h2
            id="recovery-title"
            className="text-[15px] leading-5 font-semibold tracking-tight"
          >
            {title}
          </h2>
          <p
            id="recovery-hint"
            className="mt-1 text-[12.5px] leading-5 text-muted-foreground"
          >
            {hint}
          </p>
        </div>
      </div>
      <div className={cn("flex items-center gap-2", !compact && "w-full")}>
        <Button
          type="button"
          size="sm"
          className={cn(
            "rounded-[9px] bg-capsule-accent font-semibold text-background hover:bg-capsule-accent-hover disabled:opacity-100",
            compact ? "ml-0.5 size-[24px] rounded-full p-0" : "h-10 flex-1",
            copied && "bg-emerald-300",
          )}
          onClick={copyText}
          disabled={busy || copied}
          title={compact ? copyLabel : undefined}
        >
          <ActionIcon
            className={cn("size-4", busy && "motion-safe:animate-spin")}
            aria-hidden="true"
          />
          <span className={compact ? "sr-only" : undefined}>{copyLabel}</span>
        </Button>
        {!compact && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-10 gap-1 rounded-[9px] text-popover-foreground/85 dark:hover:bg-white/10"
            onClick={openVaak}
            disabled={busy}
          >
            Open Vaak
            <ArrowUpRightIcon className="size-4" aria-hidden="true" />
          </Button>
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        className={cn(
          "rounded-full text-muted-foreground hover:text-popover-foreground dark:hover:bg-white/10",
          compact ? "size-[24px]" : "absolute top-2 right-2",
        )}
        onClick={() => onClose(copied ? "copied" : "dismissed")}
      >
        <XIcon className="size-4" aria-hidden="true" />
      </Button>
      {!paused && !copied && !compact && (
        <span
          key={status}
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-capsule-accent/65 motion-safe:animate-[capsule-countdown_linear_forwards]"
          style={{ animationDuration: `${RECOVERY_AUTO_CLOSE_MS}ms` }}
        />
      )}
    </div>
  );
}

function getRecoveryMessage(status: RecoveryStatus) {
  const shortcut = (
    <kbd className="rounded border border-white/15 bg-white/5 px-1 font-sans text-[11px] font-medium text-popover-foreground">
      {currentDesktopPlatform() === "macos" ? "⌘V" : "Ctrl+V"}
    </kbd>
  );

  switch (status) {
    case "copied":
      return { title: "Ready to paste", hint: <>Press {shortcut} in your app.</> };
    case "copyFailed":
      return { title: "Couldn’t copy text", hint: "Try again or open Vaak." };
    case "openFailed":
      return { title: "Couldn’t open Vaak", hint: "You can still copy your text." };
    default:
      return {
        title: "Couldn’t insert text",
        hint: <>Copy it, then paste with {shortcut}.</>,
      };
  }
}

function VoiceCapsuleMeter({
  active,
  audioLevel,
  state,
}: {
  active: boolean;
  audioLevel: number;
  state: DictationLifecycleState;
}) {
  const recording = state === "recording";
  const busy = state === "transcribing" || state === "inserting";
  const label = recording
    ? "Recording wave"
    : state === "transcribing"
      ? "Transcribing audio"
      : state === "inserting"
        ? "Inserting text"
        : undefined;

  return (
    <span
      className={cn(
        "flex items-center gap-[2px]",
        (active || busy) && "voice-wave-active",
      )}
      aria-label={label}
      aria-hidden={!label}
    >
      {[5, 13, 9, 6].map((height) => (
        <span
          key={height}
          className="voice-wave-bar"
          style={{ height: recording ? 3 + audioLevel * height : height }}
        />
      ))}
    </span>
  );
}

function compactModeForRecovery({
  popupPlacement: side,
  popupHorizontalPlacement: horizontalPlacement,
}: VoiceCapsuleSizeModeResult) {
  if (side === "above" && horizontalPlacement === "right") {
    return "compactFromRecoveryAboveRight";
  }

  if (horizontalPlacement === "right") {
    return "compactFromRecoveryRight";
  }

  if (side === "above") {
    return "compactFromRecoveryAbove";
  }

  return "compact";
}
