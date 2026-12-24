import { i18n } from "@k2b/stdlib";

const connectionMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { unreachable: "No connection to the server. Check your connection and try again." },
    de: { unreachable: "Keine Verbindung zum Server. Prüfe deine Verbindung und versuche es erneut." },
  },
});

/** Without a connection `fetch` rejects with the browser's own English words, and the screens show an error's message. */
const unreachable = (error: unknown): unknown => {
  if (!(error instanceof TypeError) || typeof document === "undefined") return error;
  return new TypeError(connectionMessages.resolve([document.documentElement.lang || "en"]).t.unreachable, { cause: error });
};

const withJsonContentType = (init?: RequestInit): Headers => {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return headers;
};

export const messageFromBody = (body: unknown, fallback: string): string => {
  return body && typeof body === "object" && "message" in body && typeof body.message === "string" ? body.message : fallback;
};

const isJsonResponse = (response: Response): boolean => {
  return (response.headers.get("Content-Type") ?? "").includes("application/json");
};

const readSuccess = async <T>(response: Response): Promise<T> => {
  if (response.status === 204) return undefined as T;

  const text = await response.text();
  if (!text.trim() || !isJsonResponse(response)) return undefined as T;
  return JSON.parse(text) as T;
};

export const jsonFetch = async <T>(
  url: string,
  init?: RequestInit,
  fallback = "Request failed",
  errorFromBody?: (status: number, body: unknown, headers: Headers) => Error,
): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    headers: withJsonContentType(init),
  }).catch((error) => {
    throw unreachable(error);
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw errorFromBody ? errorFromBody(response.status, body, response.headers) : new Error(messageFromBody(body, fallback));
  }
  return readSuccess<T>(response);
};
