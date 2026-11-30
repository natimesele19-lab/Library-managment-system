import { useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { api, request } from "./api";

type PushKeyResponse = { publicKey: string | null; configured: boolean };
type PushState = NotificationPermission | "unsupported";

function currentPermission(): PushState {
  return typeof Notification === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)
    ? "unsupported"
    : Notification.permission;
}

function decodeVapidKey(value: string): Uint8Array {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}

function isIosDevice(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function PushNotificationControl({ t }: { t: (key: string) => string }) {
  const [permission, setPermission] = useState<PushState>(currentPermission);
  const [configured, setConfigured] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api.get<PushKeyResponse>("/push/vapid-public-key").then(async (result) => {
      if (!active) return;
      setConfigured(result.configured && Boolean(result.publicKey));
      if (typeof Notification !== "undefined" && "serviceWorker" in navigator && "PushManager" in window) {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (active) setSubscribed(Boolean(subscription));
      }
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : t("pushConfigMissing"));
    });
    return () => { active = false; };
  }, [t]);

  async function enable() {
    setBusy(true);
    setError("");
    try {
      if (typeof Notification === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        setPermission("unsupported");
        return;
      }
      const keyResponse = await api.get<PushKeyResponse>("/push/vapid-public-key");
      if (!keyResponse.configured || !keyResponse.publicKey) {
        setConfigured(false);
        setError(t("pushConfigMissing"));
        return;
      }
      const grantedPermission = Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
      setPermission(grantedPermission);
      if (grantedPermission !== "granted") return;
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription() ||
        await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeVapidKey(keyResponse.publicKey),
        });
      await api.post("/push/subscriptions", subscription.toJSON());
      setSubscribed(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pushConfigMissing"));
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setError("");
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        setSubscribed(false);
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await request("/push/subscriptions", {
          method: "DELETE",
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        }, false);
        await subscription.unsubscribe();
      }
      setSubscribed(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pushConfigMissing"));
    } finally {
      setBusy(false);
    }
  }

  const permissionLabel = permission === "granted" ? "pushGranted"
    : permission === "denied" ? "pushDenied"
      : permission === "default" ? "pushDefault" : "pushUnsupported";
  const iosInstallNote = isIosDevice() &&
    !(navigator as Navigator & { standalone?: boolean }).standalone &&
    !window.matchMedia("(display-mode: standalone)").matches;

  return <section className="panel push-notification-control" aria-label={t("pushNotifications")}>
    <div>
      <strong>{t("pushNotifications")}</strong>
      <div className="push-notification-status" aria-live="polite">
        {t("pushPermissionStatus").replace("{{state}}", t(permissionLabel))}
        {subscribed ? ` · ${t("pushEnabled")}` : ""}
      </div>
      {iosInstallNote && <p className="push-notification-note">{t("pushIosPwaNote")}</p>}
      {!configured && !subscribed && <p className="push-notification-note">{t("pushConfigMissing")}</p>}
      {error && <p className="push-notification-error" role="alert">{error}</p>}
    </div>
    <button type="button" className="button" disabled={busy || (!subscribed && (!configured || permission === "denied" || permission === "unsupported"))}
      onClick={() => void (subscribed ? disable() : enable())}>
      {subscribed ? <BellOff size={14} /> : <Bell size={14} />}
      {subscribed ? t("disablePushNotifications") : t("enablePushNotifications")}
    </button>
  </section>;
}
