import { afterAll, beforeAll, expect, test } from "bun:test";
import { createSync } from "@k2b/sync";
import type { SQL } from "bun";
import { z } from "zod";
import { migrate as migrateAppEvents } from "../../../../apps/cloud/services/core/src/migrate/core/app-events";
import { migrate } from "../../../../apps/cloud/services/core/src/migrate/core/events";
import {
  connectTestNats,
  suiteFor,
  testFor,
  testInfra,
  testSyncNamespace,
  useFreshDatabase,
} from "../../../../scripts/fixtures/test-infra";
import { appEventJsonbBytes } from "../_internal/app-event-schemas";
import type { AppEventEnvelope } from "../contracts/app-events";
import { type CapabilityDefinitions, defineCapabilities } from "../contracts/capabilities";
import { sql } from "../runtime/clients";
import { appEventFromOutbox, appEventOutbox, appEventTopicConfig } from "./app-event-delivery";
import { appEvents, bindAppEvents, scopedAppEventId } from "./app-events";

let database: Awaited<ReturnType<typeof useFreshDatabase>> | undefined;
let db: SQL;

beforeAll(async () => {
  if (!testInfra.database) return;
  database = await useFreshDatabase("app_events_contract");
  db = sql;
  await migrate(db);
});
afterAll(async () => {
  if (!database) return;
  await db.close();
  await database.drop();
});

