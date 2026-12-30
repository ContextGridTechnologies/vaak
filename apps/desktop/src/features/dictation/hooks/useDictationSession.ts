import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";

import { useAudioRecorder } from "@/hooks/useAudioRecorder";
import { useMicrophoneSelection } from "@/hooks/useMicrophoneSelection";
import { analytics } from "@/lib/analytics/browser";
import {
  currentDesktopPlatform,
  defaultHotkeyBindingsForPlatform,
  desktopHotkeysSupported as desktopHotkeysSupportedOn,
} from "@/lib/desktop-hotkeys";
import { normalizeError } from "@/lib/errors";
import { effectiveLanguage, recognitionLanguage } from "../dictationLanguage";
import { createManagedLiveUpload } from "@/lib/tauri/cloud";
import {
  captureDictationTarget,
  cleanupAssemblyAiStreamingSessions,
  cleanupDeepgramStreamingSessions,
  cleanupElevenLabsStreamingSessions,
  cleanupSmallestStreamingSessions,
  getHotkeyBindings,
  getDictationProfile,
  getSelectedSpeechProvider,
  getSystemSettings,
  type DictationLanguage,
  type DictationMode,
  type FocusedFieldInfo,
  type HotkeyBindings,
  isTauriRuntime,
  listenToTauriEvent,
  sendAssemblyAiStreamingAudio,
  sendDeepgramStreamingAudio,
  sendElevenLabsStreamingAudio,
  sendSmallestStreamingAudio,
  type SessionHotkeyEvent,
  SPEECH_PROVIDER_CHANGED_EVENT,
  SYSTEM_SETTINGS_CHANGED_EVENT,
  startAssemblyAiStreamingSession,
  startDeepgramStreamingSession,
  startElevenLabsStreamingSession,
  startSmallestStreamingSession,
  stopAssemblyAiStreamingSession,
  stopDeepgramStreamingSession,
  stopElevenLabsStreamingSession,
  stopSmallestStreamingSession,
  type ProviderTimelineEvent,
  type SpeechProviderId,
  type StreamingProviderEvent,
  type StreamingProviderId,
} from "@/lib/tauri";

type ActiveMode = "idle" | "dictation" | "command";
type DictationTrigger = "hotkey" | "manual" | null;

const HOTKEY_STOP_TAIL_MS = 250;
const MANAGED_STOP_TAIL_MS = 150;
const DEFAULT_DICTATION_MODE: DictationMode = "streaming";
const STREAMING_PROVIDER_PROFILES = {
  assemblyai: {
    frameBytes: 1_600,
    label: "AssemblyAI",
    start: startAssemblyAiStreamingSession,
    send: sendAssemblyAiStreamingAudio,
    stop: stopAssemblyAiStreamingSession,
    cleanup: cleanupAssemblyAiStreamingSessions,
  },
  deepgram: {
    frameBytes: 3_200,
    label: "Deepgram",
    start: startDeepgramStreamingSession,
    send: sendDeepgramStreamingAudio,
    stop: stopDeepgramStreamingSession,
    cleanup: cleanupDeepgramStreamingSessions,
  },
  elevenlabs: {
    frameBytes: 3_200,
    label: "ElevenLabs",
    start: startElevenLabsStreamingSession,
    send: sendElevenLabsStreamingAudio,
    stop: stopElevenLabsStreamingSession,
    cleanup: cleanupElevenLabsStreamingSessions,
  },
  smallest: {
    frameBytes: 4_096,
    label: "Smallest AI",
    start: startSmallestStreamingSession,
    send: sendSmallestStreamingAudio,
    stop: stopSmallestStreamingSession,
    cleanup: cleanupSmallestStreamingSessions,
  },
} satisfies Record<
  StreamingProviderId,
  {
    frameBytes: number;
    label: string;
    start: (input: {
      onEvent: (event: StreamingProviderEvent) => void;
    }) => Promise<{ providerEvents?: ProviderTimelineEvent[] }>;
    send: (audioBytes: Uint8Array) => Promise<{ droppedFrames: number }>;
    stop: () => Promise<boolean>;
    cleanup: () => Promise<boolean>;
  }
>;

