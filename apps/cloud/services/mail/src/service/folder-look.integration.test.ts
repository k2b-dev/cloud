import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { redis, sql } from "@k2b/cloud";
import { jetstreamManager } from "@nats-io/jetstream";
import type { NatsConnection } from "@nats-io/transport-node";
import { connectTestNats, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { imapSmtpConnector } from "./connectors";
import { type CheckedMailbox, useCheckedMailboxes } from "./folder-look-fixture";
import { replaceProviderConnection } from "./provider-connections";
import * as leases from "./provider-operation-lock";
import { takeFolderSyncActivity } from "./sync-activity";
import {
  enqueueFolderReconciliation,
  enqueueFolderSync,
  lookIntoFolders,
  runSyncFolderJob,
  startFolderSyncRuntime,
  stopFolderSyncRuntime,
  submitDueFolderSyncs,
} from "./sync-runtime";

const EVERY_FOLDER = 100_000;

const waitFor = async (ready: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> => {
  const deadline = performance.now() + timeoutMs;
  while (!(await ready())) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
};

const requestKey = (mailbox: CheckedMailbox, path: string): string => `mail:sync-requested:${mailbox.folders.get(path)}`;

suiteFor(
  "database",
  "nats",
  "valkey",
)("mail looks into quiet folders", () => {
  const server = useCheckedMailboxes();

  beforeEach(() => {
    server.statuses.length = 0;
    Object.assign(server, {
      answerMs: 1,
      listMs: null,
      connectionLimit: Number.POSITIVE_INFINITY,
      refused: 0,
      listStatus: true,
      withoutCondstore: false,
      onStatus: null,
      onAnswered: null,
    });
    takeFolderSyncActivity();
  });

  /** Looks into the folders and returns the paths that went to jobs of their own. No worker runs these jobs. */
  const look = async (mailbox: CheckedMailbox): Promise<string[]> => {
    for (const path of mailbox.folders.keys()) await redis.del(requestKey(mailbox, path));
    await lookIntoFolders({ remoteResourceId: mailbox.resourceId, folderIds: [...mailbox.folders.values()] });
    const paths = [...mailbox.folders.keys()];
    const requested = await redis.mget(...paths.map((path) => requestKey(mailbox, path)));
    return paths.filter((_path, index) => requested[index] != null);
  };
  /** Runs the folder's job until it asks for no continuation. */
  const runJob = async (mailbox: CheckedMailbox, path: string): Promise<void> => {
    for (let again = true; again; ) {
      again = false;
      await runSyncFolderJob({
        input: { folderId: mailbox.folders.get(path)!, remoteResourceId: mailbox.resourceId },
        heartbeat: async () => undefined,
        resubmit: () => {
          again = true;
        },
      });
    }
  };
  const health = async (mailbox: CheckedMailbox) => {
    const [row] = await sql<{ health: string; health_reason: string | null }[]>`
      SELECT health, health_reason FROM mail.mailboxes WHERE id = ${mailbox.mailboxId}::uuid
    `;
    return row!;
  };
  const statesOf = async (mailbox: CheckedMailbox): Promise<string[]> => {
    const rows = await sql<{ sync_status: string }[]>`
      SELECT DISTINCT sync_status FROM mail.folders WHERE remote_resource_id = ${mailbox.resourceId}::uuid
    `;
    return rows.map((row) => row.sync_status).sort();
  };

  // Mailboxes of other tests stay out of the way: a folder someone just asked for is not due.
  const onlyDue = async (...mailboxes: CheckedMailbox[]): Promise<void> => {
    const due = new Set(mailboxes.flatMap((mailbox) => [...mailbox.folders.values()]));
    for (const { id } of await sql<{ id: string }[]>`SELECT id FROM mail.folders`)
      if (due.has(id)) await redis.del(`mail:sync-recent:${id}`);
      else await redis.set(`mail:sync-recent:${id}`, "1");
  };

  // First, so that no job of another test writes to the broker while the budget is counted.
  describe("with the job queue", () => {
    let nats: NatsConnection;
    beforeAll(async () => {
      nats = await connectTestNats();
      await startFolderSyncRuntime();
    });
    afterAll(async () => {
      await stopFolderSyncRuntime();
      await nats.close();
    });

    const streams = async (ids?: string[]) => {
      const found: Array<{ name: string; written: number; held: string }> = [];
      for await (const { config, state } of (await jetstreamManager(nats)).streams.list()) {
        const metadata = config.metadata ?? {};
        if (metadata["sync.namespace"] !== process.env.SYNC_NAMESPACE || (ids && !ids.includes(metadata["sync.id"] ?? ""))) continue;
        found.push({ name: config.name, written: state.last_seq, held: `${state.messages} entries, ${state.num_subjects ?? 0} subjects` });
      }
      return found;
    };
    const entriesWritten = async (): Promise<number> =>
      (await streams(["mail:sync-folder", "mail:look-folders", "mail:remote-resource-sync"])).reduce(
        (sum, stream) => sum + stream.written,
        0,
      );

    // The guard of #7077: what a quiet mailbox costs the broker does not grow with its folders.
    test("quiet folders cost the broker a few entries per mailbox, not per folder", async () => {
      const small = await server.connect("budget-small", { folders: 2 });
      const large = await server.connect("budget-large", { folders: 24 });
      await onlyDue(small, large);
      const before = await entriesWritten();
      expect(await submitDueFolderSyncs(EVERY_FOLDER)).toHaveLength(26);
      await waitFor(() => server.checked(small).length >= 2 && server.checked(large).length >= 24, "every folder's look");
      // fixed wait: the broker confirms the end of the jobs shortly after their last look.
      await Bun.sleep(500);
      const written = (await entriesWritten()) - before;
      expect(written).toBeGreaterThan(0);
      expect(written, "broker entries for one round of two quiet mailboxes").toBeLessThanOrEqual(2 * 10);
      expect(new Set(server.checked(large)).size).toBe(24);
    });

    // The broker keeps an entry for every job key it has ever seen, so a key per round adds up.
    test("the broker holds as much after 30 rounds as after 10", async () => {
      const mailbox = await server.connect("rounds", { folders: 2 });
      await onlyDue(mailbox);
      const held = async () => Object.fromEntries((await streams()).map((stream) => [stream.name, stream.held]));
      let after10: Record<string, string> = {};
      for (let round = 1; round <= 30; round += 1) {
        let unchanged = 0;
        const looked = (): boolean => {
          unchanged += takeFolderSyncActivity().batches.unchanged ?? 0;
          return unchanged >= 2;
        };
        // A look that is just ending takes no new request, as in production, where the next one comes a
        // minute later.
        while (!looked()) {
          await submitDueFolderSyncs(EVERY_FOLDER);
          await waitFor(looked, `round ${round}`, 1_000).catch(() => undefined);
        }
        if (round % 10 !== 0) continue;
        if (round > 10) {
          await waitFor(async () => Bun.deepEquals(await held(), after10), `the broker to hold as much after round ${round}`);
          continue;
        }
        // fixed wait: the broker frees the key of a job shortly after its last look.
        await Bun.sleep(1_000);
        after10 = await held();
      }
      expect(Object.keys(after10).length).toBeGreaterThan(0);
    }, 60_000);

    for (const listStatus of [true, false])
      test(`new mail and flags in a folder no push connection watches arrive with the next round, ${listStatus ? "with" : "without"} a common command`, async () => {
        server.listStatus = listStatus;
        const mailbox = await server.connect(`unwatched-${listStatus}`, { folders: 12 });
        await onlyDue(mailbox);
        const message = server.deliver(mailbox, "Folder-7");
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(async () => (await server.stored(mailbox, "Folder-7")).length === 1, "the message");
        expect(await server.stored(mailbox, "Folder-7")).toEqual([message]);
        expect(server.statuses.filter((status) => !status.look && status.account === mailbox.account).map((status) => status.path)).toEqual(
          expect.arrayContaining(["Folder-7"]),
        );
        server.markRead(mailbox, "Folder-7");
        // One by one, the folders behind the message have jobs. While one of them waits, the scheduler
        // takes only one folder of the mailbox into a round (`boundDueFolders`).
        const checked = () => new Set(server.statuses.filter((status) => status.account === mailbox.account).map((status) => status.path));
        await waitFor(() => checked().size === mailbox.folders.size, "the check of every folder");
        // fixed wait: the look and the last job end shortly after their answer; a request during them would join them.
        await Bun.sleep(1_000);
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(async () => (await server.storedRead(mailbox, "Folder-7")) === 1, "the flag");
      }, 30_000);

    test("a folder job that is woken while it ends goes on without the next round", async () => {
      const mailbox = await server.connect("woken", { folders: 4 });
      await onlyDue(mailbox);
      const message = server.deliver(mailbox, "INBOX");
      const { lock } = await leases.acquireProviderLease({
        resource: mailbox.resourceId,
        waiter: "command:move",
        priority: "command",
        ttlMs: 60_000,
      });
      const woken = leases.providerLeaseWaiterWoken;
      let released = false;
      const asking = spyOn(leases, "providerLeaseWaiterWoken").mockImplementation(async (resource, waiter) => {
        const answer = await woken(resource, waiter);
        if (resource === mailbox.resourceId && !released) {
          released = true;
          // The action ends between the last question of the job and its end.
          await leases.releaseProviderLease(lock!);
        }
        return answer;
      });
      try {
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(async () => (await server.stored(mailbox, "INBOX")).length === 1, "the message");
        expect(released).toBe(true);
        expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
      } finally {
        asking.mockRestore();
      }
    }, 30_000);

    test("a request for a folder during a look is not lost", async () => {
      const mailbox = await server.connect("request", { folders: 4 });
      await onlyDue(mailbox);
      let message = "";
      server.onAnswered = async (account, path) => {
        if (account !== mailbox.account || path !== "" || message) return;
        // The look already has its answer for this folder, so only the request brings the message.
        message = server.deliver(mailbox, "Folder-2");
        await enqueueFolderSync(mailbox.folders.get("Folder-2")!, { awaited: true });
      };
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(async () => (await server.stored(mailbox, "Folder-2")).length === 1, "the message");
      expect(await server.stored(mailbox, "Folder-2")).toEqual([message]);
      await redis.del(`mail:sync-awaited:${mailbox.folders.get("Folder-2")}`);
    });

    // Two are enough on a server that push already takes one connection from: the look or the work.
    test("a server that allows two connections refuses none, and its mailbox stays healthy", async () => {
      server.connectionLimit = 2;
      server.answerMs = 25;
      const mailbox = await server.connect("limit", { folders: 6, drafts: true });
      await onlyDue(mailbox);
      const messages = [server.deliver(mailbox, "INBOX"), server.deliver(mailbox, "Folder-3")];
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(async () => (await server.stored(mailbox, "Folder-3")).length === 1, "the message in the last folder");
      expect([...(await server.stored(mailbox, "INBOX")), ...(await server.stored(mailbox, "Folder-3"))]).toEqual(messages);
      expect(server.statuses.filter((status) => status.look && status.account === mailbox.account).length).toBeGreaterThan(0);
      expect(server.refused).toBe(0);
      expect(await health(mailbox)).toEqual({ health: "active", health_reason: null });
    }, 30_000);

    test("a silent server takes nothing from a healthy one, and its folder jobs find out", async () => {
      const silent = await server.connect("silent", { folders: 3 });
      const healthy = await server.connect("healthy", { folders: 3 });
      await onlyDue(silent, healthy);
      const never = Promise.withResolvers<void>();
      const jobAsked = Promise.withResolvers<void>();
      server.onStatus = async (account) => {
        if (account !== silent.account) return;
        if (server.statuses.at(-1)?.look) await never.promise;
        jobAsked.resolve();
        throw Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" });
      };
      const message = server.deliver(healthy, "Folder-1");
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(async () => (await server.stored(healthy, "Folder-1")).length === 1, "the healthy mailbox", 15_000);
      expect(await server.stored(healthy, "Folder-1")).toEqual([message]);
      expect(await health(silent)).toEqual({ health: "active", health_reason: null });
      await jobAsked.promise;
      await waitFor(async () => (await leases.providerBreakerOpenForMs(silent.resourceId)) > 0, "the pause of the silent server");
      await waitFor(async () => (await health(silent)).health === "degraded", "the failure to show");
      // While the server is left alone, nobody looks either.
      const asked = server.checked(silent).length;
      const silentIds = new Set(silent.folders.values());
      expect((await submitDueFolderSyncs(EVERY_FOLDER)).filter((id) => silentIds.has(id))).toEqual([]);
      expect(server.checked(silent)).toHaveLength(asked);
      never.resolve();
    }, 45_000);
  });

  test("a look at quiet folders submits nothing and moves only the time of the last sync", async () => {
    const mailbox = await server.connect("quiet", { folders: 5 });
    await sql`UPDATE mail.remote_resources SET last_sync_at = now() - interval '5 minutes' WHERE id = ${mailbox.resourceId}::uuid`;
    const state = async () => {
      const [row] = await sql<{ fence: string; run: string | null; fresh: boolean }[]>`
        SELECT current_fence_token::text AS fence, sync_run_id::text AS run, last_sync_at > now() - interval '1 minute' AS fresh
        FROM mail.remote_resources WHERE id = ${mailbox.resourceId}::uuid
      `;
      return row!;
    };
    const before = await state();
    expect(await look(mailbox)).toEqual([]);
    expect(await state()).toEqual({ ...before, fresh: true });
    expect(takeFolderSyncActivity().batches).toEqual({ unchanged: 5 });
  });

  test("an action gets the mailbox at once while a look waits for its server, and a look needs no lease", async () => {
    const mailbox = await server.connect("action", { folders: 4 });
    const acquired = spyOn(leases, "acquireProviderLease");
    let wait = Number.POSITIVE_INFINITY;
    let turn: leases.ProviderLeaseTurn | undefined;
    server.onAnswered = async () => {
      if (turn) return;
      const asked = performance.now();
      turn = await leases.acquireProviderLease({
        resource: mailbox.resourceId,
        waiter: "command:move",
        priority: "command",
        ttlMs: 60_000,
      });
      wait = performance.now() - asked;
    };
    try {
      expect(await look(mailbox)).toEqual([]);
      expect(turn?.lock).not.toBeNull();
      expect(wait).toBeLessThan(1_000);
      // The action still holds the mailbox: the next look goes on beside it.
      expect(await look(mailbox)).toEqual([]);
      expect(acquired).toHaveBeenCalledTimes(1);
    } finally {
      acquired.mockRestore();
      if (turn?.lock) await leases.releaseProviderLease(turn.lock);
    }
  });

  for (const listStatus of [true, false])
    test(`a folder the server refuses goes to its own job alone, ${listStatus ? "with" : "without"} a common command`, async () => {
      server.listStatus = listStatus;
      const mailbox = await server.connect(`refused-${listStatus}`, { folders: 6 });
      server.onStatus = (_account, path) => {
        if (path === "Folder-3") throw Object.assign(new Error("Command failed"), { responseStatus: "NO" });
      };
      expect(await look(mailbox)).toEqual(["Folder-3"]);
      expect(new Set(server.checked(mailbox))).toEqual(new Set(mailbox.folders.keys()));
      // The look records nothing; the folder's own job does.
      expect(await health(mailbox)).toEqual({ health: "active", health_reason: null });
      expect(await statesOf(mailbox)).toEqual(["current"]);
    });

  test("folders that a job of their own has to check get one without a question", async () => {
    const mailbox = await server.connect("own", { folders: 6, drafts: true });
    const id = (path: string) => mailbox.folders.get(path)!;
    await redis.set(`mail:sync-awaited:${id("Folder-1")}`, "1");
    await sql`UPDATE mail.folders SET envelope_cursor = envelope_cursor || '{"lastFullReconcileAt":"2026-01-01T00:00:00Z"}'::jsonb WHERE id = ${id("Folder-2")}::uuid`;
    await sql`UPDATE mail.folders SET envelope_cursor = envelope_cursor || '{"highestModseq":null}'::jsonb WHERE id = ${id("Folder-3")}::uuid`;
    try {
      expect(await look(mailbox)).toEqual(["Drafts", "Folder-1", "Folder-2", "Folder-3"]);
    } finally {
      await redis.del(`mail:sync-awaited:${id("Folder-1")}`);
    }
    const plain = await server.connect("no-condstore", { folders: 3 });
    await sql`UPDATE mail.folders SET envelope_cursor = envelope_cursor || '{"highestModseq":null}'::jsonb WHERE remote_resource_id = ${plain.resourceId}::uuid`;
    server.statuses.length = 0;
    expect(await look(plain)).toEqual([...plain.folders.keys()]);
    expect(server.checked(plain)).toEqual([]);
  });

  test("while folder jobs of an earlier round wait, no look takes a connection beside theirs", async () => {
    const mailbox = await server.connect("backlog", { folders: 4 });
    const take = (waiter: string) => leases.acquireProviderLease({ resource: mailbox.resourceId, waiter, priority: "sync", ttlMs: 60_000 });
    const { lock } = await take("sync-folder:running");
    try {
      await take("sync-folder:waiting");
      expect(await look(mailbox)).toEqual([...mailbox.folders.keys()]);
      expect(server.checked(mailbox)).toEqual([]);
    } finally {
      if (lock) await leases.releaseProviderLease(lock);
    }
  });

  test("a look that cannot reach the server gives every folder to its job and shows nothing itself", async () => {
    const mailbox = await server.connect("unreachable", { folders: 4 });
    server.onStatus = () => {
      throw Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" });
    };
    expect(await look(mailbox)).toEqual([...mailbox.folders.keys()]);
    expect(await health(mailbox)).toEqual({ health: "active", health_reason: null });
    expect(await leases.providerBreakerOpenForMs(mailbox.resourceId)).toBe(0);
    // After a pause, the folder jobs try the server, one mailbox at a time; a look does not.
    await leases.recordProviderFailure(mailbox.resourceId, Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" }));
    await leases.resetProviderBreaker(mailbox.resourceId);
    server.onStatus = null;
    server.statuses.length = 0;
    expect(await look(mailbox)).toEqual([...mailbox.folders.keys()]);
    expect(server.checked(mailbox)).toEqual([]);
  });

  // Where a change can fall while a look runs: `before` the server is asked, after its `answered`, or
  // around the confirmation of the stored state (`confirming`).
  for (const step of ["before", "answered", "confirming"] as const)
    for (const by of ["the server", "a folder job", "a push"] as const)
      test(`a change by ${by} ${step === "before" ? "before the server is asked" : step === "answered" ? "after the server answered" : "during the confirmation"} is there after the next round, once`, async () => {
        const mailbox = await server.connect(`step-${step}-${by.replaceAll(" ", "-")}`, { folders: 3 });
        const path = "Folder-1";
        let messages: string[] = [];
        if (by === "a push") {
          messages = [server.deliver(mailbox, path)];
          await runJob(mailbox, path);
          expect(await server.stored(mailbox, path)).toEqual(messages);
        }
        let changed = false;
        const change = async () => {
          if (changed) return;
          changed = true;
          if (by === "a push") {
            server.removeAll(mailbox, path);
            messages = [];
            await enqueueFolderReconciliation(mailbox.folders.get(path)!, 1);
            return;
          }
          messages = [server.deliver(mailbox, path)];
          if (by === "a folder job") await runJob(mailbox, path);
        };
        if (step === "before") server.onStatus = async (_account, asked) => (asked === "INBOX" ? change() : undefined);
        if (step === "answered") server.onAnswered = async (_account, asked) => (asked === "" ? change() : undefined);
        const deepEquals = Bun.deepEquals;
        let confirming: Promise<void> | undefined;
        const compared =
          step === "confirming"
            ? spyOn(Bun, "deepEquals").mockImplementation((...values: Parameters<typeof deepEquals>) => {
                confirming ??= change();
                return deepEquals(...values);
              })
            : null;
        try {
          const first = await look(mailbox);
          compared?.mockRestore();
          await confirming;
          server.onStatus = null;
          server.onAnswered = null;
          // What changed in what Mail stores or what the server had said never counts as unchanged.
          if (step !== "confirming" && !(step === "answered" && by === "the server")) expect(first).toEqual([path]);
          for (const submitted of first) await runJob(mailbox, submitted);
          for (const submitted of await look(mailbox)) await runJob(mailbox, submitted);
          expect(await server.stored(mailbox, path)).toEqual(messages);
          expect(await look(mailbox)).toEqual([]);
        } finally {
          compared?.mockRestore();
        }
      });

  test("a new password during a look leaves its request to verify the mailbox, and no folder job", async () => {
    const mailbox = await server.connect("password", { folders: 4 });
    server.deliver(mailbox, "Folder-2");
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(server.verification(mailbox.account));
    let replaced: Awaited<ReturnType<typeof replaceProviderConnection>> | undefined;
    server.onAnswered = async (_account, path) => {
      if (path !== "") return;
      replaced = await replaceProviderConnection({
        context: server.context,
        connectionId: mailbox.connectionId,
        input: { ...server.connectionInput(mailbox.account), secret: { kind: "password", password: "another-fixture-secret" } },
      });
    };
    try {
      expect(await look(mailbox)).toEqual([]);
    } finally {
      verify.mockRestore();
    }
    expect(replaced?.ok).toBeTrue();
    expect(await health(mailbox)).toEqual({
      health: "connection_required",
      health_reason: "Provider credentials changed; verify the remote resource again",
    });
    expect(await statesOf(mailbox)).toEqual(["current"]);
    // Nothing is asked with the old password any more.
    server.onAnswered = null;
    server.statuses.length = 0;
    expect(await look(mailbox)).toEqual([]);
    expect(server.checked(mailbox)).toEqual([]);
  });

  // Folder jobs wait for the look, so it must be over soon on any server; `main` had no such wait.
  test("a look does not wait for a server that is slow with the common command", async () => {
    server.listMs = 15_000;
    const mailbox = await server.connect("slow-list", { folders: 6 });
    const started = performance.now();
    expect(await look(mailbox)).toEqual([...mailbox.folders.keys()].slice(1));
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(await health(mailbox)).toEqual({ health: "active", health_reason: null });
  });

  test("a look on a server that is slow with every folder is over soon, and the others get their jobs", async () => {
    server.listStatus = false;
    server.answerMs = 200;
    const mailbox = await server.connect("slow", { folders: 40 });
    const started = performance.now();
    const submitted = await look(mailbox);
    expect(performance.now() - started).toBeLessThan(3_000);
    // The folders in front are answered for; every one behind them has a job.
    expect(submitted.length).toBeGreaterThan(0);
    expect(submitted.length).toBeLessThan(40);
    expect(submitted).toEqual([...mailbox.folders.keys()].slice(-submitted.length));
  });

  test("one by one, a look ends with the first changed folder, so its message waits for no other", async () => {
    server.listStatus = false;
    const mailbox = await server.connect("changed", { folders: 12 });
    const paths = [...mailbox.folders.keys()];
    server.deliver(mailbox, paths[4]!);
    server.deliver(mailbox, paths[8]!);
    expect(await look(mailbox)).toEqual(paths.slice(4));
    expect(server.statuses.filter((status) => status.look && status.account === mailbox.account).map((status) => status.path)).toEqual(
      paths.slice(0, 5),
    );
  });

  // A slow mailbox needs more than a minute for a round, so a folder that changes places waits up to two rounds.
  test("the folder jobs are queued one after the other in the order of the scheduler", async () => {
    server.withoutCondstore = true;
    const mailbox = await server.connect("order", { folders: 6 });
    const send = redis.send.bind(redis);
    const events: string[] = [];
    const paths = new Map([...mailbox.folders.keys()].map((path) => [requestKey(mailbox, path), path]));
    const sending = spyOn(redis, "send").mockImplementation(async (command, values) => {
      const path = command === "SET" ? paths.get(String(values[0])) : undefined;
      if (!path) return send(command, values);
      events.push(`${path} begins`);
      // The first folder takes longest, so jobs that are queued together would overtake it.
      await Bun.sleep(path === "INBOX" ? 50 : 1);
      events.push(`${path} ends`);
      return send(command, values);
    });
    try {
      expect(await look(mailbox)).toEqual([...mailbox.folders.keys()]);
    } finally {
      sending.mockRestore();
    }
    expect(events).toEqual([...mailbox.folders.keys()].flatMap((path) => [`${path} begins`, `${path} ends`]));
  });

  test("work that connects during a look goes on where the server allows no connection beside it", async () => {
    server.connectionLimit = 2;
    const mailbox = await server.connect("beside", { folders: 4 });
    const message = server.deliver(mailbox, "Folder-1");
    const listing = Promise.withResolvers<void>();
    server.onStatus = (_account, path) => {
      if (path === "INBOX") listing.resolve();
    };
    server.listMs = 15_000;
    const looking = look(mailbox);
    await listing.promise;
    await runJob(mailbox, "Folder-1");
    expect(await server.stored(mailbox, "Folder-1")).toEqual([message]);
    expect(await health(mailbox)).toEqual({ health: "active", health_reason: null });
    await looking;
  });

  test("a mailbox whose folders were only looked into has room for all of them in the next round", async () => {
    const mailbox = await server.connect("room", { folders: 12 });
    await onlyDue(mailbox);
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      expect(await look(mailbox)).toEqual([]);
      clock.mockReturnValue(now + 60_000);
      const { lock } = await leases.acquireProviderLease({
        resource: mailbox.resourceId,
        waiter: "command:x",
        priority: "command",
        ttlMs: 60_000,
      });
      await leases.acquireProviderLease({ resource: mailbox.resourceId, waiter: "sync-folder:waiting", priority: "sync", ttlMs: 60_000 });
      // Eleven folders beside the Inbox; twelve were served, one waits.
      expect(await submitDueFolderSyncs(EVERY_FOLDER)).toHaveLength(12);
      await leases.releaseProviderLease(lock!);
    } finally {
      clock.mockRestore();
    }
  });
});
