import userEvent from "@testing-library/user-event";
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "@/test/render";

import { OnboardingModeChoice } from "./OnboardingModeChoice";

const { capability, environment } = vi.hoisted(() => ({capability:vi.fn(), environment:{cloudBaseUrl:null as string|null}}));
vi.mock("@/lib/tauri/cloud", () => ({cloudCapabilities:capability}));
vi.mock("@/config/app-env", () => ({appEnvironment:environment}));

describe("OnboardingModeChoice", () => {
  beforeEach(() => {environment.cloudBaseUrl=null;capability.mockReset();});
  it("does not contact Vaak until the user explicitly chooses managed setup", async () => {
    environment.cloudBaseUrl="https://api.vaak.dev";
    capability.mockResolvedValue({managedEnabled:true});
    const choose = vi.fn();
    renderApp(<OnboardingModeChoice error={null} savingMode={null} onSelectMode={choose} />);
    expect(capability).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button",{name:/Continue with Managed Vaak/}));
    await waitFor(() => expect(choose).toHaveBeenCalledWith("managed"));
    expect(capability).toHaveBeenCalledTimes(1);
  });
  it("allows account setup when login is enabled but managed transcription is disabled", async () => {
    environment.cloudBaseUrl = "http://127.0.0.1:18080";
    capability.mockResolvedValue({ loginEnabled: true, managedEnabled: false });
    const choose = vi.fn();
    renderApp(<OnboardingModeChoice error={null} savingMode={null} onSelectMode={choose} />);

    await userEvent.setup().click(screen.getByRole("button", { name: /Continue with Managed Vaak/ }));
    await waitFor(() => expect(choose).toHaveBeenCalledWith("managed"));
  });
  it("uses the compact onboarding shell spacing", () => {
    renderApp(
      <OnboardingModeChoice
        error={null}
        savingMode={null}
        onSelectMode={() => undefined}
      />,
    );

    expect(screen.getByTestId("app-screen-content")).toHaveClass(
      "max-w-[64rem]",
      "gap-6",
      "px-4",
      "py-10",
    );
  });

  it("uses a fit-based mode card grid instead of display-scale breakpoints", () => {
    const { container } = renderApp(
      <OnboardingModeChoice
        error={null}
        savingMode={null}
        onSelectMode={() => undefined}
      />,
    );

    const grid = container.querySelector("section");

    expect(grid).toHaveClass(
      "mx-auto",
      "w-full",
      "max-w-[56rem]",
      "justify-center",
      "grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),23.75rem))]",
    );
    expect(grid).not.toHaveClass("md:grid-cols-3");
    expect(grid).not.toHaveClass("md:grid-cols-2");
    expect(grid).not.toHaveClass("lg:grid-cols-2");
  });

  it("renders the shared onboarding progress header for step one", () => {
    renderApp(
      <OnboardingModeChoice
        error={null}
        savingMode={null}
        onSelectMode={() => undefined}
      />,
    );

    expect(screen.getByText("VAAK SETUP")).toBeInTheDocument();
    expect(screen.getByText("Step 1 of 5")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Choose how to use Vaak" }),
    ).toBeInTheDocument();
  });

});
