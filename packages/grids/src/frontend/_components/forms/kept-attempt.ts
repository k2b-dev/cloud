import { onCleanup, onMount } from "solid-js";
import { z } from "zod";
import { dropKeptAttempts, keptAttemptKey } from "./kept-attempt-storage";

const record = z.record(z.string(), z.unknown());
const KeptAttemptSchema = z.object({
  payload: record.and(z.object({ idempotencyKey: z.string().min(1) })),
  values: record,
  inlineCreates: z.record(z.string(), z.array(z.object({ tempId: z.string(), data: record }))),
  /** Titles of the records the answers link to, no others. */
  relationLabels: z.record(z.string(), z.string()),
  /** The form's fields when it was sent, by ID: what they are called and what they take. */
  fields: z.record(z.string(), z.object({ label: z.string(), shape: z.string() })),
  /** The visitor is asked before the answers show. */
  ask: z.boolean(),
});
export type KeptAttempt = z.infer<typeof KeptAttemptSchema>;
const StoredSchema = KeptAttemptSchema.extend({ epoch: z.string().nullable() });

/**
 * One send nobody confirmed, kept in this tab until it is confirmed, refused or discarded: its answers and its key, so
 * a reload can finish the same send instead of starting a second one. The server knows a key as long as the form's
 * table exists, so a kept one never outlives it.
 *
 * Only a reload or a way back brings it up again, for the same visitor of the same form; every other attempt of the tab
 * ends with it. Signing out ends it as it ends the account's other browser data (its epoch). A copied tab leaves it to
 * the tab that holds it. Nobody can tell two anonymous people apart, so a way back asks first.
 */
export const createKeptAttempt = (input: { token: string; visitor: string | null; restore: (attempt: KeptAttempt) => unknown }) => {
  const storageKey = keptAttemptKey(input.token, input.visitor);
  let release: (() => void) | undefined;

  /** Changes when this account's data in this browser ends (`signOutBrowserSession`). */
  const epoch = () => (input.visitor ? localStorage.getItem(`cloud:user-epoch:${input.visitor}`) : null);
  /** Claims the attempt for this tab, while it lives; false if another tab has it. A page without locks claims all. */
  const claim = (attempt: KeptAttempt) =>
    new Promise<boolean>((resolve) => {
      if (!navigator.locks) return resolve(true);
      release?.();
      navigator.locks
        .request(`${storageKey}:${attempt.payload.idempotencyKey}`, { ifAvailable: true }, (lock) => {
          resolve(lock !== null);
          return lock ? new Promise<void>((done) => (release = done)) : undefined;
        })
        .catch(() => resolve(true));
    });
  const drop = () => {
    release?.();
    release = undefined;
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      // a browser that keeps nothing has nothing to drop
    }
  };
  const store = (attempt: KeptAttempt) => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ ...attempt, epoch: epoch() }));
    } catch {
      // without storage the attempt can still be finished while the page stays open
    }
  };
  const read = (): KeptAttempt | undefined => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      const stored = raw ? StoredSchema.safeParse(JSON.parse(raw)).data : undefined;
      return stored && stored.epoch === epoch() ? stored : undefined;
    } catch {
      return undefined;
    }
  };
  onMount(async () => {
    dropKeptAttempts(storageKey);
    const ended = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.userId === input.visitor) drop();
    };
    window.addEventListener("cloud:user-storage-invalidated", ended);
    onCleanup(() => window.removeEventListener("cloud:user-storage-invalidated", ended));
    const attempt = read();
    if (!attempt) return drop();
    const [visit] = performance.getEntriesByType("navigation");
    const way = visit !== undefined && "type" in visit ? visit.type : undefined;
    if ((way !== "reload" && way !== "back_forward") || !(await claim(attempt))) return drop();
    const ask = attempt.ask || (way === "back_forward" && !input.visitor);
    if (ask) store({ ...attempt, ask });
    input.restore({ ...attempt, ask });
  });
  onCleanup(() => release?.());

  return {
    /** Keeps an attempt, or what changed about it. */
    keep: (attempt: KeptAttempt) => {
      store(attempt);
      void claim(attempt);
    },
    store,
    drop,
  };
};
