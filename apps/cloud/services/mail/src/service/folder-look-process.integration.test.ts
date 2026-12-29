import { afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { redis, sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { useCheckedMailboxes } from "./folder-look-fixture";
import { startFolderSyncRuntime, stopFolderSyncRuntime } from "./sync-runtime";

setDefaultTimeout(90_000);

const waitFor = async (ready: () => Promise<boolean> | boolean, what: string, timeoutMs: number): Promise<void> => {
  const deadline = performance.now() + timeoutMs;
  while (!(await ready())) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
};

// No scheduler runs here, so a look that is lost with its process stays lost. This process is the one
// that goes on.
suiteFor(
  "database",
  "nats",
  "valkey",
)("mail looks into folders when another Mail process ends", () => {
  const server = useCheckedMailboxes();
  const children: Bun.Subprocess[] = [];
  const nothingDue = async (): Promise<void> => {
    for (const { id } of await sql<{ id: string }[]>`SELECT id FROM mail.folders`) await redis.set(`mail:sync-recent:${id}`, "1");
  };

  // Folders of other tests are not due: someone just asked for them.
  beforeAll(nothingDue);
  afterEach(async () => {
    for (const child of children.splice(0)) {
      child.kill("SIGKILL");
      await child.exited;
    }
    await stopFolderSyncRuntime();
    await nothingDue();
  });

  // A stopped process gives its look back at once. Of a killed one, the queue hears nothing for 30 seconds;
  // the scheduler asks for these folders again after 60.
  for (const [signal, withinMs] of [
    ["SIGTERM", 15_000],
    ["SIGKILL", 45_000],
  ] as const)
    test(`the folders of a look go on elsewhere after ${signal}`, async () => {
      const mailbox = await server.connect(`ends-${signal}`, { folders: 5 });
      const message = server.deliver(mailbox, "Folder-3");
      const events: string[] = [];
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          new URL("./folder-look-process.test-fixture.ts", import.meta.url).pathname,
          process.env.SYNC_NAMESPACE!,
        ],
        // `bun run test` preloads the test gate through BUN_OPTIONS, which would give this process another
        // database and another Sync namespace.
        {
          env: { ...process.env, BUN_OPTIONS: "--no-env-file" },
          stdout: "ignore",
          stderr: "inherit",
          ipc: (event) => events.push(String(event)),
        },
      );
      children.push(child);
      await waitFor(() => events.includes(`asked ${mailbox.account}`) || child.exitCode !== null, "the look of the other process", 30_000);
      expect(child.exitCode).toBeNull();

      child.kill(signal);
      await child.exited;
      const ended = performance.now();
      expect(await server.stored(mailbox, "Folder-3")).toEqual([]);
      server.statuses.length = 0;
      await startFolderSyncRuntime();
      await waitFor(async () => (await server.stored(mailbox, "Folder-3")).length > 0, "the message", withinMs);
      expect(performance.now() - ended).toBeLessThan(withinMs);
      expect(await server.stored(mailbox, "Folder-3")).toEqual([message]);
      expect(new Set(server.statuses.filter((status) => status.look).map((status) => status.path))).toEqual(
        new Set(mailbox.folders.keys()),
      );
    });
});
