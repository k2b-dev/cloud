import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { factsOfSort } from "../../../../scripts/fixtures/service-account-facts";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { bindAppAccessRequest } from "../_internal/app-access-request";
import { bindResourceAppAccess, resourceAppAccess } from "../_internal/app-access-resources";
import { bindProcessApplicationId, clearProcessApplicationId } from "../_internal/process-identity";
import * as registry from "../_internal/registry";
import { appAccess, compileAppAccess } from "../contracts/app-access";
import type { User } from "../contracts/shared";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server/middleware/auth";
import { AppAccessUnavailableError, canUseApp, evaluateAppAccess, usableAppIds } from "./app-access";

useUnitClients();

const user: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "anna",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Anna",
  sn: "Example",
  displayName: "Anna Example",
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
const person = (overrides: Partial<Pick<User, "roles" | "profile">> = {}): RequestAuthority => ({
  actor: { kind: "user", user: { ...user, ...overrides } },
  accessSubject: { type: "user", userId: user.id },
  credentialKind: "session",
  scopes: [],
});
const service = (): RequestAuthority => ({
  actor: {
    kind: "service_account",
    delegatedUser: null,
    scopes: ["read"],
    serviceAccount: {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Test agent",
      owner: { kind: "organization" },
      access: "own",
      managedBy: null,
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  },
  accessSubject: { type: "service_account", serviceAccountId: "22222222-2222-4222-8222-222222222222" },
  credentialKind: "api_key",
  scopes: ["read"],
});
afterEach(() => setSystemTime());

describe("application entry rules", () => {
  test("fixed rules do not allocate a resource-probe deadline", async () => {
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      expect(await usableAppIds(person(), [{ id: "legacy" }, { id: "signed-in", access: appAccess.signedIn() }])).toEqual(
        new Set(["legacy", "signed-in"]),
      );
      expect(timeout).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });

  test("legacy applications retain entry behavior; declared rules require resolved identity", async () => {
    expect(await canUseApp(null, { id: "legacy" })).toBe(true);
    expect(await canUseApp(null, { id: "declared", access: appAccess.signedIn() })).toBe(false);
    expect(await canUseApp(person(), { id: "declared", access: appAccess.signedIn() })).toBe(true);
  });
  test("no guests admits roleless service accounts but excludes a delegated guest", () => {
    const app = { id: "test", access: appAccess.noGuests() };
    expect(evaluateAppAccess(service(), app)).toBe(true);
    expect(evaluateAppAccess(person({ profile: "guest", roles: ["guest"] }), app)).toBe(false);
    const delegated = service();
    if (delegated.actor.kind !== "service_account") throw new Error("fixture");
    delegated.actor = { ...delegated.actor, delegatedUser: { ...user, profile: "guest", roles: ["guest"] } };
    expect(evaluateAppAccess(delegated, app)).toBe(false);
  });
  test("fixed roles use effective roles, with no admin inference from subject IDs", () => {
    const app = { id: "ops", access: appAccess.roles(["admin"]) };
    expect(evaluateAppAccess(person(), app)).toBe(false);
    expect(evaluateAppAccess(person({ roles: ["admin"] }), app)).toBe(true);
    const phone = person();
    if (phone.actor.kind !== "user") throw new Error("fixture");
    phone.actor.sessionKind = "app";
    expect(evaluateAppAccess(phone, app)).toBe(false);
    expect(evaluateAppAccess(service(), app)).toBe(false);
  });
  test("configured grants never bypass the list for an installation administrator", () => {
    const app = { id: "invoices", access: appAccess.grants({ until: appAccess.signedIn() }) };
    const configured = { app_id: app.id, configured: true, permission: null };
    expect(evaluateAppAccess(person({ roles: ["admin"] }), app, configured)).toBe(false);
    expect(evaluateAppAccess(person(), app, { ...configured, permission: "read" })).toBe(true);
    expect(evaluateAppAccess(person(), app, { ...configured, permission: "admin" })).toBe(true);
  });
  test("unconfigured access retains exactly the predecessor and stops on first save", () => {
    const app = { id: "ops", access: appAccess.grants({ until: appAccess.roles(["admin"]) }) };
    expect(evaluateAppAccess(person(), app)).toBe(false);
    expect(evaluateAppAccess(person({ roles: ["admin"] }), app)).toBe(true);
    expect(evaluateAppAccess(person({ roles: ["admin"] }), app, { app_id: app.id, configured: true, permission: null })).toBe(false);
    expect(evaluateAppAccess(person(), { id: "new", access: appAccess.grants() })).toBe(false);
  });
  test("credential scope and expiry cap all rules; the key of another app's object enters like any other account", () => {
    setSystemTime(new Date("2026-10-22T12:00:00Z"));
    const authority = service();
    const app = { id: "invoices", access: appAccess.signedIn() };
    expect(evaluateAppAccess({ ...authority, scopes: [] }, app)).toBe(false);
    expect(evaluateAppAccess({ ...authority, scopes: ["ai:inference"] }, app)).toBe(false);
    if (authority.actor.kind !== "service_account") throw new Error("fixture");
    authority.actor.serviceAccount = { ...authority.actor.serviceAccount, ...factsOfSort("resource_bound"), appId: "files" };
    expect(evaluateAppAccess(authority, app)).toBe(true);
    expect(evaluateAppAccess(authority, { id: "ops", access: appAccess.roles(["admin"]) })).toBe(false);
    expect(evaluateAppAccess(authority, { id: "listed", access: appAccess.grants() })).toBe(false);
    authority.actor.serviceAccount.appId = "invoices";
    expect(evaluateAppAccess(authority, app)).toBe(true);
    authority.actor.credentialExpiresAt = "2026-10-22T12:00:00Z";
    expect(evaluateAppAccess(authority, app)).toBe(false);
  });
  test("a key without scopes sets no limit, an empty list opens nothing for any owner", () => {
    const thing = { type: "contacts.book", id: "book" };
    const own = { access: "own" as const, managedBy: null };
    const accounts = {
      person: {
        owner: { kind: "person" as const, userId: user.id },
        access: "owner" as const,
        managedBy: null,
      },
      agent: { owner: { kind: "organization" as const }, ...own },
      object: { appId: "contacts", owner: { kind: "resource" as const, ref: thing }, ...own },
    };
    const listed = { id: "listed", access: appAccess.grants() };
    const state = (permission: "read" | null) => ({ app_id: listed.id, configured: true, permission });
    const enters = (name: keyof typeof accounts, unscoped: boolean, admin = false) => {
      const base = service();
      if (base.actor.kind !== "service_account") throw new Error("fixture");
      const authority: RequestAuthority = {
        ...base,
        scopes: [],
        actor: {
          ...base.actor,
          scopes: [],
          ...(unscoped ? { unscoped: true as const } : {}),
          delegatedUser: name === "person" ? { ...user, roles: admin ? ["user", "admin"] : ["user"] } : null,
          serviceAccount: { ...base.actor.serviceAccount, ...accounts[name] },
        },
      };
      return {
        signedIn: evaluateAppAccess(authority, { id: "open", access: appAccess.signedIn() }),
        onList: evaluateAppAccess(authority, listed, state("read")),
        notOnList: evaluateAppAccess(authority, listed, state(null)),
        admins: evaluateAppAccess(authority, { id: "ops", access: appAccess.roles(["admin"]) }),
        ownApp: evaluateAppAccess(authority, { id: "contacts", access: appAccess.signedIn() }),
      };
    };
    const admitted = { signedIn: true, onList: true, notOnList: false, admins: false, ownApp: true };
    const refused = { signedIn: false, onList: false, notOnList: false, admins: false, ownApp: false };
    expect(enters("person", true)).toEqual(admitted);
    expect(enters("person", false)).toEqual(refused);
    expect(enters("person", true, true)).toEqual({ ...admitted, admins: true });
    expect(enters("agent", true)).toEqual(admitted);
    expect(enters("agent", false)).toEqual(refused);
    expect(enters("object", true)).toEqual(admitted);
    expect(enters("object", false)).toEqual(refused);
  });
  test("a personal key opens everything only without a limit; prefixed scopes remain bounded", () => {
    const authority = service();
    const app = { id: "invoices", access: appAccess.signedIn() };
    expect(evaluateAppAccess({ ...authority, scopes: ["invoices:read"] }, app)).toBe(true);
    expect(evaluateAppAccess({ ...authority, scopes: ["files:read"] }, app)).toBe(false);
    if (authority.actor.kind !== "service_account") throw new Error("fixture");
    authority.actor = {
      ...authority.actor,
      delegatedUser: user,
      serviceAccount: { ...authority.actor.serviceAccount, owner: { kind: "person", userId: user.id }, access: "owner", managedBy: null },
    };
    expect(evaluateAppAccess({ ...authority, scopes: [] }, app)).toBe(false);
    expect(evaluateAppAccess({ ...authority, scopes: [], actor: { ...authority.actor, scopes: [], unscoped: true } }, app)).toBe(true);
    expect(evaluateAppAccess({ ...authority, scopes: ["read", "ai:inference"] }, app)).toBe(false);
  });
  test("registry declarations contain no code and reject malformed policies", () => {
    const canManage = () => true;
    expect(compileAppAccess(appAccess.grants({ canManage, until: appAccess.noGuests() }))).toEqual({
      kind: "grants",
      until: { kind: "noGuests" },
    });
    expect(() => compileAppAccess(appAccess.roles([]))).toThrow();
    expect(() => compileAppAccess(appAccess.signedIn({ publicRoutes: ["//other.example/path"] }))).toThrow();
  });
  test("fixed decisions batch without touching a database", async () => {
    expect(
      await usableAppIds(person(), [
        { id: "legacy" },
        { id: "notes", access: appAccess.signedIn() },
        { id: "ops", access: appAccess.roles(["admin"]) },
      ]),
    ).toEqual(new Set(["legacy", "notes"]));
  });
});

describe("resource-derived app access", () => {
  test("compiles only adapter names; a missing existence query fails at startup", () => {
    const hasAnyRight = mock(async () => true);
    const declaration = appAccess.resources({ adapters: { workspace: { hasAnyRight } }, publicRoutes: ["/shared/:token"] });
    expect(compileAppAccess(declaration)).toEqual({ kind: "resources", adapters: ["workspace"], publicRoutes: ["/shared/:token"] });
    expect(() => compileAppAccess(appAccess.resources({ adapters: {} }))).toThrow();
    // A JavaScript consumer must get the same startup validation as TypeScript.
    expect(() => compileAppAccess(JSON.parse('{"kind":"resources","adapters":{"workspace":{}}}'))).toThrow("hasAnyRight");
    expect(hasAnyRight).not.toHaveBeenCalled();
  });

  test("any selected scope suffices; no identity or admin role grants access by itself", async () => {
    let right = false;
    const hasAnyRight = mock(async () => right);
    const declaration = appAccess.resources({ adapters: { workspace: { hasAnyRight }, project: { hasAnyRight: async () => false } } });
    const app = { id: "resource-unit", access: compileAppAccess(declaration) };
    const stop = bindResourceAppAccess(app.id, declaration);
    try {
      expect(await canUseApp(null, app)).toBe(false);
      expect(hasAnyRight).not.toHaveBeenCalled();
      expect(await canUseApp(person({ roles: ["admin"] }), app)).toBe(false);
      right = true;
      expect(await canUseApp(person(), app)).toBe(true);
      expect(await canUseApp(person({ profile: "guest", roles: ["guest"] }), app)).toBe(true);
      expect(await canUseApp(service(), app)).toBe(true);
      right = false;
      expect(await canUseApp(person(), app)).toBe(false);
    } finally {
      stop();
    }
  });

  test("credential ceilings are checked before the adapter; a bound account of this app selects only its resource type", async () => {
    setSystemTime(new Date("2026-10-28T12:00:00Z"));
    const workspace = mock(async () => true);
    const project = mock(async () => true);
    const declaration = appAccess.resources({ adapters: { workspace: { hasAnyRight: workspace }, project: { hasAnyRight: project } } });
    const app = { id: "resource-unit", access: compileAppAccess(declaration) };
    const stop = bindResourceAppAccess(app.id, declaration);
    const authority = service();
    if (authority.actor.kind !== "service_account") throw new Error("fixture");
    try {
      for (const scopes of [[], ["other:read"], ["ai:inference"]]) expect(await canUseApp({ ...authority, scopes }, app)).toBe(false);
      expect(workspace).not.toHaveBeenCalled();
      authority.actor.serviceAccount = {
        ...authority.actor.serviceAccount,
        ...factsOfSort("resource_bound", { object: { type: "other.project", id: "one" } }),
        appId: "other",
        resourceType: "project",
        resourceId: "one",
      };
      authority.actor.serviceAccount.appId = app.id;
      expect(await canUseApp(authority, app)).toBe(true);
      expect(workspace).not.toHaveBeenCalled();
      expect(project).toHaveBeenCalledTimes(1);
      // The account of another app's object has no type here, so what was shared with it decides, whatever its type is called.
      authority.actor.serviceAccount.appId = "other";
      expect(await canUseApp({ ...authority }, app)).toBe(true);
      expect(workspace).toHaveBeenCalledTimes(1);
      expect(project).toHaveBeenCalledTimes(1);
      authority.actor.credentialExpiresAt = "2026-10-28T12:00:00Z";
      expect(await canUseApp(authority, app)).toBe(false);
      expect(project).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  test("shares one decision only within a request; transactions and new requests read again", async () => {
    let right = true;
    const hasAnyRight = mock(async (_subject: import("../server/services/access").AccessSubject, context: { db: typeof sql }) => {
      expect(context.db).toBe(sql);
      return right;
    });
    const declaration = appAccess.resources({ adapters: { workspace: { hasAnyRight } } });
    const app = { id: "resource-unit", access: compileAppAccess(declaration) };
    const stop = bindResourceAppAccess(app.id, declaration);
    const request = new Request("http://app.test/");
    const authority = bindAppAccessRequest(person(), request);
    try {
      expect(await canUseApp(authority, app)).toBe(true);
      right = false;
      expect(await canUseApp(bindAppAccessRequest(person(), request), app)).toBe(true);
      expect(hasAnyRight).toHaveBeenCalledTimes(1);
      // A cached allow must still honor the current caller's shorter budget.
      await expect(canUseApp(authority, app, { signal: AbortSignal.abort(new Error("deadline")) })).rejects.toThrow("deadline");
      expect(hasAnyRight).toHaveBeenCalledTimes(1);
      expect(await canUseApp(authority, app, { db: sql })).toBe(false);
      expect(await canUseApp(bindAppAccessRequest(person(), new Request(request)), app)).toBe(false);
      expect(hasAnyRight).toHaveBeenCalledTimes(3);
    } finally {
      stop();
    }
  });

  test("adapter failures deny entry and discovery", async () => {
    const declaration = appAccess.resources({
      adapters: {
        workspace: {
          hasAnyRight: async () => {
            throw new Error("unavailable");
          },
        },
      },
    });
    const app = { id: "resource-unit", access: compileAppAccess(declaration) };
    const stop = bindResourceAppAccess(app.id, declaration);
    try {
      const failed: string[] = [];
      expect(await usableAppIds(person(), [app], { onUnavailable: (appId) => failed.push(appId) })).toEqual(new Set());
      expect(failed).toEqual([app.id]);
    } finally {
      stop();
    }
  });
});

test("Core refuses nobody for an app that left the registry or changed its rule before it could be asked", async () => {
  const rule = { kind: "resources" as const, adapters: ["workspace"] };
  const app = {
    id: "restarting",
    name: "Restarting",
    icon: "ti ti-box",
    description: "Fixture",
    routes: [],
    baseUrl: "http://restarting.test",
    access: rule,
  };
  const lookup = spyOn(registry, "getApp");
  const request = spyOn(globalThis, "fetch");
  bindProcessApplicationId("core");
  try {
    for (const now of [null, { ...app, access: appAccess.signedIn() }, { ...app, access: { ...rule, adapters: ["project"] } }]) {
      lookup.mockResolvedValue(now);
      await expect(canUseApp(person(), app)).rejects.toBeInstanceOf(AppAccessUnavailableError);
      const failed: string[] = [];
      expect(await usableAppIds(person(), [app], { onUnavailable: (id) => failed.push(id) })).toEqual(new Set());
      expect(failed).toEqual([app.id]);
    }
    expect(request).not.toHaveBeenCalled();
  } finally {
    clearProcessApplicationId();
    lookup.mockRestore();
    request.mockRestore();
  }
});

test("an aborted existence check releases the caller and starts no further scope", async () => {
  const controller = new AbortController();
  const second = mock(async () => true);
  let observed = false;
  const declaration = appAccess.resources({
    adapters: {
      workspace: {
        hasAnyRight: async (_subject, { signal }) =>
          new Promise<boolean>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                observed = true;
                resolve(false);
              },
              { once: true },
            );
          }),
      },
      project: { hasAnyRight: second },
    },
  });
  const app = { id: "resource-abort", access: compileAppAccess(declaration) };
  const stop = bindResourceAppAccess(app.id, declaration);
  try {
    const pending = resourceAppAccess(person(), app, { signal: controller.signal });
    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    expect(observed).toBe(true);
    expect(second).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test("code accounts cannot enter through any normal app-access rule or compatibility path", async () => {
  const authority = service();
  if (authority.actor.kind !== "service_account") throw new Error("fixture");
  Object.assign(authority.actor.serviceAccount, factsOfSort("code"));
  for (const credentialKind of ["api_key", "oauth", "invocation"] as const) {
    authority.credentialKind = credentialKind;
    authority.scopes = ["read", "write", "admin"];
    const apps = [
      { id: "legacy" },
      { id: "signed-in", access: appAccess.signedIn() },
      { id: "no-guests", access: appAccess.noGuests() },
      { id: "roles", access: appAccess.roles(["admin"]) },
      { id: "resources", access: compileAppAccess(appAccess.resources({ adapters: { fixture: { hasAnyRight: async () => true } } })) },
      { id: "grants", access: appAccess.grants({ until: appAccess.signedIn() }) },
    ];
    for (const app of apps) {
      expect(evaluateAppAccess(authority, app, { app_id: app.id, configured: true, permission: "admin" })).toBe(false);
      expect(await canUseApp(authority, app)).toBe(false);
    }
    expect(await usableAppIds(authority, apps)).toEqual(new Set());
  }
});

test("only a confirmed Code version invocation passes human entry rules", async () => {
  const authority = service();
  if (authority.actor.kind !== "service_account") throw new Error("fixture");
  Object.assign(authority.actor.serviceAccount, factsOfSort("code"));
  authority.actor.scopes = ["read", "write"];
  authority.scopes = [];
  authority.credentialKind = "invocation";
  const apps = [
    { id: "legacy" },
    { id: "roles", access: appAccess.roles(["admin"]) },
    { id: "grants", access: appAccess.grants() },
    { id: "resources", access: compileAppAccess(appAccess.resources({ adapters: { fixture: { hasAnyRight: async () => true } } })) },
  ];
  expect(await usableAppIds(authority, apps)).toEqual(new Set());
  authority.actor.delegation = {
    kind: "invocation",
    callingAppId: "core",
    credentialKind: "mandate",
    invocationId: "33333333-3333-4333-8333-333333333333",
    requestId: null,
    mandateId: "44444444-4444-4444-8444-444444444444",
    mandateRevision: 1,
    workloadType: "code.version",
    workloadId: "version-a",
  };
  expect(await usableAppIds(authority, apps)).toEqual(new Set(apps.map((app) => app.id)));
  for (const app of apps) {
    expect(evaluateAppAccess(authority, app)).toBe(true);
    expect(await canUseApp(authority, app)).toBe(true);
  }
  const resourceApp = {
    id: "resource-app",
    access: compileAppAccess(appAccess.resources({ adapters: { collection: { hasAnyRight: async () => false } } })),
  };
  authority.actor.delegation.workloadEvent = "55555555-5555-4555-8555-555555555555";
  expect(await canUseApp(authority, resourceApp)).toBe(true);
  authority.actor.delegation.workloadType = "ai.chat-task";
  expect(await usableAppIds(authority, apps)).toEqual(new Set());
  authority.actor.delegation.workloadType = "code.version";
  authority.actor.serviceAccount.status = "disabled";
  expect(await usableAppIds(authority, apps)).toEqual(new Set());
});
