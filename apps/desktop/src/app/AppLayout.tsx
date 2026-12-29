import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronLeftIcon,
  PanelLeftIcon,
} from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarGroup,
  SidebarGroupContent,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Tabs } from "@/components/ui/tabs";
import {
  getAppShellPreferences,
  isTauriRuntime,
  recordStartupCheckpoint,
  saveAppShellPreferences,
  type AppShellPreferences,
} from "@/lib/tauri";
import appIconUrl from "../../src-tauri/icons/32x32.png?url";
import { AccountProvider, SidebarAccount } from "@/features/account";
import { OpenAccountContext } from "@/features/account/openAccount";
import { recorder, validMeetingRequest, type DetectedCall } from "@/features/meetings/recorder";
import { primarySections, utilitySections, type AppSection } from "./navigation";
import {
  defaultSettingsSection,
  settingsSections,
  type SettingsSectionId,
} from "@/features/settings/settingsNavigation";
import { SettingsNavigationProvider } from "@/features/settings/SettingsNavigationContext";

type AppLayoutProps = {
  meetingActive?: boolean;
  onDetectedCall?: (call: DetectedCall | null) => void;
  notice?: ReactNode;
  children: ReactNode;
};

const COMPACT_VIEWPORT_MAX_WIDTH = 960;
const DEFAULT_APP_SHELL_PREFERENCES: AppShellPreferences = {
  sidebarCollapsed: false,
  voiceCapsuleEnabled: true,
};

