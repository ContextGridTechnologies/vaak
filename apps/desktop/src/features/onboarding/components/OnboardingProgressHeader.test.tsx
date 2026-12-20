import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderApp } from "@/test/render";

import { OnboardingProgressHeader } from "./OnboardingProgressHeader";

describe("OnboardingProgressHeader", () => {
  it("shows the steps in the actual order for each setup path", () => {
    const view = renderApp(<OnboardingProgressHeader step={2} totalSteps={5} title="Setup" managed />);
    const steps = () => screen.getAllByRole("listitem").map(item => item.textContent);
    expect(steps()).toEqual(["Setup type", "Account", "Microphone", "Shortcut", "Finish"]);
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("aria-current", "step");
    view.rerender(<OnboardingProgressHeader step={2} totalSteps={5} title="Setup" managed={false} />);
    expect(steps()).toEqual(["Setup type", "Microphone", "Provider", "Shortcut", "Finish"]);
  });

  it("renders the shared setup heading, step label, and progress segments", () => {
    renderApp(
      <OnboardingProgressHeader
        step={1}
        totalSteps={5}
        title="Choose how to use Vaak"
        description="Set up desktop dictation without changing how you work."
      />,
    );

    const progress = screen.getByRole("progressbar", { name: "Setup progress" });
    expect(progress).toHaveAttribute("aria-valuenow", "1");
    expect(progress).toHaveAttribute("aria-valuemax", "5");
    expect(screen.getByText("Step 1 of 5")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Choose how to use Vaak" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Set up desktop dictation without changing how you work."),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("onboarding-progress-segment")).toHaveLength(5);
  });
});
