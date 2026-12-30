import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountProvider } from "@/features/account/AccountProvider";
import { azureReadyStatus, openAiNeedsKeyStatus } from "@/test/fixtures";
import { createTauriCommandHarness } from "@/test/tauri";
import { renderApp } from "@/test/render";
import { selectComboboxOption } from "@/test/select";

import { SpeechProviderSettings } from "./SpeechProviderSettings";

const providerApi = vi.hoisted(() => ({
  getProviderStatus: vi.fn(),
  getProviderConfig: vi.fn(),
  getSelectedSpeechProvider: vi.fn(),
  getTranscriptionPrompt: vi.fn(),
  getTranscriptionPromptSupport: vi.fn(),
  saveSpeechProviderSetup: vi.fn(),
  saveTranscriptionPrompt: vi.fn(),
  testSpeechProvider: vi.fn(),
}));

vi.mock("@/config/app-env", () => ({ appEnvironment: { cloudBaseUrl: "https://api.example.test" } }));
vi.mock("@/lib/tauri", () => ({
  ...providerApi,
}));

describe("SpeechProviderSettings", () => {
  beforeAll(() => {
    if (!HTMLElement.prototype.hasPointerCapture) {
      HTMLElement.prototype.hasPointerCapture = () => false;
    }
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = () => {};
    }
    if (!HTMLElement.prototype.releasePointerCapture) {
      HTMLElement.prototype.releasePointerCapture = () => {};
    }
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    providerApi.getProviderStatus.mockImplementation((providerId: string) => {
      if (providerId === "azure-openai") {
        return Promise.resolve({
          ...azureReadyStatus(),
          configured: false,
        });
      }

      if (providerId === "assemblyai") {
        return Promise.resolve({
          providerId: "assemblyai",
          configured: false,
          configComplete: true,
        });
      }

      if (providerId === "elevenlabs") {
        return Promise.resolve({
          providerId: "elevenlabs",
          configured: false,
          configComplete: true,
        });
      }

      if (providerId === "deepgram") {
        return Promise.resolve({
          providerId: "deepgram",
          configured: false,
          configComplete: true,
        });
      }

      if (providerId === "smallest") {
        return Promise.resolve({
          providerId: "smallest",
          configured: false,
          configComplete: true,
        });
      }

      return Promise.resolve(openAiNeedsKeyStatus());
    });
    providerApi.getProviderConfig.mockResolvedValue(null);
    providerApi.getSelectedSpeechProvider.mockResolvedValue("openai");
    providerApi.getTranscriptionPrompt.mockResolvedValue({
      prompt: "Keep the transcript faithful.",
      enabled: true,
    });
    providerApi.getTranscriptionPromptSupport.mockImplementation(
      (providerId: string, model?: string) =>
        Promise.resolve(
          providerId === "azure-openai" ||
            providerId === "openai" ||
            (providerId === "assemblyai" && model === "u3-rt-pro"),
        ),
    );
    providerApi.saveTranscriptionPrompt.mockResolvedValue({
      prompt: "Use concise sentences.",
      enabled: true,
    });
    providerApi.saveSpeechProviderSetup.mockResolvedValue({
      providerId: "openai",
      configured: true,
      configComplete: true,
    });
    providerApi.testSpeechProvider.mockResolvedValue({
      providerId: "openai",
      configured: true,
      configComplete: true,
    });
  });

  it("keeps the saved model visible while editing, testing or failing to save", async () => {
    const user = userEvent.setup();
    providerApi.getSelectedSpeechProvider.mockResolvedValue("assemblyai");
    providerApi.getProviderStatus.mockImplementation(async (providerId: string) => ({
      providerId, configured: true, configComplete: true,
    }));
    providerApi.getProviderConfig.mockImplementation(async (providerId: string) =>
      providerId === "assemblyai" ? { model: "universal-3-5-pro" } : null,
    );
    renderApp(<SpeechProviderSettings />);
    const summary = await screen.findByRole("status", { name: "Dictation setup" });
    expect(summary).toHaveTextContent("Next dictation");
    expect(summary).toHaveTextContent("AssemblyAI · Universal-3.5 Pro");
    expect(summary).toHaveTextContent("No Vaak credits");
    expect(screen.getByRole("button", { name: "In use" })).toBeDisabled();
    await selectComboboxOption(user, screen.getByRole("combobox", { name: "Model" }), "Universal-3 Realtime Pro");
    expect(summary).toHaveTextContent("AssemblyAI · Universal-3.5 Pro");
    expect(screen.getByText("Unsaved changes")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Test provider" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "OpenAI" }));
    expect(screen.getByRole("button", { name: "AssemblyAI" })).toHaveAttribute("aria-current", "true");
    await user.click(screen.getByRole("button", { name: "Test provider" }));
    expect(summary).toHaveTextContent("AssemblyAI · Universal-3.5 Pro");
    expect(providerApi.saveSpeechProviderSetup).not.toHaveBeenCalled();
    expect(screen.getByText(/OpenAI test passed. Your active provider is unchanged/)).toBeVisible();
    providerApi.saveSpeechProviderSetup.mockRejectedValueOnce(new Error("Save failed"));
    await user.click(screen.getByRole("button", { name: "Use OpenAI" }));
    expect(screen.queryByRole("button", { name: "Retry provider test" })).toBeNull();
    expect(summary).toHaveTextContent("AssemblyAI · Universal-3.5 Pro");
    await user.click(screen.getByRole("button", { name: "Use OpenAI" }));
    await waitFor(() => expect(summary).toHaveTextContent("OpenAI · GPT-4o mini Transcribe"));
    expect(screen.getByRole("button", { name: "OpenAI" })).toHaveAttribute("aria-current", "true");
  });

  it("restores the saved local model on restart and keeps it active while browsing API providers", async () => {
    const user = userEvent.setup();
    const api = createTauriCommandHarness();
    api.resolveCommand("device_models", {
      direct: true, selected: "base", runtimeBytes: 0,
      models: [{ id: "base", ready: true, bytes: 148000000 }],
    });
    providerApi.getSelectedSpeechProvider.mockResolvedValue("device");
    providerApi.getProviderStatus.mockImplementation(async (providerId: string) => ({
      providerId, configured: providerId === "assemblyai", configComplete: true,
    }));
    renderApp(<SpeechProviderSettings />);
    const summary = await screen.findByRole("status", { name: "Dictation setup" });
    expect(summary).toHaveTextContent("Whisper Base");
    expect(summary).toHaveTextContent("Audio stays on this computer");
    expect(screen.getByRole("tab", { name: "On this computer" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Test again" })).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Your API key" }));
    expect(screen.getByRole("button", { name: "AssemblyAI" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Use AssemblyAI" })).toBeEnabled();
    expect(summary).toHaveTextContent("Whisper Base");
    expect(providerApi.saveSpeechProviderSetup).not.toHaveBeenCalled();
    expect(api.calls.map(call => call.command)).toEqual(["device_models"]);
  });

  it.each(["openai", "device"])("keeps %s active while viewing credits and only switches on confirmation", async provider => {
    const api = createTauriCommandHarness();
    providerApi.getSelectedSpeechProvider.mockResolvedValue(provider);
    api.resolveCommand("get_selected_speech_provider", provider);
    api.resolveCommand("device_models", {
      direct: true, selected: "base", runtimeBytes: 0, models: [{ id: "base", ready: true, bytes: 148000000 }],
    });
    api.resolveCommand("cloud_capabilities", { loginEnabled: true, managedEnabled: true, paymentsEnabled: true });
    api.resolveCommand("cloud_account", { status: "active", id: "a", email: "me@example.com" });
    api.resolveCommand("cloud_wallet", { availableMs: 60000, reservedMs: 0, liveEligible: true });
    api.resolveCommand("cloud_usage", { items: [], nextCursor: null });
    api.resolveCommand("cloud_billing", { eligible: true, countries: ["IN"], packId: "test", amountMinor: 500, creditMs: 30000000 });
    api.resolveCommand("save_selected_speech_provider", "vaak");
    providerApi.getProviderStatus.mockResolvedValue({ configured: true, configComplete: true });
    const user = userEvent.setup();
    renderApp(<AccountProvider><SpeechProviderSettings /></AccountProvider>);
    const summary = await screen.findByRole("status", { name: "Dictation setup" });
    expect(api.calls.some(call => call.command.startsWith("cloud_"))).toBe(false);
    await user.click(screen.getByRole("tab", { name: "Vaak credits" }));
    expect(await screen.findByText("me@example.com")).toBeVisible();
    expect(await screen.findByText("Recent usage")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Manage account" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add credits" }));
    expect(await screen.findByText("Choose a credit pack")).toBeVisible();
    expect(summary).toHaveTextContent(provider === "device" ? "Whisper Base" : "OpenAI · GPT-4o mini Transcribe");
    expect(api.calls.some(call => call.command === "save_selected_speech_provider")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Use Vaak credits" }));
    await waitFor(() => expect(summary).toHaveTextContent("Vaak credits"));
    expect(screen.getByRole("button", { name: "Using Vaak credits" })).toBeDisabled();
    expect(api.calls.filter(call => call.command === "save_selected_speech_provider")).toHaveLength(1);
  });

  it("keeps the current provider after sign-in and after a failed switch", async () => {
    const api = createTauriCommandHarness();
    api.resolveCommand("get_selected_speech_provider", "openai");
    api.resolveCommand("cloud_capabilities", { loginEnabled: true, managedEnabled: true });
    api.resolveCommand("cloud_account", null);
    api.resolveCommand("cloud_login", { status: "active", id: "a", email: "me@example.com" });
    api.resolveCommand("cloud_wallet", { availableMs: 60000, reservedMs: 0, liveEligible: true });
    api.resolveCommand("cloud_usage", { items: [] });
    api.rejectCommand("save_selected_speech_provider", { message: "Could not save selection" });
    const user = userEvent.setup();
    renderApp(<AccountProvider><SpeechProviderSettings /></AccountProvider>);
    await user.click(await screen.findByRole("tab", { name: "Vaak credits" }));
    await user.click(await screen.findByRole("button", { name: "Sign in with Google" }));
    const useCredits = await screen.findByRole("button", { name: "Use Vaak credits" });
    expect(api.calls.some(call => call.command === "save_selected_speech_provider")).toBe(false);
    await user.click(useCredits);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save selection");
    expect(screen.getByRole("status", { name: "Dictation setup" })).toHaveTextContent("OpenAI");
  });

  it("leaves the current model active when there are no available credits", async () => {
    const api = createTauriCommandHarness();
    api.resolveCommand("get_selected_speech_provider", "openai");
    api.resolveCommand("cloud_capabilities", { loginEnabled: true, managedEnabled: true });
    api.resolveCommand("cloud_account", { status: "active", id: "a", email: "me@example.com" });
    api.resolveCommand("cloud_wallet", { availableMs: 0, liveEligible: false });
    api.resolveCommand("cloud_usage", { items: [] });
    providerApi.getProviderStatus.mockResolvedValue({ configured: true, configComplete: true });
    const user = userEvent.setup();
    renderApp(<AccountProvider><SpeechProviderSettings /></AccountProvider>);
    await user.click(await screen.findByRole("tab", { name: "Vaak credits" }));
    expect(await screen.findByRole("button", { name: "Use Vaak credits" })).toBeDisabled();
    expect(screen.getByRole("status", { name: "Dictation setup" })).toHaveTextContent("OpenAI · GPT-4o mini Transcribe");
    expect(api.calls.some(call => call.command === "save_selected_speech_provider")).toBe(false);
  });

  it.each(["getProviderStatus", "getProviderConfig"] as const)(
    "keeps the local choice visible when an unrelated API read fails (%s)",
    async read => {
      const api = createTauriCommandHarness();
      providerApi.getSelectedSpeechProvider.mockResolvedValue("device");
      providerApi[read].mockRejectedValueOnce(new Error("Unavailable"));
      api.resolveCommand("device_models", {
        direct: true, selected: "base", runtimeBytes: 0, models: [{ id: "base", ready: true, bytes: 148000000 }],
      });
      const user = userEvent.setup();
      renderApp(<SpeechProviderSettings />);
      expect(await screen.findByRole("status", { name: "Dictation setup" })).toHaveTextContent("Whisper Base");
      await user.click(screen.getByRole("tab", { name: "Your API key" }));
      expect(screen.getByRole("alert")).toHaveTextContent("OpenAI");
      expect(screen.queryByLabelText("API key")).toBeNull();
      await user.click(screen.getByRole("button", { name: "AssemblyAI" }));
      expect(screen.getByLabelText("API key")).toBeEnabled();
    },
  );

  it("preserves the saved API choice if the optional prompt cannot be read", async () => {
    providerApi.getTranscriptionPrompt.mockRejectedValueOnce(new Error("Unavailable"));
    providerApi.getProviderStatus.mockResolvedValue({ configured: true, configComplete: true });
    renderApp(<SpeechProviderSettings />);
    expect(await screen.findByRole("status", { name: "Dictation setup" })).toHaveTextContent("OpenAI · GPT-4o mini Transcribe");
    expect(await screen.findByRole("alert")).toHaveTextContent(/prompt/i);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Test provider" })).toBeEnabled();
  });

  it("hides the previous prompt while the next provider is being checked", async () => {
    const user = userEvent.setup();
    renderApp(<SpeechProviderSettings />);
    await screen.findByRole("heading", { name: "Transcription input prompt" });
    providerApi.getTranscriptionPromptSupport.mockImplementationOnce(() => new Promise(() => {}));
    await user.click(screen.getByRole("button", { name: "Deepgram" }));
    expect(screen.queryByRole("heading", { name: "Transcription input prompt" })).toBeNull();
  });

  it("shows a read-only prompt until the user edits and saves it", async () => {
    const user = userEvent.setup();

    renderApp(<SpeechProviderSettings variant="settings" />);

    expect(
      await screen.findByRole("heading", { name: "Transcription input prompt" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Keep the transcript faithful.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Prompt" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Add context, exact terms/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Shared across every provider/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    const prompt = await screen.findByRole("textbox", { name: "Prompt" });
    await user.clear(prompt);
    await user.type(prompt, "Use concise sentences.");
    await user.click(
      screen.getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => {
      expect(providerApi.saveTranscriptionPrompt).toHaveBeenCalledWith({
        prompt: "Use concise sentences.",
        enabled: true,
      });
    });
    expect(screen.queryByRole("textbox", { name: "Prompt" })).not.toBeInTheDocument();
    expect(screen.getByText("Use concise sentences.")).toBeInTheDocument();
  });

  it("saves prompt enablement immediately from the read-only view", async () => {
    const user = userEvent.setup();
    providerApi.saveTranscriptionPrompt.mockResolvedValueOnce({
      prompt: "Keep the transcript faithful.",
      enabled: false,
    });

    renderApp(<SpeechProviderSettings variant="settings" />);

    const enabled = await screen.findByRole("switch", {
      name: "Send transcription guidance",
    });
    await user.click(enabled);

    await waitFor(() => {
      expect(providerApi.saveTranscriptionPrompt).toHaveBeenCalledWith({
        prompt: "Keep the transcript faithful.",
        enabled: false,
      });
    });
    expect(screen.getByText("Disabled")).toBeInTheDocument();
  });

  it("only shows prompt controls for providers whose current path sends them", async () => {
    const user = userEvent.setup();

    renderApp(<SpeechProviderSettings variant="settings" />);

    expect(
      await screen.findByRole("heading", { name: "Transcription input prompt" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "AssemblyAI" }));
    await waitFor(() => {
      expect(providerApi.getTranscriptionPromptSupport).toHaveBeenLastCalledWith(
        "assemblyai",
        "universal-3-5-pro",
      );
    });
    expect(
      screen.queryByRole("heading", { name: "Transcription input prompt" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Azure OpenAI" }));
    expect(
      screen.getByRole("heading", { name: "Transcription input prompt" }),
    ).toBeInTheDocument();
  });

  it("renders provider setup without the generic Settings heading in onboarding variant", async () => {
    renderApp(<SpeechProviderSettings variant="onboarding" />);

    const modelCombobox = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(() => {
      expect(modelCombobox).toHaveTextContent("GPT-4o mini Transcribe");
    });
    expect(screen.getByRole("heading", { name: "OpenAI" })).toBeInTheDocument();
    expect(screen.getByText("Provider")).toBeInTheDocument();
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "OpenAI" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Azure OpenAI" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Azure AI Speech" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "AssemblyAI" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "ElevenLabs" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deepgram" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Smallest AI" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Settings" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Needs key")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Test provider" }),
    ).not.toBeInTheDocument();
  });

  it("keeps provider input rows clean without helper text under fields", async () => {
    const user = userEvent.setup();
    renderApp(<SpeechProviderSettings variant="onboarding" />);

    expect(await screen.findByLabelText("API key")).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Stored in the operating system keychain and used only for local transcription requests.",
      ),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Azure OpenAI" }));

    expect(screen.getByLabelText("Endpoint")).toBeInTheDocument();
    expect(screen.getByLabelText("API key")).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Use the Azure OpenAI resource endpoint, not a deployment URL.",
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        /Stored locally in the operating system keychain\. Re-enter the key when changing Azure settings\./,
      ),
    ).not.toBeInTheDocument();
  });

  it("defaults new Azure OpenAI setup to the full GPT-4o transcription deployment", async () => {
    const user = userEvent.setup();
    renderApp(<SpeechProviderSettings variant="onboarding" />);

    await user.click(
      await screen.findByRole("button", { name: "Azure OpenAI" }),
    );

    expect(screen.getByLabelText("Deployment ID")).toHaveValue(
      "gpt-4o-transcribe",
    );
    expect(screen.getByLabelText("Deployment ID")).not.toHaveValue(
      "gpt-4o-mini-transcribe",
    );
  });

  it("does not surface a legacy Azure AI Speech selection during onboarding", async () => {
    providerApi.getSelectedSpeechProvider.mockResolvedValue("azure-ai-speech");

    renderApp(<SpeechProviderSettings variant="onboarding" />);

    expect(
      await screen.findByRole("heading", { name: "OpenAI" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Azure AI Speech" }),
    ).not.toBeInTheDocument();
  });

  it("preserves a saved custom Azure OpenAI deployment ID", async () => {
    const user = userEvent.setup();
    providerApi.getProviderConfig.mockImplementation((providerId: string) => {
      if (providerId === "azure-openai") {
        return Promise.resolve({ deploymentId: "company-transcribe" });
      }

      return Promise.resolve(null);
    });

    renderApp(<SpeechProviderSettings variant="settings" />);

    await user.click(
      await screen.findByRole("button", { name: "Azure OpenAI" }),
    );
    expect(screen.getByLabelText("Deployment ID")).toHaveValue(
      "company-transcribe",
    );
  });

  it("only offers onboarding retry for a failed verification of a saved key", async () => {
    const user = userEvent.setup();
    providerApi.getProviderStatus.mockResolvedValue({ configured: true, configComplete: true });
    providerApi.saveSpeechProviderSetup.mockRejectedValueOnce(new Error("Save failed"));
    const verify = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({ text: "sample" });
    renderApp(<SpeechProviderSettings variant="onboarding" verifyOnboardingProvider={verify} />);
    await user.type(await screen.findByLabelText("API key"), "new-key");
    const save = screen.getByRole("button", { name: "Save and use OpenAI" });
    await user.click(save);
    expect(verify).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Retry provider test" })).toBeNull();
    await user.click(save);
    await user.click(await screen.findByRole("button", { name: "Retry provider test" }));
    expect(await screen.findByText("Provider ready")).toBeInTheDocument();
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it("locks the onboarding choice until the saved provider finishes verification", async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const verify = vi.fn(() => new Promise<{ text: string }>(resolve => {
      finish = () => resolve({ text: "sample" });
    }));
    renderApp(<SpeechProviderSettings variant="onboarding" verifyOnboardingProvider={verify} />);
    await user.type(await screen.findByLabelText("API key"), "sk-test");
    await user.click(screen.getByRole("button", { name: "Save and use OpenAI" }));
    await waitFor(() => expect(verify).toHaveBeenCalledWith("openai"));
    const other = screen.getByRole("button", { name: "Deepgram" });
    expect(other).toBeDisabled();
    expect(screen.getByLabelText("API key")).toBeDisabled();
    finish();
    await screen.findByText("Provider ready");
    expect(other).toBeEnabled();
  });

  it("auto-verifies onboarding provider setup after save and reports success", async () => {
    const user = userEvent.setup();
    const verifyOnboardingProvider = vi.fn().mockResolvedValue({
      providerId: "openai",
      model: "gpt-4o-mini-transcribe",
      text: "He began a confused complaint against the wizard who had vanished behind the curtain on the left.",
      durationMs: 1800,
    });
    const onOnboardingVerifiedChange = vi.fn();

    renderApp(
      <SpeechProviderSettings
        variant="onboarding"
        onOnboardingVerifiedChange={onOnboardingVerifiedChange}
        verifyOnboardingProvider={verifyOnboardingProvider}
      />,
    );

    await user.type(await screen.findByLabelText("API key"), "sk-test");
    await user.click(screen.getByRole("button", { name: "Save and use OpenAI" }));

    await waitFor(() => {
      expect(providerApi.saveSpeechProviderSetup).toHaveBeenCalledWith({
        providerId: "openai",
        apiKey: "sk-test",
        config: { model: "gpt-4o-mini-transcribe" },
        activate: true,
      });
      expect(verifyOnboardingProvider).toHaveBeenCalledWith("openai");
    });
    expect(await screen.findByText("Provider ready")).toBeInTheDocument();
    expect(screen.getByText("Default provider: OpenAI")).toBeInTheDocument();
    expect(
      screen.getByText("OpenAI is ready for dictation."),
    ).toBeInTheDocument();
    expect(onOnboardingVerifiedChange).toHaveBeenLastCalledWith(true);

    await user.type(screen.getByLabelText("API key"), "x");

    expect(screen.queryByText("Provider ready")).not.toBeInTheDocument();
    expect(onOnboardingVerifiedChange).toHaveBeenLastCalledWith(false);
  });

  it("loads and saves the configured OpenAI model", async () => {
    const user = userEvent.setup();
    providerApi.getProviderConfig.mockImplementation((providerId: string) => {
      if (providerId === "openai") {
        return Promise.resolve({ model: "gpt-4o-transcribe" });
      }

      return Promise.resolve(null);
    });

    renderApp(<SpeechProviderSettings variant="settings" />);

    const modelCombobox = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(() => {
      expect(modelCombobox).toHaveTextContent("GPT-4o Transcribe");
    });
    expect(screen.getByRole("tab", { name: "Your API key" })).toHaveAttribute("aria-selected", "true");
    expect(
      screen.queryByText("Choose where your audio is transcribed and how you pay."),
    ).not.toBeInTheDocument();

    await selectComboboxOption(
      user,
      modelCombobox,
      "GPT-4o mini Transcribe",
    );
    await user.type(screen.getByLabelText("API key"), "sk-test");
    await user.click(screen.getByRole("button", { name: "Save and use OpenAI" }));

    await waitFor(() => {
      expect(providerApi.saveSpeechProviderSetup).toHaveBeenCalledWith({
        providerId: "openai",
        apiKey: "sk-test",
        config: { model: "gpt-4o-mini-transcribe" },
        activate: true,
      });
    });
  });

  it("saves ElevenLabs with only an API key and activates it", async () => {
    const user = userEvent.setup();
    providerApi.getProviderConfig.mockImplementation((providerId: string) => {
      if (providerId === "elevenlabs") {
        return Promise.resolve({ model: "scribe_v2" });
      }

      return Promise.resolve(null);
    });
    providerApi.saveSpeechProviderSetup.mockResolvedValue({
      providerId: "elevenlabs",
      configured: true,
      configComplete: true,
    });

    renderApp(<SpeechProviderSettings variant="settings" />);

    await user.click(await screen.findByRole("button", { name: "ElevenLabs" }));
    const modelCombobox = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(() => {
      expect(modelCombobox).toHaveTextContent("Scribe v2");
    });
    await user.type(screen.getByLabelText("API key"), "el-test");
    await user.click(screen.getByRole("button", { name: "Save and use ElevenLabs" }));

    await waitFor(() => {
      expect(providerApi.saveSpeechProviderSetup).toHaveBeenCalledWith({
        providerId: "elevenlabs",
        apiKey: "el-test",
        config: { model: "scribe_v2" },
        activate: true,
      });
    });
  });

  it("loads, saves, and verifies AssemblyAI with its selected model", async () => {
    const user = userEvent.setup();
    const verifyOnboardingProvider = vi.fn().mockResolvedValue({
      providerId: "assemblyai",
      model: "universal-3-5-pro",
      text: "He began a confused complaint against the wizard who had vanished behind the curtain on the left.",
      durationMs: 1800,
    });
    providerApi.getProviderConfig.mockImplementation((providerId: string) => {
      if (providerId === "assemblyai") {
        return Promise.resolve({
          model: "universal-3-pro",
        });
      }

      return Promise.resolve(null);
    });
    providerApi.saveSpeechProviderSetup.mockResolvedValue({
      providerId: "assemblyai",
      configured: true,
      configComplete: true,
    });

    renderApp(
      <SpeechProviderSettings
        variant="onboarding"
        verifyOnboardingProvider={verifyOnboardingProvider}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "AssemblyAI" }));
    expect(
      screen.queryByText("Use AssemblyAI speech-to-text with your own API key."),
    ).not.toBeInTheDocument();
    const modelCombobox = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(() => {
      expect(modelCombobox).toHaveTextContent("Universal-3.5 Pro");
    });
    await user.type(screen.getByLabelText("API key"), "aa-test");
    await user.click(screen.getByRole("button", { name: "Save and use AssemblyAI" }));

    await waitFor(() => {
      expect(providerApi.saveSpeechProviderSetup).toHaveBeenCalledWith({
        providerId: "assemblyai",
        apiKey: "aa-test",
        config: {
          model: "universal-3-5-pro",
        },
        activate: true,
      });
      expect(verifyOnboardingProvider).toHaveBeenCalledWith("assemblyai");
    });
    expect(await screen.findByText("Provider ready")).toBeInTheDocument();
    expect(screen.getByText("Default provider: AssemblyAI")).toBeInTheDocument();
  });

  it("saves Smallest AI with its selected model and scopes provider test errors to that panel", async () => {
    const user = userEvent.setup();
    providerApi.getProviderConfig.mockImplementation((providerId: string) => {
      if (providerId === "smallest") {
        return Promise.resolve({ model: "pulse" });
      }

      return Promise.resolve(null);
    });
    providerApi.saveSpeechProviderSetup.mockResolvedValue({
      providerId: "smallest",
      configured: true,
      configComplete: true,
    });
    providerApi.testSpeechProvider.mockRejectedValue(
      new Error("Smallest AI returned 401: invalid key"),
    );

    renderApp(<SpeechProviderSettings variant="settings" />);

    await user.click(await screen.findByRole("button", { name: "Smallest AI" }));
    expect(screen.getByRole("heading", { name: "Smallest AI" })).toBeInTheDocument();
    const modelCombobox = await screen.findByRole("combobox", { name: "Model" });
    expect(modelCombobox).toHaveTextContent("Pulse");
    await selectComboboxOption(user, modelCombobox, "Pulse Pro");
    await user.type(screen.getByLabelText("Smallest AI API key"), "sm-test");
    await user.click(screen.getByRole("button", { name: "Save and use Smallest AI" }));

    await waitFor(() => {
      expect(providerApi.saveSpeechProviderSetup).toHaveBeenCalledWith({
        providerId: "smallest",
        apiKey: "sm-test",
        config: { model: "pulse-pro" },
        activate: true,
      });
    });

    await user.click(screen.getByRole("button", { name: "Test provider" }));

    expect(
      await screen.findByText("Smallest AI returned 401: invalid key"),
    ).toBeInTheDocument();
    expect(screen.queryByText("OpenAI returned 401: invalid key")).not.toBeInTheDocument();
  });

  it("shows a retry action only after a provider test failure", async () => {
    const user = userEvent.setup();
    providerApi.getProviderStatus.mockImplementation(async (providerId: string) => ({
      providerId, configured: providerId === "smallest", configComplete: true,
    }));
    providerApi.testSpeechProvider
      .mockRejectedValueOnce({
        code: "provider_rate_limited",
        message: "Smallest AI returned 429 Too Many Requests",
        retryAfterMs: 5000,
      })
      .mockResolvedValueOnce({
        providerId: "smallest",
        configured: true,
        configComplete: true,
      });

    renderApp(<SpeechProviderSettings variant="settings" />);

    await user.click(await screen.findByRole("button", { name: "Smallest AI" }));
    expect(
      screen.queryByRole("button", { name: "Retry provider test" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Test provider" }));

    expect(
      await screen.findByText("Smallest AI is rate-limiting requests. Try again in 5 seconds."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry provider test" }));

    await waitFor(() => {
      expect(providerApi.testSpeechProvider).toHaveBeenCalledTimes(2);
    });
    expect(
      screen.queryByText("Smallest AI provider is ready."),
    ).not.toBeInTheDocument();
    const summary = screen.getByRole("status", { name: "Dictation setup" });
    expect(summary).toHaveTextContent("Setup needed");
    expect(summary).toHaveTextContent("OpenAI");
    expect(
      screen.queryByRole("button", { name: "Retry provider test" }),
    ).not.toBeInTheDocument();
  });

  it("saves and verifies Deepgram with Nova-3", async () => {
    const user = userEvent.setup();
    const verifyOnboardingProvider = vi.fn().mockResolvedValue({
      providerId: "deepgram",
      model: "nova-3",
      text: "He began a confused complaint against the wizard who had vanished behind the curtain on the left.",
      durationMs: 1800,
    });
    providerApi.saveSpeechProviderSetup.mockResolvedValue({
      providerId: "deepgram",
      configured: true,
      configComplete: true,
    });

    renderApp(
      <SpeechProviderSettings
        variant="onboarding"
        verifyOnboardingProvider={verifyOnboardingProvider}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "Deepgram" }));
    expect(screen.getByText("Nova-3")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Deepgram API key"), "dg-test");
    await user.click(screen.getByRole("button", { name: "Save and use Deepgram" }));

    await waitFor(() => {
      expect(providerApi.saveSpeechProviderSetup).toHaveBeenCalledWith({
        providerId: "deepgram",
        apiKey: "dg-test",
        config: { model: "nova-3" },
        activate: true,
      });
      expect(verifyOnboardingProvider).toHaveBeenCalledWith("deepgram");
    });
    expect(await screen.findByText("Provider ready")).toBeInTheDocument();
    expect(screen.getByText("Default provider: Deepgram")).toBeInTheDocument();
  });
});
