import { RetentionGapError, SyncLifecycleError, type Topic, type TopicEvent } from "@k2b/sync";
import { z } from "zod";
import { userFromActor } from "../server/actor";
import type { RequestActor } from "../server/middleware/auth";
import type { AccessSubject } from "../server/services/access";
import { logger } from "../services/logging";
import { type IdentityAccessSubject, identityAccessAffects } from "./app-access";
import { LIVE_LIMITS } from "./live-limits";
import { type LiveClientMessage, LiveClientMessageSchema } from "./live-protocol";

/** Bounds of every live socket. Code constants; tests only shorten the intervals. */
export { LIVE_LIMITS } from "./live-limits";

/** Who a delivery is for. Viewers with the same `id` share access decisions. */
export type LiveViewer = {
  /**
   * `user:<id>` or `service_account:<id>`, extended by everything of the
   * credential that can change a read decision: `:app` for a phone's app
   * session, the scopes of an API key or OAuth token.
   */
  id: string;
  actor: RequestActor;
  accessSubject: AccessSubject;
  /** Credential scopes; empty for sessions. */
  scopes: readonly string[];
  /** Set only for a person who acts themselves (`isInPerson`), never for a program or an agent with their rights. */
  inPerson?: true;
};

export type LiveChannel<Scope extends z.ZodType = z.ZodType> = {
  /** The subscribe payload, validated on every `sub`. */
  scope: Scope;
  /** Routing keys of the scope; Cloud follows the first 1,000. `null` when it does not exist or is not readable. */
  keys(scope: z.output<Scope>, viewer: LiveViewer): Promise<readonly string[] | null>;
  /** IDs of the viewers allowed to read `key`. Called with at most 500 viewers. */
  authorize(key: string, viewers: readonly LiveViewer[], context?: { identityChanged: boolean }): Promise<ReadonlySet<string>>;
  /**
   * Every channel decision input needs an access event or the reauthorize sweep; delivery uses admitted keys.
   * Skips the 2/10/60-second checks. The app entry guard still checks periodically.
   */
  eventOnly?: true;
  /** Keep the ten-second credential/access sweep for eventOnly channels with external owner authority. */
  reauthorize?: true;
  /** Canonical access key for related delivery keys, e.g. mailbox:principal -> mailbox. */
  accessKey?: (key: string) => string;
  /**
   * The keys can change while a subscription is open. They are read again on every access event of the topic and, unless the
   * channel is `eventOnly`, every minute.
   *
   * With `accessPrefix` only access events whose key starts with it read them again, and only those count as missed after a
   * reconnect. Name the prefix when many access events of the topic cannot change these keys. Every change that adds or
   * removes a key has to publish such an event. What publishes none, such as a grant that ends by itself, is found within a
   * minute, also on an `eventOnly` channel.
   */
  collection?: true | { accessPrefix: string };
};

/** One outbox row on the topic: `r` asks subscribers of `k` to reload, `a` announces an access change of `k`. */
export const LiveEnvelopeSchema = z.object({
  v: z.literal(1),
  k: z.string().min(1),
  d: z.unknown().optional(),
  r: z.literal(true).optional(),
  a: z.literal(true).optional(),
});
export type LiveEnvelope = z.infer<typeof LiveEnvelopeSchema>;

/** The transport of one socket; Bun's `ServerWebSocket` satisfies it. */
export type LiveSocket = {
  send(data: string): unknown;
  close(code?: number, reason?: string): void;
  getBufferedAmount(): number;
};

export type LiveConnectionHandle = { message(raw: unknown): void; closed(): void };

/** The parts of the application's topic the engine reads. */
export type LiveTopic = Pick<Topic<LiveEnvelope>, "head" | "replay" | "follow" | "cursorAt" | "cursorSequence">;

type Entry = {
  seq: number;
  cursor: string;
  /** null: malformed row, or a gap in the topic's history. */
  key: string | null;
  data: string | undefined;
  resync: boolean;
  access: boolean;
  gap: boolean;
  bytes: number;
};

type Connection = {
  socket: LiveSocket;
  viewer: LiveViewer;
  revalidate: () => Promise<LiveViewer | null>;
  subs: Map<string, Subscription>;
  pending: number;
  work: Promise<void>;
  closed: boolean;
  stopExpiry?: () => void;
  subject: IdentityAccessSubject;
  accessCheck: Promise<void> | null;
  checkAgain: boolean;
  /** Only Identity-Access events affecting this connection advance admission. */
  accessVersion: number;
};

type Subscription = {
  id: string;
  conn: Connection;
  channel: string;
  collection: boolean;
  scope: unknown;
  keys: Set<string>;
  /** Events at or below this sequence are not delivered. */
  from: number;
  /** Live frames held back while the replay is written, and their size. */
  backlog: string[] | null;
  backlogBytes: number;
  refresh: Promise<void> | null;
  refreshedAt?: { identity: number; domain: number };
};

