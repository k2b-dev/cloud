type Answer = Pick<Response, "json">;

const readRefusal = async (response: Answer, fallback: string): Promise<{ message: string; code?: unknown }> => {
  try {
    const data = (await response.json()) as unknown;
    if (data && typeof data === "object") {
      const message = "message" in data && typeof data.message === "string" && data.message.length > 0 ? data.message : fallback;
      return { message, code: "code" in data ? data.code : undefined };
    }
  } catch {
    // Proxies and unavailable upstreams may return plain text or HTML.
  }
  return { message: fallback };
};

export const readResponseError = async (response: Answer, fallback: string): Promise<string> =>
  (await readRefusal(response, fallback)).message;

/** The server kept a text because someone else changed it since it was read. */
export class ChangedMeanwhileError extends Error {}

/**
 * What to throw for a refused save of a text. Only the server's code says that someone else changed it: a 409 has other
 * reasons too, and they keep the server's words.
 */
export const readSaveError = async (
  response: Answer,
  code: "TITLE_CONFLICT" | "DESCRIPTION_CONFLICT",
  say: { changed: string; failed: string },
): Promise<Error> => {
  const refusal = await readRefusal(response, say.failed);
  return refusal.code === code ? new ChangedMeanwhileError(say.changed) : new Error(refusal.message);
};

/**
 * What a notice at an unsaved text says about a change by someone else. `from` is the text the change started from, or
 * the one the notice named last; `current` is the text as last read. "named": the notice names `current`, and only then
 * may saving again replace it. "unread": the server refused the save, but the new text is not here yet.
 */
export const changedMeanwhile = (from: string | null, current: string | null, refused: boolean): "named" | "unread" | undefined =>
  current !== from ? "named" : refused ? "unread" : undefined;
