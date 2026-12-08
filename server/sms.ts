export type SmsLanguage = "en" | "am" | "om";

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

export async function sendSms(phone: string, message: string): Promise<boolean> {
  const apiKey = process.env.SMS_ETHIOPIA_API_KEY?.trim();
  const senderId = process.env.SMS_ETHIOPIA_SENDER_ID?.trim();
  const apiUrl = process.env.SMS_ETHIOPIA_API_URL?.trim();
  if (!apiKey || !senderId || !apiUrl) {
    console.warn("SMS delivery is disabled: configure SMS_ETHIOPIA_API_KEY, SMS_ETHIOPIA_SENDER_ID, and SMS_ETHIOPIA_API_URL.");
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
    if (!response.ok) {
      console.error("SMS Ethiopia delivery failed.", { statusCode: response.status });
      return false;
    }
    const result: unknown = await response.json().catch(() => null);
    if (!result || typeof result !== "object" || !("status" in result) || result.status !== "success") {
      console.error("SMS Ethiopia rejected the delivery request.");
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
