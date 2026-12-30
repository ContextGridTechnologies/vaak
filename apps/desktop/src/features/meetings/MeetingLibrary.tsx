import { useEffect, useState } from "react";
import { MeetingTranscript } from "./MeetingTranscript";
import { ArrowLeft, AudioLines, Check, Download, Ellipsis, HardDrive, Pencil, Play, Scissors, Square, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { duration, FRAME_RATE, recorder, type Meeting, type Status } from "./recorder";

type Props = {
  meetings: Meeting[];
  selected?: string;
  justSaved?: string;
  select: (id?: string) => void;
  busy: boolean;
  status?: Status;
  run: (task: () => Promise<void>) => Promise<void>;
  reload: () => Promise<void>;
  showStatus: (status: Status) => void;
  notify: (text: string) => void;
};

function timestamp(item: Meeting) {
  return new Date(item.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
}

function soundWarning(item: Meeting) {
  if (item.quietMic && (item.quietOutput || item.quietTab)) return "No sound detected";
  if (item.tabGap && !item.quietTab) return item.quietMic
    ? "No microphone signal detected. Some tab audio is missing" : "Some tab audio is missing";
  if (item.quietMic) return "No microphone signal detected";
  if (item.quietTab) return "No sound detected from the shared tab";
  return item.quietOutput ? "No computer sound detected" : "";
}

function Timeline({ item, start = 0, end, position }: {
  item: Meeting; start?: number; end: number; position?: number;
}) {
  const [peaks, setPeaks] = useState<number[]>([]);
  useEffect(() => {
    let current = true;
    void recorder.waveform(item.id).then(data => {
      if (current && data) setPeaks(data);
    }).catch(() => { /* The time controls work even if the waveform is unavailable. */ });
    return () => { current = false; };
  }, [item.id]);
  const percent = (frame: number) => Math.max(0, Math.min(100, 100 * frame / item.frames)) + "%";
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center gap-[2px]">
      {peaks.length === 0 && <div className="h-1 w-full rounded-full bg-muted-foreground/30" />}
      {peaks.map((peak, i) => {
        const frame = item.frames * i / peaks.length;
        return <span key={i} className={`min-w-0 flex-1 rounded-full ${frame >= start && frame < end ? "bg-primary" : "bg-muted-foreground/35"}`}
          style={{ height: Math.max(2, Math.sqrt(peak / 32768) * 100) + "%" }} />;
      })}
      {position !== undefined && <span className="absolute h-full w-0.5 bg-primary" style={{ left: percent(position) }} />}
    </div>
  );
}

export function MeetingLibrary({ meetings, selected, justSaved, select, busy, status, run, reload, showStatus, notify }: Props) {
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<string>();
  const [clipping, setClipping] = useState(false);
  const [selection, setSelection] = useState<{ id: string; start: number; end: number }>();
  const [menu, setMenu] = useState<string>();
  const [opensUp, setOpensUp] = useState(false);
  const chosen = meetings.find(row => row.id === selected);

  function open(id?: string, clip = false) {
    setClipping(clip);
    setSelection(undefined);
    setEditing(undefined);
    setDeleting(undefined);
    setMenu(undefined);
    select(id);
  }

  function play(id: string, offset: number | null, endFrame?: number) {
    void run(async () => {
      if (offset === null) await recorder.stopPlayback();
      else await recorder.play(id, offset, endFrame);
      showStatus(await recorder.status());
    });
  }

  function rename(row: Meeting) {
    setEditing(row.id);
    setName(row.title);
    setDeleting(undefined);
    setMenu(undefined);
  }

  function exportFile(id: string, clip?: { startFrame: number; endFrame: number }) {
    setMenu(undefined);
    void run(async () => notify("Saved to " + await recorder.exportWav(id, clip)));
  }

  function nameForm(row: Meeting) {
    return <form className="flex flex-wrap items-center gap-2 py-2" onSubmit={e => {
      e.preventDefault();
      if (!name.trim()) return;
      void run(async () => {
        await recorder.rename(row.id, name.trim());
        setEditing(undefined);
        await reload();
      });
    }}>
      <input aria-label="New meeting name" value={name} autoFocus onFocus={e => e.currentTarget.select()}
        onChange={e => setName(e.target.value)} maxLength={100} className="h-10 min-w-0 flex-1 rounded-lg border bg-background px-3" />
      <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(undefined)}>Cancel</Button>
      <Button type="submit" disabled={!name.trim() || busy}>Save name</Button>
    </form>;
  }

  const local = <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><HardDrive className="size-4" /> On this device</span>;
  if (chosen) {
    const { id, title, frames } = chosen;
    const playing = status?.playingId === id;
    const range = selection?.id === id ? selection : { start: 0, end: frames };
    const partial = range.start !== 0 || range.end !== frames;
    const clips = [...(chosen.transcriptRanges ?? [])];
    const newClip = partial && !clips.some(([start, end]) => start === range.start && end === range.end);
    if (newClip) clips.push([range.start, range.end]);
    const position = playing ? status.playbackFrames : 0;
    function chooseClip() {
      if (playing) play(id, null);
      setClipping(true);
    }
    return <section aria-label="Recording player" className="space-y-5">
      <div className="flex items-center justify-between">
        <Button variant="ghost" disabled={busy} onClick={() => {
          if (playing) play(id, null);
          open();
        }}><ArrowLeft /> Meetings</Button>{local}
      </div>
      <article className="space-y-4 rounded-2xl border bg-muted/25 p-6">
        {clipping ? <div className="flex items-center justify-between border-b pb-3">
          <h2 className="text-lg font-semibold">Make clip</h2>
          <Button disabled={busy} variant="ghost" onClick={() => { if (playing) play(id, null); setClipping(false); }}>Cancel</Button>
        </div> : justSaved === id && <p role="status" className="flex items-center gap-2 font-medium text-success"><Check className="size-4" />Just saved</p>}
        <div>
          {editing === id ? nameForm(chosen) : <div className="flex flex-wrap items-center gap-3">
            <h2 className="min-w-0 text-xl font-semibold tracking-tight wrap-anywhere">{title}</h2>
            {!clipping && <Button size="sm" variant="ghost" className="text-primary" disabled={busy} onClick={() => rename(chosen)}><Pencil /> Rename</Button>}
          </div>}
          <p className="mt-1 text-sm text-muted-foreground">{timestamp(chosen)} · {duration(frames)} {chosen.recovered && <strong>Recovered</strong>}</p>
        </div>
        {soundWarning(chosen) && <p role="alert" className="rounded-lg bg-warning/15 p-3">
          {soundWarning(chosen)}. {chosen.quietMic ? "Check the shared microphone in Recording settings before your next call." : "Play this recording to check the audio."}
        </p>}
        {clipping ? <ClipSelection meeting={chosen} busy={busy} playing={playing} position={position}
          transcribe={(start, end) => { setSelection({ id, start, end }); setClipping(false); }}
          preview={(start, end) => play(id, playing ? null : start, end)}
          save={(startFrame, endFrame) => exportFile(id, { startFrame, endFrame })} /> : <>
          <div>
            <div className="relative h-[72px] rounded-md focus-within:ring-2 focus-within:ring-ring">
              <Timeline item={chosen} end={position} position={position} />
              <input type="range" className="absolute inset-0 size-full cursor-pointer opacity-0" aria-label="Seek recording"
                value={position} min={0} max={Math.max(0, frames - 1)} step={FRAME_RATE} disabled={busy}
                onChange={e => play(id, e.target.valueAsNumber)} />
            </div>
            <div className="mt-2 flex justify-between text-xs text-muted-foreground tabular-nums">
              <span>{duration(position)}</span><span>{duration(frames)}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => play(id, playing ? null : 0)}>
              {playing ? <><Square />Stop playback</> : <><Play />Play</>}
            </Button>
            <Button variant="outline" disabled={busy} onClick={chooseClip}>
              <Scissors /> Make clip
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => exportFile(id)}><Download /> Export full recording</Button>
          </div>
        </>}
      </article>
      {!clipping && <MeetingTranscript key={[id, range.start, range.end].join("-")} id={id}
        startFrame={range.start} endFrame={range.end} play={(start, end) => play(id, start, end)}
        onSaved={newClip ? () => { void reload().catch(() => notify("Reopen Meetings to refresh saved clips.")); } : undefined}>
        <select aria-label="Transcript range" disabled={busy}
          className="h-8 max-w-full cursor-pointer rounded-lg border bg-background px-2 text-xs tabular-nums"
          value={partial ? range.start + "-" + range.end : "full"}
          onChange={e => {
            if (e.target.value === "new") return chooseClip();
            const clip = clips.find(([start, end]) => start + "-" + end === e.target.value);
            setSelection(clip && { id, start: clip[0], end: clip[1] });
          }}>
          <option value="full">Full recording</option>
          {clips.map(([start, end]) => <option key={start + "-" + end} value={start + "-" + end}>
            {duration(start)} – {duration(Math.ceil(end / FRAME_RATE) * FRAME_RATE)}
          </option>)}
          <option value="new">Choose a section…</option>
        </select>
      </MeetingTranscript>}
    </section>;
  }

  return <section aria-label="Saved recordings">
    <div className="mb-3 flex items-center justify-between gap-2">
      <h2 className="text-lg font-semibold tracking-tight">Saved recordings</h2>{local}
    </div>
    {meetings.length === 0 && <div className="flex items-center gap-4 border-t py-5">
      <AudioLines className="mx-1 size-7 shrink-0 text-muted-foreground" />
      <p>No recordings yet. Record a meeting to listen or make a clip here.</p>
    </div>}
    {meetings.map(item => {
      const { id, title, frames } = item;
      const description = `${title}, ${timestamp(item)}, ${duration(frames)}`;
      return <article key={id} className="border-t py-4 last:border-b">
        <div className="flex items-center gap-3">
          <Button variant="secondary" size="icon" className="size-10 rounded-full" disabled={busy}
            aria-label={"Play " + description} onClick={() => { open(id); play(id, 0); }}>
            <Play className="size-4 fill-current" />
          </Button>
          <button type="button" className="min-w-0 flex-1 rounded-lg text-left hover:text-primary" disabled={busy}
            aria-label={"Open " + description} onClick={() => open(id)}>
            <span className="block truncate font-medium">{title}</span>
            <span className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              {timestamp(item)}{item.recovered && <span className="font-medium text-primary">Recovered</span>}
              {soundWarning(item) && <span className="font-medium text-primary">{soundWarning(item)}</span>}
            </span>
          </button>
          <span className="text-sm text-muted-foreground tabular-nums">{duration(frames)}</span>
          <div className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(undefined); }}
            onKeyDown={e => { if (e.key === "Escape") { setMenu(undefined); e.currentTarget.querySelector("button")?.focus(); } }}>
            <Button variant="ghost" size="icon" aria-label={"More actions for " + description} aria-expanded={menu === id}
              disabled={busy} onClick={e => {
                const bounds = e.currentTarget.getBoundingClientRect();
                setOpensUp(window.innerHeight - bounds.bottom < 190 && bounds.top >= 190);
                setMenu(menu === id ? undefined : id);
              }}><Ellipsis /></Button>
            {menu === id && <div className={`absolute right-0 z-20 grid min-w-52 rounded-xl border bg-popover p-1.5 shadow-lg ${opensUp ? "bottom-full" : "top-full"}`}>
              <Button variant="ghost" className="justify-start" onClick={() => rename(item)}><Pencil /> Rename</Button>
              <Button variant="ghost" className="justify-start" onClick={() => open(id, true)}><Scissors /> Make clip</Button>
              <Button variant="ghost" className="justify-start" onClick={() => exportFile(id)}><Download /> Export full recording</Button>
              <Button variant="ghost" className="justify-start text-destructive" onClick={() => { setMenu(undefined); setEditing(undefined); setDeleting(id); }}><Trash2 /> Delete</Button>
            </div>}
          </div>
        </div>
        {editing === id && nameForm(item)}
        {deleting === id && <div role="group" aria-label="Confirm deletion" className="mt-3 flex flex-wrap items-center gap-2">
          <p className="mr-auto">Permanently delete this recording and its transcripts from Vaak?</p>
          <Button variant="outline" disabled={busy} onClick={() => setDeleting(undefined)}>Cancel</Button>
          <Button variant="destructive" disabled={busy} onClick={() => void run(async () => {
            if (status?.playingId === id) await recorder.stopPlayback();
            await recorder.remove(id);
            setDeleting(undefined);
            await reload();
          })}>Delete recording</Button>
        </div>}
      </article>;
    })}
  </section>;
}

