import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { z } from "zod";
import { CODE_KV_LIMITS, type CodeDatabaseRequest, CodeDatabaseRequestSchema } from "./database-contract";
import { generateCodeSdk } from "./generator";
import { kvRuntime } from "./kv.test-fixture";
import { createCodeTestBridge } from "./test-bridge";

const databases: Database[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});
async function fixture() {
  const database = new Database(":memory:");
  databases.push(database);
  const calls: string[] = [];
  const statements: CodeDatabaseRequest[] = [];
  const runtime = await kvRuntime({
    call: async (operation, input) => {
      calls.push(operation);
      const request = CodeDatabaseRequestSchema.parse({ ...input, operation });
      statements.push(request);
      if (request.operation === "db.batch") throw new Error("Unexpected batch");
      const statement = database.query(request.sql);
      const params = request.params.map((value) => (typeof value === "boolean" ? Number(value) : value));
      return request.operation === "db.query" ? statement.all(...params) : { changes: statement.run(...params).changes };
    },
  });
  return { ...runtime, database, calls, statements };
}

test("kv lazily shares db, distinguishes missing from null, overwrites and deletes", async () => {
  const { kv, db, database, calls } = await fixture();
  expect(calls).toEqual([]);
  expect(database.query("SELECT name FROM sqlite_master").all()).toEqual([]);
  expect(await kv.get("missing")).toBeUndefined();
  await kv.set("state", { cursor: "a", ids: [1, null, true] });
  expect(await kv.get<{ cursor: string; ids: (number | boolean | null)[] }>("state")).toEqual({ cursor: "a", ids: [1, null, true] });
  expect(await db.query("SELECT key FROM code_kv")).toEqual([{ key: "state" }]);
  await kv.set("state", null);
  expect(await kv.get("state")).toBeNull();
  await kv.delete("state");
  await kv.delete("state");
  expect(await kv.get("state")).toBeUndefined();
  expect(calls.filter((call) => call === "db.exec")).toHaveLength(5);
  await db.exec("INSERT INTO code_kv VALUES (?, ?)", ["broken", "not json"]);
  await expect(kv.get("broken")).rejects.toMatchObject({ name: "CodeError", code: "code_kv_value" });
});

test("kv binds hostile keys and lists literal case-sensitive prefixes in key order", async () => {
  const { kv } = await fixture();
  for (const key of ["a%_z", "a%_a", "ABC", "abc", "x'); DROP TABLE code_kv; --", "nul\0suffix"]) await kv.set(key, key);
  expect(await kv.list("a%_")).toEqual(["a%_a", "a%_z"]);
  expect(await kv.list("a", { limit: 2 })).toEqual(["a%_a", "a%_z"]);
  expect(await kv.list("A")).toEqual(["ABC"]);
  expect(await kv.list("nul\0")).toEqual(["nul\0suffix"]);
  expect(await kv.get<string>("x'); DROP TABLE code_kv; --")).toBe("x'); DROP TABLE code_kv; --");
  expect(await kv.list()).toHaveLength(6);
});

test("kv reads and missing deletes never write or create the helper table", async () => {
  const { kv, database, calls } = await fixture();
  expect(await kv.get("missing")).toBeUndefined();
  expect(await kv.list()).toEqual([]);
  await kv.delete("missing");
  expect(calls).toEqual(["db.query", "db.query", "db.query"]);
  expect(database.query("SELECT name FROM sqlite_schema WHERE name='code_kv'").all()).toEqual([]);
  await kv.set("present", true);
  calls.length = 0;
  expect(await kv.get<boolean>("present")).toBe(true);
  expect(await kv.list()).toEqual(["present"]);
  expect(calls.every((call) => call === "db.query")).toBe(true);
});

