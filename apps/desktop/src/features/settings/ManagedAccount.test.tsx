import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/test/render";
import { createTauriCommandHarness } from "@/test/tauri";
import { ManagedAccount } from "./ManagedAccount";
import { verifyOnboardingProviderTranscription } from "./speech-provider/onboardingProviderVerification";

const { environment } = vi.hoisted(() => ({environment:{cloudBaseUrl:null as string|null}}));
vi.mock("@/config/app-env", () => ({appEnvironment:environment}));

describe("ManagedAccount", () => {
  beforeEach(() => {vi.clearAllMocks();environment.cloudBaseUrl=null;});

  function managedSession(availableMs = 60000, liveEligible = true) {
    environment.cloudBaseUrl = "https://api.example.test";
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("get_selected_speech_provider", "vaak");
    tauri.resolveCommand("cloud_capabilities", { loginEnabled: true, managedEnabled: true });
    tauri.resolveCommand("cloud_account", { id: "a", email: "first@example.com", status: "active" });
    tauri.resolveCommand("cloud_wallet", { availableMs, reservedMs: 0, liveEligible });
    tauri.resolveCommand("cloud_usage", { items: [] });
    return tauri;
  }

  it.each([[999, true], [60000, false]] as const)(
    "blocks both onboarding checks with %i ms and liveEligible=%s",
    async (availableMs, liveEligible) => {
      managedSession(availableMs, liveEligible);
      const ready = vi.fn();
      renderApp(<ManagedAccount onReady={ready} />);
      await screen.findByText("Available credits");
      expect(screen.getByRole("button", { name: "Managed Vaak selected" })).toBeDisabled();
      expect(ready).not.toHaveBeenCalledWith(true);
      await expect(verifyOnboardingProviderTranscription("vaak")).rejects.toThrow();
    },
  );

  it("clears previous credit, usage and readiness when another account cannot load", async () => {
    const tauri = managedSession();
    const ready = vi.fn();
    renderApp(<ManagedAccount onReady={ready} />);
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    tauri.resolveCommand("cloud_account", { id: "b", email: "second@example.com", status: "active" });
    tauri.rejectCommand("cloud_wallet", new Error("Offline"));
    await userEvent.setup().click(screen.getByRole("button", { name: "Refresh balance" }));
    await screen.findByRole("alert");
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText("1")).not.toBeInTheDocument();
    expect(screen.queryByText("Recent usage")).not.toBeInTheDocument();
    expect(screen.queryByText(/first@example.com/)).not.toBeInTheDocument();
  });

  it("offers local sign-out again after a keychain failure or expired session", async () => {
    const tauri = managedSession();
    tauri.rejectCommand("cloud_account", { code: "invalid_session", message: "Expired" });
    tauri.rejectCommand("cloud_logout", { code: "cloud_keychain", message: "Cannot remove credentials" });
    renderApp(<ManagedAccount onReady={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/session expired/i);
    await userEvent.setup().click(screen.getByRole("button", { name: /Sign out/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot remove credentials");
    expect(screen.getByRole("button", { name: /Sign out/ })).toBeEnabled();
  });

  it.each(["cloud_keychain", "cloud_logout"])("handles %s during sign-out", async code => {
    const tauri = managedSession();
    const ready = vi.fn();
    tauri.rejectCommand("cloud_logout", { code, message: "Sign-out failed" });
    renderApp(<ManagedAccount onReady={ready} />);
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(code);
    expect(ready).toHaveBeenLastCalledWith(false);
    if (code === "cloud_keychain") {
      expect(screen.getByRole("button", { name: /Sign out/ })).toBeEnabled();
    } else {
      expect(screen.queryByText(/first@example.com/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Sign out/ })).not.toBeInTheDocument();
    }
  });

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
    expect(screen.getByText("1")).toBeVisible();
    expect(screen.getByText(/\$5 for 500 credits/)).toBeVisible();
    expect(screen.getByText(/1 credit per minute/)).toBeVisible();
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
    await screen.findByText("Available credits");
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("button",{name:"Managed Vaak selected"})).toBeDisabled();
    expect(screen.getByText("0")).toBeVisible();
  });
});

