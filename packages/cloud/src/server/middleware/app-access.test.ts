import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { WSContext } from "hono/ws";
import { person } from "../../_internal/define-app.test-fixture";
import * as registry from "../../_internal/registry";
import { appAccess } from "../../contracts/app-access";
import * as accessEvents from "../../events/app-access";
import { appAccessRevalidator, appPublicRouteMatcher, guardAppAccessSocket, requireAppAccess, watchAppAccess } from "./app-access";
import type { AuthContext, RequestAuthority } from "./auth";
import * as authMiddleware from "./auth";
import { auth } from "./auth";

const authority = (): RequestAuthority => ({
  actor: { kind: "user", user: person },
  accessSubject: { type: "user", userId: person.id },
  credentialKind: "session",
  scopes: [],
});
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const authenticate = (current: () => RequestAuthority | null) => {
  const spy = spyOn(authMiddleware, "loadAuthenticatedActor").mockImplementation(async (c) => {
    const value = current();
    if (value) {
      c.set("actor", value.actor);
      c.set("accessSubject", value.accessSubject);
      c.set("credentialKind", value.credentialKind);
      c.set("credentialScopes", value.scopes);
      c.set("sessionToken", "same-session");
      c.set("sessionKind", "web");
    }
    return {
      token: value ? "same-session" : null,
      user: value?.actor.kind === "user" ? value.actor.user : null,
      actor: value?.actor ?? null,
    };
  });
  spies.push(spy);
};

const renderDenied = async (_c: unknown, message: string) =>
  new Response(`<p>${message}</p>`, { status: 403, headers: { "content-type": "text/html" } });

describe("application entry gate", () => {
  test("denies API, SSR, CLI, OpenAPI and WebSocket requests before application code", async () => {
    authenticate(authority);
    let calls = 0;
    const app = new Hono<AuthContext>()
      .use(requireAppAccess({ id: "restricted", name: "Restricted", access: appAccess.roles(["admin"]) }, renderDenied))
      .all("*", (c) => {
        calls++;
        return c.text("private application content");
      });
    for (const path of ["/api/private", "/cli/plugins/demo/module.js", "/openapi.json", "/app/private", "/ws"]) {
      const response = await app.request(path, { headers: path === "/ws" ? { upgrade: "websocket" } : {} });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "app_access_denied",
        app: "restricted",
        message: expect.stringContaining("administrator"),
      });
    }
    const page = await app.request("/page", { headers: { accept: "text/html" } });
    expect(page.status).toBe(403);
    expect(await page.text()).not.toContain("private application content");
    expect(page.headers.get("cache-control")).toBe("private, no-store");
    expect(calls).toBe(0);
  });

  test("retains legacy behavior and bypasses only declared public path patterns", async () => {
    let authCalls = 0;
    authenticate(() => {
      authCalls++;
      return null;
    });
    for (const access of [undefined, appAccess.roles(["admin"], { publicRoutes: ["/share/:token", "/webhook/*"] })]) {
      const app = new Hono<AuthContext>()
        .use(requireAppAccess({ id: "demo", access }, renderDenied))
        .all("*", (c) => c.text("route still runs its own auth"));
      expect((await app.request("/share/one")).status).toBe(200);
      expect((await app.request("/webhook/update")).status).toBe(200);
    }
    expect(authCalls).toBe(0);
    const match = appPublicRouteMatcher({ id: "demo", access: appAccess.signedIn({ publicRoutes: ["/share/:token"] }) });
    expect(match("/share/token")).toBe(true);
    expect(match("/share/token/private")).toBe(false);
    expect(match("/shared/token")).toBe(false);
  });

  test("anonymous protected documents retain login returnTo, APIs return 401 and mobile launch stops retry loops", async () => {
    authenticate(() => null);
    const app = new Hono<AuthContext>()
      .use(requireAppAccess({ id: "demo", access: appAccess.signedIn() }, renderDenied))
      .all("*", (c) => c.text("private"));
    expect((await app.request("/api/private")).status).toBe(401);
    const page = await app.request("/page?item=one", { headers: { accept: "text/html" } });
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toContain("redirectTo=");
    expect((await app.request("/pwa/demo?pwa_launch=1", { headers: { accept: "text/html" } })).headers.get("location")).toBe(
      "/pwa/?pwa=unavailable",
    );
  });

  test("declared public routes still run their own auth policy", async () => {
    const app = new Hono<AuthContext>()
      .use(requireAppAccess({ id: "demo", access: appAccess.signedIn({ publicRoutes: ["/callback"] }) }, renderDenied))
      .get("/callback", (c) => c.json({ code: "special_auth_required" }, 401));
    expect(await (await app.request("/callback")).json()).toEqual({ code: "special_auth_required" });
  });
});

