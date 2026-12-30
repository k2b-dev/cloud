import { expect, test } from "bun:test";
import { buildProjectedUser } from "../services/session/user";
import { actorCredentialScopeCeiling, credentialScopeCeiling, hasCredentialScope } from "./credential-scope";
import type { RequestActor, RequestAuthority, SignInLimit } from "./middleware/auth";

const user = buildProjectedUser({ id: "11111111-1111-4111-8111-111111111111", uid: "scope", provider: "local", profile: "user" });
const actor: RequestActor = {
  kind: "service_account",
  serviceAccount: {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Scope fixture",
    kind: "user_delegated",
    status: "active",
    delegatedUserId: user.id,
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: user.id,
    createdAt: "2026-01-01T00:00:00Z",
  },
  delegatedUser: user,
  scopes: [],
};

test("an empty list of scopes opens nothing, for the key of a person as for every other credential", () => {
  for (const kind of ["api_key", "oauth", "mandate", "session"] as const)
    expect(credentialScopeCeiling({ credentialKind: kind, scopes: [] }, "demo")).toBe("none");
  for (const kind of ["user_delegated", "standalone", "agent", "resource_bound", "code"] as const) {
    const key: RequestActor = { ...actor, serviceAccount: { ...actor.serviceAccount, kind }, credentialId: "key" };
    expect(actorCredentialScopeCeiling(key, "demo")).toBe("none");
  }
});

test("direct and forwarded credentials apply the same operation scope admission", () => {
  for (const source of ["api_key", "oauth", "session", "mandate"] as const) {
    for (const forwarded of [false, true]) {
      if (!forwarded && source === "mandate") continue;
      for (const scopes of [
        [],
        ["read"],
        ["write"],
        ["admin"],
        ["demo:read"],
        ["demo:write"],
        ["demo:admin"],
        ["demo:*"],
        ["other:read"],
        ["other:write"],
      ]) {
        const authority: RequestAuthority = {
          actor: { ...actor, delegation: { kind: "invocation", callingAppId: "core", credentialKind: source, invocationId: "scope" } },
          accessSubject: { type: "user", userId: user.id },
          credentialKind: forwarded || source === "mandate" ? "invocation" : source,
          scopes,
        };
        const unrestricted = source === "session" || source === "mandate";
        const scopedWrite = source === "api_key" && scopes.some((scope) => ["demo:write", "demo:admin", "demo:*"].includes(scope));
        const scopedRead =
          source === "api_key" && scopes.some((scope) => ["demo:read", "demo:write", "demo:admin", "demo:*"].includes(scope));
        expect(hasCredentialScope(authority, "demo", "write", "admin")).toBe(
          unrestricted || scopedWrite || scopes.includes("write") || scopes.includes("admin"),
        );
        expect(hasCredentialScope(authority, "demo", "read", "admin")).toBe(
          unrestricted ||
            scopedRead ||
            (source === "api_key" && scopes.includes("write")) ||
            scopes.includes("read") ||
            scopes.includes("admin"),
        );
      }
    }
  }
});

test("a key without scopes has no limit of its own; code that compares names still refuses it", () => {
  for (const kind of ["user_delegated", "standalone", "agent", "resource_bound"] as const) {
    expect(credentialScopeCeiling({ credentialKind: "api_key", scopes: null }, "demo")).toBe("admin");
    const serviceAccount = { ...actor.serviceAccount, kind };
    const unscoped: RequestActor = { ...actor, serviceAccount, delegatedUser: null, credentialId: "new-key", unscoped: true };
    const authority: RequestAuthority = {
      actor: unscoped,
      accessSubject: { type: "service_account", serviceAccountId: serviceAccount.id },
      credentialKind: "api_key",
      scopes: [],
    };
    expect(unscoped.scopes).toEqual([]);
    expect(actorCredentialScopeCeiling(unscoped, "demo")).toBe("admin");
    expect(hasCredentialScope(authority, "demo", "write", "admin")).toBe(true);
    // A limit that stands beside the fact wins.
    expect(hasCredentialScope({ ...authority, scopes: ["read"] }, "demo", "write", "admin")).toBe(false);
    expect(hasCredentialScope({ ...authority, actor: { ...unscoped, scopes: ["read"] }, scopes: ["read"] }, "demo", "write", "admin")).toBe(
      false,
    );
  }
  // Every other sign-in without scopes opens nothing.
  for (const kind of ["oauth", "session"] as const)
    expect(credentialScopeCeiling({ credentialKind: kind, scopes: null }, "demo")).toBe("none");
});

