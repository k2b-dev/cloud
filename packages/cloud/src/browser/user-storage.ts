/** Where an account's app-owned entries in this browser start: in `localStorage`, and in each tab's `sessionStorage`. */
export const userStoragePrefix = (userId: string) => `cloud:user:${userId}:`;
/** Changes when the account's data in this browser ends; other tabs see the change as a `storage` event. */
export const userEpochKey = (userId: string) => `cloud:user-epoch:${userId}`;

/** Removes this tab's `sessionStorage` entries of the account. */
export const clearUserSessionStorage = (userId: string): void => {
  try {
    const prefix = userStoragePrefix(userId);
    const keys = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index));
    for (const key of keys) if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch {
    // a browser that keeps nothing has nothing to remove
  }
};

/**
 * Every Cloud page runs this once: when an account signs out in another tab, this tab forgets the account's
 * `sessionStorage` entries too, also those of an app it no longer shows.
 */
export const watchUserSignOut = (): (() => void) => {
  const epoch = /^cloud:user-epoch:(.+)$/;
  const ended = (event: StorageEvent) => {
    const userId = event.key?.match(epoch)?.[1];
    if (userId) clearUserSessionStorage(userId);
  };
  window.addEventListener("storage", ended);
  return () => window.removeEventListener("storage", ended);
};
