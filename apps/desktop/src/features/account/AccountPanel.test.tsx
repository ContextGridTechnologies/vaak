import { useState } from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

  it("guides browser sign-in and offers a single retry if the handoff expires", async () => {
    const user = userEvent.setup();
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("get_selected_speech_provider", "openai");
    tauri.resolveCommand("cloud_capabilities", { managedEnabled: true });
    tauri.resolveCommand("cloud_account", null);
    let expire!: () => void;
    tauri.resolveCommand("cloud_login", new Promise((_, reject) => {
      expire = () => reject({ code: "cloud_login_timeout", message: "Sign-in timed out. Try again." });
    }));
    renderApp(<Shell />);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await user.click(await screen.findByRole("button", { name: "Sign in with Google" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Finish signing in");
    expect(screen.getByRole("button", { name: /Waiting for Google/ })).toBeDisabled();
    expire();
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in timed out. Try again.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("cloud_login_timeout");
    expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(tauri.calls.filter(call => call.command === "cloud_login")).toHaveLength(1);
  });

import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { renderApp } from "@/test/render";
import { createTauriCommandHarness } from "@/test/tauri";
import { AccountPanel, AccountProvider, SidebarAccount } from "./index";

vi.mock("@/config/app-env", () => ({ appEnvironment: { cloudBaseUrl: "https://api.vaak.dev" } }));

const account = { id: "1", email: "jaya@example.test", displayName: "Jaya Rao", status: "active" };

function Shell() {
  const [active, setActive] = useState(false);
  return (
    <TooltipProvider>
      <AccountProvider>
        <SidebarProvider>
          <SidebarAccount active={active} onOpen={() => setActive(!active)} />
          {active && <AccountPanel />}
        </SidebarProvider>
      </AccountProvider>
    </TooltipProvider>
  );
}

describe("Account", () => {
  it("waits for BYOK users to open Account and updates both views on sign-in and sign-out", async () => {
    const user = userEvent.setup();
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("get_selected_speech_provider", "openai");
    tauri.resolveCommand("cloud_capabilities", { managedEnabled: true });
    tauri.resolveCommand("cloud_account", null);
    tauri.resolveCommand("cloud_login", account);
    tauri.resolveCommand("cloud_wallet", { availableMs: 224000, reservedMs: 0 });
    tauri.resolveCommand("cloud_usage", { items: [
      { requestId: "1", status: "succeeded", chargedMs: 3000, createdAt: "2026-01-01T00:00:00Z" },
      { requestId: "2", status: "failed", chargedMs: 0, createdAt: "2026-01-02T00:00:00Z" },
    ] });
    tauri.resolveCommand("cloud_logout", undefined);
    renderApp(<Shell />);
    await waitFor(() => expect(tauri.calls.length).toBeGreaterThan(0));
    expect(tauri.calls.some(call => call.command.startsWith("cloud_"))).toBe(false);
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    await user.click(await screen.findByRole("button", { name: "Sign in with Google" }));
    expect(await screen.findByText("3.733 credits")).toBeVisible();
    expect(screen.getByRole("button", { name: /Jaya Rao/ })).toHaveAttribute("data-active", "true");
    expect(await screen.findByRole("columnheader", { name: "Credits used" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "0.05" })).toBeVisible();
    expect(screen.getByText("Available credits")).toBeVisible();
    expect(screen.getByText("3.733")).toBeVisible();
    expect(screen.queryByText(/min:sec|m:ss/i)).not.toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "0" })).toBeVisible();
    expect(tauri.calls.some(call => call.command === "save_selected_speech_provider")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
    expect(screen.queryByText("3.733 credits")).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("reads the managed balance once at startup and only loads usage on demand", async () => {
    const user = userEvent.setup();
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("get_selected_speech_provider", "vaak");
    tauri.resolveCommand("cloud_capabilities", { managedEnabled: true });
    tauri.resolveCommand("cloud_account", account);
    tauri.resolveCommand("cloud_wallet", { availableMs: 5000, reservedMs: 1000 });
    tauri.resolveCommand("cloud_usage", { items: [] });
    renderApp(<Shell />);
    expect(await screen.findByText("0.083 credits")).toBeVisible();
    expect(tauri.calls.filter(call => call.command === "cloud_wallet")).toHaveLength(1);
    expect(tauri.calls.some(call => call.command === "cloud_usage")).toBe(false);
    tauri.resolveCommand("cloud_wallet", { availableMs: 4000, reservedMs: 0 });
    fireEvent(window, new Event("vaak:managed-usage-changed"));
    expect(await screen.findByText("0.067 credits")).toBeVisible();
    expect(tauri.calls.some(call => call.command === "cloud_usage")).toBe(false);
    tauri.resolveCommand("cloud_wallet", { availableMs: 3000, reservedMs: 1000 });
    await user.click(screen.getByRole("button", { name: /Jaya Rao/ }));
    expect(await screen.findByText("0.05 credits")).toBeVisible();
    expect(screen.getByText("0.017 credits reserved")).toBeVisible();
    expect(await screen.findByText("No managed transcriptions yet.")).toBeVisible();
    expect(tauri.calls.filter(call => call.command === "cloud_usage")).toHaveLength(1);
  });

  it("does not restore a stale balance if a background read finishes after sign-out", async () => {
    const user = userEvent.setup();
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("get_selected_speech_provider", "vaak");
    tauri.resolveCommand("cloud_capabilities", { managedEnabled: true });
    tauri.resolveCommand("cloud_account", account);
    tauri.resolveCommand("cloud_wallet", { availableMs: 5000, reservedMs: 0 });
    tauri.resolveCommand("cloud_usage", { items: [] });
    tauri.resolveCommand("cloud_logout", undefined);
    renderApp(<Shell />);
    await user.click(await screen.findByRole("button", { name: /Jaya Rao/ }));
    await screen.findByText("No managed transcriptions yet.");
    let finish!: () => void;
    tauri.resolveCommand("cloud_wallet", new Promise(resolve => {
      finish = () => resolve({ availableMs: 4000, reservedMs: 0 });
    }));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(tauri.calls.filter(call => call.command === "cloud_wallet")).toHaveLength(3));
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    finish();
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeVisible();
    expect(screen.queryByText("0.067 credits")).not.toBeInTheDocument();
  });
});
