import { expect, test } from "bun:test";
import { createRsqlClient } from "@k2b/rsql";
import { RsqlHost } from "./rsql-store";

test("namespace reservations and checkpoint contention remain retryable across Grids operations", async () => {
  for (const [status, error, message] of [
    [409, "conflict", "namespace name is busy; retry shortly"],
    [503, "database_busy", "namespace database is busy"],
    [409, "conflict", "namespace was recreated during import; retry the upload"],
    [408, "sql_timeout", "statement exceeded the namespace query_timeout"],
  ] as const) {
    let importing = false;
    const client = createRsqlClient({
      url: "http://rsql.test",
      token: "fixture-token",
      fetch: Object.assign(
        async (input: RequestInfo | URL) =>
          importing && new URL(String(input)).pathname === "/v1/namespaces"
            ? Response.json({ name: "test_base" })
            : Response.json({ error, message }, { status }),
        { preconnect: () => {} },
      ),
    });
    const host = new RsqlHost(client, "test");
    const base = host.open("base");
    for (const operation of [
      () => host.create("base"),
      () => base.duplicate("backup"),
      () => host.remove("base"),
      () => base.query("SELECT 1"),
      () => base.transaction([{ sql: "SELECT 1", mode: "query" }]),
      () => base.exportFile(),
    ])
      await expect(operation()).rejects.toMatchObject({ code: "unavailable" });
    importing = true;
    await expect(host.importFile("base", new Uint8Array())).rejects.toMatchObject({ code: "unavailable" });
  }
});

test("ordinary conflicts remain SQL failures", async () => {
  const client = createRsqlClient({
    url: "http://rsql.test",
    token: "fixture-token",
    fetch: Object.assign(
      async () => Response.json({ error: "conflict", message: "UNIQUE constraint failed: records.id" }, { status: 409 }),
      {
        preconnect: () => {},
      },
    ),
  });
  await expect(new RsqlHost(client, "test").open("base").query("SELECT 1")).rejects.toMatchObject({ code: "unique" });
});
