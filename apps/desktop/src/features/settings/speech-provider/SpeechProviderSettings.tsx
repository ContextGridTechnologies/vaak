import { type FormEvent, useEffect, useState } from "react";
import {
  CheckCircle2Icon, CircleAlertIcon, CloudIcon,
  KeyRoundIcon, MonitorIcon, RotateCcwIcon,
} from "lucide-react";
import { toast } from "sonner";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { appEnvironment } from "@/config/app-env";
import { useOptionalAccount } from "@/features/account/AccountProvider";
import { AccountDetails } from "../ManagedAccount";
import { analytics } from "@/lib/analytics/browser";
import { normalizeError } from "@/lib/errors";
import {
  getProviderConfig,
  getProviderStatus,
  getSelectedSpeechProvider,
  getTranscriptionPrompt,
  getTranscriptionPromptSupport,
  saveSpeechProviderSetup,
  saveTranscriptionPrompt,
  testSpeechProvider,
  type ProviderConfig,
  type SpeechProviderId,
} from "@/lib/tauri";

import { AssemblyAiProviderPanel } from "./AssemblyAiProviderPanel";
import { AzureAiSpeechProviderPanel } from "./AzureAiSpeechProviderPanel";
import { AzureOpenAiProviderPanel } from "./AzureOpenAiProviderPanel";
import { DeepgramProviderPanel } from "./DeepgramProviderPanel";
import { ElevenLabsProviderPanel } from "./ElevenLabsProviderPanel";
import { OpenAiProviderPanel } from "./OpenAiProviderPanel";
import { DeviceSpeech } from "./DeviceSpeech";
import type { ProviderAction } from "./ProviderActions";
import { ProviderSelector } from "./ProviderSelector";
import { SmallestProviderPanel } from "./SmallestProviderPanel";
import { verifyOnboardingProviderTranscription } from "./onboardingProviderVerification";
import {
  describeSpeech, getDeviceModels, localSelection, savedModel, speechSelection,
  type DeviceInventory, type SpeechSelection,
} from "./speechDisplay";
import { normalizeProviderError } from "./status";
import {
  AZURE_OPENAI_API_VERSION,
  DEFAULT_AZURE_OPENAI_DEPLOYMENT,
  DEFAULT_ASSEMBLYAI_MODEL,
  DEFAULT_DEEPGRAM_MODEL,
  DEFAULT_ELEVENLABS_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_SMALLEST_MODEL,
  providerLabels,
  type ProviderErrors,
  type ProviderStatuses,
} from "./types";

type ApiProvider = Exclude<SpeechProviderId, "vaak" | "device">;
type ApiConfigs = Partial<Record<ApiProvider, ProviderConfig | null>>;
type TestResult = "passed" | "failed";
const apiProviders: ApiProvider[] = [
  "openai", "azure-openai", "azure-ai-speech", "assemblyai", "deepgram", "elevenlabs", "smallest",
];

type SpeechProviderSettingsProps = {
  variant?: "settings" | "onboarding";
  onOnboardingVerifiedChange?: (verified: boolean) => void;
  verifyOnboardingProvider?: (
    providerId: SpeechProviderId,
  ) => Promise<{ text: string }>;
};

