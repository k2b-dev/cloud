/** Where an account's app-owned entries in this browser start: in `localStorage`, and in each tab's `sessionStorage`. */
export const userStoragePrefix = (userId: string) => `cloud:user:${userId}:`;
/** Changes when the account's data in this browser ends; other tabs see the change as a `storage` event. */
export const userEpochKey = (userId: string) => `cloud:user-epoch:${userId}`;

/** Changes with every sign-out in this browser, of any account: data a tab kept before it may be someone else's. */
const signOutGenerationKey = "cloud:sign-out-generation";

/**
 * The browser's sign-out generation. Data that belongs to no account, such as a visitor's answers on a public page,
 * keeps it and is not used again once it changed: the person before a sign-out may not be the one after it.
 */
export const signOutGeneration = (): string | null => {
  try {
    return localStorage.getItem(signOutGenerationKey);
  } catch {
    return null;
  }
};

/** Ends the account's data in this browser: its entries, its epoch, and the browser's sign-out generation. */
export const endUserStorage = (userId: string): void => {
  const prefix = userStoragePrefix(userId);
  localStorage.setItem(userEpochKey(userId), crypto.randomUUID());
  localStorage.setItem(signOutGenerationKey, crypto.randomUUID());
  clearUserSessionStorage(userId);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("cloud:user-storage-invalidated", { detail: { userId } }));
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
  for (const key of keys) if (key?.startsWith(prefix)) localStorage.removeItem(key);
};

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
