import { i18n } from "@k2b/stdlib";
import type { Hono } from "hono";
import { hc } from "hono/client";
import { beginAppAction } from "../browser/app-actions";
import { insideMobileApp, renewAppSession } from "../browser/app-session";

export type CreateApiClientConfig = {
  baseUrl?: string;
};

// ==========================
// API Client
// ==========================

/**
 * A request from a page of the mobile app that answers `401` met an ended app session. The client renews it and sends
 * the request once more, so the action is not lost. A `401` means the server applied nothing: the auth middleware
 * answers it before any handler runs, and a route that answers `401` itself must do so before it changes anything.
 */
const fetchInMobileApp = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const finish = ["GET", "HEAD", "OPTIONS"].includes(method) ? () => {} : beginAppAction();
  try {
    const response = await fetch(input, init);
    if (response.status !== 401 || init?.body instanceof ReadableStream) return response;
    // Also after a renewal that found the session current: another renewal on this page may have replaced the session
    // after this request left with the old one.
    if (!(await renewAppSession()).ok) return response;
    return await fetch(input, init);
  } finally {
    finish();
  }
};

/** What a view says when the connection to the server is lost; a view can keep the room of these words. */
export const connectionMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { unreachable: "No connection to the server. Check your connection and try again." },
    de: { unreachable: "Keine Verbindung zum Server. Prüfe deine Verbindung und versuche es erneut." },
  },
});

/**
 * Without a connection, `fetch` rejects with the browser's own English words, such as "Failed to fetch", and views show
 * an error's message as it is. The same `TypeError` says it in the page's language instead and keeps the browser's
 * words as its `cause`.
 */
const wordLostConnection = (error: unknown): void => {
  if (!(error instanceof TypeError) || typeof document === "undefined") return;
  error.cause ??= error.message;
  error.message = connectionMessages.resolve([document.documentElement.lang || "en"]).t.unreachable;
};

// The client hands back fetch's own promise, so its answers arrive exactly as without the app session and the words.
const fetchWithAppSession = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
  const sent = insideMobileApp() ? fetchInMobileApp(input, init) : fetch(input, init);
  Promise.resolve(sent).catch(wordLostConnection);
  return sent;
};

/**
 * Creates a typed Hono API client. On a page of the mobile app, it renews an expired app session and repeats the
 * request once.
 */
export const createApiClient = <TApi extends Hono<any, any, any>>(config: CreateApiClientConfig = {}) =>
  hc<TApi>(config.baseUrl ?? "/api", { fetch: fetchWithAppSession });

/**
 * Untyped fallback API client for core-only browser code.
 */
export const apiClient: any = hc("/api", { fetch: fetchWithAppSession });

// ==========================
// Clipboard
// ==========================

/**
 * Copies text to the clipboard.
 * Fails silently with console error if clipboard API is unavailable.
 */
export const copyToClipboard = async (text: string): Promise<void> => {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    console.error("Failed to copy:", err);
  }
};

/**
 * Checks if a value is an image URL served by the API.
 * Used to determine if an image field contains an existing server URL or new base64 data.
 */
export const isImageUrl = (value: string | null | undefined): boolean => typeof value === "string" && value.includes("/avatar");

export const api = {
  create: createApiClient,
} as const;

export const clipboard = {
  copy: copyToClipboard,
} as const;

export const url = {
  isImage: isImageUrl,
} as const;
