import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createSync, type Sync } from "@k2b/sync";
import { migrate as migrateAudit } from "../../../../../apps/cloud/services/core/src/migrate/core/audit";
import { migrate } from "../../../../../apps/cloud/services/core/src/migrate/core/outgoing-mail";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { connectTestNats, suiteFor, testSyncNamespace, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { deleteTestNamespace } from "../../../../../scripts/fixtures/test-sync";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../_internal/process-identity";
import { bindProcessSync, unbindProcessSync } from "../../_internal/process-sync";
import type { MailEnqueueOptions, MailMessage, MailServiceError } from "../../contracts/outgoing-mail";
import { sql } from "../../runtime/clients";
import { requestSql, withRequestSql } from "../../runtime/request-sql";
import { audit } from "../audit";
import { mail } from "./index";
import { messageAttachmentRefs, outgoingMailMessages } from "./messages";
import { outgoingMailStore } from "./store";
import { mailAttachments } from "./sync";

const input: MailMessage = { to: ["reader@example.org"], subject: "Hello", text: "Hello" };
const stopWaiting = AbortSignal.abort();
/** Long enough to reach the held step on a busy machine; the step itself never ends before the test releases it. */
const LIMIT = 400;
/** For calls that are expected to succeed. */
const ROOMY = 30_000;
type Outcome = { ok: true; ids: string[] } | { ok: false; error: MailServiceError };
/** Both entry points answer with the same outcomes. */
const calls: Record<"send" | "enqueue", (message: MailMessage, options?: MailEnqueueOptions) => Promise<Outcome>> = {
  send: async (message, options) => {
    const result = await mail.send(message, { signal: stopWaiting, ...options });
    return result.ok ? { ok: true, ids: [result.data.id] } : result;
  },
  enqueue: async (message, options) => {
    const result = await mail.enqueue([message], options);
    return result.ok ? { ok: true, ids: result.data.ids } : result;
  },
};
const notAccepted = { ok: false, error: { code: "mail_unavailable", status: 500, acceptance: "not_accepted" } };
const unknown = { ok: false, error: { code: "mail_unavailable", status: 500, acceptance: "unknown" } };

suiteFor(
  "database",
  "nats",
  "valkey",
)("the limit and the outcomes of accepting outgoing mail", () => {
  let fresh: Awaited<ReturnType<typeof useFreshDatabase>>;
  let connection: Awaited<ReturnType<typeof connectTestNats>>;
  let sync: Sync;
  let namespace: string;
  beforeAll(async () => {
    fresh = await useFreshDatabase("outgoing_mail_acceptance");
    await sql`CREATE SCHEMA settings`.simple();
    await sql`CREATE TABLE settings.entries(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`.simple();
    await migrate();
    await migrateAudit();
    connection = await connectTestNats({ ignoreClusterUpdates: true });
    namespace = testSyncNamespace("outgoing-mail-acceptance");
    sync = createSync({ connection, namespace, application: "core", defaults: { replicas: 1 } });
    bindProcessSync(sync);
    await sync.ready();
    // Runs inside COMMIT: 'hold' waits for the test's lock there, 'fail' makes COMMIT itself fail.
    await sql`CREATE TABLE public.commit_gate(mode TEXT NOT NULL)`.simple();
    await sql`CREATE FUNCTION public.commit_gate() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS(SELECT 1 FROM public.commit_gate WHERE mode = 'hold') THEN PERFORM pg_advisory_xact_lock(6621); END IF;
        IF EXISTS(SELECT 1 FROM public.commit_gate WHERE mode = 'fail') THEN RAISE EXCEPTION 'commit refused'; END IF;
        RETURN NULL;
      END $$`.simple();
    await sql`CREATE CONSTRAINT TRIGGER commit_gate AFTER INSERT ON outgoing_mail.messages
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.commit_gate()`.simple();
  });
  beforeEach(async () => {
    clearProcessApplicationId();
    bindProcessApplicationId("inventory", ["mail:send"]);
    await sql`DELETE FROM public.commit_gate`;
    await sql`DELETE FROM outgoing_mail.messages`;
    await sql`DELETE FROM outgoing_mail.profiles`;
    await sql`DELETE FROM audit.events`;
    await outgoingMailStore.put(
      "alerts",
      {
        name: "Alerts",
        fromAddress: "alerts@example.org",
        fromName: null,
        smtpHost: "smtp.example.org",
        smtpPort: 587,
        smtpSecure: false,
        smtpUser: null,
        pacePerMinute: 60,
        dailyRecipientLimit: 1000,
        maxAttachmentBytes: 1024,
      },
      { actor: { uid: "mail-acceptance-test" } },
    );
  });
  const release: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const run of release.splice(0)) await run();
  });
  afterAll(async () => {
    clearProcessApplicationId();
    unbindProcessSync();
    await sync?.drain();
    if (namespace) await deleteTestNamespace(namespace);
    await connection?.drain();
    await sql.close();
    await fresh?.drop();
  });

  /** Holds locks in another transaction until the test, or its cleanup, releases them. */
  const hold = async (lock: (tx: typeof sql) => Promise<unknown>) => {
    const held = Promise.withResolvers<void>();
    const free = Promise.withResolvers<void>();
    const holder = sql.begin(async (tx) => {
      await lock(tx);
      held.resolve();
      await free.promise;
    });
    await Promise.race([held.promise, holder]);
    const end = async () => {
      free.resolve();
      await holder;
    };
    release.push(end);
    return end;
  };
  const until = async (done: () => Promise<boolean>) => {
    while (!(await done())) await Bun.sleep(10);
  };
  const advisory = async (granted: boolean) => {
    const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory'
      AND granted = ${granted} AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    return row!.count;
  };
  /** Every transaction of an abandoned call has ended. */
  const settled = () =>
    until(async () => {
      const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle' AND backend_type = 'client backend'`;
      return row!.count === 0;
    });
  const recorded = () => sql<{ id: string; idempotency_key: string | null }[]>`SELECT id, idempotency_key FROM outgoing_mail.messages`;
  const attachment = (content: ReadableStream<Uint8Array> | Uint8Array) => [{ filename: "a.txt", contentType: "text/plain", content }];
  /** Sends one byte, then never another. */
  const stuckStream = () => {
    const cancelled = Promise.withResolvers<void>();
    const content = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new Uint8Array([1])),
      cancel: () => cancelled.resolve(),
    });
    return { content, cancelled: cancelled.promise };
  };

  for (const [name, call] of Object.entries(calls)) {
    describe(name, () => {
      test("a stalled attachment ends at the limit, is cancelled, and the message is never accepted", async () => {
        const stuck = stuckStream();
        const put = spyOn(mailAttachments(), "put");
        try {
          expect(await call({ ...input, key: "stalled", attachments: attachment(stuck.content) }, { acceptWithinMs: LIMIT })).toMatchObject(
            notAccepted,
          );
          await stuck.cancelled;
          const { tenantId, key } = put.mock.calls[0]![0];
          await until(async () => (await mailAttachments().info({ tenantId: tenantId!, key })) === null);
        } finally {
          put.mockRestore();
        }
        await settled();
        expect(await recorded()).toHaveLength(0);
        // The denied call stays visible in the audit log, written without holding up the caller.
        await until(async () => {
          const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM audit.events
            WHERE action = 'outgoing_mail.send' AND outcome = 'denied'`;
          return row!.count === 1;
        });
      });

      test("a stalled readiness check ends at the limit without a record", async () => {
        const ready = spyOn(mailAttachments(), "ready").mockImplementation(() => new Promise(() => {}));
        try {
          expect(await call({ ...input, key: "not-ready" }, { acceptWithinMs: LIMIT })).toMatchObject(notAccepted);
        } finally {
          ready.mockRestore();
        }
        expect(await recorded()).toHaveLength(0);
      });

      test("an exhausted connection pool ends at the limit, and the late connection accepts nothing", async () => {
        const reserved = await Promise.all(Array.from({ length: sql.options.max ?? 10 }, () => sql.reserve()));
        try {
          expect(await call(input, { acceptWithinMs: LIMIT })).toMatchObject(notAccepted);
        } finally {
          for (const connection of reserved) connection.release();
        }
        await settled();
        expect(await recorded()).toHaveLength(0);
      });

      const locks: Record<string, (tx: typeof sql) => Promise<unknown>> = {
        "the profile row": async (tx) => await tx`SELECT id FROM outgoing_mail.profiles FOR UPDATE`,
        "the quota lock": async (tx) =>
          await tx`SELECT pg_advisory_xact_lock(hashtextextended('["inventory","' || id || '"]', 2)) FROM outgoing_mail.profiles`,
      };
      for (const [lock, take] of Object.entries(locks))
        test(`waiting for ${lock} ends at the limit on both sides, and the message is not accepted once it is free`, async () => {
          const free = await hold(take);
          const message = { ...input, key: "locked" };
          expect(await call(message, { acceptWithinMs: LIMIT })).toMatchObject(notAccepted);
          // The server gave up as well: while the lock is still held, only its holder has a transaction open.
          await until(async () => {
            const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_locks l
              JOIN pg_stat_activity a USING (pid) WHERE a.datname = current_database() AND NOT l.granted`;
            return row!.count === 0;
          });
          await free();
          await settled();
          expect(await recorded()).toHaveLength(0);
          expect(await call(message, { acceptWithinMs: ROOMY })).toMatchObject({ ok: true });
          expect(await recorded()).toHaveLength(1);
        });

      test("a COMMIT still running at the limit is open, and a retry with the same key never calls it refused", async () => {
        await sql`INSERT INTO public.commit_gate VALUES ('hold')`;
        const free = await hold(async (tx) => await tx`SELECT pg_advisory_xact_lock(6621)`);
        const message = { ...input, key: "slow-commit", attachments: attachment(new Uint8Array([42])) };
        expect(await call(message, { acceptWithinMs: LIMIT })).toMatchObject(unknown);
        // The first COMMIT is still waiting, so its outcome is still open for the retry too.
        expect(await advisory(false)).toBeGreaterThan(0);
        expect(await call(message, { acceptWithinMs: LIMIT })).toMatchObject(unknown);
        await sql`DELETE FROM public.commit_gate`;
        const retry = call(message, { acceptWithinMs: ROOMY });
        await free();
        const result = await retry;
        const rows = await recorded();
        expect(rows).toHaveLength(1);
        expect(result).toEqual({ ok: true, ids: [rows[0]!.id] });
        // The open call kept the attachment for the message it may have recorded.
        for (const ref of messageAttachmentRefs((await outgoingMailMessages.read(rows[0]!.id))!))
          expect(await mailAttachments().info({ tenantId: ref.tenantId, key: ref.key })).not.toBeNull();
      });

      test("the database refuses a COMMIT that arrives after the limit", async () => {
        const original = sql.begin.bind(sql);
        const resume = Promise.withResolvers<void>();
        const late = Promise.withResolvers<unknown>();
        const begin = spyOn(sql, "begin").mockImplementation((run) => {
          if (typeof run !== "function") throw new Error("Expected transaction callback");
          let commits = false;
          const transaction = original(async (tx) => {
            const result: unknown = await run(tx);
            commits = !!result && typeof result === "object" && "created" in result;
            // This process stalls between its last check and COMMIT.
            if (commits) await resume.promise;
            return result;
          });
          transaction.then(
            () => commits && late.resolve("committed"),
            (error: unknown) => commits && late.resolve(error),
          );
          return transaction;
        });
        const message = { ...input, key: "late-commit" };
        try {
          expect(await call(message, { acceptWithinMs: LIMIT })).toMatchObject(unknown);
          await settled();
          resume.resolve();
          expect(await late.promise).toBeInstanceOf(Error);
        } finally {
          begin.mockRestore();
        }
        expect(await recorded()).toHaveLength(0);
        expect(await call(message, { acceptWithinMs: ROOMY })).toMatchObject({ ok: true });
        expect(await recorded()).toHaveLength(1);
      });

      test("a call whose last step ends after the limit rolls back instead of sending COMMIT", async () => {
        const original = audit.record;
        const resume = Promise.withResolvers<void>();
        const writes: Promise<unknown>[] = [];
        // The accepted message is written; its audit entry, the last step before COMMIT, comes too late.
        const record = spyOn(audit, "record").mockImplementation((entry, db) => {
          const write = entry.outcome === "allowed" ? resume.promise.then(() => original(entry, db)) : original(entry, db);
          writes.push(write.catch(() => {}));
          return write;
        });
        try {
          expect(await call({ ...input, key: "late-step" }, { acceptWithinMs: LIMIT })).toMatchObject(notAccepted);
          resume.resolve();
          await Promise.all(writes);
        } finally {
          record.mockRestore();
        }
        await settled();
        expect(await recorded()).toHaveLength(0);
      });

      test("a lost COMMIT reply without a usable recovery is open, and the retry returns the recorded message", async () => {
        const original = sql.begin.bind(sql);
        let lost = false;
        const begin = spyOn(sql, "begin").mockImplementation(async (run) => {
          if (typeof run !== "function") throw new Error("Expected transaction callback");
          if (lost) throw new Error("Recovery storage unavailable");
          const result: unknown = await original(run);
          if (!result || typeof result !== "object" || !("created" in result)) return result;
          lost = true;
          throw new Error("Commit reply lost");
        });
        const known = spyOn(outgoingMailMessages, "known");
        const lookup = known.getMockImplementation() ?? outgoingMailMessages.known;
        known.mockImplementation((...args) => (lost ? Promise.reject(new Error("Recovery storage unavailable")) : lookup(...args)));
        const message = { ...input, key: "lost-reply", attachments: attachment(new Uint8Array([42])) };
        try {
          expect(await call(message)).toMatchObject(unknown);
        } finally {
          begin.mockRestore();
          known.mockRestore();
        }
        const [row] = await recorded();
        const refs = messageAttachmentRefs((await outgoingMailMessages.read(row!.id))!);
        expect(refs).toHaveLength(1);
        for (const ref of refs) expect(await mailAttachments().info({ tenantId: ref.tenantId, key: ref.key })).not.toBeNull();
        expect(await call(message)).toEqual({ ok: true, ids: [row!.id] });
        expect(await recorded()).toHaveLength(1);
      });

      test("a COMMIT that fails is settled as not accepted and removes its uploads", async () => {
        await sql`INSERT INTO public.commit_gate VALUES ('fail')`;
        const put = spyOn(mailAttachments(), "put");
        const message = { ...input, key: "failed-commit", attachments: attachment(new Uint8Array([42])) };
        try {
          expect(await call(message)).toMatchObject(notAccepted);
          const { tenantId, key } = put.mock.calls[0]![0];
          expect(await mailAttachments().info({ tenantId: tenantId!, key })).toBeNull();
        } finally {
          put.mockRestore();
        }
        expect(await recorded()).toHaveLength(0);
        await sql`DELETE FROM public.commit_gate`;
        expect(await call(message)).toMatchObject({ ok: true });
      });

      test("a call with a limit waits on its own budget, so a busy pool cannot replace the answer of its request", async () => {
        const original = sql.begin.bind(sql);
        const inRequest: boolean[] = [];
        const begin = spyOn(sql, "begin").mockImplementation((run) => {
          if (typeof run !== "function") throw new Error("Expected transaction callback");
          inRequest.push(requestSql() !== undefined);
          return original(run);
        });
        const during = async (options?: MailEnqueueOptions) => {
          inRequest.length = 0;
          await withRequestSql(new Request("https://example.test/"), async () => Response.json(await call(input, options)));
          return new Set(inRequest);
        };
        try {
          expect(await during()).toEqual(new Set([true]));
          expect(await during({ acceptWithinMs: ROOMY })).toEqual(new Set([false]));
        } finally {
          begin.mockRestore();
        }
      });

      test("definite refusals are not accepted, and an invalid limit is one of them", async () => {
        expect(await call({ ...input, profile: "missing", key: "refused" })).toMatchObject({
          ok: false,
          error: { code: "profile_unknown", acceptance: "not_accepted" },
        });
        for (const acceptWithinMs of [0, -1, 1.5, Number.NaN, 2 ** 31])
          expect(await call({ ...input, key: "refused" }, { acceptWithinMs })).toMatchObject({
            ok: false,
            error: { code: "bad_input", acceptance: "not_accepted" },
          });
        expect(await recorded()).toHaveLength(0);
      });

      test("without a limit no transaction timeout is set, and with one the connection returns clean", async () => {
        const meter = await meterSql();
        const limits = (statements: string[]) => statements.filter((statement) => statement.includes("statement_timeout"));
        try {
          expect(limits(await meter.during(() => call({ ...input, key: "plain" })))).toEqual([]);
          expect(limits(await meter.during(() => call({ ...input, key: "limited" }, { acceptWithinMs: ROOMY }))).length).toBeGreaterThan(0);
        } finally {
          await meter.close();
        }
        const [row] = await sql<
          { statement: string; idle: string }[]
        >`SELECT current_setting('statement_timeout') AS statement, current_setting('idle_in_transaction_session_timeout') AS idle`;
        expect(row).toEqual({ statement: "0", idle: "0" });
        expect(await recorded()).toHaveLength(2);
      });
    });
  }

  test("a send that reached acceptance waits for the policy lock no longer than the limit and stays refused", async () => {
    const free = await hold(async (tx) => await tx`SELECT pg_advisory_xact_lock(hashtextextended('outgoing_mail.policy', 0))`);
    expect(await calls.send({ ...input, key: "policy" }, { acceptWithinMs: LIMIT })).toMatchObject(notAccepted);
    // A batch takes this lock before it can look up its keys: only a batch without keys is certain here.
    expect(await calls.enqueue(input, { acceptWithinMs: LIMIT })).toMatchObject(notAccepted);
    expect(await calls.enqueue({ ...input, key: "policy" }, { acceptWithinMs: LIMIT })).toMatchObject(unknown);
    await free();
    await settled();
    expect(await recorded()).toHaveLength(0);
  });

  test("a batch with one stalled attachment accepts none of its messages and removes finished uploads", async () => {
    const stuck = stuckStream();
    const put = spyOn(mailAttachments(), "put");
    try {
      expect(
        await mail.enqueue(
          [
            { ...input, key: "first", attachments: attachment(new Uint8Array([42])) },
            { ...input, key: "second", attachments: attachment(stuck.content) },
          ],
          { acceptWithinMs: LIMIT },
        ),
      ).toMatchObject(notAccepted);
      await stuck.cancelled;
      expect(put).toHaveBeenCalledTimes(2);
      for (const [{ tenantId, key }] of put.mock.calls)
        await until(async () => (await mailAttachments().info({ tenantId: tenantId!, key })) === null);
    } finally {
      put.mockRestore();
    }
    await settled();
    expect(await recorded()).toHaveLength(0);
  });

  test("signal still ends only the wait: it does not limit a slow attachment", async () => {
    const content = new ReadableStream<Uint8Array>({
      async start(controller) {
        await Bun.sleep(50);
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      },
    });
    const result = await mail.send({ ...input, attachments: attachment(content) }, { signal: stopWaiting });
    expect(result).toMatchObject({ ok: true, data: { status: "queued", attachments: [{ size: 1 }] } });
  });
});
