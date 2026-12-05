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

const id = "0192f5a0-0000-7000-8000-000000000001";
const router = new Hono().route("/api/grids/v2/bases", v2BasesApi);
const request = (method: string, path: string, body?: unknown) =>
  router.request(`/api/grids/v2/bases${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });

test("off: every v2 base route answers 404 without touching access or data", async () => {
  spies.push(spyOn(app.settings, "get").mockResolvedValue(false as never));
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
    ["GET", `/${id}/retention/holds`],
    ["POST", `/${id}/retention/holds`, {}],
    ["DELETE", `/${id}/retention/holds/${id}`, {}],
    ["GET", `/${id}/retention/records`],
    ["POST", `/${id}/retention/destroy`, {}],
    ["POST", `/${id}/tables`, { version: 1, name: "Kunden" }],
    ["GET", `/${id}/tables/kunden`],
    ["PATCH", `/${id}/tables/kunden`, { version: 1, name: "Kundschaft" }],
    ["DELETE", `/${id}/tables/kunden?version=1`],
    ["POST", `/${id}/tables/kunden/fields/preview`, { version: 1, fields: [] }],
    ["PUT", `/${id}/tables/kunden/fields`, { version: 1, fields: [] }],
    ["PUT", `/${id}/groups`, { version: 1, groups: [] }],
    ["POST", `/${id}/restore`, { version: 2, before: 2 }],
    ["POST", `/${id}/tables/kunden/records/query`, {}],
    ["GET", `/${id}/tables/kunden/records/titles?search=a`],
    ["GET", `/${id}/tables/kunden/records/1`],
    ["PATCH", `/${id}/tables/kunden/records/1`, { revision: 0, values: {} }],
  ];
  for (const [method, path, body] of calls) expect((await request(method, path, body)).status, `${method} ${path}`).toBe(404);
});

test("on: the table routes exist and ask for a sign-in first", async () => {
  spies.push(spyOn(app.settings, "get").mockResolvedValue(true as never));
  const calls: [string, string, unknown?][] = [
    ["GET", `/${id}/retention/holds`],
    ["POST", `/${id}/retention/holds`, {}],
    ["DELETE", `/${id}/retention/holds/${id}`, {}],
    ["GET", `/${id}/retention/records`],
    ["POST", `/${id}/retention/destroy`, {}],
    ["POST", `/${id}/tables`, { version: 1, name: "Kunden" }],
    ["GET", `/${id}/tables/kunden`],
    ["PATCH", `/${id}/tables/kunden`, { version: 1, name: "Kundschaft" }],
    ["DELETE", `/${id}/tables/kunden?version=1`],
    ["POST", `/${id}/tables/kunden/fields/preview`, { version: 1, fields: [] }],
    ["PUT", `/${id}/tables/kunden/fields`, { version: 1, fields: [] }],
    ["POST", `/${id}/tables/kunden/records/query`, {}],
    ["GET", `/${id}/tables/kunden/records/titles?search=a`],
    ["POST", `/${id}/tables/kunden/records`, { values: {} }],
    ["GET", `/${id}/tables/kunden/records/1`],
    ["PATCH", `/${id}/tables/kunden/records/1`, { revision: 0, values: {} }],
    ["DELETE", `/${id}/tables/kunden/records/1?revision=0`],
  ];
  for (const [method, path, body] of calls) expect((await request(method, path, body)).status, `${method} ${path}`).toBe(401);
});
