import { expect, test } from "bun:test";
import { factsOfSort, type StoredSort } from "../../../../scripts/fixtures/service-account-facts";
import type { User } from "../contracts/shared";
import type { PermissionLevel } from "../server/services/access";
import type { ServiceAccount } from "../services/service-accounts";
import {
  type AiResourceContext,
  AiResourceCredentialError,
  aiPermissions,
  aiProjectPermissionCap,
  aiResourceEntry,
  aiResourcePermissionCap,
  capAiResourcePermission,
  requireAiResourceCreation,
} from "./projects-authorization";

const machine = (kind: StoredSort, scopes: string[], facts: Partial<ServiceAccount> = {}): AiResourceContext => ({
  actor: {
    kind: "service_account",
    delegatedUser: null,
    scopes,
    serviceAccount: {
      id: "machine",
      name: "Test machine",
      ...factsOfSort(kind),
      status: "active",
      appId: kind === "resource_bound" ? "assistant" : null,
      resourceType: kind === "resource_bound" ? "project" : null,
      resourceId: kind === "resource_bound" ? "project" : null,
      createdBy: null,
      createdAt: new Date(0).toISOString(),
      ...facts,
    },
  },
  accessSubject: { type: "service_account", serviceAccountId: "machine" },
});
const own = { owner: { kind: "person", userId: "anna" }, access: "own", managedBy: null } as const;
const ofObject = { owner: { kind: "resource", ref: { type: "demo.item", id: "1" } }, access: "own", managedBy: null } as const;

for (const kind of ["standalone", "agent", "code"] as const) {
  test(`${kind} scopes only lower grants and do not create access`, () => {
    const permissions: PermissionLevel[] = ["none", "read", "write", "admin"];
    for (const [index, permission] of permissions.entries()) {
      const subject = machine(kind, permission === "none" ? ["openid"] : ["openid", permission]);
      expect(aiResourcePermissionCap(subject)).toBe(permission);
      expect(aiProjectPermissionCap(subject)).toBe(permission);
      for (const [grantIndex, grant] of permissions.entries()) {
        expect(capAiResourcePermission(grant, subject)).toBe(permissions[Math.min(index, grantIndex)]!);
      }
      if (kind === "code" || permission === "none" || permission === "read") {
        expect(() => requireAiResourceCreation(subject)).toThrow(AiResourceCredentialError);
      } else {
        expect(() => requireAiResourceCreation(subject)).not.toThrow();
      }
    }
  });
}

for (const [name, kind, facts] of [
  ["the account of an object", "resource_bound", {}],
  ["the account of an object with its facts", "resource_bound", ofObject],
  ["an account of a person with rights of its own", "user_delegated", own],
] as const) {
  test(`${name} uses a Skill up to its sign-in, never manages or creates one, and reaches no Project`, () => {
    for (const [scope, cap] of [
      ["openid", "none"],
      ["read", "read"],
      ["write", "write"],
      ["admin", "write"],
    ] as const) {
      const subject = machine(kind, [scope], facts);
      expect(aiResourcePermissionCap(subject)).toBe(cap);
      expect(aiProjectPermissionCap(subject)).toBe("none");
      expect(() => requireAiResourceCreation(subject)).toThrow(AiResourceCredentialError);
    }
  });
}

test("the Code of an app uses shared Skills and Projects, although it belongs to the app", () => {
  const ofApp = { owner: { kind: "resource", ref: { type: "cloud.app", id: "demo" } }, access: "own" } as const;
  const code = machine("code", ["write"], { ...ofApp, managedBy: { appId: "core", for: { type: "core.code", id: "code-1" } } });
  expect(aiResourcePermissionCap(code)).toBe("write");
  expect(aiProjectPermissionCap(code)).toBe("write");
});

test("bare machine subjects and a key without its person fail closed", () => {
  const bare = { type: "service_account" as const, serviceAccountId: "machine" };
  expect(Reflect.apply(aiResourcePermissionCap, undefined, [bare])).toBe("none");
  expect(() => Reflect.apply(requireAiResourceCreation, undefined, [bare])).toThrow(AiResourceCredentialError);
  // The account of a person without this person, as no sign-in gives it.
  for (const subject of [machine("user_delegated", ["admin"]), null]) {
    expect(aiResourcePermissionCap(subject)).toBe("none");
    expect(aiProjectPermissionCap(subject)).toBe("none");
    expect(capAiResourcePermission("admin", subject)).toBe("none");
    if (subject) expect(() => requireAiResourceCreation(subject)).toThrow(AiResourceCredentialError);
  }
});

test("a credential cannot authorize another account's grants", () => {
  const subject = machine("code", ["read", "write"]);
  if (!("actor" in subject)) throw new Error("Missing fixture actor");
  expect(aiResourcePermissionCap({ ...subject, accessSubject: { type: "service_account", serviceAccountId: "other-machine" } })).toBe(
    "none",
  );
  expect(aiResourcePermissionCap({ ...subject, accessSubject: { type: "user", userId: "owner" } })).toBe("none");
});

test("delegated-user credentials can lower the user grant", () => {
  const user: User = {
    id: "owner",
    uid: "owner",
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: "Test",
    sn: "Owner",
    displayName: "Test owner",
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
  const subject = machine("user_delegated", ["read"], { owner: { kind: "person", userId: user.id } });
  if (!("actor" in subject) || subject.actor.kind !== "service_account") throw new Error("Missing fixture credential");
  const accessSubject = { type: "user" as const, userId: user.id };
  const contexts: AiResourceContext[] = [
    { actor: { kind: "user", user }, accessSubject },
    {
      actor: { ...subject.actor, delegatedUser: user },
      accessSubject,
    },
  ];
  for (const context of contexts) {
    expect(capAiResourcePermission("admin", context)).toBe(context.actor.kind === "user" ? "admin" : "read");
    expect(capAiResourcePermission("none", context)).toBe("none");
    if (context.actor.kind === "user") expect(() => requireAiResourceCreation(context)).not.toThrow();
    else expect(() => requireAiResourceCreation(context)).toThrow(AiResourceCredentialError);
  }
});

test("an entry freezes its identity and copied subjects do not inherit decisions", () => {
  const original = machine("standalone", ["read"]);
  const entry = aiResourceEntry(original);
  if (original.actor.kind !== "service_account" || entry.actor.kind !== "service_account") throw new Error("Missing machine");
  original.actor.scopes.push("admin");
  expect(aiResourcePermissionCap(entry)).toBe("read");
  expect(Object.isFrozen(entry.actor.scopes)).toBe(true);
  expect(Object.isFrozen(entry.accessSubject)).toBe(true);
  expect(aiPermissions(entry)).toBe(aiPermissions(entry));
  const changed = { ...entry, ...machine("agent", ["write"]) };
  expect(aiPermissions(changed)).not.toBe(aiPermissions(entry));
});
