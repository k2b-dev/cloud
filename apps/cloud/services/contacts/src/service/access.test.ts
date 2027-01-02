import { describe, expect, test } from "bun:test";
import type { User } from "@k2b/cloud/contracts";
import type { RequestActor } from "@k2b/cloud/server";
import type { ServiceAccount } from "@k2b/cloud/services";
import { factsOfSort, type StoredSort } from "../../../../../../scripts/fixtures/service-account-facts";
import { isContactsAdministrator, mayReadBooks } from "./access";

const userId = "11111111-1111-4111-8111-111111111111";
const serviceAccountId = "44444444-4444-4444-8444-444444444444";
const user: User = {
  id: userId,
  uid: "contacts-user",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Contacts",
  sn: "User",
  displayName: "Contacts User",
  mail: "contacts@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const admin: User = { ...user, roles: ["user", "admin"] };

const accountActor = (kind: StoredSort, delegatedUser: User | null = null): RequestActor => ({
  kind: "service_account",
  serviceAccount: {
    id: serviceAccountId,
    name: "Contacts key",
    ...factsOfSort(kind, { userId: delegatedUser?.id }),
    status: "active",
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2026-08-02T08:00:00.000Z",
  },
  delegatedUser,
  scopes: ["read"],
});

test("Contacts administration requires an administrator whose rights apply", () => {
  expect(isContactsAdministrator({ person: admin })).toBe(true);
  expect(isContactsAdministrator({ person: user })).toBe(false);
  expect(isContactsAdministrator({ person: null })).toBe(false);
});

describe("mayReadBooks", () => {
  const account = accountActor("agent");
  if (account.kind !== "service_account") throw new Error("Expected service account fixture");

  test("a person in the browser may, and every other sign-in needs a scope that reads", () => {
    expect(mayReadBooks({ kind: "user", user })).toMatchObject({ ok: true });
    for (const scope of ["read", "write", "admin"]) expect(mayReadBooks({ ...account, scopes: [scope] })).toMatchObject({ ok: true });
    for (const scopes of [[], ["openid"]])
      expect(mayReadBooks({ ...account, scopes })).toMatchObject({ ok: false, error: { code: "FORBIDDEN", message: "Access denied" } });
  });

  test("the sort of the account makes no difference", () => {
    for (const kind of ["user_delegated", "resource_bound", "standalone", "agent"] as const)
      expect(mayReadBooks(accountActor(kind, kind === "user_delegated" ? user : null))).toMatchObject({ ok: true });
  });
});