export function SpeechProviderSettings({
  variant = "settings",
  onOnboardingVerifiedChange,
  verifyOnboardingProvider = verifyOnboardingProviderTranscription,
}: SpeechProviderSettingsProps) {
  const [apiKey, setApiKey] = useState("");
  const [azureApiKey, setAzureApiKey] = useState("");
  const [azureAiSpeechApiKey, setAzureAiSpeechApiKey] = useState("");
  const [assemblyAiApiKey, setAssemblyAiApiKey] = useState("");
  const [deepgramApiKey, setDeepgramApiKey] = useState("");
  const [elevenLabsApiKey, setElevenLabsApiKey] = useState("");
  const [smallestApiKey, setSmallestApiKey] = useState("");
  const [transcriptionPrompt, setTranscriptionPrompt] = useState<string | null>(null);
  const [transcriptionPromptEnabled, setTranscriptionPromptEnabled] =
    useState(true);
  const [isEditingPrompt, setIsEditingPrompt] = useState(false);
  const [sendsTranscriptionPrompt, setSendsTranscriptionPrompt] = useState(false);
  const [openAiModel, setOpenAiModel] = useState<string>(DEFAULT_OPENAI_MODEL);
  const [assemblyAiModel, setAssemblyAiModel] = useState<string>(
    DEFAULT_ASSEMBLYAI_MODEL,
  );
  const [elevenLabsModel, setElevenLabsModel] = useState<string>(
    DEFAULT_ELEVENLABS_MODEL,
  );
  const [smallestModel, setSmallestModel] = useState<string>(
    DEFAULT_SMALLEST_MODEL,
  );
  const [azureEndpoint, setAzureEndpoint] = useState("");
  const [azureDeploymentId, setAzureDeploymentId] = useState(
    DEFAULT_AZURE_OPENAI_DEPLOYMENT,
  );
  const [azureApiVersion, setAzureApiVersion] = useState(
    AZURE_OPENAI_API_VERSION,
  );
  const [azureAiSpeechEndpoint, setAzureAiSpeechEndpoint] = useState("");
  const [selectedProviderId, setSelectedProviderId] =
    useState<SpeechProviderId>("openai");
  // Keep the persisted choice separate from the provider and model being edited.
  const [active, setActive] = useState<SpeechSelection | null>(null);
  const [lastApiProvider, setLastApiProvider] = useState<ApiProvider>("openai");
  const [savedConfigs, setSavedConfigs] = useState<ApiConfigs>({});
  const [initialInventory, setInitialInventory] = useState<DeviceInventory>();
  const [deviceBusy, setDeviceBusy] = useState(false);
  const account = useOptionalAccount();
  const [providerStatuses, setProviderStatuses] = useState<ProviderStatuses>(
    {},
  );
  const [isLoading, setIsLoading] = useState(true);
  const [savingProviderId, setSavingProviderId] =
    useState<SpeechProviderId | null>(null);
  const [isSavingPrompt, setIsSavingPrompt] = useState(false);
  const [testingProviderId, setTestingProviderId] =
    useState<SpeechProviderId | null>(null);
  const [providerErrors, setProviderErrors] = useState<ProviderErrors>({});
  const [providerTestResults, setProviderTestResults] =
    useState<Partial<Record<SpeechProviderId, TestResult>>>({});
  const [globalError, setGlobalError] = useState<string | null>(null);
  const selectedProviderError = providerErrors[selectedProviderId];
  const testResult = providerTestResults[selectedProviderId];
  const isOnboarding = variant === "onboarding";
  const apiProvider = selectedProviderId === "vaak" || selectedProviderId === "device"
    ? lastApiProvider : selectedProviderId;
  const drafts = {
    openai: { key: apiKey, setKey: setApiKey, config: { model: openAiModel } },
    "azure-openai": {
      key: azureApiKey, setKey: setAzureApiKey,
      config: { endpoint: azureEndpoint, deploymentId: azureDeploymentId, apiVersion: azureApiVersion || AZURE_OPENAI_API_VERSION },
    },
    "azure-ai-speech": { key: azureAiSpeechApiKey, setKey: setAzureAiSpeechApiKey, config: { endpoint: azureAiSpeechEndpoint } },
    assemblyai: { key: assemblyAiApiKey, setKey: setAssemblyAiApiKey, config: { model: assemblyAiModel } },
    deepgram: { key: deepgramApiKey, setKey: setDeepgramApiKey, config: { model: DEFAULT_DEEPGRAM_MODEL } },
    elevenlabs: { key: elevenLabsApiKey, setKey: setElevenLabsApiKey, config: { model: elevenLabsModel } },
    smallest: { key: smallestApiKey, setKey: setSmallestApiKey, config: { model: smallestModel } },
  };
  const draft = drafts[apiProvider];
  const saved = savedConfigs[apiProvider];
  const status = providerStatuses[apiProvider];
  const hasSavedKey = Boolean(status?.configured);
  const isCurrent = active?.configured && active.providerId === apiProvider;
  const changed = Boolean(draft.key.trim()) ||
    savedModel(apiProvider, saved) !== savedModel(apiProvider, draft.config) ||
    (apiProvider === "azure-openai" && (azureEndpoint !== (saved?.endpoint ?? "") ||
      (azureApiVersion || AZURE_OPENAI_API_VERSION) !== (saved?.apiVersion ?? AZURE_OPENAI_API_VERSION))) ||
    (apiProvider === "azure-ai-speech" && azureAiSpeechEndpoint !== (saved?.endpoint ?? ""));
  // The test command reads persisted credentials and configuration, never the draft.
  const canTest = !isOnboarding && hasSavedKey && status?.configComplete && !changed;
  const action: ProviderAction = isOnboarding ? "setup"
    : isCurrent ? (changed ? "update" : "active")
    : canTest ? "switch" : "setup";
  const selectedProviderMeta = isOnboarding
    ? (active ? `Default provider: ${providerLabels[active.providerId]}` : undefined)
    : changed ? "Unsaved changes" : hasSavedKey ? "API key saved" : "API key required";
  const selectedModel =
    selectedProviderId === "openai"
      ? openAiModel
      : selectedProviderId === "assemblyai"
        ? assemblyAiModel
        : undefined;

  useEffect(() => {
    setSendsTranscriptionPrompt(false);
    if (isLoading || isOnboarding || !status || selectedProviderId !== apiProvider) return;
    let disposed = false;

    void getTranscriptionPromptSupport(selectedProviderId, selectedModel)
      .catch(() => false)
      .then(supported => {
        if (!disposed) setSendsTranscriptionPrompt(supported);
      });

    return () => {
      disposed = true;
    };
  }, [apiProvider, isLoading, isOnboarding, selectedModel, selectedProviderId, status]);

  useEffect(() => {
    let disposed = false;

    const loadStatus = async () => {
      setIsLoading(true);
      setGlobalError(null);
      try {
        // A failed keychain read must not hide other providers or the saved local model.
        const [setups, selectedProvider, savedTranscriptionPrompt] = await Promise.all([
          Promise.allSettled(apiProviders.map(id => Promise.all([
            getProviderStatus(id),
            id === "deepgram" ? null : getProviderConfig(id),
          ]))),
          getSelectedSpeechProvider(),
          isOnboarding ? null : getTranscriptionPrompt().catch(() => null),
        ]);
        const inventory = selectedProvider === "device" && !isOnboarding
          ? await getDeviceModels().catch(() => undefined)
          : undefined;
        if (!disposed) {
          const statuses: ProviderStatuses = {};
          const configs: ApiConfigs = {};
          setups.forEach((setup, index) => {
            if (setup.status === "fulfilled") {
              const id = apiProviders[index];
              [statuses[id], configs[id]] = setup.value;
            }
          });
          const azureConfig = configs["azure-openai"];
          setProviderStatuses(statuses);
          setSavedConfigs(configs);
          setOpenAiModel(configs.openai?.model ?? DEFAULT_OPENAI_MODEL);
          setAzureEndpoint(azureConfig?.endpoint ?? "");
          setAzureDeploymentId(
            azureConfig?.deploymentId ?? DEFAULT_AZURE_OPENAI_DEPLOYMENT,
          );
          setAzureApiVersion(
            azureConfig?.apiVersion ?? AZURE_OPENAI_API_VERSION,
          );
          setAzureAiSpeechEndpoint(configs["azure-ai-speech"]?.endpoint ?? "");
          setAssemblyAiModel(savedModel("assemblyai", configs.assemblyai) ?? DEFAULT_ASSEMBLYAI_MODEL);
          setElevenLabsModel(
            configs.elevenlabs?.model ?? DEFAULT_ELEVENLABS_MODEL,
          );
          setSmallestModel(configs.smallest?.model ?? DEFAULT_SMALLEST_MODEL);
          setInitialInventory(inventory);
          if (selectedProvider === "vaak" || selectedProvider === "device") {
            setActive(inventory ? localSelection(inventory) : speechSelection(selectedProvider));
            const savedApi = apiProviders.find(id =>
              id !== "azure-ai-speech" && statuses[id]?.configured && statuses[id]?.configComplete,
            );
            if (savedApi) setLastApiProvider(savedApi);
          } else {
            const savedStatus = statuses[selectedProvider];
            setActive(savedStatus
              ? speechSelection(selectedProvider, savedStatus, configs[selectedProvider])
              : { providerId: selectedProvider, modelId: null, configured: false });
            setLastApiProvider(selectedProvider);
          }
          setSelectedProviderId(
            isOnboarding && (selectedProvider === "device" || selectedProvider === "vaak" || selectedProvider === "azure-ai-speech")
              ? "openai"
              : selectedProvider,
          );
          setTranscriptionPrompt(savedTranscriptionPrompt?.prompt ?? null);
          setTranscriptionPromptEnabled(savedTranscriptionPrompt?.enabled ?? true);
        }
      } catch (err) {
        if (!disposed) {
          setGlobalError(normalizeError(err));
        }
      } finally {
        if (!disposed) {
          setIsLoading(false);
        }
      }
    };

    void loadStatus();

    return () => {
      disposed = true;
    };
  }, []);

  const selectProvider = (providerId: SpeechProviderId) => {
    setGlobalError(null);
    if (isOnboarding) {
      onOnboardingVerifiedChange?.(false);
      setProviderTestResults({});
    }
    if (providerId !== "vaak" && providerId !== "device") setLastApiProvider(providerId);
    setSelectedProviderId(providerId);
  };

  function setTestResult(providerId: SpeechProviderId, result?: TestResult) {
    setProviderTestResults(current => ({ ...current, [providerId]: result }));
  }

  function clearVerification() {
    if (isOnboarding) onOnboardingVerifiedChange?.(false);
    if (testResult) setTestResult(apiProvider);
    if (selectedProviderError) {
      setProviderErrors(current => ({ ...current, [apiProvider]: undefined }));
    }
  }

  const edit = (setValue: (value: string) => void) => (value: string) => {
    clearVerification();
    setValue(value);
  };

  const verifySavedProvider = async (providerId: SpeechProviderId) => {
    setProviderErrors((current) => ({ ...current, [providerId]: undefined }));
    setTestResult(providerId);
    setTestingProviderId(providerId);

    try {
      await verifyOnboardingProvider(providerId);
      setTestResult(providerId, "passed");
      onOnboardingVerifiedChange?.(true);
    } catch (err) {
      setTestResult(providerId, "failed");
      setProviderErrors((current) => ({
        ...current,
        [providerId]: normalizeProviderError(providerId, err),
      }));
      onOnboardingVerifiedChange?.(false);
    } finally {
      setTestingProviderId(null);
    }
  };

  const saveProvider = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (action === "active" || savingProviderId || testingProviderId) return;
    clearVerification();
    if (!hasSavedKey && !draft.key.trim()) {
      setProviderErrors(current => ({
        ...current,
        [apiProvider]: `${providerLabels[apiProvider]} API key is required before first use.`,
      }));
      return;
    }

    setSavingProviderId(apiProvider);
    try {
      const result = await saveSpeechProviderSetup({
        providerId: apiProvider,
        apiKey: draft.key,
        config: draft.config,
        activate: true,
      });
      setProviderStatuses(current => ({ ...current, [apiProvider]: result }));
      setSavedConfigs(current => ({ ...current, [apiProvider]: draft.config }));
      draft.setKey("");
      const selection = speechSelection(apiProvider, result, draft.config);
      setActive(selection);
      captureProviderConfigured(apiProvider, variant);
      if (isOnboarding) {
        await verifySavedProvider(apiProvider);
      } else {
        toast.success(`Now using ${describeSpeech(selection).name}`);
      }
    } catch (err) {
      setProviderErrors(current => ({
        ...current, [apiProvider]: normalizeProviderError(apiProvider, err),
      }));
      // Native setup can write the model before a later keychain operation fails.
      if (isCurrent) {
        const config = await getProviderConfig(apiProvider).catch(() => undefined);
        if (config !== undefined) {
          setSavedConfigs(current => ({ ...current, [apiProvider]: config }));
          setActive(speechSelection(apiProvider, status, config));
        }
      }
    } finally {
      setSavingProviderId(null);
    }
  };

  const testSelectedProvider = async () => {
    const providerId = selectedProviderId;
    const startedAt = now();
    analytics.capture("provider_test_started", {
      provider_id: providerId,
      source: variant,
    });
    setProviderErrors((current) => ({ ...current, [providerId]: undefined }));
    setTestResult(providerId);
    setTestingProviderId(providerId);

    try {
      const status = await testSpeechProvider(providerId);
      setProviderStatuses((current) => ({ ...current, [providerId]: status }));
      setTestResult(providerId, "passed");
      analytics.capture("provider_test_completed", {
        duration_bucket: durationBucket(elapsedMs(startedAt)),
        error_code: null,
        provider_id: providerId,
        status: "success",
      });
    } catch (err) {
      setTestResult(providerId, "failed");
      setProviderErrors((current) => ({
        ...current,
        [providerId]: normalizeProviderError(providerId, err),
      }));
      analytics.captureError(err, {
        code: errorCodeFromUnknown(err),
        handled: true,
        providerId,
        stage: "provider_configuration",
      });
      analytics.capture("provider_test_completed", {
        duration_bucket: durationBucket(elapsedMs(startedAt)),
        error_code: errorCodeFromUnknown(err),
        provider_id: providerId,
        status: "failed",
      });
    } finally {
      setTestingProviderId(null);
    }
  };

  const retrySelectedProviderTest = () => {
    if (isOnboarding) {
      void verifySavedProvider(selectedProviderId);
      return;
    }

    void testSelectedProvider();
  };

  const savePrompt = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (transcriptionPrompt === null) return;
    setGlobalError(null);
    setIsSavingPrompt(true);
    try {
      const saved = await saveTranscriptionPrompt({
        prompt: transcriptionPrompt,
        enabled: transcriptionPromptEnabled,
      });
      setTranscriptionPrompt(saved.prompt);
      setTranscriptionPromptEnabled(saved.enabled);
      setIsEditingPrompt(false);
      toast.success("Transcription prompt settings saved");
    } catch (err) {
      setGlobalError(normalizeError(err));
    } finally {
      setIsSavingPrompt(false);
    }
  };

  const savePromptEnabled = async (enabled: boolean) => {
    if (transcriptionPrompt === null) return;
    const previousEnabled = transcriptionPromptEnabled;
    setGlobalError(null);
    setTranscriptionPromptEnabled(enabled);
    setIsSavingPrompt(true);
    try {
      const saved = await saveTranscriptionPrompt({
        prompt: transcriptionPrompt,
        enabled,
      });
      setTranscriptionPrompt(saved.prompt);
      setTranscriptionPromptEnabled(saved.enabled);
    } catch (err) {
      setTranscriptionPromptEnabled(previousEnabled);
      setGlobalError(normalizeError(err));
    } finally {
      setIsSavingPrompt(false);
    }
  };

  const panelProps = {
    action,
    apiKey: draft.key,
    error: selectedProviderError,
    headerMeta: selectedProviderMeta,
    isLoading,
    isSaving: savingProviderId === apiProvider,
    isTesting: testingProviderId === apiProvider,
    showTestButton: Boolean(canTest),
    status,
    onApiKeyChange: edit(draft.setKey),
    onSubmit: saveProvider,
    onTest: testSelectedProvider,
  };

  const selector = (
    <ProviderSelector
      selectedProviderId={selectedProviderId}
      showKeySetup={!isOnboarding}
      activeProviderId={active?.configured ? active.providerId : undefined}
      onSelectProvider={selectProvider}
    />
  );

  const providerSetup = (
    <>
      {isOnboarding && globalError ? (
        <p className="text-sm text-destructive" role="alert">
          {globalError}
        </p>
      ) : null}

      {!isOnboarding && selector}

      {isOnboarding && testResult === "passed" ? (
        <Alert className="border-success/30 bg-success/5 text-foreground">
          <CheckCircle2Icon aria-hidden={true} className="text-success" />
          <AlertTitle>Provider ready</AlertTitle>
          <AlertDescription>
            {providerLabels[selectedProviderId]} is ready for dictation.
          </AlertDescription>
        </Alert>
      ) : null}

      {selectedProviderId !== apiProvider ? null : !status && !isLoading ? (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t load {providerLabels[apiProvider]} settings. Reopen Settings to try again.
        </p>
      ) : selectedProviderId === "openai" ? (
        <OpenAiProviderPanel {...panelProps} model={openAiModel} onModelChange={edit(setOpenAiModel)} />
      ) : selectedProviderId === "azure-openai" ? (
        <AzureOpenAiProviderPanel
          {...panelProps}
          apiVersion={azureApiVersion}
          deploymentId={azureDeploymentId}
          endpoint={azureEndpoint}
          hasSavedKey={hasSavedKey}
          onApiVersionChange={edit(setAzureApiVersion)}
          onDeploymentIdChange={edit(setAzureDeploymentId)}
          onEndpointChange={edit(setAzureEndpoint)}
        />
      ) : selectedProviderId === "azure-ai-speech" ? (
        <AzureAiSpeechProviderPanel
          {...panelProps}
          endpoint={azureAiSpeechEndpoint}
          onEndpointChange={edit(setAzureAiSpeechEndpoint)}
        />
      ) : selectedProviderId === "assemblyai" ? (
        <AssemblyAiProviderPanel {...panelProps} model={assemblyAiModel} onModelChange={edit(setAssemblyAiModel)} />
      ) : selectedProviderId === "deepgram" ? (
        <DeepgramProviderPanel {...panelProps} />
      ) : selectedProviderId === "elevenlabs" ? (
        <ElevenLabsProviderPanel {...panelProps} model={elevenLabsModel} onModelChange={edit(setElevenLabsModel)} />
      ) : (
        <SmallestProviderPanel {...panelProps} model={smallestModel} onModelChange={edit(setSmallestModel)} />
      )}

      {canTest && testResult === "passed" && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-success">
          <CheckCircle2Icon aria-hidden className="size-4" />
          {providerLabels[apiProvider]} test passed.{!isCurrent && " Your active provider is unchanged."}
        </p>
      )}
      {testResult === "failed" && (isOnboarding || canTest) ? (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            disabled={isLoading || Boolean(savingProviderId) || Boolean(testingProviderId)}
            onClick={retrySelectedProviderTest}
          >
            <RotateCcwIcon aria-hidden={true} />
            {testingProviderId === selectedProviderId
              ? "Retrying..."
              : "Retry provider test"}
          </Button>
        </div>
      ) : null}

      {sendsTranscriptionPrompt && transcriptionPrompt === null && (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t load the transcription prompt. Reopen Settings to try again.
        </p>
      )}
      {sendsTranscriptionPrompt && transcriptionPrompt !== null ? (
        <>
          <Separator className="bg-border/70" />
          <Card size="sm">
            <CardHeader>
              <CardTitle>
                <h4>Transcription input prompt</h4>
              </CardTitle>
              <CardAction className="self-center">
                <div className="flex items-center gap-3">
                  <Field orientation="horizontal" className="w-auto gap-3">
                    <FieldLabel htmlFor="transcription-prompt-enabled">
                      {transcriptionPromptEnabled ? "Enabled" : "Disabled"}
                    </FieldLabel>
                    <Switch
                      id="transcription-prompt-enabled"
                      aria-label="Send transcription guidance"
                      checked={transcriptionPromptEnabled}
                      disabled={isLoading || isSavingPrompt}
                      onCheckedChange={(enabled) => void savePromptEnabled(enabled)}
                    />
                  </Field>
                  {!isEditingPrompt ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isLoading || isSavingPrompt}
                      onClick={() => setIsEditingPrompt(true)}
                    >
                      Edit
                    </Button>
                  ) : null}
                </div>
              </CardAction>
            </CardHeader>
            {isEditingPrompt ? (
              <form onSubmit={savePrompt} className="contents">
                <CardContent>
                  <FieldGroup>
                    <Field>
                      <Textarea
                        id="transcription-prompt"
                        aria-label="Prompt"
                        value={transcriptionPrompt}
                        maxLength={4096}
                        rows={5}
                        disabled={isLoading || isSavingPrompt}
                        onChange={(event) => setTranscriptionPrompt(event.target.value)}
                      />
                    </Field>
                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        size="sm"
                        disabled={isLoading || isSavingPrompt}
                      >
                        {isSavingPrompt ? "Saving..." : "Save changes"}
                      </Button>
                    </div>
                  </FieldGroup>
                </CardContent>
              </form>
            ) : (
              <CardContent>
                <article className="whitespace-pre-wrap text-sm leading-relaxed">
                  {transcriptionPrompt}
                </article>
              </CardContent>
            )}
          </Card>
        </>
      ) : null}
    </>
  );

  if (isOnboarding) {
    return (
      <fieldset disabled={Boolean(savingProviderId || testingProviderId)}
        className="grid min-w-0 gap-5 sm:grid-cols-[13rem_minmax(0,1fr)]">
        <div className="sm:border-r sm:pr-5">{selector}</div>
        <div className="flex min-w-0 flex-col gap-4">{providerSetup}</div>
      </fieldset>
    );
  }

  if (isLoading) {
    return <p role="status" className="text-sm text-muted-foreground">Loading providers…</p>;
  }

  const tab = selectedProviderId === "vaak" || selectedProviderId === "device"
    ? selectedProviderId : "api";
  const usingCredits = active?.providerId === "vaak";
  const showCloud = appEnvironment.cloudBaseUrl || usingCredits;
  const busy = deviceBusy || Boolean(savingProviderId || testingProviderId) || account?.busy === "select";
  const summary = active && describeSpeech(active);
  const creditIssue = usingCredits && account && !account.busy && !account.ready;
  const configured = active?.configured && !creditIssue;
  const StatusIcon = configured ? CheckCircle2Icon : CircleAlertIcon;

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {active && summary && (
        <div role="status" aria-label="Dictation setup" aria-atomic="true"
          className="flex items-start gap-3 rounded-xl border bg-card px-4 py-3.5">
          <StatusIcon aria-hidden className={configured
            ? "mt-0.5 size-4 shrink-0 text-success" : "mt-0.5 size-4 shrink-0 text-warning"} />
          <div className="min-w-0">
            <p className={configured ? "text-[13px] font-medium text-success" : "text-[13px] font-medium text-foreground"}>
              {configured ? "Next dictation" : "Setup needed"}
            </p>
            <p className="mt-0.5 text-[17px] font-semibold tracking-tight [overflow-wrap:anywhere]">{summary.name}</p>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {creditIssue ? "Check your account and credit balance before dictating." : summary.detail}
            </p>
          </div>
        </div>
      )}
      {globalError && <p role="alert" className="text-sm text-destructive">{globalError}</p>}

      <Tabs value={tab} activationMode="manual" className="min-w-0 gap-4" onValueChange={value => {
        if (value === "device") setInitialInventory(undefined);
        selectProvider(value === "api" ? lastApiProvider : value === "device" ? "device" : "vaak");
      }}>
        <TabsList variant="line" aria-label="Set up a speech provider"
          className="w-full border-b p-0 pb-1 group-data-horizontal/tabs:h-auto">
          {showCloud && (
            <TabsTrigger value="vaak" disabled={busy} className="h-auto min-w-0 self-stretch py-2 whitespace-normal">
              <CloudIcon aria-hidden /> Vaak credits
            </TabsTrigger>
          )}
          <TabsTrigger value="device" disabled={busy} className="h-auto min-w-0 self-stretch py-2 whitespace-normal">
            <MonitorIcon aria-hidden /> On this computer
          </TabsTrigger>
          <TabsTrigger value="api" disabled={busy} className="h-auto min-w-0 self-stretch py-2 whitespace-normal">
            <KeyRoundIcon aria-hidden /> Your API key
          </TabsTrigger>
        </TabsList>
        {showCloud && (
          <TabsContent value="vaak" className="flex min-w-0 flex-col gap-3">
            <AccountDetails onSelected={() => setActive(speechSelection("vaak"))} />
          </TabsContent>
        )}
        <TabsContent value="device" className="min-w-0">
          <DeviceSpeech initialInventory={initialInventory} onBusyChange={setDeviceBusy}
            activeModel={active?.providerId === "device" && active.configured ? active.modelId : null}
            onActivated={model => setActive({ providerId: "device", modelId: model, configured: true })} />
        </TabsContent>
        <TabsContent value="api" className="min-w-0">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-5">
            {providerSetup}
          </fieldset>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function captureProviderConfigured(
  providerId: SpeechProviderId,
  source: "settings" | "onboarding",
): void {
  analytics.capture("provider_configured", {
    provider_family: providerFamily(providerId),
    provider_id: providerId,
    source,
  });
}

function providerFamily(providerId: SpeechProviderId): string {
  if (providerId === "azure-openai" || providerId === "azure-ai-speech") {
    return "azure";
  }

  return providerId;
}

function errorCodeFromUnknown(err: unknown): string {
  if (err && typeof err === "object") {
    const maybeCode = (err as { code?: unknown }).code;
    if (typeof maybeCode === "string" && maybeCode.trim().length > 0) {
      return maybeCode;
    }
  }

  return "unknown_error";
}

function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function elapsedMs(startedAt: number) {
  return Math.max(0, Math.round(now() - startedAt));
}

function durationBucket(valueMs: number) {
  if (valueMs < 250) {
    return "lt_250ms";
  }

  if (valueMs < 1_000) {
    return "250ms_1s";
  }

  if (valueMs < 3_000) {
    return "1s_3s";
  }

  if (valueMs < 10_000) {
    return "3s_10s";
  }

  if (valueMs < 30_000) {
    return "10s_30s";
  }

  return "gte_30s";
}
