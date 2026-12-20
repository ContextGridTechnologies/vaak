import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/test/render";
import { createTauriCommandHarness } from "@/test/tauri";
import { ManagedAccount } from "./ManagedAccount";

const { environment } = vi.hoisted(() => ({environment:{cloudBaseUrl:null as string|null}}));
vi.mock("@/config/app-env", () => ({appEnvironment:environment}));

describe("ManagedAccount", () => {
  beforeEach(() => {vi.clearAllMocks();environment.cloudBaseUrl=null;});
  it("keeps account setup hidden when the native capability is disabled", async () => {
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("cloud_capabilities",{managedEnabled:false});
    renderApp(<ManagedAccount />);
    await waitFor(() => expect(tauri.calls.some(call => call.command === "get_selected_speech_provider")).toBe(true));
    expect(tauri.calls.some(call => call.command === "cloud_capabilities")).toBe(false);
    expect(screen.queryByText("Sign in with Google")).not.toBeInTheDocument();
    expect(tauri.calls.some(call => call.command === "cloud_account")).toBe(false);
  });
  it("waits for capabilities and the saved session before offering sign-in or sign-out", async () => {
    const tauri = createTauriCommandHarness();
    let connect!: () => void;
    let signedOut!: () => void;
    tauri.resolveCommand("cloud_capabilities", new Promise(resolve => {
      connect = () => resolve({ managedEnabled: true });
    }));
    tauri.resolveCommand("cloud_account", new Promise(resolve => {
      signedOut = () => resolve(null);
    }));
    tauri.resolveCommand("get_selected_speech_provider", "vaak");
    renderApp(<ManagedAccount />);
    expect(await screen.findByRole("status")).toHaveTextContent("Connecting to Managed Vaak");
    expect(screen.queryByRole("button", { name: /sign out/i })).not.toBeInTheDocument();
    connect();
    await waitFor(() => expect(tauri.calls.some(call => call.command === "cloud_account")).toBe(true));
    expect(screen.queryByRole("button", { name: "Sign in with Google" })).not.toBeInTheDocument();
    signedOut();
    expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeEnabled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
  it("shows an unavailable notice and local sign-out when a configured server cannot be reached", async () => {
    environment.cloudBaseUrl="https://api.vaak.dev";
    const tauri = createTauriCommandHarness();
    tauri.rejectCommand("cloud_capabilities",new Error("Service unavailable"));
    renderApp(<ManagedAccount />);
    expect(tauri.calls.some(call => call.command === "cloud_capabilities")).toBe(false);
    await userEvent.setup().click(screen.getByRole("button",{name:"Set up Managed Vaak"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("Service unavailable");
    expect(screen.getByRole("status")).toHaveTextContent("Managed Vaak is unavailable");
    expect(screen.getByRole("button",{name:"Sign out on this device"})).toBeEnabled();
  });
  it("verifies account and balance without sending paid sample audio or reading a BYOK key", async () => {
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("cloud_capabilities",{managedEnabled:true});
    tauri.resolveCommand("cloud_account",{id:"user-one",email:"test@example.com",displayName:"Test",status:"active"});
    tauri.resolveCommand("cloud_wallet", {
      availableMs: 60000, reservedMs: 0, balanceMs: 60000,
      price: { currency: "USD", amountMinor: 500, creditMs: 30000000 },
    });
    tauri.resolveCommand("cloud_usage",{items:[],nextCursor:null});
    tauri.resolveCommand("get_selected_speech_provider","openai");
    tauri.resolveCommand("save_selected_speech_provider",()=>{tauri.resolveCommand("get_selected_speech_provider","vaak");return "vaak";});
    const ready = vi.fn();
    renderApp(<ManagedAccount onReady={ready} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button",{name:"Use Managed Vaak"}));
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    await user.click(screen.getByText("Credits and billing"));
    expect(screen.getByText("Available credits")).toBeVisible();
    expect(screen.getByText("60")).toBeVisible();
    expect(screen.getByText(/\$5 for 30,000 credits/)).toBeVisible();
    expect(screen.getByText(/1 credit per second/)).toBeVisible();
    expect(screen.getByText(/Payments are not enabled yet/)).toBeVisible();
    expect(tauri.calls.some(call => /provider_key|transcribe_recording/.test(call.command))).toBe(false);
  });
  it("allows Google sign-in while paid transcription remains disabled", async () => {
    environment.cloudBaseUrl="http://127.0.0.1:18080";
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("cloud_capabilities",{loginEnabled:true,managedEnabled:false});
    tauri.resolveCommand("cloud_account",null);
    tauri.resolveCommand("cloud_login",()=>{
      tauri.resolveCommand("cloud_account",{id:"user-one",email:"test@example.com",status:"active"});
      return {id:"user-one",email:"test@example.com",status:"active"};
    });
    tauri.resolveCommand("cloud_wallet",{availableMs:60000,reservedMs:0,balanceMs:60000});
    tauri.resolveCommand("cloud_usage",{items:[],nextCursor:null});
    tauri.resolveCommand("get_selected_speech_provider","vaak");
    const ready = vi.fn();
    renderApp(<ManagedAccount onReady={ready} />);
    await userEvent.setup().click(await screen.findByRole("button",{name:"Sign in with Google"}));
    expect(await screen.findByText(/test@example.com/)).toBeInTheDocument();
    expect(screen.getByRole("button",{name:"Managed Vaak selected"})).toBeDisabled();
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(tauri.calls.filter(call => call.command === "cloud_login")).toHaveLength(1);
    expect(tauri.calls.some(call => /transcribe_recording|provider_key/.test(call.command))).toBe(false);
  });
  it("clears a stale balance and offers Google sign-in after session rejection", async () => {
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("cloud_capabilities", { managedEnabled: true });
    tauri.resolveCommand("cloud_account", { email: "pilot@example.com", status: "active" });
    tauri.resolveCommand("cloud_wallet", { availableMs: 60000, reservedMs: 0 });
    tauri.resolveCommand("cloud_usage", { items: [] });
    tauri.resolveCommand("get_selected_speech_provider", "vaak");
    const ready = vi.fn();
    renderApp(<ManagedAccount onReady={ready} />);
    const user = userEvent.setup();
    const refresh = await screen.findByRole("button", { name: "Refresh balance" });
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    tauri.rejectCommand("cloud_wallet", { code: "invalid_session", message: "Expired" });
    await user.click(refresh);
    expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeEnabled();
    expect(screen.queryByText("Available credits")).not.toBeInTheDocument();
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(tauri.calls.some(call => call.command === "cloud_logout")).toBe(false);
  });
  it("requires credits before onboarding can continue", async () => {
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("cloud_capabilities",{managedEnabled:true});
    tauri.resolveCommand("cloud_account",{id:"user-one",email:"test@example.com",status:"active"});
    tauri.resolveCommand("cloud_wallet",{availableMs:0,reservedMs:0,balanceMs:0});
    tauri.resolveCommand("cloud_usage",{items:[],nextCursor:null});
    tauri.resolveCommand("get_selected_speech_provider","vaak");
    const ready = vi.fn();
    renderApp(<ManagedAccount onReady={ready} />);
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(false));
    expect(screen.getByRole("button",{name:"Managed Vaak selected"})).toBeDisabled();
    expect(screen.getByText("0")).toBeVisible();
  });
});
