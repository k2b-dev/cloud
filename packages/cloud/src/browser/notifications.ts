import { notifications as nativeNotifications } from "@k2b/stdlib/browser";
import { apiClient } from "../clients/core";
import type { BrowserPushSubscription, NotificationQuietState } from "../contracts";
import { notificationGroupTag } from "../contracts/notification-group";
import { withNotificationTimeout } from "./notification-timeout";

const SERVICE_WORKER_PATH = "/service-worker.js";
const SERVICE_WORKER_SCOPE = "/";
const STATE_CHECK_TIMEOUT_MS = 5_000;

export type BrowserNotificationState = {
  supported: boolean;
  permission: NotificationPermission;
  enabled: boolean;
  reason?: string;
  /** On iPhone and iPad outside the Home Screen app: notifications start working once Cloud is added to the Home Screen. */
  homeScreenRequired?: true;
};

const isIos = (): boolean =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const isStandalone = (): boolean =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

const support = (): { supported: boolean; reason?: string; homeScreenRequired?: true } => {
  // Safari on iPhone and iPad offers push only to the Home Screen app, so it lacks the APIs checked below.
  if (typeof window !== "undefined" && isIos() && !isStandalone()) {
    return {
      supported: false,
      reason: "On iPhone and iPad, add Cloud to your Home Screen before enabling browser notifications.",
      homeScreenRequired: true,
    };
  }
  if (
    typeof window === "undefined" ||
    !window.isSecureContext ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !nativeNotifications.isSupported()
  ) {
    return { supported: false, reason: "Browser notifications are not supported in this browser." };
  }
  return { supported: true };
};

const ensureServiceWorker = (): Promise<ServiceWorkerRegistration> =>
  navigator.serviceWorker.register(SERVICE_WORKER_PATH, { scope: SERVICE_WORKER_SCOPE });

const subscriptionPayload = (subscription: PushSubscription): BrowserPushSubscription => {
  const serialized = subscription.toJSON();
  const p256dh = serialized.keys?.p256dh;
  const auth = serialized.keys?.auth;
  if (!serialized.endpoint || !p256dh || !auth) {
    throw new Error("The browser returned an incomplete push subscription.");
  }
  return {
    endpoint: serialized.endpoint,
    expirationTime: subscription.expirationTime,
    keys: { p256dh, auth },
  };
};

const responseError = async (response: Pick<Response, "json">, fallback: string): Promise<Error> => {
  try {
    const payload = (await response.json()) as { message?: unknown };
    if (typeof payload.message === "string" && payload.message.trim()) return new Error(payload.message);
  } catch {
    // The endpoint may return an empty or non-JSON infrastructure error.
  }
  return new Error(fallback);
};

const registerEndpoint = async (subscription: PushSubscription): Promise<void> => {
  const response = await apiClient.me.notifications.browser.endpoints.$post({
    json: {
      subscription: subscriptionPayload(subscription),
      label: navigator.platform ? `Browser on ${navigator.platform}` : "This browser",
    },
  });
  if (!response.ok) throw await responseError(response, "Failed to register this browser for notifications.");
};

