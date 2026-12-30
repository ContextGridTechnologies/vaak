import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "@/test/render";
import { createTauriCommandHarness } from "@/test/tauri";
import { SettingsNavigationProvider } from "@/features/settings/SettingsNavigationContext";

import { CommandModePanel } from "./CommandModePanel";

const { respondToApproval, start, stop, useAssemblyAiVoiceAgent } = vi.hoisted(() => ({
  respondToApproval: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  useAssemblyAiVoiceAgent: vi.fn(),
}));

vi.mock("@/features/floating/useAssemblyAiVoiceAgent", () => ({
  useAssemblyAiVoiceAgent,
}));

describe("CommandModePanel", () => {
  let tauri: ReturnType<typeof createTauriCommandHarness>;

  beforeEach(() => {
    tauri = createTauriCommandHarness();
    tauri.resolveCommand("get_mcp_connectors", []);
    start.mockReset();
    start.mockResolvedValue(undefined);
    stop.mockReset();
    stop.mockResolvedValue(undefined);
    useAssemblyAiVoiceAgent.mockReset();
    useAssemblyAiVoiceAgent.mockReturnValue({
      isActive: false,
      message: "Voice agent ready.",
      pendingApproval: null,
      respondToApproval,
      start,
      state: "idle",
      stop,
    });
  });

  it("starts the shared voice agent from the main window", async () => {
    renderApp(<CommandModePanel />);
    expect(await screen.findByText(/No connectors installed/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Start voice agent" }));

    expect(useAssemblyAiVoiceAgent).toHaveBeenCalledWith({ windowLabel: "main" });
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Voice agent ready.");
  });

  it("shows configured tool access and opens the catalog without starting a session", async () => {
    const openMcpCatalog = vi.fn();
    tauri.resolveCommand("get_mcp_connectors", [
      {
        connectorId: "desktop",
        name: "Windows Desktop",
        installed: true,
        enabled: true,
        bound: true,
        tools: [{ grant: "ask" }, { grant: "always" }, { grant: "deny" }],
      },
      { connectorId: "preview", name: "Preview", installed: false },
    ]);
    renderApp(
      <SettingsNavigationProvider activeSection="speech-provider" setActiveSection={vi.fn()} openMcpCatalog={openMcpCatalog}>
        <CommandModePanel />
      </SettingsNavigationProvider>,
    );
    expect(await screen.findByText("Windows Desktop")).toBeVisible();
    expect(screen.getByText(/1 tool always allowed/)).toHaveTextContent("1 tool needs approval");
    expect(screen.queryByText("Preview")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Manage MCPs" }));
    expect(openMcpCatalog).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it("stops an active voice agent", async () => {
    useAssemblyAiVoiceAgent.mockReturnValue({
      isActive: true,
      message: "Voice agent is listening.",
      pendingApproval: null,
      respondToApproval,
      start,
      state: "listening",
      stop,
    });
    renderApp(<CommandModePanel />);

    await screen.findByText(/No connectors installed/);
    fireEvent.click(screen.getByRole("button", { name: "Stop voice agent" }));

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("shows and resolves a pending MCP approval", () => {
    useAssemblyAiVoiceAgent.mockReturnValue({
      isActive: true,
      message: "Voice agent needs approval.",
      pendingApproval: {
        approvalId: "approval_opaque",
        callId: "call-1",
        toolName: "windows_click",
        risk: "mutating",
        arguments: { ref: "button-4" },
      },
      respondToApproval,
      start,
      state: "approval",
      stop,
    });
    renderApp(<CommandModePanel />);

    expect(screen.getByText("windows_click needs approval")).toBeInTheDocument();
    expect(screen.getByText('{"ref":"button-4"}')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve once" }));

    expect(respondToApproval).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(respondToApproval).toHaveBeenLastCalledWith(false);
  });
});
