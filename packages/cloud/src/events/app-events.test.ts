import { afterEach, expect, setSystemTime, test } from "bun:test";
import { SQL } from "bun";
import { z } from "zod";
import { APP_EVENT_TOO_LARGE, appEventJsonbBytes, assertAppEventSize } from "../_internal/app-event-size";
import {
  capabilityHash,
  compileCapabilities,
  parseCapabilityManifest,
  resolveCapabilityManifestPresentation,
} from "../_internal/capabilities";
import { AppEventEnvelopeSchema, appEventGroup } from "../contracts/app-events";
import { defineCapabilities } from "../contracts/capabilities";
import { appEventFromOutbox, appEventTopicConfig } from "./app-event-delivery";
import { appEventBinding, appEvents, bindAppEvents, deliverAppEvent } from "./app-events";
import { appEventFixture, createAppEventTestHarness, deliverAppEvent as deliverTestAppEvent } from "./app-events.testing";

afterEach(() => setSystemTime());

const event = {
  version: 1,
  title: "User created",
  description: "A user was created.",
  subject: "user",
  schema: z.strictObject({ userId: z.uuid(), provider: z.enum(["password", "oidc"]) }),
};
const capabilities = () =>
  defineCapabilities({
    protocolVersion: 2,
    types: { user: { title: "User", description: "An account." } },
    events: { "user.created": event },
  });
const userId = "00000000-0000-4000-8000-000000000002";
const fixtureCapabilities = capabilities();
bindAppEvents("core", fixtureCapabilities);
const envelope = () => appEventFixture(fixtureCapabilities, "user.created", { subject: userId, data: { userId, provider: "password" } });

test("historical event resolvers must name a declared source query and survive manifest parsing", () => {
  const definition = { ...capabilities(), events: { "user.created": { ...event, catchup: "user.event" } } };
  expect(() => compileCapabilities("core", definition)).toThrow("catchup must reference a local Query");
  const compiled = compileCapabilities("core", {
    ...definition,
    queries: {
      "user.event": {
        title: "Read original receipt",
        description: "Resolve one source occurrence with current read permission.",
        openWorld: false,
        input: z.object({ id: z.uuid().describe("Subject ID.") }).strict(),
        data: AppEventEnvelopeSchema,
        run: async () => ({ ok: true, data: { data: envelope() } }),
      },
    },
  });
  expect(parseCapabilityManifest(compiled.manifest, "core").events?.[0]?.catchup).toBe("user.event");
});

test("event declarations compile deterministically and preserve old manifest shapes", () => {
  const original = compileCapabilities("core", { protocolVersion: 2 });
  expect(Object.hasOwn(original.manifest, "events")).toBe(false);
  expect(Object.hasOwn(original.manifest, "subscribes")).toBe(false);
  const compiled = compileCapabilities("core", capabilities());
  const manifest = compiled.manifest;
  expect(manifest.events?.[0]).toMatchObject({ localId: "user.created", version: 1, subject: "user", title: "User created" });
  expect(parseCapabilityManifest(manifest, "core")).toEqual(manifest);
  expect(compileCapabilities("core", capabilities()).manifest).toEqual(manifest);
  expect(() => compileCapabilities("core", { ...capabilities(), events: { "user.created": { ...event, subject: "missing" } } })).toThrow(
    "local Type",
  );
  expect(() => compileCapabilities("core", { ...capabilities(), events: { "user.created": { ...event, version: 0 } } })).toThrow();
  expect(() => compileCapabilities("core", { ...capabilities(), events: { "user.created": { ...event, place: "user" } } })).toThrow(
    "reader",
  );
  expect(() =>
    compileCapabilities("core", {
      ...capabilities(),
      events: { "user.created": { ...event, schema: z.strictObject({ unbounded: z.string() }) } },
    }),
  ).toThrow("maxLength");
  expect(() =>
    compileCapabilities("core", {
      ...capabilities(),
      events: { "user.created": { ...event, schema: z.strictObject({ unbounded: z.array(z.boolean()) }) } },
    }),
  ).toThrow("maxItems");
});

