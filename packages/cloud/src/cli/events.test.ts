import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { APP_EVENT_TOO_LARGE, appEventJsonbBytes } from "../_internal/app-event-size";
import events from "./events";
import type { CloudCliContext, CloudCliFlags, CloudCliOutputMode } from "./index";

const fixture = {
  id: "11111111-1111-4111-8111-111111111111",
  type: "core.user.created",
  version: 1,
  source: "core",
  time: "2026-01-01T00:00:00Z",
  subject: { type: "core.user", id: "fixture-user" },
  data: { userId: "fixture-user", provider: "local" },
};
const catalog = {
  events: [
    {
      type: fixture.type,
      version: 1,
      title: "User created",
      description: "A user was created.",
      subject: "core.user",
      place: null,
      group: null,
      automation: true,
      dataSchema: z.toJSONSchema(z.object({ userId: z.string().max(256), provider: z.string().max(80) }).strict()),
      subscribers: [],
    },
  ],
};
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const directory = async () => {
  const path = await mkdtemp(join(tmpdir(), "cloud-event-cli-"));
  dirs.push(path);
  return path;
};
const context = (
  args: string[],
  flags: CloudCliFlags = {},
  output: CloudCliOutputMode = "json",
  respond: (path: string) => Response = () => Response.json(catalog),
) => {
  const requests: { path: string; init?: RequestInit }[] = [];
  const printed: unknown[] = [];
  const tables: Record<string, unknown>[][] = [];
  const ctx: CloudCliContext = {
    args,
    flags,
    options: { profile: "test", server: "https://cloud.test", token: "fixture", output },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async (path, init) => {
      requests.push({ path, init });
      return respond(path);
    },
    readJson: async (response) => {
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      return response.json();
    },
    print: (value) => {
      printed.push(value);
    },
    write: async (value) => {
      printed.push(value);
    },
    error: (value) => {
      printed.push(value);
    },
    json: (value) => {
      printed.push(value);
    },
    jsonLine: (value) => {
      printed.push(value);
    },
    table: (value, columns) => {
      printed.push(value);
      tables.push(
        value.map((row) => Object.fromEntries(columns.map((column) => [column.key, column.value ? column.value(row) : row[column.key]]))),
      );
    },
  };
  return { ctx, requests, printed, tables };
};

test.each(["text", "json", "jsonl"] as const)("catalog and paginated deliveries preserve %s output", async (output) => {
  const list = context(["ls"], { app: "core" }, output);
  await events.run(list.ctx);
  expect(list.requests).toEqual([{ path: "/api/app-events/catalog", init: undefined }]);
  expect(list.printed).toEqual([output === "text" ? catalog.events : catalog]);
  const page = {
    items: [{ id: "delivery-1", state: "failed", attempts: 8 }],
    pagination: { offset: 2, limit: 3, total: 5 },
  };
  const deliveries = context(
    ["deliveries"],
    { app: "demo", state: "failed", "event-type": fixture.type, offset: "2", limit: "3" },
    output,
    () => Response.json(page),
  );
  await events.run(deliveries.ctx);
  const url = new URL(deliveries.requests[0]!.path, "https://cloud.test");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    app: "demo",
    state: "failed",
    eventType: fixture.type,
    offset: "2",
    limit: "3",
  });
  expect(deliveries.printed).toEqual([output === "text" ? page.items : page]);
});

test("help and missing confirmation never call Cloud", async () => {
  const help = context(["record"], { help: true });
  help.ctx.options.locale = "de";
  await events.run(help.ctx);
  expect(help.printed.join("\n")).toContain("synthetischen");
  expect(help.requests).toEqual([]);
  for (const [args, flags, message] of [
    [["record", fixture.type], {}, "--shape-only"],
    [["record", fixture.type], { "shape-only": true, limit: "101" }, "100"],
    [["redeliver", "delivery-1"], {}, "--yes"],
    [["acknowledge-gap"], {}, "--yes"],
  ] as const) {
    const blocked = context([...args], flags);
    await expect(events.run(blocked.ctx)).rejects.toThrow(message);
    expect(blocked.requests).toEqual([]);
  }
});

test("redeliver, subscriptions and status use their administrative API routes", async () => {
  const redelivery = context(["redeliver", "a/b"], { yes: true }, "jsonl", () => Response.json({ queued: true }));
  await events.run(redelivery.ctx);
  expect(redelivery.requests).toEqual([{ path: "/api/app-events/deliveries/a%2Fb/redeliver", init: { method: "POST" } }]);
  expect(redelivery.printed).toEqual([{ queued: true }]);
  for (const [args, flags, path] of [
    [["subscriptions"], { app: "demo" }, "/api/app-events/subscriptions?app=demo"],
    [["status"], {}, "/api/app-events/status"],
  ] as const) {
    const result = context([...args], flags);
    await events.run(result.ctx);
    expect(result.requests[0]?.path).toBe(path);
  }
});

