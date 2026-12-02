const prefix = "grids.form-attempt:";

/** The place of one form's attempt for one visitor; an anonymous one has a place of its own. */
export const keptAttemptKey = (token: string, visitor: string | null) => `${prefix}${token}:${visitor ?? ""}`;

/** Removes every attempt of this tab but the named one: of other forms, other visitors and links that ended. */
export const dropKeptAttempts = (except?: string) => {
  try {
    const keys = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index));
    for (const key of keys) if (key?.startsWith(prefix) && key !== except) sessionStorage.removeItem(key);
  } catch {
    // a browser that keeps nothing has nothing to drop
  }
};