suiteFor("database")("transactional app event publisher", () => {
  test("domain rollback leaves no event; commit stores the original envelope", async () => {
    const definitions = defineCapabilities({
      protocolVersion: 2,
      types: { item: { title: "Item", description: "An item." } },
      events: {
        changed: {
          version: 1,
          title: "Item changed",
          description: "An item changed.",
          subject: "item",
          schema: z.strictObject({ value: z.string().max(4000) }),
        },
      },
    });
    bindAppEvents("publisher", definitions);
    const publisher = appEvents(definitions);
    await expect(
      db.begin(async (tx) => {
        await publisher.publish(tx, "changed", { subject: "rollback", data: { value: "rolled back" } });
        throw new Error("domain rollback");
      }),
    ).rejects.toThrow("domain rollback");
    const [empty] = await db<{ count: number }[]>`SELECT count(*)::int AS count FROM events.outbox`;
    expect(empty?.count).toBe(0);
    const sent = await db.begin((tx) => publisher.publish(tx, "changed", { subject: "committed", data: { value: "committed" } }));
    const rows = await db<{ id: string; app_id: string; payload: unknown }[]>`SELECT id,app_id,payload FROM events.outbox`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ id: sent.id, app_id: "publisher", payload: sent });
    await expect(
      db.begin((tx) => publisher.publish(tx, "changed", { subject: "too-large", data: { value: "x".repeat(4000) } })),
    ).rejects.toThrow("4096");
    const [unchanged] = await db<{ count: number }[]>`SELECT count(*)::int AS count FROM events.outbox`;
    expect(unchanged?.count).toBe(1);
  });

  test("a supplied event ID is unique per app: a retry adds nothing, another app with the same ID publishes its own", async () => {
    const declare = () =>
      defineCapabilities({
        protocolVersion: 2,
        types: { item: { title: "Item", description: "An item." } },
        events: {
          changed: {
            version: 1,
            title: "Item changed",
            description: "An item changed.",
            subject: "item",
            schema: z.strictObject({ value: z.string().max(100) }),
          },
        },
      });
    const [first, second] = [declare(), declare()];
    bindAppEvents("named-a", first);
    bindAppEvents("named-b", second);
    const supplied = "change-17";
    const publish = (definitions: typeof first) =>
      db.begin((tx) => appEvents(definitions).publish(tx, "changed", { subject: "s", data: { value: "v" } }, { id: supplied }));
    const a = await publish(first);
    const retried = await publish(first);
    const b = await publish(second);
    expect(retried.id).toBe(a.id);
    expect(a.id).toBe(scopedAppEventId("named-a", supplied));
    expect(b.id).toBe(scopedAppEventId("named-b", supplied));
    expect(b.id).not.toBe(a.id);
    // The outbox holds each app's event once; acceptance, which keys on the envelope ID, keeps both apart as well.
    const rows = await db<{ id: string; app_id: string }[]>`
      SELECT id::text AS id, app_id FROM events.outbox WHERE app_id IN ('named-a', 'named-b') ORDER BY app_id`;
    expect(rows).toEqual([
      { id: a.id, app_id: "named-a" },
      { id: b.id, app_id: "named-b" },
    ]);
    await db`DELETE FROM events.outbox WHERE app_id IN ('named-a', 'named-b')`;
  });

  const conversations = <const Declared extends { group?: "conversation" }>(declared: Declared) =>
    defineCapabilities({
      protocolVersion: 2,
      types: {
        message: { title: "Message", description: "A message." },
        conversation: { title: "Conversation", description: "Messages that answer each other." },
      },
      events: {
        received: {
          version: 1,
          title: "Message received",
          description: "A message arrived.",
          subject: "message",
          ...declared,
          schema: z.strictObject({ text: z.string().max(4000) }),
        },
      },
    });

  test("a missing or wrong group rolls the application's own change back", async () => {
    const [grouped, plain] = [conversations({ group: "conversation" }), conversations({})];
    bindAppEvents("group-a", grouped);
    bindAppEvents("group-b", plain);
    await db`CREATE TABLE group_messages(id TEXT PRIMARY KEY)`;
    const receive = (definitions: CapabilityDefinitions, id: string, group: unknown) =>
      db.begin(async (tx) => {
        await tx`INSERT INTO group_messages(id) VALUES(${id})`;
        // Untyped, as an application without type checks would call it.
        await Reflect.apply(appEvents(definitions).publish, undefined, [
          tx,
          "received",
          { subject: id, data: { text: "hello" }, ...(group === undefined ? {} : { group }) },
        ]);
      });
    await receive(grouped, "with", "conversation-1");
    await receive(plain, "without", undefined);
    for (const [definitions, group, message] of [
      [grouped, undefined, "Event received needs the ID of its group conversation"],
      [grouped, "", "Event received was given a group that is not an ID of conversation"],
      [grouped, { type: "other.conversation", id: "1" }, "Event received was given a group that is not an ID of conversation"],
      [plain, "conversation-1", "Event received was given a group, but declares none"],
    ] as const)
      await expect(receive(definitions, "refused", group)).rejects.toThrow(message);
    expect(Array.from(await db`SELECT id FROM group_messages ORDER BY id`)).toEqual([{ id: "with" }, { id: "without" }]);
    const rows = await db<{ app_id: string; group: unknown }[]>`
      SELECT app_id, payload->'group' AS "group" FROM events.outbox WHERE app_id IN ('group-a', 'group-b') ORDER BY app_id`;
    expect(Array.from(rows)).toEqual([
      { app_id: "group-a", group: { type: "group-a.conversation", id: "conversation-1" } },
      { app_id: "group-b", group: null },
    ]);
    await db`DELETE FROM events.outbox WHERE app_id IN ('group-a', 'group-b')`;
  });

  test("an event of exactly 4,096 bytes with its group is stored, one byte more is refused", async () => {
    const definitions = conversations({ group: "conversation" });
    bindAppEvents("group-size", definitions);
    const publish = (length: number) =>
      db.begin((tx) =>
        appEvents(definitions).publish(tx, "received", { subject: "m", group: "c".repeat(100), data: { text: "x".repeat(length) } }),
      );
    const free = 4096 - appEventJsonbBytes(z.json().parse(await publish(0)));
    const exact = await publish(free);
    const [row] = await db<
      { bytes: number }[]
    >`SELECT octet_length(payload::text) AS bytes FROM events.outbox WHERE id = ${exact.id}::uuid`;
    expect(row?.bytes).toBe(4096);
    await expect(publish(free + 1)).rejects.toThrow("4096");
    expect(await db`SELECT FROM events.outbox WHERE app_id = 'group-size'`).toHaveLength(2);
    await db`DELETE FROM events.outbox WHERE app_id = 'group-size'`;
  });

  test("an event with a group waits in the outbox until Core knows groups; one without passes", async () => {
    const [grouped, plain] = [conversations({ group: "conversation" }), conversations({})];
    bindAppEvents("group-new", grouped);
    bindAppEvents("group-none", plain);
    const waiting = await db.begin((tx) =>
      appEvents(grouped).publish(tx, "received", { subject: "m", group: "c", data: { text: "waits" } }),
    );
    const passing = await db.begin((tx) => appEvents(plain).publish(tx, "received", { subject: "m", data: { text: "passes" } }));
    const sent: Pick<AppEventEnvelope, "id" | "group">[] = [];
    const outboxes = ["group-new", "group-none"].map((appId) =>
      appEventOutbox(appId, async (row) => {
        const { id, group } = appEventFromOutbox(row);
        sent.push({ id, group });
      }),
    );
    const reconcile = async () => {
      for (const outbox of outboxes) await outbox.reconcile();
    };
    try {
      // The newest release has the table without the column.
      await migrateAppEvents(db);
      await db`ALTER TABLE events.app_declarations DROP COLUMN event_group`;
      await db`INSERT INTO events.app_declarations(app_id,type,version,subject,automation,title,description,data_schema,schema_hash)
        VALUES('group-new','group-new.received',1,'message',true,'Message received','A message arrived.','{}','fixture')`;
      await reconcile();
      expect(sent).toEqual([{ id: passing.id, group: undefined }]);
      const [held] = await db<{ attempts: number; last_error: string }[]>`
        SELECT attempts, last_error FROM events.outbox WHERE id = ${waiting.id}::uuid`;
      expect(held).toEqual({ attempts: 0, last_error: "The event has a group: it waits until Cloud Core is updated" });

      await migrateAppEvents(db);
      expect(Array.from(await db`SELECT app_id, event_group FROM events.app_declarations`)).toEqual([
        { app_id: "group-new", event_group: null },
      ]);
      await db`UPDATE events.outbox SET next_attempt_at = '2000-01-01T00:00:00Z', claimed_until = NULL WHERE app_id = 'group-new'`;
      await reconcile();
      expect(sent.slice(1)).toEqual([{ id: waiting.id, group: { type: "group-new.conversation", id: "c" } }]);
      expect(await db`SELECT FROM events.outbox WHERE app_id IN ('group-new', 'group-none')`).toHaveLength(0);
    } finally {
      for (const outbox of outboxes) await outbox.stop();
      await db`DELETE FROM events.outbox WHERE app_id IN ('group-new', 'group-none')`;
    }
  });

  test("byte accounting agrees with PostgreSQL jsonb text, including exponent expansion", async () => {
    for (const value of [
      { a: 1, b: ["ä", true] },
      { small: 1e-7, large: 1e21 },
      { quotes: '"\\\n', control: "\b\f\r\t" },
    ]) {
      const [row] = await db<{ bytes: number }[]>`SELECT octet_length(${JSON.stringify(value)}::text::jsonb::text) AS bytes`;
      expect(row?.bytes).toBe(appEventJsonbBytes(z.json().parse(value)));
    }
  });
});