test("record exports JSONL, JSON arrays and exclusive files", async () => {
  const line = `${JSON.stringify(fixture)}\n`;
  for (const output of ["text", "json", "jsonl"] as const) {
    const recording = context(["record", fixture.type], { "shape-only": true, limit: "1" }, output, () => new Response(line));
    await events.run(recording.ctx);
    expect(recording.requests[0]?.path).toBe("/api/app-events/record/core.user.created?shapeOnly=true&limit=1");
    expect(recording.printed).toEqual([output === "json" ? [fixture] : line]);
  }
  const out = join(await directory(), "fixtures.jsonl");
  const recording = context(["record", fixture.type], { "shape-only": true, out }, "json", () => new Response(line));
  await events.run(recording.ctx);
  expect(await readFile(out, "utf8")).toBe(line);
  await expect(events.run(recording.ctx)).rejects.toThrow();
  expect(await readFile(out, "utf8")).toBe(line);
});

test("record refuses invalid, excessive and oversized fixtures and propagates authorization errors", async () => {
  for (const body of ["not json\n", `${JSON.stringify(fixture)}\n`.repeat(2), "x".repeat(4097)]) {
    const invalid = context(["record", fixture.type], { "shape-only": true, limit: "1" }, "text", () => new Response(body));
    await expect(events.run(invalid.ctx)).rejects.toThrow();
    expect(invalid.printed).toEqual([]);
  }
  const denied = context(["record", fixture.type], { "shape-only": true }, "json", () =>
    Response.json({ code: "FORBIDDEN" }, { status: 403 }),
  );
  await expect(events.run(denied.ctx)).rejects.toThrow("403");
});

test("replay validates current schemas and only sends the catalog request", async () => {
  const dir = await directory();
  const input = join(dir, "fixtures.jsonl");
  const result = join(dir, "handled.jsonl");
  const handler = join(dir, "handler.ts");
  await writeFile(
    handler,
    `import { appendFile } from "node:fs/promises"; export async function handle(event, context) {
      if (context.subscriptionId !== "replay:core.user.created@1" || context.eventId !== event.id || context.attempt !== 1 || context.signal.aborted) throw new Error("Invalid context");
      await appendFile(${JSON.stringify(result)}, JSON.stringify(event) + "\\n");
    }`,
  );
  await writeFile(input, `${JSON.stringify(fixture)}\n`);
  const replay = context(["replay", input], { handler: `${handler}#handle` });
  await events.run(replay.ctx);
  expect(replay.requests).toEqual([{ path: "/api/app-events/catalog", init: undefined }]);
  expect(await readFile(result, "utf8")).toBe(`${JSON.stringify(fixture)}\n`);
  expect(replay.printed).toEqual([{ delivered: 1 }]);
  for (const invalid of [
    { ...fixture, version: 2 },
    { ...fixture, data: { userId: 123, provider: "local" } },
    { ...fixture, source: "other" },
    { ...fixture, subject: { type: "core.other", id: "fixture-user" } },
  ]) {
    await writeFile(input, `${JSON.stringify(invalid)}\n`);
    await expect(events.run(replay.ctx)).rejects.toThrow("0 completed");
  }
  expect(await readFile(result, "utf8")).toBe(`${JSON.stringify(fixture)}\n`);
});

test("replay takes a fixture from before the group and refuses one of another type", async () => {
  const dir = await directory();
  const input = join(dir, "fixtures.jsonl");
  const handler = join(dir, "handler.ts");
  await writeFile(handler, "export default async () => {};");
  const replayWith = async (group: string | null, sent?: { type: string; id: string }) => {
    await writeFile(input, `${JSON.stringify({ ...fixture, ...(sent ? { group: sent } : {}) })}\n`);
    const replay = context(["replay", input], { handler }, "json", () => Response.json({ events: [{ ...catalog.events[0], group }] }));
    await events.run(replay.ctx);
    return replay.printed;
  };
  expect(await replayWith("core.team", { type: "core.team", id: "t" })).toEqual([{ delivered: 1 }]);
  expect(await replayWith("core.team")).toEqual([{ delivered: 1 }]);
  await expect(replayWith("core.team", { type: "core.other", id: "t" })).rejects.toThrow("0 completed");
  await expect(replayWith(null, { type: "core.team", id: "t" })).rejects.toThrow("0 completed");
});

test("the catalog of an earlier Core has no group", async () => {
  const { group: _group, ...earlier } = catalog.events[0]!;
  const list = context(["ls"], {}, "text", () => Response.json({ events: [earlier] }));
  await events.run(list.ctx);
  expect(list.tables[0]![0]).toMatchObject({ group: "—" });
});

test("replay supports a default export and reports partial progress without hiding the failure", async () => {
  const dir = await directory();
  const input = join(dir, "fixtures.jsonl");
  const handler = join(dir, "handler.ts");
  await writeFile(handler, 'let count = 0; export default async () => { if (++count === 2) throw new Error("Try again after repair"); };');
  await writeFile(input, `${JSON.stringify(fixture)}\n`.repeat(2));
  const replay = context(["replay", input], { handler });
  await expect(events.run(replay.ctx)).rejects.toThrow("1 completed fixtures: Try again after repair");
  expect(replay.requests.map((request) => request.path)).toEqual(["/api/app-events/catalog"]);
  expect(replay.printed).toEqual([]);
});

