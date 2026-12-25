import { afterAll, beforeAll, expect, test } from "bun:test";
import { createSync } from "@k2b/sync";
import { connectTestNats, suiteFor, testInfra, testSyncNamespace, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessSync, unbindProcessSync, wrapProcessSync } from "../../_internal/process-sync";
import { sql } from "../../runtime/clients";
import { flushLogWrites } from "../logging";
import { flushSyncTraceEvents, observeSyncEvent } from "../logging/trace";
import { createQuiesceController } from "../runtime-quiesce";
import { __notificationBatchTest, notificationBatches } from "./batches";

if (testInfra.database) {
  const database = await useMigratedDatabase("notification_failure");
  afterAll(() => database.drop());
}

const failures = [
  {
    recipient: "uuid-Jürgen-Großkötter@example.test",
    reason: "invalid_text_representation (22P02)",
    // `last_error` is the text that people read in the history of the batch.
    lastError: 'invalid input syntax for type uuid: "uuid-Jürgen-Großkötter@example.test"',
  },
  {
    recipient: "check-Jürgen-Großkötter@example.test",
    reason:
      'new row for relation "batch_recipients" violates check constraint "probe_check" (23514, table notifications.batch_recipients, constraint probe_check)',
    lastError: 'new row for relation "batch_recipients" violates check constraint "probe_check"',
  },
];

suiteFor("database", "nats")("a notification batch that the database refuses", () => {
  let connection: Awaited<ReturnType<typeof connectTestNats>>;
  let sync: ReturnType<typeof wrapProcessSync>;

  beforeAll(async () => {
    connection = await connectTestNats({ ignoreClusterUpdates: true });
    const namespace = testSyncNamespace("notification-failure");
    sync = wrapProcessSync(
      createSync({ connection, namespace, application: "core", defaults: { replicas: 1 }, observe: observeSyncEvent }),
      { connection, namespace },
      createQuiesceController(),
    );
    bindProcessSync(sync);
    // Postgres refuses to claim a recipient: one with a value in its message, one with a constraint.
    await sql`ALTER TABLE notifications.batch_recipients
      ADD CONSTRAINT probe_check CHECK (recipient NOT LIKE 'check-%' OR status <> 'sending')`.simple();
    await sql`CREATE FUNCTION notifications.probe_uuid() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM NEW.recipient::uuid; RETURN NEW; END $$`.simple();
    await sql`CREATE TRIGGER probe_uuid BEFORE UPDATE ON notifications.batch_recipients
      FOR EACH ROW WHEN (NEW.recipient LIKE 'uuid-%') EXECUTE FUNCTION notifications.probe_uuid()`.simple();
  });

  afterAll(async () => {
    await notificationBatches.stop();
    unbindProcessSync();
    await sync?.drain({ timeoutMs: 5_000 });
    await connection?.drain();
  });

  test("its dead letter, trace and log name the code and the constraint and never the recipient", async () => {
    const ids: string[] = [];
    for (const [index, { recipient }] of failures.entries()) {
      const [user] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
        VALUES (${`batch-failure-${index}`}, 'local', 'user', 'Batch recipient', ${recipient}, 'Batch', 'Recipient')
        RETURNING id
      `;
      const [batch] = await sql<{ id: string }[]>`
        INSERT INTO notifications.batches (subject, body_markdown, body_html, selection, selection_hash, status, target_count, deliverable_count)
        VALUES ('Refused', 'body', '<p>body</p>', '{}'::jsonb, ${`refused-${index}`}, 'ready', 1, 1)
        RETURNING id
      `;
      await sql`
        INSERT INTO notifications.batch_recipients (batch_id, user_id, recipient, uid, display_name, provider, profile)
        VALUES (${batch!.id}::uuid, ${user!.id}::uuid, ${recipient}, ${`batch-failure-${index}`}, 'Batch recipient', 'local', 'user')
      `;
      ids.push(batch!.id);
    }
    const job = __notificationBatchTest.batchJob();
    await sync.ready();
    await notificationBatches.start();

    const deadline = Date.now() + 40_000;
    let letters = await job.deadLetters.list();
    while (letters.length < failures.length && Date.now() < deadline) {
      await Bun.sleep(200);
      letters = await job.deadLetters.list();
    }
    await notificationBatches.stop();
    await flushLogWrites();
    await flushSyncTraceEvents();

    const reasons = failures.map(({ reason }) => reason).sort();
    expect(letters.map(({ reason }) => reason).sort()).toEqual(reasons);
    const spans = await sql<{ status_message: string }[]>`
      SELECT * FROM logging.trace_spans WHERE source = 'notifications:batches' AND name = 'Notification batch delivery'
    `;
    expect(spans.map(({ status_message }) => status_message).sort()).toEqual(reasons);
    const events = await sql<{ name: string }[]>`SELECT * FROM logging.trace_events`;
    expect(events.filter(({ name }) => name === "sync.dead_letter")).toHaveLength(failures.length);
    const logs = await sql<{ message: string }[]>`SELECT * FROM logging.entries`;
    expect(logs.filter(({ message }) => message === "Notification batch job failed")).toHaveLength(failures.length);
    expect(JSON.stringify({ letters, spans, events, logs })).not.toMatch(/Jürgen|Großkötter/);

    for (const [index, { lastError }] of failures.entries()) {
      const [batch] = await sql`SELECT status, last_error FROM notifications.batches WHERE id = ${ids[index]!}::uuid`;
      expect(batch).toEqual({ status: "failed", last_error: lastError });
    }
  }, 60_000);
});
