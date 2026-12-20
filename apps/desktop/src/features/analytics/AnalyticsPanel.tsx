import { useEffect, useState, useSyncExternalStore } from "react";
import { CalendarDaysIcon, ChartColumnIcon, RefreshCwIcon, TimerIcon } from "lucide-react";

import { appScreenContentClassName } from "@/components/app";
import { Button } from "@/components/ui/button";
import {
  getAllRecentDictationRecords,
  getRecentDictationRecords,
  isTauriRuntime,
  type DictationRecord,
} from "@/lib/tauri";
import { cn } from "@/lib/utils";

const TYPING_WORDS_PER_MINUTE = 40;
const metrics = {
  words: "Words dictated",
  dictations: "Dictations",
  timeSavedMs: "Est. time saved",
};
type Metric = keyof typeof metrics;

export type AnalyticsSummary = {
  activeDays: number;
  appRows: AppRow[];
  dateRangeLabel: string;
  dictations: number;
  medianInsertionMs: number | null;
  timeSavedMs: number;
  todayTimeSavedMs: number;
  trendRows: TrendRow[];
  words: number;
};

export type TrendRow = {
  key: string;
  label: string;
  dateLabel: string;
  words: number;
  dictations: number;
  timeSavedMs: number;
};

export type AppRow = {
  label: string;
  count: number;
  share: number;
};

export function AnalyticsPanel() {
  const { summary: week, month, error, status } = useAnalyticsSnapshot();
  const [days, setDays] = useState<7 | 30>(7);
  const summary = days === 7 ? week : month;
  const loading = status === "loading" || status === "idle";

  return (
    <main
      data-testid="analytics-screen-content"
      className={cn(appScreenContentClassName, "bg-background text-[14px] text-foreground")}
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight">Analytics</h1>
          <p className="text-[12px] text-muted-foreground">
            {summary.dateRangeLabel} · This device
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground"
            aria-label="Refresh analytics"
            title="Refresh analytics"
            disabled={loading}
            onClick={() => void refreshAnalyticsSnapshot()}
          >
            <RefreshCwIcon className={loading ? "motion-safe:animate-spin" : ""} />
          </Button>
          <fieldset className="flex rounded-xl bg-muted p-1 text-[13px] font-medium">
            <legend className="sr-only">Date range</legend>
            {([7, 30] as const).map((count) => (
              <label
                key={count}
                className="cursor-pointer rounded-lg border border-transparent px-3 py-1.5 text-muted-foreground hover:text-foreground has-checked:border-border has-checked:bg-card has-checked:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring"
              >
                <input
                  type="radio"
                  name="analytics-range"
                  className="sr-only"
                  checked={days === count}
                  onChange={() => setDays(count)}
                />
                {count} days
              </label>
            ))}
          </fieldset>
        </div>
      </header>

      {error ? (
        <div role="alert" className="rounded-xl border border-destructive/40 p-5">
          <h2 className="font-semibold">Analytics unavailable</h2>
          <p className="mt-1 text-muted-foreground">{error}</p>
        </div>
      ) : loading && !month.dictations ? (
        <p role="status" className="p-6 text-center text-muted-foreground">Loading activity…</p>
      ) : summary.dictations === 0 ? (
        <section className="flex flex-col items-center gap-2 rounded-xl border px-6 py-16 text-center">
          <ChartColumnIcon className="mb-2 size-8 text-primary" aria-hidden />
          <h2 className="text-base font-semibold">
            No completed dictations in the last {days} days
          </h2>
          <p className="max-w-sm text-muted-foreground">
            {days === 7 && month.dictations > 0
              ? "Try the 30-day view to see earlier activity."
              : "Your words, most used apps and insertion speed will appear here after you dictate."}
          </p>
        </section>
      ) : (
        <>
          <ActivityChart summary={summary} />
          <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <MostUsedApps rows={summary.appRows} />
            <dl className="divide-y rounded-xl border bg-card px-5">
              <div className="py-4">
                <dt className="flex items-center gap-2 font-medium">
                  <TimerIcon className="size-4 text-muted-foreground" aria-hidden />
                  Median time to insert
                </dt>
                <dd className="mt-1 text-[22px] font-semibold tabular-nums">
                  {summary.medianInsertionMs === null
                    ? "—"
                    : summary.medianInsertionMs < 1000
                      ? `${Math.round(summary.medianInsertionMs)} ms`
                      : `${(summary.medianInsertionMs / 1000).toFixed(2)} s`}
                </dd>
                <dd className="text-[12px] text-muted-foreground">
                  {summary.medianInsertionMs === null
                    ? "No timed insertions in this period."
                    : "From stopping the recording to text appearing."}
                </dd>
              </div>
              <div className="py-4">
                <dt className="flex items-center gap-2 font-medium">
                  <CalendarDaysIcon className="size-4 text-muted-foreground" aria-hidden />
                  Active days
                </dt>
                <dd className="mt-1 text-[22px] font-semibold tabular-nums">
                  {summary.activeDays} of {days}
                </dd>
              </div>
            </dl>
          </div>
        </>
      )}
    </main>
  );
}