test("kv pages beyond its cap in UTF-8 byte order and bounds prefix lookup on the key index", async () => {
  const { kv, database, statements } = await fixture();
  for (let n = 0; n < CODE_KV_LIMITS.listLimit + 2; n++) await kv.set(`prefix/${String(n).padStart(3, "0")}`, n);
  for (const key of ["prefix/é", "prefix/\uE000", "prefix/😀", "prefix/\u{10FFFF}", "other/z"]) await kv.set(key, true);
  const first = await kv.list("prefix/");
  const second = await kv.list("prefix/", { after: first.at(-1) });
  expect(first).toHaveLength(CODE_KV_LIMITS.listLimit);
  expect(second).toEqual(["prefix/085", "prefix/086", "prefix/é", "prefix/\uE000", "prefix/😀", "prefix/\u{10FFFF}"]);
  expect(await kv.list("prefix/", { after: second.at(-1) })).toEqual([]);
  const lists = statements.filter((request) => request.operation === "db.query" && request.sql.startsWith("SELECT key FROM code_kv WHERE"));
  expect(lists).toHaveLength(3);
  for (const request of lists) {
    if (request.operation !== "db.query") throw new Error("Expected list query");
    const params = request.params.map((value) => (typeof value === "boolean" ? Number(value) : value));
    const plan = database.query<{ detail: string }, typeof params>("EXPLAIN QUERY PLAN " + request.sql).all(...params);
    expect(plan.some((row) => /SEARCH.*INDEX.*key>.*key</.test(row.detail))).toBe(true);
  }
  expect(await kv.list("prefix/\u{10FFFF}")).toEqual(["prefix/\u{10FFFF}"]);
  expect(await kv.list("prefix/", { limit: 1, after: "a" })).toEqual(["prefix/000"]);
  expect(await kv.list("prefix/", { after: "z" })).toEqual([]);
});

test("kv list work stays bounded for late pages and missing prefixes among 400,000 keys", async () => {
  const requests: CodeDatabaseRequest[] = [];
  const { kv } = await kvRuntime({
    call: async (operation, input) => {
      const request = CodeDatabaseRequestSchema.parse({ ...input, operation });
      if (request.operation !== "db.query") throw new Error("Expected query-only list");
      if (request.sql.includes("sqlite_schema")) return [{}];
      requests.push(request);
      return [];
    },
  });
  await kv.list("prefix/", { limit: 5, after: "prefix/199990" });
  await kv.list("prefix/", { limit: 5, after: "prefix/199995" });
  await kv.list("other/", { limit: 5 });
  await kv.list("", { limit: 5, after: "tail/199995" });
  // Bun does not expose SQLite's progress callback. Count executed VM instructions
  // through Python's SQLite, including rows discarded before instr() is evaluated.
  // This detects both an absent range end and a seek that restarts at the prefix.
  const measured = Bun.spawnSync(
    [
      "python3",
      "-c",
      String.raw`
import json, sqlite3, sys
db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE code_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
for prefix in ("prefix/", "tail/"):
    db.execute("WITH RECURSIVE n(x) AS (VALUES(0) UNION ALL SELECT x+1 FROM n WHERE x<199999) INSERT INTO code_kv SELECT ? || printf('%06d', x), 'null' FROM n", (prefix,))
results = []
for request in json.load(sys.stdin):
    steps = [0]
    def step():
        steps[0] += 1
        return 0
    db.set_progress_handler(step, 1)
    params = {str(index + 1): value for index, value in enumerate(request["params"])}
    keys = [row[0] for row in db.execute(request["sql"], params)]
    db.set_progress_handler(None, 0)
    results.append({"keys": keys, "steps": steps[0]})
db.close()
print(json.dumps(results))
`,
    ],
    { stdin: Buffer.from(JSON.stringify(requests)), stdout: "pipe", stderr: "pipe", timeout: 10_000 },
  );
  expect({ exitCode: measured.exitCode, stderr: measured.stderr.toString() }).toEqual({ exitCode: 0, stderr: "" });
  const pages = z.array(z.object({ keys: z.array(z.string()), steps: z.number() })).parse(JSON.parse(measured.stdout.toString()));
  expect(pages.map((page) => page.keys)).toEqual([
    ["prefix/199991", "prefix/199992", "prefix/199993", "prefix/199994", "prefix/199995"],
    ["prefix/199996", "prefix/199997", "prefix/199998", "prefix/199999"],
    [],
    ["tail/199996", "tail/199997", "tail/199998", "tail/199999"],
  ]);
  // Fixed seek/setup work plus a generous 32 VM instructions per candidate key;
  // the budget depends on the page size, never on the stored key count.
  for (const page of pages) expect(page.steps).toBeLessThanOrEqual(128 + 32 * (5 + 1));
});

