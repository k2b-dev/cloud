const isJsonObject = (value: unknown): value is { [key: string]: unknown } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const readErrorMessage = async (response: Pick<Response, "json">, fallback: string): Promise<string> => {
  try {
    const data: unknown = await response.json();
    if (isJsonObject(data) && typeof data.message === "string" && data.message.length > 0) {
      return data.message;
    }
  } catch {
    // Ignore parse errors and use fallback.
  }

  return fallback;
};

/** Gateway answers to a request it never passed on: nothing happened in the app. */
const NEVER_SENT: unknown[] = ["maintenance", "gateway_resource_exhausted"];

/**
 * Whether the app may have done what `response` was asked for although it did not work, or no response came, and whether
 * it said a reason. The app's own answers carry a `message`; the gateway answers without one when it got none from the
 * app (`upstream_timeout`, `upstream_connection_closed`, `app_unavailable`).
 */
export const readFailedChange = async (
  response: { status: number; clone: () => Pick<Response, "json"> } | undefined,
): Promise<{ maybeDone: boolean; answered: boolean }> => {
  if (!response) return { maybeDone: true, answered: false };
  if (response.status < 500) return { maybeDone: false, answered: true };
  const body: { message?: unknown; code?: unknown } | null = await response
    .clone()
    .json()
    .catch(() => null);
  const maybeDone = !NEVER_SENT.includes(body?.code);
  return { maybeDone, answered: !maybeDone || typeof body?.message === "string" };
};
