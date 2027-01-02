import { beforeAll, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { registerNotificationDefinitions } from "@k2b/cloud/services/notifications/catalog";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { capabilityHttp } from "../../../../../../scripts/fixtures/capability-http";
import { personalApiKeys } from "../../../../../../scripts/fixtures/personal-api-keys";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, initializeTestPlatform, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { venueCapabilities } from "../capabilities";
import { app } from "../config";
import { newShortId } from "../lib/short-id";
import { createVenueAccount } from "../service-accounts.test-fixture";
import venueApi from ".";

const suite = databaseSuite();
setDefaultTimeout(30_000);

const insertAccount = async (name: string, venueId?: string) => {
  const [row] = venueId
    ? await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES (${name}, 'resource_bound', 'venue', 'venue', ${venueId}) RETURNING id`
    : await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind) VALUES (${name}, 'agent') RETURNING id`;
  return { id: row!.id };
};

const grant = async (venueId: string, serviceAccountId: string, permission: "read" | "write" | "admin") => {
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (service_account_id, permission) VALUES (${serviceAccountId}::uuid, ${permission}) RETURNING id`;
  await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venueId}::uuid, ${access!.id}::uuid)`;
};

/** Calls the real Venue API with a service-account credential carrying the given scopes. */
const apiAs = async (account: { id: string }, scopes: string[]) => {
  const created = await serviceAccountCredentials.createApiToken({
    serviceAccountId: account.id,
    name: `test ${scopes.join(" ")}`,
    scopes,
  });
  if (!created.ok) throw new Error(created.error.message);
  const authorization = `Bearer ${created.data.token}`;
  return (path: string, init?: { method?: string; body?: unknown }) =>
    venueApi.request(path, {
      method: init?.method ?? "GET",
      headers: {
        authorization,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
};

const listedIds = async (response: Response) =>
  ((await response.json()) as { venues: { id: string }[] }).venues.map((venue) => venue.id).sort();
/** Each listed venue's permission, by venue ID. */
const listedPermissions = async (response: Response) =>
  Object.fromEntries(
    ((await response.json()) as { venues: { id: string; permission?: string }[] }).venues.map((venue) => [venue.id, venue.permission]),
  );

suite("Venue REST access for standalone agents", () => {
  test("a service account uses only its direct grants within its scopes, also one that belongs to a venue", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const venue = (label: string) => ({ id: crypto.randomUUID(), shortId: newShortId(), slug: `agent-${label}-${suffix}` });
    const managed = venue("managed");
    const readable = venue("readable");
    const other = venue("other");
    await sql`INSERT INTO venue.venues (id, short_id, slug, name, public_enabled) VALUES
      (${managed.id}::uuid, ${managed.shortId}, ${managed.slug}, ${`Managed ${suffix}`}, false),
      (${readable.id}::uuid, ${readable.shortId}, ${readable.slug}, ${`Readable ${suffix}`}, false),
      (${other.id}::uuid, ${other.shortId}, ${other.slug}, ${`Other ${suffix}`}, false)`;
    const accountIds: string[] = [];
    try {
      const agent = await insertAccount(`Venue agent ${suffix}`);
      const stranger = await insertAccount(`Venue stranger ${suffix}`);
      const bound = await insertAccount(`Venue bound ${suffix}`, readable.shortId);
      accountIds.push(agent.id, stranger.id, bound.id);
      await grant(managed.id, agent.id, "admin");
      await grant(readable.id, agent.id, "read");
      await grant(readable.id, bound.id, "read");

      // With grants, an agent lists and reads its venues like a person with the same grants.
      const call = await apiAs(agent, ["openid", "read", "write"]);
      const venues = await call("/venues");
      expect(venues.status).toBe(200);
      expect(await listedIds(venues)).toEqual([managed.shortId, readable.shortId].sort());
      // The list reports each grant capped by the token's scopes: the `admin` grant reads as `write` under "read write".
      expect(await listedPermissions(await call("/venues"))).toEqual({ [managed.shortId]: "write", [readable.shortId]: "read" });
      expect((await call(`/venues/${readable.shortId}/dashboard`)).status).toBe(200);
      expect((await call(`/venues/${other.shortId}/dashboard`)).status).toBe(403);
      expect((await call(`/venues/${readable.shortId}/access`)).status).toBe(403);

      // Scopes cap the grant: managing a venue needs an `admin` grant and a token with the `admin` scope.
      const rename = { name: `Renamed ${suffix}`, slug: managed.slug, publicEnabled: false };
      expect((await call(`/venues/${managed.shortId}`, { method: "PATCH", body: rename })).status).toBe(403);
      const manager = await apiAs(agent, ["read", "write", "admin"]);
      expect(await listedPermissions(await manager("/venues"))).toEqual({ [managed.shortId]: "admin", [readable.shortId]: "read" });
      const renamed = await manager(`/venues/${managed.shortId}`, { method: "PATCH", body: rename });
      expect(renamed.status).toBe(200);
      expect(await renamed.json()).toMatchObject({ id: managed.shortId, name: `Renamed ${suffix}` });
      expect((await manager(`/venues/${readable.shortId}`, { method: "PATCH", body: { ...rename, slug: readable.slug } })).status).toBe(
        403,
      );
      // The same `admin` grant and scope manage access. Keys are no longer a thing of Venue.
      expect((await manager(`/venues/${managed.shortId}/access`)).status).toBe(200);
      for (const method of ["GET", "POST"]) {
        const moved = await manager(`/venues/${managed.shortId}/api-keys`, { method });
        expect(moved.status).toBe(410);
        expect(await moved.json()).toMatchObject({
          code: "API_KEYS_MOVED",
          // The command is a plugin of its own, so the message says first how to get it.
          message: `API keys of a venue are service accounts now. Run "cld plugins install service-accounts" and then "cld service-accounts ls venue.venue ${managed.shortId}". If you choose a profile with --profile, add it to both commands.`,
        });
      }
      // A sign-in with a scope that only reads is told so for the list. Creating and revoking stop before.
      const reads = await apiAs(agent, ["openid", "read"]);
      const keys = `/venues/${managed.shortId}/api-keys`;
      expect((await reads(keys)).status).toBe(410);
      expect((await reads(keys, { method: "POST" })).status).toBe(403);
      expect((await reads(`${keys}/${crypto.randomUUID()}`, { method: "DELETE" })).status).toBe(403);
      const unscoped = await apiAs(agent, ["openid"]);
      expect((await unscoped("/venues")).status).toBe(403);
      expect((await unscoped(`/venues/${readable.shortId}/dashboard`)).status).toBe(403);

      // Without a grant an agent sees nothing and cannot act.
      const denied = await apiAs(stranger, ["read", "write", "admin"]);
      expect(await listedIds(await denied("/venues"))).toEqual([]);
      expect((await denied(`/venues/${readable.shortId}/dashboard`)).status).toBe(403);
      expect((await denied(`/venues/${managed.shortId}`, { method: "PATCH", body: rename })).status).toBe(403);

      // The account of a venue sees what was shared with it, and nothing without an entry.
      const boundCall = await apiAs(bound, ["read"]);
      expect(await listedIds(await boundCall("/venues"))).toEqual([readable.shortId]);
      expect((await boundCall(`/venues/${readable.shortId}/dashboard`)).status).toBe(200);
      expect((await boundCall(`/venues/${other.shortId}/dashboard`)).status).toBe(403);
      await grant(other.id, bound.id, "read");
      expect(await listedIds(await boundCall("/venues"))).toEqual([readable.shortId, other.shortId].sort());
      expect((await boundCall(`/venues/${other.shortId}/dashboard`)).status).toBe(200);
    } finally {
      await sql`DELETE FROM auth.access WHERE id IN (
        SELECT access_id FROM venue.venue_access WHERE venue_id IN (${managed.id}::uuid, ${readable.id}::uuid, ${other.id}::uuid))`;
      await sql`DELETE FROM venue.venues WHERE id IN (${managed.id}::uuid, ${readable.id}::uuid, ${other.id}::uuid)`;
      for (const id of accountIds) {
        await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
        await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      }
    }
  });
});

const sharingSuite = suiteFor("database", "nats", "valkey");
sharingSuite("venue named machine grants at the REST boundary", () => {
  beforeAll(() => initializeTestPlatform("venue"));
  useRegisteredTestApp("venue");
  test("issued personal keys cap cancellation actions and preserve full-access keys", async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    if (!clock) throw new Error("Missing fixture time");
    setSystemTime(new Date(clock.now));
    const starts = new Date(clock.now.getTime() + 86_400_000).toISOString();
    const ends = new Date(clock.now.getTime() + 93_600_000).toISOString();
    const userId = crypto.randomUUID();
    const managerId = crypto.randomUUID();
    const venueId = crypto.randomUUID();
    const shortId = newShortId();
    const resourceAccounts: string[] = [];
    const http = capabilityHttp("venue", venueCapabilities);
    try {
      await registerNotificationDefinitions(app.meta.id, app.notifications);
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${userId}::uuid, ${`venue-personal-${userId}`}, 'local', 'user', 'Personal key control'),
          (${managerId}::uuid, ${`venue-notice-${managerId}`}, 'local', 'user', 'Cancellation recipient')`;
      const sessionToken = await createTestSession(userId);
      const keys = await personalApiKeys(userId, sessionToken);
      await sql`INSERT INTO venue.venues (id, short_id, name, slug, public_enabled)
        VALUES (${venueId}::uuid, ${shortId}, 'Personal key control', ${`personal-${venueId}`}, false)`;
      const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
        VALUES (${userId}::uuid, 'admin') RETURNING id`;
      if (!access) throw new Error("Missing fixture grant");
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venueId}::uuid, ${access.id}::uuid)`;
      const [managerAccess] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
        VALUES (${managerId}::uuid, 'admin') RETURNING id`;
      if (!managerAccess) throw new Error("Missing notification recipient grant");
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venueId}::uuid, ${managerAccess.id}::uuid)`;
      const display = await createVenueAccount({ cookie: `session_token=${sessionToken}` }, shortId, "Display", "write");
      resourceAccounts.push(display.id);
      const query = (headers: Record<string, string>) =>
        http.request("/api/capabilities/v1/queries/venue/venue.read", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ input: { id: shortId } }),
        });
      expect((await query(display.headers)).status).toBe(200);
      for (const [tier, headers] of [
        ["read", keys.read],
        ["write", keys.write],
        ["full", keys.full],
      ] as const) {
        expect((await venueApi.request(`/venues/${shortId}/dashboard`, { headers })).status).toBe(200);
        expect((await query(headers)).status).toBe(200);
        const assignment = newShortId();
        await sql`INSERT INTO venue.shift_assignments (short_id, venue_id, user_id, starts_at, ends_at)
          VALUES (${assignment}, ${venueId}::uuid, ${userId}::uuid, ${starts}::timestamptz, ${ends}::timestamptz)`;
        const state = () => sql`SELECT
          (SELECT jsonb_agg(a) FROM venue.shift_assignments a WHERE venue_id = ${venueId}::uuid) AS assignments,
          (SELECT count(*)::int FROM events.outbox WHERE app_id = 'venue') AS outbox,
          (SELECT count(*)::int FROM notifications.events) AS notifications,
          (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'venue.%') AS audits`;
        const before = await state();
        const response = await http.request("/api/capabilities/v1/actions/venue/assignment.cancel", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          body: JSON.stringify({ target: { type: "venue.venue", id: shortId }, input: { assignmentId: assignment } }),
        });
        if (tier === "read") {
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
          expect(await state()).toEqual(before);
          await sql`DELETE FROM venue.shift_assignments WHERE short_id = ${assignment}`;
        } else {
          expect({ status: response.status, body: response.ok ? "" : await response.text() }).toEqual({ status: 200, body: "" });
          expect(await sql`SELECT id FROM venue.shift_assignments WHERE short_id = ${assignment}`).toHaveLength(0);
          expect(await sql`SELECT id FROM notifications.events WHERE recipient_user_id = ${managerId}::uuid`).toHaveLength(
            tier === "write" ? 1 : 2,
          );
        }
      }
    } finally {
      setSystemTime();
      await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM venue.venue_access WHERE venue_id = ${venueId}::uuid)`;
      await sql`DELETE FROM venue.venues WHERE id = ${venueId}::uuid`;
      for (const id of resourceAccounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE delegated_user_id = ${userId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${managerId}::uuid`;
    }
  });
  for (const route of ["/venues", "/templates/service-desk"] as const)
    test(`${route} creation requires a write credential before making changes`, async () => {
      const id = crypto.randomUUID();
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${id}::uuid, ${`venue-create-${id}`}, 'local', 'user', 'Venue creator')`;
      const delegated = await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: id });
      if (!delegated.ok) throw new Error(delegated.error.message);
      const machine = await insertAccount(`Venue create ${id}`);
      const slugs: string[] = [];
      try {
        const state = () => sql`SELECT
          (SELECT count(*)::int FROM venue.venues) AS venues,
          (SELECT count(*)::int FROM auth.access) AS grants,
          (SELECT count(*)::int FROM events.outbox WHERE app_id = 'venue') AS outbox,
          (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'venue.%') AS audits`;
        for (const account of [machine, delegated.data]) {
          const call = await apiAs(account, ["openid", "read"]);
          const before = await state();
          const slug = `scope-${crypto.randomUUID()}`;
          slugs.push(slug);
          expect((await call(route, { method: "POST", body: { name: "Scope creation", slug } })).status).toBe(403);
          expect(await state()).toEqual(before);
        }
        const token = await serviceAccountCredentials.createApiToken({
          serviceAccountId: delegated.data.id,
          name: "Create control",
          scopes: ["openid", "read", "write"],
        });
        if (!token.ok) throw new Error(token.error.message);
        const controls: Record<string, string>[] = [
          { authorization: `Bearer ${token.data.token}` },
          { cookie: `session_token=${await createTestSession(id)}` },
        ];
        for (const headers of controls) {
          const slug = `scope-${crypto.randomUUID()}`;
          slugs.push(slug);
          const response = await venueApi.request(route, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
            body: JSON.stringify({ name: "Scope creation", slug }),
          });
          expect(response.status).toBe(201);
        }
      } finally {
        for (const slug of slugs) {
          await sql`DELETE FROM auth.access WHERE id IN (SELECT va.access_id FROM venue.venue_access va
            JOIN venue.venues v ON v.id = va.venue_id WHERE v.slug = ${slug})`;
          await sql`DELETE FROM venue.venues WHERE slug = ${slug}`;
        }
        for (const account of [machine, delegated.data]) await sql`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
        await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
      }
    });

  test("personal calendar lookup and renewal admit the same Venue and global Write credentials", async () => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile)
      VALUES (${id}::uuid, ${`venue-calendar-${id}`}, 'local', 'user')`;
    const delegated = await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: id });
    if (!delegated.ok) throw new Error(delegated.error.message);
    try {
      const cookie = `session_token=${await createTestSession(id)}`;
      const link = async (response: Response) => {
        expect(response.status).toBe(200);
        return z.object({ href: z.string().endsWith(".ics") }).parse(await response.json()).href;
      };
      for (const scope of ["venue:write", "venue:admin", "write", "session"]) {
        const call =
          scope === "session"
            ? (path: string, init?: RequestInit) => venueApi.request(path, { ...init, headers: { cookie } })
            : await apiAs(delegated.data, [scope]);
        const current = await link(await call("/calendar/my"));
        const renewed = await link(await call("/calendar/my/renew", { method: "POST" }));
        expect(renewed !== current).toBe(true);
        expect((await link(await call("/calendar/my"))) === renewed).toBe(true);
      }
      const read = await apiAs(delegated.data, ["read"]);
      const state = () => sql`SELECT token,created_at FROM venue.user_ical_tokens WHERE user_id=${id}::uuid`;
      const before = await state();
      expect(before).toHaveLength(1);
      expect((await read("/calendar/my")).status).toBe(403);
      expect((await read("/calendar/my/renew", { method: "POST" })).status).toBe(403);
      expect(JSON.stringify(await state()) === JSON.stringify(before)).toBe(true);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${delegated.data.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id=${id}::uuid`;
    }
  });

  test("delegated venue access requires global scopes and Read denies writes without effects", async () => {
    const id = crypto.randomUUID();
    const venueId = crypto.randomUUID();
    const shortId = newShortId();
    const slug = `delegated-${venueId}`;
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
      VALUES (${id}::uuid, ${`venue-delegated-${id}`}, 'local', 'user', 'Venue owner')`;
    const delegated = await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: id });
    if (!delegated.ok) throw new Error(delegated.error.message);
    try {
      await sql`INSERT INTO venue.venues (id, short_id, name, slug, public_enabled)
        VALUES (${venueId}::uuid, ${shortId}, 'Original venue', ${slug}, false)`;
      const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
        VALUES (${id}::uuid, 'admin') RETURNING id`;
      if (!access) throw new Error("Missing fixture grant");
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venueId}::uuid, ${access.id}::uuid)`;
      const call = await apiAs(delegated.data, ["openid", "read"]);
      const path = `/venues/${shortId}`;
      expect((await call(`${path}/dashboard`)).status).toBe(200);
      const meter = await meterSql();
      try {
        for (const [method, route] of [
          ["GET", "/calendar/my"],
          ["POST", "/calendar/my/renew"],
          ["POST", "/venues"],
          ["POST", "/templates/service-desk"],
          ["DELETE", `/venues/${shortId}/assignments/Absent`],
        ] as const) {
          const statements = await meter.during(async () => {
            expect((await call(route, { method })).status, `${method} ${route}`).toBe(403);
          });
          expect(statements.filter((statement) => /\bvenue\./.test(statement))).toEqual([]);
        }
      } finally {
        await meter.close();
      }
      const state = () => sql`SELECT name,
        (SELECT count(*)::int FROM events.outbox WHERE app_id = 'venue') AS outbox,
        (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed'
          AND action <> 'service_account_credential.authenticate'
          AND (actor_user_id = ${id}::uuid OR actor_uid = ${delegated.data.id})) AS audits
        FROM venue.venues WHERE id = ${venueId}::uuid`;
      const before = await state();
      const body = { name: "Distinct delegated rename", slug, publicEnabled: false };
      expect((await call(path, { method: "PATCH", body })).status).toBe(403);
      for (const scope of ["venue:write", "venue:admin"]) {
        const scoped = await apiAs(delegated.data, [scope]);
        expect((await scoped(`${path}/dashboard`)).status).toBe(403);
        expect((await scoped(path, { method: "PATCH", body })).status).toBe(403);
      }
      expect(await state()).toEqual(before);
      const control = await venueApi.request(path, {
        method: "PATCH",
        headers: { cookie: `session_token=${await createTestSession(id)}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(control.status).toBe(200);
      expect(await state()).not.toEqual(before);
      const read = await call(`${path}/dashboard`);
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ venue: { permission: "read" } });
      expect(await listedPermissions(await call("/venues"))).toEqual({ [shortId]: "read" });
    } finally {
      await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM venue.venue_access WHERE venue_id = ${venueId}::uuid)`;
      await sql`DELETE FROM venue.venues WHERE id = ${venueId}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${delegated.data.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
    }
  });

  for (const kind of ["standalone", "agent"] as const) {
    test(`${kind}: grant, named entry, token read/write, and revoke`, async () => {
      const suffix = crypto.randomUUID();
      const [owner] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
        VALUES (${`venue-parity-${suffix}`}, 'local', 'user', 'Mara Lind') RETURNING id`;
      const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
        VALUES (${`Research helper ${suffix}`}, ${kind}) RETURNING id`;
      const resource = { id: crypto.randomUUID(), shortId: newShortId() };
      try {
        await sql`INSERT INTO venue.venues (id, short_id, name, slug, public_enabled) VALUES (${resource.id}::uuid, ${resource.shortId}, 'Research', ${`parity-${suffix}`}, false)`;
        const [ownerGrant] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
          VALUES (${owner!.id}::uuid, 'admin') RETURNING id`;
        await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${resource.id}::uuid, ${ownerGrant!.id}::uuid)`;
        const cookie = `session_token=${await createTestSession(owner!.id)}`;
        const human = (path: string, method: string, body?: unknown) =>
          venueApi.request(path, {
            method,
            headers: { cookie, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
        const resourcePath = `/venues/${resource.shortId}`;
        const accessPath = `${resourcePath}/access`;
        const machine = await apiAs(account!, ["admin"]);
        expect((await machine(`${resourcePath}/dashboard`)).status).toBe(403);
        const response = await human(accessPath, "POST", {
          principal: { type: "service_account", serviceAccountId: account!.id },
          permission: "admin",
        });
        expect(response.status).toBe(201);
        const entry = await response.json();
        expect(entry).toMatchObject({ displayName: `Research helper ${suffix}`, serviceAccountOwner: "organization" });
        expect((await machine(`${resourcePath}/dashboard`)).status).toBe(200);
        const change = { method: "PATCH", body: { name: "Updated by helper", slug: `parity-${suffix}`, publicEnabled: false } };
        expect((await machine(resourcePath, change)).status).toBe(200);
        const readOnly = await apiAs(account!, ["read"]);
        expect((await readOnly(`${resourcePath}/dashboard`)).status).toBe(200);
        expect((await readOnly(resourcePath, change)).status).toBe(403);
        expect((await human(`${accessPath}/${entry.id}`, "DELETE")).status).toBe(200);
        expect((await machine(`${resourcePath}/dashboard`)).status).toBe(403);
        expect((await machine(resourcePath, change)).status).toBe(403);
      } finally {
        await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM venue.venue_access WHERE venue_id=${resource.id}::uuid)`;
        await sql`DELETE FROM venue.venues WHERE id=${resource.id}::uuid`;
        await sql`DELETE FROM auth.service_accounts WHERE id=${account!.id}::uuid`;
        await sql`DELETE FROM auth.users WHERE id=${owner!.id}::uuid`;
      }
    });
  }
});