export function useDictationSession({
  enabled = true,
  processingEnabled = true,
}: {
  enabled?: boolean;
  processingEnabled?: boolean;
} = {}) {
  const tauriAvailable = isTauriRuntime();
  const {
    activeMicrophone: probedActiveMicrophone,
    devices,
    isLoading,
    hasPermission,
    error: deviceError,
    refresh,
    requestMicrophoneAccess,
    isManualUnavailable,
    manualUnavailableMessage,
    selectManual,
    selectSystem,
    selection,
  } = useMicrophoneSelection();
  const [restartOnStop, setRestartOnStop] = useState(false);
  const [focusedField, setFocusedField] = useState<FocusedFieldInfo | null>(
    null,
  );
  const [focusedFieldError, setFocusedFieldError] = useState<string | null>(
    null,
  );
  const [hotkeyBindings, setHotkeyBindings] = useState<HotkeyBindings>(() =>
    defaultHotkeyBindingsForPlatform(),
  );
  const [activeMode, setActiveMode] = useState<ActiveMode>("idle");
  const [completedMode, setCompletedMode] = useState<ActiveMode | null>(null);
  const [dictationTrigger, setDictationTrigger] =
    useState<DictationTrigger>(null);
  const [recordingStartedAt, setRecordingStartedAt] = useState<string | null>(
    null,
  );
  const [recordingEndedAt, setRecordingEndedAt] = useState<string | null>(null);
  const [streamingError, setStreamingError] = useState<string | null>(null);
  const [streamingProviderEvents, setStreamingProviderEvents] = useState<
    ProviderTimelineEvent[]
  >([]);
  const [streamingTranscript, setStreamingTranscript] = useState<string | null>(
    null,
  );
  const selectedDeviceId =
    selection.mode === "manual" ? selection.deviceId : "system";
  const lastDeviceIdRef = useRef<string>("system");
  const hotkeyStopTimerRef = useRef<ReturnType<
    typeof globalThis.setTimeout
  > | null>(null);
  const streamingStartedRef = useRef(false);
  const streamingStartPromiseRef = useRef<Promise<void> | null>(null);
  const streamingFailedRef = useRef(false);
  const streamingQueueRef = useRef<Uint8Array[]>([]);
  const streamingPendingPcmRef = useRef<Uint8Array>(new Uint8Array(0));
  const streamingFinalTurnsRef = useRef<Map<number, string>>(new Map());
  const streamingProviderRef = useRef<StreamingProviderId | null>(null);
  const streamingStartingProviderRef = useRef<StreamingProviderId | null>(null);
  const streamingGenerationRef = useRef(0);
  const [capture, setCapture] = useState<{ provider: SpeechProviderId | null; mode: DictationMode; language: DictationLanguage } | null>(null);
  const captureRef = useRef(capture);
  const stoppedRef = useRef(false);
  const selectedSpeechProviderRef = useRef<SpeechProviderId | null>(null);
  const settingsReadRef = useRef<Promise<void> | null>(null);
  const languageRef = useRef<DictationLanguage>("default");
  const dictationModeRef = useRef<DictationMode>(DEFAULT_DICTATION_MODE);
  const streamingSuppressedRef = useRef(false);
  const enabledRef = useRef(enabled);
  const startFailureCapturedRef = useRef(false);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  const captureAttempt = useCallback(
    (trigger: Exclude<DictationTrigger, null>) => {
      if (!processingEnabled) {
        return;
      }
      startFailureCapturedRef.current = false;
      analytics.capture("dictation_attempted", {
        trigger,
      });
    },
    [processingEnabled],
  );

  const captureStartFailure = useCallback(
    (
      trigger: Exclude<DictationTrigger, null>,
      stage: "focus" | "recording",
      code:
        | "focus_target_unavailable"
        | "microphone_unavailable"
        | "recording_failed",
    ) => {
      if (!processingEnabled || startFailureCapturedRef.current) {
        return;
      }
      startFailureCapturedRef.current = true;
      analytics.capture("dictation_failed", {
        error_code: code,
        error_stage: stage,
        provider_id: selectedSpeechProviderRef.current ?? "unknown",
        trigger,
      });
    },
    [processingEnabled],
  );

  const appendStreamingEvents = useCallback((events?: ProviderTimelineEvent[]) => {
    if (!events || events.length === 0) {
      return;
    }
    setStreamingProviderEvents((current) => [...current, ...events]);
  }, []);

  const managedLiveRef = useRef<ReturnType<typeof createManagedLiveUpload> | null>(null);
  const [managedLive, setManagedLive] = useState(managedLiveRef.current);

  const resetStreamingState = useCallback(() => {
    const cancelled = managedLiveRef.current?.cancel();
    managedLiveRef.current = null;
    setManagedLive(null);
    streamingGenerationRef.current += 1;
    streamingStartedRef.current = false;
    streamingStartPromiseRef.current = null;
    streamingFailedRef.current = false;
    streamingQueueRef.current = [];
    streamingPendingPcmRef.current = new Uint8Array(0);
    streamingFinalTurnsRef.current = new Map();
    streamingProviderRef.current = null;
    streamingStartingProviderRef.current = null;
    setStreamingError(null);
    setStreamingProviderEvents([]);
    setStreamingTranscript(null);
    return cancelled;
  }, []);

  const cleanupStreamingSessions = useCallback(async () => {
    await Promise.all(
      Object.values(STREAMING_PROVIDER_PROFILES).map((profile) =>
        profile.cleanup().catch(() => false),
      ),
    );
  }, []);

  const failStreaming = useCallback((err: unknown) => {
    streamingStartedRef.current = false;
    streamingStartPromiseRef.current = null;
    streamingFailedRef.current = true;
    streamingQueueRef.current = [];
    streamingPendingPcmRef.current = new Uint8Array(0);
    streamingProviderRef.current = null;
    streamingStartingProviderRef.current = null;
    setStreamingError(normalizeError(err));
  }, []);

  const ensureStreamingStarted = useCallback(async (provider: StreamingProviderId) => {
    if (streamingStartedRef.current) {
      return;
    }
    if (streamingStartPromiseRef.current) {
      await streamingStartPromiseRef.current;
      return;
    }

    const profile = STREAMING_PROVIDER_PROFILES[provider];
    const streamingGeneration = streamingGenerationRef.current;
    streamingStartingProviderRef.current = provider;
    const language = captureRef.current?.language;
    const startPromise = profile.start({
      language: language && language !== "default" ? recognitionLanguage(provider, language) : undefined,
      onEvent: (event) => {
        if (streamingGeneration !== streamingGenerationRef.current) {
          return;
        }
        appendStreamingEvents(event.providerEvents);
        if (event.eventType === "final" && event.text?.trim()) {
          const turnOrder = streamingFinalTurnOrder(
            event,
            streamingFinalTurnsRef.current.size,
          );
          streamingFinalTurnsRef.current.set(turnOrder, event.text.trim());
          setStreamingTranscript(
            Array.from(streamingFinalTurnsRef.current.entries())
              .sort(([left], [right]) => left - right)
              .map(([, text]) => text)
              .join(" ")
              .trim(),
          );
        }
        if (event.eventType === "terminated") {
          streamingStartedRef.current = false;
          streamingProviderRef.current = null;
          streamingStartingProviderRef.current = null;
        }
        if (event.eventType === "error") {
          failStreaming(`${profile.label} streaming failed`);
        }
      },
    })
      .then((result) => {
        if (streamingGeneration !== streamingGenerationRef.current) {
          return;
        }
        appendStreamingEvents(result.providerEvents);
        streamingStartedRef.current = true;
        streamingProviderRef.current = provider;
      })
      .catch((err) => {
        if (streamingGeneration !== streamingGenerationRef.current) {
          return;
        }
        failStreaming(err);
      })
      .finally(() => {
        if (streamingGeneration !== streamingGenerationRef.current) {
          return;
        }
        streamingStartPromiseRef.current = null;
        streamingStartingProviderRef.current = null;
      });
    streamingStartPromiseRef.current = startPromise;
    await startPromise;
  }, [appendStreamingEvents, failStreaming]);

  const sendStreamingFrame = useCallback(async (
    provider: StreamingProviderId,
    chunk: Uint8Array,
  ) => {
    const profile = STREAMING_PROVIDER_PROFILES[provider];
    const result = await profile.send(chunk);
    if (result.droppedFrames > 0) {
      throw new Error(
        `${profile.label} streaming dropped ${result.droppedFrames} audio frame(s).`,
      );
    }
  }, []);

  const handlePcm16Chunk = useCallback(
    (chunk: Uint8Array) => {
      if (
        enabledRef.current &&
        processingEnabled &&
        (managedLiveRef.current || (captureRef.current?.provider ?? selectedSpeechProviderRef.current) === "vaak")
      ) {
        if (streamingSuppressedRef.current || !chunk.length) return;
        if (!managedLiveRef.current) {
          const language = recognitionLanguage("vaak", captureRef.current?.language);
          managedLiveRef.current = createManagedLiveUpload(language);
          setManagedLive(managedLiveRef.current);
        }
        managedLiveRef.current.send(chunk);
        return;
      }
      const provider =
        streamingProviderRef.current ??
        streamingStartingProviderRef.current ??
        streamingProviderForSettings(
          captureRef.current?.provider ?? selectedSpeechProviderRef.current,
          captureRef.current?.mode ?? dictationModeRef.current,
          processingEnabled,
        );
      if (
        streamingSuppressedRef.current ||
        !provider ||
        streamingFailedRef.current
      ) {
        return;
      }

      const profile = STREAMING_PROVIDER_PROFILES[provider];
      streamingQueueRef.current.push(
        ...appendStreamingFrames(chunk, streamingPendingPcmRef, profile.frameBytes),
      );
      const streamingGeneration = streamingGenerationRef.current;
      void ensureStreamingStarted(provider)
        .then(async () => {
          if (streamingGeneration !== streamingGenerationRef.current) {
            return;
          }
          if (!streamingStartedRef.current) {
            return;
          }
          const queued = streamingQueueRef.current.splice(0);
          for (const queuedChunk of queued) {
            if (streamingGeneration !== streamingGenerationRef.current) {
              return;
            }
            await sendStreamingFrame(provider, queuedChunk);
          }
        })
        .catch((err) => {
          if (streamingGeneration !== streamingGenerationRef.current) {
            return;
          }
          failStreaming(err);
        });
    },
    [
      ensureStreamingStarted,
      failStreaming,
      processingEnabled,
      sendStreamingFrame,
    ],
  );

  const flushStreamingAudio = useCallback(async (provider: StreamingProviderId) => {
    if (streamingFailedRef.current) {
      return;
    }

    const profile = STREAMING_PROVIDER_PROFILES[provider];
    const pending = streamingPendingPcmRef.current;
    if (pending.length > 0) {
      const padded = new Uint8Array(profile.frameBytes);
      padded.set(pending);
      streamingPendingPcmRef.current = new Uint8Array(0);
      streamingQueueRef.current.push(padded);
    }

    await ensureStreamingStarted(provider);
    if (!streamingStartedRef.current) {
      return;
    }

    const queued = streamingQueueRef.current.splice(0);
    for (const queuedChunk of queued) {
      await sendStreamingFrame(provider, queuedChunk);
    }
  }, [
    ensureStreamingStarted,
    sendStreamingFrame,
  ]);

  const stopStreaming = useCallback(async () => {
    // The dictation loop completes managed uploads after saving the recovery ID.
    if (managedLiveRef.current) return;
    const provider =
      streamingProviderRef.current ??
      streamingStartingProviderRef.current ??
      streamingProviderForSettings(
        captureRef.current?.provider ?? selectedSpeechProviderRef.current,
        captureRef.current?.mode ?? dictationModeRef.current,
        processingEnabled,
      );
    if (!provider) {
      return;
    }

    const streamingGeneration = streamingGenerationRef.current;
    try {
      await flushStreamingAudio(provider);
      if (streamingGeneration !== streamingGenerationRef.current) {
        return;
      }
      await STREAMING_PROVIDER_PROFILES[provider].stop();
      if (streamingGeneration !== streamingGenerationRef.current) {
        return;
      }
      streamingProviderRef.current = null;
    } catch (err) {
      if (streamingGeneration !== streamingGenerationRef.current) {
        return;
      }
      setStreamingError(normalizeError(err));
    }
  }, [flushStreamingAudio, processingEnabled]);

  const detachAndStopStreaming = useCallback(() => {
    const provider =
      streamingProviderRef.current ??
      streamingStartingProviderRef.current ??
      streamingProviderForSettings(
        captureRef.current?.provider ?? selectedSpeechProviderRef.current,
        captureRef.current?.mode ?? dictationModeRef.current,
        processingEnabled,
      );
    const detachedStreamingGeneration = streamingGenerationRef.current;
    void resetStreamingState();
    if (!provider) {
      return;
    }

    void STREAMING_PROVIDER_PROFILES[provider].stop().catch((err) => {
      if (detachedStreamingGeneration !== streamingGenerationRef.current) {
        return;
      }
      setStreamingError(normalizeError(err));
    });
  }, [processingEnabled, resetStreamingState]);

  const {
    status,
    error,
    audioBlob,
    audioUrl,
    audioLevel,
    captureAnalysis,
    elapsedMs,
    activeMicrophone: recordingActiveMicrophone,
    startupMetrics,
    prepare,
    start,
    stop,
    reset,
  } = useAudioRecorder({
    microphoneSelection: selection,
    onPcm16Chunk: handlePcm16Chunk,
  });

  const isRecording = status === "recording";
  const statusLabel = getStatusLabel(status);
  const durationLabel = elapsedMs > 0 ? formatDuration(elapsedMs) : "0.0s";

  useEffect(() => {
    if (error && dictationTrigger) {
      if (dictationTrigger === "manual" && status === "error") {
        setActiveMode((mode) => (mode === "dictation" ? "idle" : mode));
      }
      void managedLiveRef.current?.cancel();
      captureStartFailure(dictationTrigger, "recording", "recording_failed");
    }
  }, [captureStartFailure, dictationTrigger, error, status]);

  const deviceOptions = useMemo(
    () => devices.filter((device) => device.deviceId !== "default"),
    [devices],
  );
  const selectedDevice = deviceOptions.find(
    (device) => device.deviceId === selectedDeviceId,
  );
  const selectedLabel =
    recordingActiveMicrophone?.label ??
    probedActiveMicrophone?.label ??
    (selection.mode === "system"
      ? "OS default microphone"
      : selectedDevice?.label || "Unavailable microphone");
  const desktopPlatform = useMemo(currentDesktopPlatform, []);
  const isWindows = desktopPlatform === "windows";
  const desktopHotkeysSupported = desktopHotkeysSupportedOn(desktopPlatform);

  const clearPendingHotkeyStop = useCallback(() => {
    if (hotkeyStopTimerRef.current !== null) {
      globalThis.clearTimeout(hotkeyStopTimerRef.current);
      hotkeyStopTimerRef.current = null;
    }
  }, []);

  const startWithFocusCapture = useCallback(
    async (
      knownField?: FocusedFieldInfo | null,
      trigger: Exclude<DictationTrigger, null> = "manual",
    ) => {
      if (!enabled) {
        return;
      }

      clearPendingHotkeyStop();
      setFocusedFieldError(null);
      setCompletedMode(null);
      // A settings change applies to the next recording, including its batch fallback.
      const selected = selectedSpeechProviderRef.current;
      const pendingSettings = settingsReadRef.current;
      const initialMode = dictationModeRef.current;
      const initialLanguage = languageRef.current;
      stoppedRef.current = false;
      const cancellation = resetStreamingState();
      const generation = streamingGenerationRef.current;
      const isCurrent = () =>
        enabledRef.current && generation === streamingGenerationRef.current;
      const canStart = () => isCurrent() && !stoppedRef.current;
      await Promise.all([cancellation, cleanupStreamingSessions(), pendingSettings]);
      if (!canStart()) return;
      if (processingEnabled && !selected && !selectedSpeechProviderRef.current) {
        const saved = await getSelectedSpeechProvider().catch(() => null);
        if (!canStart()) return;
        selectedSpeechProviderRef.current ??= saved;
      }
      const provider = selected ?? selectedSpeechProviderRef.current;
      if (processingEnabled && !provider) {
        setActiveMode("idle");
        setFocusedFieldError("Could not read your speech provider. Check Settings and try again.");
        captureStartFailure(trigger, "recording", "recording_failed");
        return;
      }
      let mode = pendingSettings ? dictationModeRef.current : initialMode;
      let language = pendingSettings ? languageRef.current : initialLanguage;
      // Some providers offer both batch-only and realtime models.
      if (processingEnabled && provider &&
          (language !== "default" || streamingProviderForSettings(provider, mode, true))) {
        const profile = await getDictationProfile(provider).catch(() => null);
        if (!canStart()) return;
        language = effectiveLanguage(language, profile?.languages ?? []);
        if (profile?.batchOnly) mode = "standard";
      }
      captureRef.current = { provider, mode, language };
      setCapture(captureRef.current);
      streamingSuppressedRef.current = false;
      setDictationTrigger(trigger);
      setRecordingStartedAt(new Date().toISOString());
      setRecordingEndedAt(null);
      if (isManualUnavailable) {
        setActiveMode("idle");
        setFocusedFieldError(
          manualUnavailableMessage ??
            "Selected microphone is unavailable. Choose another device or switch to automatic mode.",
        );
        captureStartFailure(trigger, "recording", "microphone_unavailable");
        return;
      }

      if (!processingEnabled || knownField) {
        setFocusedField(knownField ?? null);
        try {
          await start();
        } catch (err) {
          if (isCurrent()) {
            if (trigger === "manual") setActiveMode("idle");
            setFocusedFieldError(`Recording failed: ${normalizeError(err)}`);
            captureStartFailure(trigger, "recording", "recording_failed");
          }
        }
        return;
      }

      const target = captureDictationTarget();
      // Managed capture sends audio outside the device as soon as it starts.
      const requiresTarget = provider === "vaak";
      const [fieldResult, recordingResult] = await Promise.allSettled([
        target,
        requiresTarget
          ? target.then(
              () => (canStart() ? start() : undefined),
              () => undefined,
            )
          : start(),
      ]);

      if (!isCurrent()) {
        return;
      }

      // Manual starts have no key-up event to release the capsule. Other
      // providers can be recording even when the focus lookup failed.
      const neverStarted = recordingResult.status === "rejected" ||
        (requiresTarget && fieldResult.status === "rejected");
      if (trigger === "manual" && neverStarted) {
        setActiveMode("idle");
      }

      if (fieldResult.status === "fulfilled") {
        setFocusedField(fieldResult.value);
      } else {
        setFocusedField(null);
        setFocusedFieldError(normalizeError(fieldResult.reason));
      }

      if (recordingResult.status === "rejected") {
        captureStartFailure(trigger, "recording", "recording_failed");
        setFocusedFieldError((current) => {
          const recordingError = normalizeError(recordingResult.reason);
          return current
            ? `${current} Recording failed: ${recordingError}`
            : `Recording failed: ${recordingError}`;
        });
      } else if (fieldResult.status === "rejected") {
        captureStartFailure(trigger, "focus", "focus_target_unavailable");
      }
    },
    [
      clearPendingHotkeyStop,
      enabled,
      isManualUnavailable,
      manualUnavailableMessage,
      processingEnabled,
      cleanupStreamingSessions,
      captureStartFailure,
      resetStreamingState,
      start,
    ],
  );

  const stopHotkeyRecording = useCallback(
    (mode: ActiveMode) => {
      if (!enabled) {
        return;
      }

      stoppedRef.current = true;
      setCompletedMode(mode);
      setActiveMode("idle");
      clearPendingHotkeyStop();
      const tailMs =
        mode === "dictation" && (captureRef.current?.provider ?? selectedSpeechProviderRef.current) === "vaak"
          ? MANAGED_STOP_TAIL_MS
          : HOTKEY_STOP_TAIL_MS;
      hotkeyStopTimerRef.current = globalThis.setTimeout(() => {
        setRecordingEndedAt(new Date().toISOString());
        stop();
        void stopStreaming();
        hotkeyStopTimerRef.current = null;
      }, tailMs);
    },
    [clearPendingHotkeyStop, enabled, stop, stopStreaming],
  );

  const startManualDictation = useCallback(async () => {
    if (!enabled) {
      return;
    }

    streamingSuppressedRef.current = false;
    setActiveMode("dictation");
    captureAttempt("manual");
    await startWithFocusCapture(undefined, "manual");
  }, [captureAttempt, enabled, startWithFocusCapture]);

  const stopManualRecording = useCallback(() => {
    if (!enabled) {
      return;
    }

    clearPendingHotkeyStop();
    stoppedRef.current = true;
    setCompletedMode("dictation");
    streamingSuppressedRef.current = false;
    setActiveMode("idle");
    setRecordingEndedAt(new Date().toISOString());
    stop();
    void stopStreaming();
  }, [clearPendingHotkeyStop, enabled, stop, stopStreaming]);

  const selectDevice = useCallback((value: string) => {
    if (value === "default" || value === "system") {
      void selectSystem();
      return;
    }
    void selectManual(value);
  }, [selectManual, selectSystem]);

  useEffect(() => {
    if (!enabled || !desktopHotkeysSupported || !tauriAvailable) {
      return;
    }

    let cancelled = false;
    const loadBindings = async () => {
      try {
        const bindings = await getHotkeyBindings();
        if (!cancelled) {
          setHotkeyBindings(bindings);
        }
      } catch {
        // Keep defaults when bindings cannot be loaded.
      }
    };

    void loadBindings();

    return () => {
      cancelled = true;
    };
  }, [desktopHotkeysSupported, enabled, tauriAvailable]);

  useEffect(() => {
    if (!enabled || !processingEnabled) {
      return;
    }

    let disposed = false;
    let unlistenProvider: (() => void) | undefined;
    let unlistenSettings: (() => void) | undefined;
    selectedSpeechProviderRef.current = null;
    dictationModeRef.current = DEFAULT_DICTATION_MODE;
    languageRef.current = "default";
    let settingsChanged = false;
    // A startup read can finish after the user has already changed settings.
    void getSelectedSpeechProvider().then(provider => {
      if (!disposed) selectedSpeechProviderRef.current ??= provider;
    }).catch(() => {}); // Retried before opening the microphone.
    settingsReadRef.current = getSystemSettings().then(settings => {
      if (!disposed && !settingsChanged) {
        dictationModeRef.current = settings.dictationMode;
        languageRef.current = settings.dictationLanguage ?? "default";
      }
    }).catch(() => {}).finally(() => {
      if (!disposed) settingsReadRef.current = null;
    });
    void listenToTauriEvent<SpeechProviderId>(
      SPEECH_PROVIDER_CHANGED_EVENT,
      (event) => {
        if (disposed) {
          return;
        }
        selectedSpeechProviderRef.current = event.payload;
      },
    ).then((detach) => {
      if (disposed) {
        detach();
        return;
      }
      unlistenProvider = detach;
    });
    void listenToTauriEvent<Awaited<ReturnType<typeof getSystemSettings>>>(
      SYSTEM_SETTINGS_CHANGED_EVENT,
      (event) => {
        if (disposed) {
          return;
        }
        settingsChanged = true;
        settingsReadRef.current = null;
        languageRef.current = event.payload.dictationLanguage ?? "default";
        dictationModeRef.current = event.payload.dictationMode;
      },
    ).then((detach) => {
      if (disposed) {
        detach();
        return;
      }
      unlistenSettings = detach;
    });

    return () => {
      disposed = true;
      unlistenProvider?.();
      unlistenSettings?.();
    };
  }, [enabled, processingEnabled]);

  useEffect(() => {
    if (enabled && processingEnabled) {
      return;
    }

    clearPendingHotkeyStop();
    setRestartOnStop(false);
    if (!enabled) {
      setActiveMode("idle");
      streamingSuppressedRef.current = false;
      if (isRecording) {
        stop();
      }
    }
    detachAndStopStreaming();
  }, [
    clearPendingHotkeyStop,
    detachAndStopStreaming,
    enabled,
    isRecording,
    processingEnabled,
    stop,
  ]);

  useEffect(() => {
    if (!enabled || !hasPermission || isManualUnavailable) {
      return;
    }

    void prepare();
  }, [enabled, hasPermission, isManualUnavailable, prepare]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    if (lastDeviceIdRef.current === selectedDeviceId) {
      return;
    }
    lastDeviceIdRef.current = selectedDeviceId;
    if (isRecording) {
      clearPendingHotkeyStop();
      setRestartOnStop(true);
      detachAndStopStreaming();
      stop();
    }
  }, [
    clearPendingHotkeyStop,
    detachAndStopStreaming,
    enabled,
    selectedDeviceId,
    isRecording,
    stop,
  ]);

  useEffect(() => {
    if (enabled && restartOnStop && status === "stopped") {
      setRestartOnStop(false);
      if (!isManualUnavailable) {
        void start();
      }
    }
  }, [enabled, isManualUnavailable, restartOnStop, start, status]);

  useEffect(() => {
    if (!enabled || !desktopHotkeysSupported || !tauriAvailable) {
      return;
    }

    let disposed = false;
    let unlisten: (() => void) | undefined;
    const register = async () => {
      const detach = await listenToTauriEvent<SessionHotkeyEvent>(
        "vaak://session-hotkey",
        async (event) => {
          const payload = event.payload;

          if (payload.mode === "dictation") {
              if (payload.phase === "start") {
                captureAttempt("hotkey");
                streamingSuppressedRef.current = false;
                setActiveMode("dictation");
                if (payload.field) {
                  await startWithFocusCapture(payload.field, "hotkey");
                } else if (!processingEnabled) {
                  await startWithFocusCapture(null, "hotkey");
                } else {
                  setFocusedField(null);
                  setFocusedFieldError(
                  payload.error || "No writable text field found for dictation.",
                );
                  captureStartFailure(
                    "hotkey",
                    "focus",
                    "focus_target_unavailable",
                  );
              }
              return;
            }

            if (payload.phase === "stop") {
              stopHotkeyRecording("dictation");
              return;
            }
          }

          if (payload.mode === "command") {
            if (payload.phase === "start") {
              clearPendingHotkeyStop();
              streamingSuppressedRef.current = true;
              const cancellation = resetStreamingState();
              setActiveMode("command");
              setFocusedFieldError(null);
              setFocusedField(null);
              await Promise.all([cancellation, cleanupStreamingSessions()]);
              if (!enabledRef.current) {
                return;
              }
              try {
                await start();
              } catch (err) {
                if (enabledRef.current) {
                  setFocusedFieldError(
                    `Recording failed: ${normalizeError(err)}`,
                  );
                }
              }
              return;
            }

            if (payload.phase === "stop") {
              stopHotkeyRecording("command");
            }
          }
        },
      );

      if (disposed) {
        detach();
        return;
      }
      unlisten = detach;
    };

    void register();

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [
    captureAttempt,
    captureStartFailure,
    desktopHotkeysSupported,
    start,
    startWithFocusCapture,
    cleanupStreamingSessions,
    clearPendingHotkeyStop,
    enabled,
    processingEnabled,
    resetStreamingState,
    stopHotkeyRecording,
    tauriAvailable,
  ]);

  useEffect(() => {
    return () => {
      void managedLiveRef.current?.cancel();
      clearPendingHotkeyStop();
      void cleanupStreamingSessions().catch(() => {});
    };
  }, [cleanupStreamingSessions, clearPendingHotkeyStop]);

  return {
    activeMode,
    audioBlob,
    audioLevel,
    audioUrl,
    captureAnalysis,
    completedMode,
    deviceError,
    deviceOptions,
    durationLabel,
    fallbackNotice: manualUnavailableMessage,
    focusedField,
    focusedFieldError,
    hasPermission,
    hotkeyBindings,
    isLoading,
    isRecording,
    isWindows,
    desktopHotkeysSupported,
    processingEnabled,
    dictationTrigger,
    recorderError: error,
    recordingMetrics: startupMetrics,
    recordingEndedAt,
    recordingStartedAt,
    streamingError,
    streamingProviderEvents,
    streamingTranscript,
    managedLive,
    captureProvider: capture?.provider ?? null,
    captureMode: capture?.mode ?? DEFAULT_DICTATION_MODE,
    captureLanguage: capture?.language ?? "default",
    refresh,
    requestPermission: requestMicrophoneAccess,
    reset,
    selectedDeviceId,
    selectedLabel,
    selection,
    selectManual,
    selectDevice,
    selectSystem,
    startManualDictation,
    status,
    statusLabel,
    stopManualRecording,
    tauriAvailable,
  };
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 100) / 10;
  return `${seconds.toFixed(1)}s`;
}

