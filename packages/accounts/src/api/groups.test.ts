import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import type { User } from "@k2b/cloud/contracts";
import { accountsAppService } from "@k2b/cloud/services";
import { session } from "@k2b/cloud/services/session";
import groups from "./groups";

const id = "11111111-1111-4111-8111-111111111111";
const group = { id, provider: "local" as const, name: "research-team", description: null, gidnumber: 200000, personalOwner: null };
const user: User = {
  id,
  uid: "admin",
  provider: "local",
  profile: "user",
  roles: ["admin"],
  givenname: "Test",
  sn: "Admin",
  displayName: "Test Admin",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const token = spyOn(session, "getToken").mockReturnValue("test-session");
const authenticate = spyOn(session, "authenticateRequest");
const create = spyOn(accountsAppService.group, "create");
const get = spyOn(accountsAppService.group, "get");
const prepare = spyOn(accountsAppService.group, "makePosix");
const addMember = spyOn(accountsAppService.group.member, "add");
const removeMember = spyOn(accountsAppService.group.member, "remove");
const addManager = spyOn(accountsAppService.group.manager, "add");
const relations = spyOn(accountsAppService.group, "relations");
afterEach(() => {
  relations.mockReset();
  authenticate.mockReset();
  create.mockReset();
  get.mockReset();
  prepare.mockReset();
  addMember.mockReset();
  removeMember.mockReset();
  addManager.mockReset();
});
afterAll(() => {
  relations.mockRestore();
  token.mockRestore();
  authenticate.mockRestore();
  create.mockRestore();
  get.mockRestore();
  prepare.mockRestore();
  addMember.mockRestore();
  removeMember.mockRestore();
  addManager.mockRestore();
});
const login = (roles: User["roles"]) =>
  authenticate.mockResolvedValue({
    user: { ...user, roles },
    data: { userId: id, sid: "test-session", authEpoch: 0, kind: "web", expiresAt: "2099-01-01T00:00:00Z" },
  });
const post = (name = "Research Team") =>
  groups.request("/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "local", name, posix: true }),
  });

test("POSIX creation and conversion require an authenticated administrator", async () => {
  authenticate.mockResolvedValue(null);
  expect((await post()).status).toBe(401);
  expect((await groups.request(`/${id}/posix`, { method: "PUT" })).status).toBe(401);
  login(["user", "group-manager"]);
  expect((await post()).status).toBe(403);
  expect((await groups.request(`/${id}/posix`, { method: "PUT" })).status).toBe(403);
  expect(create).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
});

test("local POSIX creation forwards the typed name, actor and option once", async () => {
  login(["admin"]);
  create.mockResolvedValue({ ok: true, data: group });
  const response = await post();
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(group);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]![0]).toMatchObject({ provider: "local", name: "Research Team", posix: true, actor: { userId: id } });
});

test("Accounts creation keeps normalized display text and rejects control and format characters", async () => {
  login(["admin"]);
  create.mockResolvedValue({ ok: true, data: { ...group, label: "Büro Leitung" } });
  expect((await post(" Bu\u0308ro\u00a0  Leitung ")).status).toBe(201);
  expect(create.mock.calls[0]![0]).toMatchObject({ name: "Büro Leitung", provider: "local" });
  for (const invalid of ["\0", "\t", "\u200b", "\u202e"]) {
    expect((await post(`Büro${invalid}Leitung`)).status).toBe(400);
  }
  expect(create).toHaveBeenCalledTimes(1);
});

test("the same conversion route forwards the canonical provider and preserves POSIX errors", async () => {
  login(["admin"]);
  for (const provider of ["local", "ipa"] as const) {
    get.mockResolvedValue({ ...group, provider, gidnumber: null });
    prepare.mockResolvedValue({ ok: true, data: { gidnumber: 200000 } });
    const converted = await groups.request(`/${id}/posix`, { method: "PUT" });
    expect(converted.status).toBe(200);
    expect(await converted.json()).toMatchObject({ gidNumber: 200000 });
    expect(prepare.mock.calls.at(-1)![0]).toMatchObject({ id, provider, actor: { userId: id } });
  }
  prepare.mockResolvedValue({ ok: false, error: { code: "setup_disabled", message: "setup_disabled", status: 409 } });
  const response = await groups.request(`/${id}/posix`, { method: "PUT" });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "setup_disabled" });
});

test.each([
  { code: "invalid_name", message: "Choose a group name containing an ASCII letter, digit or hyphen.", status: 400 as const },
  { code: "group_conflict", message: "A local group with the same normalized name already exists.", status: 409 as const },
])("POSIX creation returns $code with its own status", async (error) => {
  login(["admin"]);
  create.mockResolvedValue({ ok: false, error });
  const response = await post();
  expect(response.status).toBe(error.status);
  expect(await response.json()).toMatchObject({ code: error.code });
});

test("full group managers add and remove named machine recipients, without opening manager assignment", async () => {
  login(["user", "group-manager"]);
  get.mockResolvedValue(group);
  addMember.mockResolvedValue({ ok: true, data: undefined });
  removeMember.mockResolvedValue({ ok: true, data: undefined });
  const recipient = "22222222-2222-4222-8222-222222222222";
  for (const method of ["POST", "DELETE"]) {
    const response = await groups.request(`/${id}/members`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "service_account", id: recipient }),
    });
    expect(response.status).toBe(200);
    expect((method === "POST" ? addMember : removeMember).mock.calls.at(-1)?.[0]).toMatchObject({
      actor: { userId: id },
      id,
      serviceAccountId: recipient,
    });
  }
  expect(
    (
      await groups.request(`/${id}/managers`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "service_account", id: recipient }),
      })
    ).status,
  ).toBe(403);
  expect(addManager).not.toHaveBeenCalled();
  login(["admin"]);
  addManager.mockResolvedValue({ ok: true, data: undefined });
  const granted = await groups.request(`/${id}/managers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "service_account", id: recipient }),
  });
  expect(granted.status).toBe(200);
  expect(addManager.mock.calls[0]?.[0]).toMatchObject({ id, serviceAccountId: recipient, actor: { userId: id } });
});

test("group relations are for administrators and pass focus, depth, managers, and columns to the one service", async () => {
  login(["user", "group-manager"]);
  expect((await groups.request("/relations")).status).toBe(403);
  expect(relations).not.toHaveBeenCalled();
  login(["admin"]);
  relations.mockResolvedValue({ ok: false, error: { code: "NOT_FOUND", message: "Group not found", status: 404 } });
  const response = await groups.request(`/relations?focus=${id}&depth=3&managers=true&expand=d1,u2`);
  expect(response.status).toBe(404);
  expect(relations.mock.calls[0]?.[0]).toMatchObject({
    focus: id,
    depth: 3,
    managers: true,
    view: "graph",
    expand: ["d1", "u2"],
    actor: { userId: id },
  });
  expect((await groups.request("/relations?depth=5")).status).toBe(400);
  expect((await groups.request("/relations?expand=x9")).status).toBe(400);
  expect(relations).toHaveBeenCalledTimes(1);
});
