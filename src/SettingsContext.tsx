import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { api } from "./api";
import i18n, { applyTextOverrides } from "./i18n";

export const PLATFORM_NAME = "Libra";

export type LibrarySettings = {
  libraryName: string;
  appTitle: string;
  logoUrl: string;
  landingTitle: string;
  heroSubtitle: string;
  aboutTitle: string;
  aboutText: string;
  featuresTitle: string;
  catalogTitle: string;
  contactTitle: string;
  contactPhone: string;
  contactEmail: string;
  announcement: string;
  footerCopyright: string;
  defaultLanguage: "en" | "am" | "om";
  finePerDay: number;
  englishText: Record<string, string>;
  amharicText: Record<string, string>;
  omText: Record<string, string>;
};

const defaultLibrarySettings: LibrarySettings = {
  libraryName: PLATFORM_NAME,
  appTitle: "Library Management",
  logoUrl: "",
  landingTitle: "A brighter way to discover your next favorite book.",
  heroSubtitle: "One welcoming place to explore, borrow, and manage your library.",
  aboutTitle: "A library that moves with you.",
  aboutText: "Bring your collection, readers, and everyday library work together in one thoughtful digital space.",
  featuresTitle: "Everything your library needs.",
  catalogTitle: "Find your next read.",
  contactTitle: "Let’s stay in touch.",
  contactPhone: "",
  contactEmail: "",
  announcement: "",
  footerCopyright: "MADE BY NATNAEL MESELE",
  defaultLanguage: "en",
  finePerDay: 5,
  englishText: {},
  amharicText: {},
  omText: {},
};

type SettingsContextValue = {
  settings: LibrarySettings;
  setSettings: Dispatch<SetStateAction<LibrarySettings>>;
  language: string;
  setLanguage: (language: "en" | "am" | "om") => Promise<void>;
  saveSettings: (settings: LibrarySettings) => Promise<LibrarySettings>;
  changeAdminPassword: (currentPassword: string, newPassword: string) => Promise<void>;
};

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettingsState] = useState(defaultLibrarySettings);
  const settingsRevision = useRef(0);
  const setSettings = useCallback<Dispatch<SetStateAction<LibrarySettings>>>((nextSettings) => {
    settingsRevision.current += 1;
    setSettingsState(nextSettings);
  }, []);
  const [language, setCurrentLanguage] = useState(i18n.language);

  useEffect(() => {
    let cancelled = false;
    const revision = settingsRevision.current;
    void api.get<LibrarySettings>("/public/settings").then((loadedSettings) => {
      if (!cancelled && settingsRevision.current === revision) {
        settingsRevision.current += 1;
        setSettingsState(loadedSettings);
        const preferredLanguage = localStorage.getItem("library-language");
        const nextLanguage = preferredLanguage === "en" || preferredLanguage === "am" || preferredLanguage === "om"
          ? preferredLanguage
          : loadedSettings.defaultLanguage;
        void i18n.changeLanguage(nextLanguage);
      }
    }).catch((cause: unknown) => {
      if (!cancelled) console.warn("Unable to load library branding; using default settings.", cause);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    applyTextOverrides(settings.englishText, settings.amharicText, settings.omText);
  }, [settings]);

  useEffect(() => {
    const updateLanguage = (nextLanguage: string) => setCurrentLanguage(nextLanguage);
    i18n.on("languageChanged", updateLanguage);
    return () => { i18n.off("languageChanged", updateLanguage); };
  }, []);

  return <SettingsContext.Provider value={{
    settings,
    setSettings,
    language,
    setLanguage: async (nextLanguage) => { await i18n.changeLanguage(nextLanguage); },
    saveSettings: async (nextSettings) => {
      const savedSettings = await api.put<LibrarySettings>("/admin/settings", nextSettings);
      setSettings(savedSettings);
      await i18n.changeLanguage(savedSettings.defaultLanguage);
      return savedSettings;
    },
    changeAdminPassword: async (currentPassword, newPassword) => {
      await api.post("/admin/change-password", { currentPassword, newPassword });
    },
  }}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const context = useContext(SettingsContext);
  if (!context) throw new Error("useSettings must be used within a SettingsProvider.");
  return context;
}
