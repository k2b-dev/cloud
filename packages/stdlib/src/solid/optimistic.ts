import { createSignal, getOwner, onCleanup } from "solid-js";

const normalizeError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/**
 * How one optimistic change ended.
 *
 * - `saved`: the server accepted it. The change stays visible until a server snapshot shows it (or a newer revision),
 *   at most `ttlMs`.
 * - `failed`: the action threw. The fields this change still owned went back to the server's values, and `onError` ran.
 * - `cancelled`: `cancel()` ended it before the server answered. Its fields went back; `onError` did not run.
 */
type OptimisticOutcome = "saved" | "failed" | "cancelled";

/** A running change. */
type OptimisticChange = {
  /** Settles with the outcome; never rejects. */
  readonly done: Promise<OptimisticOutcome>;
  /**
   * Takes the change back before the server answered: its action's signal aborts, and its fields return to the
   * server's values unless a newer change owns them. After the answer it does nothing.
   */
  cancel: () => void;
};

/** The change that failed, passed to `onError`. */
type OptimisticFailure<T> = {
  key: string;
  patch: Partial<T>;
  /** Applies and sends the same change again. */
  retry: () => OptimisticChange;
};

type OptimisticOptions<T> = {
  /** The identity of an item, the same for the server's item and its optimistic view. */
  key: (item: T) => string;
  /**
   * Shows the failure. Required, because a change the person saw must never disappear silently: say what failed and
   * offer `failure.retry()`.
   */
  onError: (error: Error, failure: OptimisticFailure<T>) => void;
  /**
   * The item's revision, when the server counts changes. A saved change also ends when a snapshot carries the
   * revision the server answered with, or a newer one, even if the values differ (someone changed them since).
   */
  revision?: (item: Partial<T>) => number | undefined;
  /** Longest a saved change stays visible without a confirming snapshot, in ms. Default 30 000. */
  ttlMs?: number;
  /** Clock in ms. Default `Date.now`. */
  now?: () => number;
  /** Field equality between a snapshot and the change. Default: structural for plain objects and arrays. */
  equals?: (snapshot: unknown, change: unknown) => boolean;
};

/** An optimistic overlay over server snapshots of items. */
type Optimistic<T> = {
  /**
   * Shows `patch` on the item at once and runs `action`. Changes to one item run one after another, in call order.
   * The action may resolve with the server's values of the changed fields (and its revision); they replace the patch.
   */
  change: (key: string, patch: Partial<T>, action: (signal: AbortSignal) => Promise<Partial<T> | void>) => OptimisticChange;
  /** The snapshot with every pending change applied. Reactive: read it where the list renders. */
  apply: (items: readonly T[]) => T[];
  /** One item with its pending changes applied. Reactive. */
  item: (item: T) => T;
  /** Whether the item has a change the server has not answered yet. Reactive. */
  pending: (key: string) => boolean;
};

type Layer = { value: unknown; change: number };
/**
 * Per field a stack of layers, newest last: the newest shows. A failed or cancelled change removes only its own layer,
 * so the value beneath it, an earlier accepted one or the snapshot, shows again.
 */
type Entry = { fields: Map<string | symbol, Layer[]>; running: Set<number>; saved: Map<number, { at: number; revision?: number }> };

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const structural = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((value, index) => structural(value, right[index]));
  if (plain(left) && plain(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => key in right && structural(left[key], right[key]));
  }
  if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime();
  return false;
};

/**
 * Creates an optimistic overlay: a change shows at once on top of the server's snapshot and reconciles with the server.
 *
 * - Every field shows the newest change that set it, so an older change that fails or is cancelled never takes back
 *   a newer choice, and a newer one that fails shows the earlier accepted value again.
 * - A failed change goes back and calls `onError`; nothing fails silently.
 * - A saved change stays until a snapshot confirms it (same values, or the answered revision), at most `ttlMs`, so a
 *   refetch that started before the save cannot flash the old value.
 *
 * Does not need a reactive owner; inside one, its timers end with it.
 */