test("startup rejects required data that cannot fit the complete envelope", () => {
  expect(() =>
    compileCapabilities("core", {
      ...capabilities(),
      events: { "user.created": { ...event, schema: z.strictObject({ value: z.string().min(4000).max(4000) }) } },
    }),
  ).toThrow("4096");
});

test("compatible readers omit unknown event fields and schemas, localize only presentation", () => {
  const declared = capabilities();
  const compiled = compileCapabilities("core", {
    ...declared,
    presentation: { baseLocale: "en", translations: { de: { events: { "user.created": { title: "Benutzer erstellt" } } } } },
  });
  const localized = resolveCapabilityManifestPresentation(compiled.manifest, compiled.presentation, "de-DE");
  expect(localized.events?.[0]?.title).toBe("Benutzer erstellt");
  expect(localized.events?.[0]?.schemaHash).toBe(compiled.manifest.events?.[0]?.schemaHash);
  const { manifestHash: _, ...base } = compiled.manifest;
  const future = { ...base, events: base.events?.map((event) => ({ ...event, futureRestriction: true })) };
  expect(parseCapabilityManifest({ ...future, manifestHash: capabilityHash(future) }, "core").events).toEqual([]);
  const broken = { ...base, events: base.events?.map((event) => ({ ...event, schemaHash: "0".repeat(64) })) };
  expect(parseCapabilityManifest({ ...broken, manifestHash: capabilityHash(broken) }, "core").events).toEqual([]);
});

