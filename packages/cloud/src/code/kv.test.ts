import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { z } from "zod";
import { CODE_KV_LIMITS, CodeDatabaseRequestSchema } from "./database-contract";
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
  const runtime = await kvRuntime({
    call: async (operation, input) => {
      calls.push(operation);
      const request = CodeDatabaseRequestSchema.parse({ ...input, operation });
      if (request.operation === "db.batch") throw new Error("Unexpected batch");
      const statement = database.query(request.sql);
      const params = request.params.map((value) => (typeof value === "boolean" ? Number(value) : value));
      return request.operation === "db.query" ? statement.all(...params) : { changes: statement.run(...params).changes };
    },
  });
  return { ...runtime, database, calls };
}

test("kv lazily shares db, distinguishes missing from null, overwrites and deletes", async () => {
  const { kv, db, database, calls } = await fixture();
  expect(calls).toEqual([]);
  expect(database.query("SELECT name FROM sqlite_master").all()).toEqual([]);
  expect(await kv.get("missing")).toBeUndefined();
  await kv.set("state", { cursor: "a", ids: [1, null, true] });
  expect(await kv.get<{ cursor: string; ids: (number | boolean | null)[] }>("state")).toEqual({ cursor: "a", ids: [1, null, true] });
  expect(await db.query("SELECT key FROM __code_kv")).toEqual([{ key: "state" }]);
  await kv.set("state", null);
  expect(await kv.get("state")).toBeNull();
  await kv.delete("state");
  await kv.delete("state");
  expect(await kv.get("state")).toBeUndefined();
  expect(calls.filter((call) => call === "db.exec")).toHaveLength(5);
  await db.exec("INSERT INTO __code_kv VALUES (?, ?)", ["broken", "not json"]);
  await expect(kv.get("broken")).rejects.toMatchObject({ name: "CodeError", code: "code_kv_value" });
});

test("kv binds hostile keys and lists literal case-sensitive prefixes in key order", async () => {
  const { kv } = await fixture();
  for (const key of ["a%_z", "a%_a", "ABC", "abc", "x'); DROP TABLE __code_kv; --", "nul\0suffix"]) await kv.set(key, key);
  expect(await kv.list("a%_")).toEqual(["a%_a", "a%_z"]);
  expect(await kv.list("a", { limit: 2 })).toEqual(["a%_a", "a%_z"]);
  expect(await kv.list("A")).toEqual(["ABC"]);
  expect(await kv.list("nul\0")).toEqual(["nul\0suffix"]);
  expect(await kv.get<string>("x'); DROP TABLE __code_kv; --")).toBe("x'); DROP TABLE __code_kv; --");
  expect(await kv.list()).toHaveLength(6);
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
  for (const limit of [0, -1, 1.5, NaN, CODE_KV_LIMITS.listLimit + 1])
    await expect(kv.list("", { limit })).rejects.toMatchObject({ code: "code_kv_limit" });
  for (const options of [null, false, []])
    await expect(Reflect.apply(kv.list, kv, ["", options])).rejects.toMatchObject({ code: "code_kv_limit" });
  await expect(kv.list("a".repeat(CODE_KV_LIMITS.keyLength + 1))).rejects.toMatchObject({ code: "code_kv_key" });
  expect(calls).toEqual([]);
  const key = "a".repeat(CODE_KV_LIMITS.keyLength);
  const value = "a".repeat(CODE_KV_LIMITS.valueBytes - 2);
  await kv.set(key, value);
  expect(await kv.get<string>(key)).toBe(value);
  for (let n = 0; n < CODE_KV_LIMITS.listLimit + 1; n++) await kv.set(`item/${String(n).padStart(3, "0")}`, n);
  expect(await kv.list("item/")).toHaveLength(CODE_KV_LIMITS.listLimit);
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
  await expect(kv.get("state")).rejects.toMatchObject({ name: "CodeError", code: "code_db_full", status: 413 });
  fail = false;
  await Promise.all([kv.get("one"), kv.get("two")]);
  expect(calls).toEqual(["db.exec", "db.exec", "db.query", "db.query"]);
});

test("kv uses ordinary SQL fixtures without a real database or new mock operations", async () => {
  const bridge = createCodeTestBridge(generateCodeSdk([], { mode: "personal" }).manifest, [
    { operation: "db.exec", target: null, replies: [{ ok: true, data: { changes: 0 } }] },
    {
      operation: "db.query",
      target: null,
      input: { sql: "SELECT value FROM __code_kv WHERE key = ?", params: ["cursor"] },
      replies: [{ ok: true, data: [{ value: JSON.stringify({ position: 2 }) }] }],
    },
  ]);
  const { kv } = await kvRuntime({ call: (operation, input) => bridge.call(operation, z.json().parse(input)) });
  expect(await kv.get<{ position: number }>("cursor")).toEqual({ position: 2 });
  expect(bridge.calls().map((call) => call.operation)).toEqual(["db.exec", "db.query"]);
});