const create = <T extends object>(options: OptimisticOptions<T>): Optimistic<T> => {
  const ttl = options.ttlMs ?? 30_000;
  const now = options.now ?? Date.now;
  const equals = options.equals ?? structural;
  const entries = new Map<string, Entry>();
  const queues = new Map<string, Promise<unknown>>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const [version, setVersion] = createSignal(0);
  const changed = () => setVersion((value) => value + 1);
  let counter = 0;
  if (getOwner())
    onCleanup(() => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    });

  const entryOf = (key: string): Entry => {
    let entry = entries.get(key);
    if (!entry) {
      entry = { fields: new Map(), running: new Set(), saved: new Map() };
      entries.set(key, entry);
    }
    return entry;
  };
  const forget = (key: string, entry: Entry): void => {
    if (entry.fields.size === 0 && entry.running.size === 0) entries.delete(key);
  };
  /** Removes this change's layers: what lies beneath (an earlier accepted value, or the snapshot) shows again. */
  const release = (key: string, id: number): void => {
    const entry = entries.get(key);
    if (!entry) return;
    for (const [field, layers] of [...entry.fields]) {
      const rest = layers.filter((layer) => layer.change !== id);
      if (rest.length === 0) entry.fields.delete(field);
      else entry.fields.set(field, rest);
    }
    entry.saved.delete(id);
    forget(key, entry);
  };
  const layersOf = (entry: Entry, id: number): [string | symbol, Layer][] =>
    [...entry.fields].flatMap(([field, layers]) =>
      layers.filter((layer) => layer.change === id).map((layer) => [field, layer] as [string | symbol, Layer]),
    );
  /** Drops what a snapshot confirmed and what expired; answers without writing signals, so it may run in a memo. */
  const reconcile = (item: T): T => {
    const key = options.key(item);
    const entry = entries.get(key);
    if (!entry) return item;
    const time = now();
    const revision = options.revision?.(item);
    for (const [id, saved] of [...entry.saved]) {
      const expired = time - saved.at >= ttl;
      const newer = revision !== undefined && saved.revision !== undefined && revision >= saved.revision;
      const confirmed = layersOf(entry, id).every(([field, layer]) => equals(Reflect.get(item, field), layer.value));
      if (expired || newer || confirmed) release(key, id);
    }
    if (!entries.has(key) || entry.fields.size === 0) return item;
    const view = { ...item };
    for (const [field, layers] of entry.fields) Reflect.set(view, field, layers.at(-1)!.value);
    return view;
  };

  const change: Optimistic<T>["change"] = (key, patch, action) => {
    const id = ++counter;
    const entry = entryOf(key);
    for (const field of Reflect.ownKeys(patch))
      entry.fields.set(field, [...(entry.fields.get(field) ?? []), { value: Reflect.get(patch, field), change: id }]);
    entry.running.add(id);
    changed();
    const controller = new AbortController();
    let outcome: OptimisticOutcome | undefined;
    const finish = (result: OptimisticOutcome): OptimisticOutcome => {
      outcome = result;
      entry.running.delete(id);
      return result;
    };
    const rollback = (result: "failed" | "cancelled"): OptimisticOutcome => {
      finish(result);
      release(key, id);
      changed();
      return result;
    };
    const run = async (): Promise<OptimisticOutcome> => {
      // The previous change of this item first: the server sees the changes in the order the person made them.
      // Without one, the action starts at once.
      const previous = queues.get(key);
      if (previous) await previous.catch(() => undefined);
      if (outcome) return outcome;
      let answer: Partial<T> | void;
      try {
        answer = await action(controller.signal);
      } catch (error) {
        if (outcome) return outcome;
        if (controller.signal.aborted) return rollback("cancelled");
        rollback("failed");
        try {
          options.onError(normalizeError(error), { key, patch, retry: () => change(key, patch, action) });
        } catch (reportFailure) {
          globalThis.reportError(reportFailure);
        }
        return "failed";
      }
      if (outcome) return outcome;
      finish("saved");
      for (const [field, layer] of layersOf(entry, id)) {
        // The server's values win over the patch; a newer change on top still shows its own.
        if (answer && Reflect.ownKeys(answer).includes(field)) layer.value = Reflect.get(answer, field);
        // Accepted now: earlier layers beneath it are history.
        const layers = entry.fields.get(field)!;
        entry.fields.set(field, layers.slice(layers.indexOf(layer)));
      }
      const revision = answer ? options.revision?.(answer) : undefined;
      entry.saved.set(id, { at: now(), ...(revision !== undefined && Number.isFinite(revision) ? { revision } : {}) });
      const timer = setTimeout(() => {
        timers.delete(timer);
        changed();
      }, ttl);
      timers.add(timer);
      changed();
      return "saved";
    };
    const done = run();
    const tail: Promise<unknown> = done.finally(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    queues.set(key, tail);
    return {
      done,
      cancel: () => {
        if (outcome) return;
        controller.abort();
        rollback("cancelled");
      },
    };
  };

  return {
    change,
    apply: (items) => {
      version();
      return items.map(reconcile);
    },
    item: (item) => {
      version();
      return reconcile(item);
    },
    pending: (key) => {
      version();
      return (entries.get(key)?.running.size ?? 0) > 0;
    },
  };
};

/** Optimistic changes on server data: show at once, reconcile with the server, roll back visibly on failure. */
export const optimistic = { create };

export type { Optimistic, OptimisticChange, OptimisticFailure, OptimisticOptions, OptimisticOutcome };
