import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  MicIcon,
  RefreshCwIcon,
} from "lucide-react";

import {
  OnboardingProgressHeader,
  OnboardingShell,
  OnboardingSplitLayout,
} from "@/features/onboarding/components";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MicrophoneLevelCheck } from "./components/MicrophoneLevelCheck";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { InputMeter } from "./components/InputMeter";
import { Spinner } from "@/components/ui/spinner";
import {
  isSystemDefaultMicrophoneDuplicate,
  systemDefaultMicrophoneLabel,
} from "@/features/dictation/components/microphoneLabels";
import type { AudioInputDevice } from "@/hooks/useAudioDevices";
import {
  type MicrophoneSelection,
  useMicrophoneSelection,
} from "@/hooks/useMicrophoneSelection";

type MicrophoneReadinessStepProps = {
  device?: boolean;
  managed?: boolean;
  error: string | null;
  onBack: () => void;
  onContinue: () => void;
};

export function MicrophoneReadinessStep({
  device = false,
  managed = false,
  error,
  onBack,
  onContinue,
}: MicrophoneReadinessStepProps) {
  const {
    activeMicrophone,
    devices,
    error: deviceError,
    hasPermission,
    isLoading,
    isManualUnavailable,
    isResolving,
    manualUnavailableMessage,
    refresh,
    requestMicrophoneAccess,
    selectManual,
    selectSystem,
    selection,
  } = useMicrophoneSelection();
  const canContinue = Boolean(activeMicrophone) && !isManualUnavailable;
  const activeMicrophoneLabel = activeMicrophone?.label.trim();
  const activeMicrophoneDisplay = activeMicrophoneLabel || "the active microphone";
  const setupTitle = activeMicrophone
    ? "Microphone ready"
    : "Microphone access needed";
  const setupDescription = activeMicrophone
    ? device ? "Next, choose a local speech model." : managed ? "Next, set your shortcut." : "Next, connect your speech provider."
    : hasPermission
      ? "Test this input to check that it’s available."
      : "Allow access so Vaak can check your selected microphone.";

  return (
    <OnboardingShell
      header={
        <OnboardingProgressHeader
          step={managed ? 3 : 2}
          totalSteps={5}
          device={device}
          managed={managed}
          title="Choose your microphone"
          description="Select an input and check that your voice registers."
        />
      }
      footerHint="The microphone test runs on this device. Test audio is never uploaded."
    >
      <div className="overflow-hidden rounded-2xl border bg-card">
        <OnboardingSplitLayout
          className="gap-0 sm:grid-cols-[minmax(0,1fr)_17rem] lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-stretch"
          mainClassName="space-y-6 p-6"
          asideClassName="border-t bg-muted/35 p-6 sm:border-t-0 sm:border-l"
          main={
            <>
              <CompactMicrophoneSelector
                deviceOptions={devices}
                isLoading={isLoading || isResolving}
                manualUnavailableMessage={manualUnavailableMessage}
                selection={selection}
                onRefresh={() => void refresh()}
                onSelectManual={(deviceId) => void selectManual(deviceId)}
                onSelectSystem={() => void selectSystem()}
              />
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                  <MicIcon className="size-5" aria-hidden />
                </span>
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">{setupTitle}</p>
                  {activeMicrophone && (
                    <p className="truncate text-sm" data-testid="active-microphone-label" title={activeMicrophoneDisplay}>
                      {activeMicrophoneDisplay}
                    </p>
                  )}
                  <p className="text-sm leading-relaxed text-muted-foreground">{setupDescription}</p>
                </div>
              </div>
              {(deviceError || error) && (
                <Alert variant="destructive">
                  <AlertTriangleIcon aria-hidden />
                  <AlertTitle>Needs attention</AlertTitle>
                  <AlertDescription>{deviceError ?? error}</AlertDescription>
                </Alert>
              )}
            </>
          }
          aside={canContinue ? (
            <MicrophoneLevelCheck
              key={selection.mode === "manual" ? selection.deviceId : "system"}
              selection={selection}
            />
          ) : (
            <div className="flex flex-col gap-4">
              <p className="text-sm font-semibold">Input level</p>
              <InputMeter level={0} />
              <p className="min-h-10 text-sm text-muted-foreground">
                {isManualUnavailable ? "Choose an available microphone." : "Check access to enable the test."}
              </p>
              <Button
                type="button"
                size="sm"
                className="h-9"
                disabled={isResolving || isManualUnavailable}
                onClick={() => void requestMicrophoneAccess()}
              >
                {isResolving && <Spinner data-icon="inline-start" />}
                {hasPermission ? "Test microphone" : "Allow microphone access"}
              </Button>
            </div>
          )}
        />
        <div className="flex justify-between gap-3 border-t px-6 py-4">
          <Button type="button" size="sm" className="h-9 px-4" variant="outline" onClick={onBack}>
            <ArrowLeftIcon data-icon="inline-start" />
            Back
          </Button>
          <Button type="button" size="sm" className="h-9 px-4" disabled={!canContinue || isResolving} onClick={onContinue}>
            Continue
            <ArrowRightIcon data-icon="inline-end" />
          </Button>
        </div>
      </div>
    </OnboardingShell>
  );
}

