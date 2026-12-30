// The way of an event with a service account, from publish() to Core, which gives the account to no recipient: at the size limit,
// published twice, past the framework, and between an application and a Core of different releases.

import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { migrate as migrateAppEvents } from "../../../apps/cloud/services/core/src/migrate/core/app-events";
import { migrate as migrateEvents } from "../../../apps/cloud/services/core/src/migrate/core/events";
import { APP_EVENT_TOO_LARGE, appEventJsonbBytes } from "../../../packages/cloud/src/_internal/app-event-size";
import { compileCapabilities } from "../../../packages/cloud/src/_internal/capabilities";
import { createAppEventDeliveryRoutes } from "../../../packages/cloud/src/api/app-event-delivery";
import { createAppEventRoutes } from "../../../packages/cloud/src/api/app-events";
import eventsCli from "../../../packages/cloud/src/cli/events";
import type { CloudCliContext } from "../../../packages/cloud/src/cli/index";
import { type AppEventEnvelope, AppEventEnvelopeSchema } from "../../../packages/cloud/src/contracts/app-events";
import { defineCapabilities } from "../../../packages/cloud/src/contracts/capabilities";
import type { CapabilityRegistryEntry } from "../../../packages/cloud/src/contracts/registry";
import { type AppEventMessage, appEventFromOutbox, appEventOutbox } from "../../../packages/cloud/src/events/app-event-delivery";
import { appEvents, bindAppEvents } from "../../../packages/cloud/src/events/app-events";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { setRequestAccount, withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import { audit, serviceAccounts } from "../../../packages/cloud/src/services";
import { createAppEventBroker, subscribeResourceEvent } from "../../../packages/cloud/src/services/app-events";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("event_account_transport");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const PRODUCER = "producer";
const RECEIVER = "receiver";
const data = z.strictObject({ text: z.string().max(5000) });
const producer = defineCapabilities({
  protocolVersion: 2,
  types: {
    item: { title: "Item", description: "An item." },
    shelf: { title: "Shelf", description: "Items that stand together.", reader: "shelf.read" },
  },
  queries: {
    "shelf.read": {
      title: "Read a shelf",
      description: "Reads one shelf.",
      openWorld: false,
      input: z.strictObject({ id: z.string().describe("Shelf ID.") }),
      data: z.object({}),
      run: async () => ({ ok: true, data: { data: {} } }),
    },
  },
  events: {
    // An application listens to the first one, and Code at its shelf to the second one.
    changed: { version: 1, title: "Changed", description: "An item changed.", subject: "item", group: "shelf", schema: data },
    moved: { version: 1, title: "Moved", description: "An item moved.", subject: "item", place: "shelf", schema: data },
  },
});
const heard: AppEventEnvelope[] = [];
const receiver = defineCapabilities({
  protocolVersion: 2,
  subscribes: { [`${PRODUCER}.changed`]: { version: 1, schema: data, run: async (event) => void heard.push(event) } },
});
const compiled = { [PRODUCER]: compileCapabilities(PRODUCER, producer), [RECEIVER]: compileCapabilities(RECEIVER, receiver) };
const entries = Object.entries(compiled).map(
  ([appId, { manifest }]): CapabilityRegistryEntry => ({
    appId,
    appName: appId,
    appDescription: "Fixture application.",
    appIcon: "box",
    endpoint: `http://${appId}.test/api/_internal/capabilities/v1`,
    manifest,
  }),
);
bindAppEvents(PRODUCER, producer);

suiteFor(
  "database",
  "valkey",
  "nats",
)("the way of an event with a service account", () => {
  const seenByCode: AppEventEnvelope[] = [];
  /** The account that a consumer inside Core can compare. */
  const compared: (string | null)[] = [];
  /** Every byte that Core sends to an application. */
  const requests: string[] = [];
  let sequence = 0;
  const application = createAppEventDeliveryRoutes(compiled[RECEIVER]!);
  const makeBroker = () =>
    createAppEventBroker({
      registry: async () => entries,
      getApp: async (appId) => entries.find((entry) => entry.appId === appId) ?? null,
      authorizeResource: async () => true,
      resourceConsumer: () => async (_binding, event, context) => {
        seenByCode.push(event);
        compared.push(context.serviceAccountId);
      },
      fetch: Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          requests.push(JSON.stringify([String(input), [...new Headers(init?.headers)], init?.body]));
          return application.request("/deliver", init);
        },
        { preconnect: fetch.preconnect },
      ),
    });

  let broker: ReturnType<typeof makeBroker>;

  const robot = async () => {
    const account = await serviceAccounts.createStandalone({ name: `Robot ${crypto.randomUUID().slice(0, 8)}` });
    if (!account.ok) throw new Error(account.error.message);
    return account.data.id;
  };
  /** A request in which this account or person acts. `work` gets the ID as an application sees it. */
  const requestOf = async <T>(
    kind: "person" | "service_account",
    id: string,
    work: (requestId: string) => Promise<T>,
    sent = "req-1",
  ): Promise<T> => {
    const request = new Request("http://producer.test/", { headers: { "x-request-id": sent } });
    let result: { value: T } | undefined;
    await withRequestSql(request, async () => {
      setRequestAccount({ kind, id, personId: null, signInName: null, names: [] });
      result = { value: await work(request.headers.get("x-request-id")!) };
      return new Response(null, { status: 204 });
    });
    return result!.value;
  };
  type JsonEvent = z.infer<typeof AppEventEnvelopeSchema>;
  type Sent = { event?: "changed" | "moved"; text?: string; requestId?: string; id?: string };
  const publish = async ({ event = "changed", text = "", requestId, id }: Sent): Promise<JsonEvent> => {
    const published = await sql.begin((tx) => {
      const input = { subject: "item-1", data: { text }, requestId };
      return event === "changed"
        ? appEvents(producer).publish(tx, event, { ...input, group: "shelf-1" }, { id })
        : appEvents(producer).publish(tx, event, { ...input, place: "shelf-1" }, { id });
    });
    return AppEventEnvelopeSchema.parse(published);
  };
  /** Takes the waiting events out of the outbox as their delivery reads them, and gives Core what arrives over NATS. */
  const messages = async (): Promise<(JsonEvent & Pick<AppEventMessage, "serviceAccountId">)[]> => {
    const sent: (JsonEvent & Pick<AppEventMessage, "serviceAccountId">)[] = [];
    await appEventOutbox(PRODUCER, async (row) => sent.push(JSON.parse(JSON.stringify(appEventFromOutbox(row))))).reconcile();
    return sent;
  };
  /** The outbox as the newest release before this change made it. */
  const dropAccounts = async () => {
    await sql`DROP TRIGGER forget_account ON events.outbox;
      DROP TRIGGER forget_all_accounts ON events.outbox;
      DROP TABLE events.outbox_accounts`.simple();
  };
  const accept = async (...arrived: unknown[]) => {
    for (const message of arrived) await broker.accept(message, ++sequence);
  };
  const stored = async (id: string) => {
    const [row] = await sql<{ envelope: AppEventEnvelope; state: string; code: string | null; account: string | null }[]>`
      SELECT envelope, state, code, service_account_id AS account FROM events.app_events WHERE id = ${id}::uuid`;
    return row;
  };
  beforeEach(async () => {
    await sql`TRUNCATE events.app_deliveries, events.app_subscriptions, events.app_events, events.outbox RESTART IDENTITY CASCADE`.simple();
    await sql`UPDATE events.app_broker_status SET last_sequence = 0, state = 'ready', gap_from = NULL, gap_to = NULL, unseen_sequences = '{}'::int8multirange`;
    await sql`TRUNCATE events.app_manifests, events.app_declarations CASCADE`.simple();
    sequence = 0;
    for (const list of [heard, seenByCode, compared, requests]) list.length = 0;
    broker = makeBroker();
    await broker.reconcileSubscriptions();
    const shelf = { type: `${PRODUCER}.shelf`, id: "shelf-1" };
    const subscription = await subscribeResourceEvent(sql, {
      appId: PRODUCER,
      type: `${PRODUCER}.moved`,
      version: 1,
      binding: {
        consumer: "fixture",
        key: "code",
        revision: "1",
        mandateId: crypto.randomUUID(),
        mandateRevision: 1,
        mandateOwnerAppId: PRODUCER,
        place: shelf,
      },
    });
    await sql`UPDATE events.app_subscriptions SET first_seen_at = '2000-01-01T00:00:00Z' WHERE id = ${subscription}`;
  });

  test("a new application beside an earlier Core loses no event, and Cloud keeps the account as soon as Core is updated", async () => {
    const account = await robot();
    await publish({ text: "before the update" });
    await dropAccounts();
    const early = await requestOf("service_account", account, (requestId) => publish({ requestId, text: "during the update" }));
    expect(early.cause).toEqual({ requestId: "req-1" });
    await migrateEvents();
    const late = await requestOf("service_account", account, (requestId) => publish({ requestId, text: "after the update" }));
    expect(late.cause).toEqual({ requestId: "req-1" });
    const sent = await messages();
    expect(sent.map((message) => [message.data, message.serviceAccountId])).toEqual([
      [{ text: "before the update" }, undefined],
      [{ text: "during the update" }, undefined],
      [{ text: "after the update" }, account],
    ]);
    // The earlier Core reads the newest event too. It does not know the field beside the event and leaves it out.
    const { serviceAccountId: _account, ...event } = sent[2]!;
    expect(AppEventEnvelopeSchema.strip().parse(sent[2])).toEqual(event);
  });

  test("an outbox that keeps running during the update of Core delivers at once on each of its connections", async () => {
    // The outbox as version 0.91.0 of the framework made it and reads it, with `RETURNING outbox.*`.
    const released =
      "seq,id,app_id,kind,ordering_key,coalesce_key,payload,attempts,next_attempt_at,claimed_until,last_error,created_at".split(",");
    await dropAccounts();
    const columns = await sql<{ name: string }[]>`SELECT attname AS name FROM pg_attribute
      WHERE attrelid = 'events.outbox'::regclass AND attnum > 0 AND NOT attisdropped`;
    for (const { name } of columns.filter((column) => !released.includes(column.name)))
      await sql`ALTER TABLE events.outbox DROP COLUMN ${sql.unsafe(name)}`.simple();
    const sent: string[] = [];
    const outbox = appEventOutbox(PRODUCER, async (row) => sent.push(row.id));
    // Claims wait for each other inside their transactions, so as many at once use as many connections.
    const claimEverywhere = async () => {
      const claims = await Promise.allSettled(Array.from({ length: 10 }, () => outbox.claim()));
      return claims.flatMap((claim) => (claim.status === "rejected" ? [String(claim.reason)] : []));
    };
    for (let round = 0; round < 3; round++) await claimEverywhere();
    expect(await claimEverywhere()).toEqual([]);

    await migrateEvents();
    expect(await claimEverywhere()).toEqual([]);
    const event = await requestOf("service_account", await robot(), (requestId) => publish({ requestId }));
    expect(await outbox.reconcile()).toBe(1);
    expect(sent).toEqual([event.id]);

    // What this test guards against: with one more column, PostgreSQL refuses the statement on every one of them.
    await sql`ALTER TABLE events.outbox ADD COLUMN one_more UUID`.simple();
    const refused = await claimEverywhere();
    await sql`ALTER TABLE events.outbox DROP COLUMN one_more`.simple();
    for (let round = 0; round < 3; round++) await claimEverywhere();
    expect(refused.length).toBeGreaterThan(5);
    expect(refused[0]).toContain("cached plan must not change result type");
  });

  test("the account goes away together with the row of its event", async () => {
    const account = () => sql`SELECT event_id FROM events.outbox_accounts`;
    await requestOf("service_account", await robot(), (requestId) => publish({ requestId }));
    expect(await account()).toHaveLength(1);
    await messages();
    expect(await account()).toHaveLength(0);
  });

  test("an emptied outbox keeps no account for the next event with the same ID", async () => {
    const [account, other] = [await robot(), await robot()];
    const id = "named-again";
    const byRobot = (robotId: string) => requestOf("service_account", robotId, (requestId) => publish({ requestId, id }));
    const empty = () => sql`TRUNCATE events.outbox`.simple();
    await byRobot(account);
    await empty();
    await byRobot(other);
    expect((await messages()).map((message) => message.serviceAccountId)).toEqual([other]);
    await byRobot(account);
    await empty();
    // With a request, because Cloud looks for an account only then.
    await publish({ id, requestId: "req-2" });
    expect((await messages()).map((message) => message.serviceAccountId)).toEqual([undefined]);
  });

  test("the audit log has the ID that the caller sent, and its search finds it with the ending too", async () => {
    const account = await robot();
    const marked = await requestOf("service_account", account, async (requestId) => {
      expect(requestId).toStartWith("req-1~sa-");
      await audit.record({ action: "fixture.sent_id", outcome: "allowed", requestId, metadata: { requestId, other: 1 } });
      await audit.record({ action: "fixture.sent_id", outcome: "allowed", metadata: { requestId: "req-10" } });
      return requestId;
    });
    const rows = await sql`SELECT request_id, metadata FROM audit.events WHERE action = 'fixture.sent_id' ORDER BY id`.values();
    expect([...rows]).toEqual([
      ["req-1", { requestId: "req-1", other: 1 }],
      [null, { requestId: "req-10" }],
    ]);
    const found = async (search: string) =>
      (await audit.list({ filter: { action: "fixture.sent_id", search } })).items.map((entry) => entry.metadata.requestId).sort();
    expect(await found(marked)).toEqual(["req-1"]);
    expect(await found("req-1")).toEqual(["req-1", "req-10"]);
    // Only the ending, a part of it and an ID that is cut off find what they found before: nothing.
    for (const text of [marked.slice("req-1".length), "~sa-", marked.slice(0, -1), marked.slice(1)]) expect(await found(text)).toEqual([]);
  });

  test("a start that finds everything takes no lock from the writers", async () => {
    for (const [table, migrate] of [
      ["events.outbox", migrateEvents],
      ["events.app_events", migrateAppEvents],
    ] as const) {
      await sql.begin(async (tx) => {
        // What an insert holds until its transaction ends. ALTER TABLE would wait for it.
        await tx.unsafe(`LOCK TABLE ${table} IN ROW EXCLUSIVE MODE`);
        await migrate();
      });
    }
  });

  test.each(["changed", "moved"] as const)(
    "an event at the size limit arrives, Core keeps its account, and one byte more is refused everywhere (%s)",
    async (event) => {
      const account = await robot();
      const { atLimit, tooLarge, text } = await requestOf("service_account", account, async (requestId) => {
        const small = await publish({ event, requestId });
        await sql`DELETE FROM events.outbox WHERE id = ${small.id}::uuid`;
        const room = 4096 - appEventJsonbBytes(small);
        const text = "x".repeat(room);
        await expect(publish({ event, requestId, text: `${text}x` })).rejects.toThrow(APP_EVENT_TOO_LARGE);
        return { atLimit: await publish({ event, requestId, text }), tooLarge: { ...small, data: { text: `${text}x` } }, text };
      });
      expect(appEventJsonbBytes(atLimit)).toBe(4096);
      await accept(...(await messages()));
      expect(await stored(atLimit.id)).toMatchObject({ state: "accepted", account, envelope: { cause: { requestId: "req-1" } } });
      await broker.work();
      const [arrived] = event === "changed" ? heard : seenByCode;
      // The outbox sets the time of its row.
      expect(arrived).toEqual({ ...atLimit, time: arrived!.time });

      // The same limit, whoever looks: the outbox, its delivery, Core and `cld`.
      const oversized = { ...tooLarge, id: crypto.randomUUID() };
      // The delivery writes the time in milliseconds instead of microseconds, which makes the event three bytes shorter.
      const asDelivered = (more: string) =>
        appEventFromOutbox({
          id: oversized.id,
          app_id: PRODUCER,
          created_at: oversized.time,
          attempts: 0,
          ordering_key: "k",
          payload: { ...oversized, data: { text: `${text}xxx${more}` } },
          service_account_id: account,
        });
      const { serviceAccountId, ...delivered } = asDelivered("");
      expect(serviceAccountId).toBe(account);
      expect(appEventJsonbBytes(AppEventEnvelopeSchema.parse(delivered))).toBe(4096);
      expect(() => asDelivered("x")).toThrow(APP_EVENT_TOO_LARGE);
      await expect(
        (async () =>
          sql`SELECT events.enqueue(${oversized.id}::uuid, ${PRODUCER}, 'event', 'k', ${JSON.stringify(oversized)}::text::jsonb)`)(),
      ).rejects.toThrow("check constraint");
      await accept({ ...oversized, serviceAccountId: account });
      expect(await stored(oversized.id)).toMatchObject({ state: "rejected", code: "event_too_large", account: null });
      expect(await replay(oversized)).toContain(APP_EVENT_TOO_LARGE);
      expect(await replay(arrived!)).toEqual(arrived!);
    },
  );
  /** `cld events replay` with this one event: what the local handler gets, or the refusal. */
  const replay = async (event: AppEventEnvelope): Promise<unknown> => {
    using folder = mkdtempDisposableSync(join(tmpdir(), "cloud-event-account-"));
    const [fixtures, handler, received] = ["events.jsonl", "handler.ts", "received.json"].map((name) => join(folder.path, name));
    await Bun.write(fixtures!, `${JSON.stringify(event)}\n`);
    await Bun.write(handler!, `export default (event) => Bun.write(${JSON.stringify(received)}, JSON.stringify(event));`);
    const catalog = Object.entries(producer.events).map(([name, declared]) => ({
      type: `${PRODUCER}.${name}`,
      version: 1,
      title: declared.title,
      description: declared.description,
      subject: `${PRODUCER}.item`,
      place: "place" in declared ? `${PRODUCER}.shelf` : null,
      group: "group" in declared ? `${PRODUCER}.shelf` : null,
      automation: true,
      dataSchema: z.toJSONSchema(data),
      subscribers: [],
    }));
    const unused = () => {
      throw new Error("Not used here");
    };
    const ctx: CloudCliContext = {
      args: ["replay", fixtures!],
      flags: { handler: handler! },
      options: { profile: "test", server: "https://cloud.test", token: "fixture", output: "json" },
      getDefault: async () => undefined,
      setDefault: async () => undefined,
      createApiClient: unused,
      fetch: async () => Response.json({ events: catalog }),
      readJson: async (response) => response.json(),
      print: () => {},
      write: async () => {},
      error: () => {},
      json: () => {},
      jsonLine: () => {},
      table: unused,
    };
    try {
      await eventsCli.run(ctx);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    // Awaited here: `using` deletes the folder as soon as this function returns.
    return await Bun.file(received!).json();
  };

  test("an event published twice under its own ID keeps what the first one said", async () => {
    const [account, other] = [await robot(), await robot()];
    const byRobot = (robotId: string, id: string) => requestOf("service_account", robotId, (requestId) => publish({ requestId, id }));
    // The second one comes while the first still waits, and then again after it was sent.
    const first = await byRobot(account, "named-1");
    await publish({ id: "named-1" });
    await byRobot(other, "named-1");
    await accept(...(await messages()));
    await publish({ id: "named-1" });
    await byRobot(other, "named-1");
    await accept(...(await messages()));
    expect(await stored(first.id)).toMatchObject({ account });
    // The first one named nobody, and it stays like that.
    const unnamed = await publish({ id: "named-2" });
    await byRobot(account, "named-2");
    await accept(...(await messages()));
    await byRobot(account, "named-2");
    await accept(...(await messages()));
    expect(await stored(unnamed.id)).toMatchObject({ account: null });
    expect((await stored(unnamed.id))!.envelope).not.toHaveProperty("cause");
  });

  test("Core keeps no account that is none, and never a person", async () => {
    const account = await robot();
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`event-person-${crypto.randomUUID()}`}, 'local', 'user', 'Anna Berger') RETURNING id`;
    const plain = await requestOf("person", person!.id, (requestId) => publish({ requestId }));
    expect(plain.cause).toEqual({ requestId: "req-1" });
    const [asBefore] = await messages();
    expect(asBefore).toEqual({ ...plain, time: asBefore!.time });
    const direct = (extra: object) => ({ ...plain, id: crypto.randomUUID(), ...extra });
    // Inside the cause it is an unknown field, which Core refuses. So it reaches no recipient either.
    const forged = direct({ cause: { requestId: "req-1", serviceAccountId: account } });
    await accept(forged);
    const [refused] = await sql<{ state: string; code: string; envelope: unknown }[]>`
      SELECT state, code, envelope FROM events.app_events WHERE id = ${forged.id}::uuid`;
    expect(refused).toMatchObject({ state: "rejected", code: "invalid_envelope" });
    // Straight to Core: the ID of a person, an account that never existed, and no ID at all.
    const cases = [
      direct({ serviceAccountId: person!.id }),
      direct({ serviceAccountId: crypto.randomUUID() }),
      direct({ serviceAccountId: "Anna Berger" }),
    ];
    await accept(...cases);
    for (const { id } of cases) {
      const row = await stored(id);
      expect(row).toMatchObject({ state: "accepted", account: null });
      expect(row!.envelope.cause).toEqual({ requestId: "req-1" });
    }
    // An application that tries it in publish() learns so at once.
    for (const extra of [{ serviceAccountId: account }, { cause: { requestId: "req-1", serviceAccountId: account } }]) {
      const input = { subject: "item-1", group: "shelf-1", data: { text: "" }, ...extra };
      // @ts-expect-error The input has no field for the account.
      await expect(sql.begin((tx) => appEvents(producer).publish(tx, "changed", input))).rejects.toThrow("cannot name an account");
    }
  });

  test("Core keeps an account that was deleted meanwhile", async () => {
    const account = await robot();
    const event = await requestOf("service_account", account, (requestId) => publish({ requestId }));
    const sent = await messages();
    const deleted = await serviceAccounts.delete({ id: account });
    expect(deleted.ok).toBe(true);
    await accept(...sent);
    expect(await stored(event.id)).toMatchObject({ account });
  });

  test("no recipient can tell that a service account caused an event, or that two events have the same one", async () => {
    const account = await robot();
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`event-person-${crypto.randomUUID()}`}, 'local', 'user', 'Anna Berger') RETURNING id`;
    const callers = [
      ["service_account", account, "first"],
      ["service_account", account, "second"],
      ["person", person!.id, "third"],
    ] as const;
    const admin = createAppEventRoutes(async (c, next) => {
      c.set("credentialKind", "session");
      await next();
    }, broker);
    // What an application sees in its requests: two of one account have nothing in common.
    const endings: string[] = [];
    for (const event of ["changed", "moved"] as const) {
      const published: JsonEvent[] = [];
      for (const [kind, id, sent] of callers)
        published.push(
          await requestOf(
            kind,
            id,
            (requestId) => {
              endings.push(requestId.slice(sent.length));
              return publish({ event, requestId });
            },
            sent,
          ),
        );
      await accept(...(await messages()));
      await broker.work();
      const arrived = event === "changed" ? heard : seenByCode;
      expect(arrived.map(({ cause }) => cause)).toEqual([{ requestId: "first" }, { requestId: "second" }, { requestId: "third" }]);
      // Apart from its own ID, its time and the ID that the caller chose, each event is the same: also the one of the person.
      const alike = (events: AppEventEnvelope[]) =>
        new Set(
          events.map((received) =>
            JSON.stringify({ ...AppEventEnvelopeSchema.parse(received), id: "", time: "", cause: { requestId: "" } }),
          ),
        );
      expect(alike(arrived).size).toBe(1);
      expect(alike(published)).toEqual(alike(arrived));
      const shown = await Promise.all(
        [`/record/${PRODUCER}.${event}?shapeOnly=true&limit=10`, "/deliveries", "/subscriptions", "/status", "/catalog"].map(
          async (path) => {
            const answer = await admin.request(path);
            expect(answer.status).toBe(200);
            return answer.text();
          },
        ),
      );
      for (const received of [published, arrived, requests, shown, await Promise.all(arrived.map(replay))])
        for (const hidden of [account, person!.id, "~sa-"]) expect(JSON.stringify(received)).not.toContain(hidden);
    }
    expect(requests).toHaveLength(callers.length);
    expect(endings.map((ending) => ending !== "")).toEqual([true, true, false, true, true, false]);
    expect(endings[0]).not.toBe(endings[1]);
    // Only the consumer inside Core can compare.
    expect(compared).toEqual([account, account, null]);
  });
});
