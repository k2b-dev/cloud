import type { SQL } from "bun";
import { z } from "zod";
import { sql } from "../runtime/clients";
import { invalidateIdentityRuntimeConfig } from "../services/identity/runtime-config";
import { logger } from "../services/logging";
import { superviseRuntimeTask } from "../services/runtime-lifecycle";
import { defineLivePublisher, IDENTITY_HEARTBEAT_MS, liveTopic, RECONCILE_INTERVAL_MS } from "./live-delivery";

const change = z.object({ type: z.literal("app.access.changed"), appId: z.string() });
// Core already owns and publishes this topic and outbox; no second delivery mechanism.
const changes = defineLivePublisher({ appId: "core", event: change });

/** Call in the grant/state mutation transaction; rolled-back changes publish nothing. */
export const publishAppAccessChanged = (tx: SQL, appId: string): Promise<void> =>
  changes.publish(tx, { key: `app.access:${appId}`, data: { type: "app.access.changed", appId }, access: true });
export const wakeAppAccessChanged = (): void => changes.wake();
/** After an identity commit, open connections hear it now instead of within Core's next safety scan. */
export const wakeIdentityAccessChanged = (): void => changes.wake();

export type IdentityAccessSubject = { userId?: string | null; sid?: string | null; serviceAccountId?: string | null };
const identityChange = z.object({
  type: z.literal("identity.access.changed"),
  userId: z.string().nullish(),
  sid: z.string().nullish(),
  serviceAccountId: z.string().nullish(),
});
type Listener = { changed(subject?: IdentityAccessSubject): void; subject?: IdentityAccessSubject };
const listeners = new Map<string, Set<Listener>>();
export const identityAccessAffects = (event: IdentityAccessSubject, subject: IdentityAccessSubject): boolean =>
  (!event.userId || event.userId === subject.userId) &&
  (!event.sid || !subject.sid || event.sid === subject.sid) &&
  (!event.serviceAccountId || event.serviceAccountId === subject.serviceAccountId);
let active: AbortController | undefined;

/**
 * How long Core's live topic may stay silent before every listener checks
 * again. Core writes a heartbeat every `IDENTITY_HEARTBEAT_MS`, and each
 * reaches the topic within one safety scan, so this gap still allows one
 * failed heartbeat write.
 */
export const IDENTITY_SILENCE_MS = 2 * IDENTITY_HEARTBEAT_MS + RECONCILE_INTERVAL_MS;
/**
 * Each process adds a random share of this to its silence limit, so replicas
 * that lose the same topic do not check every connection in the same moment.
 * It is what remains of the app access guard's recheck interval
 * (`APP_ACCESS_RECHECK_MS`, 50 s), so the check still comes within it.
 */
export const IDENTITY_SILENCE_JITTER_MS = 50_000 - IDENTITY_SILENCE_MS;
let silence = { ms: IDENTITY_SILENCE_MS, jitterMs: IDENTITY_SILENCE_JITTER_MS };
/** @internal Sets a fixed silence limit for tests of the follower; no argument restores the default. */
export const setIdentitySilenceForTest = (ms?: number): void => {
  silence = ms === undefined ? { ms: IDENTITY_SILENCE_MS, jitterMs: IDENTITY_SILENCE_JITTER_MS } : { ms, jitterMs: 0 };
};

