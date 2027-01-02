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
import { addOldChat } from "./old-chats.test-fixture";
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
  /** What was learned in `releaseDatabase`, each with the agent who knows it. */
  const learnedBy = (agent: string) => ["entry", "forgotten entry", "run"].map((kind) => `${agent}: ${kind}`);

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

  /** One Core alone, from its start to its regular end. Returns what it printed. */
  const startAlone = async (url: string) => {
    const core = startCore(url, testSyncNamespace("core-start"));
    cleanup.push(core.end);
    await core.wait("armed");
    core.next();
    await core.wait("ready");
    core.next();
    expect(await core.child.exited).toBe(0);
    return core.log;
  };
  const agentLines = (log: string[]) => log.filter((line) => line.includes("✓ agents: "));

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
   * input of two chats. One of the texts is stored as JSON in a string. In the first chat Cloud also learned something about
   * the person.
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
    await sql`INSERT INTO ai.memories(short_id, user_id, kind, content, source, source_conversation_id, deleted_at)
      SELECT entry.short_id, ${person}::uuid, 'fact', entry.content, 'background', chat.id, entry.deleted_at
      FROM ai.conversations chat, (VALUES ('Entry1', 'entry', NULL), ('Entry2', 'forgotten entry', '2026-05-04T10:20:30Z'::timestamptz))
        AS entry(short_id, content, deleted_at) WHERE chat.short_id = 'Example1'`;
    await sql`INSERT INTO ai.memory_learning_runs(short_id, user_id, conversation_id, conversation_title)
      SELECT 'Run1', ${person}::uuid, id, 'run' FROM ai.conversations WHERE short_id = 'Example1'`;
    const state = async () => {
      const [row] = await sql<{ accounts: number; unlimited: number; created: number; drafts: string[]; learned: string[] }[]>`SELECT
        ARRAY(SELECT concat_ws(' ', draft.revision, draft.content->0->>'text', draft.updated_at = '2026-05-04T10:20:30Z') FROM ai.message_drafts draft
          WHERE draft.user_id = ${person}::uuid ORDER BY 1) AS drafts,
        ARRAY(SELECT concat(COALESCE(agent.name, 'nobody'), ': ', learned.what) FROM (
            SELECT agent_id, content AS what FROM ai.memories WHERE user_id = ${person}::uuid
            UNION ALL SELECT agent_id, conversation_title FROM ai.memory_learning_runs WHERE user_id = ${person}::uuid
          ) learned LEFT JOIN ai.agents agent ON agent.id = learned.agent_id AND agent.owner_user_id = ${person}::uuid ORDER BY 1) AS learned,
        (SELECT count(*)::int FROM auth.service_accounts WHERE delegated_user_id = ${person}::uuid) AS accounts,
        (SELECT count(*)::int FROM auth.service_account_credentials WHERE scopes IS NULL) AS unlimited,
        (SELECT count(*)::int FROM audit.events WHERE action = 'service_account.create' AND metadata->>'changeover' = 'true') AS created`;
      return { ...row };
    };
    /** Every row that the conversion to agents writes, with the transaction that wrote it last. */
    const written = async () =>
      (
        await sql<{ row: string }[]>`SELECT concat('draft ', draft.xmin, draft) AS row FROM ai.message_drafts draft
          UNION ALL SELECT concat('entry ', entry.xmin, entry) FROM ai.memories entry
          UNION ALL SELECT concat('run ', run.xmin, run) FROM ai.memory_learning_runs run
          UNION ALL SELECT concat('chat ', chat.xmin, chat) FROM ai.conversations chat
          UNION ALL SELECT concat('agent ', agent.xmin, agent) FROM ai.agents agent ORDER BY 1`
      ).map(({ row }) => row);
    return { url: database.url, state, written };
  };

  test("a database of the newest release is converted once", async () => {
    const { url, state } = await releaseDatabase();
    const [silent, converting] = conversionLines(await startTogether(url));
    expect(await state()).toEqual({ accounts: 3, unlimited: 3, created: 2, drafts: DRAFTS, learned: learnedBy("Gustav") });
    // The second one, which waited for the first, finds nothing to do.
    expect(silent).toEqual([]);
    expect(converting!.at(0)).toContain("can take several minutes");
    expect(converting!.at(-1)).toContain("done and saved");
  }, 120_000);

  test("the unsent text and the memories of a person both arrive with one start, and the next start changes neither", async () => {
    const { url, state, written } = await releaseDatabase();
    const lines = agentLines(await startAlone(url));
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain("message drafts, drafts 2,");
    expect(lines[2]).toContain("memories, entries 2, runs 1, observations 0");
    expect(lines[3]).toContain("chats, threads 2, removed with their person 0");
    expect(await state()).toMatchObject({ drafts: DRAFTS, learned: learnedBy("Gustav") });
    const before = await written();
    // With both chats and the new main chat.
    expect(before).toHaveLength(9);
    expect(agentLines(await startAlone(url))).toEqual([]);
    expect(await written()).toEqual(before);
  }, 180_000);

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
    expect(await state()).toEqual({ accounts: 1, unlimited: 0, created: 0, drafts: [], learned: learnedBy("nobody") });
  }, 120_000);

  test("the accounts are converted before the chats, and stay converted while chats of service accounts stop the start", async () => {
    const { url, state, written } = await releaseDatabase();
    // The only key of Ben has a limit, so the first conversion ends it and disables his account. The one of a Space waits.
    const [ben, limited, space] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${ben}::uuid, 'ben', 'local', 'user')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind, delegated_user_id, app_id, resource_type, resource_id) VALUES
      (${limited}::uuid, 'Secret program', 'user_delegated', ${ben}::uuid, NULL, NULL, NULL),
      (${space}::uuid, 'Secret space', 'resource_bound', NULL, 'spaces', 'space', 's_1')`;
    await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
      SELECT id, 'Reader', 'api_token', lpad(kind, 24, '0'), 'sha256:' || repeat('0', 64), '{read}' FROM auth.service_accounts
      WHERE id IN (${limited}::uuid, ${space}::uuid)`;
    await addOldChat({ person: ben });
    await addOldChat({ account: limited, title: "Secret title" });
    await addOldChat({ account: space, title: "Secret title", archived: true });
    const chats = async () =>
      (await sql<{ chat: object }[]>`SELECT to_jsonb(chat) AS chat FROM ai.conversations chat ORDER BY id`).map(({ chat }) => chat);
    // The accounts of the agents are new with the second conversion.
    const accounts = async () =>
      (
        await sql<{ row: string }[]>`SELECT concat('account ', account.xmin, account) AS row FROM auth.service_accounts account
          WHERE account.managed_for_type IS DISTINCT FROM 'core.agent'
          UNION ALL SELECT concat('key ', key.xmin, key) FROM auth.service_account_credentials key
          UNION ALL SELECT concat('ran ', ran.xmin, ran) FROM auth.service_account_changeover ran ORDER BY 1`
      ).map(({ row }) => row);
    const released = await chats();
    expect(released).toHaveLength(5);

    const refused = async () => {
      const core = startCore(url, testSyncNamespace("core-start"), "./core-start-production.test-fixture.ts");
      cleanup.push(core.end);
      const code = await Promise.race([core.child.exited, Bun.sleep(60_000).then(() => "still running")]);
      await core.end();
      const log = core.log.join("\n");
      expect(code).toBe(1);
      expect(log).toContain('The conversion to agents failed in the step "chats"');
      expect(log).toContain("chats of service accounts: 2.");
      expect(log).not.toMatch(/Secret (program|space|title)/);
      return core.log;
    };
    const first = await refused();
    expect(first.filter((line) => line.startsWith("[setup] core:")).slice(-2)).toEqual([
      "[setup] core:service-account-changeover",
      "[setup] core:agent-changeover",
    ]);
    expect(conversionLines([{ log: first }])[0]!.at(-1)).toContain("done and saved");
    // Everything about the accounts is done, and nothing about the chats.
    const halfway = { accounts: 3, unlimited: 3, created: 2, drafts: [], learned: learnedBy("nobody") };
    expect(await state()).toEqual(halfway);
    expect(await chats()).toMatchObject(released);
    expect(await sql`SELECT 1 FROM ai.agent_changeover`).toHaveLength(0);
    // The query of the upgrade guide still finds both, because the first conversion deletes no account.
    const found = await sql<{ status: string; chats: number }[]>`SELECT account.status, count(*)::int AS chats FROM ai.conversations chat
      JOIN auth.service_accounts account ON account.id = chat.created_by_service_account_id GROUP BY account.id, account.status ORDER BY 1`;
    expect(found.map((row) => ({ ...row }))).toEqual([
      { status: "disabled", chats: 1 },
      { status: "waiting", chats: 1 },
    ]);

    const [converted, rows] = [await accounts(), await written()];
    // The next start repeats only what is missing.
    expect(conversionLines([{ log: await refused() }])).toEqual([[]]);
    expect(await accounts()).toEqual(converted);
    expect(await written()).toEqual(rows);

    await sql`DELETE FROM ai.conversations WHERE created_by_service_account_id IS NOT NULL`;
    const last = await startAlone(url);
    expect(conversionLines([{ log: last }])).toEqual([[]]);
    expect(agentLines(last).at(-1)).toContain("chats, threads 3, removed with their person 0");
    expect(await accounts()).toEqual(converted);
    expect(await state()).toEqual({ ...halfway, drafts: DRAFTS, learned: learnedBy("Gustav") });
  }, 240_000);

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
    expect(await state()).toEqual({ accounts: 1, unlimited: 0, created: 0, drafts: [], learned: learnedBy("nobody") });
    expect(await sql`SELECT 1 FROM auth.service_account_changeover`).toHaveLength(0);

    await sql`DROP FUNCTION public.hold_changeover() CASCADE`.simple();
    await startTogether(url);
    expect(await state()).toEqual({ accounts: 3, unlimited: 3, created: 2, drafts: DRAFTS, learned: learnedBy("Gustav") });
  }, 180_000);
});
