import { type Accessor, createEffect, createMemo, createSignal, getOwner, on, onCleanup, untrack } from "solid-js";
import { type LiveSubscription, liveConnection } from "./live-connection";

/** Retries of the covering read, as `liveConnection` retries `apply` and `resync`. */
const RETRY_DELAYS_MS = [1_000, 3_000, 9_000];

/**
 * Where a followed channel stands: `"off"` while `enabled` is false, `"connecting"` until the server confirmed the
 * subscription (also after a disconnect or while a hidden tab pauses it), `"catching-up"` while events or a covering
 * read run, `"live"` when everything the server sent is applied. `"failed"` and `"revoked"` end the subscription.
 */
export type LiveStatus = "off" | "connecting" | "catching-up" | "live" | "failed" | "revoked";

/** A read that follows the channel; `query.create()` and `query.infinite()` of `@k2b/stdlib/solid` fit. */
export type LiveRefreshable = { invalidate: () => Promise<unknown> };

type LiveEvents<T> = { data: T; cursor: string }[];

type LiveHandling<T> =
  | {
      /** Reads invalidated and awaited after every batch and every resync, before the cursor moves. */
      refresh: readonly LiveRefreshable[];
      /** Own work per batch, awaited before `refresh`. Idempotent: a reconnect or `retry()` can repeat an event. */
      apply?: (events: LiveEvents<T>, signal: AbortSignal) => Promise<void>;
      /** Loads the state again, awaited before `refresh`. Defaults to invalidating `refresh` alone. */
      resync?: (signal: AbortSignal) => Promise<void>;
    }
  | {
      refresh?: readonly LiveRefreshable[];
      apply: (events: LiveEvents<T>, signal: AbortSignal) => Promise<void>;
      resync: (signal: AbortSignal) => Promise<void>;
    };

export type LiveOptions<T> = LiveHandling<T> & {
  /** The application's live socket, such as `/api/<app>/live`. */
  url: string;
  channel: string;
  /** Reactive: another scope (compared as JSON) closes the subscription and subscribes again. */
  scope: Accessor<unknown>;
  /**
   * The cursor the server-rendered state belongs to; `null` starts at the current position and reads the state again
   * once the server confirmed the subscription. An accessor whose value changes subscribes again from the new cursor.
   */
  cursor: string | null | Accessor<string | null>;
  /** Validates one event's data. A failure loads the state again through `resync`. */
  parse: (data: unknown) => T;
  /** The resource is gone or no longer readable; the subscription ended with status `"revoked"`. */
  revoked?: (code: "not_found" | "access_denied") => void;
  /** Subscribes only while true; status `"off"` otherwise. */
  enabled?: Accessor<boolean>;
  /** `"visible"` (default) pauses the socket while the tab is hidden; a returning tab replays what it missed. */
  activity?: "visible" | "always";
};

export type Live = {
  status: Accessor<LiveStatus>;
  /** After `"failed"`: subscribes again from the cursor of the last applied batch. Does nothing in another status. */
  retry: () => void;
};

/**
 * Follows one live channel from a Solid island. Built on `liveConnection()`: one socket per URL and page, events in
 * order and in batches, the cursor moves only after `apply`, `resync` and their `refresh` reads resolved. Ends with
 * its owner: disposal closes the subscription, aborts the signal of running work, and no callback runs after it.
 */
