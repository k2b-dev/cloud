// biome-ignore assist/source/organizeImports: Resolve test targets before any runtime imports.
import {
  createDisposableDatabase,
  requireInfraUrl,
  suiteFor,
  testSyncNamespace,
  useMigratedDatabase,
} from "../../../../../scripts/fixtures/test-infra";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { afterEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { SQL } from "bun";
import { toReleaseSchema } from "./service-account-release.test-fixture";

type Report = { event: string; at: number; message?: string };

/** A Core process of its own; `log` holds everything that it prints. */
const startCore = (url: string, namespace: string) => {
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", new URL("./core-start.test-fixture.ts", import.meta.url).pathname],
    env: {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_URL: url,
      NATS_SERVERS: requireInfraUrl("nats"),
      REDIS_URL: requireInfraUrl("valkey"),
      SYNC_NAMESPACE: namespace,
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reports: Report[] = [];
  const log: string[] = [];
  const read = async (stream: ReadableStream<Uint8Array>) => {
    for await (const line of createInterface({ input: Readable.from(stream) })) {
      log.push(line);
      if (line.startsWith('{"event"')) reports.push(JSON.parse(line) as Report);
    }
  };
  const output = Promise.all([read(child.stdout), read(child.stderr)]);
  const at = (event: string) => reports.find((report) => report.event === event)?.at;
  return {
    child,
    log,
    at,
    next: () => {
      child.stdin.write("next\n");
      child.stdin.flush();
    },
    wait: async (event: string) => {
      const deadline = Date.now() + 100_000;
      while (at(event) === undefined) {
        const failed = reports.find((report) => report.event === "failed");
        if (failed) throw new Error(`Core did not start: ${failed.message}`);
        if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Core never reached ${event}:\n${log.slice(-20).join("\n")}`);
        await Bun.sleep(20);
      }
    },
    end: async () => {
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
      await output;
    },
  };
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("two starts of Core at the same moment", () => {
  const cleanup: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) await step();
  });

  /** Both run the whole setup, one after the other, and both are ready afterwards. */
  const startTogether = async (url: string) => {
    const namespace = testSyncNamespace("core-start");
    const cores = [startCore(url, namespace), startCore(url, namespace)];
    cleanup.push(...cores.map((core) => core.end));
    await Promise.all(cores.map((core) => core.wait("armed")));
    for (const core of cores) core.next();
    await Promise.all(cores.map((core) => core.wait("ready")));
    const [first, second] = cores
      .map((core) => ({ start: core.at("setup-start")!, end: core.at("setup-end")! }))
      .sort((a, b) => a.start - b.start);
    expect(first!.end).toBeLessThanOrEqual(second!.start);
    for (const core of cores) expect(core.log.join("\n")).not.toMatch(/tuple concurrently updated|duplicate key value/);
    for (const core of cores) core.next();
    expect(await Promise.all(cores.map((core) => core.child.exited))).toEqual([0, 0]);
  };

  test("an empty database gets its tables once", async () => {
    const database = await createDisposableDatabase("core_start_empty");
    cleanup.push(database.drop);
    await startTogether(database.url);
    const db = new SQL(database.url);
    cleanup.push(() => db.close());
    const [row] = await db<{ ran: number; entries: number }[]>`SELECT (SELECT count(*)::int FROM auth.service_account_changeover) AS ran,
      (SELECT count(*)::int FROM audit.events WHERE metadata->>'changeover' = 'true') AS entries`;
    expect({ ...row }).toEqual({ ran: 1, entries: 0 });
  }, 120_000);

  test("a database of the newest release is converted once", async () => {
    const database = await useMigratedDatabase("core_start_release");
    cleanup.push(database.drop);
    const [person, account] = [crypto.randomUUID(), crypto.randomUUID()];
    await toReleaseSchema();
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${person}::uuid, 'ada', 'local', 'user')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind, delegated_user_id)
      VALUES (${account}::uuid, 'Personal API keys', 'user_delegated', ${person}::uuid)`;
    await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
      SELECT ${account}::uuid, 'Key ' || n, 'api_token', lpad(n::text, 24, '0'), 'sha256:' || repeat('0', 64), '{}' FROM generate_series(1, 3) n`;
    await startTogether(database.url);
    const [row] = await sql<{ accounts: number; unlimited: number; created: number }[]>`SELECT
      (SELECT count(*)::int FROM auth.service_accounts WHERE owned_by_user_id = ${person}::uuid) AS accounts,
      (SELECT count(*)::int FROM auth.service_account_credentials WHERE scopes IS NULL) AS unlimited,
      (SELECT count(*)::int FROM audit.events WHERE action = 'service_account.create' AND metadata->>'changeover' = 'true') AS created`;
    expect({ ...row }).toEqual({ accounts: 3, unlimited: 3, created: 2 });
  }, 120_000);
});
