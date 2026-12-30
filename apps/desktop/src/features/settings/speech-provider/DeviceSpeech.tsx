import { useEffect, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { CheckCircle2, Download, HardDrive, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { normalizeError } from "@/lib/errors";
import { invokeTauri } from "@/lib/tauri/runtime";
import { deviceAudio } from "@/lib/tauri/providers";
import { loadOnboardingProviderTestAudio } from "./onboardingProviderVerification";
import { getDeviceModels, localModelName, type DeviceInventory } from "./speechDisplay";

const mb = (bytes: number) => Math.ceil(bytes / 1_000_000) + " MB";

type LocalModel = DeviceInventory["models"][number];

function suggestion(inventory: DeviceInventory) {
  const language = inventory.preferredLanguage || navigator.language.split("-")[0];
  const code = language === "hinglish" ? "hi" : language;
  return inventory.models.find(m => m.languages?.some(id => id === code || id.startsWith(code + "-")))?.id;
}

function prefersOllama(inventory?: DeviceInventory) {
  return inventory && (!inventory.direct || inventory.selected?.startsWith("ollama/"));
}

function initialModel(inventory: DeviceInventory) {
  return inventory.models.find(m => m.id === inventory.selected)?.id ?? suggestion(inventory) ?? "tiny";
}

export function DeviceSpeech({ onVerified, initialInventory, onActivated, onBusyChange, activeModel }: {
  activeModel?: string | null;
  onVerified?: (verified: boolean) => void;
  initialInventory?: DeviceInventory;
  onActivated?: (model: string) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [inventory, setInventory] = useState(initialInventory);
  const [source, setSource] = useState<"direct" | "ollama">(prefersOllama(initialInventory) ? "ollama" : "direct");
  const [choice, setChoice] = useState(() => initialInventory
    ? (prefersOllama(initialInventory) ? initialInventory.selected ?? "" : initialModel(initialInventory))
    : "tiny");
  const [server, setServer] = useState<{ version: string; models: string[] }>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState("");

  useEffect(() => {
    let live = true;
    const load = initialInventory ? Promise.resolve(initialInventory) : getDeviceModels();
    load.then(data => {
      if (!live) return;
      setInventory(data);
      if (prefersOllama(data)) {
        setSource("ollama");
        setChoice(data.selected ?? "");
      } else {
        setSource("direct");
        setChoice(initialModel(data));
      }
    }).catch(e => { if (live) setError(normalizeError(e)); });
    return () => { live = false; };
  }, [initialInventory]);

  function choose(id: string) {
    setChoice(id);
    setError("");
    setResult("");
    onVerified?.(false);
  }

  async function perform(action: string, task: () => Promise<void>) {
    setBusy(action);
    onBusyChange?.(true);
    setError("");
    setResult("");
    onVerified?.(false);
    try { await task(); }
    catch (e) { setError(normalizeError(e)); }
    finally { setBusy(""); onBusyChange?.(false); }
  }

  function connect() {
    void perform("Connecting", async () => {
      setServer(undefined);
      const data = await invokeTauri<{ version: string; models: string[] }>("device_ollama");
      setServer(data);
      const preferred = choice || inventory?.selected;
      choose(preferred?.startsWith("ollama/") && data.models.includes(preferred.slice(7))
        ? preferred
        : data.models.length ? "ollama/" + data.models[0] : "");
    });
  }

  function download() {
    void perform("Downloading", async () => {
      setProgress(0);
      const events = new Channel<number>();
      events.onmessage = setProgress;
      await invokeTauri("device_download", { model: choice, events });
      setInventory(await getDeviceModels());
    });
  }

  function test() {
    void perform("Testing", async () => {
      const audioBytes = await deviceAudio(await loadOnboardingProviderTestAudio());
      const start = performance.now();
      const text = await invokeTauri<string>("device_test_and_use", { model: choice, audioBytes });
      setInventory(data => data && { ...data, selected: choice,
        models: data.models.map(m => m.id === choice && m.languages ? { ...m, tested: true } : m) });
      setResult(text ? "Test passed in " + ((performance.now() - start) / 1000).toFixed(1) + " s. Now active. “" + text + "”"
        : "Language pack verified. Now active.");
      onActivated?.(choice);
      onVerified?.(true);
    });
  }

  const model = inventory?.models.find(m => m.id === choice);
  const suggested = inventory && suggestion(inventory);
  const packs = inventory?.models.filter(m => m.languages).sort((a, b) =>
    Number(b.id === suggested) - Number(a.id === suggested) || Number(b.ready) - Number(a.ready) ||
    localModelName(a.id).localeCompare(localModelName(b.id)));
  const runtime = model?.runtimeBytes ?? inventory?.runtimeBytes ?? 0;
  const runtimeTest = model?.languages && !model.languages.includes("en");
  const showModel = (m: LocalModel) => (
    <option key={m.id} value={m.id}>
      {localModelName(m.id)}{m.id === "tiny" ? " · Quick test" : m.id === "small-q5_1" ? " · Multilingual" : ""}
      {m.id === suggested && !m.ready ? " · Suggested" : ""}
      {" · "}{m.ready ? (activeModel === m.id ? "In use" : m.tested ? "Tested" : "Installed")
        : mb(m.bytes + (m.runtimeBytes ?? inventory?.runtimeBytes ?? 0))}
    </option>
  );
  const ready = source === "direct" ? model?.ready : server?.models.includes(choice.slice(7));
  return <section aria-label="On this computer" className="space-y-4">
    {onActivated ? (
      <p className="text-[13px] text-muted-foreground">
        Download a model or connect Ollama. Test the model to start using it.
      </p>
    ) : <div className="flex items-center gap-3">
      <HardDrive className="size-5 text-primary" aria-hidden />
      <div>
        <h3 className="text-sm font-semibold">On this computer</h3>
        <p className="text-xs text-muted-foreground">Dictation and meeting transcripts · No API key or Vaak credits</p>
      </div>
    </div>}
    {inventory && <>
      {!onActivated && result && inventory.selected && <p className="text-sm text-success">Active model · {localModelName(inventory.selected)}</p>}
      <div className="flex flex-wrap gap-2">
        {inventory.direct && <Button variant={source === "direct" ? "default" : "outline"} size="sm" disabled={!!busy}
          aria-pressed={source === "direct"} onClick={() => { setSource("direct"); choose(initialModel(inventory)); }}>Download in Vaak</Button>}
        <Button size="sm" variant={source === "ollama" ? "default" : "outline"} disabled={!!busy}
          aria-pressed={source === "ollama"} onClick={() => { setSource("ollama"); choose(""); setServer(undefined); }}>{onActivated ? "Ollama" : "Use Ollama"}</Button>
      </div>
      {source === "direct" ? <>
        <label className="grid gap-1.5 text-sm font-medium">Speech model
          <select className="w-full rounded-lg border bg-background p-2 text-sm" disabled={!!busy} value={choice} onChange={e => choose(e.target.value)}>
            {packs && packs.length > 0 && <optgroup label="Telegram TinyASR · Language packs">{packs.map(showModel)}</optgroup>}
            <optgroup label="Whisper · Multilingual">{inventory.models.filter(m => !m.languages).map(showModel)}</optgroup>
          </select>
        </label>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {model?.languages ? <>
            Auto-detect picks from your tested TinyASR packs. You can also choose a language in Dictation.
            {runtime > 0 && " First download includes " + mb(runtime) + " for speech and language detection."}
          </> : <>
          {model?.ready
            ? "Installed on this computer. Works offline without Ollama."
            : "Download from Hugging Face once, then dictate offline. Try Tiny for speed or Small for Hindi and English."}
          {inventory.runtimeBytes > 0 && " The first download includes the whisper.cpp CPU runtime from GitHub (" + mb(inventory.runtimeBytes) + ")."}
          </>}
        </p>
      </> : <>
        <p className="text-xs leading-relaxed text-muted-foreground">Connect to Ollama at 127.0.0.1:11434 with cloud disabled. Install an audio model in Ollama first, such as gemma4:e2b. Audio is sent to that local service.</p>
        <Button size="sm" variant="outline" disabled={!!busy} onClick={connect}>{server ? "Refresh models" : "Connect to Ollama"}</Button>
        {server && (server.models.length ? <label className="grid gap-2 text-sm">Ollama {server.version} · Audio model
          <select className="w-full rounded-lg border bg-background p-2" disabled={!!busy} value={choice} onChange={e => choose(e.target.value)}>
            {server.models.map(name => <option key={name} value={"ollama/" + name}>{name}</option>)}
          </select>
        </label> : <p role="status" className="text-sm">No compatible local audio models found. Install one in Ollama and refresh.</p>)}
      </>}
      {busy ? <div role="status" className="flex flex-wrap items-center gap-3 text-sm">
        <LoaderCircle className="size-4 animate-spin" aria-hidden /> {busy}
        {busy === "Downloading" && <><progress aria-label="Download progress" value={progress} max="100" />{progress}%
          <Button size="sm" variant="outline" onClick={() => void invokeTauri("device_pause").catch(e => setError(normalizeError(e)))}>Pause</Button></>}
      </div> : <div className="flex flex-wrap items-center gap-2">
        {ready && <Button onClick={test} variant={activeModel === choice ? "outline" : "default"}>
          <CheckCircle2 />{activeModel === choice ? "Test again" : "Test and use model"}
        </Button>}
        {model && source === "direct" && (!ready || error) && <Button variant={ready ? "outline" : "default"} onClick={download}>
          <Download />{ready ? "Verify and repair" : "Download · " + mb(model.bytes + runtime)}
        </Button>}
      </div>}
      {ready && !busy && !result && <p className="text-xs text-muted-foreground">{runtimeTest
        ? "Checks that the language pack loads and runs offline."
        : "The test uses a short English recording included with Vaak."}{!onActivated && " Only a successful test changes your default."}</p>}
    </>}
    {result && <p className="rounded-lg bg-success/10 p-3 text-sm" role="status">{result}</p>}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
  </section>;
}