function parseTime(value: string) {
  if (!/^(?:\d{1,2}:)?[0-5]?\d:[0-5]\d$/.test(value)) return NaN;
  return value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

function ClipSelection({ meeting, busy, playing, position, preview, save, transcribe }: {
  meeting: Meeting;
  busy: boolean;
  playing: boolean;
  position: number;
  preview: (start: number, end: number) => void;
  save: (start: number, end: number) => void;
  transcribe: (start: number, end: number) => void;
}) {
  const total = Math.ceil(meeting.frames / FRAME_RATE);
  const [from, setFrom] = useState("00:00:00");
  const [to, setTo] = useState(duration(total * FRAME_RATE));
  const start = parseTime(from) * FRAME_RATE;
  const end = parseTime(to) * FRAME_RATE;
  // The displayed final second can include a partial packet.
  const last = end === total * FRAME_RATE ? meeting.frames : end;
  const valid = start < last && last <= meeting.frames;
  const field = "h-9 w-28 rounded-md border bg-background px-2 tabular-nums";

  const slider = "pointer-events-none absolute inset-0 size-full appearance-none bg-transparent accent-primary focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:cursor-ew-resize [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-7 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary";
  return (
    <div className="space-y-4">
      <div className="relative h-16">
        <Timeline item={meeting} start={valid ? start : 0} end={valid ? last : 0} position={playing ? position : undefined} />
        {valid && <div className="pointer-events-none absolute h-full border-x-2 border-primary bg-primary/10"
          style={{ left: 100 * start / meeting.frames + "%", width: 100 * (last - start) / meeting.frames + "%" }} />}
        <input type="range" aria-label="Clip start" min={0} max={total} step={1} className={slider}
          disabled={busy || playing} value={valid ? start / FRAME_RATE : 0}
          onChange={e => setFrom(duration(Math.min(e.target.valueAsNumber, valid ? end / FRAME_RATE - 1 : total - 1) * FRAME_RATE))} />
        <input type="range" aria-label="Clip end" min={0} max={total} step={1} className={slider}
          disabled={busy || playing} value={valid ? end / FRAME_RATE : total}
          onChange={e => setTo(duration(Math.max(e.target.valueAsNumber, valid ? start / FRAME_RATE + 1 : 1) * FRAME_RATE))} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">From
          <input className={field} disabled={busy || playing} value={from} onChange={e => setFrom(e.target.value)} />
        </label>
        <label className="flex items-center gap-2">To
          <input className={field} disabled={busy || playing} value={to} onChange={e => setTo(e.target.value)} />
        </label>
        {valid && <span className="ml-auto text-muted-foreground">
          {last - start < FRAME_RATE ? "Less than a second" : duration(last - start)} selected
        </span>}
      </div>
      {!valid && <p role="alert">Enter a start and a later end within the recording, using mm:ss or hh:mm:ss.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={busy || !valid} onClick={() => preview(start, last)}>
          {playing ? <><Square /> Stop playback</> : <><Play /> Play selection</>}
        </Button>
        <Button disabled={busy || !valid} onClick={() => save(start, last)}>
          <Download /> Export {valid && last - start >= FRAME_RATE ? duration(last - start) + " " : ""}clip
        </Button>
        <Button variant="outline" disabled={busy || playing || !valid} onClick={() => transcribe(start, last)}>Transcribe selection</Button>
        {playing && <span role="status">{duration(position)}</span>}
      </div>
    </div>
  );
}
