import { useState, type CSSProperties } from "react";

import { PermissionCallout } from "@/components/app";
import { TabsContent } from "@/components/ui/tabs";
import { AppLayout } from "./AppLayout";
import { AppProviders } from "./AppProviders";
import { isTauriRuntime } from "../lib/tauri";
import { AccountPanel } from "../features/account";
import { AnalyticsPanel } from "../features/analytics";
import { CommandModePanel } from "../features/command-mode";
import { HomePanel } from "../features/home";
import { InfoPanel } from "../features/info";
import { McpPanel } from "../features/mcp";
import { MeetingRecorder } from "../features/meetings/MeetingRecorder";
import type { DetectedCall } from "../features/meetings/recorder";
import { OnboardingGate } from "../features/onboarding";
import { SettingsPanel } from "../features/settings";
import "../styles/globals.css";

function App() {
  const tauriAvailable = isTauriRuntime();
  const [meetingActive, setMeetingActive] = useState(false);
  const [detectedCall, setDetectedCall] = useState<DetectedCall | null>(null);

  return (
    <div
      className="flex h-screen min-h-0 flex-col overflow-hidden bg-background text-foreground"
      style={
        {
          "--vaak-titlebar-height": "0px",
        } as CSSProperties
      }
    >
      <div className="min-h-0 flex-1">
        <AppProviders>
          <OnboardingGate>
            <AppLayout
              meetingActive={meetingActive}
              onDetectedCall={setDetectedCall}
              notice={
                !tauriAvailable ? (
                  <PermissionCallout>
                    Browser preview mode. Native focus and text insertion
                    require `npm run tauri dev`.
                  </PermissionCallout>
                ) : null
              }
            >
              <TabsContent value="home" className="flex flex-col">
                <HomePanel />
              </TabsContent>

              <TabsContent value="meetings" className="flex flex-col">
                <MeetingRecorder onActiveChange={setMeetingActive} detectedCall={detectedCall} />
              </TabsContent>

              <TabsContent value="voiceAgent" className="flex flex-col">
                <CommandModePanel />
              </TabsContent>

              <TabsContent value="mcps" className="flex flex-col gap-4">
                <McpPanel />
              </TabsContent>

              <TabsContent value="settings" className="flex flex-col gap-4">
                <SettingsPanel />
              </TabsContent>

              <TabsContent value="analytics" className="flex flex-col gap-4">
                <AnalyticsPanel />
              </TabsContent>

              <TabsContent value="info" className="flex flex-col gap-4">
                <InfoPanel />
              </TabsContent>

              <TabsContent value="account" className="flex flex-col gap-4">
                <AccountPanel />
              </TabsContent>
            </AppLayout>
          </OnboardingGate>
        </AppProviders>
      </div>
    </div>
  );
}

export default App;
