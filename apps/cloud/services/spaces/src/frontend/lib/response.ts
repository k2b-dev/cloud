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

const CONFLICTS = ["TITLE_CONFLICT", "DESCRIPTION_CONFLICT", "RECURRENCE_CONFLICT"] as const;
type ConflictCode = (typeof CONFLICTS)[number];

/** The server kept a text or a repetition because someone else changed it since it was read; `code` says which one. */
export class ChangedMeanwhileError extends Error {
  constructor(
    message: string,
    readonly code: ConflictCode,
  ) {
    super(message);
  }
}

const SPENT_KEYS = ["IDEMPOTENCY_CONFLICT", "CREATE_RESULT_GONE"] as const;

/** The server has created something under this request key already: from other input, or it is gone since. */
export class SpentKeyError extends Error {
  constructor(
    message: string,
    readonly code: (typeof SPENT_KEYS)[number],
  ) {
    super(message);
  }
}

/** An earlier try created the entry already, with other fields. This one changed nothing. */
export class AlreadyThereError extends Error {
  constructor(
    message: string,
    readonly item: { title: string; href: string },
  ) {
    super(message);
  }
}

/** What to throw for a refused create. */
export const readCreateError = async (response: Answer, failed: string): Promise<Error> => {
  const refusal = await readRefusal(response, failed);
  // Only an event of a series is created against something that was read.
  if (refusal.code === "RECURRENCE_CONFLICT") return new ChangedMeanwhileError(refusal.message, refusal.code);
  const code = SPENT_KEYS.find((known) => known === refusal.code);
  return code ? new SpentKeyError(refusal.message, code) : new Error(refusal.message);
};

/**
 * What to throw for a refused save of a text or a repetition. Only the server's code says that someone else changed it: a 409 has other
 * reasons too, and they keep the server's words. `say.changed` has the sentence of each one the save sent.
 */
export const readSaveError = async (
  response: Answer,
  say: { changed: Partial<Record<ConflictCode, string>>; failed: string },
): Promise<Error> => {
  const refusal = await readRefusal(response, say.failed);
  const code = CONFLICTS.find((known) => known === refusal.code);
  const changed = code && say.changed[code];
  return changed ? new ChangedMeanwhileError(changed, code) : new Error(refusal.message);
};

/**
 * What a notice at an unsaved text says about a change by someone else. `from` is the text the change started from, or
 * the one the notice named last; `current` is the text as last read. "named": the notice names `current`, and only then
 * may saving again replace it. "unread": the server refused the save, but the new text is not here yet.
 */
export const changedMeanwhile = (from: string | null, current: string | null, refused: boolean): "named" | "unread" | undefined =>
  current !== from ? "named" : refused ? "unread" : undefined;
