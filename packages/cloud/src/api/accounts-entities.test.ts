import { describe, expect, spyOn, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AuthContext } from "../server";
import { audit } from "../services/audit";
import { createAccountsEntitiesRoutes } from "./accounts-entities";

const USER_ID = "11111111-1111-4111-8111-111111111111";

const authenticateAs =
  (profile: "user" | "guest"): MiddlewareHandler<AuthContext> =>
  async (c, next) => {
    const user = {
      id: USER_ID,
      uid: "entity-viewer",
      provider: "local",
      profile,
      roles: [profile, "local", `local/${profile}`],
    } as AuthContext["Variables"]["user"];
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("user", user);
    c.set("credentialKind", "session");
    await next();
  };

describe("accounts entity routes", () => {
  test("passes an authenticated guest actor to the scoped entity service", async () => {
    let actor: unknown;
    let exactIds: unknown;
    const routes = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("guest"),
      listEntities: async (input) => {
        actor = input.actor;
        exactIds = { userIds: input.userIds, groupIds: input.groupIds, serviceAccountIds: input.serviceAccountIds };
        return { items: [], page: 1, perPage: 10, total: 0, hasNext: false };
      },
    });

    const response = await routes.request(
      "/entities?per_page=10&user_ids=11111111-1111-4111-8111-111111111111&group_ids=33333333-3333-4333-8333-333333333333&service_account_ids=44444444-4444-4444-8444-444444444444",
    );
    expect(response.status).toBe(200);
    expect(actor).toMatchObject({ userId: USER_ID, roles: ["guest", "local", "local/guest"] });
    expect(exactIds).toEqual({
      userIds: ["11111111-1111-4111-8111-111111111111"],
      groupIds: ["33333333-3333-4333-8333-333333333333"],
      serviceAccountIds: ["44444444-4444-4444-8444-444444444444"],
    });
  });

  test("validates and forwards the optional filters for service accounts: owner, personal accounts and status", async () => {
    const seen: unknown[] = [];
    const routes = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("user"),
      listEntities: async (input) => {
        seen.push({ personal: input.personalAccountAccess, owner: input.serviceAccountOwner, status: input.serviceAccountStatus });
        return { items: [], page: 1, perPage: 10, total: 0, hasNext: false };
      },
    });

    expect((await routes.request("/entities")).status).toBe(200);
    expect((await routes.request("/entities?service_account_status=active")).status).toBe(200);
    expect((await routes.request("/entities?personal_account_access=owner&service_account_status=disabled")).status).toBe(200);
    expect((await routes.request("/entities?service_account_owner=organization")).status).toBe(200);
    expect((await routes.request("/entities?service_account_owner=me")).status).toBe(200);
    expect(seen).toEqual([
      { personal: undefined, status: undefined },
      { personal: undefined, status: "active" },
      { personal: "owner", status: "disabled" },
      { personal: undefined, owner: "organization", status: undefined },
      { personal: undefined, owner: "me", status: undefined },
    ]);
    for (const query of [
      "personal_account_access=own",
      "service_account_owner=person",
      "service_account_status=enabled",
      "service_account_status=active,disabled",
    ]) {
      expect((await routes.request(`/entities?${query}`)).status).toBe(400);
    }
    expect(seen).toHaveLength(5);
  });

  test("asks for the accounts with which apps sign in only when the request names them", async () => {
    const seen: unknown[] = [];
    const routes = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("user"),
      listEntities: async (input) => {
        seen.push(input.signInAccountsOfApps);
        return { items: [], page: 1, perPage: 10, total: 0, hasNext: false };
      },
    });
    for (const query of ["", "?personal_account_access=owner", "?sign_in_accounts_of_apps=true"])
      expect((await routes.request(`/entities${query}`)).status).toBe(200);
    expect(seen).toEqual([false, false, true]);
    expect((await routes.request("/entities?sign_in_accounts_of_apps=yes")).status).toBe(400);
  });

  test("asks for shared agents, but beside the accounts of the organization only when the request names them", async () => {
    const seen: boolean[] = [];
    const routes = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("user"),
      listEntities: async (input) => {
        seen.push(input.agentsManagedBy !== undefined);
        return { items: [], page: 1, perPage: 10, total: 0, hasNext: false };
      },
    });
    const organization = "service_account_owner=organization";
    for (const query of ["", "shared_agents=true", "shared_agents=false", organization, `${organization}&shared_agents=true`])
      expect((await routes.request(`/entities?${query}`)).status).toBe(200);
    expect(seen).toEqual([true, true, false, false, true]);
    expect((await routes.request("/entities?shared_agents=yes")).status).toBe(400);
  });

  test("does not forward the removed personal-group export switch", async () => {
    const seen: unknown[] = [];
    const routes = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("user"),
      listEntities: async (input) => {
        seen.push(input);
        return { items: [], page: 1, perPage: 10, total: 0, hasNext: false };
      },
    });
    expect((await routes.request("/entities?kinds=group&include_personal=true")).status).toBe(200);
    expect(seen[0]).not.toHaveProperty("includePersonal");
  });

  test("rejects relation filters for guest actors before querying entities", async () => {
    let queried = false;
    const routes = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("guest"),
      listEntities: async () => {
        queried = true;
        return { items: [], page: 1, perPage: 10, total: 0, hasNext: false };
      },
    });

    const response = await routes.request("/entities?parent_group_id=33333333-3333-4333-8333-333333333333");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "FORBIDDEN",
      message: "Guest accounts cannot use entity relation filters",
    });
    expect(queried).toBe(false);
  });

  test("withholds group members, as the access editor requests them, from guest actors", async () => {
    let queried = false;
    const routes = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("guest"),
      listEntities: async () => {
        queried = true;
        return { items: [], page: 1, perPage: 20, total: 0, hasNext: false };
      },
    });

    const response = await routes.request(
      "/entities?kinds=user&member_of_group_id=33333333-3333-4333-8333-333333333333&recursive=true&page=1&per_page=20",
    );
    expect(response.status).toBe(403);
    expect(queried).toBe(false);
  });

  test("keeps anonymous callers at 401 and resource-bound service accounts at 403", async () => {
    const anonymous = createAccountsEntitiesRoutes({
      authenticate: async (c) => c.json({ code: "UNAUTHORIZED", message: "Authentication required" }, 401),
    });
    expect((await anonymous.request("/entities")).status).toBe(401);

    const serviceAccount = createAccountsEntitiesRoutes({
      authenticate: async (c, next) => {
        c.set("actor", {
          kind: "service_account",
          serviceAccount: {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Entity integration",
            kind: "resource_bound",
            status: "active",
            delegatedUserId: null,
            appId: "accounts",
            resourceType: "entities",
            resourceId: "directory",
            createdBy: null,
            createdAt: "2026-10-23T00:00:00.000Z",
          },
          delegatedUser: null,
          scopes: ["read"],
        });
        c.set("accessSubject", { type: "service_account", serviceAccountId: "22222222-2222-4222-8222-222222222222" });
        await next();
      },
    });
    // Exercise the real denial policy while keeping its durable audit out of this unit fixture.
    const record = spyOn(audit, "recordResult").mockImplementation(async (params) => params.result);
    try {
      expect((await serviceAccount.request("/entities")).status).toBe(403);
      expect(record).toHaveBeenCalledTimes(1);
      expect(record.mock.calls[0]![0].result.ok).toBe(false);
    } finally {
      record.mockRestore();
    }
  });
});

