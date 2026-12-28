export const readApiError = async (response: Pick<Response, "json">, fallback: string): Promise<string> => {
  try {
    const body = await response.json();
    if (body && typeof body === "object" && "message" in body && typeof body.message === "string") return body.message;
  } catch {
    // Preserve the operation-specific fallback for non-JSON failures.
  }
  return fallback;
};

/** Gateway answers to a request it never passed on: nothing happened in Mail. */
export const NEVER_SENT: unknown[] = ["maintenance", "gateway_resource_exhausted"];

/**
 * Whether nobody knows if Mail did what `response` was asked for. Mail's own answers carry a `message`; the gateway
 * answers without one when it got none from Mail (`upstream_timeout`, `upstream_connection_closed`, `app_unavailable`),
 * and by then Mail may have done it.
 */
export const isUnanswered = async (response: { status: number; clone: () => Pick<Response, "json"> }): Promise<boolean> => {
  if (response.status < 500) return false;
  const body: { message?: unknown; code?: unknown } | null = await response
    .clone()
    .json()
    .catch(() => null);
  return typeof body?.message !== "string" && !NEVER_SENT.includes(body?.code);
};

/** A failed Mail API call that keeps the server's stable error code for callers that react to it. */
export class MailApiError extends Error {
  readonly code: string | null;
  readonly draftId: string | null;

  constructor(message: string, code: string | null, draftId: string | null = null) {
    super(message);
    this.name = "MailApiError";
    this.code = code;
    this.draftId = draftId;
  }
}

export const readApiFailure = async (response: Pick<Response, "json">, fallback: string): Promise<MailApiError> => {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object") {
      const message = "message" in body && typeof body.message === "string" ? body.message : fallback;
      const code = "code" in body && typeof body.code === "string" ? body.code : null;
      const draftId = "draftId" in body && typeof body.draftId === "string" ? body.draftId : null;
      return new MailApiError(message, code, draftId);
    }
  } catch {
    // Preserve the operation-specific fallback for non-JSON failures.
  }
  return new MailApiError(fallback, null);
};

/** Synchronization or another provider operation holds the account; the same request can simply be retried. */
export const isProviderBusy = (error: unknown): boolean => error instanceof MailApiError && error.code === "PROVIDER_BUSY";

/** How long a read after a lost answer may take, while the person waits for it and can do nothing else. */
export const LOST_ANSWER_READ_MS = 30_000;

/**
 * Ends the wait for `read` when `signal` does. WebKit can leave an aborted `fetch` neither answered nor failed, so the
 * time limit of a read has to end the wait itself.
 */
export const endedBy = <T>(signal: AbortSignal, read: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const end = () => reject(signal.reason);
    signal.addEventListener("abort", end, { once: true });
    if (signal.aborted) end();
    void read.then(resolve, reject).finally(() => signal.removeEventListener("abort", end));
  });
