import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { CodeBridgeRefusal } from "@k2b/cloud/api";
import { CODE_DATABASE_LIMITS } from "@k2b/cloud/code";
import { connectRsql, type RsqlConnection } from "@k2b/cloud/services/rsql";
import * as placement from "@k2b/cloud/services/rsql-namespace";
import * as settings from "@k2b/cloud/services/settings/store";
import { CODE_RSQL_BUDGETS, codeRsqlResult, createCodeDatabaseClient } from "./database-client";

let owner: ReturnType<typeof spyOn>;
let namespace: ReturnType<typeof spyOn>;
let values: ReturnType<typeof spyOn<typeof settings, "bulkRead">>;
let connection: RsqlConnection;

let server: ReturnType<typeof Bun.serve>;
let reply = () => Response.json({ data: [{ value: "bound" }] });
const requests: Array<{ path: string; body: unknown; authorization: string | null }> = [];
beforeAll(async () => {
  owner = spyOn(placement, "rsqlApplicationId").mockReturnValue("core");
  namespace = spyOn(placement, "resolveRsqlNamespace").mockImplementation(async (_app, objectId) => objectId);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push({
        path: new URL(request.url).pathname,
        body: request.method === "GET" ? null : await request.json(),
        authorization: request.headers.get("authorization"),
      });
      return reply();
    },
  });
  values = spyOn(settings, "bulkRead").mockResolvedValue(
    new Map<string, unknown>([
      ["rsql.url", server.url.toString()],
      ["rsql.api_token", "fixture-rsql-token"],
      ["rsql.allowed_targets", ["127.0.0.1"]],
    ]),
  );
  connection = await connectRsql(CODE_RSQL_BUDGETS).snapshot();
});
afterAll(async () => {
  owner?.mockRestore();
  namespace?.mockRestore();
  values?.mockRestore();
  await server?.stop(true);
});
const client = (signal?: AbortSignal) => createCodeDatabaseClient(connection, signal);

test("real RSQL client sends SQL parameters unchanged over the allowlisted host transport", async () => {
  reply = () => Response.json({ data: [{ value: "bound" }] });
  const injection = "x'); DROP TABLE notes; --";
  expect(await client().execute("code_c_first", { operation: "db.query", sql: "SELECT ? AS value", params: [injection] })).toEqual([
    { value: "bound" },
  ]);
  expect(requests.at(-1)).toEqual({
    path: "/v1/code_c_first/query",
    body: { sql: "SELECT ? AS value", params: [injection] },
    authorization: "Bearer fixture-rsql-token",
  });
});

test("upstream quota, timeout and missing RSQL are stable payload-free Code errors", async () => {
  for (const [upstream, status, code] of [
    ["quota_exceeded", 413, "code_db_full"],
    ["sql_timeout", 408, "code_db_timeout"],
    ["sql_limit_exceeded", 413, "code_db_limit"],
    ["unauthorized", 401, "code_db_unavailable"],
    ["database_busy", 503, "code_db_unavailable"],
  ] as const) {
    reply = () => Response.json({ error: upstream, message: "private upstream detail" }, { status });
    await expect(client().execute("code_c_first", { operation: "db.query", sql: "SELECT 1", params: [] })).rejects.toMatchObject({ code });
  }
  expect(() =>
    codeRsqlResult({ ok: false, status: 500, headers: new Headers(), error: { error: "internal", message: "private upstream detail" } }),
  ).toThrow(CodeBridgeRefusal);
});

test("a reserved namespace is retryable rather than a SQL error", async () => {
  reply = () => Response.json({ error: "conflict", message: "namespace name is busy; retry shortly" }, { status: 409 });
  await expect(client().execute("code_c_first", { operation: "db.query", sql: "SELECT 1", params: [] })).rejects.toMatchObject({
    code: "code_db_unavailable",
    errorStatus: 503,
  });
  reply = () => Response.json({ error: "conflict", message: "UNIQUE constraint failed: notes.id" }, { status: 409 });
  await expect(
    client().execute("code_c_first", { operation: "db.exec", sql: "INSERT INTO notes VALUES (1)", params: [] }),
  ).rejects.toMatchObject({
    code: "code_db_sql",
  });
});

test("only an existing namespace makes provisioning idempotent", async () => {
  const database = await connection.database("code_c_first");
  const result = {
    ok: false,
    status: 409,
    headers: new Headers(),
    error: { error: "conflict", message: "namespace already exists" },
  } as const;
  const bound = spyOn(connection, "database").mockResolvedValue({ ...database, create: async () => result });
  try {
    await client().create("code_c_first", 104857600, 15000);
    bound.mockResolvedValue({
      ...database,
      create: async () => ({ ...result, error: { error: "conflict", message: "namespace name is busy; retry shortly" } }),
    });
    await expect(client().create("code_c_first", 104857600, 15000)).rejects.toMatchObject({
      code: "code_db_unavailable",
      errorStatus: 503,
    });
    bound.mockResolvedValue({
      ...database,
      create: async () => ({ ...result, error: { error: "conflict", message: "another conflict" } }),
    });
    await expect(client().create("code_c_first", 104857600, 15000)).rejects.toMatchObject({ code: "code_db_sql" });
  } finally {
    bound.mockRestore();
  }
});