describe("Code principal lookup with a target", () => {
  const handle = "code-7k2q9m4xwt";
  const target = "&target_type=spaces.space&target_id=space-1";
  for (const [label, search, targetQuery, manages, expected] of [
    ["exact handle with Manage", handle, target, true, handle],
    ["a reader", handle, target, false, undefined],
    ["no target", handle, "", true, undefined],
    ["a name", "Code von Geheim", target, true, undefined],
    ["a prefix", "code-7k2", target, true, undefined],
    ["a different case", "CODE-7k2q9m4xwt", target, true, undefined],
  ] as const) {
    test(label, async () => {
      let admitted: string | undefined;
      const route = createAccountsEntitiesRoutes({
        authenticate: authenticateAs("user"),
        limitHandleLookup: async () => false,
        managesTarget: async (ref) => {
          expect(ref).toEqual({ type: "spaces.space", id: "space-1" });
          return manages;
        },
        listEntities: async (params) => {
          admitted = params.codeAccountHandle;
          return { items: [], page: 1, perPage: 20, total: 0, hasNext: false };
        },
      });
      expect((await route.request(`/entities?search=${encodeURIComponent(search)}${targetQuery}`)).status).toBe(200);
      expect(admitted).toBe(expected);
    });
  }
  test("core.ai.skill uses the local Manage adapter and the same handle budget", async () => {
    const calls: string[] = [];
    const route = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("user"),
      limitHandleLookup: async () => {
        calls.push("limit");
        return false;
      },
      managesTarget: async (ref) => {
        calls.push("target");
        expect(ref).toEqual({ type: "core.ai.skill", id: "AI2568" });
        return true;
      },
      listEntities: async (params) => {
        calls.push("entities");
        expect(params.codeAccountHandle).toBe(handle);
        return { items: [], page: 1, perPage: 20, total: 0, hasNext: false };
      },
    });
    expect((await route.request(`/entities?search=${handle}&target_type=core.ai.skill&target_id=AI2568`)).status).toBe(200);
    expect(calls).toEqual(["limit", "target", "entities"]);
  });
  for (const manages of [false, true]) {
    test(`the HTTP response exposes a Code title only with Manage on the supplied target (${manages})`, async () => {
      const route = createAccountsEntitiesRoutes({
        authenticate: authenticateAs("user"),
        limitHandleLookup: async () => false,
        managesTarget: async () => manages,
        listEntities: async (params) => ({
          items: params.codeAccountHandle
            ? [
                {
                  kind: "service_account",
                  serviceAccount: {
                    id: USER_ID,
                    name: "Code von Vertraulich",
                    serviceAccountOwner: "code",
                    serviceAccountAccess: "own",
                    handle,
                    status: "active",
                    appId: null,
                    resourceType: null,
                    resourceId: null,
                    createdBy: null,
                    createdAt: "2026-11-04T00:00:00Z",
                  },
                },
              ]
            : [],
          page: 1,
          perPage: 20,
          total: params.codeAccountHandle ? 1 : 0,
          hasNext: false,
        }),
      });
      const response = await route.request(`/entities?search=${handle}${target}`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body.includes("Code von Vertraulich")).toBe(manages);
      expect(body.includes(handle)).toBe(manages);
      if (!manages) return;
      const [item] = (JSON.parse(body) as { items: { serviceAccount: Record<string, unknown> }[] }).items;
      expect(item?.serviceAccount).toMatchObject({ serviceAccountOwner: "code", serviceAccountAccess: "own" });
      for (const gone of ["kind", "delegatedUserId"]) expect(item?.serviceAccount).not.toHaveProperty(gone);
    });
  }
  test("consumes the user-wide Valkey budget before target or account lookup", async () => {
    let queried = false;
    const route = createAccountsEntitiesRoutes({
      authenticate: authenticateAs("user"),
      limitHandleLookup: async (id) => {
        expect(id).toBe(USER_ID);
        return true;
      },
      managesTarget: async () => {
        queried = true;
        return true;
      },
      listEntities: async () => {
        queried = true;
        throw new Error("lookup must not run");
      },
    });
    expect((await route.request(`/entities?search=${handle}${target}`)).status).toBe(429);
    expect(queried).toBe(false);
  });
  test("rejects a partial target reference", async () => {
    const route = createAccountsEntitiesRoutes({ authenticate: authenticateAs("user") });
    expect((await route.request(`/entities?search=${handle}&target_type=spaces.space`)).status).toBe(400);
  });
});