function getStatusLabel(status: "idle" | "recording" | "stopped" | "error") {
  switch (status) {
    case "recording":
      return "Recording";
    case "stopped":
      return "Captured";
    case "error":
      return "Error";
    default:
      return "Idle";
  }
}

function streamingProviderForSettings(
  providerId: SpeechProviderId | null,
  dictationMode: DictationMode | null,
  processingEnabled: boolean,
): StreamingProviderId | null {
  if (!processingEnabled || dictationMode === null || dictationMode === "standard") {
    return null;
  }
  return providerId === "assemblyai" ||
    providerId === "deepgram" ||
    providerId === "elevenlabs" ||
    providerId === "smallest"
    ? providerId
    : null;
}

function streamingFinalTurnOrder(
  event: StreamingProviderEvent,
  fallback: number,
) {
  if (typeof event.turnOrder === "number") {
    return event.turnOrder;
  }
  if (typeof event.sequence === "number") {
    return event.sequence;
  }
  return fallback;
}

function appendStreamingFrames(
  chunk: Uint8Array,
  pendingRef: MutableRefObject<Uint8Array>,
  frameBytes: number,
) {
  if (chunk.length === 0) {
    return [];
  }

  const combined = new Uint8Array(pendingRef.current.length + chunk.length);
  combined.set(pendingRef.current);
  combined.set(chunk, pendingRef.current.length);

  const frameCount = Math.floor(combined.length / frameBytes);
  const frames: Uint8Array[] = [];
  for (let index = 0; index < frameCount; index += 1) {
    const start = index * frameBytes;
    frames.push(combined.slice(start, start + frameBytes));
  }

  pendingRef.current = combined.slice(frameCount * frameBytes);
  return frames;
}