describe("live app authority", () => {
  test("reloads current roles rather than reusing the handshake actor", async () => {
    let current = authority();
    current.actor = { kind: "user", user: { ...person, roles: ["admin"] } };
    authenticate(() => current);
    let revalidate: () => Promise<boolean> = async () => false;
    const app = new Hono<AuthContext>().use(auth.requireRole("*")).get("/ws", (c) => {
      revalidate = appAccessRevalidator(c, { id: "demo", access: appAccess.roles(["admin"]) });
      return c.text("ok");
    });
    await app.request("/ws");
    expect(await revalidate()).toBe(true);
    current = authority();
    expect(await revalidate()).toBe(false);
  });

  test("unknown socket applications fail closed without opening app handlers", async () => {
    spies.push(spyOn(registry, "getApp").mockResolvedValue(null));
    let opened = false;
    const app = new Hono<AuthContext>().get("/", async (c) => {
      const events = await guardAppAccessSocket(c, "unknown", {
        onOpen: () => {
          opened = true;
        },
      });
      let reason = "";
      events.onOpen?.(
        new Event("open"),
        new WSContext({
          readyState: 1,
          close: (_code, text) => {
            reason = text ?? "";
          },
          send: () => {},
        }),
      );
      return c.text(reason);
    });
    expect(await (await app.request("/")).text()).toBe("app_access_denied");
    expect(opened).toBe(false);
  });
});

describe("bounded app access watcher", () => {
  test("coalesces invalidations and releases its subscription after revocation", async () => {
    let invalidated = () => {};
    let resolve: ((allowed: boolean) => void) | undefined;
    let calls = 0,
      closed = 0,
      released = 0;
    const stop = watchAppAccess({
      check: () => {
        calls++;
        return new Promise<boolean>((done) => {
          resolve = done;
        });
      },
      subscribe: (changed) => {
        invalidated = changed;
        return () => {
          released++;
        };
      },
      denied: () => {
        closed++;
      },
      intervalMs: 1000,
      timeoutMs: 1000,
    });
    try {
      invalidated();
      invalidated();
      expect(calls).toBe(1);
      resolve?.(true);
      await Bun.sleep(0);
      expect(calls).toBe(2);
      resolve?.(false);
      await Bun.sleep(0);
      expect(closed).toBe(1);
      expect(released).toBe(1);
      invalidated();
      expect(calls).toBe(2);
    } finally {
      stop();
    }
  });

  test("failure and timeout close the connection, and explicit teardown cancels the deadline", async () => {
    for (const kind of ["reject", "timeout", "teardown"] as const) {
      let closed = 0,
        released = 0;
      const stop = watchAppAccess({
        check: () => (kind === "reject" ? Promise.reject(new Error("database unavailable")) : new Promise(() => {})),
        subscribe: () => () => {
          released++;
        },
        denied: () => {
          closed++;
        },
        intervalMs: 50,
        timeoutMs: 5,
      });
      if (kind === "teardown") stop();
      await Bun.sleep(15);
      expect(closed).toBe(kind === "teardown" ? 0 : 1);
      expect(released).toBe(1);
      stop();
    }
  });
});