function ActivityChart({ summary }: { summary: AnalyticsSummary }) {
  const [metric, setMetric] = useState<Metric>("words");
  const rows = summary.trendRows;
  const weekly = rows.length === 7;
  const max = Math.max(1, ...rows.map((row) => row[metric]));
  const peak = rows.find((row) => row[metric] === max);
  const format = metric === "timeSavedMs" ? formatSavedTime : formatNumber;
  const values = rows.map((row) => `${weekly ? row.label : row.dateLabel} ${format(row[metric])}`);

  return (
    <section className="rounded-xl border bg-card">
      <fieldset className="grid grid-cols-3">
        <legend className="sr-only">Daily chart metric</legend>
        {(Object.keys(metrics) as Metric[]).map((key) => (
          <label
            key={key}
            className="cursor-pointer border-b-2 border-b-border/70 px-4 py-3 first-of-type:rounded-tl-xl last:rounded-tr-xl hover:bg-muted/40 has-checked:border-b-primary has-checked:bg-primary/5 has-focus-visible:ring-2 has-focus-visible:ring-ring"
          >
            <input
              type="radio"
              name="analytics-metric"
              className="sr-only"
              checked={metric === key}
              onChange={() => setMetric(key)}
            />
            <span className="block text-[13px] font-medium text-muted-foreground">
              {metrics[key]}
            </span>
            <span className="block text-[24px] font-semibold tracking-tight tabular-nums">
              {key === "timeSavedMs" ? formatSavedTime(summary[key]) : formatNumber(summary[key])}
            </span>
          </label>
        ))}
      </fieldset>
      <div
        role="img"
        aria-label={`${metrics[metric]}: ${values.join(", ")}.`}
        className="relative mx-5 mt-5 mb-3 flex h-40 border-b pb-0 text-[12px] tabular-nums"
      >
        {[25, 50, 75].map((level) => (
          <div key={level} className="absolute inset-x-0 border-t border-dashed" style={{ top: `${level}%` }} />
        ))}
        {rows.map((row, i) => (
          <div
            key={row.key}
            className="group relative flex min-w-0 flex-1 flex-col items-center justify-end"
            title={`${row.dateLabel} · ${metrics[metric]} · ${format(row[metric])}`}
          >
            <div
              className={cn(
                "relative max-w-12 rounded-t-md group-hover:bg-primary",
                row[metric] === max ? "bg-primary" : "bg-primary/55",
                weekly ? "w-3/5" : "w-3/4",
              )}
              style={{ height: row[metric] ? `${Math.max(1, row[metric] / max * 80)}%` : 0 }}
            >
              {row[metric] > 0 && (weekly || row === peak) && (
                <span className={cn(
                  "absolute bottom-full mb-1 font-medium whitespace-nowrap",
                  !weekly && i < 3 ? "left-0" : !weekly && i > rows.length - 4
                    ? "right-0" : "left-1/2 -translate-x-1/2",
                )}>
                  {format(row[metric])}
                </span>
              )}
            </div>
            {(weekly || i % 6 === 0 || i === rows.length - 1) && (
              <span className={cn(
                "absolute top-full mt-2 text-muted-foreground whitespace-nowrap",
                !weekly && i === 0 && "left-0",
                !weekly && i === rows.length - 1 && "right-0",
              )}>
                {weekly ? row.label : row.dateLabel}
              </span>
            )}
          </div>
        ))}
      </div>
      <p className="px-5 pt-6 pb-4 text-[12px] text-muted-foreground">
        {metric === "timeSavedMs"
          ? `Estimated against typing at ${TYPING_WORDS_PER_MINUTE} words per minute, minus dictation time.`
          : "Includes inserted and recovered dictations on this device."}
      </p>
    </section>
  );
}

