import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { createProxyStats, proxyRequest } from "../apps/cloud/services/gateway/src/proxy";
import { buildRouteTable } from "../apps/cloud/services/gateway/src/trie";
import spacesApi from "../apps/cloud/services/spaces/src/api";
import { app as spacesApp } from "../apps/cloud/services/spaces/src/config";
import { spacesService } from "../apps/cloud/services/spaces/src/service";
import { sql } from "../packages/cloud/src/runtime/clients";
import { requireAppAccess } from "../packages/cloud/src/server/middleware/app-access";
import { requestLogger } from "../packages/cloud/src/server/middleware/request-logger";
import { routeTemplate } from "../packages/cloud/src/server/middleware/route-template";
import { sessionOriginGuard } from "../packages/cloud/src/server/middleware/session-origin";
import * as gatewayTelemetry from "../packages/cloud/src/services/gateway";
import { invalidateIdentityRuntimeConfig } from "../packages/cloud/src/services/identity/runtime-config";
import { flushLogWrites } from "../packages/cloud/src/services/logging";
import { serviceAccountCredentials } from "../packages/cloud/src/services/service-account-credentials";
import { createTestSession } from "../packages/cloud/src/services/session/session.test-fixture";
import * as settings from "../packages/cloud/src/services/settings";
import { suiteFor } from "../scripts/fixtures/test-infra";
import "../scripts/fixtures/authorization-preload";
import { testShortId } from "../scripts/fixtures/test-short-id";

setDefaultTimeout(60_000);

const origin = "https://cloud.example.test";
const feedPath = (secret: string) => `/api/spaces/calendar/ical/${secret}.ics`;

type Person = { id: string; cookie: string };
type SpaceRow = { id: string; short_id: string; ical_token: string };