test("resource entry allows a probe beyond the discovery budget and distinguishes unavailable from denied", async () => {
  const { bindResourceAppAccess } = await import("../../_internal/app-access-resources");
  const { compileAppAccess } = await import("../../contracts/app-access");
  const access = await import("../../services/app-access");
  authenticate(authority);
  let state: "slow-allow" | "deny" | "timeout" = "slow-allow";
  const declaration = appAccess.resources({
    adapters: {
      workspace: {
        hasAnyRight: async () => {
          if (state === "timeout") return new Promise<boolean>(() => {});
          if (state === "deny") return false;
          // fixed wait: entry must permit a healthy check beyond discovery's one-second budget.
          await new Promise((resolve) => setTimeout(resolve, 1100));
          return true;
        },
      },
    },
  });
  const app = { id: "entry-budget", access: compileAppAccess(declaration) };
  const stop = bindResourceAppAccess(app.id, declaration);
  const actualTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => actualTimeout(state === "timeout" ? 25 : ms));
  const denied = spyOn(await import("../../services/app-access-metrics"), "recordAppAccessDenied").mockImplementation(() => {});
  const server = new Hono<AuthContext>()
    .use(requireAppAccess(app, renderDenied, async (c) => c.text("Please try again", 503)))
    .get("*", (c) => c.text("allowed"));
  try {
    expect((await server.request("/app/entry-budget")).status).toBe(200);
    expect(timeout).toHaveBeenCalledWith(8000);
    state = "timeout";
    await expect(access.canUseApp(authority(), app)).rejects.toBeInstanceOf(access.AppAccessUnavailableError);
    const page = await server.request("/app/entry-budget", { headers: { accept: "text/html" } });
    expect(page.status).toBe(503);
    expect(await page.text()).toContain("try again");
    expect(page.headers.get("X-Cloud-App-Access-Denied")).toBeNull();
    const api = await server.request("/api/entry-budget");
    expect(api.status).toBe(503);
    expect(await api.json()).toMatchObject({ code: "app_access_unavailable", app: app.id });
    expect(denied).not.toHaveBeenCalled();
    state = "deny";
    const denial = await server.request("/api/entry-budget");
    expect(denial.status).toBe(403);
    expect(await denial.json()).toMatchObject({ code: "app_access_denied" });
    expect(denied).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    timeout.mockRestore();
    denied.mockRestore();
  }
});

test("event-only access watches have no initial recheck or idle timer", async () => {
  let changed = () => {};
  let queries = 0,
    closed = 0,
    released = 0;
  const interval = spyOn(globalThis, "setInterval");
  const stop = watchAppAccess({
    intervalMs: false,
    checkInitially: false,
    check: async () => {
      queries++;
      return false;
    },
    denied: () => {
      closed++;
    },
    subscribe: (callback) => {
      changed = callback;
      return () => {
        released++;
      };
    },
  });
  try {
    await Promise.resolve();
    expect(queries).toBe(0);
    expect(interval).not.toHaveBeenCalled();
    changed();
    await Bun.sleep(0);
    expect(queries).toBe(1);
    expect(closed).toBe(1);
    expect(released).toBe(1);
  } finally {
    stop();
    interval.mockRestore();
  }
});

test("SSE entry guards retain periodic checks for every rule and event mode", async () => {
  const { bindResourceAppAccess } = await import("../../_internal/app-access-resources");
  const { compileAppAccess } = await import("../../contracts/app-access");
  authenticate(authority);
  spies.push(spyOn(accessEvents, "subscribeAppAccessChanged").mockImplementation(() => () => {}));
  for (const [resource, eventOnly] of [
    [false, false],
    [false, true],
    [true, true],
  ] as const) {
    const declaration = resource
      ? appAccess.resources({ adapters: { workspace: { hasAnyRight: async () => true } } })
      : appAccess.signedIn();
    const app = { id: "sse-default", access: compileAppAccess(declaration) };
    const unbind = bindResourceAppAccess(app.id, declaration);
    const intervals = spyOn(globalThis, "setInterval");
    try {
      const server = new Hono<AuthContext>().use(requireAppAccess(app, renderDenied)).get("/", (c) => {
        if (eventOnly) c.set("appAccessGuard", { eventOnly: true });
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": ready\n\n"));
            },
          }),
          {
            headers: { "content-type": "text/event-stream" },
          },
        );
      });
      const response = await server.request("/");
      expect(response.status).toBe(200);
      expect(intervals.mock.calls.filter(([, ms]) => ms === 50_000)).toHaveLength(1);
      await response.body!.cancel();
    } finally {
      intervals.mockRestore();
      unbind();
    }
  }
});

