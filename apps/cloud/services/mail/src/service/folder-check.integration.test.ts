import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { redis, sql } from "@k2b/cloud";
import { jetstreamManager } from "@nats-io/jetstream";
import type { NatsConnection } from "@nats-io/transport-node";
import { connectTestNats, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { imapSmtpConnector } from "./connectors";
import { type CheckedMailbox, useCheckedMailboxes } from "./folder-check-fixture";
import * as folderChecks from "./folder-check-queue";
import * as hydrationWork from "./hydration-work";
import * as providerLeases from "./provider-operation-lock";
import { takeFolderSyncActivity } from "./sync-activity";
import {
  enqueueFolderSync,
  FOLDER_CHECK_CONCURRENCY,
  runFolderCheckJob,
  runSyncFolderJob,
  startFolderSyncRuntime,
  startHydrationRuntime,
  stopFolderSyncRuntime,
  stopHydrationRuntime,
  submitDueFolderSyncs,
} from "./sync-runtime";

const suite = suiteFor("database", "nats", "valkey");
const EVERY_FOLDER = 100_000;

const waitFor = async (ready: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> => {
  const deadline = performance.now() + timeoutMs;
  while (!(await ready())) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
};

const syncStates = async (mailbox: CheckedMailbox): Promise<Record<string, string>> => {
  const rows = await sql<{ name: string; sync_status: string }[]>`
    SELECT name, sync_status FROM mail.folders WHERE remote_resource_id = ${mailbox.resourceId}::uuid ORDER BY name
  `;
  return Object.fromEntries(rows.map((row) => [row.name, row.sync_status]));
};
const mailboxHealth = async (mailbox: CheckedMailbox): Promise<string> => {
  const [row] = await sql<{ health: string }[]>`SELECT health FROM mail.mailboxes WHERE id = ${mailbox.mailboxId}::uuid`;
  return row!.health;
};
const hasOwnJob = async (mailbox: CheckedMailbox, path: string): Promise<boolean> =>
  (await redis.get(`mail:sync-job:${mailbox.folders.get(path)}`)) !== null;

suite("mail folder checks", () => {
  const server = useCheckedMailboxes();

  beforeEach(() => {
    server.statuses.length = 0;
    server.answerMs = 1;
    server.onStatus = null;
    server.withoutCondstore = false;
    takeFolderSyncActivity();
  });
  afterEach(() => {
    setSystemTime();
  });

  /** What the history and the running synchronizations of the mailbox show. */
  const runs = async (mailbox: CheckedMailbox): Promise<string[]> => {
    const rows = await sql<{ state: string }[]>`
      SELECT state FROM mail.sync_runs WHERE remote_resource_id = ${mailbox.resourceId}::uuid
      UNION ALL SELECT state FROM mail.active_sync_runs WHERE remote_resource_id = ${mailbox.resourceId}::uuid
    `;
    return rows.map((row) => row.state).sort();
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

    /** Entries ever written to the streams of these @k2b/sync resources. */
    const entriesWritten = async (ids: string[]): Promise<number> => {
      const manager = await jetstreamManager(nats);
      let entries = 0;
      for await (const stream of manager.streams.list()) {
        const metadata = stream.config.metadata ?? {};
        if (metadata["sync.namespace"] === process.env.SYNC_NAMESPACE && ids.includes(metadata["sync.id"] ?? ""))
          entries += stream.state.last_seq;
      }
      return entries;
    };
    // Mailboxes of other tests stay out of the way: a folder someone just asked for is not due.
    const onlyDue = async (...mailboxes: CheckedMailbox[]): Promise<void> => {
      const due = new Set(mailboxes.flatMap((mailbox) => [...mailbox.folders.values()]));
      for (const { id } of await sql<{ id: string }[]>`SELECT id FROM mail.folders`)
        if (due.has(id)) await redis.del(`mail:sync-recent:${id}`);
        else await redis.set(`mail:sync-recent:${id}`, "1");
    };
    const settled = async (mailbox: CheckedMailbox): Promise<boolean> =>
      (await redis.send("HGET", [`mail:folder-check:{${mailbox.resourceId}}:job`, "ended"])) !== "0";

    // The guard of #7077: what a quiet mailbox costs the broker does not grow with its folders.
    test("quiet folders cost the broker a few entries per mailbox, not per folder", async () => {
      const small = await server.connect("budget-small", { folders: 2 });
      const large = await server.connect("budget-large", { folders: 24 });
      await onlyDue(small, large);
      const streams = ["mail:sync-folder", "mail:check-folders", "mail:remote-resource-sync"];
      const before = await entriesWritten(streams);
      const due = await submitDueFolderSyncs(EVERY_FOLDER);
      expect(due).toHaveLength(26);
      await waitFor(
        async () =>
          server.checked(small).length >= 2 && server.checked(large).length >= 24 && (await settled(small)) && (await settled(large)),
        "every folder's check",
      );
      // fixed wait: the broker confirms the end of the jobs shortly after their last look.
      await Bun.sleep(300);
      expect(server.checked(small)).toHaveLength(2);
      expect(server.checked(large)).toHaveLength(24);
      const written = (await entriesWritten(streams)) - before;
      expect(written).toBeGreaterThan(0);
      expect(written, "broker entries for one round of two quiet mailboxes").toBeLessThanOrEqual(2 * 10);
    });

    // The broker keeps an entry for every job key it has ever seen, so a key per round adds up.
    test("the broker holds as much after 30 rounds as after 10", async () => {
      const mailbox = await server.connect("rounds", { folders: 2 });
      await onlyDue(mailbox);
      const held = async (): Promise<Record<string, string>> => {
        const streams: Record<string, string> = {};
        for await (const { config, state } of (await jetstreamManager(nats)).streams.list())
          if (config.metadata?.["sync.namespace"] === process.env.SYNC_NAMESPACE)
            streams[config.name] = `${state.messages} entries, ${state.num_subjects ?? 0} subjects`;
        return streams;
      };
      let after10: Record<string, string> = {};
      for (let round = 1; round <= 30; round += 1) {
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(async () => server.checked(mailbox).length === 2 * round && (await settled(mailbox)), `round ${round}`);
        if (round % 10 !== 0) continue;
        // fixed wait: the broker confirms the end of the job shortly after its last look.
        await Bun.sleep(300);
        if (round === 10) after10 = await held();
        else expect(await held(), `after round ${round}`).toEqual(after10);
      }
      expect(Object.keys(after10).length).toBeGreaterThan(0);
    }, 60_000);

    test("mail that waits in many mailboxes is imported for as many folders at once as there are folder jobs", async () => {
      const mailboxes: CheckedMailbox[] = [];
      for (let index = 0; index < 8; index += 1) mailboxes.push(await server.connect(`import-${index}`, { folders: 3 }));
      await onlyDue(...mailboxes);
      for (const mailbox of mailboxes) for (const path of mailbox.folders.keys()) server.deliver(mailbox, path);
      // Long enough that every mailbox has something to import meanwhile.
      server.answerMs = 50;
      const imports = { now: 0, most: 0, all: 0 };
      const fetchMail = imapSmtpConnector.fetchEnvelopeBatch;
      const fetching = spyOn(imapSmtpConnector, "fetchEnvelopeBatch");
      const answer = fetching.getMockImplementation() ?? fetchMail;
      fetching.mockImplementation(async (...request) => {
        imports.now += 1;
        imports.all += 1;
        imports.most = Math.max(imports.most, imports.now);
        try {
          return await answer(...request);
        } finally {
          imports.now -= 1;
        }
      });
      try {
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(async () => {
          const folders = mailboxes.flatMap((mailbox) => [...mailbox.folders.keys()].map((path) => server.stored(mailbox, path)));
          return (await Promise.all(folders)).every((messages) => messages.length === 1);
        }, "every message");
      } finally {
        fetching.mockImplementation(answer);
      }
      expect(imports.all).toBe(24);
      expect(imports.most).toBeLessThanOrEqual(providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY);
    }, 30_000);

    test("mail servers that take long to answer do not hold back new mail of another mailbox", async () => {
      server.withoutCondstore = true;
      const slow: CheckedMailbox[] = [];
      // One more than a process runs folder jobs at once.
      for (let index = 0; index <= providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY; index += 1)
        slow.push(await server.connect(`slow-${index}`, { folders: 2 }));
      const mailbox = await server.connect("beside-slow", { folders: 2 });
      const answers = Promise.withResolvers<void>();
      server.onStatus = (account) => (account === mailbox.account ? undefined : answers.promise);
      try {
        await onlyDue(...slow);
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(() => slow.every((box) => server.checked(box).length === 1), "every slow server");
        const message = server.deliver(mailbox, "Folder-1");
        await onlyDue(mailbox);
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(async () => (await server.stored(mailbox, "Folder-1")).length === 1, "the message", 5_000);
        expect(await server.stored(mailbox, "Folder-1")).toEqual([message]);
        // None of the slow servers has answered yet.
        expect(slow.map((box) => server.checked(box).length)).toEqual(slow.map(() => 1));
      } finally {
        answers.resolve();
      }
      await waitFor(async () => (await Promise.all(slow.map(settled))).every(Boolean), "the slow servers");
    }, 30_000);

    test("folders of a mailbox that other work holds for long wait in their own jobs and ask the broker for nothing more", async () => {
      const mailbox = await server.connect("held-long", { folders: 12 });
      await onlyDue(mailbox);
      const { lock } = await providerLeases.acquireProviderLease({
        resource: mailbox.resourceId,
        waiter: "command:long",
        priority: "command",
        ttlMs: 60_000,
      });
      const streams = ["mail:sync-folder", "mail:check-folders", "mail:remote-resource-sync"];
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(
        async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "sync-folder:")) === 12 && (await settled(mailbox)),
        "every folder in line",
      );
      // fixed wait: the broker confirms the end of the jobs shortly after their last look.
      await Bun.sleep(300);
      const before = await entriesWritten(streams);
      // fixed wait: the test measures what is written while nothing can start.
      await Bun.sleep(4_000);
      expect((await entriesWritten(streams)) - before).toBe(0);
      expect(server.checked(mailbox)).toEqual([]);
      const free = performance.now();
      await providerLeases.releaseProviderLease(lock!);
      await waitFor(() => server.checked(mailbox).length > 0, "the first folder");
      expect(performance.now() - free).toBeLessThan(2_000);
      expect(server.checked(mailbox)[0]).toBe("INBOX");
      await waitFor(() => new Set(server.checked(mailbox)).size === 12, "every folder");
    }, 30_000);

    test("new mail in a mailbox that other work keeps taking comes with the first turn that is free", async () => {
      const mailbox = await server.connect("always-held", { folders: 3 });
      await onlyDue(mailbox);
      const message = server.deliver(mailbox, "INBOX");
      const ask = (waiter: string, priority: providerLeases.ProviderLeasePriority) =>
        providerLeases.acquireProviderLease({ resource: mailbox.resourceId, waiter, priority, ttlMs: 60_000 });
      const { lock } = await ask("command:long", "command");
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(
        async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "sync-folder:")) === 3,
        "the folders in line",
      );
      expect((await ask("hydrate:test", "background")).lock).toBeNull();
      await providerLeases.releaseProviderLease(lock!);
      let bodies: Awaited<ReturnType<typeof ask>>;
      do {
        await Bun.sleep(20);
        bodies = await ask("hydrate:test", "background");
      } while (!bodies.lock);
      expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
      await providerLeases.releaseProviderLease(bodies.lock);
    }, 30_000);

    test("the Inbox is imported before the check goes on, and quiet folders do not interrupt the check", async () => {
      const mailbox = await server.connect("handover-order", { folders: 16 });
      await onlyDue(mailbox);
      const changed = ["INBOX", ...Array.from({ length: 8 }, (_, index) => `Folder-${index + 3}`)];
      for (const path of changed) server.deliver(mailbox, path);
      const acquire = providerLeases.acquireProviderLease;
      let turns = 0;
      const acquired = spyOn(providerLeases, "acquireProviderLease").mockImplementation(async (params) => {
        const taken = await acquire(params);
        if (taken.lock && params.waiter.startsWith(providerLeases.FOLDER_CHECK_WAITER_PREFIX)) turns += 1;
        return taken;
      });
      let lookedAtBeforeInbox = 0;
      const fetching = spyOn(imapSmtpConnector, "fetchEnvelopeBatch");
      const answer = fetching.getMockImplementation()!;
      fetching.mockImplementation(async (config, request) => {
        if (request.folderPath === "INBOX") lookedAtBeforeInbox = new Set(server.checked(mailbox)).size;
        return answer(config, request);
      });
      try {
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(
          async () => (await Promise.all(changed.map((path) => server.stored(mailbox, path)))).every((stored) => stored.length === 1),
          "every message",
        );
        await waitFor(() => settled(mailbox), "the check");
      } finally {
        fetching.mockImplementation(answer);
        acquired.mockRestore();
      }
      expect(new Set(server.checked(mailbox)).size).toBe(16);
      expect(lookedAtBeforeInbox).toBeLessThanOrEqual(3);
      // One for each folder with mail, one for the rest, and one more if a job was slow to start.
      expect(turns).toBeLessThanOrEqual(changed.length + 2);
    }, 40_000);

    test("a mailbox whose mail waits for a place among the folder jobs stays free for a person's action", async () => {
      const importing: CheckedMailbox[] = [];
      for (let index = 0; index < providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY; index += 1)
        importing.push(await server.connect(`places-taken-${index}`, { folders: 1 }));
      const mailbox = await server.connect("waits-for-place", { folders: 4 });
      const accounts = new Set(importing.map((box) => box.account));
      const goesOn = Promise.withResolvers<void>();
      const started = new Set<string>();
      const fetching = spyOn(imapSmtpConnector, "fetchEnvelopeBatch");
      const answer = fetching.getMockImplementation()!;
      fetching.mockImplementation(async (config, request) => {
        if (accounts.has(config.username)) {
          started.add(config.username);
          await goesOn.promise;
        }
        return answer(config, request);
      });
      try {
        for (const box of importing) server.deliver(box, "INBOX");
        await onlyDue(...importing);
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(() => started.size === importing.length, "every place to be taken");
        for (const path of mailbox.folders.keys()) server.deliver(mailbox, path);
        await onlyDue(mailbox);
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(async () => (await hasOwnJob(mailbox, "Folder-3")) && (await settled(mailbox)), "the check");
        const { lock } = await providerLeases.acquireProviderLease({
          resource: mailbox.resourceId,
          waiter: "command:test",
          priority: "command",
          ttlMs: 60_000,
        });
        expect(lock).not.toBeNull();
        await providerLeases.releaseProviderLease(lock!);
        expect(await server.stored(mailbox, "INBOX")).toEqual([]);
      } finally {
        goesOn.resolve();
        fetching.mockImplementation(answer);
      }
      const paths = [...mailbox.folders.keys()];
      await waitFor(
        async () => (await Promise.all(paths.map((path) => server.stored(mailbox, path)))).every((stored) => stored.length === 1),
        "every message",
      );
    }, 30_000);

    test("a folder the check hands over while that folder's last job is just ending is still imported", async () => {
      const mailbox = await server.connect("handover-at-end", { folders: 1 });
      await onlyDue(mailbox);
      const inbox = mailbox.folders.get("INBOX")!;
      const send = redis.send.bind(redis);
      let message = "";
      const sent = spyOn(redis, "send").mockImplementation(async (command: string, args: string[]) => {
        const reply = await send(command, args);
        // The job's last look for a request found none. It ends only after the check handed the folder over.
        if (command === "EVAL" && args[3] === `mail:sync-job:${inbox}` && Number(reply) === 1 && !message) {
          message = server.deliver(mailbox, "INBOX");
          await redis.del(`mail:sync-recent:${inbox}`);
          await submitDueFolderSyncs(EVERY_FOLDER);
          await waitFor(async () => (await redis.get(`mail:sync-requested:${inbox}`)) !== null, "the handover");
          await waitFor(() => settled(mailbox), "the check");
        }
        return reply;
      });
      try {
        await enqueueFolderSync(inbox, { trigger: "command", remoteResourceId: mailbox.resourceId });
        await waitFor(async () => (await server.stored(mailbox, "INBOX")).length === 1, "the message", 10_000);
      } finally {
        sent.mockRestore();
      }
      expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
    }, 30_000);

    test("new mail in a folder no push connection watches arrives with the next round", async () => {
      const mailbox = await server.connect("unwatched", { folders: 6 });
      await onlyDue(mailbox);
      const message = server.deliver(mailbox, "Folder-5");
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(async () => (await server.stored(mailbox, "Folder-5")).length === 1, "the message");
      expect(await server.stored(mailbox, "Folder-5")).toEqual([message]);
    });

    test("a folder that becomes due between a check's last look and the end of its job is checked", async () => {
      const mailbox = await server.connect("job-end", { folders: 2 });
      await onlyDue(mailbox);
      const close = folderChecks.closeFolderCheck;
      let message = "";
      const closed = spyOn(folderChecks, "closeFolderCheck").mockImplementation(async (resource, checkId) => {
        const ended = await close(resource, checkId);
        // The job found nothing left. It still runs, so the broker still holds its key.
        if (ended && resource === mailbox.resourceId && !message) {
          message = server.deliver(mailbox, "Folder-1");
          await submitDueFolderSyncs(EVERY_FOLDER);
        }
        return ended;
      });
      try {
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(async () => (await server.stored(mailbox, "Folder-1")).length === 1, "the message");
      } finally {
        closed.mockRestore();
      }
      expect(await server.stored(mailbox, "Folder-1")).toEqual([message]);
    });

    test("a request for one folder is not lost when that folder's last job is just ending", async () => {
      const mailbox = await server.connect("request-at-end", { folders: 1 });
      const inbox = mailbox.folders.get("INBOX")!;
      const send = redis.send.bind(redis);
      let message = "";
      const sent = spyOn(redis, "send").mockImplementation(async (command: string, args: string[]) => {
        const reply = await send(command, args);
        // The job's last look for a request found none and removed the job's mark.
        if (command === "EVAL" && args[3] === `mail:sync-job:${inbox}` && Number(reply) === 1 && !message) {
          message = server.deliver(mailbox, "INBOX");
          await enqueueFolderSync(inbox, { pushed: true, trigger: "push", remoteResourceId: mailbox.resourceId });
        }
        return reply;
      });
      try {
        await enqueueFolderSync(inbox, { trigger: "command", remoteResourceId: mailbox.resourceId });
        await waitFor(async () => (await server.stored(mailbox, "INBOX")).length === 1, "the message", 8_000);
      } finally {
        sent.mockRestore();
      }
      expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
    });

    test("a folder someone asks for during a check comes next, and the check goes on after it", async () => {
      const mailbox = await server.connect("asked-during", { folders: 20 });
      await onlyDue(mailbox);
      server.onStatus = async (account, path) => {
        if (account !== mailbox.account || path !== "INBOX") return;
        server.onStatus = null;
        server.deliver(mailbox, "Folder-19");
        await enqueueFolderSync(mailbox.folders.get("Folder-19")!, { trigger: "command", remoteResourceId: mailbox.resourceId });
        // The folder's job asked for the lease and waits.
        await waitFor(
          async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "sync-folder:")) === 1,
          "the folder's job in line",
        );
      };
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(async () => (await settled(mailbox)) && new Set(server.checked(mailbox)).size === 20, "every folder");
      expect(server.checked(mailbox).slice(0, 2)).toEqual(["INBOX", "Folder-19"]);
      // Its own job looked at it: once whether it changed, and once more to import, as ever.
      expect(server.checked(mailbox).filter((path) => path === "Folder-19")).toHaveLength(2);
      expect(await server.stored(mailbox, "Folder-19")).toHaveLength(1);
    });

    test("a check goes on with the folders left when Mail stops in the middle of it", async () => {
      const mailbox = await server.connect("stops", { folders: 8 });
      await onlyDue(mailbox);
      const message = server.deliver(mailbox, "Folder-7");
      let stopping: Promise<void> | null = null;
      server.onStatus = (account, path) => {
        if (account === mailbox.account && path !== "INBOX") stopping ??= stopFolderSyncRuntime();
      };
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(() => stopping !== null, "the stop");
      await stopping;
      const before = new Set(server.checked(mailbox));
      expect(before.size).toBe(2);
      server.statuses.length = 0;
      await startFolderSyncRuntime();
      await waitFor(() => settled(mailbox), "the folders left");
      // The folder that was being checked was finished before Mail stopped, so none is checked twice.
      const after = new Set(server.checked(mailbox));
      expect([...before, ...after].sort()).toEqual([...mailbox.folders.keys()].sort());
      await waitFor(async () => (await server.stored(mailbox, "Folder-7")).length === 1, "the message");
      expect(await server.stored(mailbox, "Folder-7")).toEqual([message]);
    });

    test("a refused folder recovers through its own job", async () => {
      const mailbox = await server.connect("recovers", { folders: 3 });
      await onlyDue(mailbox);
      const message = server.deliver(mailbox, "Folder-1");
      let refused = 0;
      server.onStatus = (account, path) => {
        if (account !== mailbox.account || path !== "Folder-1" || refused > 0) return;
        refused += 1;
        throw Object.assign(new Error("Command failed"), { responseStatus: "NO", responseText: "Try again later" });
      };
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(async () => (await server.stored(mailbox, "Folder-1")).length === 1, "the retry");
      await waitFor(async () => !(await hasOwnJob(mailbox, "Folder-1")), "the end of the folder's job");
      expect(refused).toBe(1);
      expect(await server.stored(mailbox, "Folder-1")).toEqual([message]);
      expect(await syncStates(mailbox)).toEqual({ INBOX: "current", "Folder-1": "current", "Folder-2": "current" });
    });

    test("with more mailboxes than places, every Inbox is checked before any other folder", async () => {
      const mailboxes: CheckedMailbox[] = [];
      for (let index = 0; index <= FOLDER_CHECK_CONCURRENCY; index += 1)
        mailboxes.push(await server.connect(`many-${index}`, { folders: 3 }));
      await onlyDue(...mailboxes);
      await submitDueFolderSyncs(EVERY_FOLDER);
      const own = () => server.statuses.filter((status) => mailboxes.some((mailbox) => mailbox.account === status.account));
      await waitFor(() => own().length === mailboxes.length * 3, "every folder");
      expect(
        own()
          .slice(0, mailboxes.length)
          .every((status) => status.path === "INBOX"),
      ).toBeTrue();
    });
  });

  // Here no worker runs: each test runs the turns of the mailbox's check job itself, so it decides
  // what happens between two steps.
  describe("one turn at a time", () => {
    // Bodies of new messages would take turns with the check and make its turns uneven.
    let bodies: { mockRestore(): void };
    beforeAll(async () => {
      bodies = spyOn(hydrationWork, "publishPendingHydrationWork").mockResolvedValue(undefined);
      await startHydrationRuntime();
    });
    afterAll(async () => {
      await stopHydrationRuntime();
      bodies.mockRestore();
    });

    const addDue = (mailbox: CheckedMailbox, paths = [...mailbox.folders.keys()]): Promise<string> =>
      folderChecks.addDueFolders(
        mailbox.resourceId,
        paths.map((path) => ({ id: mailbox.folders.get(path)!, inbox: path === "INBOX" })),
      );

    /** Runs one turn; `next` is the turn the job asked for, or `null` when the job ended. */
    const turn = async (mailbox: CheckedMailbox, checkId: string, input: { inboxOnly?: boolean } = {}) => {
      const asked: { next: { delayMs: number; inboxOnly: boolean } | null } = { next: null };
      const summary = await runFolderCheckJob({
        input: { remoteResourceId: mailbox.resourceId, checkId, ...input },
        heartbeat: async () => undefined,
        resubmit: (resubmit) => {
          asked.next = { delayMs: resubmit?.delayMs ?? 0, inboxOnly: (resubmit?.input ?? input).inboxOnly === true };
        },
      });
      return { summary, next: asked.next };
    };

    /** Runs turns until the job ends: one that finds something to import gives the mailbox back. */
    const round = async (mailbox: CheckedMailbox, checkId: string) => {
      const total = { turns: 0, folders: 0, failed: 0, imported: 0 };
      for (;;) {
        const { summary, next } = await turn(mailbox, checkId);
        total.turns += 1;
        for (const count of ["folders", "failed", "imported"] as const) total[count] += summary[count];
        if (!next) return total;
        if (total.turns > mailbox.folders.size) throw new Error("The check does not end");
      }
    };

    /** Runs the folder's own job, which the check left it to. */
    const ownJob = async (mailbox: CheckedMailbox, path: string) => {
      expect(await hasOwnJob(mailbox, path)).toBeTrue();
      return runSyncFolderJob({
        input: { folderId: mailbox.folders.get(path)!, remoteResourceId: mailbox.resourceId, changed: true },
        heartbeat: async () => undefined,
        resubmit: () => undefined,
      });
    };

    const holdLease = async (mailbox: CheckedMailbox, waiter = "command:test") => {
      const held = await providerLeases.acquireProviderLease({
        resource: mailbox.resourceId,
        waiter,
        priority: "command",
        ttlMs: 60_000,
      });
      if (!held.lock) throw new Error("The provider lease was not free");
      return held.lock;
    };

    test("one lease covers the due folders, the Inbox first, up to one with new mail, which goes to its own job", async () => {
      const mailbox = await server.connect("one-lease", { folders: 5 });
      const message = server.deliver(mailbox, "Folder-3");
      const acquire = spyOn(providerLeases, "acquireProviderLease");
      try {
        const checkId = await addDue(mailbox, ["Folder-1", "Folder-2", "Folder-3", "Folder-4", "INBOX"]);
        expect(await round(mailbox, checkId)).toEqual({ turns: 2, folders: 5, failed: 0, imported: 0 });
        expect(acquire.mock.calls.filter(([params]) => params.resource === mailbox.resourceId)).toHaveLength(2);
      } finally {
        acquire.mockRestore();
      }
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2", "Folder-3", "Folder-4"]);
      await ownJob(mailbox, "Folder-3");
      expect(await server.stored(mailbox, "Folder-3")).toEqual([message]);
      // The folder was asked twice in all, as by a folder job that looks first and then imports.
      expect(server.checked(mailbox).filter((path) => path === "Folder-3")).toHaveLength(2);
      expect(takeFolderSyncActivity().batches).toEqual({ unchanged: 4, committed: 1 });
    });

    // The three moments in which a folder may become due while its mailbox's check ends.
    for (const moment of ["while the last folder is checked", "before the lease is released", "after the lease was released"] as const) {
      test(`a folder that becomes due ${moment} is checked again`, async () => {
        const mailbox = await server.connect(`due-again-${moment.split(" ")[0]}`, { folders: 2 });
        const checkId = await addDue(mailbox);
        let message: string | null = null;
        const again = async (): Promise<void> => {
          if (message) return;
          message = server.deliver(mailbox, "Folder-1");
          // The running job answers for it: the scheduler's submit under this id starts no other.
          expect(await addDue(mailbox, ["Folder-1"])).toBe(checkId);
        };
        const release = providerLeases.releaseProviderLease;
        const releases = spyOn(providerLeases, "releaseProviderLease").mockImplementation(async (lock, next) => {
          const own = lock.resource === mailbox.resourceId;
          if (own && moment === "before the lease is released") await again();
          await release(lock, next);
          if (own && moment === "after the lease was released") await again();
        });
        // The server answered already, so this check of the folder does not see the message.
        const finish = folderChecks.finishDueFolder;
        const finished = spyOn(folderChecks, "finishDueFolder").mockImplementation(async (resource, folderId) => {
          if (moment === "while the last folder is checked" && folderId === mailbox.folders.get("Folder-1")) await again();
          await finish(resource, folderId);
        });
        try {
          let run = await turn(mailbox, checkId);
          if (moment !== "while the last folder is checked") {
            expect(run.next).toEqual({ delayMs: 0, inboxOnly: false });
            run = await turn(mailbox, checkId);
          }
          expect(run.next).toBeNull();
        } finally {
          finished.mockRestore();
          releases.mockRestore();
        }
        await ownJob(mailbox, "Folder-1");
        expect(await server.stored(mailbox, "Folder-1")).toEqual([message!]);
      });
    }

    test("a folder that becomes due after the job's last look belongs to a new job", async () => {
      const mailbox = await server.connect("new-job", { folders: 2 });
      const checkId = await addDue(mailbox);
      expect((await turn(mailbox, checkId)).next).toBeNull();
      const newCheckId = await addDue(mailbox, ["Folder-1"]);
      expect(newCheckId).not.toBe(checkId);
      // A late delivery of the job that ended leaves the new job its folders only while that runs.
      server.deliver(mailbox, "Folder-1");
      await turn(mailbox, newCheckId);
      await ownJob(mailbox, "Folder-1");
      expect(await server.stored(mailbox, "Folder-1")).toHaveLength(1);
      expect((await turn(mailbox, checkId)).summary.folders).toBe(0);
    });

    test("folders added, renamed or no longer chosen during a check are taken as they are when their turn comes", async () => {
      const mailbox = await server.connect("folder-changes", { folders: 4 });
      const checkId = await addDue(mailbox);
      server.onStatus = async (_account, path) => {
        if (path !== "INBOX") return;
        server.onStatus = null;
        await sql`UPDATE mail.folders SET selected_for_sync = false WHERE id = ${mailbox.folders.get("Folder-1")!}::uuid`;
        await sql`UPDATE mail.binding_folder_refs SET remote_path = 'Renamed' WHERE folder_id = ${mailbox.folders.get("Folder-2")!}::uuid`;
        await server.addFolders(mailbox, ["Renamed-target"]);
        await addDue(mailbox, ["Renamed-target"]);
      };
      const { summary } = await turn(mailbox, checkId);
      const asked = server.checked(mailbox);
      expect(asked).not.toContain("Folder-1");
      expect(asked).not.toContain("Folder-2");
      expect(asked).toEqual(expect.arrayContaining(["INBOX", "Renamed", "Folder-3", "Renamed-target"]));
      // Only the renamed folder failed here, because this server knows no folder of the new name.
      expect(summary).toMatchObject({ folders: 5, failed: 1 });
    });

    test("a check whose process stopped goes on with the folder it was at; the old process writes and starts nothing", async () => {
      const mailbox = await server.connect("taken-over", { folders: 4 });
      const checkId = await addDue(mailbox);
      const message = server.deliver(mailbox, "Folder-1");
      const stopped = Promise.withResolvers<void>();
      const goesOn = Promise.withResolvers<void>();
      server.onStatus = async (_account, path) => {
        if (path !== "Folder-1") return;
        server.onStatus = null;
        stopped.resolve();
        await goesOn.promise;
      };
      const locks: Array<NonNullable<providerLeases.ProviderLeaseTurn["lock"]>> = [];
      const acquire = providerLeases.acquireProviderLease;
      const acquired = spyOn(providerLeases, "acquireProviderLease").mockImplementation(async (params) => {
        const taken = await acquire(params);
        if (taken.lock) locks.push(taken.lock);
        return taken;
      });
      try {
        const old = turn(mailbox, checkId).then(
          () => "ended",
          (error: { code?: string }) => error.code,
        );
        await stopped.promise;
        // Its lease ran out while it stood still, and the job's next delivery goes to another process.
        await providerLeases.mailProviderOperationMutex().release(locks[0]!);
        server.statuses.length = 0;
        await round(mailbox, checkId);
        expect(server.checked(mailbox)).toEqual(["Folder-1", "Folder-2", "Folder-3"]);
        await ownJob(mailbox, "Folder-1");
        expect(await server.stored(mailbox, "Folder-1")).toEqual([message]);
        const newer = await holdLease(mailbox);
        const [before] = await sql<{ state: string }[]>`
          SELECT jsonb_agg(to_jsonb(folder) ORDER BY id)::text AS state FROM mail.folders folder
          WHERE remote_resource_id = ${mailbox.resourceId}::uuid
        `;
        const checkedBefore = server.checked(mailbox).length;
        await addDue(mailbox, ["Folder-2"]);
        setSystemTime(new Date(Date.now() + 3 * 60_000));
        goesOn.resolve();
        expect(await old).toBe("SYNC_LEASE_LOST");
        setSystemTime();
        const [after] = await sql<{ state: string }[]>`
          SELECT jsonb_agg(to_jsonb(folder) ORDER BY id)::text AS state FROM mail.folders folder
          WHERE remote_resource_id = ${mailbox.resourceId}::uuid
        `;
        expect(after!.state).toBe(before!.state);
        expect(server.checked(mailbox)).toHaveLength(checkedBefore);
        expect(await hasOwnJob(mailbox, "Folder-1")).toBeFalse();
        // The folder that is due stays with whoever holds the lease now, which is not given away.
        expect(await folderChecks.dueFolderCount(mailbox.resourceId)).toBe(1);
        expect(await providerLeases.mailProviderOperationMutex().extend(newer, { ttlMs: 60_000 })).toBeTrue();
        await providerLeases.releaseProviderLease(newer);
      } finally {
        goesOn.resolve();
        acquired.mockRestore();
      }
    });

    test("a check that lasts long renews its lease and its job before 40 of the lease's 120 seconds passed", async () => {
      const mailbox = await server.connect("long-check", { folders: 6 });
      const checkId = await addDue(mailbox);
      const mutex = providerLeases.mailProviderOperationMutex();
      const extend = spyOn(mutex, "extend");
      let heartbeats = 0;
      const start = Date.now();
      // Each folder takes 25 seconds of the clock.
      server.onStatus = () => {
        setSystemTime(new Date(start + server.statuses.length * 25_000));
      };
      try {
        await runFolderCheckJob({
          input: { remoteResourceId: mailbox.resourceId, checkId },
          heartbeat: async () => {
            heartbeats += 1;
          },
          resubmit: () => undefined,
        });
        // 150 seconds: renewed after every second folder, and never for one of them alone.
        expect(server.checked(mailbox)).toHaveLength(6);
        const renewals = extend.mock.calls.filter(([lock]) => lock.resource === mailbox.resourceId).length;
        expect(renewals).toBe(3);
        expect(heartbeats).toBe(renewals);
      } finally {
        extend.mockRestore();
      }
    });

    test("a folder the server refuses shows its failure alone and tries again in a job of its own", async () => {
      const mailbox = await server.connect("refused-folder", { folders: 4 });
      const message = server.deliver(mailbox, "Folder-3");
      server.onStatus = (_account, path) => {
        if (path === "Folder-2") throw Object.assign(new Error("Command failed"), { responseStatus: "NO", responseText: "Not allowed" });
      };
      const { summary, next } = await turn(mailbox, await addDue(mailbox));
      expect(next).toBeNull();
      expect(summary).toMatchObject({ folders: 4, failed: 1 });
      await ownJob(mailbox, "Folder-3");
      const states = await syncStates(mailbox);
      expect(states).toMatchObject({ INBOX: "current", "Folder-1": "current", "Folder-3": "current" });
      const failures = await sql<{ folder_id: string }[]>`
        SELECT stats ->> 'folderId' AS folder_id FROM mail.sync_runs
        WHERE remote_resource_id = ${mailbox.resourceId}::uuid AND state = 'failed'
      `;
      expect(failures).toEqual([{ folder_id: mailbox.folders.get("Folder-2")! }]);
      expect(await server.stored(mailbox, "Folder-3")).toEqual([message]);
      expect(await hasOwnJob(mailbox, "Folder-2")).toBeTrue();
      expect(await hasOwnJob(mailbox, "Folder-1")).toBeFalse();
      // Until that job is done, the scheduler asks it instead of the mailbox's check.
      takeFolderSyncActivity();
      const due = await submitDueFolderSyncs(EVERY_FOLDER);
      expect(due).toContain(mailbox.folders.get("Folder-2")!);
      expect(await folderChecks.dropDueFolders(mailbox.resourceId)).not.toContain(mailbox.folders.get("Folder-2")!);
      expect(await redis.get(`mail:sync-requested:${mailbox.folders.get("Folder-2")}`)).toBe("1");
    });

    test("a server that stops answering is asked once; the folders left show it and are due again after the pause", async () => {
      const mailbox = await server.connect("silent-server", { folders: 5 });
      server.onStatus = (_account, path) => {
        if (path === "Folder-2") throw Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" });
      };
      const checkId = await addDue(mailbox);
      const first = await turn(mailbox, checkId);
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2"]);
      expect(await providerLeases.providerBreakerOpenForMs(mailbox.resourceId)).toBeGreaterThan(0);
      expect(first.next).not.toBeNull();
      const second = await turn(mailbox, checkId);
      expect(second.next).toBeNull();
      expect(second.summary).toMatchObject({ folders: 0, unreachable: 2 });
      // No further connection attempt during the pause, as with one job per folder.
      expect(server.checked(mailbox)).toHaveLength(3);
      const states = await syncStates(mailbox);
      expect(states).toMatchObject({ INBOX: "current", "Folder-1": "current", "Folder-3": "degraded", "Folder-4": "degraded" });
      expect(await mailboxHealth(mailbox)).toBe("degraded");
      expect(await submitDueFolderSyncs(EVERY_FOLDER)).not.toContain(mailbox.folders.get("INBOX")!);
      await providerLeases.recordProviderReachable(mailbox.resourceId);
      expect(await submitDueFolderSyncs(EVERY_FOLDER)).toEqual(
        expect.arrayContaining([mailbox.folders.get("INBOX")!, mailbox.folders.get("Folder-3")!]),
      );
      server.onStatus = null;
      const recovered = await turn(mailbox, await addDue(mailbox));
      expect(recovered.summary.failed).toBe(0);
      expect(await syncStates(mailbox)).toMatchObject({ "Folder-3": "current", "Folder-4": "current" });
      expect(await mailboxHealth(mailbox)).toBe("active");
    });

    const timedOut = () => Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" });
    /** The mail server timed out this often in a row, and the last pause has ended: the next job probes it. */
    const comesBack = async (mailbox: CheckedMailbox, timeouts = 1): Promise<void> => {
      for (let count = 0; count < timeouts; count += 1) await providerLeases.recordProviderFailure(mailbox.resourceId, timedOut());
      await providerLeases.resetProviderBreaker(mailbox.resourceId);
    };

    test("a mailbox whose server is back lets the next mailbox try after its first folder", async () => {
      const [first, second] = [await server.connect("back-first", { folders: 4 }), await server.connect("back-second", { folders: 1 })];
      await comesBack(first);
      await comesBack(second);
      const askSecond = () =>
        providerLeases.acquireProviderLease({ resource: second.resourceId, waiter: "command:test", priority: "command", ttlMs: 60_000 });
      const got: Record<string, boolean> = {};
      server.onStatus = async (account, path) => {
        if (account !== first.account || path === "Folder-3") return;
        const { lock } = await askSecond();
        got[path] = lock !== null;
        if (lock) await providerLeases.releaseProviderLease(lock);
        await comesBack(second);
      };
      const { summary, next } = await turn(first, await addDue(first));
      expect(next).toBeNull();
      expect(summary).toMatchObject({ folders: 4, failed: 0 });
      // One process tries one such server at a time, until that one answered.
      expect(got).toEqual({ INBOX: false, "Folder-1": true, "Folder-2": true });
    });

    test("a mailbox whose server is still not well tries one folder, then the next mailbox may try", async () => {
      const [first, second] = [await server.connect("unwell-first", { folders: 3 }), await server.connect("unwell-second", { folders: 1 })];
      await comesBack(first);
      await comesBack(second);
      server.onStatus = (_account, path) => {
        if (path === "INBOX") throw Object.assign(new Error("Connection refused"), { code: "ECONNREFUSED" });
      };
      const checkId = await addDue(first);
      const { summary, next } = await turn(first, checkId);
      expect(summary).toMatchObject({ folders: 1, failed: 1 });
      expect(next!.delayMs).toBeGreaterThan(0);
      await providerLeases.releaseProviderLease(await holdLease(second));
      expect((await turn(first, checkId)).summary).toMatchObject({ folders: 2, failed: 0 });
    });

    test("a timeout after folders that were answered starts with the first pause again", async () => {
      const mailbox = await server.connect("one-more-timeout", { folders: 6 });
      await comesBack(mailbox, 5);
      server.onStatus = (_account, path) => {
        if (path === "Folder-3") throw timedOut();
      };
      await turn(mailbox, await addDue(mailbox));
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2", "Folder-3"]);
      const pause = await providerLeases.providerBreakerOpenForMs(mailbox.resourceId);
      expect(pause).toBeGreaterThan(10_000);
      expect(pause).toBeLessThan(20_000);
    });

    test("a server that answers a STATUS but times out on every import is left alone for longer each time", async () => {
      const mailbox = await server.connect("import-timeout", { folders: 1 });
      server.deliver(mailbox, "INBOX");
      const pauses: number[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await turn(mailbox, await addDue(mailbox));
        spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockRejectedValueOnce(timedOut());
        await expect(ownJob(mailbox, "INBOX")).rejects.toMatchObject({ code: "CONNECT_TIMEOUT" });
        pauses.push(await providerLeases.providerBreakerOpenForMs(mailbox.resourceId));
        await providerLeases.resetProviderBreaker(mailbox.resourceId);
      }
      // 15, 30 and 60 seconds, each with up to a quarter more.
      expect(pauses[1]).toBeGreaterThan(29_000);
      expect(pauses[2]).toBeGreaterThan(59_000);
    });

    for (const kind of ["with", "without"] as const) {
      test(`the history shows only what was imported, whatever happens after the check's look, on a server ${kind} CONDSTORE`, async () => {
        server.withoutCondstore = kind === "without";
        const mailbox = await server.connect(`history-${kind}`, { folders: 3 });
        const message = server.deliver(mailbox, "INBOX");
        server.deliver(mailbox, "Folder-1");
        await round(mailbox, await addDue(mailbox));
        expect(await runs(mailbox)).toEqual([]);
        // A command only takes a turn, and a folder is taken out of the choice before its job starts.
        await providerLeases.releaseProviderLease(await holdLease(mailbox));
        await sql`UPDATE mail.folders SET selected_for_sync = false WHERE id = ${mailbox.folders.get("Folder-1")!}::uuid`;
        await ownJob(mailbox, "INBOX");
        await ownJob(mailbox, "Folder-1");
        expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
        expect(await runs(mailbox)).toEqual(["completed"]);
      });
    }

    test("a folder handed over just before the check's process stopped is looked at again and imported once", async () => {
      const mailbox = await server.connect("stopped-after-handover", { folders: 1 });
      const message = server.deliver(mailbox, "INBOX");
      const checkId = await addDue(mailbox);
      const finished = spyOn(folderChecks, "finishDueFolder").mockRejectedValueOnce(new Error("The process stopped"));
      try {
        await expect(turn(mailbox, checkId)).rejects.toThrow("The process stopped");
      } finally {
        finished.mockRestore();
      }
      expect((await turn(mailbox, checkId)).next).toBeNull();
      await ownJob(mailbox, "INBOX");
      expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
      expect(await runs(mailbox)).toEqual(["completed"]);
    });

    test("the check asks for the state of a folder once, also when that skips the quick way", async () => {
      const mailbox = await server.connect("always-changed", { folders: 6 });
      const id = (path: string) => mailbox.folders.get(path)!;
      await sql`UPDATE mail.folders SET role = 'drafts' WHERE id = ${id("Folder-1")}::uuid`;
      // Its regular full comparison is due.
      await sql`
        UPDATE mail.folders SET envelope_cursor = envelope_cursor || '{"lastFullReconcileAt":"2020-01-01T00:00:00.000Z"}'::jsonb
        WHERE id = ${id("Folder-2")}::uuid
      `;
      // A command waits for a fresh state.
      await redis.set(`mail:sync-awaited:${id("Folder-3")}`, "1");
      // Its last STATUS named no HIGHESTMODSEQ.
      await sql`UPDATE mail.folders SET envelope_cursor = envelope_cursor || '{"highestModseq":null}'::jsonb WHERE id = ${id("Folder-4")}::uuid`;
      await round(mailbox, await addDue(mailbox));
      expect(server.checked(mailbox)).toEqual([...mailbox.folders.keys()]);
      expect(takeFolderSyncActivity().batches).toEqual({ unchanged: 2, committed: 3 });
      expect(await hasOwnJob(mailbox, "Folder-4")).toBeTrue();
    });

    test("a server without CONDSTORE is asked for the state of each quiet folder once a round", async () => {
      server.withoutCondstore = true;
      const mailbox = await server.connect("no-condstore", { folders: 4 });
      const message = server.deliver(mailbox, "INBOX");
      expect(await round(mailbox, await addDue(mailbox))).toMatchObject({ folders: 4, failed: 0 });
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2", "Folder-3"]);
      await ownJob(mailbox, "INBOX");
      expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
    });

    test("a message that arrives after the server's answer and before it is stored comes with the next round", async () => {
      server.withoutCondstore = true;
      const mailbox = await server.connect("between", { folders: 1 });
      const first = server.deliver(mailbox, "INBOX");
      await turn(mailbox, await addDue(mailbox));
      let second = "";
      const fetching = spyOn(imapSmtpConnector, "fetchEnvelopeBatch");
      fetching.mockImplementationOnce(async (...request) => {
        second = server.deliver(mailbox, "INBOX");
        return fetching(...request);
      });
      await ownJob(mailbox, "INBOX");
      expect(await server.stored(mailbox, "INBOX")).toEqual([first]);
      await turn(mailbox, await addDue(mailbox));
      await ownJob(mailbox, "INBOX");
      expect(await server.stored(mailbox, "INBOX")).toEqual([first, second]);
    });

    test("a refused sign-in is not tried again for the folders left", async () => {
      const mailbox = await server.connect("refused-sign-in", { folders: 4 });
      server.onStatus = (_account, path) => {
        if (path === "Folder-1") throw Object.assign(new Error("Authentication failed"), { authenticationFailed: true });
      };
      const { summary } = await turn(mailbox, await addDue(mailbox));
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1"]);
      expect(summary).toMatchObject({ folders: 4, failed: 3 });
      expect(await mailboxHealth(mailbox)).not.toBe("active");
      expect((await syncStates(mailbox)).INBOX).toBe("current");
    });

    test("a waiting command goes first after the folder that is being checked", async () => {
      const mailbox = await server.connect("command-first", { folders: 6 });
      const checkId = await addDue(mailbox);
      server.onStatus = async (_account, path) => {
        if (path !== "Folder-1") return;
        server.onStatus = null;
        const waiting = await providerLeases.acquireProviderLease({
          resource: mailbox.resourceId,
          waiter: "command:test",
          priority: "command",
          ttlMs: 60_000,
        });
        expect(waiting.lock).toBeNull();
      };
      const { next } = await turn(mailbox, checkId);
      expect([...new Set(server.checked(mailbox))]).toEqual(["INBOX", "Folder-1"]);
      expect(next!.delayMs).toBeGreaterThan(0);
      // The check does not take the lease before the command had it, however early it comes back. The
      // folders left wait in jobs of their own, which park.
      expect((await turn(mailbox, checkId)).next).toBeNull();
      expect([...new Set(server.checked(mailbox))]).toEqual(["INBOX", "Folder-1"]);
      const command = await holdLease(mailbox);
      await providerLeases.releaseProviderLease(command);
      for (const path of ["Folder-2", "Folder-3", "Folder-4", "Folder-5"]) await ownJob(mailbox, path);
      expect([...new Set(server.checked(mailbox))]).toHaveLength(6);
    });

    test("a large mailbox gives its place to others after a while and goes on where it was", async () => {
      const mailbox = await server.connect("large", { folders: 5 });
      const checkId = await addDue(mailbox);
      const clock = performance.now.bind(performance);
      let passed = 0;
      const steady = spyOn(performance, "now").mockImplementation(() => clock() + passed);
      server.onStatus = (_account, path) => {
        if (path === "Folder-1") passed = 21_000;
      };
      try {
        expect((await turn(mailbox, checkId)).next).toEqual({ delayMs: 0, inboxOnly: false });
        expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1"]);
        expect((await turn(mailbox, checkId)).next).toBeNull();
      } finally {
        steady.mockRestore();
      }
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2", "Folder-3", "Folder-4"]);
    });
  });
});
