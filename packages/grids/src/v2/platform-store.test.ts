import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import * as placement from "@k2b/cloud/services/rsql-namespace";
import * as settings from "@k2b/cloud/services/settings/store";
import { GridsDbError } from "../engine/store";
import { PlatformHost } from "./platform-store";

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
