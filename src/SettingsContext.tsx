import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { api } from "./api";
import i18n, { applyTextOverrides, getCurrentLanguage, isSupportedLanguage, normalizeLanguage } from "./i18n";

export const PLATFORM_NAME = "Libra";

export type BrandColors = { primary: string; secondary: string };

export const DEFAULT_BRAND_COLORS: BrandColors = { primary: "#315d49", secondary: "#d2a66a" };

export function contrastingText(color: string): string {
  const channels = color.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (!channels) return "#ffffff";
  const luminance = channels.slice(1).map((channel) => {
    const value = parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  return luminance > 0.26 ? "#17211c" : "#ffffff";
}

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
  landingColors: BrandColors;
  loginColors: BrandColors;
  defaultLanguage: "en" | "am" | "om";
  finePerDay: number;
  englishText: Record<string, string>;
  amharicText: Record<string, string>;
  omText: Record<string, string>;
};

export const DEFAULT_LIBRARY_SETTINGS: LibrarySettings = {
  libraryName: "Yeka D/M/K/Mihret School",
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
  landingColors: DEFAULT_BRAND_COLORS,
  loginColors: DEFAULT_BRAND_COLORS,
  defaultLanguage: "en",
  finePerDay: 5,
  englishText: {},
  amharicText: {},
  omText: {},
};

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function normalizeBrandColors(value: unknown): BrandColors {
  let candidate = value;
  if (typeof candidate === "string") {
    try { candidate = JSON.parse(candidate) as unknown; } catch { candidate = null; }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return DEFAULT_BRAND_COLORS;
  const colors = candidate as Record<string, unknown>;
  const validColor = (color: unknown, fallback: string) =>
    typeof color === "string" && /^#[\da-f]{6}$/i.test(color) ? color.toLowerCase() : fallback;
  return {
    primary: validColor(colors.primary, DEFAULT_BRAND_COLORS.primary),
    secondary: validColor(colors.secondary, DEFAULT_BRAND_COLORS.secondary),
  };
}

export function normalizeLibrarySettings(value: unknown): LibrarySettings {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const readString = (key: keyof LibrarySettings): string => {
    const candidate = source[key];
    return typeof candidate === "string" ? candidate : DEFAULT_LIBRARY_SETTINGS[key] as string;
  };
  const finePerDay = source.finePerDay;

  return {
    libraryName: readString("libraryName"),
    appTitle: readString("appTitle"),
    logoUrl: readString("logoUrl"),
    landingTitle: readString("landingTitle"),
    heroSubtitle: readString("heroSubtitle"),
    aboutTitle: readString("aboutTitle"),
    aboutText: readString("aboutText"),
    featuresTitle: readString("featuresTitle"),
    catalogTitle: readString("catalogTitle"),
    contactTitle: readString("contactTitle"),
    contactPhone: readString("contactPhone"),
    contactEmail: readString("contactEmail"),
    announcement: readString("announcement"),
    footerCopyright: readString("footerCopyright"),
    landingColors: normalizeBrandColors(source.landingColors),
    loginColors: normalizeBrandColors(source.loginColors),
    defaultLanguage: normalizeLanguage(source.defaultLanguage),
    finePerDay: typeof finePerDay === "number" && Number.isFinite(finePerDay)
      ? finePerDay
      : DEFAULT_LIBRARY_SETTINGS.finePerDay,
    englishText: stringMap(source.englishText),
    amharicText: stringMap(source.amharicText),
    omText: stringMap(source.omText),
  };
}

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
  const [settings, setSettingsState] = useState(DEFAULT_LIBRARY_SETTINGS);
  const settingsRevision = useRef(0);
  const setSettings = useCallback<Dispatch<SetStateAction<LibrarySettings>>>((nextSettings) => {
    settingsRevision.current += 1;
    setSettingsState((currentSettings) => normalizeLibrarySettings(
      typeof nextSettings === "function" ? nextSettings(currentSettings) : nextSettings,
    ));
  }, []);
  const [language, setCurrentLanguage] = useState(getCurrentLanguage());

  useEffect(() => {
    let cancelled = false;
    const revision = settingsRevision.current;
    void api.get<unknown>("/public/settings").then((response) => {
      if (!cancelled && settingsRevision.current === revision) {
        const loadedSettings = normalizeLibrarySettings(response);
        settingsRevision.current += 1;
        setSettingsState(loadedSettings);
        const preferredLanguage = localStorage.getItem("library-language");
        const nextLanguage = isSupportedLanguage(preferredLanguage)
          ? normalizeLanguage(preferredLanguage)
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
    const updateLanguage = (nextLanguage: string) => setCurrentLanguage(normalizeLanguage(nextLanguage));
    i18n.on("languageChanged", updateLanguage);
    return () => { i18n.off("languageChanged", updateLanguage); };
  }, []);

  return <SettingsContext.Provider value={{
    settings,
    setSettings,
    language,
    setLanguage: async (nextLanguage) => { await i18n.changeLanguage(nextLanguage); },
    saveSettings: async (nextSettings) => {
      const savedSettings = normalizeLibrarySettings(await api.put<unknown>("/admin/settings", nextSettings));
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