/** What an order may do that came from a sign-in with this limit, for a person and for an account of the person. */
const underMandate = (signInLimit?: SignInLimit): RequestAuthority[] => {
  const delegation = { kind: "invocation", callingAppId: "core", credentialKind: "mandate", invocationId: "limit" } as const;
  const beside = { delegation: { ...delegation, ...(signInLimit ? { signInLimit } : {}) } };
  const rest = { accessSubject: { type: "user", userId: user.id }, credentialKind: "invocation", scopes: [] } as const;
  return [
    { ...rest, scopes: [], actor: { kind: "user", user, ...beside } },
    { ...rest, scopes: [], actor: { ...actor, scopes: ["read", "write"], ...beside } },
  ];
};

test("the limit of the sign-in under a mandate counts exactly like this sign-in itself", () => {
  for (const kind of ["api_key", "oauth"] as const)
    for (const scopes of [[], ["read"], ["write"], ["admin"], ["read", "write"], ["demo:read"], ["demo:write"], ["other:write"]]) {
      const signIn: RequestAuthority = {
        actor: { ...actor, scopes },
        accessSubject: { type: "user", userId: user.id },
        credentialKind: kind,
        scopes,
      };
      for (const authority of underMandate({ kind, scopes }))
        for (const level of ["read", "write", "admin"] as const)
          expect(hasCredentialScope(authority, "demo", level, "admin"), `${kind} ${scopes} ${level}`).toBe(
            hasCredentialScope(signIn, "demo", level, "admin"),
          );
    }
});

test("of the limit and the own scopes of a call the narrower one is the ceiling, and no limit changes nothing", () => {
  const ceilings = (limit?: SignInLimit) => underMandate(limit).map((authority) => actorCredentialScopeCeiling(authority, "demo"));
  expect(ceilings()).toEqual(["admin", "write"]);
  expect(ceilings({ kind: "api_key", scopes: ["admin"] })).toEqual(["admin", "write"]);
  expect(ceilings({ kind: "api_key", scopes: ["write"] })).toEqual(["write", "write"]);
  for (const kind of ["api_key", "oauth"] as const) {
    expect(ceilings({ kind, scopes: ["read"] })).toEqual(["read", "read"]);
    expect(ceilings({ kind, scopes: [] })).toEqual(["none", "none"]);
  }
  expect(ceilings({ kind: "api_key", scopes: ["demo:read"] })).toEqual(["read", "read"]);
  expect(ceilings({ kind: "api_key", scopes: ["other:admin"] })).toEqual(["none", "none"]);
});

test("under a mandate only an account with all rights of its person has no limit of its own", () => {
  const under = (credentialKind: "mandate" | "oauth", unscoped?: true): Extract<RequestActor, { kind: "service_account" }> => ({
    ...actor,
    ...(unscoped ? { unscoped } : {}),
    delegation: { kind: "invocation", callingAppId: "core", credentialKind, invocationId: "scope" },
  });
  const ofPerson = under("mandate", true);
  expect(actorCredentialScopeCeiling(ofPerson, "demo")).toBe("admin");
  expect(ofPerson.scopes).toEqual([]);
  // The mandate of any other account, and an OAuth sign-in with an empty list.
  for (const other of [under("mandate"), under("oauth"), under("oauth", true)]) {
    expect(actorCredentialScopeCeiling(other, "demo")).toBe("none");
  }
});
