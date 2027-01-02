import { describe, expect, test } from "bun:test";
import { ServiceAccountSchema, UserSchema } from "@k2b/cloud/contracts";
import type { AccessSubject, RequestActor } from "@k2b/cloud/server";
import type { ServiceAccount } from "@k2b/cloud/services";
import { factsOfSort, type StoredSort } from "../../../../../../scripts/fixtures/service-account-facts";
import { actingPrincipal, auditActor, capPermission, subjectPrincipal } from "./access";
import { contextPrincipal } from "./resource-access";

const id = "12345678-1234-4234-8234-123456789012";
const person = UserSchema.parse({
  id,
  uid: "lea",
  provider: "local",
  profile: "user",
  roles: ["user"],
  givenname: "Lea",
  sn: "Example",
  displayName: "Lea Example",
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
const account = ServiceAccountSchema.parse({
  id: "12345678-1234-4234-8234-123456789013",
  name: "Account",
  owner: { kind: "organization" },
  access: "own",
  managedBy: null,
  status: "active",
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: null,
  createdAt: "2026-10-09T00:00:00Z",
});
const actor = (scopes: string[], kind: StoredSort = "agent"): RequestActor => ({
  kind: "service_account",
  serviceAccount: { ...account, ...factsOfSort(kind) },
  delegatedUser: null,
  scopes,
});

describe("conversation credential authority", () => {
  test("caps user OAuth grants for lists and live delivery", () => {
    expect(capPermission("admin", { kind: "user", user: person, oauthScopes: ["read"] })).toBe("read");
    expect(capPermission("admin", { kind: "user", user: person, oauthScopes: [] })).toBe("none");
  });

  test("caps every undelegated service account by scopes; scopes never grant access", () => {
    for (const kind of ["standalone", "agent", "resource_bound"] as const) {
      expect(capPermission("admin", actor(["read"], kind))).toBe("read");
      expect(capPermission("write", actor(["admin"], kind))).toBe("write");
      expect(capPermission("none", actor(["admin"], kind))).toBe("none");
      expect(capPermission("read", actor(["openid"], kind))).toBe("none");
    }
  });
  test("retains session grants and caps inherited delegated grants by credential scope", () => {
    const session: RequestActor = { kind: "user", user: person };
    const delegated: RequestActor = {
      kind: "service_account",
      serviceAccount: { ...account, owner: { kind: "person", userId: id }, access: "owner", managedBy: null },
      delegatedUser: person,
      scopes: ["openid", "read"],
    };
    for (const permission of ["none", "read", "write", "admin"] as const) {
      expect(capPermission(permission, session)).toBe(permission);
      expect(capPermission(permission, delegated)).toBe(permission === "none" ? "none" : "read");
    }
    expect(capPermission("admin", { ...delegated, scopes: [] })).toBe("none");
    expect(subjectPrincipal({ type: "user", userId: id, delegatedByServiceAccountId: account.id })).toEqual({ type: "user", id });
  });
});

test("every sort of caller stands in Chat, in the audit log and in the cache as before", () => {
  const mine: AccessSubject = { type: "user", userId: id, delegatedByServiceAccountId: account.id };
  const its: AccessSubject = { type: "service_account", serviceAccountId: account.id };
  const program = (
    facts: Partial<ServiceAccount>,
    delegated = false,
    scopes: { scopes: string[]; unscoped?: true } = { scopes: ["write", "read"] },
  ) => ({
    actor: {
      kind: "service_account",
      serviceAccount: { ...account, owner: { kind: "organization" }, access: "own", managedBy: null, ...facts },
      delegatedUser: delegated ? person : null,
      ...scopes,
    } satisfies RequestActor,
    accessSubject: delegated ? mine : its,
  });
  const ofPerson = { kind: "person", userId: id } as const;
  const ofObject = { kind: "resource", ref: { type: "inventory.item", id: "made-up" } } as const;
  const ofApp = { kind: "resource", ref: { type: "cloud.app", id: "inventory" } } as const;
  const inBrowser = { actor: { kind: "user", user: person } satisfies RequestActor, accessSubject: { type: "user", userId: id } as const };
  type Expected = { stored: ReturnType<typeof actingPrincipal>; audited: ReturnType<typeof auditActor>; cached: string };
  const asPerson: Expected = {
    stored: { type: "user", id },
    audited: { userId: id, uid: "lea", provider: "local", roles: ["user"] },
    cached: `user:${id}`,
  };
  const asAccount: Expected = {
    stored: { type: "service_account", id: account.id },
    audited: { uid: account.id, provider: "service_account" },
    cached: `service_account:${account.id}:scopes=read,write`,
  };
  const code = program({
    name: "code:inventory.item:made-up",
    title: "Hidden title",
    owner: ofObject,
    managedBy: { appId: "core", for: { type: "core.code", id: "made-up" } },
  });
  const underMandate = {
    kind: "invocation",
    callingAppId: "core",
    credentialKind: "mandate",
    invocationId: "12345678-1234-4234-8234-123456789014",
    mandateId: "12345678-1234-4234-8234-123456789015",
    mandateRevision: 1,
    workloadType: "code.version",
    workloadId: "made-up",
  } as const;
  const rows: [string, { actor: RequestActor; accessSubject: AccessSubject }, Expected][] = [
    ["a person in the browser", inBrowser, asPerson],
    ["the Cloud app on a phone", { ...inBrowser, actor: { ...inBrowser.actor, sessionKind: "app" } }, asPerson],
    ["a program that a person connected", { ...inBrowser, actor: { ...inBrowser.actor, oauthScopes: ["read"] } }, asPerson],
    // It acts itself, and reads what its person may read.
    [
      "a program with all rights of a person",
      program({ owner: ofPerson, access: "owner" }, true),
      { ...asAccount, cached: `user:${id}:scopes=read,write` },
    ],
    [
      "a person's own account",
      program({ owner: ofPerson }, false, { scopes: [], unscoped: true }),
      { ...asAccount, cached: `service_account:${account.id}:unscoped` },
    ],
    ["the account of an object", program({ appId: "inventory", resourceType: "item", resourceId: "made-up", owner: ofObject }), asAccount],
    ["Code", code, asAccount],
    ["Code under a mandate, without a key", { ...code, actor: { ...code.actor, credentialId: null, delegation: underMandate } }, asAccount],
    ["an account of the organization", program({}), asAccount],
    [
      "the account with which an app signs in",
      program({ appId: "inventory", resourceType: "cloud.app", resourceId: "inventory", owner: ofApp }),
      asAccount,
    ],
  ];
  for (const [who, context, expected] of rows)
    expect({ who, stored: actingPrincipal(context), audited: auditActor(context), cached: contextPrincipal(context) }).toEqual({
      who,
      ...expected,
    });
});
