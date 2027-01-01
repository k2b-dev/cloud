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

  /** Looks into the folders and returns the paths of those that need a job of their own. */
  const look = async (mailbox: CheckedMailbox): Promise<string[]> => {
    const unchanged = await lookIntoFolders([...mailbox.folders.values()].map((id) => ({ id, remote_resource_id: mailbox.resourceId })));
    return [...mailbox.folders].filter(([, id]) => !unchanged.has(id)).map(([path]) => path);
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

    const entriesWritten = async (): Promise<number> => {
      const ids = ["mail:sync-folder", "mail:remote-resource-sync"];
      let written = 0;
      for await (const { config, state } of (await jetstreamManager(nats)).streams.list())
        if (config.metadata?.["sync.namespace"] === process.env.SYNC_NAMESPACE && ids.includes(config.metadata?.["sync.id"] ?? ""))
          written += state.last_seq;
      return written;
    };
    /** Runs `work` and returns the folders whose jobs were queued, in that order, once `count` of them were. */
    const queuedBy = async (work: () => Promise<unknown>, count: number, onQueued?: (queued: string[]) => void): Promise<string[]> => {
      const send = redis.send.bind(redis);
      const queued: string[] = [];
      const sending = spyOn(redis, "send").mockImplementation(async (command, values) => {
        const key = String(values[0]);
        if (command === "SET" && key.startsWith("mail:sync-requested:")) {
          queued.push(key.slice("mail:sync-requested:".length));
          onQueued?.(queued);
        }
        return send(command, values);
      });
      try {
        await work();
        await waitFor(() => queued.length >= count, `${count} folder jobs`);
      } finally {
        sending.mockRestore();
      }
      return queued;
    };
    const lookedInto = (mailbox: CheckedMailbox): boolean =>
      server.statuses.some((status) => status.look && status.account === mailbox.account);

    /**
     * Every wait for more than one folder job of a mailbox. A wake-up that falls into the end of a job gets
     * lost, and its line stands still until the scheduler wakes it with the next round (#6781). After a look
     * the line is woken once more, but that wake-up can get lost too.
     */
    const waitForJobs = async (mailbox: CheckedMailbox, ready: () => Promise<boolean> | boolean, what: string): Promise<void> => {
      const nextRound = setInterval(() => void leases.wakeParkedProviderWaiter(mailbox.resourceId), 2_000);
      try {
        await waitFor(ready, what);
      } finally {
        clearInterval(nextRound);
      }
    };

    // The guard of #7077: what a quiet mailbox costs the broker does not grow with its folders.
    test("quiet folders cost the broker nothing", async () => {
      const small = await server.connect("budget-small", { folders: 2 });
      const large = await server.connect("budget-large", { folders: 24 });
      await onlyDue(small, large);
      const before = await entriesWritten();
      expect(await submitDueFolderSyncs(EVERY_FOLDER)).toHaveLength(26);
      expect(new Set(server.checked(large)).size).toBe(24);
      expect(new Set(server.checked(small)).size).toBe(2);
      // fixed wait: a job that was queued after all would write until then.
      await Bun.sleep(500);
      expect((await entriesWritten()) - before, "broker entries for one round of two quiet mailboxes").toBe(0);
    });

    // Few folder jobs run at once, so a folder queued before an Inbox makes the mail in that Inbox late.
    test("the Inboxes of all mailboxes are queued before any other folder, also behind a slow look", async () => {
      const mailboxes: CheckedMailbox[] = [];
      for (const label of ["first-1", "first-2", "first-slow"]) mailboxes.push(await server.connect(label, { folders: 4 }));
      for (const mailbox of mailboxes) for (const path of mailbox.folders.keys()) server.deliver(mailbox, path);
      await onlyDue(...mailboxes);
      // The last mailbox gets no answer until the folders of the others are queued, or for a while.
      const others = Promise.withResolvers<void>();
      server.onStatus = async (account) => {
        if (account === mailboxes[2]!.account && server.statuses.at(-1)?.look) await Promise.race([others.promise, Bun.sleep(100)]);
      };
      let due: string[] = [];
      const queued = await queuedBy(
        async () => {
          due = await submitDueFolderSyncs(EVERY_FOLDER);
        },
        12,
        (soFar) => soFar.length === 8 && others.resolve(),
      );
      const inboxes = mailboxes.map((mailbox) => mailbox.folders.get("INBOX")!);
      expect(queued.slice(0, 3).sort()).toEqual(inboxes.sort());
      // The others follow in the order of the scheduler, which goes across the mailboxes.
      expect(queued.slice(0, 12)).toEqual(due);
      for (const mailbox of mailboxes)
        await waitForJobs(mailbox, async () => (await server.stored(mailbox, "Folder-3")).length === 1, "the messages");
    }, 45_000);

    test("nobody looks while a mailbox got through fewer folders in the last minute than are due, and every Inbox stays first", async () => {
      const large = await server.connect("behind-large", { folders: 14 });
      const small = await server.connect("behind-small", { folders: 3 });
      const largeIds = [...large.folders.values()];
      let served = 13;
      const get = redis.get.bind(redis);
      const serving = spyOn(redis, "get").mockImplementation(async (key) =>
        String(key).startsWith(`mail:sync-served:{${large.resourceId}}`) ? String(served) : get(key),
      );
      // The jobs of one round may still run in the next one, and only what they got through counts here.
      const waiting = spyOn(leases, "providerLeaseWaiterCount").mockResolvedValue(0);
      await redis.del("mail:sync-behind");
      try {
        await onlyDue(large);
        expect((await queuedBy(() => submitDueFolderSyncs(EVERY_FOLDER), 14)).sort()).toEqual(largeIds.sort());
        expect(lookedInto(large)).toBe(false);

        // The looks into other mailboxes would take time from its jobs, so all folders get theirs, in the order of the scheduler.
        await onlyDue(large, small);
        server.deliver(small, "INBOX");
        let due: string[] = [];
        const beside = await queuedBy(async () => {
          due = await submitDueFolderSyncs(EVERY_FOLDER);
        }, 17);
        const inboxes = [large, small].map((mailbox) => mailbox.folders.get("INBOX")!);
        expect(beside.slice(0, 2).sort()).toEqual(inboxes.sort());
        expect(beside.slice(0, 17)).toEqual(due);
        expect([lookedInto(large), lookedInto(small)]).toEqual([false, false]);

        // Once in ten minutes a run looks all the same: folders that are too many for a minute of jobs may be few for a
        // look. No job of the mailbox that is behind starts before the looks are over, so every Inbox still comes first.
        await onlyDue(large, small);
        for (const mailbox of [large, small]) for (const path of mailbox.folders.keys()) server.deliver(mailbox, path);
        await redis.set("mail:sync-behind", String(Date.now() - 11 * 60_000));
        server.listMs = 200;
        const tried = await queuedBy(async () => {
          due = await submitDueFolderSyncs(EVERY_FOLDER);
        }, 17);
        server.listMs = null;
        expect([lookedInto(large), lookedInto(small)]).toEqual([true, true]);
        expect(tried.slice(0, 17)).toEqual(due);
        expect(tried.slice(0, 2).sort()).toEqual(inboxes);
        server.statuses.length = 0;
        await onlyDue(large);
        await queuedBy(() => submitDueFolderSyncs(EVERY_FOLDER), 14);
        expect(lookedInto(large)).toBe(false);

        // A minute in which it got through all of them brings the looks back.
        served = 14;
        await submitDueFolderSyncs(EVERY_FOLDER);
        expect(lookedInto(large)).toBe(true);
      } finally {
        waiting.mockRestore();
        serving.mockRestore();
      }
      // They would run on into the next test.
      await waitForJobs(
        large,
        async () => (await leases.providerLeaseWaiterCount(large.resourceId, "sync-folder:")) === 0,
        "the folder jobs",
      );
    }, 60_000);

    for (const missing of ["the common command", "CONDSTORE"])
      test(`a server without ${missing} is asked by folder jobs alone`, async () => {
        if (missing === "CONDSTORE") server.withoutCondstore = true;
        else server.listStatus = false;
        const mailbox = await server.connect(`no-${missing.split(" ").at(-1)}`, { folders: 4 });
        await onlyDue(mailbox);
        // Nobody waits for looks that can spare nothing.
        const looked = spyOn(leases, "providerBreakerRemembers");
        const asked = spyOn(imapSmtpConnector, "getFolderStatuses");
        asked.mockClear();
        try {
          expect(await queuedBy(() => submitDueFolderSyncs(EVERY_FOLDER), 4)).toHaveLength(4);
          expect(asked).not.toHaveBeenCalled();
          expect(looked).not.toHaveBeenCalled();
        } finally {
          looked.mockRestore();
        }
        await waitForJobs(mailbox, () => new Set(server.checked(mailbox)).size === 4, "the check of every folder");
      });

    test("a run that stops during its looks fails and queues nothing, so it comes again with the same folders", async () => {
      const mailbox = await server.connect("stops", { folders: 4 });
      await onlyDue(mailbox);
      const message = server.deliver(mailbox, "Folder-2");
      // Only this mailbox: a stop waits for the folder jobs that run.
      server.onStatus = (account) => (account === mailbox.account ? new Promise(() => undefined) : undefined);
      const cursor = await redis.get("mail:sync-due:folder-cursor");
      const run = submitDueFolderSyncs(EVERY_FOLDER).catch((error: Error) => error.message);
      await waitFor(() => lookedInto(mailbox), "the look");
      await stopFolderSyncRuntime();
      try {
        expect(await run).toBe("Mail is stopping");
        expect(await redis.get(requestKey(mailbox, "Folder-2"))).toBeNull();
        expect(await redis.get("mail:sync-due:folder-cursor")).toBe(cursor);
        expect(server.connections(mailbox)).toBe(1);
      } finally {
        server.onStatus = null;
        await startFolderSyncRuntime();
      }
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(async () => (await server.stored(mailbox, "Folder-2")).length === 1, "the message");
      expect(await server.stored(mailbox, "Folder-2")).toEqual([message]);
    }, 30_000);

    test("two runs at the same time open one connection for a look", async () => {
      const mailbox = await server.connect("two-runs", { folders: 3 });
      await onlyDue(mailbox);
      server.answerMs = 100;
      await Promise.all([submitDueFolderSyncs(EVERY_FOLDER), submitDueFolderSyncs(EVERY_FOLDER)]);
      expect(server.statuses.filter((status) => status.look && status.path === "INBOX")).toHaveLength(1);
      await waitFor(() => new Set(server.checked(mailbox)).size === 3, "the check of every folder");
    });

    test("a new password during a look leaves its request to verify the mailbox, and no folder job", async () => {
      const mailbox = await server.connect("password", { folders: 4 });
      await onlyDue(mailbox);
      server.deliver(mailbox, "Folder-2");
      const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(server.verification(mailbox.account));
      let replaced: Awaited<ReturnType<typeof replaceProviderConnection>> | undefined;
      server.onAnswered = async () => {
        replaced = await replaceProviderConnection({
          context: server.context,
          connectionId: mailbox.connectionId,
          input: { ...server.connectionInput(mailbox.account), secret: { kind: "password", password: "another-fixture-secret" } },
        });
      };
      try {
        expect(await queuedBy(() => submitDueFolderSyncs(EVERY_FOLDER), 0)).toEqual([]);
      } finally {
        verify.mockRestore();
      }
      expect(replaced?.ok).toBeTrue();
      expect(await health(mailbox)).toEqual({
        health: "connection_required",
        health_reason: "Provider credentials changed; verify the remote resource again",
      });
      expect(await statesOf(mailbox)).toEqual(["current"]);
    });

    for (const listStatus of [true, false])
      test(`new mail and flags in a folder no push connection watches arrive with the next round, ${listStatus ? "with" : "without"} a common command`, async () => {
        server.listStatus = listStatus;
        const mailbox = await server.connect(`unwatched-${listStatus}`, { folders: 12 });
        await onlyDue(mailbox);
        const message = server.deliver(mailbox, "Folder-7");
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitForJobs(mailbox, async () => (await server.stored(mailbox, "Folder-7")).length === 1, "the message");
        expect(await server.stored(mailbox, "Folder-7")).toEqual([message]);
        expect(server.statuses.filter((status) => !status.look && status.account === mailbox.account).map((status) => status.path)).toEqual(
          expect.arrayContaining(["Folder-7"]),
        );
        server.markRead(mailbox, "Folder-7");
        // Without the common command, every folder has a job. While one of them waits, the scheduler
        // takes only one folder of the mailbox into a round (`boundDueFolders`).
        const checked = () => new Set(server.statuses.filter((status) => status.account === mailbox.account).map((status) => status.path));
        await waitForJobs(mailbox, () => checked().size === mailbox.folders.size, "the check of every folder");
        // fixed wait: the last job ends shortly after its answer; a request during it would join it.
        await Bun.sleep(1_000);
        // If a minute ended meanwhile, what it served would bound the next round.
        for (const key of await redis.keys(`mail:sync-served:{${mailbox.resourceId}}:*`)) await redis.del(key);
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitForJobs(mailbox, async () => (await server.storedRead(mailbox, "Folder-7")) === 1, "the flag");
      }, 30_000);

    // Only folder jobs run here, so a text that is there can only have come with its message.
    test("a message that a look finds appears with its text, like one that a folder job finds by itself", async () => {
      const appears = async (listStatus: boolean) => {
        server.listStatus = listStatus;
        const mailbox = await server.connect(`text-${listStatus}`, { folders: 4 });
        await onlyDue(mailbox);
        server.deliver(mailbox, "Folder-2");
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitForJobs(mailbox, async () => (await server.stored(mailbox, "Folder-2")).length > 0, "the message");
        const rows = await sql<{ status: string; attempt: number; text: string | null; loads: number; events: number }[]>`
          SELECT message.hydration_status AS status, message.hydration_attempt AS attempt, message.plain_text AS text,
            (SELECT count(*)::int FROM mail.hydration_work work WHERE work.mailbox_id = message.mailbox_id AND work.job_id IS NOT NULL) AS loads,
            (SELECT count(*)::int FROM events.outbox WHERE app_id = 'mail' AND kind = 'event' AND payload->'subject'->>'id' = message.short_id) AS events
          FROM mail.message_contents message
          WHERE message.mailbox_id = ${mailbox.mailboxId}::uuid
        `;
        const jobs = new Set(
          server.statuses.filter((status) => !status.look && status.account === mailbox.account).map((status) => status.path),
        );
        return { rows: [...rows], looked: lookedInto(mailbox), jobs: [...jobs] };
      };
      const found = await appears(true);
      expect(found).toEqual({
        rows: [{ status: "complete", attempt: 1, text: expect.stringMatching(/^Text\s*$/), loads: 0, events: 1 }],
        looked: true,
        jobs: ["Folder-2"],
      });
      const alone = await appears(false);
      expect(alone.looked).toBe(false);
      expect(alone.rows).toEqual(found.rows);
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
      server.onAnswered = async (account) => {
        if (account !== mailbox.account || message) return;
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
      await waitForJobs(mailbox, async () => (await server.stored(mailbox, "Folder-3")).length === 1, "the message in the last folder");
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

  test("a folder the server refuses goes to its own job alone", async () => {
    const mailbox = await server.connect("refused", { folders: 6 });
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
      await onlyDue(mailbox);
      await submitDueFolderSyncs(EVERY_FOLDER);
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
        if (step === "answered") server.onAnswered = change;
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
          if (step !== "confirming" && !(step === "answered" && by === "the server")) expect(first).toContain(path);
          for (const submitted of first) await runJob(mailbox, submitted);
          for (const submitted of await look(mailbox)) await runJob(mailbox, submitted);
          expect(await server.stored(mailbox, path)).toEqual(messages);
          expect(await look(mailbox)).toEqual([]);
        } finally {
          compared?.mockRestore();
        }
      });

  // Folder jobs wait for the looks, so they must be over soon on any server; `main` had no such wait.
  test("a look does not wait for a server that is slow with the common command", async () => {
    server.listMs = 15_000;
    const mailbox = await server.connect("slow-list", { folders: 6 });
    const started = performance.now();
    expect(await look(mailbox)).toEqual([...mailbox.folders.keys()]);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(await health(mailbox)).toEqual({ health: "active", health_reason: null });
  });

  test("looks that run out of time say so once an hour, with counts and times and no names", async () => {
    const silent = await server.connect("silent-look", { folders: 3 });
    const healthy = await server.connect("healthy-look", { folders: 2 });
    const folders = [silent, healthy].flatMap((mailbox) =>
      [...mailbox.folders.values()].map((id) => ({ id, remote_resource_id: mailbox.resourceId })),
    );
    const never = Promise.withResolvers<void>();
    server.onAnswered = (account) => (account === silent.account ? never.promise : undefined);
    await redis.del("mail:look-overrun-logged");
    const output = spyOn(console, "log").mockImplementation(() => undefined);
    try {
      for (let round = 0; round < 2; round += 1) expect(await lookIntoFolders(folders)).toEqual(new Set(healthy.folders.values()));
      expect(output.mock.calls.filter(([source]) => source === "[mail:sync]")).toEqual([
        [
          "[mail:sync]",
          "Mail ran out of time while it looked into folders; their own jobs check them",
          {
            limitMs: 800,
            mailboxes: 2,
            unfinishedMailboxes: 1,
            unfinishedFolders: 3,
            duringRead: 0,
            duringServer: 1,
            duringConfirm: 0,
            slowestReadMs: expect.any(Number),
            slowestServerMs: expect.any(Number),
            slowestConfirmMs: expect.any(Number),
          },
        ],
      ]);
      const remaining = await redis.pttl("mail:look-overrun-logged");
      expect(remaining).toBeGreaterThan(3_500_000);
      expect(remaining).toBeLessThanOrEqual(3_600_000);
    } finally {
      output.mockRestore();
      never.resolve();
    }
  }, 15_000);

  test("work that connects during a look goes on where the server allows no connection beside it", async () => {
    server.connectionLimit = 2;
    const mailbox = await server.connect("beside", { folders: 4 });
    const message = server.deliver(mailbox, "Folder-1");
    server.listMs = 15_000;
    const looking = look(mailbox);
    await waitFor(() => server.connections(mailbox) === 2, "the connection of the look");
    await runJob(mailbox, "Folder-1");
    expect(server.refused).toBeGreaterThan(0);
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