suiteFor(
  "database",
  "nats",
  "valkey",
)("the subscribed calendar of a Space through the gateway, without a sign-in", () => {
  let upstream: ReturnType<typeof Bun.serve> | undefined;
  let gateway: ReturnType<typeof Bun.serve> | undefined;
  let previousUrl: string;
  let previousRate: number;
  const stats = createProxyStats();
  const gatewayLog: unknown[] = [];
  const users: string[] = [];
  const groups: string[] = [];
  const spaces: string[] = [];
  const undo: (() => Promise<unknown>)[] = [];

  beforeAll(async () => {
    previousUrl = await settings.get<string>("app.url");
    previousRate = await settings.get<number>("security.rate_limit_per_second");
    await settings.set("app.url", origin);
    await settings.set("security.rate_limit_per_second", 100_000);
    invalidateIdentityRuntimeConfig();
    // The order of `app.start()`: the origin guard, the route template for the gateway, the access rule, then the app.
    // The pages answer "opened", so only the rule in front of them can refuse.
    const application = new Hono()
      .use("*", sessionOriginGuard())
      .use("*", routeTemplate)
      .use("*", requestLogger)
      .use(
        "*",
        requireAppAccess(spacesApp.meta, async (c) => c.text("Spaces is closed", 403)),
      )
      .route("/api/spaces", spacesApi)
      .all("/app/spaces/*", (c) => c.text("opened"))
      .all("/admin/spaces/*", (c) => c.text("opened"))
      .all("/pwa/spaces/*", (c) => c.text("opened"));
    upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: application.fetch });
    const table = buildRouteTable([
      ...["/api/spaces", "/app/spaces", "/admin/spaces", "/pwa/spaces"].map((prefix) => ({
        prefix,
        appId: "spaces",
        baseUrl: upstream!.url.origin,
      })),
      // Nothing listens here: the gateway reports a request to an application that is down.
      { prefix: "/down", appId: "down", baseUrl: "http://127.0.0.1:1" },
    ]);
    gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) =>
        proxyRequest(request, table, stats, (...entry) => gatewayLog.push(entry), null, server.timeout.bind(server)),
    });
  });

  afterEach(async () => {
    for (const step of undo.splice(0).reverse()) await step();
  });

  afterAll(async () => {
    await gateway?.stop(true);
    await upstream?.stop(true);
    for (const id of spaces) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
    for (const id of groups) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
    if (previousUrl !== undefined) await settings.set("app.url", previousUrl);
    if (previousRate !== undefined) await settings.set("security.rate_limit_per_second", previousRate);
    invalidateIdentityRuntimeConfig();
  });

  const send = (path: string, init: RequestInit = {}) => {
    if (!gateway) throw new Error("Fixture not started");
    return fetch(new URL(path, gateway.url), { redirect: "manual", ...init });
  };

  const person = async (kind: { provider?: "local" | "ipa" } = {}): Promise<Person> => {
    const name = `calendar-${crypto.randomUUID()}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES (${name}, ${kind.provider ?? "local"}, 'user', 'Calendar Reader', ${`${name}@example.test`}, 'Calendar', 'Reader') RETURNING id`;
    users.push(user!.id);
    return { id: user!.id, cookie: `session_token=${await createTestSession(user!.id)}` };
  };

  const space = async (name = "Workshop"): Promise<SpaceRow> => {
    const [row] = await sql<SpaceRow[]>`
      INSERT INTO spaces.spaces (short_id, name) VALUES (${testShortId()}, ${name}) RETURNING id, short_id, ical_token`;
    spaces.push(row!.id);
    return row!;
  };

  const grant = async (spaceId: string, to: { userId: string } | { groupId: string }) => {
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, group_id, permission)
      VALUES (${"userId" in to ? to.userId : null}::uuid, ${"groupId" in to ? to.groupId : null}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access!.id}::uuid)`;
    return () => sql`DELETE FROM auth.access WHERE id = ${access!.id}::uuid`;
  };

  const event = async (spaceId: string, title: string, start: string, end: string, extra: { allDay?: boolean; rrule?: string } = {}) => {
    const [column] = await sql<{ id: string }[]>`
      INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${testShortId()}, ${spaceId}::uuid, 'Calendar', 1024) RETURNING id`;
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, starts_at, ends_at, all_day, recurrence_rrule, recurrence_dtstart)
      VALUES (${testShortId()}, ${spaceId}::uuid, ${column!.id}::uuid, ${title}, 1024, ${start}::timestamptz, ${end}::timestamptz,
        ${extra.allDay ?? false}, ${extra.rrule ?? null}, ${extra.rrule ? start : null}::timestamptz) RETURNING id`;
    return row!.id;
  };

  /** Asks for the address as the person does in the settings, signed in and through the gateway. */
  const address = async (of: Person, to: SpaceRow, deed: "ical-token" | "regenerate-ical-token" = "ical-token"): Promise<string> => {
    const response = await send(`/api/spaces/${to.short_id}/${deed}`, { method: "POST", headers: { origin, cookie: of.cookie } });
    expect(response.status).toBe(200);
    return ((await response.json()) as { icalToken: string }).icalToken;
  };

  const opens = async (secret: string) => {
    const response = await send(feedPath(secret));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    return response.text();
  };

  /** Everything a caller can tell one answer from another by; the clock and the caller's own budget differ by nature. */
  const answer = async (response: Response) => ({
    status: response.status,
    body: await response.text(),
    headers: Object.fromEntries(
      [...response.headers].filter(([name]) => !["date", "x-gateway-ms", "x-ratelimit-remaining", "x-ratelimit-reset"].includes(name)),
    ),
  });
  const unknown = "0".repeat(48);
  /** A refusal is the answer to an address that was never given out, down to its headers. */
  const refuses = async (secret: string) => {
    const expected = await answer(await send(feedPath(unknown)));
    expect(expected.status).toBe(404);
    expect(expected.body).toBe('{"message":"Calendar not found","code":"NOT_FOUND"}');
    expect(await answer(await send(feedPath(secret)))).toEqual(expected);
  };

  const reader = async () => {
    const [who, where] = [await person(), await space()];
    const revoke = await grant(where.id, { userId: who.id });
    return { who, where, revoke, secret: await address(who, where) };
  };

  test("a valid address gives the calendar of this one Space and follows a moved event", async () => {
    const { who, where, secret } = await reader();
    const other = await space("Elsewhere");
    await grant(other.id, { userId: who.id });
    await event(other.id, "In the other Space", "2027-03-01T09:00:00Z", "2027-03-01T10:00:00Z");
    const planning = await event(where.id, "Planning", "2027-03-02T09:00:00Z", "2027-03-02T10:00:00Z");
    await event(where.id, "Stocktaking", "2027-03-03T00:00:00Z", "2027-03-03T23:59:59.999Z", { allDay: true });
    await event(where.id, "Weekly", "2027-03-04T09:00:00Z", "2027-03-04T09:30:00Z", { rrule: "FREQ=WEEKLY;COUNT=4" });

    expect(secret).toMatch(/^[0-9a-f]{48}$/);
    const calendar = await opens(secret);
    for (const title of ["Planning", "Stocktaking", "Weekly"]) expect(calendar).toContain(`SUMMARY:${title}`);
    expect(calendar).toContain("RRULE:FREQ=WEEKLY;COUNT=4");
    expect(calendar).not.toContain("In the other Space");
    const uid = /UID:(\S+)\r\n(?:(?!END:VEVENT)[\s\S])*SUMMARY:Planning/.exec(calendar)?.[1];

    await sql`UPDATE spaces.items SET starts_at = '2027-03-09T11:00:00Z', ends_at = '2027-03-09T12:00:00Z' WHERE id = ${planning}::uuid`;
    const moved = await opens(secret);
    expect(moved).toContain("20270309T");
    expect(moved).not.toContain("20270302T");
    if (uid) expect(moved).toContain(uid);

    // Each event leads to the public address of the Cloud, also when the operator left out the scheme.
    const link = `URL:${origin}/app/spaces/${where.short_id}?view=calendar&item=`;
    expect(moved.replaceAll("\r\n ", "")).toContain(link);
    await settings.set("app.url", "cloud.example.test");
    try {
      expect((await opens(secret)).replaceAll("\r\n ", "")).toContain(link);
    } finally {
      await settings.set("app.url", origin);
    }

    const head = await send(feedPath(secret), { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  test("an unknown address, a word and the common secret of a Space from before open nothing", async () => {
    const { where } = await reader();
    expect(where.ical_token).toMatch(/^[0-9a-f]{48}$/);
    await refuses(where.ical_token);
    await refuses("f".repeat(48));
    await refuses("calendar");
    await refuses("%27%20OR%201=1");
  });

  test("a renewed address opens the calendar and the one before stops, for this person only", async () => {
    const { who, where, secret } = await reader();
    const colleague = await person();
    await grant(where.id, { userId: colleague.id });
    const theirs = await address(colleague, where);
    expect(theirs).not.toBe(secret);
    const renewed = await address(who, where, "regenerate-ical-token");
    expect(renewed).not.toBe(secret);
    await opens(renewed);
    await refuses(secret);
    await opens(theirs);
  });

  test("the permission on the Space decides at every request, also after it was given back", async () => {
    const { who, where, revoke, secret } = await reader();
    await opens(secret);
    await revoke();
    await refuses(secret);
    await grant(where.id, { userId: who.id });
    await opens(secret);
  });

  test("a person removed from the group that gave the permission reads nothing", async () => {
    const [who, where] = [await person(), await space()];
    const cn = `calendar-${crypto.randomUUID()}`;
    const [group] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups (cn, name, provider) VALUES (${cn}, ${cn}, 'local') RETURNING id`;
    groups.push(group!.id);
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${who.id}::uuid, ${group!.id}::uuid)`;
    await grant(where.id, { groupId: group!.id });
    const secret = await address(who, where);
    await opens(secret);
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${who.id}::uuid AND group_id = ${group!.id}::uuid`;
    await refuses(secret);
  });

  test("a locked account reads nothing until it is unlocked", async () => {
    const [who, where] = [await person({ provider: "ipa" }), await space()];
    await grant(where.id, { userId: who.id });
    const secret = await address(who, where);
    await opens(secret);
    await sql`INSERT INTO auth.user_ipa_data (user_id, locked_at) VALUES (${who.id}::uuid, now())
      ON CONFLICT (user_id) DO UPDATE SET locked_at = now()`;
    await refuses(secret);
    await sql`UPDATE auth.user_ipa_data SET locked_at = NULL WHERE user_id = ${who.id}::uuid`;
    await opens(secret);
  });

  test("an expired account reads nothing", async () => {
    const { who, secret } = await reader();
    await sql`UPDATE auth.users SET account_expires = now() + interval '1 day' WHERE id = ${who.id}::uuid`;
    await opens(secret);
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${who.id}::uuid`;
    await refuses(secret);
  });

  test("an account that Spaces is not open to reads nothing", async () => {
    const { who, secret } = await reader();
    await opens(secret);
    await sql`UPDATE auth.users SET profile = 'guest' WHERE id = ${who.id}::uuid`;
    await refuses(secret);
  });

  test("a cookie or a token sent along changes nothing about the answer", async () => {
    const { revoke, secret } = await reader();
    const stranger = await person();
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES ('Calendar key', 'user_delegated', ${stranger.id}::uuid) RETURNING id`;
    const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account!.id, name: "Calendar", scopes: [] });
    if (!key.ok) throw new Error(key.error.message);
    const credentials: Record<string, string>[] = [
      { cookie: stranger.cookie },
      { cookie: "session_token=nonsense" },
      { authorization: `Bearer ${key.data.token}` },
      { authorization: "Bearer nonsense" },
      { "accept-language": "de", cookie: "locale=de" },
    ];
    const open = await answer(await send(feedPath(secret)));
    expect(open.status).toBe(200);
    for (const headers of credentials) expect(await answer(await send(feedPath(secret), { headers }))).toEqual(open);
    // The owner of the Space's permission is signed in, and the address of someone without it still opens nothing.
    await revoke();
    const closed = await answer(await send(feedPath(secret)));
    expect(closed.status).toBe(404);
    for (const headers of credentials) expect(await answer(await send(feedPath(secret), { headers }))).toEqual(closed);
  });

  test("every other route of Spaces, and every other method on this one, asks for a sign-in", async () => {
    const { where, secret } = await reader();
    const concrete = (path: string) =>
      path.replace(/:(\w+)(?:\{[^}]+\})?/g, (_match, name: string) =>
        name === "id" ? where.short_id : name === "filename" ? secret : "abc123",
      );
    const routes = [
      ...new Map(
        spacesApi.routes
          .filter((route) => route.method !== "ALL")
          .map((route) => [`${route.method} ${route.path}`, { method: route.method, path: concrete(`/api/spaces${route.path}`) }]),
      ).entries(),
    ];
    const open = "GET /calendar/ical/:filename";
    expect(routes.map(([name]) => name)).toContain(open);
    expect(routes.filter(([name]) => name.includes(" /calendar/")).length).toBeGreaterThan(2);
    const unprotected: string[] = [];
    for (const [name, { method, path }] of routes) {
      if (name === open) continue;
      if ((await send(path, { method, headers: { origin } })).status !== 401) unprotected.push(name);
    }
    expect(unprotected).toEqual([]);

    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
      expect((await send(feedPath(secret), { method, headers: { origin } })).status, method).toBe(401);
    for (const path of [
      "/api/spaces/calendar",
      "/api/spaces/calendar/ical",
      "/api/spaces/calendar/ical/",
      `${feedPath(secret)}/`,
      `${feedPath(secret)}/events`,
      `/api/spaces/calendar/${secret}.ics`,
    ])
      expect((await send(path)).status, path).toBe(401);
    for (const path of ["/app/spaces/x", "/admin/spaces/x", "/pwa/spaces/x"])
      expect(await (await send(path)).text(), path).not.toBe("opened");
  });

  test("the limit stops requests without a sign-in before the address is looked up", async () => {
    const { secret } = await reader();
    const lookup = spyOn(spacesService.calendarAddress, "open");
    await settings.set("security.rate_limit_per_second", 3);
    undo.push(async () => {
      lookup.mockRestore();
      await settings.set("security.rate_limit_per_second", 100_000);
    });
    // Different addresses share one budget: it counts by the network address of the caller, not by the secret.
    const statuses = await Promise.all(
      Array.from({ length: 30 }, async (_, index) => (await send(feedPath(index % 2 ? secret : unknown))).status),
    );
    const limited = statuses.filter((status) => status === 429).length;
    expect(limited).toBeGreaterThan(0);
    expect(lookup).toHaveBeenCalledTimes(statuses.length - limited);
  });

  test("the secret stands in no log, no trace, no metric of the gateway and no activity", async () => {
    const { who, where, revoke, secret } = await reader();
    const printed: unknown[] = [];
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      spyOn(console, level).mockImplementation((...line: unknown[]) => void printed.push(line)),
    );
    const telemetry = spyOn(gatewayTelemetry, "publishRequestTelemetry");
    undo.push(async () => {
      for (const spy of [...consoles, telemetry]) spy.mockRestore();
    });
    await opens(secret);
    await send(feedPath(secret), { method: "POST", headers: { origin } });
    await send(`${feedPath(secret)}?refresh=1`);
    await send(`/down${feedPath(secret)}`);
    const broken = spyOn(spacesService.calendarAddress, "open").mockRejectedValue(new Error("The database is away"));
    expect((await send(feedPath(secret))).status).toBe(500);
    broken.mockRestore();
    const renewed = await address(who, where, "regenerate-ical-token");
    await refuses(secret);
    await opens(renewed);
    await revoke();
    await refuses(renewed);
    await flushLogWrites();

    const templates = telemetry.mock.calls.map(([entry]) => entry.pathTemplate);
    expect(templates).toContain("/api/spaces/calendar/ical/:filename");
    const seen = Bun.inspect([printed, telemetry.mock.calls, gatewayLog, stats], { depth: 20 });
    expect(gatewayLog.length).toBeGreaterThan(0);
    // Every table of the database but the one that holds the addresses.
    const tables = await sql<{ name: string }[]>`
      SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema') AND NOT (schemaname = 'spaces' AND tablename = 'user_ical_tokens')`;
    expect(tables.map((table) => table.name)).toContain("logging.entries");
    expect(tables.map((table) => table.name)).toContain("spaces.activity_events");
    for (const value of [secret, renewed]) {
      expect(seen.includes(value)).toBe(false);
      const holding: string[] = [];
      for (const { name } of tables) {
        const [row] = await sql.unsafe(`SELECT 1 FROM ${name} AS entry WHERE entry::text LIKE $1 LIMIT 1`, [`%${value}%`]);
        if (row) holding.push(name);
      }
      expect(holding).toEqual([]);
    }
    // Making and using an address is no news of the Space.
    expect(await sql`SELECT 1 FROM spaces.activity_events WHERE space_id = ${where.id}::uuid`).toHaveLength(0);
  });

  test("a Space's name of any characters stays inside the header that names the file", async () => {
    const who = await person();
    const named = async (name: string) => {
      const where = await space(name);
      await grant(where.id, { userId: who.id });
      const response = await send(feedPath(await address(who, where)));
      expect(response.status, name).toBe(200);
      expect(response.headers.get("set-cookie")).toBeNull();
      return response.headers.get("content-disposition");
    };
    expect(await named("Workshop")).toBe("attachment; filename=\"Workshop.ics\"; filename*=UTF-8''Workshop.ics");
    expect(await named('Büro 🎉 "Nord"\r\nSet-Cookie: a=b')).toBe(
      "attachment; filename=\"B_ro __ _Nord___Set-Cookie: a=b.ics\"; filename*=UTF-8''B%C3%BCro%20%F0%9F%8E%89%20%22Nord%22%0D%0ASet-Cookie%3A%20a%3Db.ics",
    );
  });
});
