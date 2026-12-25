import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createSync } from "@k2b/sync";
import { Hono } from "hono";
import {
  connectTestNats,
  requireDatabaseUrl,
  requireInfraUrl,
  suiteFor,
  testSyncNamespace,
} from "../../../../../scripts/fixtures/test-infra";
import { wrapProcessSync } from "../../_internal/process-sync";
import { describeTranscriptionFailure } from "../../ai/transcription";
import { aiTurnFailureFromThrown } from "../../ai/turn-failure";
import { sql } from "../../runtime/clients";
import type { AuthContext } from "../../server/middleware/auth";
import { requestLogger } from "../../server/middleware/request-logger";
import { notificationMailError } from "../notifications/email-mail";
import { createQuiesceController } from "../runtime-quiesce";
import { flushLogWrites, logger, trace } from "./index";
import { flushSyncTraceEvents, observeSyncEvent } from "./trace";

const schema = `database_error_${crypto.randomUUID().slice(0, 8)}`;
const people = `${schema}.people`;
const source = `database-error-${crypto.randomUUID()}`;
const console_: unknown[][] = [];
const spies: { mockRestore(): void }[] = [];

/** Parts of the values below; none of them may appear anywhere, not even cut off. */
const MARKS = ["Geheimnis", "Jürgen", "größ", "üüüüüüüü"];
const VALUES: [string, string][] = [
  ["German letters", "Geheimnis-Jürgen-größer@example.test"],
  ["a very long value", `Geheimnis${"ü".repeat(20_000)}größer`],
];