export function AppLayout({ notice, children, meetingActive = false, onDetectedCall }: AppLayoutProps) {
  const [activeSection, setActiveSection] = useState<AppSection>("home");
  const [settingsActiveSection, setSettingsActiveSection] =
    useState<SettingsSectionId>(defaultSettingsSection);
  const [previousSectionBeforeSettings, setPreviousSectionBeforeSettings] =
    useState<AppSection>("home");
  const [compactViewport, setCompactViewport] = useState(() =>
    isCompactViewport(),
  );
  const [appShellPreferences, setAppShellPreferences] =
    useState<AppShellPreferences>(DEFAULT_APP_SHELL_PREFERENCES);
  const [sidebarPreferenceOpen, setSidebarPreferenceOpen] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(() => !isCompactViewport());

  useEffect(() => {
    const syncViewport = () => {
      const compact = isCompactViewport();
      setCompactViewport(compact);
      setSidebarOpen(compact ? false : sidebarPreferenceOpen);
    };

    syncViewport();
    window.addEventListener("resize", syncViewport);

    return () => {
      window.removeEventListener("resize", syncViewport);
    };
  }, [sidebarPreferenceOpen]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }

    void recordStartupCheckpoint({
      windowLabel: "main",
      checkpoint: "app_shell_mounted",
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }

    void recordStartupCheckpoint({
      windowLabel: "main",
      checkpoint: "app_shell_preferences_requested",
    }).catch(() => {});
    void getAppShellPreferences()
      .then((preferences) => {
        const loadedPreferences = normalizeAppShellPreferences(preferences);
        const preferredOpen = !loadedPreferences.sidebarCollapsed;
        void recordStartupCheckpoint({
          windowLabel: "main",
          checkpoint: "app_shell_preferences_loaded",
          detail: sidebarCheckpointDetail(loadedPreferences),
        }).catch(() => {});
        setAppShellPreferences(loadedPreferences);
        setSidebarPreferenceOpen(preferredOpen);
        setSidebarOpen(isCompactViewport() ? false : preferredOpen);
      })
      .catch((error: unknown) => {
        void recordStartupCheckpoint({
          windowLabel: "main",
          checkpoint: "app_shell_preferences_failed",
          detail: error instanceof Error ? error.message : "unknown",
        }).catch(() => {});
        console.error("Failed to load app shell preferences", error);
      });
  }, []);

  const handleSidebarOpenChange = useCallback((open: boolean) => {
    setSidebarPreferenceOpen(open);
    setSidebarOpen(compactViewport ? false : open);
    const nextPreferences = {
      ...appShellPreferences,
      sidebarCollapsed: !open,
    };
    setAppShellPreferences(nextPreferences);

    if (!isTauriRuntime()) {
      return;
    }

    void saveAppShellPreferences(nextPreferences).catch(
      (error: unknown) => {
        console.error("Failed to save app shell preferences", error);
      },
    );
  }, [appShellPreferences, compactViewport]);

  const settingsMode = activeSection === "settings";
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [activeSection, settingsActiveSection]);

  const activateAppSection = useCallback((section: AppSection) => {
    if (section === "settings") {
      setPreviousSectionBeforeSettings((currentPreviousSection) =>
        activeSection === "settings" ? currentPreviousSection : activeSection,
      );
      setSettingsActiveSection(defaultSettingsSection);
    }
    setActiveSection(section);
  }, [activeSection]);

  const handleTabsValueChange = useCallback((value: string) => {
    activateAppSection(value as AppSection);
  }, [activateAppSection]);

  const leaveSettings = useCallback(() => {
    setActiveSection(
      previousSectionBeforeSettings === "settings"
        ? "home"
        : previousSectionBeforeSettings,
    );
  }, [previousSectionBeforeSettings]);

  const openAccount = useCallback(() => setActiveSection("account"), []);

  useEffect(() => {
    if (activeSection !== "meetings") onDetectedCall?.(null);
  }, [activeSection, onDetectedCall]);

  useEffect(() => {
    if (!isTauriRuntime() || meetingActive || !onDetectedCall) return;
    let disposed = false;
    // A React remount can lose the current section while recording or saving.
    // Restore the controls without restarting capture. A page reload still requests Stop.
    void recorder.peekStatus().then(status => {
      if (!disposed && status.id && status.phase !== "idle") setActiveSection("meetings");
    }).catch(() => {});
    const listener = listen<DetectedCall>("vaak://meeting-detected", ({ payload }) => {
      if (disposed || !validMeetingRequest(payload)) return;
      onDetectedCall(payload);
      setActiveSection("meetings");
    });
    return () => {
      disposed = true;
      void listener.then(stop => stop()).catch(() => {});
    };
  }, [meetingActive, onDetectedCall]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let navigated = false;
    function route(urls: unknown) {
      if (disposed || !Array.isArray(urls) || urls.length !== 1 || urls[0] !== "vaak://account/credits") return;
      navigated = true;
      openAccount();
    }
    const listener = listen<string[]>("deep-link://new-url", event => route(event.payload));
    void listener.then(async () => {
      const initial = await invoke<string[] | null>("plugin:deep-link|get_current");
      if (!navigated) route(initial);
    }).catch(() => { /* Browser previews and previous app builds lack the plugin. */ });
    return () => {
      disposed = true;
      void listener.then(stop => stop()).catch(() => {});
    };
  }, [openAccount]);

  return (
    <Tabs
      value={meetingActive ? "meetings" : activeSection}
      onValueChange={handleTabsValueChange}
      className="h-full min-h-full"
    >
      <AccountProvider>
        <SidebarProvider
          open={sidebarOpen}
          onOpenChange={handleSidebarOpenChange}
          data-testid="app-shell"
          className="vaak-content-surface h-full min-h-full overflow-hidden text-foreground"
          style={
            {
              "--sidebar-width": "14rem",
              "--sidebar-width-icon": "4rem",
            } as React.CSSProperties
          }
        >
          <Sidebar
            inert={meetingActive}
            data-testid="app-sidebar"
            data-collapsible="icon"
            collapsible="icon"
            className="relative border-sidebar-border"
          >
            <SidebarHeader className="flex-row items-center justify-between px-4 py-5 group-data-[state=collapsed]:flex-col group-data-[state=collapsed]:px-0">
              <div className="flex items-center gap-2.5">
                <img
                  src={appIconUrl}
                  alt=""
                  data-testid="app-sidebar-brand-mark"
                  className="size-8 rounded-lg"
                />
                <span className="text-xl font-semibold tracking-tight group-data-[state=collapsed]:hidden">
                  Vaak
                </span>
              </div>
              {!compactViewport && <SidebarDockToggle />}
            </SidebarHeader>
            <SidebarContent>
              <SidebarGroup className="px-3 py-1" data-testid="app-sidebar-primary">
                <SidebarGroupContent>
                  {settingsMode && (
                    <SidebarMenuButton
                      type="button"
                      tooltip="Back"
                      aria-label="Back"
                      className="mb-4 h-9 text-muted-foreground"
                      onClick={leaveSettings}
                    >
                      <ChevronLeftIcon />
                      <span className="group-data-[state=collapsed]:hidden">Back</span>
                    </SidebarMenuButton>
                  )}
                  <NavigationItems
                    label={settingsMode ? "Settings navigation" : "Primary navigation"}
                    sections={settingsMode ? settingsSections : primarySections}
                    selected={settingsMode ? settingsActiveSection : activeSection}
                    onSelect={(section) => {
                      if (settingsMode) setSettingsActiveSection(section as SettingsSectionId);
                      else activateAppSection(section as AppSection);
                    }}
                  />
                </SidebarGroupContent>
              </SidebarGroup>
            </SidebarContent>
            <SidebarFooter className="gap-3 px-3 pb-4">
              {!settingsMode && (
                <NavigationItems
                  label="App options"
                  sections={utilitySections}
                  selected={activeSection}
                  onSelect={activateAppSection}
                />
              )}
              <SidebarAccount active={activeSection === "account"} onOpen={openAccount} />
            </SidebarFooter>
          </Sidebar>
          <SidebarInset className="min-w-0 overflow-hidden bg-transparent">
            <ScrollArea
              ref={content}
              data-testid="app-content-scroll-region"
              className="flex-1 p-0"
            >
              {notice ? (
                <div
                  data-testid="app-shell-notice"
                  className="mx-auto w-full max-w-[68rem] px-4 pt-4 sm:px-6"
                >
                  {notice}
                </div>
              ) : null}
              <SettingsNavigationProvider
                activeSection={settingsActiveSection}
                setActiveSection={setSettingsActiveSection}
                openSpeechProvider={() => activateAppSection("settings")}
              >
                <OpenAccountContext.Provider value={openAccount}>
                  {children}
                </OpenAccountContext.Provider>
              </SettingsNavigationProvider>
            </ScrollArea>
          </SidebarInset>
        </SidebarProvider>
      </AccountProvider>
    </Tabs>
  );
}