describe("Managed credit checkout", () => {
  const offer = {
    eligible: true, countries: ["US", "GB"], currency: "USD", amountMinor: 500,
    creditMs: 30_000_000, packId: "usd_5_500m", pendingOrderId: null,
  };
  const orderId = "5028f508-f303-41f0-957a-c4dd2d2042b4";

  function setup(paymentsEnabled = true) {
    const tauri = createTauriCommandHarness();
    tauri.resolveCommand("get_selected_speech_provider", "vaak");
    tauri.resolveCommand("cloud_capabilities", { managedEnabled: true, paymentsEnabled });
    tauri.resolveCommand("cloud_account", { id: "a", email: "a@example.test", status: "active" });
    tauri.resolveCommand("cloud_wallet", { availableMs: 0, reservedMs: 0 });
    tauri.resolveCommand("cloud_usage", { items: [] });
    return tauri;
  }

  it("never asks for checkout when payments are disabled", async () => {
    const tauri = setup(false);
    renderApp(<ManagedAccount />);
    expect(await screen.findByText("Available credits")).toBeVisible();
    expect(tauri.calls.some(call => call.command === "cloud_billing")).toBe(false);
  });

  it("does not sell credits to an ineligible account", async () => {
    const tauri = setup();
    tauri.resolveCommand("cloud_billing", { ...offer, eligible: false, countries: [] });
    renderApp(<ManagedAccount />);
    expect(await screen.findByText(/purchases are unavailable/)).toBeVisible();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("requires fresh consent when switching packs and sends only the selected ID", async () => {
    const tauri = setup();
    const user = userEvent.setup();
    tauri.resolveCommand("cloud_billing", ({ action }: { action: { type: string } }) =>
      action.type === "offer" ? { ...offer, packs: [
        offer,
        { ...offer, packId: "usd_10_1100", amountMinor: 1000, creditMs: 66_000_000 },
        { ...offer, packId: "usd_20_2500", amountMinor: 2000, creditMs: 150_000_000 },
      ] } : { orderId, status: "pending" });
    renderApp(<ManagedAccount />);
    const radios = await screen.findAllByRole("radio");
    expect(radios[0]).toBeChecked();
    await user.selectOptions(screen.getByRole("combobox"), "US");
    const consent = screen.getByRole("checkbox");
    const start = screen.getByRole("button", { name: "Open test checkout" });
    await user.click(radios[1]);
    await user.click(consent);
    await user.click(radios[2]);
    expect(start).toBeDisabled();
    expect(consent).not.toBeChecked();
    await user.click(consent);
    await user.click(start);
    expect(await screen.findByText(/Waiting for payment/)).toBeVisible();
    expect(tauri.calls.filter(call => call.command === "cloud_billing")[1].args).toEqual(
      { action: { type: "checkout", key: expect.any(String), packId: "usd_20_2500", country: "US" } },
    );
  });

  it("reuses the checkout key after uncertain responses and waits for confirmed credit", async () => {
    const tauri = setup();
    const user = userEvent.setup();
    const keys: string[] = [];
    let paid = false;
    tauri.resolveCommand("cloud_billing", ({ action }: {action: {type:string; key:string}}) => {
      if (action.type === "offer") return offer;
      if (action.type === "checkout") {
        keys.push(action.key);
        if (keys.length === 1) return Promise.reject(new Error("private-provider-url"));
        return { orderId, status: "pending", opened: true };
      }
      return { orderId, status: paid ? "credited" : "pending" };
    });
    renderApp(<ManagedAccount />);
    const select = await screen.findByRole("combobox", { name: "Billing country" });
    expect(screen.queryByRole("option", { name: "India" })).toBeNull();
    const start = screen.getByRole("button", { name: "Open test checkout" });
    expect(start).toBeDisabled();
    await user.selectOptions(select, "US");
    expect(start).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /I agree to the Terms/ }));
    await user.click(start);
    expect(await screen.findByRole("alert")).not.toHaveTextContent("private-provider-url");
    expect(select).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Retry checkout" }));
    expect(await screen.findByText(/Waiting for payment/)).toBeVisible();
    expect(keys).toEqual([expect.any(String), keys[0]]);
    expect(tauri.calls.filter(call => call.command === "cloud_billing")[1].args).toEqual(
      { action: { type: "checkout", key: keys[0], packId: offer.packId, country: "US" } },
    );
    expect(screen.getByText("0")).toBeVisible();
    tauri.resolveCommand("cloud_wallet", { availableMs: 30_000_000, reservedMs: 0 });
    paid = true;
    await user.click(screen.getByRole("button", { name: "Check status" }));
    expect(await screen.findByText("500")).toBeVisible();
    expect(screen.getByText(/Test credits added/)).toBeVisible();
  });

  it("allows a fresh purchase after an expired order without carrying over consent", async () => {
    const tauri = setup();
    const user = userEvent.setup();
    tauri.resolveCommand("cloud_billing", ({ action }: {action: {type:string}}) =>
      action.type === "offer" ? offer : { orderId, status: "failed" },
    );
    renderApp(<ManagedAccount />);
    await user.selectOptions(await screen.findByRole("combobox"), "US");
    await user.click(screen.getByRole("checkbox", { name: /I agree/ }));
    await user.click(screen.getByRole("button", { name: "Open test checkout" }));
    expect(await screen.findByText(/No credits were added/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Back to credit packs" }));
    expect(await screen.findByRole("combobox")).toHaveValue("");
    expect(screen.getByRole("checkbox", { name: /I agree/ })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Open test checkout" })).toBeDisabled();
  });

  it("reopens only the recovered order after restarting", async () => {
    const tauri = setup();
    const user = userEvent.setup();
    tauri.resolveCommand("cloud_billing", ({ action }: {action: {type:string}}) =>
      action.type === "offer" ? { ...offer, pendingOrderId: orderId } : { orderId, status: "pending" },
    );
    renderApp(<ManagedAccount />);
    await user.click(await screen.findByRole("button", { name: "Reopen checkout" }));
    const actions = tauri.calls.filter(call => call.command === "cloud_billing").map(call => call.args);
    expect(actions).toContainEqual({ action: { type: "resume", orderId } });
    expect(actions).not.toContainEqual({ action: expect.objectContaining({ type: "checkout" }) });
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("recovers pending orders on restart without creating another checkout", async () => {
    const tauri = setup();
    tauri.resolveCommand("cloud_billing", ({ action }: {action: {type:string}}) =>
      action.type === "offer" ? { ...offer, pendingOrderId: orderId } : { orderId, status: "review" },
    );
    renderApp(<ManagedAccount />);
    expect(await screen.findByText(/Payment is under review/)).toBeVisible();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(tauri.calls.filter(call => call.command === "cloud_billing").map(call => call.args))
      .toEqual([{ action: { type: "offer" } }, { action: { type: "order", orderId } }]);
  });
});
