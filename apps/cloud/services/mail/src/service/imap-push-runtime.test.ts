import { describe, expect, jest, test } from "bun:test";
import type { Lock, Mutex } from "@k2b/sync";
import type { ProviderConnectionInput } from "../contracts";
import type { ConnectorChangeHint, ConnectorChangeListener } from "./connectors";
import {
  applyImapPushHints,
  coalesceImapHints,
  createImapPushRuntime,
  FixedImapConnectionPermitPool,
  type ImapPushBindingPlan,
  ImapPushLeaseLostError,
  imapPushFailureFields,
  imapPushPlanFingerprint,
  runImapPushBinding,
} from "./imap-push-runtime";

class FakeMutex implements Mutex {
  readonly #locks = new Map<string, Lock>();
  #fence = 0n;
  extendAllowed = true;

  async ready(): Promise<void> {}

  async acquire({ resource, ttlMs = 60_000 }: { resource: string; ttlMs?: number; signal?: AbortSignal }): Promise<Lock | null> {
    if (this.#locks.has(resource)) return null;
    const lock = { resource, ownerToken: crypto.randomUUID(), fence: ++this.#fence, expiresAt: new Date(Date.now() + ttlMs) };
    this.#locks.set(resource, lock);
    return lock;
  }

  async release(lock: Lock): Promise<boolean> {
    if (this.#locks.get(lock.resource)?.ownerToken !== lock.ownerToken) return false;
    return this.#locks.delete(lock.resource);
  }

  async extend(lock: Lock, { ttlMs = 60_000 }: { ttlMs?: number } = {}): Promise<boolean> {
    if (!this.extendAllowed || this.#locks.get(lock.resource)?.ownerToken !== lock.ownerToken) return false;
    lock.expiresAt = new Date(Date.now() + ttlMs);
    return true;
  }

  async withLock<T>(input: { resource: string; ttlMs?: number; signal?: AbortSignal }, fn: (lock: Lock) => Promise<T>): Promise<T | null> {
    const lock = await this.acquire(input);
    if (!lock) return null;
    try {
      return await fn(lock);
    } finally {
      await this.release(lock);
    }
  }

  /** Lets another owner take the lease over, as after an expiry. */
  takeOver(resource: string): void {
    this.#locks.set(resource, { resource, ownerToken: crypto.randomUUID(), fence: ++this.#fence, expiresAt: new Date() });
  }
}

/** A lease store whose extensions can time out, never answer, or be rejected on cue. */
class ScriptedMutex extends FakeMutex {
  /** Outcomes for the next extensions; `failing` applies once the script is used up. */
  script: ("timeout" | "rejected")[] = [];
  failing: "timeout" | "hang" | null = null;
  extendCalls = 0;
  lastExtendedAt = Date.now();

  override async extend(lock: Lock, options?: { ttlMs?: number }): Promise<boolean> {
    this.extendCalls += 1;
    const step = this.script.shift() ?? this.failing;
    if (step === "timeout") throw new Error("timeout");
    if (step === "hang") return new Promise<boolean>(() => undefined);
    if (step === "rejected") return false;
    const extended = await super.extend(lock, options);
    if (extended) this.lastExtendedAt = Date.now();
    return extended;
  }
}

// Lets continuations queued by fired fake timers run.
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
};

const advance = async (ms: number): Promise<void> => {
  for (let passed = 0; passed < ms; passed += 250) {
    jest.advanceTimersByTime(Math.min(250, ms - passed));
    await settle();
  }
};

/** Runs one binding with a blocked IDLE listener and records what happens to it. */
const startIdleListener = (options: {
  leader: Mutex;
  permitTransport?: Mutex;
  permits?: Parameters<typeof runImapPushBinding>[1]["permits"];
  updateHealth?: (patch: { state: string; error?: unknown }) => Promise<void>;
  /** The plan the database holds now; the listener started with `plan`. */
  currentPlan?: () => ImapPushBindingPlan;
}) => {
  const controller = new AbortController();
  const listening = Promise.withResolvers<void>();
  const events = {
    listens: 0,
    closedAt: [] as number[],
    health: [] as { state: string; error?: unknown; hint?: boolean }[],
    reachable: [] as string[],
    folderSyncs: 0,
    pushedFolderSyncs: 0,
    planLoads: 0,
  };
  let releaseIterator: ((value: IteratorResult<ConnectorChangeHint>) => void) | null = null;
  const task = runImapPushBinding(
    plan,
    {
      listPlans: async () => [plan],
      loadPlan: async () => {
        events.planLoads += 1;
        return options.currentPlan?.() ?? plan;
      },
      claimGeneration: async () => 1,
      updateHealth: async (_bindingId, _generation, patch) => {
        events.health.push(patch);
        await options.updateHealth?.(patch);
      },
      loadRuntime: async () => ({ runtime: runtimeConfig, secretRevision: plan.secretRevision }),
      listen: async () => {
        events.listens += 1;
        return {
          mode: "idle",
          hints: {
            [Symbol.asyncIterator]() {
              return {
                next: () =>
                  new Promise<IteratorResult<ConnectorChangeHint>>((resolve) => {
                    releaseIterator = resolve;
                    listening.resolve();
                  }),
              };
            },
          },
          close: async () => {
            events.closedAt.push(Date.now());
            releaseIterator?.({ done: true, value: undefined });
          },
        };
      },
      enqueueFolder: async (_folderId, options) => {
        events.folderSyncs += 1;
        if (options?.pushed) events.pushedFolderSyncs += 1;
      },
      enqueueReconciliation: async () => undefined,
      enqueueRediscovery: async () => undefined,
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
      recordProviderReachable: async (remoteResourceId) => {
        events.reachable.push(remoteResourceId);
      },
      recordProviderFailure: async () => null,
      providerBreakerOpenForMs: async () => 0,
      leaderMutex: options.leader,
      permits:
        options.permits ??
        new FixedImapConnectionPermitPool(options.permitTransport ?? new FakeMutex(), { global: 1, host: 1, mailbox: 1 }),
      sleep: async (_ms: number, signal: AbortSignal) => {
        if (signal.aborted) throw signal.reason;
      },
    },
    controller.signal,
  ).then(
    () => ({ error: null }),
    (error: unknown) => ({ error }),
  );
  /** Hands the listener one hint from the server, as IDLE announces it. */
  const deliver = (hint: ConnectorChangeHint): void => {
    const release = releaseIterator;
    releaseIterator = null;
    release?.({ done: false, value: hint });
  };
  return { task, controller, events, deliver, listening: listening.promise };
};

const plan: ImapPushBindingPlan = {
  bindingId: "00000000-0000-4000-8000-000000000001",
  mailboxId: "00000000-0000-4000-8000-000000000002",
  remoteResourceId: "00000000-0000-4000-8000-000000000005",
  connectionId: "00000000-0000-4000-8000-000000000003",
  secretRevision: 3,
  imapHost: "mail.example.test",
  folderId: "00000000-0000-4000-8000-000000000004",
  folderPath: "INBOX",
  uidValidity: "7",
  highestModseq: "42",
  capabilities: { idle: true, condstore: true, qresync: true, notify: false },
};

const runtimeConfig: ProviderConnectionInput = {
  name: "Example",
  email: "mail@example.test",
  username: "mail@example.test",
  imap: { host: "mail.example.test", port: 993, tlsMode: "implicit" },
  smtp: { host: "mail.example.test", port: 465, tlsMode: "implicit" },
  secret: { kind: "password", password: "secret" },
};

describe("IMAP push runtime", () => {
  test("coalesces duplicate hints and escalates uncertain streams to rediscovery", () => {
    const hints: ConnectorChangeHint[] = [
      { type: "folder_changed", cause: "exists", folderPath: "INBOX", uid: null, modseq: null },
      { type: "folder_changed", cause: "flags", folderPath: "INBOX", uid: 2, modseq: "43" },
      { type: "overflow", folderPath: "INBOX" },
    ];
    expect(coalesceImapHints(hints)).toEqual({ folderChanged: true, reconcileFromUid: 1, rediscover: true });
  });

  test("spends the reconcile and rediscovery budget at most once per interval on a flapping connection", () => {
    const hints: ConnectorChangeHint[] = [{ type: "disconnected", folderPath: "INBOX", reason: "closed" }];
    const now = Date.now();
    expect(
      coalesceImapHints(hints, { lastDiscoveryAt: now - 60_000, lastFullReconcileAt: now - 60 * 60_000, fullReconcilePending: false }, now),
    ).toEqual({
      folderChanged: true,
      reconcileFromUid: null,
      rediscover: false,
    });
    expect(
      coalesceImapHints(
        hints,
        { lastDiscoveryAt: now - 16 * 60_000, lastFullReconcileAt: now - 7 * 60 * 60_000, fullReconcilePending: false },
        now,
      ),
    ).toEqual({
      folderChanged: true,
      reconcileFromUid: 1,
      rediscover: true,
    });
    // A walk the folder sync has not finished is not restarted from UID 1.
    expect(coalesceImapHints(hints, { lastDiscoveryAt: now, lastFullReconcileAt: null, fullReconcilePending: true }, now)).toEqual({
      folderChanged: true,
      reconcileFromUid: null,
      rediscover: false,
    });
    // Explicit VANISHED evidence still reconciles from the smallest UID, and a
    // changed UIDVALIDITY still rediscovers, regardless of the budget.
    expect(
      coalesceImapHints(
        [
          ...hints,
          { type: "folder_changed", cause: "vanished", folderPath: "INBOX", uid: 9_100, modseq: null },
          { type: "folder_changed", cause: "vanished", folderPath: "INBOX", uid: 9_004, modseq: null },
          { type: "folder_changed", cause: "uidvalidity_changed", folderPath: "INBOX", uid: null, modseq: null },
        ],
        { lastDiscoveryAt: now, lastFullReconcileAt: now, fullReconcilePending: false },
        now,
      ),
    ).toEqual({ folderChanged: true, reconcileFromUid: 9_004, rediscover: true });
  });

  test("new mail the server announces ranks the folder's sync as pushed, other changes and own checks do not", async () => {
    const synced = async (hints: ConnectorChangeHint[], announced = true) => {
      const calls: Array<{ folderId: string; pushed: boolean; fromUid?: number }> = [];
      await applyImapPushHints({
        expected: plan,
        hints,
        assertLeaseActive: async () => undefined,
        loadPlan: async () => plan,
        enqueueFolder: async (folderId, options) => {
          expect(options?.remoteResourceId, "the submitter already knows the IMAP resource").toBe(plan.remoteResourceId);
          calls.push({ folderId, pushed: options?.pushed === true });
        },
        enqueueReconciliation: async (folderId, fromUid, options) => {
          calls.push({ folderId, pushed: options?.pushed === true, fromUid });
        },
        enqueueRediscovery: async () => undefined,
        loadReconnectBudget: async () => ({ lastDiscoveryAt: Date.now(), lastFullReconcileAt: Date.now(), fullReconcilePending: false }),
        announced,
      });
      return calls;
    };
    expect(await synced([{ type: "folder_changed", cause: "exists", folderPath: "INBOX", uid: null, modseq: null }])).toEqual([
      { folderId: plan.folderId, pushed: true },
    ]);
    expect(await synced([{ type: "disconnected", folderPath: "INBOX", reason: "closed" }])).toEqual([
      { folderId: plan.folderId, pushed: false },
    ]);
    // New mail next to a removal still ranks as pushed in the reconciliation it becomes.
    expect(
      await synced([
        { type: "folder_changed", cause: "exists", folderPath: "INBOX", uid: null, modseq: null },
        { type: "folder_changed", cause: "vanished", folderPath: "INBOX", uid: 7_501, modseq: "44" },
      ]),
    ).toEqual([{ folderId: plan.folderId, pushed: true, fromUid: 7_501 }]);
    // Flag changes and removals alone, often echoes of the person's own commands, are no new mail.
    expect(await synced([{ type: "folder_changed", cause: "flags", folderPath: "INBOX", uid: 2, modseq: "43" }])).toEqual([
      { folderId: plan.folderId, pushed: false },
    ]);
    expect(await synced([{ type: "folder_changed", cause: "vanished", folderPath: "INBOX", uid: 7_501, modseq: "44" }])).toEqual([
      { folderId: plan.folderId, pushed: false, fromUid: 7_501 },
    ]);
    // The listener's own check and a poll use the same hint, but no server announced it.
    expect(await synced([{ type: "folder_changed", cause: "exists", folderPath: "INBOX", uid: null, modseq: null }], false)).toEqual([
      { folderId: plan.folderId, pushed: false },
    ]);
  });

  test("does not rediscover a reconnect within the regular discovery interval", async () => {
    const calls: string[] = [];
    const now = Date.now();
    const applied = await applyImapPushHints({
      expected: plan,
      hints: [{ type: "disconnected", folderPath: "INBOX", reason: "error" }],
      assertLeaseActive: async () => undefined,
      loadPlan: async () => plan,
      enqueueFolder: async (folderId, options) => {
        calls.push(`folder:${folderId}${options?.pushed ? ":pushed" : ""}`);
      },
      enqueueReconciliation: async (_folderId, fromUid) => {
        calls.push(`reconcile:${fromUid}`);
      },
      enqueueRediscovery: async () => {
        calls.push("rediscovery");
      },
      loadReconnectBudget: async () => ({
        lastDiscoveryAt: now - 5 * 60_000,
        lastFullReconcileAt: now - 60_000,
        fullReconcilePending: false,
      }),
    });
    expect(applied).toBe("applied");
    expect(calls).toEqual([`folder:${plan.folderId}`]);
  });

  test("starts targeted UID reconciliation for VANISHED hints", async () => {
    const calls: string[] = [];
    const applied = await applyImapPushHints({
      expected: plan,
      hints: [
        { type: "folder_changed", cause: "vanished", folderPath: "INBOX", uid: 7_501, modseq: "44" },
        { type: "folder_changed", cause: "vanished", folderPath: "INBOX", uid: 6_001, modseq: "45" },
      ],
      assertLeaseActive: async () => {
        calls.push("lease");
      },
      loadPlan: async () => plan,
      enqueueFolder: async () => {
        calls.push("folder");
      },
      enqueueReconciliation: async (_folderId, fromUid) => {
        calls.push(`reconcile:${fromUid}`);
      },
      enqueueRediscovery: async () => {
        calls.push("rediscovery");
      },
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
    });
    expect(applied).toBe("applied");
    expect(calls).toEqual(["lease", "lease", "reconcile:6001", "lease", "lease"]);
  });

  test("fingerprints every listener-relevant plan field", () => {
    const original = imapPushPlanFingerprint(plan);
    expect(imapPushPlanFingerprint({ ...plan, mailboxId: "00000000-0000-4000-8000-000000000099" })).not.toBe(original);
    expect(imapPushPlanFingerprint({ ...plan, connectionId: "00000000-0000-4000-8000-000000000099" })).not.toBe(original);
    expect(imapPushPlanFingerprint({ ...plan, secretRevision: 4 })).not.toBe(original);
    expect(imapPushPlanFingerprint({ ...plan, imapHost: "other.example.test" })).not.toBe(original);
    expect(imapPushPlanFingerprint({ ...plan, folderId: "00000000-0000-4000-8000-000000000099" })).not.toBe(original);
    expect(imapPushPlanFingerprint({ ...plan, folderPath: "Other" })).not.toBe(original);
    expect(imapPushPlanFingerprint({ ...plan, uidValidity: "8" })).not.toBe(original);
    expect(imapPushPlanFingerprint({ ...plan, capabilities: { ...plan.capabilities, idle: false } })).not.toBe(original);
    expect(imapPushPlanFingerprint({ ...plan, highestModseq: "43" })).toBe(original);
  });

  test("rechecks the complete binding plan before delayed effects", async () => {
    const calls: string[] = [];
    const applied = await applyImapPushHints({
      expected: plan,
      hints: [{ type: "folder_changed", cause: "exists", folderPath: "INBOX", uid: null, modseq: null }],
      assertLeaseActive: async () => {
        calls.push("lease");
      },
      loadPlan: async () => ({ ...plan, secretRevision: plan.secretRevision + 1 }),
      enqueueFolder: async () => {
        calls.push("folder");
      },
      enqueueReconciliation: async () => {
        calls.push("reconciliation");
      },
      enqueueRediscovery: async () => {
        calls.push("rediscovery");
      },
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
    });
    expect(applied).toBe("stale");
    expect(calls).toEqual(["lease"]);
  });

  test("bounds distributed global, host, and mailbox connection slots", async () => {
    const transport = new FakeMutex();
    const pool = new FixedImapConnectionPermitPool(transport, { global: 1, host: 1, mailbox: 1 });
    const first = await pool.acquire(plan);
    expect(first).not.toBeNull();
    expect(await pool.acquire({ ...plan, mailboxId: "00000000-0000-4000-8000-000000000099" })).toBeNull();
    await pool.release(first!);
    const afterRelease = await pool.acquire({ ...plan, mailboxId: "00000000-0000-4000-8000-000000000099" });
    expect(afterRelease).not.toBeNull();
    await pool.release(afterRelease!);
  });

  test("fails closed before opening a provider socket when the elected lease is lost", async () => {
    const leader = new FakeMutex();
    leader.extendAllowed = false;
    let listenCalls = 0;
    const health: string[] = [];
    const dependencies = {
      listPlans: async () => [plan],
      loadPlan: async () => plan,
      claimGeneration: async () => 1,
      updateHealth: async (_bindingId: string, _generation: number, patch: { state: string }) => {
        health.push(patch.state);
      },
      loadRuntime: async () => ({
        runtime: runtimeConfig,
        secretRevision: plan.secretRevision,
      }),
      listen: async (): Promise<ConnectorChangeListener> => {
        listenCalls += 1;
        throw new Error("must not connect");
      },
      enqueueFolder: async () => undefined,
      enqueueReconciliation: async () => undefined,
      enqueueRediscovery: async () => undefined,
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
      recordProviderReachable: async () => undefined,
      recordProviderFailure: async () => null,
      providerBreakerOpenForMs: async () => 0,
      leaderMutex: leader,
      permits: new FixedImapConnectionPermitPool(new FakeMutex(), { global: 1, host: 1, mailbox: 1 }),
      sleep: async () => undefined,
    };
    await expect(runImapPushBinding(plan, dependencies, new AbortController().signal)).rejects.toThrow("IMAP push listener lease was lost");
    expect(listenCalls).toBe(0);
    expect(health).toContain("degraded");
    expect(health.at(-1)).toBe("degraded");
  });

  test("uses bounded polling without allocating a provider connection when IDLE is unavailable", async () => {
    const pollingPlan = { ...plan, capabilities: { ...plan.capabilities, idle: false } };
    const controller = new AbortController();
    let folderEnqueues = 0;
    let pushedEnqueues = 0;
    let permitAcquires = 0;
    const dependencies = {
      listPlans: async () => [pollingPlan],
      loadPlan: async () => pollingPlan,
      claimGeneration: async () => 1,
      updateHealth: async () => undefined,
      loadRuntime: async () => ({
        runtime: runtimeConfig,
        secretRevision: pollingPlan.secretRevision,
      }),
      listen: async () => {
        throw new Error("must not listen");
      },
      enqueueFolder: async (_folderId: string, options?: { pushed?: boolean }) => {
        folderEnqueues += 1;
        if (options?.pushed) pushedEnqueues += 1;
        controller.abort(new Error("test complete"));
      },
      enqueueReconciliation: async () => undefined,
      enqueueRediscovery: async () => undefined,
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
      recordProviderReachable: async () => undefined,
      recordProviderFailure: async () => null,
      providerBreakerOpenForMs: async () => 0,
      leaderMutex: new FakeMutex(),
      permits: {
        acquire: async () => {
          permitAcquires += 1;
          return null;
        },
        extend: async () => [],
        release: async () => undefined,
      },
      sleep: async (_ms: number, signal: AbortSignal) => {
        if (signal.aborted) throw signal.reason;
      },
    };
    await runImapPushBinding(pollingPlan, dependencies, controller.signal);
    expect(folderEnqueues).toBe(1);
    // A poll is no change the server announced: it ranks like a folder check.
    expect(pushedEnqueues).toBe(0);
    expect(permitAcquires).toBe(0);
  });

  test("turns disconnects into durable sync and rediscovery work before reconnecting", async () => {
    const controller = new AbortController();
    let listenerClosed = 0;
    let folderEnqueues = 0;
    let reconciliationEnqueues = 0;
    let rediscoveryEnqueues = 0;
    const listener: ConnectorChangeListener = {
      mode: "idle",
      hints: {
        async *[Symbol.asyncIterator]() {
          yield { type: "disconnected", folderPath: "INBOX", reason: "closed" } as const;
        },
      },
      close: async () => {
        listenerClosed += 1;
      },
    };
    const dependencies = {
      listPlans: async () => [plan],
      loadPlan: async () => plan,
      claimGeneration: async () => 1,
      updateHealth: async () => undefined,
      loadRuntime: async () => ({
        runtime: runtimeConfig,
        secretRevision: plan.secretRevision,
      }),
      listen: async () => listener,
      enqueueFolder: async () => {
        folderEnqueues += 1;
      },
      enqueueReconciliation: async () => {
        reconciliationEnqueues += 1;
      },
      enqueueRediscovery: async () => {
        rediscoveryEnqueues += 1;
        controller.abort(new Error("test complete"));
      },
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
      recordProviderReachable: async () => undefined,
      recordProviderFailure: async () => null,
      providerBreakerOpenForMs: async () => 0,
      leaderMutex: new FakeMutex(),
      permits: new FixedImapConnectionPermitPool(new FakeMutex(), { global: 1, host: 1, mailbox: 1 }),
      sleep: async (_ms: number, signal: AbortSignal) => {
        if (signal.aborted) throw signal.reason;
      },
    };
    await runImapPushBinding(plan, dependencies, controller.signal);
    expect(folderEnqueues).toBe(1);
    expect(reconciliationEnqueues).toBe(1);
    expect(rediscoveryEnqueues).toBe(1);
    expect(listenerClosed).toBeGreaterThan(0);
  });

  test("increases reconnect backoff across repeatedly unstable listeners", async () => {
    const controller = new AbortController();
    const reconnectAttempts: number[] = [];
    let listenCalls = 0;
    await runImapPushBinding(
      plan,
      {
        listPlans: async () => [plan],
        loadPlan: async () => plan,
        claimGeneration: async () => 1,
        updateHealth: async (_bindingId, _generation, patch) => {
          if (patch.state === "reconnecting" && patch.reconnectAttempt !== undefined) {
            reconnectAttempts.push(patch.reconnectAttempt);
          }
        },
        loadRuntime: async () => ({
          runtime: runtimeConfig,
          secretRevision: plan.secretRevision,
        }),
        listen: async () => {
          listenCalls += 1;
          if (listenCalls === 3) controller.abort(new Error("test complete"));
          return {
            mode: "idle",
            hints: {
              async *[Symbol.asyncIterator]() {
                yield { type: "disconnected", folderPath: "INBOX", reason: "closed" } as const;
              },
            },
            close: async () => undefined,
          };
        },
        enqueueFolder: async () => undefined,
        enqueueReconciliation: async () => undefined,
        enqueueRediscovery: async () => undefined,
        loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
        recordProviderReachable: async () => undefined,
        recordProviderFailure: async () => null,
        providerBreakerOpenForMs: async () => 0,
        leaderMutex: new FakeMutex(),
        permits: new FixedImapConnectionPermitPool(new FakeMutex(), { global: 1, host: 1, mailbox: 1 }),
        sleep: async (_ms: number, signal: AbortSignal) => {
          if (signal.aborted) throw signal.reason;
        },
      },
      controller.signal,
    );
    expect(reconnectAttempts).toEqual([1, 2]);
  });

  test("can start and stop repeatedly without retaining workers", async () => {
    let scans = 0;
    const runtime = createImapPushRuntime({
      listPlans: async () => {
        scans += 1;
        return [];
      },
      loadPlan: async () => null,
      claimGeneration: async () => 1,
      updateHealth: async () => undefined,
      loadRuntime: async () => ({
        runtime: runtimeConfig,
        secretRevision: plan.secretRevision,
      }),
      listen: async () => {
        throw new Error("must not listen");
      },
      enqueueFolder: async () => undefined,
      enqueueReconciliation: async () => undefined,
      enqueueRediscovery: async () => undefined,
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
      recordProviderReachable: async () => undefined,
      recordProviderFailure: async () => null,
      providerBreakerOpenForMs: async () => 0,
      leaderMutex: new FakeMutex(),
      permits: new FixedImapConnectionPermitPool(new FakeMutex(), { global: 1, host: 1, mailbox: 1 }),
      sleep: async () => undefined,
    });
    await runtime.start();
    await runtime.stop();
    await runtime.start();
    await runtime.stop();
    expect(scans).toBe(2);
  });

  test("closes a blocked IDLE listener during runtime shutdown", async () => {
    let releaseIterator: ((value: IteratorResult<ConnectorChangeHint>) => void) | null = null;
    let listenerReady: (() => void) | null = null;
    const ready = new Promise<void>((resolve) => {
      listenerReady = resolve;
    });
    let closeCalls = 0;
    const runtime = createImapPushRuntime({
      listPlans: async () => [plan],
      loadPlan: async () => plan,
      claimGeneration: async () => 1,
      updateHealth: async () => undefined,
      loadRuntime: async () => ({
        runtime: runtimeConfig,
        secretRevision: plan.secretRevision,
      }),
      listen: async () => {
        listenerReady?.();
        return {
          mode: "idle",
          hints: {
            [Symbol.asyncIterator]() {
              return {
                next: () =>
                  new Promise<IteratorResult<ConnectorChangeHint>>((resolve) => {
                    releaseIterator = resolve;
                  }),
              };
            },
          },
          close: async () => {
            closeCalls += 1;
            releaseIterator?.({ done: true, value: undefined });
          },
        };
      },
      enqueueFolder: async () => undefined,
      enqueueReconciliation: async () => undefined,
      enqueueRediscovery: async () => undefined,
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
      recordProviderReachable: async () => undefined,
      recordProviderFailure: async () => null,
      providerBreakerOpenForMs: async () => 0,
      leaderMutex: new FakeMutex(),
      permits: new FixedImapConnectionPermitPool(new FakeMutex(), { global: 1, host: 1, mailbox: 1 }),
      sleep: async (_ms: number, signal: AbortSignal) => {
        if (signal.aborted) throw signal.reason;
      },
    });

    await runtime.start();
    await ready;
    await runtime.stop();
    expect(closeCalls).toBeGreaterThan(0);
  });

  test("waits for listener shutdown before releasing distributed permits", async () => {
    const controller = new AbortController();
    const events: string[] = [];
    let releaseIterator: ((value: IteratorResult<ConnectorChangeHint>) => void) | null = null;
    const closeGate = Promise.withResolvers<void>();
    const listenerReady = Promise.withResolvers<void>();
    const task = runImapPushBinding(
      plan,
      {
        listPlans: async () => [plan],
        loadPlan: async () => plan,
        claimGeneration: async () => 1,
        updateHealth: async () => undefined,
        loadRuntime: async () => ({
          runtime: runtimeConfig,
          secretRevision: plan.secretRevision,
        }),
        listen: async () => {
          listenerReady.resolve();
          return {
            mode: "idle",
            hints: {
              [Symbol.asyncIterator]() {
                return {
                  next: () =>
                    new Promise<IteratorResult<ConnectorChangeHint>>((resolve) => {
                      releaseIterator = resolve;
                    }),
                };
              },
            },
            close: async () => {
              events.push("close-started");
              await closeGate.promise;
              releaseIterator?.({ done: true, value: undefined });
              events.push("close-finished");
            },
          };
        },
        enqueueFolder: async () => undefined,
        enqueueReconciliation: async () => undefined,
        enqueueRediscovery: async () => undefined,
        loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
        recordProviderReachable: async () => undefined,
        recordProviderFailure: async () => null,
        providerBreakerOpenForMs: async () => 0,
        leaderMutex: new FakeMutex(),
        permits: {
          acquire: async () => ({ locks: [] }),
          extend: async () => [],
          release: async () => {
            events.push("permit-released");
          },
        },
        sleep: async (_ms: number, signal: AbortSignal) => {
          if (signal.aborted) throw signal.reason;
        },
      },
      controller.signal,
    );
    await listenerReady.promise;
    controller.abort(new Error("test shutdown"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["close-started"]);
    closeGate.resolve();
    await task;
    expect(events).toEqual(["close-started", "close-finished", "permit-released"]);
  });

  test("does not start workers from a scan that finishes after shutdown begins", async () => {
    const plans = Promise.withResolvers<ImapPushBindingPlan[]>();
    let listenCalls = 0;
    const runtime = createImapPushRuntime({
      listPlans: () => plans.promise,
      loadPlan: async () => plan,
      claimGeneration: async () => 1,
      updateHealth: async () => undefined,
      loadRuntime: async () => ({
        runtime: runtimeConfig,
        secretRevision: plan.secretRevision,
      }),
      listen: async () => {
        listenCalls += 1;
        throw new Error("must not listen");
      },
      enqueueFolder: async () => undefined,
      enqueueReconciliation: async () => undefined,
      enqueueRediscovery: async () => undefined,
      loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
      recordProviderReachable: async () => undefined,
      recordProviderFailure: async () => null,
      providerBreakerOpenForMs: async () => 0,
      leaderMutex: new FakeMutex(),
      permits: new FixedImapConnectionPermitPool(new FakeMutex(), { global: 1, host: 1, mailbox: 1 }),
      sleep: async () => undefined,
    });
    const start = runtime.start();
    const stop = runtime.stop();
    plans.resolve([plan]);
    await Promise.all([start, stop]);
    expect(listenCalls).toBe(0);
  });
});

describe("IMAP push against a mail server that drops connection attempts", () => {
  const CONNECT_TIMEOUT_MS = 15_000;
  const LONGEST_WINDOW_MS = 15 * 60_000;
  const connectTimeout = () => Object.assign(new Error("Failed to establish connection in required time"), { code: "CONNECT_TIMEOUT" });

  /**
   * Runs one binding on a virtual clock that only `sleep` and connection attempts advance. The server
   * drops every attempt until `answersFrom`, as a host that blocks this installation's address does;
   * each attempt waits for the connection timeout. The breaker behaves like the mailbox's provider
   * breaker without its jitter: a timeout opens it for one connection timeout, each further one
   * doubles the window up to fifteen minutes, and a connection that reaches the server closes it.
   */
  const runAgainstDroppingServer = async (answersFrom: number, stopAt: number) => {
    const controller = new AbortController();
    const clock = { now: 0 };
    const breaker = { windowMs: 0, openUntil: 0 };
    const events = { attempts: [] as number[], rediscoveries: 0, folderSyncs: [] as number[], reachableAt: [] as number[] };
    await runImapPushBinding(
      plan,
      {
        listPlans: async () => [plan],
        loadPlan: async () => plan,
        claimGeneration: async () => 1,
        updateHealth: async () => undefined,
        loadRuntime: async () => ({ runtime: runtimeConfig, secretRevision: plan.secretRevision }),
        listen: async (): Promise<ConnectorChangeListener> => {
          events.attempts.push(clock.now);
          if (clock.now < answersFrom) {
            clock.now += CONNECT_TIMEOUT_MS;
            throw connectTimeout();
          }
          return {
            mode: "idle",
            hints: {
              async *[Symbol.asyncIterator]() {
                await new Promise((resolve) => controller.signal.addEventListener("abort", resolve, { once: true }));
              },
            },
            close: async () => undefined,
          };
        },
        enqueueFolder: async () => {
          events.folderSyncs.push(clock.now);
          // The listener that reached the server checks its folder once; the run ends there.
          if (clock.now >= answersFrom) controller.abort(new Error("test complete"));
        },
        enqueueReconciliation: async () => undefined,
        enqueueRediscovery: async () => {
          events.rediscoveries += 1;
        },
        // Never rediscovered: the binding's last verification is always overdue.
        loadReconnectBudget: async () => ({ lastDiscoveryAt: null, lastFullReconcileAt: null, fullReconcilePending: false }),
        recordProviderReachable: async () => {
          events.reachableAt.push(clock.now);
          breaker.windowMs = 0;
          breaker.openUntil = 0;
        },
        recordProviderFailure: async (_resource, error) => {
          if ((error as { code?: string }).code !== "CONNECT_TIMEOUT") return null;
          breaker.windowMs = breaker.windowMs === 0 ? CONNECT_TIMEOUT_MS : Math.min(breaker.windowMs * 2, LONGEST_WINDOW_MS);
          breaker.openUntil = clock.now + breaker.windowMs;
          return breaker.windowMs;
        },
        providerBreakerOpenForMs: async () => Math.max(0, breaker.openUntil - clock.now),
        leaderMutex: new FakeMutex(),
        permits: new FixedImapConnectionPermitPool(new FakeMutex(), { global: 1, host: 1, mailbox: 1 }),
        sleep: async (ms: number, signal: AbortSignal) => {
          clock.now += ms;
          if (clock.now >= stopAt) controller.abort(new Error("test complete"));
          if (signal.aborted) throw signal.reason;
        },
      },
      controller.signal,
    );
    return events;
  };

  test("tries the server at growing intervals up to fifteen minutes instead of every minute, and queues no rediscovery", async () => {
    const twoHours = 2 * 60 * 60_000;
    const events = await runAgainstDroppingServer(Number.POSITIVE_INFINITY, twoHours);

    // Before the breaker, push tried the server about every 75 seconds (its longest reconnect
    // delay plus the connection timeout) and queued a folder sync and a rediscovery after each try.
    const gaps = events.attempts.slice(1).map((at, index) => at - events.attempts[index]!);
    expect(gaps.slice(0, 7).every((gap, index) => index === 0 || gap > gaps[index - 1]!)).toBe(true);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(LONGEST_WINDOW_MS + CONNECT_TIMEOUT_MS + 60_000);
    expect(gaps.at(-1)).toBeGreaterThanOrEqual(LONGEST_WINDOW_MS);
    expect(events.attempts.length).toBeLessThanOrEqual(15);
    expect(events.rediscoveries).toBe(0);
    expect(events.folderSyncs).toEqual([]);
  });

  test("a server that answers again is reached within one longest window, which resets the breaker and checks the folder", async () => {
    const answersFrom = 60 * 60_000;
    const events = await runAgainstDroppingServer(answersFrom, 3 * 60 * 60_000);

    const reached = events.attempts.find((at) => at >= answersFrom)!;
    expect(reached - answersFrom).toBeLessThanOrEqual(LONGEST_WINDOW_MS + 60_000);
    expect(events.reachableAt).toEqual([reached]);
    expect(events.folderSyncs).toEqual([reached]);
    expect(events.rediscoveries).toBe(0);
  });
});

describe("IMAP push lease renewal", () => {
  const withFakeTimers = async (run: () => Promise<void>): Promise<void> => {
    jest.useFakeTimers();
    try {
      await run();
    } finally {
      jest.useRealTimers();
    }
  };

  test("closes the remote mailbox's provider breaker once the listener is connected", () =>
    withFakeTimers(async () => {
      const listener = startIdleListener({ leader: new ScriptedMutex() });
      await listener.listening;
      expect(listener.events.reachable).toEqual([plan.remoteResourceId]);

      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("a connected IDLE listener checks its folder once a minute besides its hints", () =>
    withFakeTimers(async () => {
      const listener = startIdleListener({ leader: new FakeMutex() });
      await listener.listening;
      await settle();
      expect(listener.events.folderSyncs).toBe(1);

      // The scheduled sync leaves the folder to its listener: one check a minute, not two.
      await advance(5 * 60_000);
      expect(listener.events.folderSyncs).toBe(6);
      // Its own checks were announced by no server: they rank like the folder checks they replace.
      expect(listener.events.pushedFolderSyncs).toBe(0);
      expect(listener.events.closedAt).toEqual([]);

      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("a quiet listener writes its unchanged health at most once a minute", () =>
    withFakeTimers(async () => {
      const listener = startIdleListener({ leader: new FakeMutex() });
      await listener.listening;
      await settle();
      const before = listener.events.health.length;

      // Lease renewals run every 20 seconds; the unchanged state is written once a minute.
      await advance(5 * 60_000);
      const writes = listener.events.health.slice(before);
      expect(writes.length).toBeGreaterThanOrEqual(4);
      expect(writes.length).toBeLessThanOrEqual(5);
      expect(writes.every((patch) => patch.state === "listening")).toBe(true);

      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("a burst of hints reads the plan at most once a scan interval and writes health only with its heartbeat (#3742)", () =>
    withFakeTimers(async () => {
      const listener = startIdleListener({ leader: new FakeMutex() });
      await listener.listening;
      await settle();
      const loads = listener.events.planLoads;
      const writes = listener.events.health.length;
      const syncs = listener.events.folderSyncs;

      // twenty hints inside one scan interval, flushed in many batches: each batch queues its folder's sync, none reads
      // or writes the database
      for (let hint = 0; hint < 20; hint += 1) {
        listener.deliver({ type: "folder_changed", cause: "exists", folderPath: "INBOX", uid: null, modseq: null });
        await settle();
      }
      const flushes = listener.events.folderSyncs - syncs;
      expect(flushes).toBeGreaterThanOrEqual(10);
      expect(listener.events.pushedFolderSyncs).toBe(flushes);
      expect(listener.events.planLoads - loads).toBeLessThanOrEqual(1);
      expect(listener.events.health.length - writes).toBe(0);

      // the next heartbeat notes that hints came, in its one write; the one after it carries no hint
      await advance(150_000);
      const heartbeats = listener.events.health.slice(writes);
      expect(heartbeats.length).toBeGreaterThanOrEqual(2);
      expect(heartbeats[0]).toMatchObject({ state: "listening", hint: true });
      expect(heartbeats.filter((patch) => patch.hint).length).toBe(1);

      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("a plan that changed reaches the listener within one scan interval: then no more syncs, and it stops (#3742)", () =>
    withFakeTimers(async () => {
      let current = plan;
      const listener = startIdleListener({ leader: new FakeMutex(), currentPlan: () => current });
      await listener.listening;
      await settle();
      const hint: ConnectorChangeHint = { type: "folder_changed", cause: "exists", folderPath: "INBOX", uid: null, modseq: null };
      // one flush: until its folder sync is queued
      const flushed = async (): Promise<void> => {
        const syncs = listener.events.folderSyncs;
        listener.deliver(hint);
        for (let turn = 0; turn < 20 && listener.events.folderSyncs === syncs; turn += 1) await settle();
      };
      await flushed();
      const verified = listener.events.planLoads;

      // the plan changes after the listener checked it: within the interval its hints still queue the folder's sync
      current = { ...plan, secretRevision: plan.secretRevision + 1 };
      const syncs = listener.events.folderSyncs;
      await flushed();
      expect(listener.events.folderSyncs).toBe(syncs + 1);
      expect(listener.events.planLoads).toBe(verified);

      // after the interval the next flush reads the plan, sees the change, queues nothing and stops the listener
      await advance(15_000);
      const before = listener.events.folderSyncs;
      listener.deliver(hint);
      await settle();
      expect(listener.events.planLoads).toBeGreaterThan(verified);
      expect(await listener.task).toEqual({ error: null });
      expect(listener.events.folderSyncs).toBe(before);
      expect(listener.events.health).toContainEqual(
        expect.objectContaining({ state: "reconnecting", error: expect.objectContaining({ code: "IMAP_PUSH_PLAN_CHANGED" }) }),
      );
      expect(listener.events.health.at(-1)).toMatchObject({ state: "stopped" });
    }));

  test("keeps the listener up through one renewal the lease store did not answer", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const listener = startIdleListener({ leader });
      await listener.listening;
      const callsBefore = leader.extendCalls;
      leader.script = ["timeout"];

      await advance(20_000);
      await advance(1_000);
      expect(leader.extendCalls).toBe(callsBefore + 2);
      expect(listener.events.closedAt).toEqual([]);
      expect(listener.events.listens).toBe(1);

      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("rereads a rejection that follows an unanswered extension before stopping", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const listener = startIdleListener({ leader });
      await listener.listening;
      // The timed-out write may land late and make the next compare-and-set fail.
      leader.script = ["timeout", "rejected"];

      await advance(20_000);
      await advance(5_000);
      expect(listener.events.closedAt).toEqual([]);

      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("stops the listener before the lease runs out when renewals keep failing", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const listener = startIdleListener({ leader });
      await listener.listening;
      const confirmedAt = leader.lastExtendedAt;
      leader.failing = "timeout";

      await advance(60_000);
      const { error } = await listener.task;
      expect(error).toBeInstanceOf(ImapPushLeaseLostError);
      const loss = (error as ImapPushLeaseLostError).loss;
      expect(loss).toMatchObject({ lease: "leader", reason: "expired" });
      expect(loss.sinceLastExtensionMs).toBeGreaterThanOrEqual(50_000);
      // Never past the 60-second TTL of the last confirmed extension.
      expect(listener.events.closedAt[0]! - confirmedAt).toBeLessThan(60_000);
      expect(leader.extendCalls).toBeGreaterThan(3);

      expect(imapPushFailureFields(error)).toEqual({
        code: "IMAP_PUSH_LEASE_LOST",
        lease: "leader",
        reason: "expired",
        sinceLastExtensionMs: loss.sinceLastExtensionMs,
        error: "timeout",
      });
      const degraded = listener.events.health.at(-1);
      expect(degraded?.state).toBe("degraded");
      expect((degraded?.error as Error).message).toContain("the leader lease could not be extended for");
    }));

  test("stops the listener at once when another owner took a permit over", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const permitTransport = new FakeMutex();
      const listener = startIdleListener({ leader, permitTransport });
      await listener.listening;
      permitTransport.takeOver(`mailbox:${plan.mailboxId}:0`);
      const callsBefore = leader.extendCalls;

      await advance(20_000);
      const { error } = await listener.task;
      expect(leader.extendCalls).toBe(callsBefore + 1);
      expect(listener.events.closedAt.length).toBeGreaterThan(0);
      expect(imapPushFailureFields(error)).toMatchObject({
        code: "IMAP_PUSH_LEASE_LOST",
        lease: "permit:mailbox",
        reason: "rejected",
      });
    }));

  test("renews leases while a health write is stuck", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const stuck = Promise.withResolvers<void>();
      let listening = false;
      const listener = startIdleListener({
        leader,
        updateHealth: async () => {
          if (listening) await stuck.promise;
        },
      });
      await listener.listening;
      listening = true;
      const callsBefore = leader.extendCalls;

      await advance(80_000);
      // One renewal per heartbeat interval plus the folder check.
      expect(leader.extendCalls).toBeGreaterThanOrEqual(callsBefore + 4);
      expect(listener.events.closedAt).toEqual([]);

      stuck.resolve();
      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("stops waiting for an unanswered renewal on shutdown", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const listener = startIdleListener({ leader });
      await listener.listening;
      leader.failing = "hang";

      await advance(21_000);
      expect(listener.events.closedAt).toEqual([]);
      listener.controller.abort(new Error("test shutdown"));
      await settle();
      expect(await Promise.race([listener.task, settle().then(() => "still running")])).toEqual({ error: null });
      expect(await leader.acquire({ resource: plan.bindingId })).not.toBeNull();
    }));

  test("releases its leases when a permit renewal never answers", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const permitTransport = new ScriptedMutex();
      const listener = startIdleListener({ leader, permitTransport });
      await listener.listening;
      permitTransport.failing = "hang";

      await advance(60_000);
      const result = await Promise.race([listener.task, settle().then(() => null)]);
      expect(result?.error).toBeInstanceOf(ImapPushLeaseLostError);
      expect((result?.error as ImapPushLeaseLostError).loss).toMatchObject({ lease: "permit", reason: "expired" });
      expect(await permitTransport.acquire({ resource: `mailbox:${plan.mailboxId}:0` })).not.toBeNull();
      expect(await leader.acquire({ resource: plan.bindingId })).not.toBeNull();
    }));

  test("extends a permit that was being acquired when the renewal started", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const acquiring = Promise.withResolvers<void>();
      const acquired = Promise.withResolvers<void>();
      // The leader extensions counted when each permit extension ran.
      const permitExtensions: number[] = [];
      const listener = startIdleListener({
        leader,
        permits: {
          acquire: async () => {
            acquiring.resolve();
            await acquired.promise;
            return { locks: [] };
          },
          extend: async () => {
            permitExtensions.push(leader.extendCalls);
            return [];
          },
          release: async () => undefined,
        },
      });
      await acquiring.promise;
      const callsBefore = leader.extendCalls;

      await advance(20_000);
      expect(leader.extendCalls).toBe(callsBefore + 1);
      expect(permitExtensions).toEqual([]);
      acquired.resolve();
      await settle();
      // The renewal that was running covers the new permit, not only the next one.
      expect(permitExtensions[0]).toBe(callsBefore + 1);

      await listener.listening;
      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("keeps the renewal deadline when the wall clock steps back", () =>
    withFakeTimers(async () => {
      const leader = new ScriptedMutex();
      const listener = startIdleListener({ leader });
      await listener.listening;
      leader.failing = "timeout";

      await advance(20_000);
      jest.setSystemTime(Date.now() - 15_000);
      await advance(40_000);
      const result = await Promise.race([listener.task, settle().then(() => null)]);
      expect((result?.error as ImapPushLeaseLostError).loss).toMatchObject({ lease: "leader", reason: "expired" });
    }));

  test("does not let an older heartbeat write overwrite a newer listener state", () =>
    withFakeTimers(async () => {
      const startingWrite = Promise.withResolvers<void>();
      const committed: string[] = [];
      const listener = startIdleListener({
        leader: new FakeMutex(),
        updateHealth: async (patch) => {
          if (patch.state === "starting") await startingWrite.promise;
          committed.push(patch.state);
        },
      });
      await advance(1_000);
      expect(committed).toEqual([]);

      startingWrite.resolve();
      await listener.listening;
      expect(committed.lastIndexOf("starting")).toBeLessThan(committed.indexOf("listening"));
      listener.controller.abort(new Error("test shutdown"));
      expect(await listener.task).toEqual({ error: null });
    }));

  test("records the original error behind a generic failure code", () => {
    expect(imapPushFailureFields(Object.assign(new Error("Connection not available"), { code: "NoConnection" }))).toEqual({
      code: "IMAP_PUSH_FAILED",
      originalCode: "NoConnection",
      error: "Connection not available",
    });
    expect(imapPushFailureFields(Object.assign(new Error("IMAP push listener disconnected"), { code: "IMAP_PUSH_DISCONNECTED" }))).toEqual({
      code: "IMAP_PUSH_DISCONNECTED",
      error: "IMAP push listener disconnected",
    });
  });
});
