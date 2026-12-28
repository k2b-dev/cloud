import { expect, test } from "bun:test";
import { buildProjectedUser } from "../services/session/user";
import { actorCredentialScopeCeiling, credentialScopeCeiling, hasCredentialScope } from "./credential-scope";
import type { RequestActor, RequestAuthority } from "./middleware/auth";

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

test("full personal API keys resolve a ceiling without changing credential facts", () => {
  const scopes: string[] = [];
  expect(credentialScopeCeiling({ credentialKind: "api_key", accountKind: "user_delegated", scopes }, "demo")).toBe("admin");
  expect(scopes).toEqual([]);
  for (const kind of ["oauth", "mandate", "session"] as const)
    expect(credentialScopeCeiling({ credentialKind: kind, accountKind: "user_delegated", scopes }, "demo")).toBe("none");
  for (const kind of ["standalone", "agent", "resource_bound", "code"] as const)
    expect(credentialScopeCeiling({ credentialKind: "api_key", accountKind: kind, scopes }, "demo")).toBe("none");
  expect(actorCredentialScopeCeiling({ ...actor, credentialId: "personal-key" }, "demo")).toBe("admin");
  expect(actor.scopes).toEqual([]);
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
        const full = source === "api_key" && scopes.length === 0;
        const unrestricted = source === "session" || source === "mandate" || full;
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
    expect(credentialScopeCeiling({ credentialKind: "api_key", accountKind: kind, scopes: null }, "demo")).toBe("admin");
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
  // Only an API key can be without scopes; every other sign-in without them opens nothing.
  for (const kind of ["oauth", "mandate", "session"] as const)
    expect(credentialScopeCeiling({ credentialKind: kind, accountKind: "standalone", scopes: null }, "demo")).toBe("none");
});
