import { cloudPoll } from "@/lib/tauri/cloud";
import { recoverManagedTranscript } from "@/lib/tauri/managed";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleCheckBigIcon,
  CircleSlash2Icon,
  Clock3Icon,
  CopyIcon,
  CheckIcon,
  LoaderCircleIcon,
  ListFilterIcon,
  MonitorIcon,
  RotateCcwIcon,
  type LucideIcon,
  MessageSquareTextIcon,
  NotebookPenIcon,
  PauseIcon,
  PlayIcon,
  SquareTerminalIcon,
  StickyNoteIcon,
} from "lucide-react";

import { VoiceRibbon } from "@/components/app/VoiceRibbon";
import { StatusBadge } from "@/components/app";
import { appScreenContentClassName } from "@/components/app/AppScreen";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { appEnvironment } from "@/config/app-env";
import {
  formatSavedTime,
  refreshAnalyticsSnapshot,
  useAnalyticsSnapshot,
} from "@/features/analytics";
import { normalizeError } from "@/lib/errors";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  getRecentDictationRecords,
  getHotkeyBindings,
  getSystemSettings,
  isTauriRuntime,
  loadSavedDictationAudio,
  persistDictationAudio,
  sanitizeTargetControlName,
  transcribeRecording,
  updateDictationRecord,
  type DictationRecord,
  type SystemSettings,
} from "@/lib/tauri";
import { cn } from "@/lib/utils";

import { effectiveLanguage, formatDictation, recognitionLanguage } from "@/features/dictation/dictationLanguage";
import { getDictationProfile } from "@/lib/tauri/providers";
import { recordingModel } from "@/features/settings/speech-provider/speechDisplay";
import { NextDictation } from "./NextDictation";
import { analyzeAudioForRetry } from "./retryAudioProcessing";

type ActivityStatus = DictationRecord["insertion"]["status"];
type StatusTone = "success" | "warning" | "error";

type HomeActivity = {
  recordId: string;
  appName: string;
  icon: LucideIcon;
  iconMark: string | null;
  status: ActivityStatus;
  targetName: string;
  inputKindLabel: string;
  transcriptPreview: string;
  providerLabel: string | null;
  capturedAt: string;
  audio: DictationRecord["audio"] | null | undefined;
  processedAudio: DictationRecord["processedAudio"] | null | undefined;
  processingSummary: string | null;
  sourceRecord: DictationRecord;
};

const POLL_INTERVAL_MS = 3_000;
const INITIAL_VISIBLE_COUNT = 15;
const VISIBLE_INCREMENT = 15;
const COLLAPSED_TRANSCRIPT_LIMIT = 280;

const statusMeta: Record<
  ActivityStatus,
  { icon: LucideIcon; label: string; tone: StatusTone }
> = {
  inserted: {
    icon: CircleCheckBigIcon,
    label: "Inserted",
    tone: "success",
  },
  skipped: {
    icon: CircleSlash2Icon,
    label: "Skipped",
    tone: "warning",
  },
  recovered: {
    icon: CircleCheckBigIcon,
    label: "Recovered",
    tone: "success",
  },
  failed: {
    icon: CircleAlertIcon,
    label: "Failed",
    tone: "error",
  },
};

const appIcon: Record<string, LucideIcon> = {
  discord: MessageSquareTextIcon,
  vscode: NotebookPenIcon,
  notepad: StickyNoteIcon,
  terminal: SquareTerminalIcon,
  default: MessageSquareTextIcon,
};

