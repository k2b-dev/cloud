import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { redis, sql } from "@k2b/cloud";
import { jetstreamManager } from "@nats-io/jetstream";
import type { NatsConnection } from "@nats-io/transport-node";
import { connectTestNats, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { imapSmtpConnector } from "./connectors";
import { type CheckedMailbox, useCheckedMailboxes } from "./folder-check-fixture";
import * as folderChecks from "./folder-check-queue";
import * as places from "./folder-places";
import * as hydrationWork from "./hydration-work";
import { deleteMailbox } from "./mailboxes";
import * as providerLeases from "./provider-operation-lock";
import * as pacer from "./provider-pacer";
import { takeFolderSyncActivity } from "./sync-activity";
import {
  enqueueFolderSync,
  FOLDER_CHECK_CONCURRENCY,
  onSyncFolderJobError,
  runFolderCheckJob,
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

    test("mail that waits in many mailboxes is imported for four folders at once, as with folder jobs", async () => {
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

    test("a check of a mailbox that other work holds for long costs the broker a few entries and starts at once when it is free", async () => {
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
        async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "check-folders:")) === 1,
        "the check in line",
      );
      // fixed wait: the broker confirms the delivery of the job shortly after its start.
      await Bun.sleep(300);
      const before = await entriesWritten(streams);
      // fixed wait: the test measures what is written while nothing can start.
      await Bun.sleep(4_000);
      // The check comes back by itself every two to four seconds, so at most twice in this time.
      const written = (await entriesWritten(streams)) - before;
      expect(written).toBeGreaterThan(0);
      expect(written).toBeLessThanOrEqual(12);
      expect(server.checked(mailbox)).toEqual([]);
      const free = performance.now();
      await providerLeases.releaseProviderLease(lock!);
      await waitFor(() => server.checked(mailbox).length > 0, "the first folder");
      expect(performance.now() - free).toBeLessThan(2_000);
      expect(server.checked(mailbox)[0]).toBe("INBOX");
      await waitFor(() => new Set(server.checked(mailbox)).size === 12, "every folder");
      for (const path of mailbox.folders.keys()) expect(await hasOwnJob(mailbox, path)).toBeFalse();
    }, 30_000);

    test("more held mailboxes than job slots take nothing from the others, and all start when they are free", async () => {
      const held: CheckedMailbox[] = [];
      for (let index = 0; index < FOLDER_CHECK_CONCURRENCY + 2; index += 1)
        held.push(await server.connect(`held-many-${index}`, { folders: 2 }));
      const free = await server.connect("free-beside-held", { folders: 3 });
      await onlyDue(free, ...held);
      const locks = await Promise.all(
        held.map(async (mailbox) => {
          const { lock } = await providerLeases.acquireProviderLease({
            resource: mailbox.resourceId,
            waiter: "command:long",
            priority: "command",
            ttlMs: 60_000,
          });
          return lock!;
        }),
      );
      const parked = async (): Promise<number> =>
        (await Promise.all(held.map((mailbox) => providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "check-folders:")))).filter(
          (count) => count === 1,
        ).length;
      const messages = [...free.folders.keys()].map((path) => server.deliver(free, path));
      await submitDueFolderSyncs(EVERY_FOLDER);
      // Every held mailbox has its check in line at the same time, and the free one is done meanwhile.
      await waitFor(async () => (await parked()) === held.length && (await settled(free)), "the free mailbox");
      for (const [index, path] of [...free.folders.keys()].entries()) expect(await server.stored(free, path)).toEqual([messages[index]!]);
      expect(held.flatMap((mailbox) => server.checked(mailbox))).toEqual([]);
      await Promise.all(locks.map((lock) => providerLeases.releaseProviderLease(lock)));
      await waitFor(() => held.every((mailbox) => new Set(server.checked(mailbox)).size === 2), "the mailboxes that were held");
    }, 60_000);

    test("more silent servers than job slots take nothing from the others, and are tried one after the other", async () => {
      const silent: CheckedMailbox[] = [];
      for (let index = 0; index < FOLDER_CHECK_CONCURRENCY + 2; index += 1) {
        const mailbox = await server.connect(`silent-many-${index}`, { folders: 2 });
        await providerLeases.recordProviderFailure(
          mailbox.resourceId,
          Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" }),
        );
        await providerLeases.resetProviderBreaker(mailbox.resourceId);
        silent.push(mailbox);
      }
      const free = await server.connect("free-beside-silent", { folders: 3 });
      await onlyDue(free, ...silent);
      const accounts = new Set(silent.map((mailbox) => mailbox.account));
      const answers = Promise.withResolvers<void>();
      const tried = new Set<string>();
      server.onStatus = async (account) => {
        if (!accounts.has(account)) return;
        tried.add(account);
        await answers.promise;
      };
      const messages = [...free.folders.keys()].map((path) => server.deliver(free, path));
      try {
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(() => settled(free), "the mailbox whose server answers");
        for (const [index, path] of [...free.folders.keys()].entries()) expect(await server.stored(free, path)).toEqual([messages[index]!]);
        await waitFor(() => tried.size === 1, "the first try");
      } finally {
        answers.resolve();
      }
      // No scheduler runs here: the end of one try starts the next.
      await waitFor(() => silent.every((mailbox) => new Set(server.checked(mailbox)).size === 2), "the servers that were silent");
    }, 60_000);

    test("new mail in a mailbox that other work keeps taking comes with the first turn that is free", async () => {
      const mailbox = await server.connect("always-held", { folders: 3 });
      await onlyDue(mailbox);
      const message = server.deliver(mailbox, "INBOX");
      const ask = (waiter: string, priority: providerLeases.ProviderLeasePriority) =>
        providerLeases.acquireProviderLease({ resource: mailbox.resourceId, waiter, priority, ttlMs: 60_000 });
      const { lock } = await ask("command:long", "command");
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(
        async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "check-folders:")) === 1,
        "the check in line",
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

    test("forty changed folders take one turn each, in order, under one lease", async () => {
      const mailbox = await server.connect("all-changed", { folders: 40 });
      await onlyDue(mailbox);
      const paths = [...mailbox.folders.keys()];
      for (const path of paths) server.deliver(mailbox, path);
      const acquired = spyOn(providerLeases, "acquireProviderLease");
      const slots = spyOn(pacer, "waitForMailProviderSlot");
      try {
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(() => settled(mailbox), "the check");
        // A look and an import that are two turns would need twice as many slots, five of them a second.
        expect(slots.mock.calls.filter(([resource]) => resource === mailbox.resourceId)).toHaveLength(40);
        expect(acquired.mock.calls.filter(([params]) => params.resource === mailbox.resourceId)).toHaveLength(1);
      } finally {
        slots.mockRestore();
        acquired.mockRestore();
      }
      expect((await Promise.all(paths.map((path) => server.stored(mailbox, path)))).map((stored) => stored.length)).toEqual(
        paths.map(() => 1),
      );
      expect(server.checked(mailbox)[0]).toBe("INBOX");
      for (const path of paths) expect(await hasOwnJob(mailbox, path)).toBeFalse();
    }, 40_000);

    test("a mailbox whose mail waits for a place stays free for a person's action", async () => {
      const importing: CheckedMailbox[] = [];
      for (let index = 0; index < providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY; index += 1)
        importing.push(await server.connect(`places-taken-${index}`, { folders: 1 }));
      const mailbox = await server.connect("waits-for-place", { folders: 4 });
      const accounts = new Set(importing.map((box) => box.account));
      const goesOn = Promise.withResolvers<void>();
      const waiting = spyOn(places, "waitForFolderPlace");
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
        waiting.mockClear();
        await onlyDue(mailbox);
        await submitDueFolderSyncs(EVERY_FOLDER);
        await waitFor(() => waiting.mock.calls.length > 0, "the check to wait for a place");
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
        waiting.mockRestore();
      }
      const paths = [...mailbox.folders.keys()];
      await waitFor(
        async () => (await Promise.all(paths.map((path) => server.stored(mailbox, path)))).every((stored) => stored.length === 1),
        "every message",
      );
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

    test("a push during a check comes next, and a folder someone asks for is looked at after the request", async () => {
      const mailbox = await server.connect("asked-during", { folders: 12 });
      await onlyDue(mailbox);
      const ask = (path: string, pushed: boolean) =>
        enqueueFolderSync(mailbox.folders.get(path)!, { trigger: "command", pushed, remoteResourceId: mailbox.resourceId });
      // The check's first folder after the Inbox, whichever that is.
      let second = "";
      server.onStatus = async (account, path) => {
        if (account !== mailbox.account || path === "INBOX") return;
        server.onStatus = null;
        second = path;
        // The check looked at the Inbox already, so only the push can find this message now.
        server.deliver(mailbox, "INBOX");
        await ask("INBOX", true);
        await waitFor(
          async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "sync-folder:")) === 1,
          "the pushed folder in line",
        );
        server.deliver(mailbox, second);
        await ask(second, false);
      };
      await submitDueFolderSyncs(EVERY_FOLDER);
      await waitFor(
        async () =>
          second !== "" && (await server.stored(mailbox, "INBOX")).length === 1 && (await server.stored(mailbox, second)).length === 1,
        "both messages",
      );
      // The second folder's message came before the server answered, so its turn asks once more to
      // import it. The pushed Inbox goes right after that turn, and the request looks once more.
      expect(server.checked(mailbox).slice(0, 4)).toEqual(["INBOX", second, second, "INBOX"]);
      await waitFor(() => server.checked(mailbox).filter((path) => path === second).length > 2, "the look after the request");
      await waitFor(async () => (await settled(mailbox)) && new Set(server.checked(mailbox)).size === 12, "every folder");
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
    // A parked check that is woken starts no job here: the test runs its next turn.
    let waker: ReturnType<typeof providerLeases.onParkedProviderWaiterWake>;
    beforeAll(async () => {
      bodies = spyOn(hydrationWork, "publishPendingHydrationWork").mockResolvedValue(undefined);
      waker = providerLeases.onParkedProviderWaiterWake(async () => undefined);
      await startHydrationRuntime();
    });
    afterAll(async () => {
      await stopHydrationRuntime();
      providerLeases.onParkedProviderWaiterWake(waker);
      bodies.mockRestore();
    });

    const addDue = (mailbox: CheckedMailbox, paths = [...mailbox.folders.keys()]): Promise<string> =>
      folderChecks.addDueFolders(
        mailbox.resourceId,
        paths.map((path) => mailbox.folders.get(path)!),
      );

    /**
     * Runs one turn. `next` is the turn with which the job goes on, or `null` when it has none; `waits`
     * is the job that comes back by itself when nobody ends the check's wait before.
     */
    const turn = async (mailbox: CheckedMailbox, checkId: string, input: { oneFolder?: boolean; wait?: string } = {}) => {
      type Next = { delayMs: number; oneFolder: boolean; wait?: string };
      const asked: { next: Next | null; waits: Next | null } = { next: null, waits: null };
      const summary = await runFolderCheckJob({
        input: { remoteResourceId: mailbox.resourceId, checkId, ...input },
        attempt: 1,
        heartbeat: async () => undefined,
        resubmit: (resubmit) => {
          const again = resubmit?.input ?? input;
          const next = { delayMs: resubmit?.delayMs ?? 0, oneFolder: again.oneFolder === true, wait: again.wait };
          if (next.wait === undefined) asked.next = next;
          else asked.waits = next;
        },
      });
      return { summary, ...asked };
    };

    const woken = (mailbox: CheckedMailbox): Promise<boolean> =>
      providerLeases.providerLeaseWaiterWoken(mailbox.resourceId, `check-folders:${mailbox.resourceId}`);

    /** Runs turns until the check ends, each after what the job asked for or a parked check waits for. */
    const turns = async (mailbox: CheckedMailbox, checkId: string): Promise<void> => {
      for (;;) {
        const { next } = await turn(mailbox, checkId);
        if ((await redis.send("HGET", [`mail:folder-check:{${mailbox.resourceId}}:job`, "ended"])) === "1") return;
        if (next === null) await waitFor(() => woken(mailbox), "a release that wakes the parked check");
      }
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

    test("one lease covers all due folders in the order they became due, also those with new mail", async () => {
      const mailbox = await server.connect("one-lease", { folders: 5 });
      const message = server.deliver(mailbox, "Folder-3");
      const acquire = spyOn(providerLeases, "acquireProviderLease");
      try {
        const checkId = await addDue(mailbox);
        const { summary, next } = await turn(mailbox, checkId);
        expect(next).toBeNull();
        expect(summary).toMatchObject({ folders: 5, failed: 0, imported: 1 });
        expect(acquire.mock.calls.filter(([params]) => params.resource === mailbox.resourceId)).toHaveLength(1);
      } finally {
        acquire.mockRestore();
      }
      expect(await server.stored(mailbox, "Folder-3")).toEqual([message]);
      // The folder with new mail was asked once more after it claimed its run, as by a job of its own.
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2", "Folder-3", "Folder-3", "Folder-4"]);
      expect(await hasOwnJob(mailbox, "Folder-3")).toBeFalse();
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
            expect(run.next).toEqual({ delayMs: 0, oneFolder: false });
            run = await turn(mailbox, checkId);
          }
          expect(run.next).toBeNull();
        } finally {
          finished.mockRestore();
          releases.mockRestore();
        }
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
        await turn(mailbox, checkId);
        expect([...new Set(server.checked(mailbox))]).toEqual(["Folder-1", "Folder-2", "Folder-3"]);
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
          attempt: 1,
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
      expect(summary).toMatchObject({ folders: 4, failed: 1, imported: 1 });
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

    test("a folder whose check failed gives up after as many attempts and pauses as a folder job", async () => {
      const mailbox = await server.connect("gives-up", { folders: 1 });
      const folderId = mailbox.folders.get("INBOX")!;
      const error = Object.assign(new Error("Command failed"), { responseStatus: "NO" });
      const decisions: unknown[] = [];
      // The check was the first of five attempts, so its folder's own job has four.
      for (const attempt of [1, 2, 3, 4])
        decisions.push(await onSyncFolderJobError({ context: { input: { folderId, checkFailed: true }, attempt }, error }));
      expect(decisions).toEqual([
        { action: "retry", delayMs: 10_000 },
        { action: "retry", delayMs: 20_000 },
        { action: "retry", delayMs: 40_000 },
        expect.objectContaining({ action: "dead_letter" }),
      ]);
      expect(await syncStates(mailbox)).toEqual({ INBOX: "degraded" });
      expect(await onSyncFolderJobError({ context: { input: { folderId }, attempt: 4 }, error })).toEqual({ action: "retry" });
    });

    test("a server that stops answering is asked once; the folders left show it and are due again after the pause", async () => {
      const mailbox = await server.connect("silent-server", { folders: 5 });
      server.onStatus = (_account, path) => {
        if (path === "Folder-2") throw Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" });
      };
      const checkId = await addDue(mailbox);
      const { next, summary } = await turn(mailbox, checkId);
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2"]);
      expect(await providerLeases.providerBreakerOpenForMs(mailbox.resourceId)).toBeGreaterThan(0);
      expect(next).toBeNull();
      expect(summary).toMatchObject({ folders: 3, failed: 1, unreachable: 2 });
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
        spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockRejectedValueOnce(timedOut());
        await turn(mailbox, await addDue(mailbox));
        pauses.push(await providerLeases.providerBreakerOpenForMs(mailbox.resourceId));
        await providerLeases.resetProviderBreaker(mailbox.resourceId);
      }
      // 15, 30 and 60 seconds, each with up to a quarter more.
      expect(pauses[1]).toBeGreaterThan(29_000);
      expect(pauses[2]).toBeGreaterThan(59_000);
    });

    for (const kind of ["with", "without"] as const) {
      test(`the history shows one run for each import, also when a place was missing, on a server ${kind} CONDSTORE`, async () => {
        server.withoutCondstore = kind === "without";
        const mailbox = await server.connect(`history-${kind}`, { folders: 3 });
        const messages = [server.deliver(mailbox, "INBOX"), server.deliver(mailbox, "Folder-1")];
        const taken = Array.from({ length: providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY }, () => places.tryFolderPlace()!);
        const waiting = spyOn(places, "waitForFolderPlace");
        try {
          const run = turn(mailbox, await addDue(mailbox));
          await waitFor(() => waiting.mock.calls.length === 1, "the check to wait for a place");
          // Nothing was asked yet, so a command and a changed choice of folders leave nothing open.
          expect(server.checked(mailbox)).toEqual([]);
          await providerLeases.releaseProviderLease(await holdLease(mailbox));
          await sql`UPDATE mail.folders SET selected_for_sync = false WHERE id = ${mailbox.folders.get("Folder-1")!}::uuid`;
          for (const place of taken) place.leave();
          expect((await run).next).toBeNull();
        } finally {
          for (const place of taken) place.leave();
          waiting.mockRestore();
        }
        expect(await server.stored(mailbox, "INBOX")).toEqual([messages[0]!]);
        expect(await runs(mailbox)).toEqual(["completed"]);
      });
    }

    test("a check that gets its place while other work has the mailbox leaves the place at once", async () => {
      const mailbox = await server.connect("place-returned", { folders: 2 });
      const taken = Array.from({ length: providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY }, () => places.tryFolderPlace()!);
      const waiting = spyOn(places, "waitForFolderPlace");
      const message = server.deliver(mailbox, "INBOX");
      let run: ReturnType<typeof turn> | null = null;
      const checkId = await addDue(mailbox);
      try {
        run = turn(mailbox, checkId);
        await waitFor(() => waiting.mock.calls.length === 1, "the check to wait for a place");
        const command = await holdLease(mailbox);
        taken.pop()!.leave();
        // The check got the place that was left, found the mailbox held, and handed the place on.
        await waitFor(() => {
          const place = places.tryFolderPlace();
          if (place) taken.push(place);
          return place !== null;
        }, "the place");
        await providerLeases.releaseProviderLease(command);
      } finally {
        for (const place of taken) place.leave();
        waiting.mockRestore();
      }
      expect((await run!).next).toBeNull();
      await turns(mailbox, checkId);
      expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
    });

    test("a command that asks while the server is asked for a folder waits until that folder's mail is stored", async () => {
      const mailbox = await server.connect("command-during-look", { folders: 2 });
      const message = server.deliver(mailbox, "INBOX");
      const storedBefore: string[][] = [];
      let command: Promise<void> | null = null;
      server.onStatus = () => {
        command ??= (async () => {
          for (;;) {
            const { lock, retryAfterMs } = await providerLeases.acquireProviderLease({
              resource: mailbox.resourceId,
              waiter: "command:test",
              priority: "command",
              ttlMs: 60_000,
            });
            if (lock) {
              storedBefore.push(await server.stored(mailbox, "INBOX"));
              return providerLeases.releaseProviderLease(lock);
            }
            await Bun.sleep(retryAfterMs);
          }
        })();
      };
      await turn(mailbox, await addDue(mailbox));
      await command;
      expect(storedBefore).toEqual([[message]]);
    });

    test("a folder checked just before the check's process stopped is checked again and stored once", async () => {
      const mailbox = await server.connect("stopped-after-import", { folders: 1 });
      const message = server.deliver(mailbox, "INBOX");
      const checkId = await addDue(mailbox);
      const finished = spyOn(folderChecks, "finishDueFolder").mockRejectedValueOnce(new Error("The process stopped"));
      try {
        await expect(turn(mailbox, checkId)).rejects.toThrow("The process stopped");
      } finally {
        finished.mockRestore();
      }
      expect((await turn(mailbox, checkId)).next).toBeNull();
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
      await turn(mailbox, await addDue(mailbox));
      // Folder-4 now names one, so it is asked once more after it claimed its run, as by a job of its own.
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2", "Folder-3", "Folder-4", "Folder-5"]);
      expect(takeFolderSyncActivity().batches).toEqual({ unchanged: 2, committed: 4 });
    });

    test("a server without CONDSTORE is asked for the state of each quiet folder once a round", async () => {
      server.withoutCondstore = true;
      const mailbox = await server.connect("no-condstore", { folders: 4 });
      const message = server.deliver(mailbox, "INBOX");
      expect((await turn(mailbox, await addDue(mailbox))).summary).toMatchObject({ folders: 4, failed: 0, imported: 1 });
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2", "Folder-3"]);
      expect(await server.stored(mailbox, "INBOX")).toEqual([message]);
    });

    test("a message that arrives after the server's answer and before it is stored comes with the next round", async () => {
      server.withoutCondstore = true;
      const mailbox = await server.connect("between", { folders: 1 });
      const first = server.deliver(mailbox, "INBOX");
      let second = "";
      const fetching = spyOn(imapSmtpConnector, "fetchEnvelopeBatch");
      fetching.mockImplementationOnce(async (...request) => {
        second = server.deliver(mailbox, "INBOX");
        return fetching(...request);
      });
      await turn(mailbox, await addDue(mailbox));
      expect(await server.stored(mailbox, "INBOX")).toEqual([first]);
      await turn(mailbox, await addDue(mailbox));
      expect(await server.stored(mailbox, "INBOX")).toEqual([first, second]);
    });

    for (const kind of ["with", "without"] as const) {
      test(`mail and flags that arrive at every step of a check are all there after the next one, on a server ${kind} CONDSTORE`, async () => {
        server.withoutCondstore = kind === "without";
        const mailbox = await server.connect(`every-step-${kind}`, { folders: 3 });
        const paths = [...mailbox.folders.keys()];
        let steps = 0;
        const arrives = (): void => {
          steps += 1;
          for (const path of paths) server.deliver(mailbox, path);
        };
        server.deliver(mailbox, "INBOX");
        server.onStatus = arrives;
        const fetching = spyOn(imapSmtpConnector, "fetchEnvelopeBatch");
        const answer = fetching.getMockImplementation()!;
        fetching.mockImplementation(async (...request) => {
          arrives();
          const answered = await answer(...request);
          arrives();
          return answered;
        });
        const finish = folderChecks.finishDueFolder;
        const finished = spyOn(folderChecks, "finishDueFolder").mockImplementation(async (...folder) => {
          arrives();
          await finish(...folder);
        });
        const release = providerLeases.releaseProviderLease;
        const released = spyOn(providerLeases, "releaseProviderLease").mockImplementation(async (...lease) => {
          arrives();
          await release(...lease);
        });
        try {
          await turn(mailbox, await addDue(mailbox));
        } finally {
          server.onStatus = null;
          fetching.mockImplementation(answer);
          finished.mockRestore();
          released.mockRestore();
        }
        expect(steps).toBeGreaterThanOrEqual(3 * 4);
        for (const path of paths) server.markRead(mailbox, path);
        await turn(mailbox, await addDue(mailbox));
        for (const path of paths) {
          expect(await server.stored(mailbox, path), path).toEqual(server.onServer(mailbox, path));
          expect(await server.storedRead(mailbox, path), path).toBe(server.onServer(mailbox, path).length);
        }
      });
    }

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

    /** A command asks for the mailbox while the server answers for `path` and holds it for `holdMs`. */
    const commandDuring = (mailbox: CheckedMailbox, path: string, holdMs: number) => {
      const seen = { before: [] as string[], after: [] as string[], done: Promise.resolve() };
      const work = async (): Promise<void> => {
        const ask = () =>
          providerLeases.acquireProviderLease({
            resource: mailbox.resourceId,
            waiter: "command:test",
            priority: "command",
            ttlMs: 60_000,
          });
        let asked = await ask();
        while (!asked.lock) {
          await Bun.sleep(asked.retryAfterMs);
          asked = await ask();
        }
        seen.before = server.checked(mailbox);
        // fixed wait: the test decides how long the command works.
        await Bun.sleep(holdMs);
        seen.after = server.checked(mailbox);
        await providerLeases.releaseProviderLease(asked.lock);
      };
      server.onStatus = async (_account, asked) => {
        if (asked !== path) return;
        server.onStatus = null;
        seen.done = work();
        await waitFor(async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "command:")) === 1, "the command");
      };
      return seen;
    };

    test("a waiting command goes first after the folder that is being checked, and the check goes on after it", async () => {
      const mailbox = await server.connect("command-first", { folders: 6 });
      const command = commandDuring(mailbox, "Folder-1", 300);
      await turns(mailbox, await addDue(mailbox));
      await command.done;
      expect(command.before).toEqual(["INBOX", "Folder-1"]);
      expect(command.after).toEqual(["INBOX", "Folder-1"]);
      expect(server.checked(mailbox)).toEqual([...mailbox.folders.keys()]);
    });

    const askInBackground = (mailbox: CheckedMailbox) =>
      providerLeases.acquireProviderLease({
        resource: mailbox.resourceId,
        waiter: "hydrate:test",
        priority: "background",
        ttlMs: 60_000,
      });

    test("a check whose mailbox other work holds gives its job slot back and keeps its folders and its place in line", async () => {
      const mailbox = await server.connect("command-long", { folders: 4 });
      const message = server.deliver(mailbox, "Folder-3");
      const command = await holdLease(mailbox);
      const checkId = await addDue(mailbox);
      // The turn ends while the command still has the mailbox. The job comes back by itself, in case
      // the process with the command ends and nobody wakes the check.
      const waiting = await turn(mailbox, checkId);
      expect(waiting.next).toBeNull();
      expect(waiting.waits!.delayMs).toBeGreaterThanOrEqual(2_000);
      expect(waiting.waits!.delayMs).toBeLessThanOrEqual(4_000);
      expect(await folderChecks.dueFolderCount(mailbox.resourceId)).toBe(4);
      expect(await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "check-folders:")).toBe(1);
      expect(server.checked(mailbox)).toEqual([]);
      expect(await woken(mailbox)).toBeFalse();
      // A Mail process on an earlier version cannot wake the check, so it must not see it as present:
      // it would keep the mailbox free for a check that does not start.
      const present = await redis.send("ZSCORE", [
        `mail:provider-lease-line:{${mailbox.resourceId}}:present`,
        `check-folders:${mailbox.resourceId}`,
      ]);
      const [seconds] = (await redis.send("TIME", [])) as string[];
      expect(Number(present)).toBeLessThan((Number(seconds) + 1) * 1_000);
      expect((await askInBackground(mailbox)).lock).toBeNull();
      await providerLeases.releaseProviderLease(command);
      expect(await woken(mailbox)).toBeTrue();
      expect((await askInBackground(mailbox)).lock).toBeNull();
      expect((await turn(mailbox, checkId, { wait: waiting.waits!.wait })).next).toBeNull();
      expect([...new Set(server.checked(mailbox))]).toEqual([...mailbox.folders.keys()]);
      expect(await server.stored(mailbox, "Folder-3")).toEqual([message]);
      for (const path of mailbox.folders.keys()) expect(await hasOwnJob(mailbox, path)).toBeFalse();
    });

    test("of two jobs that end the same wait, the first goes on with the check and the other does nothing", async () => {
      const mailbox = await server.connect("two-jobs", { folders: 2 });
      const command = await holdLease(mailbox);
      const checkId = await addDue(mailbox);
      const { waits: first } = await turn(mailbox, checkId);
      // The job that comes back finds the mailbox still in use and waits anew.
      const { waits: second } = await turn(mailbox, checkId, { wait: first!.wait });
      expect(second!.wait).not.toBe(first!.wait);
      await providerLeases.releaseProviderLease(command);
      expect(await turn(mailbox, checkId, { wait: first!.wait })).toMatchObject({ summary: { folders: 0 }, next: null, waits: null });
      expect((await turn(mailbox, checkId, { wait: second!.wait })).summary.folders).toBe(2);
      expect(await turn(mailbox, checkId, { wait: second!.wait })).toMatchObject({ summary: { folders: 0 }, next: null, waits: null });
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1"]);
    });

    test("a check that waits for a place goes on in its job in the queue when that one gets a place first, or when the check is gone", async () => {
      const mailbox = await server.connect("place-alive", { folders: 1 });
      const checkId = await addDue(mailbox);
      const wait = crypto.randomUUID();
      const taken = Array.from({ length: providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY }, () => places.tryFolderPlace()!);
      try {
        await folderChecks.noteFolderCheckWait(mailbox.resourceId, wait, { aliveForMs: 60_000 });
        expect((await turn(mailbox, checkId, { wait })).waits!.wait).toBe(wait);
        // The scheduler's job does not take the check over either.
        expect(await turn(mailbox, checkId)).toMatchObject({ next: null, waits: null });
        expect(server.checked(mailbox)).toEqual([]);
        // When the check is gone, its job in the queue goes on, although no place is free here.
        await folderChecks.noteFolderCheckWait(mailbox.resourceId, wait, { aliveForMs: 0, renew: true });
        expect(await folderChecks.claimFolderCheck(mailbox.resourceId, wait)).toBe("mine");
        await folderChecks.noteFolderCheckWait(mailbox.resourceId, wait, { aliveForMs: 60_000 });
      } finally {
        for (const place of taken) place.leave();
      }
      expect((await turn(mailbox, checkId, { wait })).summary.folders).toBe(1);
      // The one that waited finds that another job went on, and does not renew its wait.
      expect(await folderChecks.noteFolderCheckWait(mailbox.resourceId, wait, { aliveForMs: 60_000, renew: true })).toBeFalse();
      expect(await folderChecks.claimFolderCheck(mailbox.resourceId, wait, { inside: true })).toBe("taken");
    });

    test("a check whose silent server is not tried yet, because another one is, gives its job slot back and keeps nobody from its mailbox", async () => {
      const [first, second] = [await server.connect("silent-first", { folders: 1 }), await server.connect("silent-second", { folders: 2 })];
      await comesBack(first);
      await comesBack(second);
      const probe = await holdLease(first);
      const checkId = await addDue(second);
      try {
        const waiting = await turn(second, checkId);
        expect(waiting.next).toBeNull();
        expect(waiting.waits!.delayMs).toBeGreaterThanOrEqual(2_000);
        expect(server.checked(second)).toEqual([]);
        expect(await providerLeases.providerLeaseWaiterCount(second.resourceId, "check-folders:")).toBe(0);
      } finally {
        await providerLeases.releaseProviderLease(probe);
      }
      expect((await turn(second, checkId)).next).toBeNull();
      expect(server.checked(second)).toEqual(["INBOX", "Folder-1"]);
    });

    test("a check whose silent server another process tries asks again after a while", async () => {
      const mailbox = await server.connect("silent-elsewhere", { folders: 2 });
      await comesBack(mailbox);
      const elsewhere = await providerLeases.mailProviderOperationMutex().acquire({ resource: mailbox.resourceId, ttlMs: 60_000 });
      const checkId = await addDue(mailbox);
      const { waits } = await turn(mailbox, checkId);
      expect(waits!.delayMs).toBeGreaterThanOrEqual(2_000);
      expect(waits!.delayMs).toBeLessThanOrEqual(4_000);
      expect(server.checked(mailbox)).toEqual([]);
      await providerLeases.mailProviderOperationMutex().release(elsewhere!);
      expect((await turn(mailbox, checkId)).next).toBeNull();
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1"]);
    });

    /** A person's action that takes the barrier asks while the server answers for `path`. */
    const barrierDuring = (mailbox: CheckedMailbox, path: string) => {
      const seen = { checked: [] as string[], done: Promise.resolve({ acquired: false }) as Promise<{ acquired: boolean }> };
      server.onStatus = async (_account, asked) => {
        if (asked !== path) return;
        server.onStatus = null;
        seen.done = providerLeases.withMailboxProviderOperationBarrier(mailbox.mailboxId, [mailbox.resourceId], async () => {
          seen.checked = server.checked(mailbox);
        });
        await waitFor(async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "barrier:")) === 1, "the action");
      };
      return seen;
    };

    test("an action that takes the whole mailbox, such as a new password, goes first after the folder that is being checked", async () => {
      const mailbox = await server.connect("barrier-first", { folders: 6 });
      const action = barrierDuring(mailbox, "Folder-1");
      await turns(mailbox, await addDue(mailbox));
      expect((await action.done).acquired).toBeTrue();
      expect(action.checked).toEqual(["INBOX", "Folder-1"]);
      expect(server.checked(mailbox)).toEqual([...mailbox.folders.keys()]);
      expect(await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "barrier:")).toBe(0);
    });

    test("deleting a mailbox waits for one folder of its check", async () => {
      const mailbox = await server.connect("deleted-during", { folders: 6 });
      let deleted: ReturnType<typeof deleteMailbox> | null = null;
      server.onStatus = async (_account, path) => {
        if (path !== "Folder-1") return;
        server.onStatus = null;
        deleted = deleteMailbox(server.context, mailbox.mailboxId);
        await waitFor(async () => (await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "barrier:")) === 1, "the deletion");
      };
      const checkId = await addDue(mailbox);
      await turn(mailbox, checkId);
      expect((await deleted!).ok).toBeTrue();
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1"]);
    });

    test("an action that gives up leaves the line, and lets go of the mailboxes it already had", async () => {
      const [first, second] = [
        await server.connect("gives-up-first", { folders: 2 }),
        await server.connect("gives-up-second", { folders: 2 }),
      ];
      const [free, held] = [first, second].sort((left, right) => (left.resourceId < right.resourceId ? -1 : 1)) as [
        CheckedMailbox,
        CheckedMailbox,
      ];
      const command = await holdLease(held);
      const checkId = await addDue(held);
      expect((await turn(held, checkId)).next).toBeNull();
      const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
      try {
        // Named in the other order: every action takes its mailboxes in the same one.
        expect(await providerLeases.withProviderOperationBarrier([held.resourceId, free.resourceId], async () => "ran")).toEqual({
          acquired: false,
        });
        expect(sleep).toHaveBeenCalledTimes(40);
      } finally {
        sleep.mockRestore();
      }
      for (const mailbox of [free, held]) expect(await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "barrier:")).toBe(0);
      await providerLeases.releaseProviderLease(await holdLease(free));
      await providerLeases.releaseProviderLease(command);
      await turns(held, checkId);
      expect(server.checked(held)).toHaveLength(2);
    });

    test("an action reaches a mailbox whose mail server is left alone", async () => {
      const mailbox = await server.connect("barrier-breaker", { folders: 1 });
      await providerLeases.recordProviderFailure(mailbox.resourceId, timedOut());
      expect(await providerLeases.withProviderOperationBarrier([mailbox.resourceId], async () => "ran")).toEqual({
        acquired: true,
        value: "ran",
      });
      expect(await providerLeases.providerBreakerOpenForMs(mailbox.resourceId)).toBeGreaterThan(0);
    });

    test("a check that waited for its mailbox and finds no free place does not lose the mailbox to other work", async () => {
      const mailbox = await server.connect("reserved", { folders: 2 });
      const taken = Array.from({ length: providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY }, () => places.tryFolderPlace()!);
      const waiting = spyOn(places, "waitForFolderPlace");
      const command = await holdLease(mailbox);
      const checkId = await addDue(mailbox);
      try {
        expect((await turn(mailbox, checkId)).next).toBeNull();
        expect((await askInBackground(mailbox)).lock).toBeNull();
        await providerLeases.releaseProviderLease(command);
        const run = turn(mailbox, checkId);
        await waitFor(() => waiting.mock.calls.length === 1, "the check to wait for a place");
        // Ten minutes without a place: the line of a mailbox runs on Valkey's clock, so its times move
        // back instead. The check says every 30 seconds that it is still there.
        const present = `mail:provider-lease-line:{${mailbox.resourceId}}:present`;
        for (let passed = 0; passed < 600; passed += 30) {
          await redis.send("ZINCRBY", [present, "-30000", `check-folders:${mailbox.resourceId}`]);
          expect(await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "check-folders:")).toBe(1);
          await waiting.mock.calls[0]![0]();
        }
        expect((await askInBackground(mailbox)).lock).toBeNull();
        const nextCommand = await providerLeases.acquireProviderLease({
          resource: mailbox.resourceId,
          waiter: "command:next",
          priority: "command",
          ttlMs: 60_000,
        });
        expect(nextCommand.lock).toBeNull();
        expect(server.checked(mailbox)).toEqual([]);
        taken.pop()!.leave();
        expect((await run).next).toBeNull();
        // The command goes first after one folder. The check keeps its place in line and goes on after it.
        expect(server.checked(mailbox)).toEqual(["INBOX"]);
        expect(await providerLeases.providerLeaseWaiterCount(mailbox.resourceId, "check-folders:")).toBe(1);
        await providerLeases.leaveProviderLeaseLine(mailbox.resourceId, "command:next");
        await turns(mailbox, checkId);
      } finally {
        for (const place of taken) place.leave();
        waiting.mockRestore();
      }
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1"]);
    });

    test("a mailbox kept for a check whose process stopped is free again after two minutes", async () => {
      const mailbox = await server.connect("reserved-lost", { folders: 1 });
      const waiter = `check-folders:${mailbox.resourceId}`;
      const command = await holdLease(mailbox);
      const asked = { resource: mailbox.resourceId, waiter, priority: "sync", ttlMs: 60_000, recordTurn: false } as const;
      expect((await providerLeases.acquireProviderLease(asked)).lock).toBeNull();
      await providerLeases.releaseProviderLease(command);
      await providerLeases.keepProviderLeaseTurn(mailbox.resourceId, waiter);
      const present = `mail:provider-lease-line:{${mailbox.resourceId}}:present`;
      await redis.send("ZINCRBY", [present, "-110000", waiter]);
      expect((await askInBackground(mailbox)).lock).toBeNull();
      await redis.send("ZINCRBY", [present, "-10001", waiter]);
      const { lock } = await askInBackground(mailbox);
      expect(lock).not.toBeNull();
      await providerLeases.releaseProviderLease(lock!);
    });

    test("one action after the other gets the mailbox at once while a check waits for a place", async () => {
      const mailbox = await server.connect("waits-in-turn", { folders: 2 });
      const taken = Array.from({ length: providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY }, () => places.tryFolderPlace()!);
      const waiting = spyOn(places, "waitForFolderPlace");
      try {
        const run = turn(mailbox, await addDue(mailbox));
        await waitFor(() => waiting.mock.calls.length === 1, "the check to wait for a place");
        await providerLeases.releaseProviderLease(await holdLease(mailbox, "command:first"));
        await providerLeases.releaseProviderLease(await holdLease(mailbox, "command:second"));
        taken.pop()!.leave();
        expect((await run).next).toBeNull();
      } finally {
        for (const place of taken) place.leave();
        waiting.mockRestore();
      }
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1"]);
    });

    test("a check for other folders waits until the Inbox checks that started before it ask their servers, not for the answers", async () => {
      const [inbox, other] = [await server.connect("inbox-only", { folders: 2 }), await server.connect("after-inbox", { folders: 2 })];
      const [inboxCheck, otherCheck] = [await addDue(inbox), await addDue(other, ["Folder-1"])];
      const gate = spyOn(places, "waitForInboxChecks");
      const slot = Promise.withResolvers<void>();
      const pace = pacer.waitForMailProviderSlot;
      const slots = spyOn(pacer, "waitForMailProviderSlot").mockImplementation(async (resource, signal) => {
        if (resource === inbox.resourceId) await slot.promise;
        return pace(resource, signal);
      });
      const answers = Promise.withResolvers<void>();
      server.onStatus = async (_account, path) => {
        if (path === "INBOX") await answers.promise;
      };
      try {
        const first = turn(inbox, inboxCheck, { oneFolder: true });
        const second = turn(other, otherCheck);
        await waitFor(() => slots.mock.calls.length === 1 && gate.mock.calls.length === 1, "both checks to wait");
        // fixed wait: the other check, for which a place is free, would have asked by now.
        await Bun.sleep(300);
        expect(server.statuses).toEqual([]);
        slot.resolve();
        // The Inbox's server does not answer until the other check is done.
        expect((await second).next).toBeNull();
        expect(server.statuses.map((status) => status.path)).toEqual(["INBOX", "Folder-1"]);
        answers.resolve();
        expect((await first).next).toEqual({ delayMs: 0, oneFolder: false });
      } finally {
        slot.resolve();
        answers.resolve();
        slots.mockRestore();
        gate.mockRestore();
      }
    });

    test("a check for an Inbox gets the next place, before the other folders that wait for one", async () => {
      const [other, inbox] = [await server.connect("place-other", { folders: 1 }), await server.connect("place-inbox", { folders: 1 })];
      const taken = Array.from({ length: providerLeases.MAIL_PROVIDER_JOB_CONCURRENCY }, () => places.tryFolderPlace()!);
      const waiting = spyOn(places, "waitForFolderPlace");
      try {
        const second = turn(other, await addDue(other));
        await waitFor(() => waiting.mock.calls.length === 1, "the other check to wait for a place");
        const first = turn(inbox, await addDue(inbox), { oneFolder: true });
        await waitFor(() => waiting.mock.calls.length === 2, "the check for the Inbox to wait for a place");
        taken.pop()!.leave();
        await Promise.all([first, second]);
      } finally {
        for (const place of taken) place.leave();
        waiting.mockRestore();
      }
      expect(server.statuses.map((status) => status.account)).toEqual([inbox.account, other.account]);
    });

    test("an Inbox whose mailbox is taken holds up no other mailbox", async () => {
      const [inbox, other] = [await server.connect("inbox-held", { folders: 2 }), await server.connect("not-held-up", { folders: 2 })];
      const command = await holdLease(inbox);
      const checkId = await addDue(inbox);
      expect((await turn(inbox, checkId, { oneFolder: true })).next).toBeNull();
      expect((await turn(other, await addDue(other))).next).toBeNull();
      expect(server.checked(other)).toHaveLength(2);
      expect(server.checked(inbox)).toEqual([]);
      await providerLeases.releaseProviderLease(command);
      expect((await turn(inbox, checkId, { oneFolder: true })).next).toEqual({ delayMs: 0, oneFolder: false });
      expect(server.checked(inbox)).toEqual(["INBOX"]);
    });

    test("other background work waits until the turn of the check ends, and then goes first", async () => {
      const mailbox = await server.connect("background-after", { folders: 5 });
      const checkId = await addDue(mailbox);
      const clock = performance.now.bind(performance);
      let passed = 0;
      const steady = spyOn(performance, "now").mockImplementation(() => clock() + passed);
      const early: boolean[] = [];
      server.onStatus = async (_account, path) => {
        if (path === "INBOX") early.push((await askInBackground(mailbox)).lock !== null);
        if (path === "Folder-2") passed = 21_000;
      };
      try {
        expect((await turn(mailbox, checkId)).next).toEqual({ delayMs: 0, oneFolder: false });
      } finally {
        steady.mockRestore();
      }
      expect(early).toEqual([false]);
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2"]);
      const { lock } = await askInBackground(mailbox);
      expect(lock).not.toBeNull();
      await providerLeases.releaseProviderLease(lock!);
      expect((await turn(mailbox, checkId)).next).toBeNull();
      expect(server.checked(mailbox)).toHaveLength(5);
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
        expect((await turn(mailbox, checkId)).next).toEqual({ delayMs: 0, oneFolder: false });
        expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1"]);
        expect((await turn(mailbox, checkId)).next).toBeNull();
      } finally {
        steady.mockRestore();
      }
      expect(server.checked(mailbox)).toEqual(["INBOX", "Folder-1", "Folder-2", "Folder-3", "Folder-4"]);
    });
  });
});
