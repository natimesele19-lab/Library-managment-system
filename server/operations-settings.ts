import { prisma } from "./prisma.js";

export type OperationsSettings = {
  defaultLoanDays: number;
  maxActiveLoans: number;
  gracePeriodDays: number;
  reservationApproval: "manual" | "automatic";
  overdueAlerts: boolean;
  pushNotifications: boolean;
  smsNotifications: boolean;
  emailNotifications: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  ethiopianCalendar: boolean;
  currencyFormat: "ETB" | "BIRR";
  timezone: "Africa/Addis_Ababa" | "UTC";
};

export const DEFAULT_OPERATIONS_SETTINGS: OperationsSettings = {
  defaultLoanDays: 14,
  maxActiveLoans: 3,
  gracePeriodDays: 0,
  reservationApproval: "manual",
  overdueAlerts: true,
  pushNotifications: true,
  smsNotifications: true,
  emailNotifications: false,
  quietHoursStart: "21:00",
  quietHoursEnd: "07:00",
  ethiopianCalendar: true,
  currencyFormat: "ETB",
  timezone: "Africa/Addis_Ababa",
};

export function normalizeOperationsSettings(value: unknown): OperationsSettings {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const numberSetting = (key: "defaultLoanDays" | "maxActiveLoans" | "gracePeriodDays", min: number, max: number) => {
    const candidate = source[key];
    return typeof candidate === "number" && Number.isInteger(candidate) && candidate >= min && candidate <= max
      ? candidate
      : DEFAULT_OPERATIONS_SETTINGS[key];
  };
  const booleanSetting = (key: "overdueAlerts" | "pushNotifications" | "smsNotifications" | "emailNotifications" | "ethiopianCalendar") =>
    typeof source[key] === "boolean" ? source[key] as boolean : DEFAULT_OPERATIONS_SETTINGS[key];
  const timeSetting = (key: "quietHoursStart" | "quietHoursEnd") =>
    typeof source[key] === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(source[key] as string)
      ? source[key] as string
      : DEFAULT_OPERATIONS_SETTINGS[key];
  return {
    defaultLoanDays: numberSetting("defaultLoanDays", 1, 365),
    maxActiveLoans: numberSetting("maxActiveLoans", 1, 100),
    gracePeriodDays: numberSetting("gracePeriodDays", 0, 365),
    reservationApproval: source.reservationApproval === "automatic" ? "automatic" : "manual",
    overdueAlerts: booleanSetting("overdueAlerts"),
    pushNotifications: booleanSetting("pushNotifications"),
    smsNotifications: booleanSetting("smsNotifications"),
    emailNotifications: booleanSetting("emailNotifications"),
    quietHoursStart: timeSetting("quietHoursStart"),
    quietHoursEnd: timeSetting("quietHoursEnd"),
    ethiopianCalendar: booleanSetting("ethiopianCalendar"),
    currencyFormat: source.currencyFormat === "BIRR" ? "BIRR" : "ETB",
    timezone: source.timezone === "UTC" ? "UTC" : "Africa/Addis_Ababa",
  };
}

export async function getOperationsSettings(tenantId: string): Promise<OperationsSettings> {
  const settings = await prisma.librarySetting.findUnique({
    where: { tenantId },
    select: { operationsSettings: true },
  });
  let value: unknown;
  try {
    value = settings?.operationsSettings ? JSON.parse(settings.operationsSettings) as unknown : {};
  } catch {
    value = {};
  }
  return normalizeOperationsSettings(value);
}

export function isWithinQuietHours(settings: OperationsSettings, now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: settings.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find(({ type }) => type === "hour")?.value);
  const minute = Number(parts.find(({ type }) => type === "minute")?.value);
  const current = hour * 60 + minute;
  const toMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const start = toMinutes(settings.quietHoursStart);
  const end = toMinutes(settings.quietHoursEnd);
  return start === end || (start < end ? current >= start && current < end : current >= start || current < end);
}
