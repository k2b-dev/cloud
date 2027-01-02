import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { type EntityListItem, UniversalSearchDataSchema, type User } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { accountsCapabilities } from "./capabilities";
import { searchAccounts } from "./search";

const user: User = {
  id: "user",
  uid: "viewer",
  provider: "local",
  profile: "user",
  roles: ["user"],
  givenname: "Test",
  sn: "User",
  displayName: "Test",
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
/** The sign-in of this person in the browser. */
const authorityOf = (person: User): RequestAuthority => ({
  actor: { kind: "user", user: person },
  accessSubject: { type: "user", userId: person.id },
  credentialKind: "session",
  scopes: [],
});
test("account projection preserves admin-only targets and the Core actor", async () => {
  const roleSets: User["roles"][] = [["user"], ["user", "admin"]];
  for (const roles of roleSets) {
    const result = await searchAccounts(
      { query: "Ada", tags: [], limit: 7 },
      { authority: authorityOf({ ...user, roles }), locale: "en" },
      async (request) => {
        expect(request.actor).toMatchObject({ userId: user.id, roles });
        expect(request.kinds).toEqual(roles.includes("admin") ? ["user", "group", "service_account"] : ["group"]);
        // Unless the search asks for them, the directory leaves out the accounts of personal keys, for an administrator too.
        expect(request.personalAccountAccess).toBeUndefined();
        // The directory itself gives these accounts only to an administrator.
        expect(request.signInAccountsOfApps).toBe(true);
        expect(request.pagination).toEqual({ page: 1, perPage: 7 });
        expect(request.search).toBe("Ada");
        return { items: [], page: 1, perPage: 7, total: 0, hasNext: false };
      },
    );
    expect(result.ok).toBe(true);
  }
});
test("guests and invalid resource scopes never query the directory", async () => {
  let calls = 0;
  const list = async () => {
    calls++;
    return { items: [], page: 1, perPage: 1, total: 0, hasNext: false };
  };
  const input = { query: "", tags: [], limit: 1 };
  expect(
    (await searchAccounts(input, { authority: authorityOf({ ...user, roles: ["guest"], profile: "guest" }), locale: "de" }, list)).ok,
  ).toBe(false);
  expect(
    (
      await searchAccounts(
        { ...input, scope: { type: "accounts.group", id: "group" } },
        { authority: authorityOf(user), locale: "en" },
        list,
      )
    ).ok,
  ).toBe(false);
  expect(calls).toBe(0);
  expect(() => compileCapabilityManifest("accounts", accountsCapabilities)).not.toThrow();
});

test("directory descriptions stay inside the shared search contract", async () => {
  const result = await searchAccounts({ query: "team", tags: [], limit: 10 }, { authority: authorityOf(user), locale: "en" }, async () => ({
    items: [
      {
        kind: "group",
        group: {
          id: "12345678-1234-4234-8234-123456789abc",
          provider: "local",
          name: "Team",
          description: "x".repeat(4000),
          gidnumber: null,
          personalOwner: null,
        },
      },
    ],
    total: 1,
    page: 1,
    perPage: 10,
    hasNext: false,
  }));
  if (!result.ok) throw new Error("Expected result");
  expect(UniversalSearchDataSchema.safeParse(result.data.data).success).toBe(true);
  expect(result.data.data[0]?.preview).toHaveLength(2000);
  expect(result.data.data[0]?.links[0]?.href).toBe("/app/accounts/groups/12345678-1234-4234-8234-123456789abc");
});

test("a call without a person says what is missing, in the language of the request, and never reads the directory", async () => {
  const never = async () => {
    throw new Error("The directory was read");
  };
  const input = { query: "", tags: [], limit: 1 };
  expect(await searchAccounts(input, { locale: "en" }, never)).toEqual({
    ok: false,
    error: {
      code: "ONLY_FOR_PEOPLE",
      status: 400,
      message: "The search in Accounts needs a person. Sign in as a person, or use an API key with all rights of a person.",
    },
  });
  expect(await searchAccounts(input, { locale: "de" }, never)).toMatchObject({
    error: { message: expect.stringContaining("Die Suche in Zugänge braucht eine Person.") },
  });
});

test("a found service account opens where it lives now: its record, or the person's own page", async () => {
  const [ofOrganization, ofObject, own] = ["sa-1", "sa-2", "sa-3"];
  const entry = (id: string): EntityListItem => ({
    kind: "service_account",
    serviceAccount: {
      id,
      name: id,
      serviceAccountOwner: id === own ? "person" : id === ofObject ? "object" : "organization",
      serviceAccountAccess: "own",
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-01T00:00:00Z",
    },
  });
  const result = await searchAccounts(
    { query: "sa", tags: [], limit: 10 },
    { authority: authorityOf({ ...user, roles: ["user", "admin"] }), locale: "en" },
    async (request) => {
      // The directory says which of the found accounts belong to this administrator.
      if (request.serviceAccountOwner) expect(request).toMatchObject({ actor: { userId: user.id }, serviceAccountOwner: "me" });
      const ids = request.serviceAccountOwner
        ? [own].filter((id) => request.serviceAccountIds?.includes(id))
        : [ofOrganization, ofObject, own];
      return { items: ids.map(entry), page: 1, perPage: 10, total: ids.length, hasNext: false };
    },
  );
  if (!result.ok) throw new Error("Expected result");
  expect(result.data.data.map(({ ref, links }) => [ref.id, links[0]?.href])).toEqual([
    [ofOrganization, "/app/accounts/users/sa-1"],
    [ofObject, "/app/accounts/users/sa-2"],
    [own, "/me/service-accounts"],
  ]);
});
