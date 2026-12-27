import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { api } from "./api";
import i18n, { applyTextOverrides, getCurrentLanguage, isSupportedLanguage, normalizeLanguage } from "./i18n";

export const PLATFORM_NAME = "Libra";

export type BrandColors = { primary: string; secondary: string };

export const DEFAULT_BRAND_COLORS: BrandColors = { primary: "#315d49", secondary: "#d2a66a" };

export const PLATFORM_PALETTES = [
  { id: "forest", label: "Forest", primary: "#315d49", soft: "#eaf2ee", border: "#c9ded3", darkSoft: "#263d33", darkBorder: "#466458" },
  { id: "ocean", label: "Ocean", primary: "#17647a", soft: "#e5f3f7", border: "#bcdde6", darkSoft: "#203a43", darkBorder: "#3c6673" },
  { id: "amethyst", label: "Amethyst", primary: "#68438a", soft: "#f1eafa", border: "#d8c7e8", darkSoft: "#382c47", darkBorder: "#624d77" },
  { id: "berry", label: "Berry", primary: "#923e62", soft: "#faeaf1", border: "#edc7d7", darkSoft: "#462d38", darkBorder: "#74495c" },
  { id: "coral", label: "Coral", primary: "#a44632", soft: "#fbece7", border: "#edc9be", darkSoft: "#482f29", darkBorder: "#7b5145" },
  { id: "cobalt", label: "Cobalt", primary: "#345b9b", soft: "#e9effa", border: "#c6d4ee", darkSoft: "#2a3549", darkBorder: "#4b6388" },
  { id: "teal", label: "Teal", primary: "#14766f", soft: "#e4f4f1", border: "#b9dfd9", darkSoft: "#233c3a", darkBorder: "#416e69" },
  { id: "emerald", label: "Emerald", primary: "#247047", soft: "#e8f4eb", border: "#c4dfca", darkSoft: "#283d30", darkBorder: "#4b7055" },
  { id: "rose", label: "Rose", primary: "#9c4562", soft: "#faedf1", border: "#eccbd6", darkSoft: "#462f38", darkBorder: "#784e5e" },
  { id: "amber", label: "Amber", primary: "#80540b", soft: "#f8f0df", border: "#e9d5a9", darkSoft: "#403725", darkBorder: "#71603b" },
  { id: "slate", label: "Slate", primary: "#475569", soft: "#edf1f5", border: "#cdd5df", darkSoft: "#303944", darkBorder: "#586575" },
  { id: "indigo", label: "Indigo", primary: "#4b4f9a", soft: "#eeedfa", border: "#cecef0", darkSoft: "#32334c", darkBorder: "#5c5e88" },
  { id: "turquoise", label: "Turquoise", primary: "#08768b", soft: "#e3f3f6", border: "#b8dfe6", darkSoft: "#213c43", darkBorder: "#3e6d77" },
  { id: "olive", label: "Olive", primary: "#5b6825", soft: "#f1f3e5", border: "#d9dfb7", darkSoft: "#383d2a", darkBorder: "#66704a" },
  { id: "charcoal", label: "Charcoal", primary: "#46505a", soft: "#edf0f2", border: "#cfd5da", darkSoft: "#30383f", darkBorder: "#59636b" },
] as const;
export type PlatformPaletteId = typeof PLATFORM_PALETTES[number]["id"];
export type PlatformCustomization = {
  palette: PlatformPaletteId;
  fontScale: "compact" | "normal" | "large";
  defaultPlan: "starter" | "standard" | "plus";
  maxBooks: number;
  maxMembers: number;
  maxStorageMb: number;
};
export const DEFAULT_PLATFORM_CUSTOMIZATION: PlatformCustomization = {
  palette: "forest",
  fontScale: "normal",
  defaultPlan: "standard",
  maxBooks: 1000,
  maxMembers: 500,
  maxStorageMb: 5120,
};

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

function normalizePlatformCustomization(value: unknown): PlatformCustomization {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const palette = PLATFORM_PALETTES.some(({ id }) => id === source.palette)
    ? source.palette as PlatformPaletteId
    : DEFAULT_PLATFORM_CUSTOMIZATION.palette;
  const fontScale = source.fontScale === "compact" || source.fontScale === "large"
    ? source.fontScale
    : "normal";
  const defaultPlan = source.defaultPlan === "starter" || source.defaultPlan === "plus"
    ? source.defaultPlan
    : "standard";
  const readQuota = (key: keyof PlatformCustomization) => {
    const valueAtKey = source[key];
    return typeof valueAtKey === "number" && Number.isSafeInteger(valueAtKey) && valueAtKey > 0
      ? valueAtKey
      : DEFAULT_PLATFORM_CUSTOMIZATION[key] as number;
  };
  return {
    palette,
    fontScale,
    defaultPlan,
    maxBooks: readQuota("maxBooks"),
    maxMembers: readQuota("maxMembers"),
    maxStorageMb: readQuota("maxStorageMb"),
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
  customization: PlatformCustomization;
  setCustomization: Dispatch<SetStateAction<PlatformCustomization>>;
  language: string;
  setLanguage: (language: "en" | "am" | "om") => Promise<void>;
  saveSettings: (settings: LibrarySettings) => Promise<LibrarySettings>;
  savePlatformCustomization: (customization: PlatformCustomization) => Promise<PlatformCustomization>;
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
  const [customization, setCustomizationState] = useState(DEFAULT_PLATFORM_CUSTOMIZATION);
  const customizationRevision = useRef(0);
  const setCustomization = useCallback<Dispatch<SetStateAction<PlatformCustomization>>>((nextCustomization) => {
    customizationRevision.current += 1;
    setCustomizationState((currentCustomization) => normalizePlatformCustomization(
      typeof nextCustomization === "function" ? nextCustomization(currentCustomization) : nextCustomization,
    ));
  }, []);
  const [language, setCurrentLanguage] = useState(getCurrentLanguage());

  useEffect(() => {
    let cancelled = false;
    const revision = settingsRevision.current;
    void api.getStale<unknown>("/public/settings", (response) => {
      if (!cancelled && settingsRevision.current === revision) {
        const loadedSettings = normalizeLibrarySettings(response);
        setSettingsState(loadedSettings);
      }
    }).then((response) => {
      if (!cancelled && settingsRevision.current === revision) {
        const loadedSettings = normalizeLibrarySettings(response);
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
    const customizationStartRevision = customizationRevision.current;
    void api.getStale<unknown>("/public/customization", (response) => {
      if (!cancelled && customizationRevision.current === customizationStartRevision) {
        setCustomizationState(normalizePlatformCustomization(response));
      }
    }).then((response) => {
      if (!cancelled && customizationRevision.current === customizationStartRevision) {
        setCustomizationState(normalizePlatformCustomization(response));
      }
    }).catch((cause: unknown) => {
      if (!cancelled) console.warn("Unable to load platform appearance; using the default palette.", cause);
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
    customization,
    setCustomization,
    language,
    setLanguage: async (nextLanguage) => { await i18n.changeLanguage(nextLanguage); },
    saveSettings: async (nextSettings) => {
      const savedSettings = normalizeLibrarySettings(await api.put<unknown>("/admin/settings", nextSettings));
      setSettings(savedSettings);
      await i18n.changeLanguage(savedSettings.defaultLanguage);
      return savedSettings;
    },
    savePlatformCustomization: async (nextCustomization) => {
      const saved = normalizePlatformCustomization(
        await api.put<unknown>("/platform/customization", nextCustomization),
      );
      setCustomization(saved);
      return saved;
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
