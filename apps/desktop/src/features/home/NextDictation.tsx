import { useEffect, useState } from "react";
import { ChevronRightIcon, CloudIcon, KeyRoundIcon, LanguagesIcon, MonitorIcon } from "lucide-react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { effectiveLanguage, languageName, outputOptions, recognitionLanguage } from "@/features/dictation/dictationLanguage";
import { saveSystemSettings, type DictationLanguage, type SystemSettings } from "@/lib/tauri/system-settings";
import { useOptionalAccount } from "@/features/account/AccountProvider";
import { useSettingsNavigation } from "@/features/settings/SettingsNavigationContext";
import {
  describeSpeech, getDeviceModels, localSelection, speechSelection, type SpeechSelection,
} from "@/features/settings/speech-provider/speechDisplay";
import {
  getDictationProfile, getProviderConfig, getProviderStatus, getSelectedSpeechProvider,
  SPEECH_PROVIDER_CHANGED_EVENT, type SpeechProviderId,
} from "@/lib/tauri/providers";
import { listenToTauriEvent } from "@/lib/tauri/runtime";

async function loadSelection(provider: SpeechProviderId) {
  if (provider === "device") return localSelection(await getDeviceModels());
  if (provider === "vaak") return speechSelection(provider);
  const [status, config] = await Promise.all([
    getProviderStatus(provider), getProviderConfig(provider),
  ]);
  return speechSelection(provider, status, config);
}

type LanguageSettings = {
  settings?: SystemSettings;
  onSettingsChange: (settings: SystemSettings) => void;
};

export function NextDictation({ settings, onSettingsChange }: LanguageSettings) {
  const { openSpeechProvider } = useSettingsNavigation();
  const account = useOptionalAccount();
  const enabled = Boolean(openSpeechProvider);
  const [active, setActive] = useState<SpeechSelection & { languages: string[] }>();

  useEffect(() => {
    if (!enabled) return;
    let revision = 0;
    async function refresh(provider?: SpeechProviderId) {
      const request = ++revision;
      try {
        const id = provider ?? await getSelectedSpeechProvider();
        const [selection, profile] = await Promise.all([
          loadSelection(id), getDictationProfile(id).catch(() => null),
        ]);
        if (revision === request) setActive({ ...selection, languages: profile?.languages ?? [] });
      } catch {
        if (revision === request) setActive(undefined);
      }
    }

    void refresh();
    const listener = listenToTauriEvent<SpeechProviderId>(
      SPEECH_PROVIDER_CHANGED_EVENT, event => void refresh(event.payload),
    ).catch(() => undefined);
    return () => {
      revision++;
      void listener.then(stop => stop?.());
    };
  }, [enabled]);

  if (!active || !openSpeechProvider) return null;
  const { name: model, detail } = describeSpeech(active);
  const language = effectiveLanguage(settings?.dictationLanguage, active.languages);
  const name = !active.packs ? model : language === "default"
    ? "TinyASR · Auto (" + active.packs.length + " packs)"
    : "TinyASR · " + (language === "hinglish" ? "Hinglish" : languageName(language));
  const device = active.providerId === "device";
  const managed = active.providerId === "vaak";
  const creditIssue = managed && account && !account.busy && !account.ready;
  const Icon = device ? MonitorIcon : managed ? CloudIcon : KeyRoundIcon;
  const suffix = device ? " · Local" : managed ? "" : " · Your API key";
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" onClick={openSpeechProvider} title={detail}
        className="mt-0.5 flex max-w-full cursor-pointer items-center gap-1.5 rounded text-[13px] text-muted-foreground hover:text-primary focus-visible:ring-2 focus-visible:ring-ring">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">
          {creditIssue ? "Check your Vaak account" :
            active.configured ? `Next dictation · ${name}${suffix}` : "Set up dictation"}
        </span>
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
      </button>
      {settings && active.configured && (
        <LanguageSelect selection={active} settings={settings} onSettingsChange={onSettingsChange} />
      )}
    </div>
  );
}

function LanguageSelect({ selection, settings, onSettingsChange }: Required<LanguageSettings> & {
  selection: SpeechSelection & { languages: string[] };
}) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { languages, providerId } = selection;
  const language = settings.dictationLanguage ?? "default";
  const effective = effectiveLanguage(language, languages);
  const automatic = recognitionLanguage(providerId) === "auto";
  const options = outputOptions(languages);
  const current = options.find(option => option.id === effective);
  const fixed = languages.length < 2;
  const label = fixed ? (options.find(option => option.id === languages[0])?.name ?? "Model default")
    : effective === "default" ? (automatic ? "Auto-detect" : "English (default)") : current?.name;

  async function select(language: DictationLanguage) {
    setSaving(true);
    setFailed(false);
    try {
      onSettingsChange(await saveSystemSettings({ ...settings, dictationLanguage: language }));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Select value={effective} disabled={saving || fixed} onValueChange={select}>
        <SelectTrigger size="sm" aria-label="Output language" className="gap-2 text-[13px]">
          <LanguagesIcon aria-hidden className="text-muted-foreground" />
          <span className="text-muted-foreground">Output language</span>
          <SelectValue>{label}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end" position="popper" className="w-72">
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {languages.includes("hi") ? "Speak Hindi and choose Hinglish for English letters." : "Choose the language you speak."}
          </p>
          {options.map(({ id, name, example }) => {
            const hint = id === "default" && selection.packs ? "Choose from " + selection.packs.length + " tested packs"
              : id === "default" ? (automatic ? "Auto-detect the spoken language" : "English on this model") : example;
            return (
              <SelectItem key={id} value={id} textValue={name} aria-description={hint} className="py-1.5 pl-2">
                <span className="flex flex-col">
                  <span className="font-medium">{name}</span>
                  {hint && <span aria-hidden className="text-xs text-muted-foreground">{hint}</span>}
                </span>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
      {failed && <span role="alert" className="text-xs text-destructive">Couldn’t save the language. Try again.</span>}
      {effective !== language && (
        <span role="status" className="text-xs text-muted-foreground">
          {languages.length ? "Saved language unavailable on this model." : "This model doesn’t list its languages."}
        </span>
      )}
    </div>
  );
}