testFor("database", "nats")(
  "a disconnected NATS publisher retains committed rows and the durable consumer resumes once",
  async () => {
    await db`TRUNCATE events.outbox`;
    const definitions = defineCapabilities({
      protocolVersion: 2,
      types: { item: { title: "Item", description: "An item." } },
      events: {
        changed: {
          version: 1,
          title: "Changed",
          description: "An item changed.",
          subject: "item",
          schema: z.strictObject({ id: z.uuid() }),
        },
      },
    });
    bindAppEvents("outage", definitions);
    const envelope = await db.begin((tx) =>
      appEvents(definitions).publish(tx, "changed", { subject: "fixed-subject", data: { id: "00000000-0000-4000-8000-000000000001" } }),
    );
    const namespace = testSyncNamespace("app-event-outage");
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const first = createSync({ connection, namespace, application: "cloud", defaults: { replicas: 1 } });
    const config = { ...appEventTopicConfig(), dedupeWindowMs: 10_000, retention: { maxAgeMs: 60_000, maxBytes: 1024 ** 2 } };
    let destination = first.topic<AppEventEnvelope>(config);
    await destination.ready();
    await connection.close();
    const outbox = appEventOutbox("outage", (row) =>
      destination.publish({ data: appEventFromOutbox(row), orderingKey: row.ordering_key, idempotencyKey: row.id }),
    );
    await outbox.reconcile();
    expect(Array.from(await db`SELECT id,attempts FROM events.outbox`)).toEqual([{ id: envelope.id, attempts: 1 }]);
    const recoveredConnection = await connectTestNats({ ignoreClusterUpdates: true });
    const recovered = createSync({ connection: recoveredConnection, namespace, application: "cloud", defaults: { replicas: 1 } });
    destination = recovered.topic<AppEventEnvelope>(config);
    let worker: Awaited<ReturnType<typeof destination.process>> | undefined;
    const seen: string[] = [];
    try {
      await destination.ready();
      worker = await destination.process(
        { consumer: "core-app-events-v1", start: "earliest", concurrency: 1, delivery: { maxInFlight: 1, maxAttempts: 2 } },
        async (event) => {
          seen.push(event.data.id);
        },
      );
      await db`UPDATE events.outbox SET next_attempt_at='2000-01-01T00:00:00Z'`;
      await outbox.reconcile();
      expect(await db`SELECT FROM events.outbox`).toHaveLength(0);
      await destination.publish({ data: envelope, idempotencyKey: envelope.id });
      const deadline = Date.now() + 5000;
      while (seen.length < 1) {
        if (Date.now() > deadline) throw Error("Event consumer did not resume");
        await Bun.sleep(20);
      }
      expect(seen).toEqual([envelope.id]);
      const retained = [];
      for await (const event of destination.replay()) retained.push(event.data.id);
      expect(retained).toEqual([envelope.id]);
    } finally {
      worker?.stop();
      await worker?.drain();
      await outbox.stop();
      await destination.destroy();
      await recovered.drain();
      await recoveredConnection.drain();
    }
  },
  15000,
);