/** One follower per process, released as soon as the last live connection ends. */
export const subscribeAppAccessChanged = (
  appId: string,
  changed: (subject?: IdentityAccessSubject) => void,
  subject?: IdentityAccessSubject,
): (() => void) => {
  let callbacks = listeners.get(appId);
  if (!callbacks) {
    callbacks = new Set();
    listeners.set(appId, callbacks);
  }
  const listener = { changed, subject };
  callbacks.add(listener);
  if (!active) {
    const controller = new AbortController();
    active = controller;
    const notifyAll = () => {
      invalidateIdentityRuntimeConfig();
      for (const callbacks of listeners.values()) for (const callback of callbacks) callback.changed();
    };
    const handle = (data: unknown) => {
      const parsed = change.safeParse(data);
      if (parsed.success) for (const callback of listeners.get(parsed.data.appId) ?? []) callback.changed();
      else {
        const identity = identityChange.safeParse(data);
        if (!identity.success) return;
        if (!identity.data.userId && !identity.data.sid && !identity.data.serviceAccountId) invalidateIdentityRuntimeConfig();
        for (const callbacks of listeners.values())
          for (const callback of callbacks)
            if (!callback.subject || identityAccessAffects(identity.data, callback.subject)) callback.changed(identity.data);
      }
    };
    // runtime-timer: access invalidations reach open requests and sockets; they never pause.
    void superviseRuntimeTask({
      name: "App access invalidations",
      signal: controller.signal,
      run: async (signal) => {
        const source = liveTopic("core");
        // Core's heartbeat keeps the topic busy. After a silence, the follower starts again from the
        // current head, and that start's recheck is the one check every listener makes for it.
        for (;;) {
          const after = await source.head();
          if (signal.aborted) return;
          // Recheck after capturing the cursor to cover changes during subscription startup/reconnect.
          notifyAll();
          const silent = new AbortController();
          const share = Math.random();
          const limitMs = () => silence.ms + share * silence.jitterMs;
          let quiet: ReturnType<typeof setTimeout> | undefined;
          const heard = () => {
            clearTimeout(quiet);
            // runtime-timer: bounds how long open connections may miss Core's identity changes.
            quiet = setTimeout(() => silent.abort(), limitMs());
            quiet.unref?.();
          };
          heard();
          try {
            for await (const event of source.follow({ after, signal: AbortSignal.any([signal, silent.signal]) })) {
              heard();
              handle(event.data.d);
            }
          } catch (error) {
            if (!silent.signal.aborted || signal.aborted) throw error;
          } finally {
            clearTimeout(quiet);
          }
          if (!silent.signal.aborted || signal.aborted) return;
          logger("app-access").warn("Core's live topic was silent; open connections check their access again", {
            silentMs: Math.round(limitMs()),
          });
        }
      },
      onError: ({ error }) => {
        notifyAll();
        logger("app-access").warn("App access invalidations failed; reconnecting", {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    }).finally(() => {
      if (active === controller) active = undefined;
    });
  }
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    callbacks.delete(listener);
    if (callbacks.size === 0) listeners.delete(appId);
    if (listeners.size === 0) {
      active?.abort();
      active = undefined;
    }
  };
};

/** Deferred rows use the existing retry gate so older dispatchers also honor the deadline.
 * Replace one future invalidation; delivery uses Core's existing outbox, never a socket timer. */
export const scheduleSessionIdleAccessChanged = async (tx: SQL, sid: string, timeoutSeconds: number): Promise<void> => {
  const key = `identity.deadline.idle:${sid}`;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  await tx`DELETE FROM events.outbox WHERE app_id = 'core' AND kind = 'live' AND ordering_key LIKE 'identity.deadline.%' AND ordering_key = ${key}`;
  // Derive the absolute deadline from the family, not a remaining duration read
  // earlier by authentication: a delayed request must not extend the idle limit.
  const [family] = await tx<
    { deadline: string; user_id: string }[]
  >`SELECT user_id, (last_input_at + ${timeoutSeconds} * interval '1 second')::text AS deadline
    FROM auth.session_families WHERE sid = ${sid}::uuid AND last_input_at IS NOT NULL AND revoked_at IS NULL`;
  if (!family) return;
  const id = crypto.randomUUID();
  await tx`SELECT events.enqueue(${id}::uuid, 'core', 'live', ${key}, ${JSON.stringify({ v: 1, k: key, d: { type: "identity.access.changed", userId: family.user_id, sid } })}::text::jsonb)`;
  await tx`UPDATE events.outbox SET attempts = 1, next_attempt_at = GREATEST(clock_timestamp(), ${family.deadline}::timestamptz) WHERE id = ${id}::uuid`;
};

/** Identity/group/session mutations and deadline events, on Core's existing shared live follower. */
export const subscribeIdentityAccessChanged = (
  changed: (subject?: IdentityAccessSubject) => void,
  subject?: IdentityAccessSubject,
): (() => void) => subscribeAppAccessChanged("*", changed, subject);

/** Run once during lifecycle.start before accepting event-only authenticated rooms. */
export const requireIdentityAccessEvents = async (): Promise<void> => {
  const [row] = await sql<{ ready: boolean }[]>`SELECT to_regprocedure('auth.publish_room_identity(jsonb)') IS NOT NULL AS ready`;
  if (!row?.ready) throw new Error("Event-only rooms require Core identity access sources; upgrade and start Core before this application");
};
