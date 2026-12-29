import { afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { redis, sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { type CheckedMailbox, useCheckedMailboxes } from "./folder-check-fixture";
import {
  MAIL_PROVIDER_JOB_CONCURRENCY,
  providerLeaseWaiterCount,
  recordProviderFailure,
  resetProviderBreaker,
} from "./provider-operation-lock";
import { startFolderSyncRuntime, stopFolderSyncRuntime, submitDueFolderSyncs } from "./sync-runtime";

setDefaultTimeout(60_000);

const waitFor = async (ready: () => Promise<boolean> | boolean, what: string, timeoutMs = 25_000): Promise<void> => {
  const deadline = performance.now() + timeoutMs;
  while (!(await ready())) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
};

// A check that waits must not depend on the process that would end its wait. No scheduler runs here, so
// a check that is lost stays lost. This process is the one that goes on.
suiteFor(
  "database",
  "nats",
  "valkey",
)("mail folder checks when another Mail process ends", () => {
  const server = useCheckedMailboxes();
  const children: Bun.Subprocess[] = [];

  beforeAll(async () => {
    // Folders of other tests are not due: someone just asked for them.
    for (const { id } of await sql<{ id: string }[]>`SELECT id FROM mail.folders`) await redis.set(`mail:sync-recent:${id}`, "1");
  });
  beforeEach(() => {
    server.statuses.length = 0;
    server.onStatus = null;
  });
  afterEach(async () => {
    for (const child of children.splice(0)) {
      child.kill("SIGKILL");
      await child.exited;
    }
    await stopFolderSyncRuntime();
    for (const { id } of await sql<{ id: string }[]>`SELECT id FROM mail.folders`) await redis.set(`mail:sync-recent:${id}`, "1");
  });

  /** Starts the other process in a role of `folder-check-process.test-fixture.ts` and waits until it is ready. */
  const otherProcess = async (role: "checks" | "holds" | "action", mailbox?: CheckedMailbox) => {
    const events: string[] = [];
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        new URL("./folder-check-process.test-fixture.ts", import.meta.url).pathname,
        role,
        process.env.SYNC_NAMESPACE!,
        mailbox?.resourceId ?? "",
      ],
      // `bun run test` preloads the test gate through BUN_OPTIONS, which would give this process another database and
      // another Sync namespace.
      {
        env: { ...process.env, BUN_OPTIONS: "--no-env-file" },
        stdout: "ignore",
        stderr: "inherit",
        ipc: (event) => events.push(String(event)),
      },
    );
    children.push(child);
    await waitFor(() => events.includes("ready") || child.exitCode !== null, "the other process");
    if (child.exitCode !== null) throw new Error("The other process ended before it was ready");
    return {
      child,
      asked: () => new Set(events.filter((event) => event.startsWith("asked ")).map((event) => event.slice("asked ".length))),
      end: async (signal: "SIGKILL" | "SIGTERM"): Promise<void> => {
        child.kill(signal);
        await child.exited;
      },
    };
  };

  const connectMany = async (label: string, count: number, folders: number): Promise<CheckedMailbox[]> => {
    const mailboxes: CheckedMailbox[] = [];
    for (let index = 0; index < count; index += 1) mailboxes.push(await server.connect(`${label}-${index}`, { folders }));
    return mailboxes;
  };
  /** Waits until the checks of these mailboxes wait, and until the job that comes back for each is in the queue. */
  const untilTheyWait = async (mailboxes: CheckedMailbox[], what: string): Promise<void> => {
    const waits = (mailbox: CheckedMailbox) => redis.send("HGET", [`mail:folder-check:{${mailbox.resourceId}}:job`, "waits"]);
    await waitFor(async () => (await Promise.all(mailboxes.map(waits))).every(Boolean), what);
    // fixed wait: a check notes its wait and then queues the job; the test ends no process between the two.
    await Bun.sleep(300);
  };
  const allChecked = (mailboxes: CheckedMailbox[]): boolean =>
    mailboxes.every((mailbox) => new Set(server.checked(mailbox)).size === mailbox.folders.size);

  test("checks that wait for a place in a busy process go on in one that has a place first", async () => {
    const mailboxes = await connectMany("place-busy", MAIL_PROVIDER_JOB_CONCURRENCY + 3, 2);
    const other = await otherProcess("checks");
    await waitFor(() => other.asked().size === MAIL_PROVIDER_JOB_CONCURRENCY, "all places at work");
    const waiting = mailboxes.filter((mailbox) => !other.asked().has(mailbox.account));
    await untilTheyWait(waiting, "the checks that wait for a place");
    await startFolderSyncRuntime();
    await waitFor(() => allChecked(waiting), "the checks that waited");
    expect(other.child.exitCode).toBeNull();
  });

  for (const signal of ["SIGKILL", "SIGTERM"] as const) {
    test(`checks behind the try of a silent mail server go on elsewhere after ${signal}`, async () => {
      const mailboxes = await connectMany(`behind-${signal}`, 6, 2);
      for (const mailbox of mailboxes) {
        await recordProviderFailure(mailbox.resourceId, Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" }));
        await resetProviderBreaker(mailbox.resourceId);
      }
      const other = await otherProcess("checks");
      await waitFor(() => other.asked().size === 1, "the try");
      const waiting = mailboxes.filter((mailbox) => !other.asked().has(mailbox.account));
      expect(waiting).toHaveLength(5);
      await untilTheyWait(waiting, "the checks behind it");
      await other.end(signal);
      expect(waiting.flatMap(server.checked)).toEqual([]);
      await startFolderSyncRuntime();
      await waitFor(() => allChecked(waiting), "the checks that waited");
    });

    test(`checks that wait for a place go on elsewhere after ${signal}`, async () => {
      const mailboxes = await connectMany(`place-${signal}`, MAIL_PROVIDER_JOB_CONCURRENCY + 3, 2);
      const other = await otherProcess("checks");
      await waitFor(() => other.asked().size === MAIL_PROVIDER_JOB_CONCURRENCY, "all places at work");
      const waiting = mailboxes.filter((mailbox) => !other.asked().has(mailbox.account));
      expect(waiting).toHaveLength(3);
      await untilTheyWait(waiting, "the checks that wait for a place");
      await other.end(signal);
      await startFolderSyncRuntime();
      await waitFor(() => allChecked(waiting), "the checks that waited");
    });

    test(`a check goes on after an action that it let go first and whose process ended with ${signal}`, async () => {
      const mailbox = await server.connect(`gone-action-${signal}`, { folders: 6 });
      const other = await otherProcess("action", mailbox);
      // The action comes and ends during the second folder: the scheduler puts the Inbox first and the others in the
      // order of their random ids, so a folder with a certain name may be the last one. Only this mailbox counts: a
      // check that an earlier test left behind goes on as well once the scheduler runs.
      let checkedAtEnd: string[] = [];
      server.onStatus = async (account, path) => {
        if (account !== mailbox.account || path === "INBOX") return;
        server.onStatus = null;
        other.child.send("go");
        await waitFor(async () => (await providerLeaseWaiterCount(mailbox.resourceId, "barrier:")) === 1, "the action in line");
        await other.end(signal);
        checkedAtEnd = server.checked(mailbox);
      };
      await startFolderSyncRuntime();
      await submitDueFolderSyncs(100_000);
      await waitFor(() => allChecked([mailbox]), "the folders left");
      expect(server.checked(mailbox).toSorted()).toEqual([...mailbox.folders.keys()].toSorted());
      expect(checkedAtEnd, "folders before the end of the action; the other four could get lost").toHaveLength(2);
    });

    test(`a check goes on after other work that held its mailbox and whose process ended with ${signal}`, async () => {
      const mailbox = await server.connect(`gone-holder-${signal}`, { folders: 3 });
      const other = await otherProcess("holds", mailbox);
      await startFolderSyncRuntime();
      await submitDueFolderSyncs(100_000);
      await untilTheyWait([mailbox], "the check in line");
      await other.end(signal);
      await waitFor(() => allChecked([mailbox]), "every folder");
    });
  }
});
