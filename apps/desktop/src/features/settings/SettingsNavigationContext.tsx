import {
  createContext,
  useContext,
  type ReactNode,
} from "react";

import {
  defaultSettingsSection,
  type SettingsSectionId,
} from "./settingsNavigation";

type SettingsNavigationContextValue = {
  activeSection: SettingsSectionId;
  openSpeechProvider?: () => void;
  openMcpCatalog?: () => void;
  setActiveSection: (section: SettingsSectionId) => void;
};

const SettingsNavigationContext =
  createContext<SettingsNavigationContextValue | null>(null);

type SettingsNavigationProviderProps = SettingsNavigationContextValue & {
  children: ReactNode;
};

export function SettingsNavigationProvider({
  activeSection,
  children,
  openMcpCatalog,
  openSpeechProvider,
  setActiveSection,
}: SettingsNavigationProviderProps) {
  return (
    <SettingsNavigationContext.Provider
      value={{ activeSection, setActiveSection, openSpeechProvider, openMcpCatalog }}
    >
      {children}
    </SettingsNavigationContext.Provider>
  );
}

export function useSettingsNavigation() {
  return (
    useContext(SettingsNavigationContext) ?? {
      activeSection: defaultSettingsSection,
      setActiveSection: () => {},
    }
  );
}
