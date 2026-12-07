import { afterEach, expect, spyOn, test } from "bun:test";
import type { User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { session } from "@k2b/cloud/services/session";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { app } from "../config";
import * as bases from "../v2/bases";
import * as templateCode from "../v2/templates/code";
import { AVAILABLE_TEMPLATE_IDS } from "../v2/templates/summaries";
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

const user: User = {
  id,
  uid: "invoice-manager",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Example",
  sn: "Manager",
  displayName: "Example Manager",
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
const created: bases.V2Base = {
  id,
  name: "Invoices",
  icon: "receipt",
  color: "blue",
  permission: "admin",
  schemaVersion: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  tables: [],
  groups: [],
  activity: [],
};
const signedIn = new Hono<AuthContext>().route("/bases", v2BasesApi);
const authenticate = () =>
  spies.push(
    spyOn(session, "authenticateRequest").mockResolvedValue({
      user,
      data: { userId: id, sid: "fixture", authEpoch: 0, kind: "web", expiresAt: "2026-12-07T00:00:00.000Z" },
    }),
  );

test.each(["deadline", "request"])("Code installation keeps the created base when the %s signal aborts", async (cause) => {
  authenticate();
  let now = 0;
  const caller = new AbortController();
  const deadline = new AbortController();
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const create = spyOn(bases, "createBase").mockImplementation(async () => {
    now = 30_000;
    return ok(created);
  });
  const install = spyOn(templateCode, "installTemplateCode").mockImplementation(async (_c, _id, _title, signal) => {
    expect(timeout).toHaveBeenLastCalledWith(20_000); // 60 s total - 30 s creation - ordinary 10 s response budget.
    expect(signal?.aborted).toBe(false);
    (cause === "deadline" ? deadline : caller).abort(new DOMException("Installation stopped", "AbortError"));
    expect(signal?.aborted).toBe(true);
    signal?.throwIfAborted();
    return true;
  });
  spies.push(
    timeout,
    create,
    install,
    spyOn(performance, "now").mockImplementation(() => now),
    spyOn(app.settings, "get").mockResolvedValue(true as never),
  );
  const response = await signedIn.request("/bases", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "session_token=fixture" },
    body: JSON.stringify({ name: "Invoices", template: "rechnungen" }),
    signal: caller.signal,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id });
  expect(create).toHaveBeenCalledTimes(1);
  expect(install).toHaveBeenCalledTimes(1);
});

test.each([...AVAILABLE_TEMPLATE_IDS])("%s skips Code installation without remaining request budget", async (template) => {
  authenticate();
  let now = 0;
  const create = spyOn(bases, "createBase").mockImplementation(async () => {
    now = 55_000;
    return ok(created);
  });
  const install = spyOn(templateCode, "installTemplateCode").mockResolvedValue(true);
  spies.push(
    create,
    install,
    spyOn(performance, "now").mockImplementation(() => now),
    spyOn(app.settings, "get").mockResolvedValue(true as never),
  );
  const response = await signedIn.request("/bases", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "session_token=fixture" },
    body: JSON.stringify({ name: "Invoices", template }),
  });
  expect(response.status).toBe(200);
  expect(create).toHaveBeenCalledTimes(1);
  expect(install).not.toHaveBeenCalled();
});

test("a base without a template skips Code installation even with request budget remaining", async () => {
  authenticate();
  let now = 0;
  const create = spyOn(bases, "createBase").mockImplementation(async () => {
    now = 1000;
    return ok(created);
  });
  const install = spyOn(templateCode, "installTemplateCode").mockResolvedValue(true);
  spies.push(
    create,
    install,
    spyOn(performance, "now").mockImplementation(() => now),
    spyOn(app.settings, "get").mockResolvedValue(true as never),
  );
  const response = await signedIn.request("/bases", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "session_token=fixture" },
    body: JSON.stringify({ name: "Invoices" }),
  });
  expect(response.status).toBe(200);
  expect(create).toHaveBeenCalledTimes(1);
  expect(install).not.toHaveBeenCalled();
});
