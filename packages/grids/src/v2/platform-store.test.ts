import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { connectRsql } from "@k2b/cloud/services/rsql";
import * as placement from "@k2b/cloud/services/rsql-namespace";
import * as settings from "@k2b/cloud/services/settings/store";
import { GridsDbError } from "../engine/store";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";

let owner: ReturnType<typeof spyOn>;
let namespace: ReturnType<typeof spyOn>;
let values: ReturnType<typeof spyOn>;
let server: ReturnType<typeof Bun.serve>;
let reply = () => new Response(null, { status: 204 });
const paths: string[] = [];

beforeAll(() => {
  owner = spyOn(placement, "rsqlApplicationId").mockReturnValue("grids-purge-test");
  namespace = spyOn(placement, "resolveRsqlNamespace").mockImplementation(async (_app, objectId) => objectId);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      paths.push(new URL(request.url).pathname);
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
});

afterAll(async () => {
  owner?.mockRestore();
  namespace?.mockRestore();
  values?.mockRestore();
  await server?.stop(true);
});

test("removal accepts only an explicit absent namespace and keeps other failures retryable", async () => {
  const host = new PlatformHost(async () => 1048576);
  const handle = connectRsql(GRIDS_RSQL_BUDGETS);
  const database = await handle.database("base");
  const bound = spyOn(handle, "database");
  try {
    for (const [error, status] of [
      ["namespace_not_found", 404],
      ["namespace_not_found", 500],
      ["not_found", 404],
      ["table_not_found", 404],
      ["database_busy", 503],
    ] as const) {
      bound.mockResolvedValue({
        ...database,
        remove: async () => ({ ok: false, status, headers: new Headers(), error: { error, message: "Storage response" } }),
      });
      const removal = host.remove("base", { backup: false });
      if (error === "namespace_not_found" && status === 404) await expect(removal).resolves.toBeUndefined();
      else await expect(removal).rejects.toMatchObject({ code: "unavailable" });
    }
  } finally {
    bound.mockRestore();
  }
});

test("erasure completion distinguishes absent targets, protection refusals and retryable failures", async () => {
  const host = new PlatformHost(async () => 1048576);
  for (const [upstream, status, code] of [
    ["namespace_not_found", 404, "not_found"],
    ["not_found", 404, "unavailable"],
    ["fts_purge_disabled", 409, "fts_purge_disabled"],
    ["fts_residue", 409, "fts_residue"],
    ["database_busy", 503, "unavailable"],
    ["sql_timeout", 408, "unavailable"],
  ] as const) {
    reply = () =>
      Response.json(
        { error: upstream, message: upstream === "not_found" ? "Endpoint not found" : "storage completion refused" },
        { status },
      );
    try {
      await host.finishErasure("base", AbortSignal.timeout(5000));
      throw new Error(`expected refusal for ${upstream}`);
    } catch (error) {
      expect(error).toBeInstanceOf(GridsDbError);
      expect(error).toMatchObject({ code });
    }
    expect(paths.at(-1)).toBe("/v1/base/purge");
  }
  reply = () => new Response(null, { status: 204 });
  expect(await host.finishErasure("base", AbortSignal.timeout(5000))).toBeUndefined();
});

test("copy absence requires the authoritative namespace-not-found code", async () => {
  const host = new PlatformHost(async () => 1_048_576);
  reply = () => Response.json({ error: "namespace_not_found", message: "Namespace not found" }, { status: 404 });
  expect(await host.absent("missing-copy", AbortSignal.timeout(5000))).toBe(true);
  expect(paths.at(-1)).toBe("/v1/missing-copy/overview");
  for (const [status, code] of [
    [404, "not_found"],
    [503, "database_busy"],
  ] as const) {
    reply = () => Response.json({ error: code, message: "Storage unavailable" }, { status });
    await expect(host.absent("missing-copy", AbortSignal.timeout(5000))).rejects.toMatchObject({ code: "unavailable" });
  }
});

test("removal, base purge and restore cleanup refuse endpoint-level 404s", async () => {
  const host = new PlatformHost(async () => 1_048_576);
  reply = () =>
    paths.at(-1) === "/v1/base%3Ag1.current/query"
      ? Response.json({ data: [] })
      : Response.json({ error: "not_found", message: "Endpoint not found" }, { status: 404 });
  const objects = spyOn(connectRsql(GRIDS_RSQL_BUDGETS), "objects").mockResolvedValue([]);
  try {
    await expect(host.remove("base", { backup: false })).rejects.toMatchObject({ code: "unavailable" });
    await expect(host.purgePage("base", AbortSignal.timeout(5000))).rejects.toMatchObject({ code: "unavailable" });
    const removable = await host.removable("base", { generation: 1, object: "base:g1.current" });
    await expect(removable("base:g1.orphan")).rejects.toMatchObject({ code: "unavailable" });
  } finally {
    objects.mockRestore();
  }
});

test("retained quota maps an abort between inventory pages to a retryable storage refusal", async () => {
  const controller = new AbortController();
  const host = new PlatformHost(
    async () => 1_048_576,
    controller.signal,
    async () => 2_097_152,
  );
  let pages = 0;
  const objects = spyOn(connectRsql(GRIDS_RSQL_BUDGETS), "objects").mockImplementation(async () => {
    pages++;
    if (pages === 1) return Array.from({ length: 20 }, (_, i) => `base:copy-${i}`);
    controller.abort(new DOMException("Quota scan deadline", "TimeoutError"));
    return ["base:copy-20"];
  });
  reply = () => Response.json(paths.at(-1)?.endsWith("/query") ? { data: [{ installed: 0 }] } : { storage: { used_bytes: 4096 } });
  try {
    await expect(host.checkCopyQuota("base", "base")).rejects.toMatchObject({ code: "unavailable" });
    expect(pages).toBe(2);
  } finally {
    objects.mockRestore();
  }
});