test("the response stream is bounded before the client parses JSON", async () => {
  reply = () => new Response("x".repeat(CODE_DATABASE_LIMITS.resultBytes + 1));
  await expect(client().execute("code_c_first", { operation: "db.query", sql: "SELECT 1", params: [] })).rejects.toMatchObject({
    code: "code_db_limit",
  });
});

test("a cancelled run cannot contact RSQL", async () => {
  const before = requests.length;
  await expect(
    client(AbortSignal.abort()).execute("code_c_first", { operation: "db.query", sql: "SELECT 1", params: [] }),
  ).rejects.toMatchObject({ code: "code_db_unavailable" });
  expect(requests).toHaveLength(before);
});

test("an invalid upstream response exposes no payload in the stable error", async () => {
  reply = () => Response.json({ data: "private upstream detail" });
  await expect(client().execute("code_c_first", { operation: "db.query", sql: "SELECT 1", params: [] })).rejects.toMatchObject({
    code: "code_db_unavailable",
    message: "code_db_unavailable",
  });
});

test("a run deadline is a timeout rather than missing RSQL configuration", async () => {
  const signal = AbortSignal.abort(new DOMException("Run deadline", "TimeoutError"));
  await expect(client(signal).execute("code_c_first", { operation: "db.query", sql: "SELECT 1", params: [] })).rejects.toMatchObject({
    code: "code_db_timeout",
    message: "code_db_timeout",
  });
});

test("SQLite export streams beyond the bridge JSON limit with a separate byte budget", async () => {
  const bytes = CODE_DATABASE_LIMITS.resultBytes + 4096;
  let pulled = 0;
  reply = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      }),
      { headers: { "content-length": String(bytes), "content-type": "application/vnd.sqlite3" } },
    );
  const response = await client().export("code_c_first", bytes);
  expect(response.headers.get("content-type")).toBe("application/vnd.sqlite3");
  expect((await response.arrayBuffer()).byteLength).toBe(bytes);
  expect(requests.at(-1)?.path).toBe("/v1/namespaces/code_c_first/export");
  expect(pulled).toBe(1);
});

test("export error responses retain the ordinary JSON byte limit", async () => {
  reply = () => new Response("x".repeat(CODE_DATABASE_LIMITS.resultBytes + 1), { status: 500 });
  await expect(client().export("code_c_first", 1073741824)).rejects.toMatchObject({ code: "code_db_limit" });
});

test("an oversized SQLite export retains the existing export-specific error", async () => {
  reply = () => new Response(new Uint8Array(2), { headers: { "content-length": "2" } });
  await expect(client().export("code_c_first", 1)).rejects.toThrow("code_db_export_limit");
});

test("a table called export still uses the ordinary JSON response limit", async () => {
  reply = () => new Response("x".repeat(CODE_DATABASE_LIMITS.resultBytes + 1));
  const database = await connection.database("code_c_first");
  await expect(database.tables.get("export")).rejects.toMatchObject({ code: "rsql_limit" });
});

test("one cancelled request does not poison another request on the same connection", async () => {
  reply = () => Response.json({ data: [{ value: "bound" }] });
  await expect(
    client(AbortSignal.abort()).execute("code_c_first", { operation: "db.query", sql: "SELECT 1", params: [] }),
  ).rejects.toMatchObject({ code: "code_db_unavailable" });
  expect(await client().execute("code_c_first", { operation: "db.query", sql: "SELECT 1", params: [] })).toEqual([{ value: "bound" }]);
  expect(Object.keys(connection)).toEqual(["serverUrl", "database"]);
});

test("an RSQL URL path prefix preserves the export stream contract", async () => {
  const bytes = CODE_DATABASE_LIMITS.resultBytes + 1;
  values.mockResolvedValueOnce(
    new Map<string, unknown>([
      ["rsql.url", new URL("/rsql", server.url).toString()],
      ["rsql.api_token", "fixture-rsql-token"],
      ["rsql.allowed_targets", ["127.0.0.1"]],
    ]),
  );
  reply = () => new Response(new Uint8Array(bytes));
  const prefixed = await connectRsql(CODE_RSQL_BUDGETS).snapshot();
  const response = await createCodeDatabaseClient(prefixed).export("code_c_first", bytes);
  expect((await response.arrayBuffer()).byteLength).toBe(bytes);
  expect(requests.at(-1)?.path).toBe("/rsql/v1/namespaces/code_c_first/export");
});
