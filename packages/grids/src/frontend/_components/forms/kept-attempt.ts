import { onCleanup, onMount } from "solid-js";
import { z } from "zod";

const record = z.record(z.string(), z.unknown());
const KeptAttemptSchema = z.object({
  payload: record.and(z.object({ idempotencyKey: z.string().min(1) })),
  values: record,
  inlineCreates: z.record(z.string(), z.array(z.object({ tempId: z.string(), data: record }))),
  relationLabels: z.record(z.string(), z.string()),
});
export type KeptAttempt = z.infer<typeof KeptAttemptSchema>;

/**
 * One send nobody confirmed, kept in this tab until it is confirmed, refused or discarded: its answers and its key, so
 * a reload can finish the same send instead of starting a second one.
 *
 * Only a reload or a way back brings it up again, for the same visitor (`scope`). Opening the form anew starts empty,
 * and a copied tab leaves it to the tab that holds it.
 */
export const createKeptAttempt = (scope: string, restore: (attempt: KeptAttempt) => unknown) => {
  const storageKey = `grids.form-attempt:${scope}`;
  let release: (() => void) | undefined;

  /** Claims the attempt for this tab, while it lives; false if another tab has it. A page without locks claims all. */
  const claim = (attempt: KeptAttempt) =>
    new Promise<boolean>((resolve) => {
      if (!navigator.locks) return resolve(true);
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
      window.sessionStorage.removeItem(storageKey);
    } catch {
      // a browser that keeps nothing has nothing to drop
    }
  };
  const keep = (attempt: KeptAttempt) => {
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(attempt));
      void claim(attempt);
    } catch {
      // without storage the attempt can still be finished while the page stays open
    }
  };
  const read = (): KeptAttempt | undefined => {
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      return raw ? KeptAttemptSchema.safeParse(JSON.parse(raw)).data : undefined;
    } catch {
      return undefined;
    }
  };
  onMount(async () => {
    const attempt = read();
    if (!attempt) return drop();
    const [visit] = performance.getEntriesByType("navigation");
    const returned = visit !== undefined && "type" in visit && (visit.type === "reload" || visit.type === "back_forward");
    if (!returned || !(await claim(attempt))) return drop();
    restore(attempt);
  });
  onCleanup(() => release?.());

  return { keep, drop };
};