function MostUsedApps({ rows }: { rows: AppRow[] }) {
  const labels = rows.map((row) =>
    `${row.label} ${formatPercent(row.share)}, ${formatDictationCount(row.count)}`,
  );
  return (
    <section className="rounded-xl border bg-card px-5 py-4">
      <h2 className="font-semibold">Most used apps</h2>
      <div role="img" aria-label={`App usage: ${labels.join("; ")}.`} className="mt-4 space-y-3">
        {rows.map((row) => (
          <div key={row.label}>
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <span>{row.label}</span>
              <span className="text-[12px] text-muted-foreground tabular-nums">
                {formatDictationCount(row.count)} · {formatPercent(row.share)}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary" style={{ width: `${row.share * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

type AnalyticsSnapshotState = {
  error: string | null;
  latestKey: string | null;
  month: AnalyticsSummary;
  status: "idle" | "loading" | "loaded" | "error";
  summary: AnalyticsSummary;
};

function emptySnapshot(): AnalyticsSnapshotState {
  return {
    error: null,
    latestKey: null,
    status: "idle",
    summary: buildAnalyticsSummary([]),
    month: buildAnalyticsSummary([], 30),
  };
}

let analyticsSnapshotState = emptySnapshot();
let analyticsSnapshotLoadPromise: Promise<void> | null = null;
const analyticsSnapshotListeners = new Set<() => void>();

export function useAnalyticsSnapshot(): AnalyticsSnapshotState {
  const snapshot = useSyncExternalStore(
    subscribeToAnalyticsSnapshot,
    getAnalyticsSnapshot,
    getAnalyticsSnapshot,
  );

  useEffect(() => {
    void checkSnapshot();
    window.addEventListener("focus", checkSnapshot);
    const timer = window.setInterval(checkSnapshot, 30_000);
    return () => {
      window.removeEventListener("focus", checkSnapshot);
      window.clearInterval(timer);
    };
  }, []);

  return snapshot;
}

function latestKey(record?: DictationRecord) {
  return record ? `${record.recordId}/${record.insertion.status}` : null;
}

async function checkSnapshot() {
  const cached = analyticsSnapshotState;
  if (cached.status === "loading") return;
  if (cached.status !== "loaded" || cached.summary.trendRows[6].key !== formatDateKey(new Date(Date.now()))) {
    return refreshAnalyticsSnapshot();
  }
  // A dictation can finish in another window while Home is unmounted.
  if (document.hidden) return;
  try {
    const [latest] = await getRecentDictationRecords(1);
    if (cached === analyticsSnapshotState && latestKey(latest) !== cached.latestKey) {
      return refreshAnalyticsSnapshot();
    }
  } catch {
    // Keep the cached view until the next check or explicit refresh.
  }
}

export function resetAnalyticsSnapshotCacheForTests() {
  analyticsSnapshotLoadPromise = null;
  setAnalyticsSnapshotState(emptySnapshot());
}

function subscribeToAnalyticsSnapshot(listener: () => void) {
  analyticsSnapshotListeners.add(listener);

  return () => {
    analyticsSnapshotListeners.delete(listener);
  };
}

function getAnalyticsSnapshot() {
  return analyticsSnapshotState;
}

function emitAnalyticsSnapshotChange() {
  for (const listener of analyticsSnapshotListeners) {
    listener();
  }
}

function setAnalyticsSnapshotState(nextState: AnalyticsSnapshotState) {
  analyticsSnapshotState = nextState;
  emitAnalyticsSnapshotChange();
}

export async function refreshAnalyticsSnapshot() {
  if (analyticsSnapshotState.status === "loading") {
    return analyticsSnapshotLoadPromise;
  }

  if (!isTauriRuntime()) {
    setAnalyticsSnapshotState({
      ...emptySnapshot(),
      error: "Analytics reads local activity only in the desktop runtime.",
      status: "error",
    });
    return null;
  }

  setAnalyticsSnapshotState({
    ...analyticsSnapshotState,
    error: null,
    status: "loading",
  });

  analyticsSnapshotLoadPromise = getAllRecentDictationRecords()
    .then((records) => {
      setAnalyticsSnapshotState({
        error: null,
        latestKey: latestKey(records[0]),
        month: buildAnalyticsSummary(records, 30),
        status: "loaded",
        summary: buildAnalyticsSummary(records),
      });
    })
    .catch((loadError: unknown) => {
      setAnalyticsSnapshotState({
        ...emptySnapshot(),
        error:
          loadError instanceof Error
            ? loadError.message
            : "Failed to load local analytics.",
        status: "error",
      });
    })
    .finally(() => {
      analyticsSnapshotLoadPromise = null;
    });

  return analyticsSnapshotLoadPromise;
}

export function buildAnalyticsSummary(records: DictationRecord[], days: 7 | 30 = 7): AnalyticsSummary {
  const today = new Date(Date.now());
  const trendRows = Array.from({ length: days }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + index + 1);
    return {
      key: formatDateKey(date),
      label: formatWeekday(date),
      dateLabel: formatShortDate(date),
      words: 0,
      dictations: 0,
      timeSavedMs: 0,
    };
  });
  const buckets = new Map(trendRows.map((row) => [row.key, row]));
  const appCounts = new Map<string, number>();
  const insertionTimes: number[] = [];
  let words = 0;
  let timeSavedMs = 0;
  let dictations = 0;

  for (const record of records) {
    if (record.mode !== "dictation" || !isSuccessful(record)) continue;
    const date = parseRecordDate(record);
    const row = date && buckets.get(formatDateKey(date));
    if (!row) continue;

    const wordCount = getWordCount(record);
    const savedMs = getSavedTimeMs(record, wordCount);
    words += wordCount;
    timeSavedMs += savedMs;
    dictations++;
    row.words += wordCount;
    row.timeSavedMs += savedMs;
    row.dictations++;

    const label = formatAppLabel(record.target.windowTitle);
    appCounts.set(label, (appCounts.get(label) ?? 0) + 1);

    if (record.insertion.status === "inserted") {
      const stopped = Date.parse(record.timeline?.recordingStoppedAt ?? "");
      const inserted = Date.parse(record.timeline?.insertionCompletedAt ?? "");
      if (inserted >= stopped) insertionTimes.push(inserted - stopped);
    }
  }

  insertionTimes.sort((a, b) => a - b);
  const middle = Math.floor(insertionTimes.length / 2);
  const medianInsertionMs = insertionTimes.length
    ? (insertionTimes[middle] + insertionTimes[Math.floor((insertionTimes.length - 1) / 2)]) / 2
    : null;

  return {
    activeDays: trendRows.filter((row) => row.dictations > 0).length,
    appRows: [...appCounts.entries()]
      .map(([label, count]) => ({ label, count, share: count / dictations }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 5),
    dateRangeLabel: buildDateRangeLabel(trendRows),
    dictations,
    medianInsertionMs,
    timeSavedMs,
    todayTimeSavedMs: trendRows[days - 1]?.timeSavedMs ?? 0,
    trendRows,
    words,
  };
}

function getWordCount(record: DictationRecord): number {
  const text = record.transcript.finalText || record.transcript.rawText;
  const words = text.trim().match(/\S+/g);

  if (words) {
    return words.length;
  }

  return Math.ceil(record.transcript.characterCount / 5);
}

function getSavedTimeMs(record: DictationRecord, words: number): number {
  const estimatedTypingMs = (words / TYPING_WORDS_PER_MINUTE) * 60_000;
  const dictationMs = getEndToEndMs(record);
  if (dictationMs === null) return 0;

  return Math.max(0, Math.round(estimatedTypingMs - dictationMs));
}

function getEndToEndMs(record: DictationRecord): number | null {
  const started = Date.parse(
    record.timeline?.recordingStartedAt ?? record.startedAt ?? "",
  );
  const ended = Date.parse(
    record.timeline?.insertionCompletedAt ?? record.endedAt ?? "",
  );

  if (Number.isFinite(started) && Number.isFinite(ended) && ended >= started) {
    return ended - started;
  }

  return null;
}

function isSuccessful(record: DictationRecord): boolean {
  return (
    record.insertion.status === "inserted" ||
    record.insertion.status === "recovered"
  );
}

function parseRecordDate(record: DictationRecord): Date | null {
  const timestamp = Date.parse(record.capturedAt);

  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function formatAppLabel(windowTitle: string | null | undefined): string {
  // Unrecognized titles can contain private document names or browser tabs.
  const title = windowTitle?.trim() ?? "";
  if (/\b(?:visual studio code|vs code)$/i.test(title)) return "VS Code";
  if (/\bchrome$/i.test(title)) return "Chrome";
  if (/\bnotepad$/i.test(title)) return "Notepad";
  if (/\bvaak$/i.test(title)) return "Vaak";
  if (/\bMicrosoft Edge$/i.test(title)) return "Edge";
  if (/\bFirefox$/i.test(title)) return "Firefox";
  return "Other";
}

function buildDateRangeLabel(rows: TrendRow[]): string {
  return `${rows[0].dateLabel} – ${rows[rows.length - 1].dateLabel}`;
}

export function formatSavedTime(value: number): string {
  const seconds = Math.round(value / 1000);
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 0,
  }).format(value);
}

function formatDictationCount(value: number): string {
  return `${formatNumber(value)} ${value === 1 ? "dictation" : "dictations"}`;
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function formatShortDate(date: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
  }).format(date);
}

function formatWeekday(date: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
  }).format(date);
}
