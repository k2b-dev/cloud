import { afterEach, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { app } from "../config";
import v2BasesApi from "./v2-bases";

// While the admin switch `grids.v2_preview` is off, every v2 base route answers 404 before any access check,
// as if Grids v2 did not exist.

const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("off: every v2 base route answers 404 without touching access or data", async () => {
  spies.push(spyOn(app.settings, "get").mockResolvedValue(false as never));
  const router = new Hono().route("/api/grids/v2/bases", v2BasesApi);
  const id = "0192f5a0-0000-7000-8000-000000000001";
  const calls: [string, string, unknown?][] = [
    ["GET", ""],
    ["POST", "", { name: "Werkstatt" }],
    ["GET", `/${id}`],
    ["PATCH", `/${id}`, { name: "Neu" }],
    ["DELETE", `/${id}`],
    ["GET", `/${id}/access`],
    ["POST", `/${id}/access`, { principal: { type: "authenticated" }, permission: "read" }],
    ["PATCH", `/${id}/access/${id}`, { permission: "read" }],
    ["DELETE", `/${id}/access/${id}`],
  ];
  for (const [method, path, body] of calls) {
    const response = await router.request(`/api/grids/v2/bases${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    expect(response.status, `${method} ${path}`).toBe(404);
  }
});