const decodeApplicationServerKey = (value: string): Uint8Array<ArrayBuffer> => {
  const padded = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = window.atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

const pushSubscriptionError = (cause: unknown): Error => {
  const name = cause instanceof DOMException ? cause.name : "";
  const message = cause instanceof Error ? cause.message.toLowerCase() : "";
  if (name === "NotAllowedError" || message.includes("permission") || message.includes("incognito")) {
    return new Error("This browser refused push registration. Check its notification permissions or private browsing mode.");
  }
  if (name === "AbortError") return new Error("Push registration was interrupted. Try again.");
  return new Error("This browser could not create a push subscription.");
};

const currentState = async (registration?: ServiceWorkerRegistration): Promise<BrowserNotificationState> => {
  const capability = support();
  if (!capability.supported) {
    return {
      supported: false,
      permission: "denied",
      enabled: false,
      reason: capability.reason,
      ...(capability.homeScreenRequired ? { homeScreenRequired: true } : {}),
    };
  }
  // Without permission nothing is enabled, so every page of a person who never allowed notifications skips the push
  // service. Linux WebKit builds lose the page on that call (#5626).
  const permission = Notification.permission;
  if (permission !== "granted") return { supported: true, permission, enabled: false };
  return withNotificationTimeout(
    (async () => {
      const activeRegistration = registration ?? (await navigator.serviceWorker.getRegistration(SERVICE_WORKER_SCOPE));
      const subscription = await activeRegistration?.pushManager.getSubscription();
      return { supported: true, permission, enabled: !!subscription };
    })(),
    STATE_CHECK_TIMEOUT_MS,
    "Browser notification status check timed out.",
  );
};

export const browserNotificationClient = {
  state: currentState,

  /**
   * Whether do not disturb or quiet hours hold back the signed-in person's browser notifications right now, for
   * every app. For display only; Cloud applies quiet time when it delivers. Reload it once `until` has passed.
   */
  quietState: async (): Promise<NotificationQuietState> => {
    const response = await apiClient.me.notifications.quiet.$get();
    if (!response.ok) throw await responseError(response, "Failed to load the notification quiet state.");
    return (await response.json()).state;
  },

  /** End do not disturb now, for every app. Quiet hours keep their schedule. Returns the quiet state afterwards. */
  endDoNotDisturb: async (): Promise<NotificationQuietState> => {
    const response = await apiClient.me.notifications.quiet.$patch({ json: { doNotDisturbUntil: null } });
    if (!response.ok) throw await responseError(response, "Failed to end do not disturb.");
    return (await response.json()).state;
  },

  /** Close this application's group on this device without opting into notifications. */
  closeGroup: async (appId: string, group: string): Promise<void> => {
    const tag = notificationGroupTag(appId, group);
    if (!tag || typeof navigator === "undefined" || !navigator.serviceWorker?.getRegistration) return;
    try {
      const registration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_SCOPE);
      if (!registration?.getNotifications || new URL(registration.scope).pathname !== SERVICE_WORKER_SCOPE) return;
      const notifications = await registration.getNotifications({ tag });
      for (const notification of notifications) notification.close();
    } catch {
      // Existing registrations and native notifications may become unavailable.
    }
  },

  /** Set or clear this device's app badge where the browser supports it. */
  setBadge: async (count: number): Promise<void> => {
    if (typeof navigator === "undefined" || !Number.isSafeInteger(count) || count < 0) return;
    try {
      if (count === 0) await navigator.clearAppBadge?.();
      else await navigator.setAppBadge?.(count);
    } catch {
      // Badging is optional and can be refused by the browser.
    }
  },

  /** Register the worker and rebind an existing subscription to the signed-in user. Never prompts. */
  refreshExisting: async (): Promise<BrowserNotificationState> => {
    const capability = support();
    if (!capability.supported) return currentState();
    const registration = await ensureServiceWorker();
    if (Notification.permission !== "granted") return currentState(registration);
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) await registerEndpoint(subscription);
    return currentState(registration);
  },

  /** Must only be called from an explicit user action because it may show a permission prompt. */
  enable: async (): Promise<BrowserNotificationState> => {
    const capability = support();
    if (!capability.supported) return currentState();
    if (Notification.permission !== "granted" && !(await nativeNotifications.requestPermission())) return currentState();

    const registration = await ensureServiceWorker();
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      const configResponse = await apiClient.me.notifications.browser.configuration.$get();
      if (!configResponse.ok) {
        throw await responseError(configResponse, "Failed to load browser notification configuration.");
      }
      const config = await configResponse.json();
      try {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeApplicationServerKey(config.publicKey),
        });
      } catch (cause) {
        throw pushSubscriptionError(cause);
      }
    }
    await registerEndpoint(subscription);
    return currentState(registration);
  },

  disable: async (): Promise<BrowserNotificationState> => {
    const capability = support();
    if (!capability.supported) return currentState();
    const registration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_SCOPE);
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      let endpointError: Error | null = null;
      try {
        const response = await apiClient.me.notifications.browser.endpoints.$delete({
          json: { subscription: subscriptionPayload(subscription) },
        });
        if (!response.ok) endpointError = await responseError(response, "Failed to disable browser notifications.");
      } catch (cause) {
        endpointError = cause instanceof Error ? cause : new Error("Failed to disable browser notifications.");
      }
      await subscription.unsubscribe();
      if (endpointError) throw endpointError;
    }
    return currentState(registration);
  },
} as const;
