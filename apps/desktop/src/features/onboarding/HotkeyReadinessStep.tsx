import { useEffect, useState, type KeyboardEvent } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  KeyboardIcon,
  RefreshCcwIcon,
} from "lucide-react";

import { ShortcutKeys } from "./components/ShortcutKeys";
import { InputMeter } from "./components/InputMeter";
import { PermissionCallout } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDictationSession } from "@/features/dictation/hooks/useDictationSession";
import {
  alternateDictationShortcutLabel,
  currentDesktopPlatform,
  defaultHotkeyBindingsForPlatform,
  reservedCommandModifierLabel,
  shortcutFromModifierEvent,
  type DesktopPlatform,
} from "@/lib/desktop-hotkeys";
import { normalizeError } from "@/lib/errors";
import { saveDictationHotkey, type HotkeyBindings } from "@/lib/tauri";

import {
  OnboardingActionBar,
  OnboardingProgressHeader,
  OnboardingShell,
} from "./components";

type HotkeyReadinessStepProps = {
  managed?: boolean;
  error: string | null;
  onBack: () => void;
  onContinue: () => void;
};

export function HotkeyReadinessStep({
  managed = false,
  error,
  onBack,
  onContinue,
}: HotkeyReadinessStepProps) {
  const {
    activeMode,
    audioLevel = 0,
    deviceError,
    desktopHotkeysSupported,
    focusedFieldError,
    hasPermission,
    hotkeyBindings,
    recorderError,
    requestPermission,
    reset,
    status,
    tauriAvailable,
  } = useDictationSession({ processingEnabled: false });
  const [savedBindings, setSavedBindings] = useState<HotkeyBindings | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [draftShortcut, setDraftShortcut] = useState("");
  const [editorError, setEditorError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [testArmed, setTestArmed] = useState(false);
  const [hasSeenRecording, setHasSeenRecording] = useState(false);
  const [hotkeyVerified, setHotkeyVerified] = useState(false);
  const [desktopPlatform] = useState<DesktopPlatform>(() =>
    currentDesktopPlatform(),
  );
  const [defaultBindings] = useState<HotkeyBindings>(() =>
    defaultHotkeyBindingsForPlatform(desktopPlatform),
  );
  const reservedCommandModifier = reservedCommandModifierLabel(desktopPlatform);
  const bindings = savedBindings ?? hotkeyBindings;
  const shortcutLabel = formatHotkeyLabel(bindings.dictation);
  const combinedError =
    editorError ?? recorderError ?? focusedFieldError ?? deviceError ?? error;
  const runtimeWarning =
    !tauriAvailable
      ? "Global shortcuts are available only in the desktop app."
      : !desktopHotkeysSupported
        ? "Global shortcuts are not available on this platform yet."
        : null;
  const isListening =
    testArmed && activeMode === "dictation" && status === "recording";
  const isFailure = Boolean(combinedError) && testArmed && !isListening && !hotkeyVerified;
  const shortcutValidationError = validateShortcut(draftShortcut);
  const canSaveShortcut =
    Boolean(draftShortcut) && !shortcutValidationError && !isSaving;

  useEffect(() => {
    if (!testArmed || hotkeyVerified) {
      return;
    }

    if (activeMode === "dictation" && status === "recording") {
      setHasSeenRecording(true);
      return;
    }

    if (hasSeenRecording && status === "stopped") {
      setTestArmed(false);
      setHotkeyVerified(true);
    }
  }, [activeMode, hasSeenRecording, hotkeyVerified, status, testArmed]);

  const openEditor = () => {
    setDraftShortcut(bindings.dictation);
    setEditorError(null);
    setTestArmed(false);
    setIsEditing(true);
  };

  const closeEditor = () => {
    setDraftShortcut("");
    setEditorError(null);
    setIsEditing(false);
  };

  const startGuidedTest = () => {
    reset();
    setEditorError(null);
    setHotkeyVerified(false);
    setHasSeenRecording(false);
    setTestArmed(true);

    if (!hasPermission) {
      void requestPermission();
    }
  };

  const saveShortcut = async (shortcut: string) => {
    setIsSaving(true);
    setEditorError(null);

    try {
      const nextBindings = await saveDictationHotkey(shortcut);
      setSavedBindings(nextBindings);
      setHotkeyVerified(false);
      setHasSeenRecording(false);
      setTestArmed(false);
      setDraftShortcut("");
      setIsEditing(false);
    } catch (err) {
      setEditorError(normalizeError(err));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <OnboardingShell
      header={
        <OnboardingProgressHeader
          step={4}
          totalSteps={5}
          managed={managed}
          title="Set your hold-to-talk shortcut"
          description="Hold the keys together to speak. Release them when you’re done."
        />
      }
      footerHint="This test checks your shortcut and microphone without transcribing or inserting text."
    >
      <div className="overflow-hidden rounded-2xl border bg-card">
        <div className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              <p className="text-sm font-medium text-muted-foreground">Your shortcut</p>
              <ShortcutKeys shortcut={bindings.dictation} />
            </div>
            {!isEditing && (
              <Button type="button" variant="outline" size="sm" className="h-9" disabled={isListening} onClick={openEditor}>
                Change shortcut
              </Button>
            )}
          </div>
          {isEditing ? (
            <div className="mt-5 border-t pt-5">
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  Press a new shortcut
                </p>
                <p className="text-sm text-muted-foreground">
                  Use at least two modifier keys. Keep {reservedCommandModifier} free
                  so Vaak can derive the command shortcut separately.
                </p>
              </div>

              <Input
                aria-label="Press new shortcut"
                autoFocus
                readOnly
                className="mt-3"
                value={draftShortcut ? formatHotkeyLabel(draftShortcut) : ""}
                placeholder={`Hold ${formatHotkeyLabel(defaultBindings.dictation)} or ${alternateDictationShortcutLabel(
                  desktopPlatform,
                )}`}
                onKeyDown={handleShortcutKeyDown(
                  setDraftShortcut,
                  desktopPlatform,
                )}
              />

              {shortcutValidationError ? (
                <p className="mt-2 text-sm text-destructive" role="alert">
                  {shortcutValidationError}
                </p>
              ) : null}

              <OnboardingActionBar
                align="between"
                className="mt-4"
                primaryAction={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isSaving}
                    onClick={() => void saveShortcut(defaultBindings.dictation)}
                  >
                    <RefreshCcwIcon className="size-4" aria-hidden="true" />
                    Reset to default
                  </Button>
                }
                secondaryAction={
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSaving}
                      onClick={closeEditor}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canSaveShortcut}
                      onClick={() => void saveShortcut(draftShortcut)}
                    >
                      Save shortcut
                    </Button>
                  </>
                }
              />
            </div>
          ) : null}
        </div>

        {!isEditing && (
          <div className="mx-6 mb-6 flex items-start gap-4 rounded-xl bg-muted/50 p-5">
            {hotkeyVerified
              ? <CheckCircle2Icon className="size-6 shrink-0 text-emerald-600" aria-hidden />
              : <KeyboardIcon className="size-6 shrink-0 text-primary" aria-hidden />}
            <div className="flex-1 space-y-2" role="status">
              <h2 className="text-lg font-semibold tracking-tight">
                {hotkeyVerified ? "Shortcut test passed"
                  : isListening ? "Release the keys to finish"
                  : isFailure ? "That test did not finish"
                  : testArmed ? `Now hold ${shortcutLabel} and speak`
                  : "Try your shortcut"}
              </h2>
              {isListening && <InputMeter level={audioLevel} />}
              <p className="text-sm leading-relaxed text-muted-foreground">
                {hotkeyVerified ? "Vaak picked up your shortcut and captured audio. You’re ready to dictate."
                  : isListening ? "Listening…"
                  : isFailure ? combinedError
                  : testArmed && !hasPermission ? "Allow microphone access when prompted."
                  : testArmed ? "Say a few words, then release the keys."
                  : "Start the test below, then hold your shortcut and say a few words."}
              </p>
            </div>
          </div>
        )}
        {runtimeWarning && (
          <PermissionCallout tone="warning" title="Desktop runtime required">
            {runtimeWarning}
          </PermissionCallout>
        )}
        {combinedError && !isFailure && (
          <PermissionCallout tone="warning" title="Needs attention">
            {combinedError}
          </PermissionCallout>
        )}
        <div className="flex items-center justify-between gap-3 border-t px-6 py-4">
          <Button type="button" size="sm" className="h-9 px-4" variant="outline" disabled={isSaving || isListening} onClick={onBack}>
            <ArrowLeftIcon data-icon="inline-start" /> Back
          </Button>
          {!isEditing && !isListening && (hotkeyVerified ? (
            <Button type="button" size="sm" className="h-9 px-4" onClick={onContinue}>
              Continue <ArrowRightIcon data-icon="inline-end" />
            </Button>
          ) : testArmed && !isFailure ? (
            <Button type="button" size="sm" className="h-9 px-4" variant="outline" onClick={() => setTestArmed(false)}>
              Cancel test
            </Button>
          ) : (
            <Button type="button" size="sm" className="h-9 px-4" disabled={!!runtimeWarning} onClick={startGuidedTest}>
              {isFailure ? "Try again" : `Test with ${shortcutLabel}`}
            </Button>
          ))}
        </div>
      </div>
    </OnboardingShell>
  );
}

function handleShortcutKeyDown(
  setDraftShortcut: (shortcut: string) => void,
  desktopPlatform: DesktopPlatform,
) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    const nextShortcut = shortcutFromModifierEvent(event, desktopPlatform);
    if (nextShortcut) {
      setDraftShortcut(nextShortcut);
    }
  };
}

function validateShortcut(shortcut: string) {
  if (!shortcut) {
    return null;
  }

  const parts = shortcut.split("+").filter(Boolean);

  if (parts.length < 2) {
    return "Use at least two modifier keys.";
  }

  if (parts.includes("Alt") || parts.includes("Option")) {
    return `${parts.includes("Option") ? "Option" : "Alt"} stays reserved for the command shortcut.`;
  }

  return null;
}

function formatHotkeyLabel(shortcut: string) {
  return shortcut.replace(/\+/g, " + ");
}