const create = <T>(options: LiveOptions<T>): Live => {
  if (!getOwner()) throw new Error("live.create() needs a Solid owner, such as a component or createRoot()");
  const cursorOf = () => (typeof options.cursor === "function" ? options.cursor() : options.cursor);
  const enabled = createMemo(() => options.enabled?.() ?? true);
  // the server render and the first client render show the same status
  const [status, setStatus] = createSignal<LiveStatus>(untrack(enabled) ? "connecting" : "off");
  // what makes the subscription another one: a scope or cursor with other content
  const key = createMemo(() => JSON.stringify([options.scope(), cursorOf()]));
  /** The cursor of the last applied batch of the subscription `key`: a retry or re-enable resumes there. */
  let resume: { key: string; cursor: string } | undefined;

  // A read the query aborted is covered: its new source's read started after the events arrived, or a disposed query
  // shows nothing. Any other failure is retried like `apply`.
  const refreshAll = async () => {
    await Promise.all(
      (options.refresh ?? []).map((read) =>
        read.invalidate().catch((error: unknown) => {
          if (!(error instanceof Error && error.name === "AbortError")) throw error;
        }),
      ),
    );
  };

  const start = (subscribed: string, scope: unknown, from: string | null) => {
    const controller = new AbortController();
    let current = true;
    let subscription: LiveSubscription | undefined;
    let connected = false;
    let caughtUp = false;
    /** A subscription without cursor reads the state once after the server confirmed it. */
    let covering: "waiting" | "running" | "done" = from === null ? "waiting" : "done";
    const update = () => {
      if (!current) return;
      if (!connected) setStatus("connecting");
      else setStatus(caughtUp && covering === "done" ? "live" : "catching-up");
    };
    const fail = (next: "failed" | "revoked") => {
      if (!current) return;
      current = false;
      controller.abort();
      subscription?.close();
      setStatus(next);
    };
    const { signal } = controller;
    const reread = async () => {
      await options.resync?.(signal);
      if (!signal.aborted) await refreshAll();
    };
    /** Events and a server resync wait for the covering read, so it cannot overwrite what they show. */
    const covered = Promise.withResolvers<void>();
    if (covering === "done") covered.resolve();
    const cover = async () => {
      covering = "running";
      update();
      try {
        for (let tries = 0; ; tries++) {
          try {
            await reread();
            covering = "done";
            update();
            return;
          } catch {
            const delay = RETRY_DELAYS_MS[tries];
            if (delay === undefined || signal.aborted) return fail("failed");
            await new Promise((resolve) => setTimeout(resolve, delay));
            if (signal.aborted) return;
          }
        }
      } finally {
        covered.resolve();
      }
    };
    setStatus("connecting");
    subscription = liveConnection(options.url, { activity: options.activity }).subscribe(options.channel, scope, {
      cursor: from,
      parse: options.parse,
      apply: async (events) => {
        await covered.promise;
        if (signal.aborted) return;
        await options.apply?.(events, signal);
        if (signal.aborted) return;
        await refreshAll();
        const last = events.at(-1);
        if (!signal.aborted && last) resume = { key: subscribed, cursor: last.cursor };
      },
      resync: async () => {
        await covered.promise;
        if (!signal.aborted) await reread();
      },
      connected: (value) => {
        connected = value;
        if (value && covering === "waiting") void cover();
        else update();
      },
      caughtUp: (value) => {
        caughtUp = value;
        update();
      },
      revoked: (code) => {
        fail("revoked");
        options.revoked?.(code);
      },
      unavailable: () => fail("failed"),
    });
    return () => {
      current = false;
      controller.abort();
      subscription?.close();
    };
  };

  let subscribed = "";
  let stop: (() => void) | undefined;
  /** Subscribes before closing the previous subscription, so the page's socket stays open across a new scope. */
  const begin = () => {
    const previous = stop;
    const from = resume?.key === subscribed ? resume.cursor : untrack(cursorOf);
    stop = start(subscribed, untrack(options.scope), from);
    previous?.();
  };
  createEffect(
    on([key, enabled], ([next, active]) => {
      subscribed = next;
      if (active) return begin();
      stop?.();
      stop = undefined;
      setStatus("off");
    }),
  );
  onCleanup(() => {
    stop?.();
    stop = undefined;
  });

  return {
    status,
    retry: () => {
      if (status() === "failed") begin();
    },
  };
};

export const live = { create };