const log = logger("events:live");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Rejects when `run` has not settled within `LIVE_LIMITS.checkMs`. */
const bounded = async <T>(what: string, run: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${LIVE_LIMITS.checkMs} ms`)), LIVE_LIMITS.checkMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** Runs `run` for every item with at most `limit` in flight. */
const eachLimited = async <T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> => {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await run(items[next++] as T);
    }),
  );
};

/**
 * Delivery of one application's live topic in this process: one follower with a
 * ring of recent events and an index of authorized subscriptions. Only setup
 * and domain/identity access events authorize eventOnly channels, with an optional
 * reauthorize sweep. Other channels retain the public cache and periodic refresh contract.
 */
export const createLiveEngine = (input: {
  appId: string;
  topic: () => LiveTopic;
  channels: Readonly<Record<string, LiveChannel>>;
  /** The platform's existing shared Identity-Access follower; absent for in-memory channel tests. */
  subscribeAccess?: (changed: (subject?: IdentityAccessSubject) => void) => () => void;
}) => {
  const { appId, channels } = input;
  const stopping = new AbortController();
  const connections = new Set<Connection>();
  const index = new Map<string, Set<Subscription>>();
  const accessIndex = new Map<string, Map<string, number>>();
  const keyVersions = new Map<string, number>();
  const cache = new Map<string, { at: number; ok: boolean }>();
  const accessPrefixOf = (channel: string) => {
    const collection = channels[channel]?.collection;
    return typeof collection === "object" ? collection.accessPrefix : undefined;
  };
  const periodic = Object.entries(channels).some(
    ([name, channel]) => !channel.eventOnly || channel.reauthorize || accessPrefixOf(name) !== undefined,
  );
  let stopAccess: (() => void) | undefined;
  let ring: Entry[] = [];
  let ringBytes = 0;
  /** Every event up to `head` was delivered; `received` is the follower's read position. */
  let head = 0;
  let received = 0;
  let started: Promise<void> | null = null;
  let timers: ReturnType<typeof setInterval>[] = [];
  const inbox: Entry[] = [];
  let draining = false;
  let room: (() => void) | null = null;
  /** Sequence of the latest access update the follower read, already while it waits in the inbox or is checked. */
  let lastAccess = 0;
  /** The same for a collection with an `accessPrefix`: its latest access update that could change the keys. */
  const lastAccessByPrefix = new Map<string, number>();
  const lastAccessOf = (channel: string) => {
    const prefix = accessPrefixOf(channel);
    return prefix === undefined ? lastAccess : (lastAccessByPrefix.get(prefix) ?? 0);
  };
  // Admission watches only its returned keys (and their canonical access roots).
  // While keys() is pending, retain a bounded history so earlier changes are not lost.
  const admitting = new Set<(key: string) => void>();
  let deferredRefresh: ReturnType<typeof setTimeout> | undefined;
  const deferRefresh = () => {
    if (deferredRefresh || stopping.signal.aborted) return;
    deferredRefresh = setTimeout(() => {
      deferredRefresh = undefined;
      void refresh();
    }, LIVE_LIMITS.sweepMs);
    deferredRefresh.unref?.();
  };

  const cursorAt = (seq: number) => input.topic().cursorAt(seq);
  const frame = {
    ready: (id: string, seq: number) => JSON.stringify({ t: "ready", id, cursor: cursorAt(seq) }),
    resync: (id: string, cursor: string) => JSON.stringify({ t: "resync", id, cursor }),
    revoked: (id: string, code: "not_found" | "access_denied") => JSON.stringify({ t: "revoked", id, code }),
    // The data is serialized once per event and spliced into each subscription's frame.
    event: (id: string, entry: Entry) =>
      entry.resync
        ? frame.resync(id, entry.cursor)
        : `{"t":"event","id":${JSON.stringify(id)},"cursor":${JSON.stringify(entry.cursor)},"data":${entry.data}}`,
  };

  // ---------- sockets ----------

  const detach = (conn: Connection) => {
    for (const sub of conn.subs.values()) removeSubscription(sub);
    conn.stopExpiry?.();
    connections.delete(conn);
    if (connections.size === 0) {
      stopAccess?.();
      stopAccess = undefined;
    }
  };

  const close = (conn: Connection, code: number, reason: string, text?: string) => {
    if (conn.closed) return;
    conn.closed = true;
    try {
      if (text) conn.socket.send(JSON.stringify({ t: "error", code: reason, message: text }));
      conn.socket.close(code, reason);
    } catch {
      // The peer is already gone.
    }
    detach(conn);
  };

  /** Closes sockets whose check failed; they reconnect and resume from their cursor. Logged once per cause. */
  const fail = (conns: Iterable<Connection>, error: unknown, what: string) => {
    let closed = 0;
    for (const conn of conns) {
      if (conn.closed) continue;
      close(conn, 1011, "unavailable", "Live updates are briefly unavailable.");
      closed++;
    }
    if (closed > 0) log.warn(`Live sockets closed: ${what} failed`, { appId, sockets: closed, error });
  };

  const violation = (conn: Connection, code: string) => close(conn, 1008, code, "The live socket received an invalid message.");

  const tooSlow = (conn: Connection) => {
    log.warn("Live socket closed because the client reads too slowly", { appId });
    close(conn, 1013, "backpressure", "The client reads live updates too slowly.");
  };

  const write = (conn: Connection, text: string) => {
    if (conn.closed) return;
    conn.socket.send(text);
    if (conn.socket.getBufferedAmount() > LIVE_LIMITS.sendBufferBytes) tooSlow(conn);
  };

  /** Writes and waits while the send buffer is full, until `deadline`. */
  const writeWaiting = async (conn: Connection, text: string, deadline: number): Promise<boolean> => {
    if (conn.closed) return false;
    conn.socket.send(text);
    while (conn.socket.getBufferedAmount() > LIVE_LIMITS.sendBufferBytes) {
      if (conn.closed) return false;
      if (Date.now() > deadline) {
        tooSlow(conn);
        return false;
      }
      await sleep(25);
    }
    return !conn.closed;
  };

  /** During a replay, live frames wait in a backlog that is bounded like the send buffer. */
  const send = (sub: Subscription, text: string) => {
    if (!sub.backlog) return write(sub.conn, text);
    sub.backlog.push(text);
    sub.backlogBytes += text.length;
    if (sub.backlogBytes > LIVE_LIMITS.sendBufferBytes) tooSlow(sub.conn);
  };

  // ---------- index ----------

  const indexKey = (sub: Subscription, key: string) => {
    const subs = index.get(key);
    if (subs) subs.add(sub);
    else {
      index.set(key, new Set([sub]));
      keyVersions.set(key, 0);
    }
    const accessKey = channels[sub.channel]?.accessKey?.(key);
    if (accessKey && accessKey !== key) {
      const related = accessIndex.get(accessKey) ?? new Map<string, number>();
      related.set(key, (related.get(key) ?? 0) + 1);
      accessIndex.set(accessKey, related);
    }
  };

  const unindexKey = (sub: Subscription, key: string) => {
    const subs = index.get(key);
    subs?.delete(sub);
    if (subs?.size === 0) {
      index.delete(key);
      keyVersions.delete(key);
    }
    const accessKey = channels[sub.channel]?.accessKey?.(key);
    const related = accessKey && accessIndex.get(accessKey);
    if (related) {
      const count = (related.get(key) ?? 0) - 1;
      if (count > 0) related.set(key, count);
      else related.delete(key);
      if (!related.size) accessIndex.delete(accessKey);
    }
  };

  const removeSubscription = (sub: Subscription) => {
    for (const key of sub.keys) unindexKey(sub, key);
    if (sub.conn.subs.get(sub.id) === sub) sub.conn.subs.delete(sub.id);
  };

  /** A single-key subscription ends; a collection drops the key and reloads. */
  const loseKey = (sub: Subscription, key: string) => {
    if (sub.conn.subs.get(sub.id) !== sub) return;
    if (!sub.collection) {
      send(sub, frame.revoked(sub.id, "access_denied"));
      removeSubscription(sub);
      return;
    }
    sub.keys.delete(key);
    unindexKey(sub, key);
    send(sub, frame.resync(sub.id, cursorAt(head)));
  };

  /** Distinct viewers of `key`'s subscriptions, per channel. */
  const viewersOf = (key: string): Map<string, LiveViewer[]> => {
    const byChannel = new Map<string, Map<string, LiveViewer>>();
    for (const sub of index.get(key) ?? []) {
      const viewers = byChannel.get(sub.channel) ?? new Map<string, LiveViewer>();
      viewers.set(sub.conn.viewer.id, sub.conn.viewer);
      byChannel.set(sub.channel, viewers);
    }
    return new Map([...byChannel].map(([channel, viewers]) => [channel, [...viewers.values()]]));
  };

  // ---------- authorization ----------

  let inFlight = 0;
  const waiting: (() => void)[] = [];
  const limited = async <T>(run: () => Promise<T>): Promise<T> => {
    while (inFlight >= LIVE_LIMITS.callsInFlight) await new Promise<void>((resolve) => waiting.push(resolve));
    inFlight++;
    try {
      return await run();
    } finally {
      inFlight--;
      waiting.shift()?.();
    }
  };

  // Cache publication only: this epoch never controls admission or reconnects.
  let cacheVersion = 0;

  const cacheKey = (channel: string, key: string, viewer: string) => `${channel}\u0000${key}\u0000${viewer}`;
  const decide = async (
    channel: string,
    key: string,
    viewers: readonly LiveViewer[],
    fresh = false,
    identityChanged = false,
  ): Promise<Map<string, boolean>> => {
    const decided = new Map<string, boolean>();
    const missing = new Map<string, LiveViewer>();
    const eventOnly = channels[channel]?.eventOnly;
    for (const viewer of viewers) {
      const hit = !fresh && !eventOnly && cache.get(cacheKey(channel, key, viewer.id));
      if (hit && Date.now() - hit.at < LIVE_LIMITS.cacheMs) decided.set(viewer.id, hit.ok);
      else missing.set(viewer.id, viewer);
    }
    const pending = [...missing.values()];
    for (let start = 0; start < pending.length; start += LIVE_LIMITS.viewersPerCall) {
      const part = pending.slice(start, start + LIVE_LIMITS.viewersPerCall);
      const at = Date.now();
      const version = cacheVersion;
      const allowed = await limited(() =>
        bounded("authorize()", (channels[channel] as LiveChannel).authorize(key, part, { identityChanged })),
      );
      for (const viewer of part) {
        const ok = allowed.has(viewer.id);
        decided.set(viewer.id, ok);
        if (eventOnly || identityChanged || version !== cacheVersion) continue;
        const id = cacheKey(channel, key, viewer.id);
        cache.delete(id);
        cache.set(id, { at, ok });
        if (cache.size > LIVE_LIMITS.cacheEntries) cache.delete(cache.keys().next().value as string);
      }
    }
    return decided;
  };

  const readableKeys = async (channel: string, keys: readonly string[], viewer: LiveViewer): Promise<string[]> => {
    const unique = [...new Set(keys)];
    const decided = await Promise.all(unique.map((key) => decide(channel, key, [viewer])));
    return unique.filter((_, position) => decided[position]?.get(viewer.id) === true);
  };

  /** Rechecks the subscribers named by an access update; denied viewers lose the key. */
  const reauthorize = async (key: string, selected?: ReadonlySet<Connection>, periodicOnly = false, identityChanged = false) => {
    for (const [channel] of viewersOf(key)) {
      if (periodicOnly && channels[channel]?.eventOnly && !channels[channel]?.reauthorize) continue;
      const subs = [...(index.get(key) ?? [])].filter((sub) => sub.channel === channel && (!selected || selected.has(sub.conn)));
      if (!subs.length) continue;
      const viewers = subs.map((sub) => sub.conn.viewer);
      try {
        const decided = await decide(channel, key, viewers, true, identityChanged);
        for (const sub of subs) if (sub.keys.has(key) && decided.get(sub.conn.viewer.id) === false) loseKey(sub, key);
      } catch (error) {
        fail(
          subs.map((sub) => sub.conn),
          error,
          "access check",
        );
      }
    }
  };

  /** The keys a subscription follows: the first 1,000, with a warning about the rest. */
  const followed = (channel: string, keys: readonly string[]): readonly string[] => {
    const unique = [...new Set(keys)];
    if (unique.length <= LIVE_LIMITS.keys) return unique;
    log.warn("A live subscription follows only the first keys of its scope", {
      appId,
      channel,
      keys: unique.length,
      limit: LIVE_LIMITS.keys,
    });
    return unique.slice(0, LIVE_LIMITS.keys);
  };

  /**
   * Runs `keys()` again for collection subscriptions; a changed key set
   * reloads. Only added keys are authorized; retained keys were checked by
   * the access invalidation.
   */
  const refreshCollections = async (selected: ReadonlySet<Connection> = connections, periodicOnly = false, onlyStale = false) => {
    const subs = [...selected]
      .flatMap((conn) => [...conn.subs.values()])
      .filter(
        (sub) =>
          sub.collection &&
          (!periodicOnly || !channels[sub.channel]?.eventOnly || accessPrefixOf(sub.channel) !== undefined) &&
          (!onlyStale || sub.refreshedAt?.identity !== sub.conn.accessVersion || sub.refreshedAt?.domain !== lastAccessOf(sub.channel)),
      );
    const unchecked: Connection[] = [];
    let failure: unknown;
    await eachLimited(subs, LIVE_LIMITS.sweepInFlight, async (sub) => {
      if (sub.refresh) return sub.refresh;
      sub.refresh = Promise.resolve().then(async () => {
        try {
          // Retry only this subscription when its inputs changed during the read.
          for (let pass = 0; pass < 2 && !sub.conn.closed; pass++) {
            const version = sub.conn.accessVersion;
            // A domain change can add a previously unknown collection key.
            const domainVersion = lastAccessOf(sub.channel);
            const keys = await bounded("keys()", (channels[sub.channel] as LiveChannel).keys(sub.scope, sub.conn.viewer));
            if (version !== sub.conn.accessVersion) {
              deferRefresh();
              return;
            }
            if (domainVersion !== lastAccessOf(sub.channel)) continue;
            const listed = keys === null ? null : followed(sub.channel, keys);
            const added =
              listed === null
                ? []
                : await readableKeys(
                    sub.channel,
                    listed.filter((key) => !sub.keys.has(key)),
                    sub.conn.viewer,
                  );
            if (sub.conn.subs.get(sub.id) !== sub) return;
            if (version !== sub.conn.accessVersion) {
              deferRefresh();
              return;
            }
            if (domainVersion !== lastAccessOf(sub.channel)) continue;
            sub.refreshedAt = { identity: version, domain: domainVersion };
            if (listed === null) {
              send(sub, frame.revoked(sub.id, "not_found"));
              removeSubscription(sub);
              return;
            }
            const next = new Set([...listed.filter((key) => sub.keys.has(key)), ...added]);
            if (next.size === sub.keys.size && [...next].every((key) => sub.keys.has(key))) return;
            for (const key of sub.keys) if (!next.has(key)) unindexKey(sub, key);
            for (const key of next) if (!sub.keys.has(key)) indexKey(sub, key);
            sub.keys = next;
            send(sub, frame.resync(sub.id, cursorAt(head)));
            return;
          }
          if (!sub.conn.closed) deferRefresh();
        } catch (error) {
          unchecked.push(sub.conn);
          failure = error;
        } finally {
          sub.refresh = null;
        }
      });
      await sub.refresh;
    });
    fail(unchecked, failure, "collection keys");
  };

  /** Coalesce domain bursts; unstable collection discovery resumes at the normal sweep cadence. */
  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;
  const refresh = (): Promise<void> => {
    if (deferredRefresh) return Promise.resolve();
    if (refreshing) {
      refreshAgain = true;
      return refreshing;
    }
    refreshing = Promise.resolve().then(async () => {
      try {
        for (let pass = 0; pass < 2 && !stopping.signal.aborted; pass++) {
          refreshAgain = false;
          await refreshCollections(connections, false, true);
          if (!refreshAgain) return;
        }
        deferRefresh();
      } finally {
        refreshing = null;
      }
    });
    return refreshing;
  };

  // ---------- follower and delivery ----------

  const toEntry = (event: TopicEvent<LiveEnvelope>): Entry => {
    const parsed = LiveEnvelopeSchema.safeParse(event.data);
    const base = { seq: event.sequence, cursor: event.cursor, gap: false };
    if (!parsed.success) {
      log.warn("Skipped a malformed live update", { appId, cursor: event.cursor });
      return { ...base, key: null, data: undefined, resync: false, access: false, bytes: 64 };
    }
    const { k, d, r, a } = parsed.data;
    if (a === true) {
      lastAccess = event.sequence;
      for (const channel of Object.keys(channels)) {
        const prefix = accessPrefixOf(channel);
        if (prefix !== undefined && k.startsWith(prefix)) lastAccessByPrefix.set(prefix, event.sequence);
      }
      for (const changed of admitting) changed(k);
      cacheVersion++;
      const keys = [k, ...(accessIndex.get(k)?.keys() ?? [])];
      for (const key of keys) if (index.has(key)) keyVersions.set(key, event.sequence);
      for (const id of cache.keys()) if (keys.some((key) => id.includes(`\u0000${key}\u0000`))) cache.delete(id);
    }
    const data = d === undefined ? undefined : JSON.stringify(d);
    return { ...base, key: k, data, resync: r === true, access: a === true, bytes: (data?.length ?? 0) + k.length + 64 };
  };

  const remember = (entry: Entry) => {
    ring.push(entry);
    ringBytes += entry.bytes;
    while (ring.length > LIVE_LIMITS.ringEvents || ringBytes > LIVE_LIMITS.ringBytes) ringBytes -= ring.shift()?.bytes ?? 0;
  };

  const deliveryDecisions = async (key: string) => {
    const domain = keyVersions.get(key) ?? 0;
    const candidates = [...(index.get(key) ?? [])];
    const identities = new Map(candidates.map((sub) => [sub.conn, sub.conn.accessVersion]));
    // Periodic channels retain their delivery-time cache; eventOnly channels use admitted keys.
    const decisions = new Map<string, Map<string, boolean>>();
    await Promise.all(
      [...viewersOf(key)].map(async ([channel, viewers]) => {
        if (channels[channel]?.eventOnly) return;
        try {
          decisions.set(channel, await decide(channel, key, viewers));
        } catch (error) {
          fail(
            candidates.filter((sub) => sub.channel === channel).map((sub) => sub.conn),
            error,
            "access check",
          );
        }
      }),
    );
    return { channels: decisions, domain, identities };
  };

  const deliver = async (entry: Entry, prepared?: Awaited<ReturnType<typeof deliveryDecisions>>) => {
    remember(entry);
    const key = entry.key;
    if (key && (entry.data !== undefined || entry.resync)) {
      const candidates = [...(index.get(key) ?? [])];
      const decisions = prepared ?? (await deliveryDecisions(key));
      await Promise.all(
        candidates.map(async (sub) => {
          for (let pass = 0; pass < 2; pass++) {
            if (!(await accessSettled(sub.conn)) || sub.conn.subs.get(sub.id) !== sub || !sub.keys.has(key) || entry.seq <= sub.from)
              return;
            if (channels[sub.channel]?.eventOnly) return send(sub, frame.event(sub.id, entry));
            const identity = sub.conn.accessVersion;
            const domain = keyVersions.get(key) ?? 0;
            let allowed =
              decisions.domain === domain && decisions.identities.get(sub.conn) === identity
                ? decisions.channels.get(sub.channel)?.get(sub.conn.viewer.id)
                : undefined;
            // A subscription can join while another key/viewer is being prefetched.
            if (allowed === undefined) allowed = (await decide(sub.channel, key, [sub.conn.viewer])).get(sub.conn.viewer.id);
            if (identity !== sub.conn.accessVersion || domain !== (keyVersions.get(key) ?? 0)) continue;
            if (sub.conn.subs.get(sub.id) !== sub || !sub.keys.has(key)) return;
            if (allowed) send(sub, frame.event(sub.id, entry));
            else loseKey(sub, key);
            return;
          }
          if (!sub.conn.closed) send(sub, frame.resync(sub.id, entry.cursor));
        }),
      );
    }
    head = entry.seq;
  };

  /**
   * An access change: check the key's subscribers
   * before the update is delivered. Collections run `keys()` again next to
   * delivery, not in its way; a changed key set reloads them.
   */
  const changeAccess = async (entry: Entry) => {
    const key = entry.key as string;
    const keys = new Set([key, ...(accessIndex.get(key)?.keys() ?? [])]);
    await eachLimited([...keys], LIVE_LIMITS.sweepInFlight, (item) => reauthorize(item));
    void refresh();
    await deliver(entry);
  };

  /** The topic lost events before the follower read them: every subscription reloads. */
  const recoverGap = (entry: Entry) => {
    ring = [];
    ringBytes = 0;
    head = entry.seq;
    for (const conn of connections) for (const sub of conn.subs.values()) send(sub, frame.resync(sub.id, cursorAt(head)));
  };

  const deliverBatch = async (batch: Entry[]) => {
    for (let start = 0; start < batch.length; ) {
      const entry = batch[start]!;
      if (entry.gap) {
        await invalidateAccess();
        recoverGap(entry);
        start++;
      } else if (entry.access) {
        await changeAccess(entry);
        start++;
      } else {
        let end = start;
        while (end < batch.length && !batch[end]!.gap && !batch[end]!.access) end++;
        // Prefetch different keys in parallel, bounded by callsInFlight in decide().
        // An access update is a barrier: never prefetch decisions across it.
        const decisions = new Map<string, Awaited<ReturnType<typeof deliveryDecisions>>>();
        const keys = [
          ...new Set(batch.slice(start, end).flatMap((item) => (item.key && (item.data !== undefined || item.resync) ? [item.key] : []))),
        ];
        await Promise.all(keys.map(async (key) => decisions.set(key, await deliveryDecisions(key))));
        for (; start < end; start++) await deliver(batch[start]!, decisions.get(batch[start]!.key ?? ""));
      }
    }
  };

  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      while (inbox.length > 0) {
        const batch = inbox.splice(0, LIVE_LIMITS.batchEvents);
        room?.();
        room = null;
        try {
          await deliverBatch(batch);
        } catch (error) {
          // Never skip silently: every socket resumes from its cursor.
          log.error("Live delivery failed", { appId, error });
          head = batch.at(-1)?.seq ?? head;
          fail([...connections], error, "delivery");
        }
      }
    } finally {
      draining = false;
    }
  };

  const follow = async (topic: LiveTopic) => {
    while (!stopping.signal.aborted) {
      try {
        for await (const event of topic.follow({ after: topic.cursorAt(received), signal: stopping.signal })) {
          received = event.sequence;
          inbox.push(toEntry(event));
          void drain();
          if (inbox.length >= LIVE_LIMITS.batchEvents) await new Promise<void>((resolve) => (room = resolve));
        }
      } catch (error) {
        // A stopped Sync does not come back: the process is shutting down.
        if (stopping.signal.aborted || error instanceof SyncLifecycleError) return;
        if (error instanceof RetentionGapError && error.resumeAfter) {
          received = topic.cursorSequence(error.resumeAfter);
          const cursor = topic.cursorAt(received);
          inbox.push({ seq: received, cursor, key: null, data: undefined, resync: false, access: false, gap: true, bytes: 0 });
          void drain();
          continue;
        }
        // Transport retries retain the admitted state; a retention gap rechecks access.
        // Core/NATS liveness monitoring is tracked in #3284.
        log.warn("Live follower failed; it resumes", { appId, error });
        await sleep(1_000);
      }
    }
  };

  /** Fills the ring with one replay of the recent events, then follows the topic. */
  const start = (): Promise<void> => {
    if (timers.length === 0) {
      // runtime-timer: serves open live connections (request side); quiesce stops background work only.
      timers = [...(periodic ? [setInterval(() => void sweep(), LIVE_LIMITS.sweepMs)] : []), setInterval(progress, LIVE_LIMITS.progressMs)];
      for (const timer of timers) timer.unref?.();
    }
    started ??= (async () => {
      const topic = input.topic();
      const target = topic.cursorSequence(await topic.head());
      let after = Math.max(0, target - LIVE_LIMITS.ringEvents);
      for (;;) {
        // An attempt that failed halfway must not leave its events behind for the next one.
        ring = [];
        ringBytes = 0;
        try {
          const until = topic.cursorAt(target);
          for await (const event of topic.replay({ after: topic.cursorAt(after), until, signal: stopping.signal }))
            remember(toEntry(event));
          break;
        } catch (error) {
          if (!(error instanceof RetentionGapError) || !error.resumeAfter) throw error;
          after = topic.cursorSequence(error.resumeAfter);
        }
      }
      head = received = target;
      void follow(topic);
    })().catch((error) => {
      started = null;
      throw error;
    });
    return started;
  };

  const whenStarted = () =>
    Promise.race([
      start(),
      sleep(LIVE_LIMITS.fillWaitMs).then(() => {
        throw new Error("The live follower did not start in time");
      }),
    ]);

  // ---------- subscribe ----------

  const sequenceOf = (cursor: string): number | null => {
    try {
      return input.topic().cursorSequence(cursor);
    } catch {
      return null;
    }
  };

  /**
   * Writes the replay, then `ready` and the live frames held back meanwhile.
   * A subscription that ends or loses a key during the replay gets nothing
   * more of it: its `revoked` or `resync` waits in the backlog. The whole
   * replay waits for a full send buffer at most 10 seconds.
   */
  const replayTo = async (sub: Subscription, entries: Entry[]) => {
    const deadline = Date.now() + LIVE_LIMITS.replayWaitMs;
    for (const entry of entries) {
      if (!(await accessSettled(sub.conn))) return;
      if (sub.conn.subs.get(sub.id) !== sub) break;
      const key = entry.key as string;
      if (!sub.keys.has(key)) continue;
      if (!channels[sub.channel]?.eventOnly) {
        const identity = sub.conn.accessVersion;
        const domain = keyVersions.get(key) ?? 0;
        const allowed = await decide(sub.channel, key, [sub.conn.viewer]);
        if (identity !== sub.conn.accessVersion || domain !== (keyVersions.get(key) ?? 0)) {
          send(sub, frame.resync(sub.id, cursorAt(head)));
          break;
        }
        if (allowed.get(sub.conn.viewer.id) !== true) {
          loseKey(sub, key);
          continue;
        }
      }
      if (!(await writeWaiting(sub.conn, frame.event(sub.id, entry), deadline))) return;
    }
    if (sub.conn.subs.get(sub.id) === sub && !(await writeWaiting(sub.conn, frame.ready(sub.id, sub.from), deadline))) return;
    while (sub.backlog && sub.backlog.length > 0) {
      const text = sub.backlog.shift() as string;
      sub.backlogBytes -= text.length;
      if (!(await writeWaiting(sub.conn, text, deadline))) return;
    }
    sub.backlog = null;
    sub.backlogBytes = 0;
  };

  const subscribe = async (conn: Connection, request: Extract<LiveClientMessage, { t: "sub" }>, retries = 0): Promise<void> => {
    const channel = Object.hasOwn(channels, request.channel) ? channels[request.channel] : undefined;
    if (!channel) return violation(conn, "unknown_channel");
    if (conn.subs.has(request.id)) return violation(conn, "duplicate_subscription");
    if (conn.subs.size >= LIVE_LIMITS.subscriptions) return violation(conn, "too_many_subscriptions");
    const scope = channel.scope.safeParse(request.scope);
    if (!scope.success) return violation(conn, "invalid_scope");
    await whenStarted();
    const accessBefore = lastAccessOf(request.channel);
    const changedKeys = new Set<string>();
    let watchedKeys: Set<string> | undefined;
    let overflow = false;
    const changed = (key: string) => {
      if (watchedKeys && !watchedKeys.has(key)) return;
      if (changedKeys.size >= LIVE_LIMITS.ringEvents) overflow = true;
      else changedKeys.add(key);
    };
    const domainChanged = () => overflow || [...changedKeys].some((key) => watchedKeys?.has(key));
    admitting.add(changed);
    try {
      let keys: readonly string[] | null;
      let readable: string[];
      let version: number;
      do {
        if (!(await accessSettled(conn))) return;
        version = conn.accessVersion;
        watchedKeys = undefined;
        changedKeys.clear();
        overflow = false;
        keys = await bounded("keys()", channel.keys(scope.data, conn.viewer));
        watchedKeys = new Set((keys ?? []).flatMap((key) => [key, channel.accessKey?.(key) ?? key]));
        readable = keys === null ? [] : await readableKeys(request.channel, followed(request.channel, keys), conn.viewer);
        if (domainChanged()) version = -1;
        if (version !== conn.accessVersion && retries++ >= 1) return close(conn, 1013, "access_changing");
      } while (version !== conn.accessVersion && !conn.closed);
      // Not found and not readable look the same.
      if (keys === null || (readable.length === 0 && !channel.collection)) return write(conn, frame.revoked(request.id, "not_found"));
      const after = request.after === undefined ? null : sequenceOf(request.after);
      // A cursor ahead of the follower is fine unless it is also ahead of the topic, which was then recreated.
      const recreated = after !== null && after > head && after > input.topic().cursorSequence(await input.topic().head());
      if (conn.closed) return;
      // A cursor/head read can overlap an invalidation too. Start admission again.
      if (version !== conn.accessVersion || domainChanged()) {
        if (retries >= 1) return close(conn, 1013, "access_changing");
        return subscribe(conn, request, retries + 1);
      }

      // Synchronous from here. The position includes an event that is being delivered right now:
      // the replay covers everything up to it, live delivery everything after it.
      const position = Math.max(head, ring.at(-1)?.seq ?? 0);
      const oldest = ring[0]?.seq ?? position + 1;
      // A collection cannot tell which keys it had at its cursor: any access update it missed may have
      // added one of its keys now or removed one it had then, and only `resync` drops a removed one.
      const missedAccess = channel.collection !== undefined && after !== null && lastAccessOf(request.channel) > after;
      // An access update read while `keys()` and `authorize` answered may postdate their answers,
      // which must not release a replay of what followed it.
      const accessMeanwhile = lastAccessOf(request.channel) !== accessBefore;
      const resync = request.after !== undefined && (after === null || after < oldest - 1 || recreated || missedAccess || accessMeanwhile);
      const sub: Subscription = {
        id: request.id,
        conn,
        channel: request.channel,
        collection: channel.collection !== undefined,
        scope: scope.data,
        keys: new Set(readable),
        from: after !== null && !resync && after > position ? after : position,
        backlog: null,
        backlogBytes: 0,
        refresh: null,
        // These keys are as new as the access update before they were read, so an update of another prefix reads nothing.
        refreshedAt: accessPrefixOf(request.channel) === undefined ? undefined : { identity: version, domain: accessBefore },
      };
      conn.subs.set(sub.id, sub);
      for (const key of sub.keys) indexKey(sub, key);
      // The refresh of that update ran before this subscription was there.
      if (accessMeanwhile && accessPrefixOf(request.channel) !== undefined) void refresh();
      if (resync) return send(sub, frame.resync(sub.id, cursorAt(position)));
      const replay =
        after === null || after >= position
          ? []
          : ring.filter(
              (entry) => entry.seq > after && entry.key !== null && sub.keys.has(entry.key) && (entry.data !== undefined || entry.resync),
            );
      if (replay.length === 0) return send(sub, frame.ready(sub.id, sub.from));
      sub.backlog = [];
      await replayTo(sub, replay);
    } finally {
      admitting.delete(changed);
    }
  };

  const handle = async (conn: Connection, raw: string) => {
    let request: LiveClientMessage;
    try {
      request = LiveClientMessageSchema.parse(JSON.parse(raw));
    } catch {
      return violation(conn, "invalid_message");
    }
    if (request.t === "unsub") {
      const sub = conn.subs.get(request.id);
      if (sub) removeSubscription(sub);
      return;
    }
    await subscribe(conn, request);
  };

  // ---------- event-driven identity access and progress ----------

  const checkConnection = (conn: Connection): Promise<void> => {
    if (conn.closed || stopping.signal.aborted) return Promise.resolve();
    conn.checkAgain = true;
    if (conn.accessCheck) return conn.accessCheck;
    conn.accessCheck = Promise.resolve().then(async () => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        // Startup and delayed outbox hints can overlap a valid read. Coalesce
        // until stable within the existing check deadline, holding delivery back.
        // Start that budget only on catch-up; an ordinary first check retains
        // its per-step bounds and may wait for a shared authorization slot.
        while (!conn.closed) {
          conn.checkAgain = false;
          const viewer = await limited(() => bounded("The credential check", conn.revalidate()));
          if (conn.closed) return;
          if (!viewer || viewer.id !== conn.viewer.id) return close(conn, 1008, "session_expired", "The session ended.");
          conn.viewer = viewer;
          const selected = new Set([conn]);
          const keys = new Set([...conn.subs.values()].flatMap((sub) => [...sub.keys]));
          await eachLimited([...keys], LIVE_LIMITS.sweepInFlight, (key) => reauthorize(key, selected, false, true));
          await refreshCollections(selected);
          if (!conn.checkAgain || conn.closed) break;
          deadline ??= setTimeout(() => {
            fail([conn], new Error(`Identity access did not settle within ${LIVE_LIMITS.checkMs} ms`), "identity access");
          }, LIVE_LIMITS.checkMs);
          // Let the deadline and other sockets run even with immediately
          // resolved authorizers that invalidate themselves on every read.
          await sleep(0);
        }
      } catch (error) {
        fail([conn], error, "identity access");
      } finally {
        clearTimeout(deadline);
        conn.accessCheck = null;
      }
    });
    return conn.accessCheck;
  };

  const accessSettled = async (conn: Connection): Promise<boolean> => {
    for (let pass = 0; pass < 2 && conn.accessCheck; pass++) await conn.accessCheck;
    if (conn.accessCheck && !conn.closed) close(conn, 1013, "access_changing");
    return !conn.closed;
  };

  const invalidateAccess = async (subject?: IdentityAccessSubject): Promise<void> => {
    if (stopping.signal.aborted) return;
    const affected = [...connections].filter((conn) => !subject || identityAccessAffects(subject, conn.subject));
    if (!affected.length) return;
    cacheVersion++;
    for (const conn of affected) conn.accessVersion++;
    if (!subject) cache.clear();
    else {
      const viewers = affected.map((conn) => `\u0000${conn.viewer.id}`);
      for (const id of cache.keys()) if (viewers.some((viewer) => id.endsWith(viewer))) cache.delete(id);
    }
    await Promise.all(affected.map(checkConnection));
  };

  let sweeping = false;
  let round = 0;
  const sweep = async () => {
    if (sweeping || stopping.signal.aborted) return;
    sweeping = true;
    round++;
    const selected = new Set(
      [...connections].filter((conn) =>
        [...conn.subs.values()].some((sub) => !channels[sub.channel]?.eventOnly || channels[sub.channel]?.reauthorize),
      ),
    );
    try {
      await eachLimited([...selected], LIVE_LIMITS.sweepInFlight, async (conn) => {
        try {
          const version = conn.accessVersion;
          const viewer = await bounded("The credential check", conn.revalidate());
          if (conn.closed) return;
          if (!viewer || viewer.id !== conn.viewer.id) close(conn, 1008, "session_expired", "The session ended.");
          else if (version === conn.accessVersion) conn.viewer = viewer;
        } catch (error) {
          fail([conn], error, "credential check");
        }
      });
      if (selected.size) await eachLimited([...index.keys()], LIVE_LIMITS.sweepInFlight, (key) => reauthorize(key, selected, true));
      if (round % LIVE_LIMITS.keysEveryRounds === 0) await refreshCollections(connections, true);
    } catch (error) {
      log.error("Live sweep failed", { appId, error });
    } finally {
      sweeping = false;
    }
  };

  /** Lets quiet subscriptions move their cursor along, so they stay inside the ring. */
  const progress = () => {
    if (stopping.signal.aborted || connections.size === 0) return;
    try {
      const text = JSON.stringify({ t: "progress", cursor: cursorAt(head) });
      for (const conn of [...connections]) {
        if ([...conn.subs.values()].every((sub) => sub.backlog === null && sub.from <= head)) write(conn, text);
      }
    } catch (error) {
      // A timer callback must not throw: the next round tries again.
      log.error("Live progress failed", { appId, error });
    }
  };

  return {
    open: (
      socket: LiveSocket,
      viewer: LiveViewer,
      revalidate: () => Promise<LiveViewer | null>,
      watchExpiry?: (expired: () => void) => () => void,
      subject?: IdentityAccessSubject,
    ): LiveConnectionHandle => {
      const conn: Connection = {
        socket,
        viewer,
        revalidate,
        subs: new Map(),
        pending: 0,
        work: Promise.resolve(),
        closed: false,
        subject: subject ?? {
          userId: userFromActor(viewer.actor)?.id,
          serviceAccountId: viewer.actor.kind === "service_account" ? viewer.actor.serviceAccount.id : undefined,
        },
        accessCheck: null,
        checkAgain: false,
        accessVersion: 0,
      };
      // A stopped engine starts no follower or timers again: the socket reconnects to a running replica.
      if (stopping.signal.aborted) close(conn, 1012, "restart");
      else {
        start().catch((error) => log.warn("Live follower could not start", { appId, error }));
        const open = [...connections].filter((other) => other.viewer.id === viewer.id).length;
        connections.add(conn);
        stopAccess ??= input.subscribeAccess?.((subject) => void invalidateAccess(subject));
        // Subscribe before reauthenticating, so a change during the handshake cannot be lost.
        void checkConnection(conn);
        conn.stopExpiry = watchExpiry?.(() => close(conn, 1008, "session_expired", "The session ended."));
        if (open >= LIVE_LIMITS.socketsPerViewer) close(conn, 1013, "too_many_sockets", "Too many live sockets are open.");
      }
      return {
        message: (raw) => {
          if (conn.closed) return;
          if (typeof raw !== "string" || raw.length > LIVE_LIMITS.frameBytes) return violation(conn, "invalid_message");
          if (conn.pending >= LIVE_LIMITS.pendingMessages) return close(conn, 1013, "too_many_messages", "Too many live messages wait.");
          conn.pending++;
          conn.work = conn.work
            .then(() => (conn.closed ? undefined : handle(conn, raw)))
            .catch((error) => fail([conn], error, "subscription"))
            .finally(() => {
              conn.pending--;
            });
        },
        closed: () => {
          conn.closed = true;
          detach(conn);
        },
      };
    },
    stop: () => {
      stopping.abort();
      stopAccess?.();
      stopAccess = undefined;
      for (const timer of timers) clearInterval(timer);
      clearTimeout(deferredRefresh);
      for (const conn of [...connections]) close(conn, 1012, "restart");
    },
  };
};

export type LiveEngine = ReturnType<typeof createLiveEngine>;
