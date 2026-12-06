import { afterEach, expect, mock, spyOn, test } from "bun:test";
import * as capabilities from "@k2b/cloud/capabilities/server";
import { codeOwnerLookup, UserSchema } from "@k2b/cloud/contracts";
import { auth } from "@k2b/cloud/server";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { createCodeAuthoringRoutes } from "../api/code-authoring";
import { type CodeContext, CodeOwnerUnavailableError } from "./access";
import { resolveCodeOwner } from "./owner-lookup";
import { codeOwnerCatalogFixture } from "./owner-registration.fixture";

useUnitClients();
afterEach(() => mock.restore());
const user = UserSchema.parse({
  id: "11111111-1111-4111-8111-111111111111",
  uid: "owner",
  provider: "local",
  profile: "user",
  roles: ["user"],
  displayName: "Owner",
  givenname: "Owner",
  sn: "Fixture",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});
const context: CodeContext = {
  authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, credentialKind: "session", scopes: [] },
  locale: "en",
  signal: new AbortController().signal,
  requestId: "owner-lookup-fixture",
};
const input = { appId: "inventory", reference: "Workshop" };
const ref = { type: "inventory.item", id: "item_01" };
const item = { ref, title: "Workshop" };
const fixture = codeOwnerCatalogFixture("inventory", "item");
const app = { ...fixture, manifest: { ...fixture.manifest, code: { owners: ["item"], ownerLookup: "owner.lookup" } } };
function setup(items: readonly (typeof item)[] = [item], hasMore = false) {
  const catalog = spyOn(capabilities, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: app });
  const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema").mockResolvedValue({
    ok: true,
    data: { data: { items, hasMore } },
  });
  return { catalog, invoke };
}

test("an arbitrary application's declared lookup receives the exact original authority and returns one resource owner", async () => {
  const { catalog, invoke } = setup();
  expect(await resolveCodeOwner(input, context)).toEqual({ version: 1, owner: { kind: "resource", ref }, title: "Workshop" });
  expect(catalog).toHaveBeenCalledWith("inventory", "en", context.authority);
  expect(invoke).toHaveBeenCalledWith(
    { appId: "inventory", capabilityId: "owner.lookup", kind: "query", input: { reference: "Workshop" } },
    codeOwnerLookup.data,
    { authority: context.authority, locale: "en", signal: context.signal, requestId: context.requestId },
  );
});

test.each([
  [[item, { ref: { ...ref, id: "item_02" }, title: "Workshop" }], false],
  [[item], true],
] as const)("ambiguity and incomplete answers never establish uniqueness (%j, %j)", async (items, hasMore) => {
  setup([...items], hasMore);
  await expect(resolveCodeOwner(input, context)).rejects.toMatchObject({
    code: "BAD_INPUT",
    message: expect.stringContaining("ambiguous"),
  });
  if (items.length) await expect(resolveCodeOwner(input, context)).rejects.toThrow("item_01");
});

test("an incomplete answer without candidates reports provider unavailability", async () => {
  setup([], true);
  await expect(resolveCodeOwner(input, context)).rejects.toBeInstanceOf(CodeOwnerUnavailableError);
});

test.each(["en", "de"])("same-name Grids candidates offer exact ID commands (%s)", async (locale) => {
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  const { catalog } = setup(ids.map((id) => ({ ref: { type: "grids.v2_base", id }, title: "Werkstatt" })));
  const grids = codeOwnerCatalogFixture("grids", "v2_base");
  catalog.mockResolvedValue({
    ok: true,
    data: { ...grids, manifest: { ...grids.manifest, code: { owners: ["v2_base"], ownerLookup: "owner.lookup" } } },
  });
  await expect(resolveCodeOwner({ appId: "grids", reference: "werkstatt" }, { ...context, locale })).rejects.toMatchObject({
    code: "BAD_INPUT",
    message: expect.stringContaining(locale === "de" ? "mehrdeutig" : "ambiguous"),
  });
  for (const id of ids)
    await expect(resolveCodeOwner({ appId: "grids", reference: "werkstatt" }, { ...context, locale })).rejects.toThrow(
      `"Werkstatt" (grids.v2_base, ${id}): cld code init grids/${id}`,
    );
});

test("ID commands in ambiguity errors quote shell characters as one argument", async () => {
  const id = "O'Brien $(printf injected) `printf unsafe`";
  setup([item, { ref: { ...ref, id }, title: "Workshop" }]);
  try {
    await resolveCodeOwner(input, context);
    throw new Error("Expected ambiguity");
  } catch (error) {
    expect(error).toMatchObject({ code: "BAD_INPUT" });
    if (!(error instanceof Error)) throw error;
    const command = error.message
      .split("\n")
      .find((line) => line.includes(id))
      ?.split(": cld code init ")[1];
    expect(command).toBeDefined();
    const shell = Bun.spawnSync(["sh", "-c", `printf '%s\\n' ${command}`]);
    expect(shell.exitCode).toBe(0);
    expect(shell.stdout.toString()).toBe(`inventory/${id}\n`);
  }
});

test("no managed match returns not found without a candidate identity", async () => {
  setup([]);
  await expect(resolveCodeOwner(input, context)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test.each([
  { items: [{ ref: { ...ref, type: "foreign.item" }, title: "Private" }] },
  { items: [item, item] },
  { items: [{ ref: { ...ref, type: "inventory.other" }, title: "Other" }] },
])("foreign, undeclared and duplicate owner answers fail closed (%j)", async ({ items }) => {
  setup(items);
  await expect(resolveCodeOwner(input, context)).rejects.toBeInstanceOf(CodeOwnerUnavailableError);
});

test("old providers keep explicit owner flags and unsupported short addresses fail visibly", async () => {
  const { catalog, invoke } = setup();
  catalog.mockResolvedValue({ ok: true, data: fixture });
  await expect(resolveCodeOwner(input, context)).rejects.toThrow("--owner-type and --owner-id");
  expect(invoke).not.toHaveBeenCalled();
});

test("provider refusal and outage remain distinct", async () => {
  const { invoke } = setup();
  invoke.mockResolvedValue({ ok: false, error: { code: "FORBIDDEN", message: "Denied", status: 403 } });
  await expect(resolveCodeOwner(input, context)).rejects.toMatchObject({ code: "NOT_FOUND" });
  invoke.mockResolvedValue({ ok: false, error: { code: "APP_UNAVAILABLE", message: "Offline", status: 503 } });
  await expect(resolveCodeOwner(input, context)).rejects.toBeInstanceOf(CodeOwnerUnavailableError);
});

test("read-scoped authoring resolution is read-only and forwards the authenticated credential ceiling", async () => {
  const { invoke } = setup();
  const authority = { ...context.authority, credentialKind: "oauth" as const, scopes: ["read"] };
  spyOn(auth, "requireRole").mockReturnValue(async (_c, next) => next());
  spyOn(auth, "readOnly").mockImplementation(async (_c, next) => next());
  spyOn(auth, "getAuthority").mockReturnValue(authority);
  const response = await createCodeAuthoringRoutes().request("/ownerResolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ owner: { kind: "resource", ref } });
  expect(invoke.mock.calls[0]?.[2]?.authority).toEqual(authority);
});