function isCompactViewport() {
  if (typeof window === "undefined") {
    return false;
  }

  return window.innerWidth < COMPACT_VIEWPORT_MAX_WIDTH;
}

function sidebarCheckpointDetail(preferences: AppShellPreferences): string {
  return preferences.sidebarCollapsed
    ? "sidebarCollapsed=true"
    : "sidebarCollapsed=false";
}

function normalizeAppShellPreferences(
  preferences: AppShellPreferences,
): AppShellPreferences {
  return {
    ...DEFAULT_APP_SHELL_PREFERENCES,
    ...preferences,
  };
}

function NavigationItems<T extends string>({
  label, sections, selected, onSelect,
}: {
  label: string;
  sections: readonly { value: T; label: string; icon: typeof PanelLeftIcon }[];
  selected: T;
  onSelect: (section: T) => void;
}) {
  return (
    <SidebarMenu aria-label={label} className="gap-1 group-data-[state=collapsed]:items-center">
      {sections.map(({ value, label: title, icon: Icon }) => (
        <SidebarMenuItem key={value} className={value === "voiceAgent" ? "mt-3 border-t pt-4" : undefined}>
          <SidebarMenuButton
            type="button"
            isActive={selected === value}
            aria-current={selected === value ? "page" : undefined}
            tooltip={title}
            aria-label={title}
            className="h-10 gap-3 rounded-lg px-3 text-[14px] font-medium text-sidebar-foreground/75 data-[active=true]:bg-primary/10 data-[active=true]:text-primary [&_svg]:size-[18px]"
            onClick={() => onSelect(value)}
          >
            <Icon data-testid={`app-sidebar-nav-icon-${value}`} />
            <span className="group-data-[state=collapsed]:hidden">{title}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}

function SidebarDockToggle() {
  const { open, toggleSidebar } = useSidebar();

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Toggle Sidebar"
      aria-expanded={open}
      data-testid="app-sidebar-dock-toggle"
      className="size-7 text-muted-foreground"
      onClick={toggleSidebar}
    >
      <PanelLeftIcon />
    </Button>
  );
}
