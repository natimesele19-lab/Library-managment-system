import { randomInt } from "node:crypto";

export type SmsLanguage = "en" | "am" | "om";

const TEMPORARY_PASSWORD_GROUPS = [
  "ABCDEFGHJKLMNPQRSTUVWXYZ",
  "abcdefghjkmnpqrstuvwxyz",
  "23456789",
];

export function generateTemporaryPassword(): string {
  const characters = TEMPORARY_PASSWORD_GROUPS.join("");
  const password = [
    ...TEMPORARY_PASSWORD_GROUPS.map((group) => group[randomInt(group.length)]),
    ...Array.from({ length: 5 }, () => characters[randomInt(characters.length)]),
  ];
  for (let index = password.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [password[index], password[swapIndex]] = [password[swapIndex], password[index]];
  }
  return password.join("");
}

export function normalizeEthiopianPhone(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const phone = value.trim().replace(/[\s()-]/g, "");
  const localMatch = phone.match(/^0([79]\d{8})$/);
  if (localMatch) return `251${localMatch[1]}`;
  const internationalMatch = phone.match(/^\+?251([79]\d{8})$/);
  return internationalMatch ? `251${internationalMatch[1]}` : null;
}

export function ethiopianPhoneLookupVariants(normalizedPhone: string): string[] {
  const local = `0${normalizedPhone.slice(3)}`;
  return [local, normalizedPhone, `+${normalizedPhone}`];
}

export function smsLanguage(value: unknown): SmsLanguage {
  return value === "am" || value === "om" ? value : "en";
}

function providerErrorMessage(result: unknown): string | undefined {
  if (typeof result === "string" && result.trim()) return result.trim();
  if (!result || typeof result !== "object") return undefined;
  for (const key of ["message", "error", "detail", "description"]) {
    const value = (result as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (value && typeof value === "object" && "message" in value) {
      const nestedMessage = value.message;
      if (typeof nestedMessage === "string" && nestedMessage.trim()) return nestedMessage.trim();
    }
  }
  return undefined;
}

function isProviderSuccess(result: unknown): boolean {
  const isAcceptedMessage = (value: unknown) =>
    typeof value === "string" && ["accepted for delivery", "accepted", "sent", "success"]
      .includes(value.trim().toLowerCase().replace(/[.!]+$/, ""));
  if (typeof result === "string") return isAcceptedMessage(result);
  if (!result || typeof result !== "object") return false;
  const response = result as Record<string, unknown>;
  return response.success === true || isAcceptedMessage(response.status) || isAcceptedMessage(response.message);
}

function safeProviderError(value: string, apiKey: string, message: string, phone: string): string {
  let safeMessage = value;
  const secrets = [
    apiKey,
    message,
    phone,
    `+${phone}`,
    `0${phone.slice(3)}`,
    ...message.split(/[^A-Za-z0-9_-]+/).filter((part) =>
      part.length === 12 ||
      /^\d{6}$/.test(part) ||
      (part.length === 8 && /[A-Z]/.test(part) && /[a-z]/.test(part) && /\d/.test(part))),
  ].filter(Boolean);
  for (const secret of secrets) safeMessage = safeMessage.split(secret).join("[REDACTED]");
  safeMessage = safeMessage.replace(/\b(api[\s_-]*key|password|token|secret)\b(\s*[:=]\s*)[^\s,;]+/gi, "$1$2[REDACTED]");
  return safeMessage.slice(0, 300);
}

export async function sendSms(phone: string, message: string): Promise<boolean> {
  const apiKey = process.env.SMS_ETHIOPIA_API_KEY?.trim();
  const apiUrl = process.env.SMS_ETHIOPIA_API_URL?.trim() || "https://smsethiopia.com/api/sms/send";
  if (!apiKey) {
    console.warn("SMS delivery is disabled: configure SMS_ETHIOPIA_API_KEY.");
    return false;
  }

  const normalizedPhone = normalizeEthiopianPhone(phone);
  if (!normalizedPhone) {
    console.warn("SMS delivery skipped because the destination is not a valid Ethiopian mobile number.");
    return false;
  }

  try {
    const response = await fetch(apiUrl, {
      method: "POST",
      headers: {
        KEY: apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      // SMS Ethiopia associates approved sender IDs with the API key and does not accept one in the send payload.
      body: JSON.stringify({ msisdn: normalizedPhone, text: message }),
      signal: AbortSignal.timeout(10000),
    });
    const responseText = await response.text();
    let result: unknown;
    try {
      result = JSON.parse(responseText);
    } catch {
      result = responseText.trim() || null;
    }
    const providerMessage = providerErrorMessage(result) || (!response.ok ? responseText.trim() : undefined);
    if (!response.ok) {
      console.error("SMS Ethiopia delivery failed.", {
        statusCode: response.status,
        ...(providerMessage ? { providerError: safeProviderError(providerMessage, apiKey, message, normalizedPhone) } : {}),
      });
      return false;
    }
    if (!isProviderSuccess(result)) {
      console.error("SMS Ethiopia rejected the delivery request.", {
        statusCode: response.status,
        ...(providerMessage ? { providerError: safeProviderError(providerMessage, apiKey, message, normalizedPhone) } : {}),
      });
      return false;
    }
    return true;
  } catch {
    console.error("SMS Ethiopia delivery failed due to a network or timeout error.");
    return false;
  }
}

export function temporaryPasswordMessage(password: string, language: SmsLanguage): string {
  const messages: Record<SmsLanguage, string> = {
    en: `Your Libra account temporary password is ${password}. Sign in and change it immediately.`,
    am: `የLibra መለያዎ ጊዜያዊ የይለፍ ቃል ${password} ነው። ይግቡና ወዲያውኑ ይቀይሩት።`,
    om: `Jecha icciitii yeroo herrega Libra keessanii ${password} dha. Seenaatii battalumatti jijjiiraa.`,
  };
  return messages[language];
}

export function passwordResetMessage(code: string, language: SmsLanguage): string {
  const messages: Record<SmsLanguage, string> = {
    en: `Your Libra password reset code is ${code}. It expires in 10 minutes.`,
    am: `የLibra የይለፍ ቃል ለመቀየር ኮድዎ ${code} ነው። በ10 ደቂቃ ውስጥ ጊዜው ያበቃል።`,
    om: `Koodiin jecha icciitii Libra deebisanii qindeessuu ${code} dha. Daqiiqaa 10 keessatti ni xumurama.`,
  };
  return messages[language];
}