type CompactMicrophoneSelectorProps = {
  deviceOptions: AudioInputDevice[];
  selection: MicrophoneSelection;
  isLoading: boolean;
  manualUnavailableMessage?: string | null;
  onSelectManual: (deviceId: string) => void;
  onSelectSystem: () => void;
  onRefresh: () => void;
};

function CompactMicrophoneSelector({
  deviceOptions,
  selection,
  isLoading,
  manualUnavailableMessage,
  onSelectManual,
  onSelectSystem,
  onRefresh,
}: CompactMicrophoneSelectorProps) {
  const selectableDevices = deviceOptions.filter(
    (device) =>
      device.deviceId.trim().length > 0 &&
      device.deviceId !== "default" &&
      !isSystemDefaultMicrophoneDuplicate(device, deviceOptions),
  );
  const selectedValue =
    selection.mode === "manual" ? selection.deviceId : "system";
  const defaultMicrophoneLabel = systemDefaultMicrophoneLabel(deviceOptions);
  const selectedMicrophoneLabel =
    selection.mode === "manual"
      ? selectableDevices.find((device) => device.deviceId === selection.deviceId)
          ?.label || "Unavailable microphone"
      : defaultMicrophoneLabel;

  return (
    <FieldGroup className="gap-3">
      <Field>
        <FieldLabel className="font-semibold text-foreground">
          Default microphone
        </FieldLabel>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Select
            value={selectedValue}
            onValueChange={(value) => {
              if (value === "system") {
                onSelectSystem();
                return;
              }
              onSelectManual(value);
            }}
            disabled={isLoading}
          >
            <SelectTrigger
              aria-label="Default microphone"
              size="sm"
              className="data-[size=sm]:h-9 w-full min-w-0 text-left sm:flex-1 [&>svg]:shrink-0"
            >
              <SelectValue placeholder="Select microphone">
                <span
                  className="block min-w-0 truncate"
                  data-testid="selected-microphone-label"
                  title={selectedMicrophoneLabel}
                >
                  {selectedMicrophoneLabel}
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              position="popper"
              align="start"
              className="w-[var(--radix-select-trigger-width)] max-w-[var(--radix-select-trigger-width)]"
            >
              <SelectGroup>
                <SelectItem
                  className="items-start py-2 whitespace-normal break-words"
                  value="system"
                >
                  {defaultMicrophoneLabel}
                </SelectItem>
                {selectableDevices.map((device, index) => (
                  <SelectItem
                    key={device.deviceId}
                    className="items-start py-2 whitespace-normal break-words"
                    value={device.deviceId}
                  >
                    {device.label || `Microphone ${index + 1}`}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9"
            onClick={onRefresh}
            disabled={isLoading}
          >
            {isLoading ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RefreshCwIcon data-icon="inline-start" />
            )}
            {isLoading ? "Refreshing..." : "Refresh"}
          </Button>
        </div>
        {manualUnavailableMessage ? (
          <FieldDescription className="text-destructive">
            {manualUnavailableMessage}
          </FieldDescription>
        ) : null}
      </Field>
    </FieldGroup>
  );
}
