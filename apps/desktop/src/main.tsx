import React from "react";
import ReactDOM from "react-dom/client";
import App from "./app/App";
import { RendererErrorBoundary } from "./app/RendererErrorBoundary";
import { installRendererStabilityHooks } from "./app/stability";
import "./config/app-env";
import { MeetingCapsule } from "./features/meetings/MeetingCapsule";

const windowLabel =
  new URLSearchParams(globalThis.location.search).get("window") ===
  "voice-capsule"
    ? "voice-capsule"
    : "main";

installRendererStabilityHooks(windowLabel);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RendererErrorBoundary windowLabel={windowLabel}>
      {windowLabel === "voice-capsule" ? <MeetingCapsule /> : <App />}
    </RendererErrorBoundary>
  </React.StrictMode>,
);