test("kv enforces key, JSON byte and list bounds before spending bridge calls", async () => {
  const { kv, calls } = await fixture();
  for (const key of ["", "a".repeat(CODE_KV_LIMITS.keyLength + 1)])
    for (const attempt of [() => kv.get(key), () => kv.set(key, 1), () => kv.delete(key)])
      await expect(attempt()).rejects.toMatchObject({ name: "CodeError", code: "code_kv_key" });
  for (const value of [NaN, Infinity, { nested: NaN }, "é".repeat(CODE_KV_LIMITS.valueBytes / 2)])
    await expect(kv.set("key", value)).rejects.toMatchObject({ code: "code_kv_value" });
  const cycle: { self?: unknown } = {};
  cycle.self = cycle;
  for (const value of [undefined, 1n, () => {}, { missing: undefined }, cycle])
    await expect(Reflect.apply(kv.set, kv, ["key", value])).rejects.toMatchObject({ code: "code_kv_value" });
  class State {
    value = 1;
  }
  for (const value of [new Map(), new Set(), new Date("2026-11-30T00:00:00Z"), new State(), { nested: new Date("2026-11-30T00:00:00Z") }])
    await expect(Reflect.apply(kv.set, kv, ["key", value])).rejects.toMatchObject({ name: "CodeError", code: "code_kv_value" });
  for (const limit of [0, -1, 1.5, NaN, CODE_KV_LIMITS.listLimit + 1])
    await expect(kv.list("", { limit })).rejects.toMatchObject({ code: "code_kv_limit" });
  for (const options of [null, false, []])
    await expect(Reflect.apply(kv.list, kv, ["", options])).rejects.toMatchObject({ code: "code_kv_limit" });
  await expect(kv.list("a".repeat(CODE_KV_LIMITS.keyLength + 1))).rejects.toMatchObject({ code: "code_kv_key" });
  for (const after of ["", "a".repeat(CODE_KV_LIMITS.keyLength + 1)])
    await expect(kv.list("", { after })).rejects.toMatchObject({ code: "code_kv_key" });
  expect(calls).toEqual([]);
  const key = "a".repeat(CODE_KV_LIMITS.keyLength);
  const value = "a".repeat(CODE_KV_LIMITS.valueBytes - 2);
  await kv.set(key, value);
  expect(await kv.get<string>(key)).toBe(value);
  for (let n = 0; n < CODE_KV_LIMITS.listLimit + 1; n++) await kv.set(`item/${String(n).padStart(3, "0")}`, n);
  expect(await kv.list("item/")).toHaveLength(CODE_KV_LIMITS.listLimit);
  const nullPrototype: Record<string, number> = Object.create(null);
  nullPrototype.count = 2;
  await kv.set("plain", nullPrototype);
  expect(await kv.get<{ count: number }>("plain")).toEqual({ count: 2 });
});

test("kv initialization retries failures, coalesces concurrent calls and keeps database errors", async () => {
  let fail = true;
  const calls: string[] = [];
  const { kv } = await kvRuntime({
    call: async (operation) => {
      calls.push(operation);
      if (fail) throw Object.assign(new Error("private service detail"), { code: "code_db_full", status: 413 });
      return operation === "db.query" ? [] : { changes: 0 };
    },
  });
  await expect(kv.set("state", 1)).rejects.toMatchObject({ name: "CodeError", code: "code_db_full", status: 413 });
  fail = false;
  await Promise.all([kv.set("one", 1), kv.set("two", 2)]);
  expect(calls).toEqual(["db.exec", "db.exec", "db.exec", "db.exec"]);
});

test("kv uses ordinary SQL fixtures without a real database or new mock operations", async () => {
  const bridge = createCodeTestBridge(generateCodeSdk([], { mode: "personal" }).manifest, [
    {
      operation: "db.query",
      target: null,
      replies: [
        { ok: true, data: [{}] },
        { ok: true, data: [{ value: JSON.stringify({ position: 2 }) }] },
      ],
    },
  ]);
  const { kv } = await kvRuntime({ call: (operation, input) => bridge.call(operation, z.json().parse(input)) });
  expect(await kv.get<{ position: number }>("cursor")).toEqual({ position: 2 });
  expect(bridge.calls().map((call) => call.operation)).toEqual(["db.query", "db.query"]);
});
