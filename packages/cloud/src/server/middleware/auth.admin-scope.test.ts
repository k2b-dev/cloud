import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { oauthTokens } from "../../services/oauth-tokens";
import { session } from "../../services/session";
import { buildProjectedUser } from "../../services/session/user";
import { type AuthContext, auth } from "./auth";

const user = buildProjectedUser({
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  provider: "local",
  profile: "user",
  effective_admin: true,
});
const methods = ["POST", "PUT", "PATCH", "DELETE", "PROPFIND"];
const readingMethods = ["GET", "HEAD", "OPTIONS"];
beforeEach(() => setSystemTime(new Date("2026-01-02T03:04:05Z")));
afterEach(() => setSystemTime());

test("admin role policies cap OAuth reads and mutations before newly registered handlers", async () => {
  const verify = spyOn(oauthTokens, "verifyAccessToken");
  try {
    for (const roles of [["admin"], ["admin", "group-manager"], ["authenticated", "admin"], ["*", "admin"]] as const) {
      const app = new Hono<AuthContext>().use(auth.requireRole(...roles)).all("/*", (c) => c.text("handler"));
      const everybody = roles.some((role) => role === "authenticated" || role === "*");
      for (const scopes of [[], ["openid", "read"], ["write"], ["admin"]]) {
        verify.mockResolvedValue({ kind: "user", user, scopes, payload: {} });
        for (const method of methods) {
          const response = await app.request("/new-route", { method, headers: { authorization: "Bearer fixture" } });
          const allowed = scopes.includes("write") || scopes.includes("admin");
          expect(response.status).toBe(allowed ? 200 : 403);
          if (!allowed) expect(await response.json()).toEqual({ code: "FORBIDDEN", message: "OAuth scope write or admin is required" });
        }
        for (const method of readingMethods) {
          const response = await app.request("/new-route", { method, headers: { authorization: "Bearer fixture" } });
          const allowed = everybody || scopes.includes("read") || scopes.includes("admin");
          expect(response.status).toBe(allowed ? 200 : 403);
          if (!allowed && method === "GET")
            expect(await response.json()).toEqual({ code: "FORBIDDEN", message: "OAuth scope read or admin is required" });
        }
      }
    }
  } finally {
    verify.mockRestore();
  }
});

test("every path of administration needs read or admin, whatever role its route names", async () => {
  const verify = spyOn(oauthTokens, "verifyAccessToken");
  const person = { ...user, roles: user.roles.filter((role) => role !== "admin") };
  const app = new Hono<AuthContext>().use(auth.requireRole("user")).get("/*", (c) => c.text("handler"));
  const status = async (path: string, scopes: string[]) => {
    verify.mockResolvedValue({ kind: "user", user: person, scopes, payload: {} });
    return (await app.request(path, { headers: { authorization: "Bearer fixture" } })).status;
  };
  try {
    for (const path of ["/admin", "/admin/groups", "/api/admin/core/groups", "/api/demo/admin", "/api/demo/admin/rows"]) {
      expect(await status(path, ["openid"])).toBe(403);
      expect(await status(path, ["write"])).toBe(403);
      expect(await status(path, ["read"])).toBe(200);
      expect(await status(path, ["admin"])).toBe(200);
    }
    for (const path of ["/", "/administrators", "/api/demo", "/api/demo/items/admin", "/app/demo/admin"]) {
      expect(await status(path, ["openid"])).toBe(200);
    }
  } finally {
    verify.mockRestore();
  }
});

test("a page of administration answers a missing scope through its own rejection", async () => {
  const verify = spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({ kind: "user", user, scopes: ["openid"], payload: {} });
  try {
    const app = new Hono<AuthContext>()
      .use(auth.requireRole("admin", { onReject: (c, reason) => c.text(reason, 418) }))
      .get("/", (c) => c.text("handler"));
    const response = await app.request("/", { headers: { authorization: "Bearer fixture" } });
    expect(response.status).toBe(418);
    expect(await response.text()).toBe("forbidden");
  } finally {
    verify.mockRestore();
  }
});

test("browser admin sessions keep access to every method", async () => {
  const authenticate = spyOn(session, "authenticateRequest").mockResolvedValue({
    user,
    data: { userId: user.id, sid: "browser", authEpoch: 0, kind: "web", expiresAt: "2030-01-01T00:00:00Z" },
  });
  try {
    const app = new Hono<AuthContext>().use(auth.requireRole("admin")).all("/*", (c) => c.text("handler"));
    for (const method of [...methods, ...readingMethods]) {
      expect((await app.request("/new-route", { method, headers: { cookie: "session_token=browser" } })).status).toBe(200);
    }
  } finally {
    authenticate.mockRestore();
  }
});

test("OAuth scopes never grant the administrator role", async () => {
  const verify = spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({
    kind: "user",
    user: { ...user, roles: ["user"] },
    scopes: ["admin"],
    payload: {},
  });
  try {
    const app = new Hono<AuthContext>().use(auth.requireRole("admin")).post("/", (c) => c.text("handler"));
    expect((await app.request("/", { method: "POST", headers: { authorization: "Bearer fixture" } })).status).toBe(403);
  } finally {
    verify.mockRestore();
  }
});

test("agent OAuth admin scope never grants an administrator role", async () => {
  const verify = spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({
    kind: "service_account",
    oauthClientId: "agent-client",
    serviceAccount: {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Agent",
      owner: { kind: "organization" },
      access: "own",
      managedBy: null,
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdAt: "2026-01-01T00:00:00Z",
      createdBy: user.id,
    },
    delegatedUser: null,
    scopes: ["read", "write", "admin"],
    payload: {},
  });
  try {
    const app = new Hono<AuthContext>().use(auth.requireRole("admin")).all("/*", (c) => c.text("handler"));
    for (const method of ["GET", "POST", "DELETE"])
      expect((await app.request("/", { method, headers: { authorization: "Bearer fixture" } })).status).toBe(403);
  } finally {
    verify.mockRestore();
  }
});

test("user-delegated OAuth keeps the same administrator mutation ceiling", async () => {
  const verify = spyOn(oauthTokens, "verifyAccessToken");
  try {
    const app = new Hono<AuthContext>().use(auth.requireRole("admin")).post("/", (c) => c.text("handler"));
    for (const scopes of [["read"], ["write"], ["admin"]]) {
      verify.mockResolvedValue({
        kind: "service_account",
        oauthClientId: "admin-scope-client",
        serviceAccount: {
          id: "22222222-2222-4222-8222-222222222222",
          name: "Delegate",
          owner: { kind: "person", userId: user.id },
          access: "owner",
          managedBy: null,
          status: "active",
          appId: null,
          resourceType: null,
          resourceId: null,
          createdAt: "2026-01-01T00:00:00Z",
          createdBy: user.id,
        },
        delegatedUser: user,
        scopes,
        payload: {},
      });
      const response = await app.request("/", { method: "POST", headers: { authorization: "Bearer fixture" } });
      expect(response.status).toBe(scopes.includes("read") ? 403 : 200);
    }
  } finally {
    verify.mockRestore();
  }
});
