import { expect, mock, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import type { MiddlewareHandler } from "hono";
import type { AuthContext } from "../server";
import { buildProjectedUser } from "../services/session/user";
import { createAdminGroupRoutes } from "./admin-groups";

// The deeds on Core's groups pass the person and the entry to the one service, which decides who may do what.
const actorId = "33333333-3333-4333-8333-333333333333";
const group = "22222222-2222-4222-8222-222222222222";
const entry = "44444444-4444-4444-8444-444444444444";

const pass: MiddlewareHandler<AuthContext> = async (c, next) => {
  const user = buildProjectedUser({ id: actorId, provider: "local", profile: "user", effective_admin: true });
  c.set("actor", { kind: "user", user });
  c.set("user", user);
  return next();
};

const routes = () => {
  const service = {
    create: mock(async () => ok({ id: group, name: "einkauf", description: null, provider: "local" as const, gidNumber: null })),
    update: mock(async () => ok(undefined)),
    remove: mock(async () => ok(undefined)),
    member: { add: mock(async () => ok(undefined)), remove: mock(async () => ok(undefined)) },
    manager: { add: mock(async () => ok(undefined)), remove: mock(async () => ok(undefined)) },
  };
  const app = createAdminGroupRoutes({ group: service } as never, pass);
  const send = (method: string, path: string, body?: object) =>
    app.request(path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { service, send };
};
const as = { actor: expect.objectContaining({ userId: actorId }) };

test("a new group passes typed display text to the permission-aware service, and only Core's source", async () => {
  const { service, send } = routes();
  expect((await send("POST", "/", { name: "  Einkauf und Lager ", description: "Lieferanten" })).status).toBe(201);
  expect(service.create).toHaveBeenCalledWith({
    ...as,
    provider: "local",
    name: "Einkauf und Lager",
    description: "Lieferanten",
  });
  for (const name of ["Büro Leitung", "büro IT-OPS", "Öffentliche Räume"]) {
    expect((await send("POST", "/", { name })).status).toBe(201);
    expect(service.create).toHaveBeenLastCalledWith({ ...as, provider: "local", name, description: undefined });
  }
  expect((await send("POST", "/", { name: "  " })).status).toBe(400);
  for (const invalid of ["\0", "\t", "\u200b", "\u202e"]) {
    expect((await send("POST", "/", { name: `Büro${invalid} Leitung` })).status).toBe(400);
  }
  expect((await send("POST", "/", { name: " Bu\u0308ro  Leitung " })).status).toBe(201);
  expect(service.create).toHaveBeenLastCalledWith({ ...as, provider: "local", name: "Büro Leitung", description: undefined });
});

test("members and managers are named by their kind and id, on the group of the address", async () => {
  const { service, send } = routes();
  expect((await send("POST", `/${group}/members`, { type: "service_account", id: entry })).status).toBe(200);
  expect(service.member.add).toHaveBeenCalledWith({ ...as, id: group, provider: "local", serviceAccountId: entry });
  expect((await send("DELETE", `/${group}/members/user/${entry}`)).status).toBe(200);
  expect(service.member.remove).toHaveBeenCalledWith({ ...as, id: group, provider: "local", userId: entry });
  expect((await send("POST", `/${group}/managers`, { type: "group", id: entry })).status).toBe(200);
  expect(service.manager.add).toHaveBeenCalledWith({ ...as, id: group, provider: "local", groupId: entry });
  expect((await send("DELETE", `/${group}/managers/agent/${entry}`)).status).toBe(400);
});

test("what a group is for changes and empties; it is deleted by its id", async () => {
  const { service, send } = routes();
  expect((await send("PATCH", `/${group}`, { description: "" })).status).toBe(200);
  expect(service.update).toHaveBeenCalledWith({ ...as, id: group, provider: "local", description: "" });
  expect((await send("DELETE", `/${group}`)).status).toBe(200);
  expect(service.remove).toHaveBeenCalledWith({ ...as, id: group, provider: "local" });
});
