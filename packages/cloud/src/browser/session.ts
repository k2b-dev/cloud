import { announceSessionChange } from "@k2b/ssr/nav";
import { apiClient } from "../clients/core";
import { PWA_AUTH_PATH } from "../contracts/pwa-paths";
import { IDLE_SIGN_OUT_STORAGE_KEY, type IdleSignOutRecord } from "./idle-sign-out";

/** Fence and remove application-owned entries in the authenticated user's browser namespace. */
const clearUserStorage = (userId: string): void => {
  const prefix = `cloud:user:${userId}:`;
  localStorage.setItem(`cloud:user-epoch:${userId}`, crypto.randomUUID());
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("cloud:user-storage-invalidated", { detail: { userId } }));
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
  for (const key of keys) if (key?.startsWith(prefix)) localStorage.removeItem(key);
};

/** Revoke this browser's credential even if local storage cleanup fails. The caller keeps a visible retry until both succeed. */
export const signOutBrowserSession = async (userId: string | undefined, errorMessage: string): Promise<void> => {
  await import("./notifications").then(({ browserNotificationClient }) => browserNotificationClient.disable()).catch(() => undefined);
  let cleanupFailed = false;
  try {
    if (userId) {
      clearUserStorage(userId);
      const { logoutSharedTextOffline } = await import("./shared-text-offline");
      await logoutSharedTextOffline(userId);
    }
  } catch {
    cleanupFailed = true;
  }
  // Every tab drops the page requests it started under this session, before and after the sign-out.
  announceSessionChange();
  const response = await apiClient.auth.logout.$post({}, { headers: { "x-cloud-logout-user": userId ?? "none" } });
  announceSessionChange();
  // Close the interval between the first local fence and credential revocation:
  // a tab that authenticated during it must not retain or recreate device data.
  if (response.ok && userId) {
    try {
      clearUserStorage(userId);
      const { logoutSharedTextOffline } = await import("./shared-text-offline");
      await logoutSharedTextOffline(userId);
      cleanupFailed = false;
    } catch {
      cleanupFailed = true;
    }
  }
  if (!response.ok || cleanupFailed) throw new Error(errorMessage);
};

const readIdleSignOut = (): IdleSignOutRecord | null => {
  try {
    const raw = window.sessionStorage.getItem(IDLE_SIGN_OUT_STORAGE_KEY);
    const record: unknown = raw ? JSON.parse(raw) : null;
    if (!record || typeof record !== "object" || !("userId" in record) || !("sid" in record)) return null;
    const { userId, sid } = record;
    return typeof userId === "string" && typeof sid === "string" ? { userId, sid } : null;
  } catch {
    return null;
  }
};

/**
 * On the sign-in page after a shared workstation signed out for lack of input: revokes exactly the session the tab
 * left, once the apps saved their work on `pagehide`, and clears that account's data in this browser. A newer sign-in
 * keeps its session. The record stays until every step succeeded, so `"failed"` can be retried; `"none"` means there
 * was nothing to finish.
 */
export const finishIdleSignOut = async (): Promise<"done" | "failed" | "none"> => {
  const record = readIdleSignOut();
  if (!record) return "none";
  let failed = false;
  // Push first, while the session still authenticates removing its endpoint. Each step runs on its own: a failed
  // unsubscribe must not keep local drafts.
  await import("./notifications").then(({ browserNotificationClient }) => browserNotificationClient.disable()).catch(() => (failed = true));
  const response = await apiClient.auth.logout
    .$post({}, { headers: { "x-cloud-logout-user": record.userId, "x-cloud-logout-session": record.sid } })
    .catch(() => null);
  // 409: a newer sign-in took over this browser and keeps its session. The account the tab left keeps no data here
  // either way, since the newer sign-in may be another person's.
  if (!response || (!response.ok && response.status !== 409)) return "failed";
  const steps = [
    async () => clearUserStorage(record.userId),
    () => import("./shared-text-offline").then(({ logoutSharedTextOffline }) => logoutSharedTextOffline(record.userId)),
  ];
  for (const step of steps) await step().catch(() => (failed = true));
  if (!failed) {
    try {
      window.sessionStorage.removeItem(IDLE_SIGN_OUT_STORAGE_KEY);
    } catch {
      // Nothing is left to finish; a later visit repeats an idempotent sign-out at worst.
    }
  }
  return failed ? "failed" : "done";
};

/** The browser session the last page of this origin showed; every tab reads and writes it. */
export const SESSION_EPOCH_KEY = "cloud:nav-session";

/**
 * Recovery for a session change no request announced (another browser tool, a cookie that expired): every page
 * compares its browser session (none when signed out) with the last one this origin showed and announces a
 * difference. When storage is blocked it cannot tell, so it announces anyway: a dropped early request only costs time.
 */
export const noteBrowserSession = (sid: string | undefined): void => {
  const current = sid ?? "";
  try {
    if (window.localStorage.getItem(SESSION_EPOCH_KEY) === current) return;
    window.localStorage.setItem(SESSION_EPOCH_KEY, current);
  } catch {
    // Unknown: announce.
  }
  announceSessionChange();
};

/** Requests that may sign in, sign out, switch the account or renew the session. Approval polling changes nothing. */
const changesSession = (url: URL, method: string): boolean =>
  method !== "GET" &&
  method !== "HEAD" &&
  url.origin === window.location.origin &&
  (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith(`${PWA_AUTH_PATH}/`)) &&
  !url.pathname.endsWith("/status");

const watchedKey = Symbol.for("cloud:session-requests");

/**
 * Announces a possible session change at the request itself: when an auth request starts, and again when its answer
 * arrived (its cookie is set then), before the page that sent it navigates anywhere. Every tab then drops the page
 * requests it started under the old session. Installed once per window.
 */
export const watchSessionRequests = (): void => {
  const target: typeof globalThis & { [watchedKey]?: true } = globalThis;
  if (target[watchedKey]) return;
  Object.defineProperty(target, watchedKey, { value: true });
  const fetch = window.fetch;
  // Object.assign keeps any extra members the runtime gives fetch.
  window.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
    let session = false;
    try {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
      session = changesSession(url, (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase());
    } catch {
      // An invalid URL fails in fetch below.
    }
    if (session) announceSessionChange();
    const response = fetch(input, init);
    if (session) response.then(announceSessionChange, announceSessionChange);
    return response;
  }, fetch);
};
