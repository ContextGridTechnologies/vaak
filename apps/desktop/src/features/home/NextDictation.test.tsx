import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import userEvent from "@testing-library/user-event";
import { selectComboboxOption } from "@/test/select";
import type { SystemSettings } from "@/lib/tauri";
import { SettingsNavigationProvider } from "@/features/settings/SettingsNavigationContext";
import { SPEECH_PROVIDER_CHANGED_EVENT } from "@/lib/tauri/providers";
import { createTauriCommandHarness } from "@/test/tauri";
import { NextDictation } from "./NextDictation";

function setup(provider: string, settings?: SystemSettings) {
  const onSettingsChange = vi.fn();
  const api = createTauriCommandHarness();
  api.resolveCommand("get_selected_speech_provider", provider);
  api.resolveCommand("get_dictation_profile", { languages: provider === "vaak" ? ["en", "hi"] : ["en", "hi", "es"] });
  const open = vi.fn();
  const view = render(
    <SettingsNavigationProvider activeSection="speech-provider" setActiveSection={vi.fn()} openSpeechProvider={open}>
      <NextDictation settings={settings} onSettingsChange={onSettingsChange} />
    </SettingsNavigationProvider>,
  );
  return { api, open, view, onSettingsChange };
}

describe("NextDictation", () => {
  beforeAll(() => {
    HTMLElement.prototype.hasPointerCapture ??= () => false;
    HTMLElement.prototype.setPointerCapture ??= () => {};
    HTMLElement.prototype.releasePointerCapture ??= () => {};
    HTMLElement.prototype.scrollIntoView ??= () => {};
  });

  it("shows automatic pack routing and only offers languages available in tested packs", async () => {
    const user = userEvent.setup();
    const { api } = setup("device", { dictationMode: "standard", launchOnStartup: false, showSkippedTranscripts: false });
    api.resolveCommand("device_models", {
      selected: "tinyasr-ta-te-kn-ml", direct: true, models: [
        { id: "tinyasr-ta-te-kn-ml", ready: true, tested: true, languages: ["ta", "te", "kn", "ml"] },
        { id: "tinyasr-hi-mr-ur", ready: true, tested: true, languages: ["hi", "hi-Deva", "mr", "mr-Deva", "ur"] },
        { id: "tinyasr-en-es-it-pt", ready: true, tested: false, languages: ["en"] },
      ],
    });
    api.resolveCommand("get_dictation_profile", { languages: ["ta", "te", "kn", "ml", "hi", "hi-Deva", "mr", "mr-Deva", "ur"] });
    expect(await screen.findByText(/TinyASR · Auto \(2 packs\)/)).toBeVisible();
    await user.click(screen.getByRole("combobox", { name: "Output language" }));
    expect(screen.getByRole("option", { name: "Tamil" })).toBeVisible();
    expect(screen.getByRole("option", { name: "Hinglish" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "English" })).toBeNull();
    expect(screen.getAllByRole("option", { name: /Hindi/ })).toHaveLength(1);
  });

  it("saves just the language for the next dictation and explains the two Hindi scripts", async () => {
    const user = userEvent.setup();
    const settings = { dictationMode: "standard", launchOnStartup: false, showSkippedTranscripts: true } as const;
    const { api, onSettingsChange, open } = setup("vaak", settings);
    const saved = { ...settings, dictationLanguage: "hinglish" };
    api.resolveCommand("save_system_settings", saved);
    const dropdown = await screen.findByRole("combobox", { name: "Output language" });
    expect(dropdown).toHaveTextContent("Auto-detect");
    await user.click(dropdown);
    expect(screen.getByText("कल मीटिंग है।")).toBeVisible();
    expect(screen.getByText("Kal meeting hai.")).toBeVisible();
    expect(screen.queryByRole("option", { name: "Español" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "Hinglish" }));
    await waitFor(() => expect(onSettingsChange).toHaveBeenCalledWith(saved));
    expect(api.calls).toContainEqual({ command: "save_system_settings", args: { settings: saved } });
    expect(open).not.toHaveBeenCalled();
  });

  it("hides unsupported choices without overwriting the preference when models change", async () => {
    const { api, onSettingsChange } = setup("vaak", {
      dictationMode: "streaming", dictationLanguage: "hinglish", launchOnStartup: false, showSkippedTranscripts: false,
    });
    expect(await screen.findByRole("combobox", { name: "Output language" })).toHaveTextContent("Hinglish");
    api.resolveCommand("get_provider_status", { configured: true, configComplete: true });
    api.resolveCommand("get_provider_config", { model: "pulse-pro" });
    api.resolveCommand("get_dictation_profile", { languages: ["en"], batchOnly: true });
    await act(async () => api.emitEvent(SPEECH_PROVIDER_CHANGED_EVENT, "smallest"));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Output language" })).toBeDisabled());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Output language" })).toHaveTextContent("English"));
    api.resolveCommand("device_models", { direct: true, selected: "ollama/custom", models: [] });
    api.resolveCommand("get_dictation_profile", { languages: [] });
    await act(async () => api.emitEvent(SPEECH_PROVIDER_CHANGED_EVENT, "device"));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Output language" })).toBeDisabled());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Output language" })).toHaveTextContent("Model default"));
    api.resolveCommand("get_dictation_profile", { languages: ["en", "hi"] });
    await act(async () => api.emitEvent(SPEECH_PROVIDER_CHANGED_EVENT, "vaak"));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Output language" })).toBeEnabled());
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Output language" })).toHaveTextContent("Hinglish"));
    expect(onSettingsChange).not.toHaveBeenCalled();
  });

  it("keeps the previous language on a save failure", async () => {
    const { api, onSettingsChange } = setup("device", {
      dictationMode: "standard", dictationLanguage: "hinglish", launchOnStartup: false, showSkippedTranscripts: false,
    });
    api.resolveCommand("device_models", { direct: true, selected: "base", models: [{ id: "base", ready: true }] });
    api.rejectCommand("save_system_settings", new Error("Disk error"));
    const dropdown = await screen.findByRole("combobox", { name: "Output language" });
    await selectComboboxOption(userEvent.setup(), dropdown, "Español");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t save");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Output language" })).toHaveTextContent("Hinglish"));
    expect(onSettingsChange).not.toHaveBeenCalled();
  });

  it("links to speech settings and follows saved changes without contacting cloud or Ollama", async () => {
    const { api, open, view } = setup("vaak");
    const shortcut = await screen.findByRole("button", { name: "Next dictation · Vaak credits" });
    fireEvent.click(shortcut);
    expect(open).toHaveBeenCalledOnce();
    api.resolveCommand("device_models", { direct: false, selected: "ollama/gemma4:e2b", models: [] });
    await act(async () => api.emitEvent(SPEECH_PROVIDER_CHANGED_EVENT, "device"));
    await waitFor(() => expect(shortcut).toHaveTextContent("Ollama · gemma4:e2b · Local"));
    expect(api.calls.map(call => call.command)).toEqual([
      "get_selected_speech_provider", "get_dictation_profile", "device_models", "get_dictation_profile",
    ]);
    view.unmount();
    await waitFor(() => expect(api.listenerCount(SPEECH_PROVIDER_CHANGED_EVENT)).toBe(0));
  });

  it("identifies the active API model and flags a missing key", async () => {
    const { api } = setup("assemblyai");
    api.resolveCommand("get_provider_status", { configured: true, configComplete: true });
    api.resolveCommand("get_provider_config", { model: "universal-3-5-pro" });
    const shortcut = await screen.findByRole("button", { name: /AssemblyAI · Universal-3.5 Pro · Your API key/ });
    api.resolveCommand("get_provider_status", { configured: false, configComplete: true });
    await act(async () => api.emitEvent(SPEECH_PROVIDER_CHANGED_EVENT, "openai"));
    await waitFor(() => expect(shortcut).toHaveTextContent("Set up dictation"));
  });
});
