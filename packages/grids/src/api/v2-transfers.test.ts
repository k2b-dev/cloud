import { afterEach, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { generateSpecs } from "hono-openapi";
import { app } from "../config";
import v2TransfersApi from "./v2-transfers";

const router = new Hono().route("/api/grids/v2/transfers", v2TransfersApi);
const id = "0192f5a0-0000-7000-8000-000000000001";
const calls = [
  ["GET", ""],
  ["POST", ""],
  ["GET", `/${id}`],
  ["PUT", `/${id}/chunks/0`],
  ["POST", `/${id}/finish`],
  ["POST", `/${id}/retry`],
  ["POST", `/${id}/cancel`],
  ["GET", `/${id}/download`],
] as const;
let restore: (() => void) | undefined;
afterEach(() => restore?.());

test("the preview switch hides every transfer path before authentication or data access", async () => {
  const spy = spyOn(app.settings, "get").mockResolvedValue(false as never);
  restore = () => spy.mockRestore();
  for (const [method, path] of calls)
    expect((await router.request(`/api/grids/v2/transfers${path}`, { method })).status, `${method} ${path}`).toBe(404);
});

test("all enabled transfer paths require authentication", async () => {
  const spy = spyOn(app.settings, "get").mockResolvedValue(true as never);
  restore = () => spy.mockRestore();
  for (const [method, path] of calls)
    expect((await router.request(`/api/grids/v2/transfers${path}`, { method })).status, `${method} ${path}`).toBe(401);
});

test("OpenAPI describes binary upload bodies, check details, stable errors and authentication responses", async () => {
  const spec = await generateSpecs(router);
  expect(spec.paths?.["/api/grids/v2/transfers/{transfer}/chunks/{part}"]?.put?.requestBody).toMatchObject({
    required: true,
    content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
  });
  const responses = spec.paths?.["/api/grids/v2/transfers"]?.get?.responses;
  expect(responses).toHaveProperty("401");
  expect(responses).toHaveProperty("403");
  const contract = JSON.stringify(responses);
  for (const value of [
    "tables",
    "records",
    "done",
    "total",
    "sum-mismatch",
    "record",
    "field",
    "list",
    "sum_mismatch",
    "upload_incomplete",
  ])
    expect(contract).toContain(`"${value}"`);
});
