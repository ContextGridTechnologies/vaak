import { useCallback, useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { Check, Copy, Download, LoaderCircle, Pause, Pencil, Play, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { languageName } from "@/features/dictation/dictationLanguage";
import { getDeviceModels, localModelName, type DeviceInventory } from "@/features/settings/speech-provider/speechDisplay";
import { normalizeError } from "@/lib/errors";
import { invokeTauri } from "@/lib/tauri/runtime";
import { duration } from "./recorder";

type Turn = { startFrame: number; endFrame: number; speaker: number; text: string | null };
type Engine = "standard" | "titanet";
const speakerModels = { standard: "3D-Speaker", titanet: "NVIDIA TitaNet Small" };
type Result = { engine?: Engine; model: string; language: string; turns: Turn[]; names: Record<string, string> };
type Props = {
  id: string; startFrame: number; endFrame: number; inventory: DeviceInventory;
  play: (start: number, end: number) => void; onSaved?: () => void;
  setInventory: (next: DeviceInventory) => void;
};
const whisperLanguages = { auto: "Auto detect", hi: "Hindi / Hinglish", en: "English" };
const label = (data: Result, n: number) => n ? data.names[n] || "Speaker " + n : "Speaker unclear";

// Keep the raw local result intact. Low-volume turns can generate a loop
// of combining marks. Do not present or copy that loop as confirmed words.
function readableTurn(turn: Turn): Turn {
  if (!turn.text) return turn;
  const cleaned = turn.text.replace(/(\p{M})\1{2,}/gu, "$1");
  if (cleaned === turn.text) return turn;
  return { ...turn, text: cleaned.length * 2 <= turn.text.length ? "" : cleaned };
}

export function SpeakerTranscript({ id, startFrame, endFrame, inventory, play, onSaved, setInventory }: Props) {
  const [choice, setChoice] = useState<Engine>();
  const request = useCallback((request: Record<string, unknown>, engine?: Engine) =>
    invokeTauri<Result | null>("meeting_speakers", { id, startFrame, endFrame, request, ...(engine ? { engine } : {}) }),
    [id, startFrame, endFrame]);
  const [data, setData] = useState<Result | null>();
  const [modelChoice, setModelChoice] = useState("");
  const [language, setLanguage] = useState("auto");
  const [status, setStatus] = useState("");
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [copied, setCopied] = useState(false);
  const [rename, setRename] = useState<{ speaker: number; value: string }>();
  const [pausing, setPausing] = useState(false);
  const [repair, setRepair] = useState(false);
  const stop = useRef(false);
  const active = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    let current = true;
    mounted.current = true;
    void request({ kind: "load" }, choice).then(value => {
      if (current) { setData(value); setError(""); }
    }).catch(e => { if (current) setError(normalizeError(e)); });
    return () => { current = false; mounted.current = false; stop.current = true; };
  }, [request, retry, choice]);

  const model = data?.model || modelChoice || inventory.models.find(m => m.id === inventory.selected)?.id || "base";
  const item = inventory.models.find(m => m.id === model);
  const languages: Record<string, string> = item?.languages ? {
    auto: "Auto detect",
    ...Object.fromEntries(item.languages.map(code => [code, code === "hi" ? "Hindi / Hinglish" : languageName(code)])),
  } : whisperLanguages;
  const speakers = data ? [...new Set(data.turns.map(t => t.speaker).filter(Boolean))] : [];
  const engine = data ? data.engine ?? "standard" : choice ??
    (inventory.titanetBytes === 0 && inventory.speakerBytes ? "titanet" : "standard");
  const speakerBytes = engine === "titanet" ? inventory.titanetBytes : inventory.speakerBytes;
  const speakerAsset = engine === "titanet" ? "meeting-speakers-titanet" : "meeting-speakers";
  const target = inventory.titanetBytes === undefined ? undefined : engine;
  const downloadSize = Math.ceil(((data ? 0 : speakerBytes ?? 0) +
    (item?.ready ? 0 : (item?.bytes ?? 0) + (item?.runtimeBytes ?? inventory.runtimeBytes))) / 1_000_000);
  const done = data?.turns.filter(t => t.text !== null).length ?? 0;
  const complete = !!data && data.turns.length === done;
  const downloading = status.startsWith("Downloading");
  const busy = !!status;
  const visibleTurns = data?.turns.map(readableTurn) ?? [];
  const text = data && visibleTurns.filter(t => t.text).map(t =>
    duration(t.startFrame) + "  " + label(data, t.speaker) + "  " + t.text).join("\n\n");
  const unclear = visibleTurns.filter(t => t.text === "").length;

  async function run() {
    if (active.current || data === undefined || complete || !item) return;
    stop.current = false;
    active.current = true;
    setPausing(false);
    setCopied(false);
    setError("");
    try {
      const downloads = [];
      if (!item.ready || repair) downloads.push(model);
      if (!data && (speakerBytes || repair)) downloads.push(speakerAsset);
      for (const asset of downloads) {
        setStatus(asset === speakerAsset ? "Downloading " + speakerModels[engine] : "Downloading " + localModelName(asset));
        setPercent(0);
        const events = new Channel<number>();
        events.onmessage = n => { if (mounted.current) setPercent(n); };
        await invokeTauri("device_download", { model: asset, events });
        if (stop.current) return;
        const next = await getDeviceModels();
        if (stop.current) return;
        setInventory(next);
      }
      setRepair(false);
      let result = data;
      if (!result) {
        setStatus("Finding speakers on this computer");
        result = await request({ kind: "scan", model, language }, target);
        if (!result) throw new Error("Speaker analysis did not finish.");
        if (!mounted.current) return;
        setData(result);
        onSaved?.();
      }
      for (let index = done; index < result.turns.length && !stop.current; index++) {
        if (result.turns[index].text !== null) continue;
        setStatus("Transcribing speech");
        result = await request({ kind: "next", index }, target);
        if (!result || result.turns[index]?.text == null) throw new Error("Reopen the transcript to continue.");
        if (mounted.current) setData(result);
      }
    } catch (e) {
      if (mounted.current) {
        const message = normalizeError(e);
        setError(message);
        if (/missing or changed|missing or altered|download.*again|runtime changed/i.test(message)) setRepair(true);
      }
    } finally {
      active.current = false;
      if (mounted.current) { setStatus(""); setPausing(false); }
    }
  }

  async function saveName() {
    if (!rename || busy) return;
    setError("");
    setStatus("Saving name");
    try {
      const updated = await request({ kind: "name", speaker: rename.speaker, name: rename.value.trim() }, target);
      if (!updated) throw new Error("Could not save this speaker name.");
      if (mounted.current) { setData(updated); setRename(undefined); setCopied(false); }
    } catch (e) {
      if (mounted.current) setError(normalizeError(e));
    } finally { if (mounted.current) setStatus(""); }
  }

  return <div className="space-y-3">
    {data === undefined && !error && <p role="status">Opening speaker transcript…</p>}
    {inventory.titanetBytes !== undefined && !busy && (data !== undefined || error) &&
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">Speaker model
          <select className="rounded-lg border bg-background p-2" disabled={!!rename} value={engine}
            onChange={event => {
              if (data) {
                setModelChoice(data.model);
                setLanguage(data.language);
              }
              setData(undefined);
              setCopied(false);
              setError("");
              setRepair(false);
              setChoice(event.target.value as Engine);
            }}>
            {Object.entries(speakerModels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
        <span className="text-xs text-muted-foreground">Local CPU · Results saved separately for each model</span>
      </div>}
    {data === null && !busy && <>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">Language
          <select className="rounded-lg border bg-background p-2" value={language}
            onChange={e => setLanguage(e.target.value)}>
            {Object.entries(languages).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2">Speech model
          <select className="rounded-lg border bg-background p-2" value={model} onChange={e => { setModelChoice(e.target.value); setLanguage("auto"); }}>
            {inventory.models.map(m => <option key={m.id} value={m.id}>{localModelName(m.id)}{!m.ready ? " · download" : ""}</option>)}
          </select>
        </label>
      </div>
      <p className="text-muted-foreground">The speaker model groups voices. The speech model transcribes the words.{languages.hi && " For mixed Hindi and English, choose Hindi / Hinglish."}</p>
    </>}
    {data !== undefined && !busy && !complete && <div className="flex flex-wrap items-center gap-3">
      <Button onClick={run} disabled={!item || !!rename}>
        {downloadSize || repair ? <Download /> : <Users />}
        {repair ? "Verify models & retry" : downloadSize ? "Download & transcribe · " + downloadSize + " MB" :
          data ? "Resume speaker transcript" : "Transcribe with speakers"}
      </Button>
      <span className="text-xs text-muted-foreground">On this computer · No credits</span>
    </div>}
    {busy && <div className="flex flex-wrap items-center gap-2" role="status">
      <LoaderCircle className="size-4 animate-spin" />{pausing ? "Pausing after this step…" : status}
      {downloading && <><progress aria-label="Model download" max={100} value={percent} className="accent-primary" />{percent}%</>}
      {status !== "Saving name" && <Button variant="outline" size="sm" disabled={pausing} onClick={() => {
        stop.current = true;
        setPausing(true);
        if (downloading) void invokeTauri("device_pause").catch(e => setError(normalizeError(e)));
      }}><Pause />{downloading ? "Pause download" : "Pause after step"}</Button>}
    </div>}
    {error && <div role="alert" className="text-destructive">{error}
      {data === undefined && <Button size="sm" variant="ghost" onClick={() => setRetry(n => n + 1)}>Reload</Button>}
    </div>}
    {data && <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{localModelName(data.model)} · {languages[data.language]} · {complete ? "Saved on this device" : done + " / " + data.turns.length + " turns saved"}</span>
        {text && <Button size="sm" variant="ghost" onClick={async () => {
          try { await navigator.clipboard.writeText(text); setCopied(true); }
          catch { setError("Could not copy. Select the transcript text instead."); }
        }}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy with speakers"}</Button>}
      </div>
      {!complete && <div className="space-y-1"><progress aria-label="Speaker transcript progress" className="w-full accent-primary" value={done} max={data.turns.length} />
        <p className="text-xs text-muted-foreground">Each turn is saved locally. Leaving pauses after the current turn.</p>
      </div>}
      {data.turns.length === 0 ? <p role="status">No distinct speech detected in this range. Check playback or try a different section.</p> : <>
        <p className="text-xs text-muted-foreground">Labels are estimates. Short, faint or overlapping voices may be unclear.
          {unclear > 0 && " Unclear speech is left out of copied text."}
        </p>
        {speakers.length > 0 && <div className="flex flex-wrap gap-2">
          {speakers.map(n => <Button key={n} disabled={busy} variant="outline" size="sm" aria-label={"Name " + label(data, n)}
            onClick={() => setRename({ speaker: n, value: data.names[n] || "" })}><Pencil />{label(data, n)}</Button>)}
        </div>}
        {rename && <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void saveName(); }}>
          <input className="min-w-0 rounded-lg border bg-background px-3" aria-label="Speaker name" placeholder={"Speaker " + rename.speaker}
            value={rename.value} autoFocus maxLength={60} onChange={e => setRename({ ...rename, value: e.target.value })} />
          <Button disabled={busy} type="submit">Save name</Button>
          <Button disabled={busy} type="button" variant="ghost" onClick={() => setRename(undefined)}>Cancel</Button>
        </form>}
        <ol aria-label="Speaker turns" className="max-h-96 divide-y overflow-y-auto">
          {visibleTurns.map(t => <li className="flex items-start gap-3 py-3" key={t.startFrame}>
            <Button className="shrink-0 tabular-nums" size="sm" variant="secondary" onClick={() => play(t.startFrame,t.endFrame)}>
              <Play />{duration(t.startFrame)}
            </Button>
            <div className="min-w-0 space-y-1 wrap-anywhere">
              <p className={t.speaker ? "font-medium text-primary" : "text-muted-foreground"}>{label(data, t.speaker)}</p>
              {t.text ? <p className="whitespace-pre-wrap">{t.text}</p> :
                <p className="text-muted-foreground">{t.text === null ? "Awaiting transcription" : "Unclear speech · Play to check"}</p>}
            </div>
          </li>)}
        </ol>
      </>}
    </>}
  </div>;
}