test("publisher enqueues validated original JSON with the transaction clock despite process clock skew", async () => {
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const definitions = capabilities();
  const publisher = appEvents(definitions);
  const client = new SQL("postgres://localhost/unused_test");
  const writes: { query: string; values: unknown[] }[] = [];
  const tx = new Proxy(client, {
    apply(_target, _receiver, [strings, ...values]) {
      if (strings.join("").includes("clock_timestamp")) return Promise.resolve([{ time: "2026-01-02T00:00:00.123456Z" }]);
      writes.push({ query: strings.join("?"), values });
      return Promise.resolve([]);
    },
  });
  try {
    await expect(publisher.publish(tx, "user.created", { subject: userId, data: { userId, provider: "password" } })).rejects.toThrow(
      "Bind",
    );
    bindAppEvents("core", definitions);
    const sent = await publisher.publish(tx, "user.created", {
      subject: userId,
      data: { provider: "password", userId },
      requestId: "request-1",
    });
    expect(AppEventEnvelopeSchema.safeParse(sent).success).toBe(true);
    expect(sent).toMatchObject({
      source: "core",
      type: "core.user.created",
      time: "2026-01-02T00:00:00.123456Z",
      subject: { type: "core.user", id: userId },
      cause: { requestId: "request-1" },
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.query).toBe("SELECT events.enqueue(?::uuid, ?, 'event', ?, ?::text::jsonb)");
    expect(writes[0]?.values[2]).toBe(capabilityHash(sent.subject));
    expect(JSON.parse(String(writes[0]?.values[3]))).toEqual(sent);
    await expect(
      publisher.publish(tx, "user.created", { subject: userId, data: { userId, provider: "password" }, requestId: "x".repeat(257) }),
    ).rejects.toThrow();
    expect(writes).toHaveLength(1);
    expect(() => bindAppEvents("other", definitions)).toThrow("already bound");
  } finally {
    await client.close();
  }
});

test("publisher rejects non-JSON originals rather than silently normalizing them", async () => {
  const definitions = defineCapabilities({
    protocolVersion: 2,
    types: { value: { title: "Value", description: "A value." } },
    events: {
      changed: { ...event, subject: "value", schema: z.strictObject({ value: z.union([z.string().max(50), z.number()]).optional() }) },
    },
  });
  bindAppEvents("example", definitions);
  const publisher = appEvents(definitions);
  const client = new SQL("postgres://localhost/unused_test");
  let writes = 0;
  const tx = new Proxy(client, {
    apply() {
      writes++;
      return Promise.resolve([]);
    },
  });
  try {
    await expect(publisher.publish(tx, "changed", { subject: "one", data: { value: undefined } })).rejects.toThrow();
    await expect(publisher.publish(tx, "changed", { subject: "one", data: { value: Number.NaN } })).rejects.toThrow();
    await expect(publisher.publish(tx, "changed", { subject: "one", data: { value: Number.POSITIVE_INFINITY } })).rejects.toThrow();
    // Runtime boundary coverage includes untyped callers.
    await expect(
      Reflect.apply(publisher.publish, undefined, [tx, "changed", { subject: "one", data: { value: new Date("2026-01-01Z") } }]),
    ).rejects.toThrow();
    await expect(publisher.publish(tx, "changed", { subject: "one", data: { value: -0 } })).rejects.toThrow("round-trip");
    await expect(
      Reflect.apply(publisher.publish, undefined, [tx, "changed", { subject: "one", data: { value: "ok", [Symbol("hidden")]: true } }]),
    ).rejects.toThrow();
    expect(writes).toBe(0);
  } finally {
    await client.close();
  }
});

test("4 KiB counts JSONB spaces, UTF-8 and expanded numbers", () => {
  expect(appEventJsonbBytes({ a: 1, b: ["ä", true] })).toBe(new TextEncoder().encode('{"a": 1, "b": ["ä", true]}').byteLength);
  expect(appEventJsonbBytes({ n: 1e21 })).toBe('{"n": 1000000000000000000000}'.length);
  expect(appEventJsonbBytes({ n: 1e-7 })).toBe('{"n": 0.0000001}'.length);
  const fixture = envelope();
  const empty = AppEventEnvelopeSchema.parse({ ...fixture, data: { text: "" } });
  const remaining = 4096 - appEventJsonbBytes(empty);
  const exact = { ...empty, data: { text: "x".repeat(remaining) } };
  expect(appEventJsonbBytes(exact)).toBe(4096);
  expect(() => assertAppEventSize(exact)).not.toThrow();
  expect(() => assertAppEventSize({ ...exact, data: { text: "x".repeat(remaining + 1) } })).toThrow("4096");
});

test("dispatcher owns identity, source and time and topic budget is frozen", () => {
  const original = envelope();
  const authoritative = appEventFromOutbox({
    id: userId,
    app_id: "core",
    created_at: "2026-02-02T12:00:00Z",
    attempts: 0,
    ordering_key: "one",
    payload: { ...original, source: "wrong", time: "2025-01-01T00:00:00Z" },
  });
  expect(authoritative.id).toBe(userId);
  expect(authoritative.source).toBe("core");
  expect(authoritative.time).toBe("2026-02-02T12:00:00.000Z");
  expect(appEventTopicConfig()).toEqual({
    id: "cloud:app-events",
    owner: "cloud",
    retention: { maxAgeMs: 604800000, maxBytes: 268435456 },
    maxPayloadBytes: 8192,
    deadLetterRetention: { maxBytes: 1048576 },
  });
});

test("test harness executes the production validator with a tolerant subscriber", async () => {
  const received: unknown[] = [];
  const definitions = defineCapabilities({
    protocolVersion: 2,
    subscribes: {
      "core.user.created": {
        version: 1,
        schema: z.object({ userId: z.uuid() }),
        run: (event, context) => {
          received.push({ event, context });
        },
      },
    },
  });
  const harness = createAppEventTestHarness("files", definitions);
  const wire = envelope();
  await harness.deliver(wire, { attempt: 2 });
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({
    event: { data: { userId } },
    context: { attempt: 2, eventId: wire.id, subscriptionId: "files:core.user.created@1" },
  });
  expect((received[0] as { event: { data: unknown } }).event.data).toEqual({ userId });
  await expect(harness.deliver({ ...wire, version: 2 })).rejects.toThrow("version");
  await expect(harness.deliver({ ...wire, place: { type: "core.folder", id: "one" } })).rejects.toThrow("resource_events_unsupported");
  await expect(harness.deliver({ ...wire, source: "other" })).rejects.toThrow("source");
  await expect(harness.deliver({ ...wire, data: { userId: "invalid" } })).rejects.toThrow();
  const signal = AbortSignal.abort();
  await expect(harness.deliver(wire, { signal })).rejects.toThrow();
  expect(received).toHaveLength(1);
  const compiled = compileCapabilities("files", definitions);
  await expect(
    deliverAppEvent({
      compiled,
      subscriptionId: "bad",
      envelope: wire,
      context: { subscriptionId: "bad", eventId: wire.id, attempt: 1, signal: new AbortController().signal },
    }),
  ).rejects.toThrow("ID mismatch");
});

test("producer fixture and delivery helpers share production validation", async () => {
  const definitions = capabilities();
  expect(() => appEventFixture(definitions, "user.created", { subject: userId, data: { userId, provider: "password" } })).toThrow("Bind");
  const fixture = appEventFixture(
    definitions,
    "user.created",
    { subject: userId, data: { userId, provider: "password" } },
    { appId: "core", id: userId, time: "2026-02-02T00:00:00Z" },
  );
  expect(fixture).toMatchObject({ id: userId, time: "2026-02-02T00:00:00Z", type: "core.user.created" });
  expect(() =>
    Reflect.apply(appEventFixture, undefined, [definitions, "user.created", { subject: userId, data: { userId, provider: "unknown" } }]),
  ).toThrow();
  expect(() =>
    appEventFixture(definitions, "user.created", { subject: userId, data: { userId, provider: "password" }, requestId: "x".repeat(257) }),
  ).toThrow();
  let calls = 0;
  const subscriber = defineCapabilities({
    protocolVersion: 2,
    subscribes: {
      "core.user.created": {
        version: 1,
        schema: z.object({ userId: z.uuid() }),
        run: () => {
          calls++;
        },
      },
    },
  });
  await deliverTestAppEvent(subscriber, "core.user.created", fixture, { appId: "files" });
  expect(calls).toBe(1);
  await expect(deliverTestAppEvent(subscriber, "core.other", fixture)).rejects.toThrow("type");
  await expect(deliverTestAppEvent(subscriber, "core.user.created", fixture, { attempt: 0 })).rejects.toThrow("context");
  expect(calls).toBe(1);
});

test("framework event binding reuses the one compiled capability object", () => {
  const definitions = capabilities();
  const compiled = compileCapabilities("compiledonce", definitions);
  bindAppEvents("compiledonce", definitions, compiled);
  expect(appEventBinding(definitions).compiled).toBe(compiled);
});

test("an app-ID publisher resolves the framework binding lazily without importing handlers", async () => {
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const definitions = capabilities();
  const publisher = appEvents<typeof definitions>("lazy-publisher");
  const client = new SQL("postgres://localhost/unused_test");
  let writes = 0;
  const tx = new Proxy(client, {
    apply(_target, _receiver, [strings]) {
      if (strings.join("").includes("clock_timestamp")) return Promise.resolve([{ time: "2026-01-01T00:00:00.000000Z" }]);
      writes++;
      return Promise.resolve([]);
    },
  });
  try {
    publisher.wake(); // Declaring a publisher before startup does not require a binding.
    await expect(publisher.publish(tx, "user.created", { subject: userId, data: { userId, provider: "password" } })).rejects.toThrow(
      "Bind",
    );
    expect(writes).toBe(0);
    bindAppEvents("lazy-publisher", definitions);
    expect(appEventBinding("lazy-publisher")).toBe(appEventBinding(definitions));
    const sent = await publisher.publish(tx, "user.created", { subject: userId, data: { userId, provider: "password" } });
    expect(sent).toMatchObject({ source: "lazy-publisher", type: "lazy-publisher.user.created" });
    expect(writes).toBe(1);
    await expect(Reflect.apply(publisher.publish, undefined, [tx, "unknown", { subject: userId, data: {} }])).rejects.toThrow(
      "Unknown app event",
    );
    await expect(
      Reflect.apply(publisher.publish, undefined, [tx, "user.created", { subject: userId, data: { userId, provider: "unknown" } }]),
    ).rejects.toThrow();
    expect(writes).toBe(1);
  } finally {
    await client.close();
  }
});

const grouped = (group?: string) =>
  defineCapabilities({
    protocolVersion: 2,
    types: {
      message: { title: "Message", description: "A message." },
      conversation: { title: "Conversation", description: "Messages that answer each other." },
    },
    events: {
      received: {
        ...event,
        title: "Message received",
        subject: "message",
        ...(group === undefined ? {} : { group }),
        schema: z.strictObject({ id: z.string().max(64) }),
      },
    },
  });

test("a group travels beside the events, so a release that does not know it keeps every event", () => {
  const plain = compileCapabilities("post", grouped()).manifest;
  const manifest = compileCapabilities("post", grouped("conversation")).manifest;
  expect(Object.hasOwn(plain, "eventGroups")).toBe(false);
  expect(manifest.eventGroups).toEqual({ received: "conversation" });
  expect(manifest.events).toEqual(plain.events);
  expect(parseCapabilityManifest(manifest, "post")).toEqual(manifest);
  // Everything an earlier release reads is what the application declared without a group.
  const { eventGroups: _groups, manifestHash: _hash, ...known } = manifest;
  const { manifestHash: _plainHash, ...before } = plain;
  expect(known).toEqual(before);
  expect(() => compileCapabilities("post", grouped("missing"))).toThrow("Event received group must reference a local Type");
});

test("a group this release cannot use leaves its event as it is", () => {
  const { manifestHash: _hash, ...base } = compileCapabilities("post", grouped("conversation")).manifest;
  for (const eventGroups of [{ received: "missing" }, { received: { type: "conversation" } }, { other: "conversation" }, "conversation"]) {
    const sent = { ...base, eventGroups };
    const read = parseCapabilityManifest({ ...sent, manifestHash: capabilityHash(sent) }, "post");
    expect(read.events).toEqual(base.events);
    expect(read.eventGroups ?? {}).toEqual({});
  }
});

test("the group is part of the publishing type and of the envelope, and the subject stands in without one", () => {
  const withGroup = defineCapabilities({
    protocolVersion: 2,
    types: grouped().types,
    events: { received: { ...event, subject: "message", group: "conversation", schema: z.strictObject({ id: z.string().max(64) }) } },
  });
  const without = defineCapabilities({
    protocolVersion: 2,
    types: grouped().types,
    events: { received: { ...event, subject: "message", schema: z.strictObject({ id: z.string().max(64) }) } },
  });
  bindAppEvents("post-grouped", withGroup);
  bindAppEvents("post-plain", without);
  const input = { subject: "message-1", data: { id: "message-1" } };

  const sent = appEventFixture(withGroup, "received", { ...input, group: "conversation-1" });
  expect(sent.group).toEqual({ type: "post-grouped.conversation", id: "conversation-1" });
  expect(appEventGroup(sent)).toEqual({ type: "post-grouped.conversation", id: "conversation-1" });
  const plain = appEventFixture(without, "received", input);
  expect(Object.hasOwn(plain, "group")).toBe(false);
  expect(appEventGroup(plain)).toEqual({ type: "post-plain.message", id: "message-1" });

  // @ts-expect-error A declared group is required.
  expect(() => appEventFixture(withGroup, "received", input)).toThrow("Event received needs the ID of its group conversation");
  // @ts-expect-error A group that is not declared cannot be given.
  expect(() => appEventFixture(without, "received", { ...input, group: "conversation-1" })).toThrow(
    "Event received was given a group, but declares none",
  );
  for (const wrong of ["", { type: "other.conversation", id: "conversation-1" }]) {
    expect(() => Reflect.apply(appEventFixture, undefined, [withGroup, "received", { ...input, group: wrong }])).toThrow(
      "Event received was given a group that is not an ID of conversation",
    );
  }
});

test("a subscriber refuses a group of another application", async () => {
  const seen: unknown[] = [];
  const receiver = defineCapabilities({
    protocolVersion: 2,
    subscribes: { "core.user.created": { version: 1, schema: event.schema, run: async (received) => void seen.push(received.group) } },
  });
  bindAppEvents("group-receiver", receiver);
  const fixture = envelope();
  await deliverTestAppEvent(receiver, "core.user.created", { ...fixture, group: { type: "core.user", id: "team-1" } });
  await deliverTestAppEvent(receiver, "core.user.created", fixture);
  await expect(
    deliverTestAppEvent(receiver, "core.user.created", { ...fixture, group: { type: "other.user", id: "team-1" } }),
  ).rejects.toThrow("namespaced types");
  expect(seen).toEqual([{ type: "core.user", id: "team-1" }, undefined]);
});

test("the size limit counts the group", () => {
  const empty = AppEventEnvelopeSchema.parse({ ...envelope(), group: { type: "core.team", id: "t".repeat(40) }, data: { text: "" } });
  const { group: _group, ...without } = empty;
  expect(appEventJsonbBytes(empty)).toBeGreaterThan(appEventJsonbBytes(without) + 40);
  const text = "x".repeat(4096 - appEventJsonbBytes(empty));
  expect(() => assertAppEventSize({ ...empty, data: { text } })).not.toThrow();
  expect(() => assertAppEventSize({ ...empty, data: { text: `${text}x` } })).toThrow("4096");
});

test("the account beside an event does not count, wherever the event is checked", async () => {
  const serviceAccountId = "00000000-0000-4000-8000-000000000003";
  const seen: unknown[] = [];
  const receiver = defineCapabilities({
    protocolVersion: 2,
    subscribes: {
      "core.user.created": {
        version: 1,
        schema: z.object({ text: z.string().max(5000) }),
        run: async ({ cause }) => void seen.push(cause),
      },
    },
  });
  bindAppEvents("account-receiver", receiver);
  const plain = AppEventEnvelopeSchema.parse({ ...envelope(), cause: { requestId: "req-1" }, data: { text: "" } });
  const text = "x".repeat(4096 - appEventJsonbBytes(plain));
  const cause = { requestId: "req-1", serviceAccountId };
  await deliverTestAppEvent(receiver, "core.user.created", { ...plain, cause, data: { text } });
  expect(seen).toEqual([cause]);
  await expect(deliverTestAppEvent(receiver, "core.user.created", { ...plain, cause, data: { text: `${text}x` } })).rejects.toThrow(
    APP_EVENT_TOO_LARGE,
  );
});

test("only the column of publish() puts an account beside an event", () => {
  const [account, forged] = ["00000000-0000-4000-8000-000000000003", "00000000-0000-4000-8000-000000000004"];
  const payload = { ...envelope(), cause: { requestId: "req-1", serviceAccountId: forged } };
  const row = { id: userId, app_id: "core", created_at: "2026-02-02T12:00:00Z", attempts: 0, ordering_key: "one", payload };
  for (const [service_account_id, expected] of [
    [undefined, undefined],
    [null, undefined],
    [account, account],
  ] as const) {
    const message = appEventFromOutbox({ ...row, service_account_id });
    expect(message.serviceAccountId).toBe(expected);
    expect(message.cause).toEqual({ requestId: "req-1" });
    expect(JSON.stringify(message)).not.toContain(forged);
  }
});

test("a fixture names an account only together with its request", () => {
  const input = { subject: userId, data: { userId, provider: "password" as const } };
  const serviceAccountId = "00000000-0000-4000-8000-000000000003";
  expect(appEventFixture(fixtureCapabilities, "user.created", { ...input, requestId: "req-1" }, { serviceAccountId }).cause).toEqual({
    requestId: "req-1",
    serviceAccountId,
  });
  expect(() => appEventFixture(fixtureCapabilities, "user.created", input, { serviceAccountId })).toThrow("requestId");
});
