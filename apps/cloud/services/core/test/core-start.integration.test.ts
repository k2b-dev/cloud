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
const startCore = (url: string, namespace: string, fixture = "./core-start.test-fixture.ts") => {
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", new URL(fixture, import.meta.url).pathname],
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

  /** The texts of `releaseDatabase`, each with the version and the time that it had at the chat. */
  const DRAFTS = ["3 Quote for linen t", "5 Which table fits? t"];

  /** What each of them says about the conversion of the service accounts. */
  const conversionLines = (cores: { log: string[] }[]) =>
    cores
      .map((core) => core.log.filter((line) => line.startsWith("[setup] service-account-changeover: ")))
      .sort((a, b) => a.length - b.length);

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
    return cores;
  };

  test("an empty database gets its tables once", async () => {
    const database = await createDisposableDatabase("core_start_empty");
    cleanup.push(database.drop);
    const cores = await startTogether(database.url);
    expect(conversionLines(cores)).toEqual([[], []]);
    const db = new SQL(database.url);
    cleanup.push(() => db.close());
    const [row] = await db<{ ran: number; entries: number }[]>`SELECT (SELECT count(*)::int FROM auth.service_account_changeover) AS ran,
      (SELECT count(*)::int FROM audit.events WHERE metadata->>'changeover' = 'true') AS entries`;
    expect({ ...row }).toEqual({ ran: 1, entries: 0 });
  }, 120_000);

  /**
   * A database as the newest release leaves it, with one person who has three keys at the shared account and a text in the
   * input of two chats. One of the texts is stored as JSON in a string.
   */
  const releaseDatabase = async () => {
    const database = await useMigratedDatabase("core_start_release");
    cleanup.push(database.drop);
    const [person, account] = [crypto.randomUUID(), crypto.randomUUID()];
    await toReleaseSchema();
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${person}::uuid, 'ada', 'local', 'user')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind, delegated_user_id)
      VALUES (${account}::uuid, 'Personal API keys', 'user_delegated', ${person}::uuid)`;
    await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
      SELECT ${account}::uuid, 'Key ' || n, 'api_token', lpad(n::text, 24, '0'), 'sha256:' || repeat('0', 64), '{}' FROM generate_series(1, 3) n`;
    await sql`INSERT INTO ai.conversations(short_id, title, created_by_user_id, draft_content, draft_revision, draft_updated_at) VALUES
      ('Example1', 'Example', ${person}::uuid, '[{"type":"text","text":"Quote for linen"}]', 3, '2026-05-04T10:20:30Z'),
      ('Example2', 'Example', ${person}::uuid, to_jsonb('[{"type":"text","text":"Which table fits?"}]'::text), 5, '2026-05-04T10:20:30Z')`;
    const state = async () => {
      const [row] = await sql<{ accounts: number; unlimited: number; created: number; drafts: string[] }[]>`SELECT
        ARRAY(SELECT concat_ws(' ', draft.revision, draft.content->0->>'text', draft.updated_at = '2026-05-04T10:20:30Z') FROM ai.message_drafts draft
          WHERE draft.user_id = ${person}::uuid ORDER BY 1) AS drafts,
        (SELECT count(*)::int FROM auth.service_accounts WHERE delegated_user_id = ${person}::uuid) AS accounts,
        (SELECT count(*)::int FROM auth.service_account_credentials WHERE scopes IS NULL) AS unlimited,
        (SELECT count(*)::int FROM audit.events WHERE action = 'service_account.create' AND metadata->>'changeover' = 'true') AS created`;
      return { ...row };
    };
    return { url: database.url, state };
  };

  test("a database of the newest release is converted once", async () => {
    const { url, state } = await releaseDatabase();
    const [silent, converting] = conversionLines(await startTogether(url));
    expect(await state()).toEqual({ accounts: 3, unlimited: 3, created: 2, drafts: DRAFTS });
    // The second one, which waited for the first, finds nothing to do.
    expect(silent).toEqual([]);
    expect(converting!.at(0)).toContain("can take several minutes");
    expect(converting!.at(-1)).toContain("done and saved");
  }, 120_000);

  // Docker and Compose see a failed setup only when the process ends.
  test("a Core whose conversion fails ends its process, and says at which step without a value from the database", async () => {
    const { url, state } = await releaseDatabase();
    await sql`CREATE FUNCTION public.refuse_changeover() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'refused %', NEW.target_label; END $$`.simple();
    await sql`CREATE TRIGGER refuse_changeover BEFORE INSERT ON audit.events FOR EACH ROW
      WHEN (NEW.metadata->>'changeover' = 'true') EXECUTE FUNCTION public.refuse_changeover()`.simple();
    const core = startCore(url, testSyncNamespace("core-start"), "./core-start-production.test-fixture.ts");
    cleanup.push(core.end);
    const code = await Promise.race([core.child.exited, Bun.sleep(60_000).then(() => "still running")]);
    await core.end();
    expect({ code, failed: conversionLines([core])[0]!.at(-1) }).toEqual({
      code: 1,
      failed: expect.stringMatching(
        /^\[setup\] service-account-changeover: step 4 of \d+, one account for each key of a person: failed after \d+\.\d s\. The database is as it was before the conversion\.$/,
      ),
    });
    expect(core.log.join("\n")).not.toContain("refused");
    expect(core.log.join("\n")).not.toMatch(/Key [123]\b/);
    expect(await state()).toEqual({ accounts: 1, unlimited: 0, created: 0, drafts: [] });
  }, 120_000);

  test("a Core that is killed in the middle of the conversion changes nothing, and the next start converts", async () => {
    const { url, state } = await releaseDatabase();
    // The first entry that the conversion writes to the audit log waits for this lock.
    await sql`CREATE FUNCTION public.hold_changeover() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(6929); RETURN NEW; END $$`.simple();
    await sql`CREATE TRIGGER hold_changeover BEFORE INSERT ON audit.events FOR EACH ROW
      WHEN (NEW.metadata->>'changeover' = 'true') EXECUTE FUNCTION public.hold_changeover()`.simple();
    const waiting = async () => {
      const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory' AND objid = 6929 AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
      return row!.n;
    };
    const killed = startCore(url, testSyncNamespace("core-start"));
    cleanup.push(killed.end);
    const holder = new SQL(url, { max: 1 });
    cleanup.push(() => holder.close());
    await holder`SELECT pg_advisory_lock(6929)`;
    await killed.wait("armed");
    killed.next();
    const deadline = Date.now() + 60_000;
    while ((await waiting()) === 0) {
      if (Date.now() > deadline) throw new Error(`The conversion never began:\n${killed.log.slice(-20).join("\n")}`);
      await Bun.sleep(20);
    }
    await killed.end();
    await holder`SELECT pg_advisory_unlock(6929)`;
    expect(killed.at("setup-end")).toBeUndefined();
    // Postgres notices the lost connection and takes the transaction back; this lock waits for that.
    await sql.begin((tx) => tx`LOCK TABLE auth.service_accounts IN ACCESS EXCLUSIVE MODE`.simple());
    expect(await state()).toEqual({ accounts: 1, unlimited: 0, created: 0, drafts: [] });
    expect(await sql`SELECT 1 FROM auth.service_account_changeover`).toHaveLength(0);

    await sql`DROP FUNCTION public.hold_changeover() CASCADE`.simple();
    await startTogether(url);
    expect(await state()).toEqual({ accounts: 3, unlimited: 3, created: 2, drafts: DRAFTS });
  }, 180_000);
});