test("record decodes UTF-8 across stream chunks and rejects jsonb-size overflow", async () => {
  const value = { ...fixture, data: { userId: "Müller", provider: "local" } };
  const bytes = new TextEncoder().encode(`${JSON.stringify(value)}\n`);
  const recording = context(
    ["record", fixture.type],
    { "shape-only": true },
    "json",
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
            controller.close();
          },
        }),
      ),
  );
  await events.run(recording.ctx);
  expect(recording.printed).toEqual([[value]]);
  const oversized = { ...fixture, data: { values: Array.from({ length: 1400 }, () => 0) } };
  expect(new TextEncoder().encode(JSON.stringify(oversized)).byteLength).toBeLessThan(4096);
  const invalid = context(["record", fixture.type], { "shape-only": true }, "json", () => new Response(JSON.stringify(oversized)));
  await expect(events.run(invalid.ctx)).rejects.toThrow(APP_EVENT_TOO_LARGE);
});

test("the account that Cloud adds does not count toward the size of a fixture", async () => {
  const cause = { requestId: "req-1", serviceAccountId: "22222222-2222-4222-8222-222222222222" };
  const sized = (more = 0) => {
    const empty = { ...fixture, cause: { requestId: "req-1" }, data: { userId: "fixture-user", provider: "" } };
    const provider = "x".repeat(4096 - appEventJsonbBytes(empty) + more);
    return { ...empty, cause, data: { ...empty.data, provider } };
  };
  const record = (event: unknown, limit = "1") =>
    context(["record", fixture.type], { "shape-only": true, limit }, "json", () => new Response(`${JSON.stringify(event)}\n`));
  const recording = record(sized());
  await events.run(recording.ctx);
  expect(recording.printed).toEqual([[sized()]]);
  await expect(events.run(record(sized(1)).ctx)).rejects.toThrow(`line 1: ${APP_EVENT_TOO_LARGE}`);
  // Without an end of line too, so the command never keeps more than one event.
  await expect(events.run(record({ ...sized(), data: "x".repeat(9000) }, "5").ctx)).rejects.toThrow(`line 1: ${APP_EVENT_TOO_LARGE}`);
});

test("acknowledge-gap calls the audited administrator endpoint only after confirmation", async () => {
  const acknowledged = context(["acknowledge-gap"], { yes: true }, "json", () => Response.json({ state: "ready" }));
  await events.run(acknowledged.ctx);
  expect(acknowledged.requests).toEqual([{ path: "/api/app-events/status/acknowledge", init: { method: "POST" } }]);
  expect(acknowledged.printed).toEqual([{ state: "ready" }]);
});

test.each(["text", "json", "jsonl"] as const)("status preserves rejected count and metadata in %s output", async (output) => {
  const status = {
    state: "ready",
    rejectedCount: 2,
    rejectionLimit: 10,
    rejections: [{ type: "core.user.created", source: "core", code: "event_not_declared", time: "2000-01-01T00:00:00Z" }],
  };
  const result = context(["status"], {}, output, () => Response.json(status));
  await events.run(result.ctx);
  expect(result.printed).toEqual([output === "text" ? JSON.stringify(status, null, 2) : status]);
});

test.each(["text", "json", "jsonl"] as const)("event catalog filters retain canonical fields in %s", async (output) => {
  const placed = {
    ...catalog.events[0]!,
    type: "demo.item.changed",
    subject: "demo.item",
    place: "demo.folder",
    group: "demo.set",
    automation: false,
  };
  const response = { events: [...catalog.events, placed] };
  for (const [flags, expected] of [
    [{ app: "demo" }, [placed]],
    [{ automation: "false" }, [placed]],
    [{ app: "core", automation: "true" }, catalog.events],
    [{ app: "core", automation: "false" }, []],
  ] as const) {
    const list = context(["ls"], flags, output, () => Response.json(response));
    await events.run(list.ctx);
    expect(list.printed).toEqual([output === "text" ? expected : { events: expected }]);
  }
  const list = context(["ls"], {}, output, () => Response.json(response));
  await events.run(list.ctx);
  if (output === "text") {
    expect(list.tables[0]![0]).toMatchObject({ place: "—", group: "—", automation: "yes" });
    expect(list.tables[0]![1]).toMatchObject({ place: "demo.folder", group: "demo.set", automation: "no" });
  } else expect(list.printed).toEqual([response]);
});

test("event catalog rejects invalid automation filters before fetching", async () => {
  const invalid = context(["ls"], { automation: "maybe" });
  await expect(events.run(invalid.ctx)).rejects.toThrow();
  expect(invalid.requests).toEqual([]);
});

test("event catalog text output localizes automation labels", async () => {
  const disabled = { ...catalog.events[0]!, type: "core.user.disabled", automation: false };
  const list = context(["ls"], {}, "text", () => Response.json({ events: [...catalog.events, disabled] }));
  list.ctx.options.locale = "de";
  await events.run(list.ctx);
  expect(list.tables[0]![0]).toMatchObject({ automation: "ja" });
  expect(list.tables[0]![1]).toMatchObject({ automation: "nein" });
});
