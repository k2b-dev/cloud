import { expect, test } from "bun:test";
import type { ServiceAccount, User } from "@k2b/cloud/contracts";
import type { RequestActor, RequestAuthority } from "@k2b/cloud/server";
import { requireAdministrator, requireCaller } from "./permissions";
import { actingAccount } from "./service/activity";

const person: User = {
  id: "10000000-0000-4000-8000-000000000001",
  uid: "alice",
  provider: "local",
  profile: "user",
  // Nobody here but a person, or a program with all their rights, may use this role.
  roles: ["user", "admin"],
  givenname: "Alice",
  sn: "Example",
  displayName: "Alice Example",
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
type Facts = Pick<ServiceAccount, "kind" | "owner" | "access" | "managedBy"> & { title?: string };
const ACCOUNT = "20000000-0000-4000-8000-000000000001";
const program = (facts: Facts): RequestAuthority => {
  const serviceAccount: ServiceAccount = {
    id: ACCOUNT,
    name: "technical-name",
    status: "active",
    delegatedUserId: null,
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...facts,
  };
  const delegatedUser = facts.access === "owner" ? person : null;
  return {
    actor: { kind: "service_account", serviceAccount, delegatedUser, scopes: ["admin"], credentialId: "key" },
    accessSubject: delegatedUser ? { type: "user", userId: person.id } : { type: "service_account", serviceAccountId: ACCOUNT },
    credentialKind: "api_key",
    scopes: ["admin"],
  };
};
const signedIn = (sessionKind?: "app"): RequestAuthority => {
  // The Cloud app on a phone never brings the role of an administrator.
  const actor: RequestActor = sessionKind
    ? { kind: "user", user: { ...person, roles: ["user"] }, sessionKind }
    : { kind: "user", user: person };
  return { actor, accessSubject: { type: "user", userId: person.id }, credentialKind: "session", scopes: [] };
};

const personal = { kind: "person", userId: person.id } as const;
const resource = (type: string, id: string) => ({ kind: "resource", ref: { type, id } }) as const;
const asPerson = { type: "user", id: person.id, name: "Alice Example" };
// The technical name, never the title of a Code.
const asAccount = { type: "service_account", id: ACCOUNT, name: "technical-name" };

/** The caller, whether Files lets them in, whether the role of an administrator counts, and the name in the history. */
test.each<[string, RequestAuthority, boolean, boolean, object]>([
  ["a person in the browser", signedIn(), true, true, asPerson],
  ["the Cloud app on a phone", signedIn("app"), true, false, asPerson],
  [
    "a program with all rights of a person",
    program({ kind: "user_delegated", owner: personal, access: "owner", managedBy: null }),
    true,
    true,
    asPerson,
  ],
  ["a person's own account", program({ kind: null, owner: personal, access: "own", managedBy: null }), false, false, asAccount],
  [
    "an account of an object",
    program({ kind: "resource_bound", owner: resource("contacts.book", "book"), access: "own", managedBy: null }),
    false,
    false,
    asAccount,
  ],
  [
    "Code",
    program({
      kind: "code",
      title: "Private title",
      owner: resource("contacts.book", "book"),
      access: "own",
      managedBy: { appId: "core", for: { type: "core.code", id: "code" } },
    }),
    true,
    false,
    asAccount,
  ],
  [
    "an account of the organization",
    program({ kind: "agent", owner: { kind: "organization" }, access: "own", managedBy: null }),
    true,
    false,
    asAccount,
  ],
  [
    "the account with which an app signs in",
    program({
      kind: "resource_bound",
      owner: resource("cloud.app", "contacts"),
      access: "own",
      managedBy: { appId: "contacts", for: null },
    }),
    false,
    false,
    asAccount,
  ],
])("%s", (_name, authority, admitted, administers, named) => {
  expect({
    admitted: requireCaller(authority).ok,
    administers: requireAdministrator(authority).ok,
    named: actingAccount(authority),
  }).toEqual({ admitted, administers, named } as never);
});