export function HomePanel() {
  const [records, setRecords] = useState<DictationRecord[]>([]);
  const [settings, setSettings] = useState<SystemSettings>();
  const showSkippedTranscripts = settings?.showSkippedTranscripts ?? false;
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasLoadedAllRecords, setHasLoadedAllRecords] = useState(false);
  const [activityLoadError, setActivityLoadError] = useState<string | null>(null);
  const [retryingRecordIds, setRetryingRecordIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const [shortcut, setShortcut] = useState("");
  const [failedOnly, setFailedOnly] = useState(false);
  const { summary: productivitySummary, status } = useAnalyticsSnapshot();

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }

    let disposed = false;
    let previousPage: DictationRecord[] | undefined;

    void getHotkeyBindings().then(({ dictation }) => {
      if (!disposed) setShortcut(dictation);
    }).catch(() => {});

    getSystemSettings()
      .then((settings) => {
        if (!disposed) {
          setSettings(settings);
        }
      })
      .catch((error) => {
        if (!disposed) {
          console.error("Failed to load system settings", error);
        }
      });

    const loadRecords = async () => {
      try {
        const recent = await getRecentDictationRecords(INITIAL_VISIBLE_COUNT, 0);
        if (disposed) {
          return;
        }

        if (previousPage && hasRecordSetChanged(previousPage, recent)) {
          void refreshAnalyticsSnapshot();
          const known = new Set(previousPage.map((record) => record.recordId));
          if (recent.some((record) => !known.has(record.recordId) && record.provider?.providerId === "vaak")) {
            window.dispatchEvent(new Event("vaak:managed-usage-changed"));
          }
        }
        previousPage = recent;
        setRecords((current) => mergeRecentRecords(current, recent));
        setActivityLoadError(null);
        setHasLoadedAllRecords((current) =>
          current || recent.length < INITIAL_VISIBLE_COUNT,
        );
        setIsLoadingMore(false);
      } catch (error) {
        if (!disposed) {
          console.error("Failed to load dictation records", error);
          setActivityLoadError(normalizeError(error));
          setRecords([]);
          setHasLoadedAllRecords(true);
          setIsLoadingMore(false);
        }
      }
    };

    void loadRecords();
    const intervalId = window.setInterval(() => {
      void loadRecords();
    }, POLL_INTERVAL_MS);

    return () => {
      disposed = true;
      window.clearInterval(intervalId);
    };
  }, []);

  const activities = useMemo(
    () =>
      records
        .filter(
          (record) =>
            showSkippedTranscripts || record.insertion.status !== "skipped",
        )
        .map(mapRecordToActivity),
    [records, showSkippedTranscripts],
  );

  const visibleActivities = failedOnly
    ? activities.filter((activity) => activity.status === "failed")
    : activities;
  const hasMoreActivities = !hasLoadedAllRecords && records.length >= INITIAL_VISIBLE_COUNT;

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (
      !sentinel ||
      !hasMoreActivities ||
      failedOnly ||
      isLoadingMore ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) {
        return;
      }

      setIsLoadingMore(true);
    }, {
      root: null,
      rootMargin: "0px 0px 160px 0px",
      threshold: 0.1,
    });

    observer.observe(sentinel);

    return () => {
      observer.disconnect();
    };
  }, [hasMoreActivities, isLoadingMore, failedOnly]);

  useEffect(() => {
    if (!isLoadingMore) {
      return;
    }

    let cancelled = false;

    const loadMoreRecords = async () => {
      try {
        const nextRecords = await getRecentDictationRecords(
          VISIBLE_INCREMENT,
          records.length,
        );

        if (cancelled) {
          return;
        }

        setRecords((current) => [...current, ...nextRecords]);
        setHasLoadedAllRecords(nextRecords.length < VISIBLE_INCREMENT);
      } catch (error) {
        if (!cancelled) {
          console.error("Failed to load more dictation records", error);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingMore(false);
        }
      }
    };

    void loadMoreRecords();

    return () => {
      cancelled = true;
    };
  }, [isLoadingMore, records.length]);

  const retryActivityTranscription = async (activity: HomeActivity) => {
    if (activity.transcriptPreview || !activity.sourceRecord.provider) {
      return;
    }

    setRetryErrors((current) => ({ ...current, [activity.recordId]: "" }));
    setRetryingRecordIds((current) => new Set(current).add(activity.recordId));

    const providerId = normalizeProviderId(activity.sourceRecord.provider.providerId);
    const transcript = (rawText: string) => {
      const finalText = formatDictation(rawText, language);
      return { rawText, finalText, characterCount: finalText.length };
    };
    let language = settings?.dictationLanguage;
    try {
      if (language && language !== "default") {
        const profile = await getDictationProfile(providerId);
        language = effectiveLanguage(language, profile.languages);
      }
      if (providerId === "vaak") {
        const transcription = await recoverManagedTranscript(activity.sourceRecord, cloudPoll);
        const recovered = await updateDictationRecord(activity.recordId, {
          recording: activity.sourceRecord.recording, processedAudio: activity.sourceRecord.processedAudio,
          provider: activity.sourceRecord.provider,
          transcript: transcript(transcription.text),
          insertion: {status:"recovered",method:null,errorCode:null,errorMessage:null},
        });
        setRecords(current => replaceRecord(current, recovered));
        window.dispatchEvent(new Event("vaak:managed-usage-changed"));
        void refreshAnalyticsSnapshot();
        return;
      }
      if (!activity.audio) return;
      const retryCapturedAt = new Date().toISOString();
      const savedAudio = await loadSavedDictationAudio(activity.audio.relativePath);
      const originalAudioBlob = new Blob([savedAudio.audioBytes], {
        type: savedAudio.mimeType,
      });
      const reprocessedAudio = await analyzeAudioForRetry(originalAudioBlob).catch(
        (error) => {
          console.error("Failed to reprocess retry audio", error);
          return null;
        },
      );
      const transcription = providerId === "device" ? await transcribeRecording({
        providerId,
        audioBlob: reprocessedAudio?.processedAudio ?? originalAudioBlob,
        language: recognitionLanguage(providerId, language),
        model: activity.sourceRecord.provider.modelId ?? undefined,
      }) : await transcribeRetryAudio({
        providerId,
        language: recognitionLanguage(providerId, language),
        reprocessedAudio,
        fallbackAudioBlob: originalAudioBlob,
      });
      const retryProcessedAudio = await persistRetryProcessedAudio({
        audioBlob: reprocessedAudio?.processedAudio ?? null,
        capturedAt: retryCapturedAt,
        fallback: activity.sourceRecord.processedAudio ?? null,
      });
      const retryRecord = await updateDictationRecord(activity.recordId, {
        recording: activity.sourceRecord.recording ?? null,
        processedAudio: retryProcessedAudio,
        provider: {
          providerId: transcription.providerId ?? providerId,
          modelId: transcription.model ?? activity.sourceRecord.provider.modelId,
        },
        transcript: transcript(transcription.text),
        insertion: {
          errorCode: transcription.text.length > 0 ? null : "empty_retry_transcript",
          errorMessage:
            transcription.text.length > 0 ? null : "Retry returned an empty transcript.",
          method: null,
          status: transcription.text.length > 0 ? "recovered" : "skipped",
        },
      });

      setRecords((current) => replaceRecord(current, retryRecord));
      void refreshAnalyticsSnapshot();
      setRetryErrors((current) => ({ ...current, [activity.recordId]: "" }));
    } catch (error) {
      setRetryErrors((current) => ({
        ...current,
        [activity.recordId]: normalizeError(error),
      }));
    } finally {
      setRetryingRecordIds((current) => {
        const next = new Set(current);
        next.delete(activity.recordId);
        return next;
      });
    }
  };

  return (
    <div className="min-h-full text-foreground">
      <main data-testid="app-screen-content" className={cn(appScreenContentClassName, "gap-6")}>
        <header className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-[26px] font-semibold tracking-tight">Dictation</h1>
            {shortcut && (
              <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                Hold
                {shortcut.split("+").map((part) => (
                  <kbd key={part} className="rounded-md border border-b-2 bg-sidebar px-2 py-0.5 font-sans text-[13px] font-medium text-foreground">
                    {part}
                  </kbd>
                ))}
                to dictate
              </div>
            )}
          </div>
          <NextDictation settings={settings} onSettingsChange={setSettings} />
        </header>
        <section
          data-testid="voice-productivity-hero"
          aria-label="Last 7 days"
          className="relative isolate overflow-hidden rounded-2xl bg-[#FFF3EE] px-6 py-5 dark:bg-[#30221F]"
        >
          <VoiceRibbon />
          <p className="mb-3 text-sm font-medium text-primary">Last 7 days</p>
          {status === "error" ? <p role="alert">Your summary is unavailable.</p> : (
            <dl className="flex w-[68%] flex-wrap gap-x-[10%] gap-y-2 tabular-nums">
              {[
                ["Words", productivitySummary.words.toLocaleString()],
                ["Dictations", productivitySummary.dictations.toLocaleString()],
                ["Est. time saved", formatSavedTime(productivitySummary.timeSavedMs)],
              ].map(([label, value]) => (
                <div key={label} className="flex flex-col-reverse gap-1">
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="text-[26px] font-semibold leading-tight tracking-tight">
                    {status === "idle" || status === "loading" ? "–" : value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>

        <section data-testid="voice-activity-shell" className="w-full">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
            <h2 className="text-lg font-semibold tracking-tight">Recent dictations</h2>
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                <MonitorIcon className="size-4" />Saved locally
              </span>
              <Button
                size="sm"
                variant="outline"
                aria-pressed={failedOnly}
                onClick={() => setFailedOnly((current) => !current)}
                className="rounded-lg border-border shadow-none aria-pressed:border-primary/30 aria-pressed:bg-primary/10 aria-pressed:text-primary"
              >
                <ListFilterIcon /> Failed only
              </Button>
            </div>
          </div>

          {activityLoadError ? (
            <Alert variant="destructive">
              <AlertTitle>Activity unavailable</AlertTitle>
              <AlertDescription>{activityLoadError}</AlertDescription>
            </Alert>
          ) : null}

          {visibleActivities.map((activity) => (
            <ActivityFeedItem
              key={activity.recordId}
              activity={activity}
              isRetrying={retryingRecordIds.has(activity.recordId)}
              retryError={retryErrors[activity.recordId]}
              onRetryTranscription={retryActivityTranscription}
            />
          ))}
          {visibleActivities.length === 0 && !hasMoreActivities && !activityLoadError && (
            <Empty className="min-h-52 border-0">
              <EmptyHeader>
                <EmptyMedia variant="icon"><Clock3Icon /></EmptyMedia>
                <EmptyTitle>{failedOnly ? "No failed dictations" : "Recent activity will appear here"}</EmptyTitle>
                {failedOnly ? (
                  <Button variant="link" onClick={() => setFailedOnly(false)}>Show all dictations</Button>
                ) : (
                  <EmptyDescription>
                    Place your cursor in a text field, hold your shortcut and speak. Release to insert the text.
                  </EmptyDescription>
                )}
              </EmptyHeader>
            </Empty>
          )}
          {failedOnly && visibleActivities.length === 0 && hasMoreActivities && (
            <p role="status" className="pt-4 text-center text-sm text-muted-foreground">No failures in the loaded history.</p>
          )}
          {hasMoreActivities && (
            <div ref={loadMoreRef} className="flex justify-center py-2">
              <Button variant="ghost" size="sm" disabled={isLoadingMore} onClick={() => setIsLoadingMore(true)}>
                {isLoadingMore ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

type ActivityFeedItemProps = {
  activity: HomeActivity;
  isRetrying?: boolean;
  retryError?: string;
  onRetryTranscription: (activity: HomeActivity) => void;
};

function ActivityFeedItem({
  activity,
  isRetrying = false,
  retryError,
  onRetryTranscription,
}: ActivityFeedItemProps) {
  const RowIcon = activity.icon;
  const ActivityStatusIcon = statusMeta[activity.status].icon;
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const processedAudioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const [originalAudioUrl, setOriginalAudioUrl] = useState<string | null>(null);
  const [processedAudioUrl, setProcessedAudioUrl] = useState<string | null>(null);
  const [isOriginalAudioOpen, setIsOriginalAudioOpen] = useState(false);
  const [isProcessedAudioOpen, setIsProcessedAudioOpen] = useState(false);
  const [isTranscriptExpanded, setIsTranscriptExpanded] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [isLoadingProcessedAudio, setIsLoadingProcessedAudio] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const processedAudio =
    appEnvironment.enableDebugUi && appEnvironment.exposeProcessedAudioArtifacts
      ? activity.processedAudio
      : null;
  const canExpandTranscript =
    activity.transcriptPreview.length > COLLAPSED_TRANSCRIPT_LIMIT;
  const isManaged = activity.sourceRecord.provider?.providerId === "vaak";
  const insertionFailed =
    activity.status === "failed" && Boolean(activity.transcriptPreview);
  const canRetryTranscription =
    activity.status === "failed" &&
    !activity.transcriptPreview &&
    (isManaged || Boolean(activity.audio && activity.sourceRecord.provider));

  useEffect(() => {
    return () => {
      audioPlayerRef.current?.pause();
      audioPlayerRef.current = null;
      processedAudioPlayerRef.current?.pause();
      processedAudioPlayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (originalAudioUrl) {
        URL.revokeObjectURL(originalAudioUrl);
      }
    };
  }, [originalAudioUrl]);

  useEffect(() => {
    return () => {
      if (processedAudioUrl) {
        URL.revokeObjectURL(processedAudioUrl);
      }
    };
  }, [processedAudioUrl]);

  useEffect(() => {
    if (copyState !== "copied") {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setCopyState("idle");
    }, 1500);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [copyState]);

  const handlePlayAudio = async () => {
    if (!activity.audio) {
      return;
    }

    const currentPlayer = audioPlayerRef.current;
    if (currentPlayer) {
      if (currentPlayer.paused) {
        try {
          await currentPlayer.play();
          setIsOriginalAudioOpen(true);
        } catch (error) {
          console.error("Failed to play saved dictation audio", error);
          setAudioError("Audio unavailable");
        }
      } else {
        currentPlayer.pause();
        setIsOriginalAudioOpen(false);
      }
      return;
    }

    setIsLoadingAudio(true);
    setAudioError(null);

    try {
      const savedAudio = await loadSavedDictationAudio(activity.audio.relativePath);
      const nextAudioUrl = URL.createObjectURL(
        new Blob([savedAudio.audioBytes], {
          type: savedAudio.mimeType,
        }),
      );
      const nextPlayer = new Audio(nextAudioUrl);
      nextPlayer.addEventListener("ended", () => {
        setIsOriginalAudioOpen(false);
      });
      setOriginalAudioUrl((current) => {
        if (current) {
          URL.revokeObjectURL(current);
        }
        return nextAudioUrl;
      });
      audioPlayerRef.current = nextPlayer;
      await nextPlayer.play();
      setIsOriginalAudioOpen(true);
    } catch (error) {
      console.error("Failed to load saved dictation audio", error);
      setAudioError("Audio unavailable");
    } finally {
      setIsLoadingAudio(false);
    }
  };

  const handlePlayProcessedAudio = async () => {
    if (!processedAudio) {
      return;
    }

    const currentPlayer = processedAudioPlayerRef.current;
    if (currentPlayer) {
      if (currentPlayer.paused) {
        try {
          await currentPlayer.play();
          setIsProcessedAudioOpen(true);
        } catch (error) {
          console.error("Failed to play processed dictation audio", error);
          setAudioError("Processed audio unavailable");
        }
      } else {
        currentPlayer.pause();
        setIsProcessedAudioOpen(false);
      }
      return;
    }

    setIsLoadingProcessedAudio(true);
    setAudioError(null);

    try {
      const savedAudio = await loadSavedDictationAudio(processedAudio.relativePath);
      const nextAudioUrl = URL.createObjectURL(
        new Blob([savedAudio.audioBytes], {
          type: savedAudio.mimeType,
        }),
      );
      const nextPlayer = new Audio(nextAudioUrl);
      nextPlayer.addEventListener("ended", () => {
        setIsProcessedAudioOpen(false);
      });
      setProcessedAudioUrl((current) => {
        if (current) {
          URL.revokeObjectURL(current);
        }
        return nextAudioUrl;
      });
      processedAudioPlayerRef.current = nextPlayer;
      await nextPlayer.play();
      setIsProcessedAudioOpen(true);
    } catch (error) {
      console.error("Failed to load processed dictation audio", error);
      setAudioError("Processed audio unavailable");
    } finally {
      setIsLoadingProcessedAudio(false);
    }
  };

  const handleCopyTranscript = async () => {
    try {
      await navigator.clipboard.writeText(activity.transcriptPreview);
      setCopyState("copied");
    } catch (error) {
      console.error("Failed to copy transcript", error);
      setCopyState("error");
    }
  };

  return (
    <article className="border-b py-4 last:border-none">
      <div className="flex min-w-0 items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/70 text-muted-foreground">
          {activity.iconMark ? (
            <span className="text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-foreground/75">
              {activity.iconMark}
            </span>
          ) : (
            <RowIcon className="size-4.5" />
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-semibold text-foreground">
                {activity.appName}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs lg:justify-end">
              {activity.status === "inserted" ? null : (
                <StatusBadge
                  tone={statusMeta[activity.status].tone}
                  className="px-2.5 text-xs normal-case tracking-normal"
                >
                  <ActivityStatusIcon data-icon="inline-start" />
                  {insertionFailed
                    ? "Transcript saved · insertion failed"
                    : statusMeta[activity.status].label}
                </StatusBadge>
              )}
              <span className="min-w-[4.75rem] text-right text-xs font-medium text-muted-foreground">
                {formatRelativeTime(activity.capturedAt)}
              </span>
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
              <div className="min-w-0 overflow-hidden">
                <p
                  data-testid={`activity-transcript-${activity.recordId}`}
                  className={cn(
                    "max-w-full whitespace-pre-wrap break-words text-[14px] leading-[1.55] text-foreground/90 [overflow-wrap:anywhere]",
                    canExpandTranscript &&
                      !isTranscriptExpanded &&
                      "line-clamp-3",
                  )}
                >
                  {activity.transcriptPreview || "No transcript available"}
                </p>
                {canExpandTranscript ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="mt-1 h-6 rounded-full px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      setIsTranscriptExpanded((current) => !current);
                    }}
                    aria-label={`${isTranscriptExpanded ? "Collapse" : "Expand"} transcript for ${activity.appName}`}
                  >
                    {isTranscriptExpanded ? (
                      <ChevronUpIcon data-icon="inline-start" />
                    ) : (
                      <ChevronDownIcon data-icon="inline-start" />
                    )}
                    {isTranscriptExpanded ? "Show less" : "Show more"}
                  </Button>
                ) : null}
                <div
                  data-testid={`activity-metadata-${activity.recordId}`}
                  className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden"
                >
                  {activity.providerLabel && (
                    <span className="min-w-0 max-w-full truncate text-[12px] text-muted-foreground" title={activity.providerLabel}>
                      {activity.providerLabel}
                    </span>
                  )}
                  {activity.audio ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-6 rounded-md border border-transparent px-1.5 text-xs font-medium text-muted-foreground hover:border-border/70 hover:bg-muted/60 hover:text-foreground"
                      onClick={() => {
                        void handlePlayAudio();
                      }}
                      disabled={isLoadingAudio}
                      aria-label={`Play audio for ${activity.appName}`}
                    >
                      {isLoadingAudio ? (
                        <LoaderCircleIcon
                          className="animate-spin"
                          data-icon="inline-start"
                        />
                      ) : isOriginalAudioOpen ? (
                        <PauseIcon data-icon="inline-start" />
                      ) : (
                        <PlayIcon data-icon="inline-start" />
                      )}
                      {isOriginalAudioOpen ? "Pause" : "Play"}
                    </Button>
                  ) : null}
                  {processedAudio ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-6 rounded-md border border-transparent px-1.5 text-xs font-medium text-muted-foreground hover:border-border/70 hover:bg-muted/60 hover:text-foreground"
                      onClick={() => {
                        void handlePlayProcessedAudio();
                      }}
                      disabled={isLoadingProcessedAudio}
                      aria-label={`Play processed audio for ${activity.appName}`}
                    >
                      {isLoadingProcessedAudio ? (
                        <LoaderCircleIcon
                          className="animate-spin"
                          data-icon="inline-start"
                        />
                      ) : isProcessedAudioOpen ? (
                        <PauseIcon data-icon="inline-start" />
                      ) : (
                        <PlayIcon data-icon="inline-start" />
                      )}
                      Processed{" "}
                      {Math.max(1, Math.round(processedAudio.byteLength / 1024))} KB
                    </Button>
                  ) : null}
                  {canRetryTranscription ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="h-6 rounded-md border-destructive/30 bg-destructive/8 px-2 text-xs font-semibold text-destructive hover:bg-destructive/12 hover:text-destructive"
                      onClick={() => {
                        onRetryTranscription(activity);
                      }}
                      disabled={isRetrying}
                      aria-label={`${isManaged ? "Check original request" : "Retry transcription"} for ${activity.appName}`}
                    >
                      {isRetrying ? (
                        <LoaderCircleIcon
                          className="animate-spin"
                          data-icon="inline-start"
                        />
                      ) : (
                        <RotateCcwIcon data-icon="inline-start" />
                      )}
                      {isManaged
                        ? (isRetrying ? "Checking" : "Check original request")
                        : (isRetrying ? "Retrying" : "Retry")}
                    </Button>
                  ) : null}
                </div>
                {audioError ? (
                  <div className="mt-1 text-xs text-destructive">{audioError}</div>
                ) : null}
                {retryError ? (
                  <div className="mt-1 text-xs text-destructive" role="alert">
                    Retry failed: {retryError}
                  </div>
                ) : null}
              </div>
              {activity.transcriptPreview ? (
                <Button
                  type="button"
                  variant={insertionFailed ? "outline" : "ghost"}
                  size="xs"
                  className={cn(
                    "shrink-0 rounded-md px-2",
                    !insertionFailed &&
                      "text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => void handleCopyTranscript()}
                  aria-label={`Copy transcript for ${activity.appName}`}
                  title={copyState === "copied" ? "Copied" : "Copy transcript"}
                >
                  {copyState === "copied" ? (
                    <CheckIcon className="text-success" aria-hidden="true" />
                  ) : (
                    <CopyIcon aria-hidden="true" />
                  )}
                  <span className={insertionFailed ? undefined : "sr-only"} aria-live="polite">
                    {copyState === "copied"
                      ? "Copied"
                      : copyState === "error"
                        ? "Retry copy"
                        : "Copy transcript"}
                  </span>
                </Button>
              ) : null}
            </div>
            {/*
              Timing metadata is intentionally hidden for now.
              Keep the formatter and mapped value in place until we decide how
              to surface processing diagnostics in the product later.
            */}
          </div>
        </div>
      </div>
    </article>
  );
}

function mergeRecentRecords(
  currentRecords: DictationRecord[],
  latestRecords: DictationRecord[],
) {
  if (currentRecords.length === 0) {
    return latestRecords;
  }

  const latestRecordsById = new Map(
    latestRecords.map((record) => [record.recordId, record]),
  );
  const currentRecordIds = new Set(currentRecords.map((record) => record.recordId));
  const newLatestRecords = latestRecords.filter(
    (record) => !currentRecordIds.has(record.recordId),
  );
  const updatedCurrentRecords = currentRecords.map(
    (record) => latestRecordsById.get(record.recordId) ?? record,
  );

  return [...newLatestRecords, ...updatedCurrentRecords];
}

function replaceRecord(
  currentRecords: DictationRecord[],
  updatedRecord: DictationRecord,
) {
  let replaced = false;
  const nextRecords = currentRecords.map((record) => {
    if (record.recordId !== updatedRecord.recordId) {
      return record;
    }

    replaced = true;
    return updatedRecord;
  });

  return replaced ? nextRecords : [updatedRecord, ...currentRecords];
}

function hasRecordSetChanged(
  currentRecords: DictationRecord[],
  nextRecords: DictationRecord[],
) {
  if (currentRecords.length !== nextRecords.length) {
    return true;
  }

  return nextRecords.some((nextRecord, index) => {
    const currentRecord = currentRecords[index];
    return (
      !currentRecord ||
      currentRecord.recordId !== nextRecord.recordId ||
      currentRecord.capturedAt !== nextRecord.capturedAt ||
      currentRecord.insertion.status !== nextRecord.insertion.status ||
      currentRecord.transcript.finalText !== nextRecord.transcript.finalText
    );
  });
}

function mapRecordToActivity(
  record: DictationRecord,
): HomeActivity {
  const appName = deriveAppName(record);

  return {
    recordId: record.recordId,
    appName,
    icon: appIcon[deriveIconKey(appName)] ?? appIcon.default,
    iconMark: deriveIconMark(record, appName),
    status: record.insertion.status,
    targetName: sanitizeTargetControlName({
      controlName: record.target.controlName,
      controlType: record.target.controlType,
      inputKind: record.target.inputKind,
      frameworkId: record.target.frameworkId,
      className: record.target.className,
    }),
    inputKindLabel: formatInputKind(record.target.inputKind),
    transcriptPreview:
      record.transcript.finalText.trim() ||
      (record.insertion.status === "failed" ? record.transcript.rawText.trim() : ""),
    providerLabel: recordingModel(record.provider),
    capturedAt: record.capturedAt,
    audio: record.audio,
    processedAudio: record.processedAudio,
    processingSummary: formatProcessingSummary(record),
    sourceRecord: record,
  };
}

function normalizeProviderId(providerId: string) {
  return providerId === "azure_openai" ? "azure-openai" : providerId;
}

function resolveRetryTranscriptionBlobs(input: {
  providerId: string;
  reprocessedAudio: Awaited<ReturnType<typeof analyzeAudioForRetry>> | null;
  fallbackAudioBlob: Blob;
}) {
  if (input.providerId === "assemblyai") {
    return [input.fallbackAudioBlob];
  }

  const segments = input.reprocessedAudio?.transcriptionSegments ?? [];
  return segments.length > 0 ? segments : [input.fallbackAudioBlob];
}

async function transcribeRetryAudio(input: {
  language: string;
  providerId: string;
  reprocessedAudio: Awaited<ReturnType<typeof analyzeAudioForRetry>> | null;
  fallbackAudioBlob: Blob;
}) {
  const primaryBlobs = resolveRetryTranscriptionBlobs(input);
  const primary = await transcribeRetryBlobs({
    audioBlobs: primaryBlobs,
    providerId: input.providerId,
    language: input.language,
  });

  if (primary.text.length > 0 || input.providerId === "assemblyai") {
    return primary;
  }

  if (input.reprocessedAudio?.processedAudio) {
    const fullProcessed = await transcribeRetryBlobs({
      audioBlobs: [input.reprocessedAudio.processedAudio],
      providerId: input.providerId,
      language: input.language,
    });
    if (fullProcessed.text.length > 0) {
      return fullProcessed;
    }
  }

  if (primaryBlobs.length > 1) {
    return transcribeRetryBlobs({
      audioBlobs: [input.fallbackAudioBlob],
      providerId: input.providerId,
      language: input.language,
    });
  }

  return primary;
}

async function transcribeRetryBlobs(input: {
  language: string;
  providerId: string;
  audioBlobs: Blob[];
}) {
  let providerId: string | null = null;
  let model: string | null = null;
  const texts: string[] = [];
  let lastEmptyResponseError: unknown = null;

  for (const audioBlob of input.audioBlobs) {
    try {
      const result = await transcribeRecording({
        providerId: input.providerId,
        audioBlob,
        language: input.language,
      });
      providerId = providerId ?? result.providerId;
      model = model ?? result.model;
      const text = result.text.trim();
      if (text.length > 0) {
        texts.push(text);
      }
    } catch (error) {
      if (isEmptyProviderTranscriptError(error)) {
        lastEmptyResponseError = error;
        continue;
      }
      throw error;
    }
  }

  if (texts.length === 0 && input.audioBlobs.length === 1 && lastEmptyResponseError) {
    return {
      model,
      providerId,
      text: "",
    };
  }

  return {
    model,
    providerId,
    text: texts.join(" "),
  };
}

function isEmptyProviderTranscriptError(error: unknown) {
  return (
    Boolean(error) &&
    typeof error === "object" &&
    (error as { code?: string }).code === "invalid_provider_response"
  );
}

async function persistRetryProcessedAudio(input: {
  audioBlob: Blob | null;
  capturedAt: string;
  fallback: DictationRecord["processedAudio"] | null | undefined;
}) {
  if (!input.audioBlob) {
    return input.fallback ?? null;
  }

  try {
    return await persistDictationAudio({
      audioBlob: input.audioBlob,
      capturedAt: input.capturedAt,
    });
  } catch (error) {
    console.error("Failed to persist retry processed audio", error);
    return input.fallback ?? null;
  }
}

function deriveAppName(record: DictationRecord) {
  const title = record.target.windowTitle.trim();
  const lowerTitle = title.toLowerCase();
  const controlName = record.target.controlName.trim();
  const lowerControlName = controlName.toLowerCase();

  if (lowerTitle.includes("discord")) {
    return "Discord";
  }
  if (
    lowerTitle.includes("visual studio code") ||
    lowerTitle.includes("vs code")
  ) {
    return "Visual Studio Code";
  }
  if (lowerTitle.includes("notepad")) {
    return "Notepad";
  }
  if (
    lowerTitle.includes("terminal") ||
    lowerTitle.includes("powershell") ||
    lowerControlName.includes("powershell")
  ) {
    return lowerControlName.includes("powershell")
      ? "PowerShell"
      : "Windows Terminal";
  }
  if (
    record.target.inputKind === "terminal" &&
    lowerControlName.includes("command")
  ) {
    return "Windows Terminal";
  }
  return title || capitalize(record.platform);
}

function deriveIconKey(appName: string) {
  if (appName === "Discord") return "discord";
  if (appName === "Visual Studio Code") return "vscode";
  if (appName === "Notepad") return "notepad";
  if (appName === "Windows Terminal") return "terminal";
  return "default";
}

function deriveIconMark(record: DictationRecord, appName: string) {
  const title = record.target.windowTitle.toLowerCase();
  const target = record.target.controlName.toLowerCase();

  if (title.includes("powershell") || target.includes("powershell")) {
    return "PS";
  }
  if (appName === "Windows Terminal") {
    return ">_";
  }
  if (appName === "Visual Studio Code") {
    return "VS";
  }
  return null;
}

function formatInputKind(inputKind: string) {
  // Reserved for future activity metadata/product decisions.
  switch (inputKind) {
    case "text":
      return "Text input";
    case "editor":
      return "Editor";
    case "terminal":
      return "Command input";
    case "browser":
      return "Browser input";
    default:
      return capitalize(inputKind) || "Unknown";
  }
}

function formatProcessingSummary(record: DictationRecord) {
  // Reserved for future diagnostics/product decisions around timing visibility.
  const processingMs = record.recording?.postProcessingMs;
  const startupMs = record.recording?.startupMs;
  const analysisMs = record.recording?.analysisMs;
  const transcriptionMs = record.recording?.transcriptionMs;
  const insertionMs = record.recording?.insertionMs;

  const parts = [
    typeof processingMs === "number"
      ? `Post ${formatDurationMs(processingMs)}`
      : null,
    typeof transcriptionMs === "number"
      ? `STT ${formatDurationMs(transcriptionMs)}`
      : null,
    typeof analysisMs === "number"
      ? `Analyze ${formatDurationMs(analysisMs)}`
      : null,
    typeof insertionMs === "number"
      ? `Insert ${formatDurationMs(insertionMs)}`
      : null,
    typeof startupMs === "number"
      ? `Startup ${formatDurationMs(startupMs)}`
      : null,
  ].filter((value): value is string => value !== null);

  return parts.length > 0 ? parts.join(" · ") : null;
}

function formatRelativeTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  const elapsedSeconds = Math.max(
    0,
    Math.round((Date.now() - date.getTime()) / 1_000),
  );
  if (elapsedSeconds < 60) {
    return "Just now";
  }

  const elapsedMinutes = Math.round(elapsedSeconds / 60);
  if (elapsedMinutes < 60) {
    return `${elapsedMinutes} min ago`;
  }

  const elapsedHours = Math.round(elapsedMinutes / 60);
  if (elapsedHours < 24) {
    return `${elapsedHours} hr${elapsedHours === 1 ? "" : "s"} ago`;
  }

  const elapsedDays = Math.round(elapsedHours / 24);
  return `${elapsedDays} day${elapsedDays === 1 ? "" : "s"} ago`;
}

function capitalize(value: string) {
  if (!value) {
    return value;
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatDurationMs(value: number) {
  return `${Math.max(0, Math.round(value))} ms`;
}