test("an event-only socket starts the 50-second app guard interval", async () => {
  authenticate(authority);
  spies.push(
    spyOn(registry, "getApp").mockResolvedValue({
      id: "socket-interval",
      name: "Socket interval",
      description: "Fixture",
      icon: "ti ti-test-pipe",
      baseUrl: "http://socket-interval:3000",
      routes: ["/"],
      access: appAccess.signedIn(),
    }),
  );
  spies.push(spyOn(accessEvents, "subscribeAppAccessChanged").mockImplementation(() => () => {}));
  const intervals = spyOn(globalThis, "setInterval");
  spies.push(intervals);
  const server = new Hono<AuthContext>().use(auth.requireRole("*")).get("/", async (c) => {
    const events = await guardAppAccessSocket(c, "socket-interval", {}, { eventOnly: true });
    const socket = new WSContext({ readyState: 1, send: () => {}, close: () => {} });
    events.onOpen?.(new Event("open"), socket);
    try {
      expect(intervals.mock.calls.filter(([, ms]) => ms === 50_000)).toHaveLength(1);
    } finally {
      events.onClose?.(new CloseEvent("close"), socket);
    }
    return c.text("opened");
  });
  expect((await server.request("/")).status).toBe(200);
});

test("an event-only socket checks credentials again between handshake and subscription, and an ended one leads to sign-in", async () => {
  let current: RequestAuthority | null = authority();
  authenticate(() => current);
  spies.push(
    spyOn(registry, "getApp").mockResolvedValue({
      id: "socket-race",
      name: "Socket race",
      description: "Fixture",
      icon: "ti ti-test-pipe",
      baseUrl: "http://socket-race:3000",
      routes: ["/"],
      access: appAccess.signedIn(),
    }),
  );
  spies.push(spyOn(accessEvents, "subscribeAppAccessChanged").mockImplementation(() => () => {}));
  let reason = "";
  const closed = Promise.withResolvers<void>();
  const server = new Hono<AuthContext>().use(auth.requireRole("*")).get("/", async (c) => {
    const events = await guardAppAccessSocket(c, "socket-race", {}, { eventOnly: true });
    current = null;
    events.onOpen?.(
      new Event("open"),
      new WSContext({
        readyState: 1,
        send: () => {},
        close: (_code, message) => {
          reason = message ?? "";
          closed.resolve();
        },
      }),
    );
    return c.text("opened");
  });
  await server.request("/");
  await closed.promise;
  expect(reason).toBe("SESSION_EXPIRED");
});

test("a socket whose sign-in still works but lost the app closes with the app's notice right after the check", async () => {
  let current = authority();
  current.actor = { kind: "user", user: { ...person, roles: ["admin"] } };
  authenticate(() => current);
  const credentialCheck = spyOn(authMiddleware, "isRequestCredentialCurrent");
  spies.push(credentialCheck);
  spies.push(
    spyOn(registry, "getApp").mockResolvedValue({
      id: "socket-roles",
      name: "Socket roles",
      description: "Fixture",
      icon: "ti ti-test-pipe",
      baseUrl: "http://socket-roles:3000",
      routes: ["/"],
      access: appAccess.roles(["admin"]),
    }),
  );
  spies.push(spyOn(accessEvents, "subscribeAppAccessChanged").mockImplementation(() => () => {}));
  let reason = "";
  const closed = Promise.withResolvers<void>();
  const server = new Hono<AuthContext>().use(auth.requireRole("*")).get("/", async (c) => {
    const events = await guardAppAccessSocket(c, "socket-roles", {});
    current = authority();
    events.onOpen?.(
      new Event("open"),
      new WSContext({
        readyState: 1,
        send: () => {},
        close: (_code, message) => {
          reason = message ?? "";
          closed.resolve();
        },
      }),
    );
    return c.text("opened");
  });
  await server.request("/");
  await closed.promise;
  expect(reason).toBe("app_access_denied");
  expect(credentialCheck).not.toHaveBeenCalled();
});
