import { afterEach, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { generateSpecs } from "hono-openapi";
import { app } from "../config";
import v2TrashApi from "./v2-trash";

const router = new Hono().route("/api/grids/v2/trash", v2TrashApi);
const id = "0192f5a0-0000-7000-8000-000000000001";
const calls = [
  ["GET", "/bases"],
  ["GET", `/bases/${id}`],
  ["POST", `/bases/${id}/restore`],
  ["DELETE", `/bases/${id}`],
  ["GET", `/bases/${id}/tables/entries/records`],
  ["GET", `/bases/${id}/tables/entries/records/1`],
  ["POST", `/bases/${id}/tables/entries/records/1/restore`],
  ["DELETE", `/bases/${id}/tables/entries/records/1`],
] as const;
let restore: (() => void) | undefined;
afterEach(() => restore?.());

for (const enabled of [false, true])
  test(`trash routes ${enabled ? "require authentication" : "remain hidden before authentication"}`, async () => {
    const setting = spyOn(app.settings, "get").mockResolvedValue(enabled as never);
    restore = () => setting.mockRestore();
    for (const [method, path] of calls)
      expect((await router.request(`/api/grids/v2/trash${path}`, { method })).status).toBe(enabled ? 401 : 404);
  });

test("OpenAPI exposes every trash operation, pagination, fences and fail-closed purge", async () => {
  const spec = await generateSpecs(router);
  expect(Object.keys(spec.paths ?? {})).toHaveLength(6);
  for (const operations of Object.values(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(operations)) {
      if (!["get", "post", "delete"].includes(method) || !operation || typeof operation !== "object" || !("responses" in operation))
        continue;
      for (const status of ["401", "403", "404", "409", "503"]) expect(operation.responses).toHaveProperty(status);
    }
  }
  expect(spec.paths?.["/api/grids/v2/trash/bases/{id}/restore"]?.post?.requestBody).toBeDefined();
  expect(spec.paths?.["/api/grids/v2/trash/bases/{id}/tables/{table}/records"]?.get?.parameters).toBeDefined();
});
