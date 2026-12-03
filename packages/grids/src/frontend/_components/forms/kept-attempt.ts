import { signOutGeneration } from "@k2b/cloud/browser/user-storage";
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
});
export type KeptAttempt = z.infer<typeof KeptAttemptSchema>;
const StoredSchema = KeptAttemptSchema.extend({ epoch: z.string(), signature: z.string() });

/** A fifth of the 5 MB a browser gives all of an origin's apps together. */
const MAX_STORED_CHARACTERS = 500_000;

/**
 * One send nobody confirmed, kept in this tab until it is confirmed, refused or discarded: its answers and its key, so
 * a reload can finish the same send instead of starting a second one. The server knows a key as long as the form's
 * table exists, so a kept one never outlives it.
 *
 * Only a reload brings it up again, for the same visitor and the same form (`signature`); any other visit ends it, and
 * so does signing out, as it ends the account's other browser data: Cloud clears the account's namespace in every tab
 * (`watchUserSignOut`), and a kept epoch no longer matches.
 */
export const createKeptAttempt = (input: {
  token: string;
  visitor: string | null;
  signature: string;
  restore: (attempt: KeptAttempt) => void;
  /** The form's author changed it since the send; the attempt is gone. */
  changed: () => void;
  /** The browser showed the page again from its back-forward cache; the attempt is gone. */
  returned: () => void;
}) => {
  const storageKey = keptAttemptKey(input.token, input.visitor);
  const epochKey = input.visitor ? `cloud:user-epoch:${input.visitor}` : undefined;
  /**
   * Changes when this account's data in this browser ends, and with any sign-out in the browser: an anonymous visitor's
   * answers from before it may be someone else's.
   */
  const epochNow = () => `${signOutGeneration() ?? ""}:${epochKey ? (localStorage.getItem(epochKey) ?? "") : ""}`;
  let epoch: string | undefined;
  const drop = () => {
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      // a browser that keeps nothing has nothing to drop
    }
  };
  onMount(() => {
    dropKeptAttempts(storageKey);
    const onSignOut = (event: Event) => {
      // any sign-out here: a signed-in visitor's own, and for an anonymous one the person may change
      if (event instanceof CustomEvent && (!input.visitor || event.detail?.userId === input.visitor)) drop();
    };
    // the browser shows a page it kept whole: a way back, which keeps nothing
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      drop();
      input.returned();
    };
    window.addEventListener("cloud:user-storage-invalidated", onSignOut);
    window.addEventListener("pageshow", onShow);
    onCleanup(() => {
      window.removeEventListener("cloud:user-storage-invalidated", onSignOut);
      window.removeEventListener("pageshow", onShow);
    });
    try {
      epoch = epochNow();
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return;
      const stored = StoredSchema.safeParse(JSON.parse(raw)).data;
      const [visit] = performance.getEntriesByType("navigation");
      const reloaded = visit !== undefined && "type" in visit && visit.type === "reload";
      if (!stored || !reloaded || stored.epoch !== epoch) return drop();
      if (stored.signature === input.signature) return input.restore(stored);
      drop();
      input.changed();
    } catch {
      drop();
    }
  });

  return {
    /** Keeps the attempt; false if a reload would lose it: no storage, no room, or the account signed out. */
    keep: (attempt: KeptAttempt): boolean => {
      try {
        if (epoch === undefined || epoch !== epochNow()) return false;
        const stored = JSON.stringify({ ...attempt, epoch, signature: input.signature });
        if (stored.length > MAX_STORED_CHARACTERS) return false;
        sessionStorage.setItem(storageKey, stored);
        return true;
      } catch {
        return false;
      }
    },
    drop,
  };
};
