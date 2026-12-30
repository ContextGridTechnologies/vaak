import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createTauriCommandHarness } from "@/test/tauri";
import { DeviceSpeech } from "./DeviceSpeech";

vi.mock("@/lib/tauri/providers", () => ({ deviceAudio: async () => [1,2,3] }));
vi.mock("./onboardingProviderVerification", () => ({ loadOnboardingProviderTestAudio: async () => new Blob() }));

function setup(ready = false) {
  const api = createTauriCommandHarness();
  const verified = vi.fn();
  const inventory = { direct: true, selected: ready ? "tiny" : null, runtimeBytes: 0,
    models: [{ id: "tiny", bytes: 77691713, ready }, { id: "base", bytes: 147951465, ready: false }] };
  api.resolveCommand("device_models", () => inventory);
  render(<DeviceSpeech onVerified={verified} />);
  return { api, verified, inventory };
}

describe("Local speech setup", () => {
  it("suggests Hindi for Hinglish and counts only TinyASR shared files, without auto-activating", async () => {
    const api = createTauriCommandHarness();
    const model = { id: "tinyasr-hi-mr-ur", languages: ["hi", "hi-Deva", "mr", "ur"],
      bytes: 33000000, runtimeBytes: 5800000, ready: false };
    const inventory = { direct: true, selected: null, preferredLanguage: "hinglish", runtimeBytes: 9100000,
      models: [{ id: "tiny", bytes: 77000000, ready: false }, model] };
    api.resolveCommand("device_download", () => { model.ready = true; model.runtimeBytes = 0; });
    api.resolveCommand("device_models", inventory);
    api.resolveCommand("device_test_and_use", "");
    const activate = vi.fn();
    render(<DeviceSpeech initialInventory={inventory} onActivated={activate} />);
    expect(await screen.findByLabelText("Speech model")).toHaveValue(model.id);
    expect(screen.getByRole("option", { name: /Hindi, Marathi, Urdu/ })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Download · 39 MB" }));
    const test = await screen.findByText("Test and use model");
    expect(activate).not.toHaveBeenCalled();
    expect(screen.queryByText(/short English recording/)).toBeNull();
    fireEvent.click(test);
    expect(await screen.findByText("Language pack verified. Now active.")).toHaveAttribute("role", "status");
    expect(activate).toHaveBeenCalledWith(model.id);
  });

  it("downloads only the selected model, then tests before activation", async () => {
    const { api, verified, inventory } = setup();
    api.resolveCommand("device_download", () => { inventory.models[1].ready = true; });
    api.resolveCommand("device_test_and_use", "sample transcript");
    fireEvent.change(await screen.findByLabelText("Speech model"), {target:{ value:"base" }});
    fireEvent.click(screen.getByRole("button", { name: /Download · 148 MB/ }));
    const test = await screen.findByRole("button", { name: "Test and use model" });
    expect(verified).not.toHaveBeenCalledWith(true);
    fireEvent.click(test);
    await screen.findByText(/Test passed/);
    expect(verified).toHaveBeenLastCalledWith(true);
    expect(api.calls.filter(c => c.command !== "device_models").map(c => [c.command, c.args?.model]))
      .toEqual([["device_download","base"],["device_test_and_use","base"]]);
  });
  it("reports the new active model to settings only after the sample passes", async () => {
    const api = createTauriCommandHarness();
    const onActivated = vi.fn();
    api.resolveCommand("device_models", {
      direct: true, selected: "base", runtimeBytes: 0, models: [{ id: "base", ready: true, bytes: 148000000 }],
    });
    api.resolveCommand("device_test_and_use", "sample transcript");
    render(<DeviceSpeech onActivated={onActivated} />);
    const activate = await screen.findByRole("button", { name: "Test and use model" });
    expect(onActivated).not.toHaveBeenCalled();
    fireEvent.click(activate);
    await waitFor(() => expect(onActivated).toHaveBeenCalledWith("base"));
  });

  it("supports offline restart and recovery when Ollama is stopped", async () => {
    const { api, verified } = setup(true);
    api.rejectCommand("device_ollama", { message: "Ollama unavailable" });
    await screen.findByText("Test and use model");
    expect(api.calls.map(c => c.command)).toEqual(["device_models"]);
    fireEvent.click(screen.getByText("Use Ollama"));
    fireEvent.click(screen.getByText("Connect to Ollama"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ollama unavailable");
    fireEvent.click(screen.getByText("Download in Vaak"));
    expect(screen.getByText("Test and use model")).toBeEnabled();
    expect(verified).not.toHaveBeenCalledWith(true);
  });
  it("restores the saved Ollama model after browsing Whisper and reconnecting", async () => {
    const api = createTauriCommandHarness();
    api.resolveCommand("device_ollama", { version: "0.40", models: ["gemma4:e4b", "gemma4:e2b"] });
    render(<DeviceSpeech initialInventory={{
      direct: true, selected: "ollama/gemma4:e2b", runtimeBytes: 0, models: [],
    }} onVerified={vi.fn()} />);
    fireEvent.click(await screen.findByText("Download in Vaak"));
    fireEvent.click(screen.getByText("Use Ollama"));
    fireEvent.click(screen.getByText("Connect to Ollama"));
    expect(await screen.findByRole("combobox")).toHaveValue("ollama/gemma4:e2b");
  });

  it("sends an Ollama audio choice to the test and keeps a failed test inactive", async () => {
    const { api, verified } = setup();
    api.resolveCommand("device_ollama", { version: "0.40", models: ["gemma4:e2b"] });
    api.rejectCommand("device_test_and_use", {message:"Sample failed"});
    fireEvent.click(await screen.findByText("Use Ollama"));
    fireEvent.click(screen.getByText("Connect to Ollama"));
    fireEvent.click(await screen.findByText("Test and use model"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Sample failed"));
    expect(api.calls[api.calls.length - 1]?.args?.model).toEqual("ollama/gemma4:e2b");
    expect(verified).not.toHaveBeenCalledWith(true);
  });
});
