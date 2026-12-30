import { describe, expect, test } from "bun:test";
import type { ServiceAccountKind } from "@k2b/cloud/contracts";
import type { MailRequestContext } from "./auth";
import { capByCredentialScopes, durableCredentialSnapshot } from "./auth";
import { commandStillAuthorized, type StoredCommandAuthorization } from "./command-authorization";

const serviceContext = (credential: { credentialId?: string | null; credentialExpiresAt?: string | null }): MailRequestContext => ({
  actor: {
    kind: "service_account",
    serviceAccount: {
      id: "9c537a43-930d-4557-aef4-00f45fb9a00f",
      kind: "resource_bound",
      status: "active",
      appId: "mail",
      resourceType: "mailbox",
      resourceId: "7d37d97c-fe73-49ab-954a-ce155e17610b",
    } as never,
    delegatedUser: null,
    scopes: ["mail:write"],
    ...credential,
  },
  accessSubject: {
    type: "service_account",
    serviceAccountId: "9c537a43-930d-4557-aef4-00f45fb9a00f",
  },
});

describe("durable Mail credential snapshots", () => {
  test("accepts an API credential with a stable database id", () => {
    expect(
      durableCredentialSnapshot(serviceContext({ credentialId: "446650b9-972e-4859-93f0-84d39c4efb88", credentialExpiresAt: null })),
    ).toEqual({
      scopes: ["mail:write"],
      credentialId: "446650b9-972e-4859-93f0-84d39c4efb88",
      credentialExpiresAt: null,
    });
    expect(
      durableCredentialSnapshot(
        serviceContext({
          credentialId: "446650b9-972e-4859-93f0-84d39c4efb88",
          credentialExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      ),
    ).toBeNull();
  });

  test("accepts only an unexpired OAuth credential without a database id", () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    expect(durableCredentialSnapshot(serviceContext({ credentialId: null, credentialExpiresAt: future }))).toEqual({
      scopes: ["mail:write"],
      credentialId: null,
      credentialExpiresAt: future,
    });
    expect(
      durableCredentialSnapshot(serviceContext({ credentialId: null, credentialExpiresAt: new Date(Date.now() - 60_000).toISOString() })),
    ).toBeNull();
  });

  test("work of an account beside the session of its person lasts as long as this sign-in, not only during the short call", () => {
    const call = new Date(Date.now() + 30_000).toISOString();
    const signIn = new Date(Date.now() + 3_600_000).toISOString();
    const context = serviceContext({ credentialId: null, credentialExpiresAt: call });
    const passedOn = (credentialKind: "session" | "oauth"): MailRequestContext => ({
      ...context,
      actor: {
        ...context.actor,
        delegation: { kind: "invocation", callingAppId: "core", credentialKind, invocationId: "call", credentialExpiresAt: signIn },
      },
    });
    expect(durableCredentialSnapshot(passedOn("session"))?.credentialExpiresAt).toBe(signIn);
    expect(durableCredentialSnapshot(passedOn("oauth"))?.credentialExpiresAt).toBe(call);
  });

  test("stores the level only for a mandate that its policy limits; an empty list of any other caller stays empty", () => {
    const credentialExpiresAt = new Date(Date.now() + 60_000).toISOString();
    const scopesOf = (credential: { credentialId?: string; credentialKind?: "mandate" | "oauth"; unscoped?: true }) => {
      const { credentialId = null, credentialKind, unscoped } = credential;
      const context = serviceContext({ credentialId, credentialExpiresAt });
      if (context.actor.kind !== "service_account") throw new Error("Not a service account");
      const actor = {
        ...context.actor,
        scopes: [],
        ...(unscoped ? { unscoped } : {}),
        ...(credentialKind
          ? { delegation: { kind: "invocation" as const, callingAppId: "core", credentialKind, invocationId: "one" } }
          : {}),
      };
      return durableCredentialSnapshot({ ...context, actor })?.scopes;
    };
    expect(scopesOf({ credentialKind: "mandate", unscoped: true })).toEqual(["admin"]);
    expect(scopesOf({ credentialKind: "mandate" })).toEqual([]);
    expect(scopesOf({ credentialKind: "oauth" })).toEqual([]);
    expect(scopesOf({})).toEqual([]);
    expect(scopesOf({ credentialId: "446650b9-972e-4859-93f0-84d39c4efb88", unscoped: true })).toEqual([]);
  });

  test("rejects legacy service work without credential provenance", () => {
    expect(durableCredentialSnapshot(serviceContext({ credentialId: null, credentialExpiresAt: null }))).toBeNull();
  });

  test("fails a persisted legacy service command closed before database authorization", async () => {
    const command: StoredCommandAuthorization = {
      id: "3a0f4f0e-55c2-4d40-9a51-7a8f1c5f0b11",
      kind: "set_flags",
      target: {},
      mailbox_id: "7d37d97c-fe73-49ab-954a-ce155e17610b",
      actor_kind: "service_account",
      actor_id: "9c537a43-930d-4557-aef4-00f45fb9a00f",
      initiator_actor_kind: "service_account",
      initiator_actor_id: "9c537a43-930d-4557-aef4-00f45fb9a00f",
      access_subject_kind: "service_account",
      access_subject_id: "9c537a43-930d-4557-aef4-00f45fb9a00f",
      credential_scopes: ["mail:write"],
      credential_id: null,
      credential_expires_at: null,
    };
    expect(await commandStillAuthorized(command, "write")).toBe(false);
  });
});

describe("Mail credential scope cap", () => {
  const withAccount = (kind: ServiceAccountKind, scopes: string[]): MailRequestContext => {
    const context = serviceContext({ credentialId: null, credentialExpiresAt: null });
    if (context.actor.kind !== "service_account") throw new Error("Expected a service-account context");
    return { ...context, actor: { ...context.actor, serviceAccount: { ...context.actor.serviceAccount, kind }, scopes } };
  };

  test("caps inherited grants and every service account's own grants by its scopes", () => {
    for (const kind of ["standalone", "agent", "resource_bound", "user_delegated"] satisfies ServiceAccountKind[]) {
      expect(capByCredentialScopes(withAccount(kind, ["read"]), "write")).toBe("read");
      expect(capByCredentialScopes(withAccount(kind, ["read", "write"]), "write")).toBe("write");
      expect(capByCredentialScopes(withAccount(kind, ["admin"]), "write")).toBe("write");
      expect(capByCredentialScopes(withAccount(kind, ["openid"]), "admin")).toBe("none");
    }
  });

  test("lets a personal API key act with its user's grant", () => {
    const context = withAccount("user_delegated", []);
    if (context.actor.kind !== "service_account") throw new Error("Expected a service-account context");
    const key = { ...context.actor, credentialId: "personal-key" };
    expect(capByCredentialScopes({ ...context, actor: { ...key, unscoped: true } }, "admin")).toBe("admin");
    // An empty list allows nothing.
    expect(capByCredentialScopes({ ...context, actor: key }, "admin")).toBe("none");
  });
});