type Failure = { name: string; run: (value: string) => Promise<unknown>; facts: Record<string, string> };
const failures: Failure[] = [
  {
    name: "a unique key",
    run: async (value) => {
      await sql`INSERT INTO ${sql.unsafe(people)} (email, age) VALUES (md5(${value}) || 'Geheimnis', 1), (md5(${value}) || 'Geheimnis', 1)`;
    },
    facts: { code: "23505", schema, table: "people", constraint: "people_email_key" },
  },
  {
    name: "a check",
    run: async (value) => await sql`INSERT INTO ${sql.unsafe(people)} (nickname, age) VALUES (${value}, -1)`,
    facts: { code: "23514", schema, table: "people", constraint: "people_age_check" },
  },
  {
    name: "a missing value",
    run: async (value) => await sql`INSERT INTO ${sql.unsafe(people)} (nickname) VALUES (${value})`,
    facts: { code: "23502", schema, table: "people", column: "age" },
  },
  {
    name: "a foreign key",
    run: async (value) => await sql`INSERT INTO ${sql.unsafe(people)} (nickname, age, boss) VALUES (${value}, 1, md5(${value}))`,
    facts: { code: "23503", schema, table: "people", constraint: "people_boss_fkey" },
  },
  {
    name: "a wrong uuid",
    run: async (value) => await sql`SELECT ${value}::text::uuid`,
    facts: { code: "22P02", message: "invalid_text_representation" },
  },
  {
    name: "wrong JSON",
    run: async (value) => await sql`SELECT ${`{${value}`}::text::jsonb`,
    facts: { code: "22P02", message: "invalid_text_representation" },
  },
  {
    name: "a wrong date",
    run: async (value) => await sql`SELECT ${value}::text::date`,
    facts: { code: "22007", message: "invalid_datetime_format" },
  },
  {
    name: "a search word over the limit",
    run: async (value) => await sql`SELECT ${`'${value.repeat(Math.ceil(2_100 / value.length))}'`}::text::tsquery`,
    facts: { code: "54000", message: "program_limit_exceeded" },
  },
  {
    name: "a value inside the statement",
    run: async (value) => await sql.unsafe(`SELECT 1 '${value}' '${value}'`),
    facts: { code: "42601", message: "syntax_error" },
  },
  {
    name: "a trigger",
    run: async (value) => await sql`INSERT INTO ${sql.unsafe(people)} (nickname, age) VALUES (${value}, 99)`,
    facts: { code: "23514", message: "check_violation" },
  },
  {
    name: "an error several causes deep",
    run: async (value) => {
      try {
        await sql`SELECT ${value}::text::uuid`;
      } catch (cause) {
        const repeated = cause instanceof Error ? cause.message : "";
        throw new Error("Save failed", { cause: new Error(repeated, { cause: new Error(`Write failed: ${repeated}`, { cause }) }) });
      }
    },
    facts: { code: "22P02", message: "invalid_text_representation" },
  },
];

const expectNoValue = (text: string) => {
  for (const mark of MARKS) expect(text.includes(mark)).toBe(false);
};

/** Everything this file stored in the logs and traces, as an operator could read it. */
const stored = async (): Promise<{ logs: { metadata: { error?: unknown } }[]; spans: unknown[]; events: { attributes: unknown }[] }> => {
  await flushLogWrites();
  await flushSyncTraceEvents();
  const [logs, spans, events] = await Promise.all([
    sql`SELECT * FROM logging.entries WHERE source = ${source} OR metadata->>'path' LIKE ${`/${source}%`} ORDER BY id`,
    sql`SELECT * FROM logging.trace_spans WHERE source LIKE ${`${source}%`}`,
    sql`SELECT e.* FROM logging.trace_events e JOIN logging.trace_spans s USING (trace_id, span_id) WHERE s.source LIKE ${`${source}%`}`,
  ]);
  return { logs: [...logs], spans: [...spans], events: [...events] };
};

const forget = async () => {
  await sql`DELETE FROM logging.entries WHERE source = ${source} OR metadata->>'path' LIKE ${`/${source}%`}`;
  await sql`DELETE FROM logging.trace_spans WHERE source LIKE ${`${source}%`}`;
  console_.length = 0;
};

const child = async (mode: string, value: string) => {
  const run = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", new URL("./database-error.test-fixture.ts", import.meta.url).pathname, mode, people],
    env: {
      ...process.env,
      FIXTURE_VALUE: value,
      DATABASE_URL: requireDatabaseUrl(),
      REDIS_URL: requireInfraUrl("valkey"),
      NATS_SERVERS: requireInfraUrl("nats"),
      SYNC_NAMESPACE: testSyncNamespace("database-error-child"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([run.exited, new Response(run.stdout).text(), new Response(run.stderr).text()]);
  return { code, output: `${out}\n${err}` };
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("a database error an operator can read", () => {
  beforeAll(async () => {
    for (const level of ["log", "warn", "error"] as const)
      spies.push(spyOn(console, level).mockImplementation((...args) => void console_.push(args)));
    await sql
      .unsafe(`
      CREATE SCHEMA ${schema};
      CREATE TABLE ${people} (
        email text UNIQUE, nickname text, age int NOT NULL CHECK (age > 0), boss text REFERENCES ${people} (email)
      );
      CREATE FUNCTION ${schema}.refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.age = 99 THEN
          RAISE EXCEPTION 'No place for %', NEW.nickname
            USING ERRCODE = '23514', DETAIL = NEW.nickname, HINT = NEW.nickname;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER refuse BEFORE INSERT ON ${people} FOR EACH ROW EXECUTE FUNCTION ${schema}.refuse();
    `)
      .simple();
  });

  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    await forget();
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).simple();
  });

  for (const [kind, value] of VALUES) {
    test.each(failures)(`log, trace and answer name $name and not ${kind}`, async ({ name, run, facts }) => {
      await forget();
      const failure = await run(value).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      logger(source).error("Save failed", { error: failure });
      await trace.withSpan({ name, source }, () => run(value)).catch(() => undefined);
      const answer = await new Hono<AuthContext>()
        .use("*", requestLogger)
        .get(`/${source}`, async (c) => c.json(await run(value)))
        .onError((_, c) => c.json({ message: "Not saved" }, 500))
        .request(`/${source}`);
      expect([answer.status, await answer.json()]).toEqual([500, { message: "Not saved" }]);

      const { logs, spans, events } = await stored();
      expect(logs).toHaveLength(2);
      for (const { metadata } of logs) expect(metadata.error).toMatchObject(facts);
      const { message, ...database } = facts;
      expect(events[0]?.attributes).toMatchObject({
        ...(message ? { "exception.message": message } : {}),
        ...Object.fromEntries(Object.entries(database).map(([field, text]) => [`db.${field}`, text])),
      });
      expect(spans).toMatchObject([{ status: "error", status_message: expect.stringContaining(facts.code!) }]);
      expect(console_.length).toBeGreaterThan(0);
      expectNoValue(JSON.stringify({ logs, spans, events, console_ }));
    });
  }

  test.each(VALUES)("a failure that travels through another part of Cloud first still names the code and not %s", async (_, value) => {
    await forget();
    const failure = await sql`SELECT ${value}::text::uuid`.then(
      () => undefined,
      (error: unknown) => error,
    );
    const stopped = (await Promise.allSettled([Promise.reject(failure)]))[0];
    const log = logger(source);
    log.error("AI turn failed", { error: aiTurnFailureFromThrown(failure, "AI turn failed").detail });
    log.error("Batch failed", { error: notificationMailError(failure) });
    log.error("Task stopped", { error: stopped?.status === "rejected" ? stopped.reason : undefined });
    log.error("Transcription failed", { error: describeTranscriptionFailure(failure, "configuration") });

    const { logs } = await stored();
    expect(logs).toHaveLength(4);
    for (const { metadata } of logs) expect(metadata.error).toMatchObject({ code: "22P02", message: "invalid_text_representation" });
    expectNoValue(JSON.stringify({ logs, console_ }));
    // The text that people read in the history of a batch is not for operators and stays as it was.
    expect(notificationMailError(failure).message).toBe(`invalid input syntax for type uuid: "${value}"`);
  });

  test("a failed job names the check in its dead letter and trace, and its own handler still gets the database error", async () => {
    await forget();
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("database-error");
    const sync = wrapProcessSync(
      createSync({ connection, namespace, application: "database-error-test", defaults: { replicas: 1 }, observe: observeSyncEvent }),
      { connection, namespace },
      createQuiesceController(),
    );
    try {
      const job = sync.job<{ index: number }>({ id: source, delivery: { maxAttempts: 1 } });
      await sync.ready();
      const seen: unknown[] = [];
      const handled = Promise.withResolvers<void>();
      const worker = await job.process(
        {
          onError: ({ error }) => {
            seen.push("errno" in error ? error.errno : error.message);
            if (seen.length === VALUES.length) handled.resolve();
            return { action: "retry" };
          },
        },
        async ({ input }) => {
          await sql`INSERT INTO ${sql.unsafe(people)} (nickname, age) VALUES (${VALUES[input.index]![1]}, -1)`;
        },
      );
      for (const index of VALUES.keys()) await job.submit({ key: `save-${index}`, input: { index } });
      await handled.promise;
      worker.stop();
      await worker.drain({ timeoutMs: 5_000 });
      expect(seen).toEqual(VALUES.map(() => "23514"));

      const text = `new row for relation "people" violates check constraint "people_age_check" (23514, table ${people}, constraint people_age_check)`;
      const letters = await job.deadLetters.list();
      expect(letters.map(({ error }) => error)).toEqual(VALUES.map(() => text));
      const { spans, events } = await stored();
      expect(spans).toHaveLength(VALUES.length);
      expectNoValue(JSON.stringify({ letters, spans, events, console_ }));
    } finally {
      await sync.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  }, 40_000);

  test("a failed pump keeps the text that people read in its state, without code and table", async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("database-error-pump");
    const sync = wrapProcessSync(
      createSync({ connection, namespace, application: "database-error-test", defaults: { replicas: 1 } }),
      { connection, namespace },
      createQuiesceController(),
    );
    const statements = {
      check: () => sql`INSERT INTO ${sql.unsafe(people)} (age) VALUES (-1)`,
      uuid: () => sql`SELECT 'made-up value'::uuid`,
    };
    try {
      const pump = sync.pump<{ refusal: keyof typeof statements }, never, { key: string }>({
        id: `${source}-pump`,
        retry: { maxAttempts: 1 },
        pull: async () => ({ items: [{ key: "one" }], nextCursor: null }),
        dispatch: async ({ input }) => {
          await statements[input.refusal]();
        },
      });
      await sync.ready();
      const worker = await pump.process();
      const texts: Record<string, string | undefined> = {};
      for (const refusal of ["check", "uuid"] as const) {
        await pump.start({ key: refusal, input: { refusal } });
        let state = await pump.get({ key: refusal });
        while (state?.status !== "failed") {
          await Bun.sleep(20);
          state = await pump.get({ key: refusal });
        }
        texts[refusal] = state.lastError;
      }
      worker.stop();
      await worker.drain({ timeoutMs: 5_000 });
      expect(texts).toEqual({
        check: 'new row for relation "people" violates check constraint "people_age_check"',
        uuid: 'invalid input syntax for type uuid: "made-up value"',
      });
    } finally {
      await sync.drain({ timeoutMs: 5_000 });
      await connection.drain();
    }
  }, 40_000);

  test.each(VALUES)("a route without an error handler and a forgotten promise print the constraint and not %s", async (_, value) => {
    const { code, output } = await child("routes", value);
    expect(code).toBe(0);
    expect(output).toContain("/route answered 500: Internal Server Error");
    expect(output).toContain("/wrapped answered 500: Internal Server Error");
    expect(output.split(`(23514, table ${people}, constraint people_age_check)`).length - 1).toBeGreaterThanOrEqual(3);
    expect(output).toContain("Handled");
    expect(output).toContain("still running");
    expectNoValue(output);
  });

  test.each(VALUES)("an application that ends during its start prints the constraint and not %s", async (_, value) => {
    const { code, output } = await child("startup", value);
    expect(code).not.toBe(0);
    expect(output).toContain(`(23514, table ${people}, constraint people_age_check)`);
    expectNoValue(output);
  });
});
