// An application takes over the service accounts that it gave its objects before Cloud kept one account for each key. The
// database is one of cloud-v0.102.0 that the new Core has converted.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { ok } from "@k2b/stdlib";
import type { SQL, TransactionSQL } from "bun";
import { Hono } from "hono";
import { z } from "zod";
import { migrate as migrateAuth } from "../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateRoomAccess } from "../../../apps/cloud/services/core/src/migrate/core/room-access-events";
import { migrate as changeOver } from "../../../apps/cloud/services/core/src/migrate/core/service-account-changeover";
import { toReleaseSchema } from "../../../apps/cloud/services/core/test/service-account-release.test-fixture";
import * as registry from "../../../packages/cloud/src/_internal/registry";
import { aiModelAccess } from "../../../packages/cloud/src/ai/model-access";
import { aiSkills } from "../../../packages/cloud/src/ai/skills";
import { createAdminIdentityRoutes } from "../../../packages/cloud/src/api/admin-identity";
import { createObjectServiceAccountRoutes, ObjectServiceAccountSchema } from "../../../packages/cloud/src/api/object-service-accounts";
import { CAPABILITY_PROTOCOL_VERSION, type CapabilityDefinitions } from "../../../packages/cloud/src/contracts/capabilities";
import { bindPlatformClients, createSql, redis, sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import { withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import {
  type AuthContext,
  deleteAccess,
  getEffectivePermission,
  hasPermission,
  type PermissionLevel,
  type RequestAuthority,
} from "../../../packages/cloud/src/server";
import { credentialScopeCeiling } from "../../../packages/cloud/src/server/credential-scope";
import { canUseApp } from "../../../packages/cloud/src/services/app-access";
import { ensureManagedServiceAccount } from "../../../packages/cloud/src/services/object-service-accounts";
import { toPgTextArray } from "../../../packages/cloud/src/services/postgres";
import { resourceEnded } from "../../../packages/cloud/src/services/resource-end";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { endMissingAccounts, startEndingServiceAccounts } from "../../../packages/cloud/src/services/service-account-end";
import {
  accountsWithoutObject,
  type ServiceAccountsBefore,
  takeOverServiceAccounts,
  takeovers,
} from "../../../packages/cloud/src/services/service-account-takeover";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { requireInfraUrl, suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import {
  createTables,
  hooks,
  LIBRARY,
  library,
  libraryProcess,
  METERS,
  meters,
  sensorsBefore,
  shelfAccess,
  shelvesBefore,
  withoutIdleLimit,
} from "./service-account-takeover.test-fixture";

let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  database = await useMigratedDatabase("account_takeover");
  afterAll(() => database!.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

/** Stands in the name of every account from before, as the applications wrote it. */
const TITLE = "Salaries";
const PAST = "2001-02-03T04:05:00Z";
const day = (n: number) => `2026-05-${String(n).padStart(2, "0")}T08:00:00Z`;
const notes = new URL("../../../apps/cloud/docs/docs/en/operations/deployment-upgrades.md", import.meta.url);

/** Only what stands in the database, for an account whose keys a test measures itself. */
type StoredKey = Pick<KeyBefore, "scopes" | "used" | "expires" | "revoked">;
type StoredAccount = Pick<AccountBefore, "grant" | "grantElsewhere" | "disabled" | "client"> & {
  id?: string;
  keys: Record<string, StoredKey>;
};
type Opens = { here: PermissionLevel | "no sign-in"; elsewhere?: PermissionLevel };
type KeyBefore = {
  scopes: (string | null)[];
  used?: string;
  expires?: string;
  revoked?: true;
  /** What the key opens at the object of its account, and at another object where the account has a grant as well. */
  before: Opens;
  after: Opens;
  /** Whether the key keeps the account from before. */
  keeps?: true;
};
type AccountBefore = {
  at: string;
  grant?: PermissionLevel;
  grantElsewhere?: PermissionLevel;
  disabled?: true;
  client?: true;
  keys: Record<string, KeyBefore>;
  after: { name: string; status: string; grant?: PermissionLevel };
};
const NO: Opens = { here: "no sign-in" };
const nothing: Opens = { here: "none" };
const here = (level: PermissionLevel, elsewhere: PermissionLevel = "none"): Opens => ({ here: level, elsewhere });

const shelfAccounts = {
  // One account with several keys, as an application gave each of its objects. Its grant lies in between.
  shared: {
    at: "main",
    grant: "write",
    grantElsewhere: "admin",
    keys: {
      Writer: { scopes: ["write"], used: day(20), before: here("write", "write"), after: here("write"), keeps: true },
      Reader: { scopes: ["read"], used: day(19), before: here("read", "read"), after: here("read") },
      Everything: { scopes: ["admin"], used: day(18), before: here("write", "admin"), after: here("write") },
      "Of this app": { scopes: ["library:read"], before: here("read", "read"), after: here("read") },
      "All of this app": { scopes: ["library:*"], before: here("write", "admin"), after: here("write") },
      "Of another app": { scopes: ["meters:admin"], before: nothing, after: nothing },
      Nothing: { scopes: [], before: nothing, after: nothing },
      "Unknown scope": { scopes: ["export"], before: nothing, after: nothing },
      "Models and more": { scopes: ["ai:inference", "write"], before: nothing, after: NO },
      "Empty element": { scopes: [null, "read"], before: here("read", "read"), after: here("read") },
      Expired: { scopes: ["admin"], used: day(28), expires: PAST, before: NO, after: NO },
      Revoked: { scopes: ["admin"], used: day(27), revoked: true, before: NO, after: NO },
    },
    after: { name: "Writer", status: "active", grant: "write" },
  },
  withClient: {
    at: "main",
    grant: "admin",
    grantElsewhere: "write",
    client: true,
    keys: {
      "Beside a program": { scopes: ["write"], used: day(20), before: here("write", "write"), after: here("write") },
      "Second beside it": { scopes: ["admin"], before: here("admin", "write"), after: here("admin") },
    },
    after: { name: "API key", status: "active", grant: "admin" },
  },
  grantRemoved: {
    at: "main",
    keys: { "Without a grant": { scopes: ["admin"], before: nothing, after: nothing, keeps: true } },
    after: { name: "Without a grant", status: "active" },
  },
  // The key used last reads only, so the account loses what the other key still has.
  lowered: {
    at: "main",
    grant: "admin",
    grantElsewhere: "admin",
    keys: {
      "Reads only": { scopes: ["library:read"], used: day(20), before: here("read", "read"), after: here("read"), keeps: true },
      Manages: { scopes: ["admin"], used: day(2), before: here("admin", "admin"), after: here("admin") },
    },
    after: { name: "Reads only", status: "active", grant: "read" },
  },
  withoutLevel: {
    at: "main",
    grant: "admin",
    grantElsewhere: "admin",
    keys: { "No usable scope": { scopes: ["export"], before: nothing, after: nothing, keeps: true } },
    after: { name: "No usable scope", status: "active" },
  },
  blocked: {
    at: "main",
    grant: "write",
    disabled: true,
    keys: {
      "Blocked one": { scopes: ["admin"], used: day(3), before: NO, after: NO, keeps: true },
      "Blocked two": { scopes: ["read"], before: NO, after: NO },
    },
    after: { name: "Blocked one", status: "disabled", grant: "write" },
  },
  onlyExpired: {
    at: "main",
    grant: "write",
    keys: { "Expired one": { scopes: ["write"], expires: PAST, before: NO, after: NO } },
    after: { name: "Expired one", status: "disabled", grant: "write" },
  },
  sameObject: {
    at: "second",
    grant: "read",
    keys: { Import: { scopes: ["write"], before: here("read"), after: here("read"), keeps: true } },
    after: { name: "Import", status: "active", grant: "read" },
  },
} satisfies Record<string, AccountBefore>;

const sensorAccounts = {
  shared: {
    at: "main",
    keys: {
      Station: { scopes: ["meters:send", "write"], used: day(20), before: here("write"), after: here("write"), keeps: true },
      "Second station": { scopes: ["meters:send"], used: day(2), before: here("write"), after: here("write") },
      "Reads only": { scopes: ["read"], used: day(28), before: nothing, after: NO },
      "Without a scope": { scopes: [], before: nothing, after: NO },
      "Models and more": { scopes: ["ai:inference", "write"], before: nothing, after: NO },
      Expired: { scopes: ["write"], expires: PAST, before: NO, after: NO },
    },
    after: { name: "Station", status: "active" },
  },
  withClient: {
    at: "main",
    client: true,
    keys: { "Beside a program": { scopes: ["write"], before: here("write"), after: here("write") } },
    after: { name: "API key", status: "active" },
  },
  // `library:*` and a scope that only looks like one of its own opened nothing here.
  allEnd: {
    at: "main",
    keys: {
      "Other name": { scopes: ["meters:write"], before: nothing, after: NO },
      Foreign: { scopes: ["library:*"], before: nothing, after: NO },
    },
    after: { name: "API key", status: "disabled" },
  },
} satisfies Record<string, AccountBefore>;

/**
 * Metrics tokens and source keys of Pulse as Cloud 0.102.0 stores them, each with how many permissions its account has.
 * The key opens its object without any of them.
 */
const keysWithoutPermission = [
  { application: "gateway-ops", type: "metrics", scopes: ["metrics:read"] },
  { application: "pulse", type: "pulse_source", scopes: ["pulse:ingest", "write"] },
].flatMap((source) => [
  { ...source, object: "0-none", grants: 0, enters: false },
  { ...source, object: "1-one", grants: 1, enters: false },
  { ...source, object: "2-two", grants: 2, enters: false },
  { ...source, object: "3-only-entry", grants: 0, enters: true },
  { ...source, object: "4-entry-and-one", grants: 1, enters: true },
]);

type Made = { id: string; keys: Record<string, { id: string; token: string }> };

suiteFor(
  "database",
  "valkey",
  "nats",
)("an application takes over the service accounts of its objects", () => {
  let count = 0;
  /** What the query in the update notes finds before the update. */
  let listed: Record<string, unknown>[];
  let person: string;
  let administrator: string;
  const made = { shelves: {} as Record<string, Made>, sensors: {} as Record<string, Made>, withoutPermission: [] as Made[] };
  const shelf = { main: "", second: "", elsewhere: "", old: {} as Record<string, string> };
  const sensor = { main: "", other: "", old: {} as Record<string, string> };

  /** What this application's process would do. */
  const as = async <T>(appId: string, run: () => Promise<T>): Promise<T> => {
    const own = connectionState.connections();
    const spy = spyOn(connectionState, "connections").mockReturnValue({ ...own, appId });
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  };
  const startLibrary = (before: ServiceAccountsBefore = shelvesBefore) =>
    as(LIBRARY, () => takeOverServiceAccounts(library, "shelf", before));
  const startMeters = (before: ServiceAccountsBefore = sensorsBefore) =>
    as(METERS, () => takeOverServiceAccounts(meters, "sensor", before));

  const addShelf = async () => {
    const [id, oldId] = [`shelf-${++count}`, crypto.randomUUID()];
    await sql`INSERT INTO library_shelves (id, old_id) VALUES (${id}, ${oldId})`;
    shelf.old[id] = oldId;
    return id;
  };
  const addSensor = async () => {
    const [id, oldId] = [`sensor-${++count}`, crypto.randomUUID()];
    await sql`INSERT INTO meters_sensors (id, old_id) VALUES (${id}, ${oldId})`;
    sensor.old[id] = oldId;
    return id;
  };
  const addGrant = async (shelfId: string, accountId: string, level: PermissionLevel) => {
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, ${level}) RETURNING id`;
    await sql`INSERT INTO library_access (shelf_id, access_id) VALUES (${shelfId}, ${access!.id}::uuid)`;
  };
  /** An entry in the list of those who may enter an application. */
  const enter = async (appId: string, accountId: string, level: PermissionLevel) => {
    await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES (${appId}, now()) ON CONFLICT DO NOTHING`;
    await sql`WITH granted AS (INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, ${level}) RETURNING id)
      INSERT INTO auth.app_access (app_id, access_id) SELECT ${appId}, id FROM granted`;
  };
  const entryIn = async (appId: string, accountId: string) =>
    (
      await sql<{ permission: PermissionLevel }[]>`SELECT a.permission FROM auth.app_access e JOIN auth.access a ON a.id = e.access_id
        WHERE e.app_id = ${appId} AND a.service_account_id = ${accountId}::uuid`
    ).map((row) => row.permission);
  /** Writes like a release that knows only the columns from before. */
  const addAccount = async ([app, type, objectId]: readonly [string, string, string], account: StoredAccount): Promise<Made> => {
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts (id, name, kind, status, app_id, resource_type, resource_id, created_by)
      VALUES (${account.id ?? crypto.randomUUID()}::uuid, ${`${TITLE} API keys`}, 'resource_bound', ${account.disabled ? "disabled" : "active"},
        ${app}, ${type}, ${objectId}, ${person}::uuid) RETURNING id`;
    const keys: Made["keys"] = {};
    for (const [name, key] of Object.entries(account.keys)) {
      const [prefix, secret] = [
        createHash("md5").update(`${row!.id}${name}`).digest("hex").slice(0, 24),
        createHash("sha256").update(`secret ${++count}`).digest("hex"),
      ];
      const [stored] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash, scopes, last_used_at, expires_at,
          status, revoked_at, created_by)
        VALUES (${row!.id}::uuid, ${name}, 'api_token', ${prefix}, ${`sha256:${createHash("sha256")
          .update(key.scopes.includes("ai:inference") ? `ai:inference:${secret}` : secret)
          .digest("hex")}`},
          (SELECT COALESCE(array_agg(value #>> '{}' ORDER BY at), '{}') FROM jsonb_array_elements(${JSON.stringify(key.scopes)}::text::jsonb) WITH ORDINALITY s(value, at)),
          ${key.used ?? null}::timestamptz, ${key.expires ?? null}::timestamptz, ${key.revoked ? "revoked" : "active"},
          ${key.revoked ? PAST : null}::timestamptz, ${person}::uuid) RETURNING id`;
      keys[name] = { id: stored!.id, token: `cld_${prefix}_${secret}` };
    }
    if (account.client)
      await sql`INSERT INTO oauth.clients (name, redirect_uris, service_account_id) VALUES (${`Program ${++count}`}, '{}', ${row!.id}::uuid)`;
    return { id: row!.id, keys };
  };
  const addShelfAccount = async (shelfId: string, account: StoredAccount) => {
    const added = await addAccount([LIBRARY, "bookcase", shelf.old[shelfId]!], account);
    if (account.grant) await addGrant(shelfId, added.id, account.grant);
    if (account.grantElsewhere) await addGrant(shelf.elsewhere, added.id, account.grantElsewhere);
    return added;
  };

  /** How both applications decide: the grant of the account, lowered by the scopes of the key. */
  const signIn = async (token: string) => {
    const signedIn = await serviceAccountCredentials.authenticateApiToken(token);
    return signedIn && { account: signedIn.serviceAccount, key: signedIn.credential.id, scopes: signedIn.credential.scopes };
  };
  const levelAtShelf = async (token: string, shelfId: string): Promise<PermissionLevel | "no sign-in"> => {
    const signedIn = await signIn(token);
    if (!signedIn) return "no sign-in";
    const { account, scopes } = signedIn;
    // A key for AI models is refused before the application sees the request.
    if (scopes?.includes("ai:inference")) return "none";
    const grant = await getEffectivePermission({
      accessIds: await shelfAccess(sql, shelfId),
      subject: { type: "service_account", serviceAccountId: account.id },
    });
    const ceiling = credentialScopeCeiling({ credentialKind: "api_key", scopes }, LIBRARY);
    return hasPermission(grant, ceiling) ? ceiling : grant;
  };
  /** What a request with this key hands on. */
  const authorityOf = async (token: string): Promise<RequestAuthority> => {
    const signedIn = await signIn(token);
    if (!signedIn) throw new Error("Nobody can sign in with this key");
    const { account, key, scopes } = signedIn;
    return {
      actor: {
        kind: "service_account",
        serviceAccount: account,
        delegatedUser: null,
        credentialId: key,
        scopes: scopes ?? [],
        ...(scopes === null ? { unscoped: true as const } : {}),
      },
      accessSubject: { type: "service_account", serviceAccountId: account.id },
      credentialKind: "api_key",
      scopes: scopes ?? [],
    };
  };
  /** Whether a key may enter an application whose managers keep a list. */
  const enters = async (token: string, appId: string) => canUseApp(await authorityOf(token), { id: appId, access: { kind: "grants" } });
  /** The meters compared the account from before by its old id, and compare the owner now. */
  const levelAtSensor = async (token: string, sensorId: string): Promise<PermissionLevel | "no sign-in"> => {
    const signedIn = await signIn(token);
    if (!signedIn) return "no sign-in";
    const { account, scopes } = signedIn;
    const opened =
      scopes === null || (!scopes.includes("ai:inference") && scopes.some((scope) => ["meters:send", "write", "admin"].includes(scope)));
    const { owner } = account;
    const belongs =
      owner?.kind === "resource" &&
      ((owner.ref.type === `${METERS}.sensor` && owner.ref.id === sensorId) ||
        (owner.ref.type === `${METERS}.meters_probe` && owner.ref.id === sensor.old[sensorId]));
    return opened && belongs ? "write" : "none";
  };
  /** As the release before let them sign in. Core has them wait. A sign-in here does not count as the last use of a key. */
  const beforeTheUpdate = async <T>(run: () => Promise<T>): Promise<T> => {
    const used = await sql<{ id: string; at: string | null }[]>`SELECT id, last_used_at::text AS at FROM auth.service_account_credentials`;
    const waiting = await sql<
      { id: string }[]
    >`UPDATE auth.service_accounts SET status = 'active', awaits_app = false WHERE status = 'waiting' RETURNING id`;
    try {
      return await run();
    } finally {
      for (const { id } of waiting)
        await sql`UPDATE auth.service_accounts SET status = 'waiting', awaits_app = true WHERE id = ${id}::uuid`;
      for (const { id, at } of used)
        await sql`UPDATE auth.service_account_credentials SET last_used_at = ${at}::timestamptz WHERE id = ${id}::uuid`;
    }
  };

  const accountRow = async (id: string) => {
    const [row] = await sql<
      { name: string; status: string; awaits: boolean; owner: string; old: string; managed: string | null; access: string }[]
    >`SELECT name, status, awaits_app AS awaits, owned_by_type || '/' || owned_by_id AS owner, app_id || '.' || resource_type || '/' || resource_id AS old,
        managed_by_app AS managed, account_access AS access FROM auth.service_accounts WHERE id = ${id}::uuid`;
    return row && { ...row };
  };
  const keyRow = async (id: string) => {
    const [row] = await sql<{ account: string; status: string; scopes: string[] | null; hash: string }[]>`
      SELECT service_account_id AS account, status, scopes, secret_hash AS hash FROM auth.service_account_credentials WHERE id = ${id}::uuid`;
    return row && { ...row };
  };
  const grantAt = async (shelfId: string, accountId: string) => {
    const rows = await sql<
      { permission: PermissionLevel }[]
    >`SELECT a.permission FROM library_access s JOIN auth.access a ON a.id = s.access_id
      WHERE s.shelf_id = ${shelfId} AND a.service_account_id = ${accountId}::uuid`;
    expect(rows.length).toBeLessThan(2);
    return rows[0]?.permission;
  };
  /** Every row that the takeover could write, with the transaction that wrote it. */
  const snapshot = async (db: SQL = sql) => {
    const [row] = await db<{ all: unknown }[]>`SELECT jsonb_build_object(
      'accounts', (SELECT jsonb_agg(to_jsonb(a) || jsonb_build_object('written', a.xmin::text) ORDER BY a.id) FROM auth.service_accounts a),
      'keys', (SELECT jsonb_agg(to_jsonb(c) - 'last_used_at' ORDER BY c.id) FROM auth.service_account_credentials c),
      'access', (SELECT jsonb_agg(to_jsonb(x) || jsonb_build_object('written', x.xmin::text) ORDER BY x.id) FROM auth.access x),
      'grants', (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.access_id) FROM library_access g),
      'apps', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.access_id) FROM auth.app_access e),
      'ended', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.type, e.id) FROM auth.ended_resources e),
      'deleted', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM auth.deleted_service_accounts d),
      'audit', (SELECT count(*) FROM audit.events WHERE metadata->>'changeover' = 'true')) AS all`;
    return row!.all;
  };
  const entriesAbout = async (id: string) =>
    (
      await sql<{ action: string; why: string | null; service: string; actor: string | null }[]>`
        SELECT action, metadata->>'why' AS why, metadata->>'service' AS service, actor_user_id::text AS actor FROM audit.events
        WHERE target_id = ${id} AND metadata->>'changeover' = 'true' AND metadata->>'service' <> 'core' ORDER BY created_at, id`
    ).map((row) => ({ ...row }));
  /** A request of a person in the browser, answered in the process of the application. */
  const browse = async (routes: Hono<AuthContext>, appId: string, userId: string, method: string, path: string, body?: unknown) => {
    const request = new Request(`http://cloud.test${path}`, {
      method,
      headers: {
        cookie: `session_token=${await createTestSession(userId)}`,
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        origin: "http://cloud.test",
        "x-forwarded-for": uniqueCallerAddress(),
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return withRequestSql(request, () => as(appId, async () => routes.fetch(request)));
  };
  /** The routes that the library gets from its declaration, for the manager of a shelf. */
  const objectRoutes = new Hono<AuthContext>().route(
    "/api/library/_cloud/service-accounts",
    createObjectServiceAccountRoutes(LIBRARY, library)!,
  );
  const letPersonManage = async (shelfId: string) => {
    const [access] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${person}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO library_access (shelf_id, access_id) VALUES (${shelfId}, ${access!.id}::uuid)`;
    return (method: string, suffix = "", body?: unknown) =>
      browse(objectRoutes, LIBRARY, person, method, `/api/library/_cloud/service-accounts/shelf/${shelfId}${suffix}`, body);
  };
  const adminRoutes = createAdminIdentityRoutes();
  /** The status of an account as an administrator reads or sets it, or the code of the refusal. */
  const status = async (id: string, to?: "active" | "disabled") => {
    const response = await browse(
      adminRoutes,
      "core",
      administrator,
      to ? "PATCH" : "GET",
      `/service-accounts/${id}`,
      to && { status: to },
    );
    const answer = z.object({ status: z.string().optional(), code: z.string().optional() }).parse(await response.json());
    return response.ok ? answer.status : answer.code;
  };
  const wait = (ids: string[]) =>
    sql`UPDATE auth.service_accounts SET status = 'waiting', awaits_app = true WHERE id IN ${sql(ids)}`.execute();
  /** Until somebody waits for a lock, or for one of this kind. */
  const somebodyWaits = async (event?: "advisory") => {
    for (let waiting = false; !waiting; await Bun.sleep(5)) {
      const [row] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND (${event ?? null}::text IS NULL OR wait_event = ${event ?? null})) AS waiting`;
      waiting = row!.waiting;
    }
  };
  /** Accounts of earlier tests whose object is missing stay until the end after a start. A test that counts starts without them. */
  const forgetWaiting = () =>
    sql`DELETE FROM auth.service_accounts WHERE taken_over_at IS NULL AND resource_type IN ('bookcase', 'meters_probe')`.execute();
  const failure = async (run: () => Promise<unknown>): Promise<Error> => {
    try {
      await run();
    } catch (error) {
      if (error instanceof Error) return error;
    }
    throw new Error("It did not fail");
  };

  beforeAll(async () => {
    await toReleaseSchema();
    await createTables();
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES ('takeover', 'local', 'user', 'Mia Muster') RETURNING id`;
    person = row!.id;
    const [admin] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES ('takeover-admin', 'local', 'user', 'Ada Muster', true) RETURNING id`;
    administrator = admin!.id;
    [shelf.main, shelf.second, shelf.elsewhere] = [await addShelf(), await addShelf(), await addShelf()];
    [sensor.main, sensor.other] = [await addSensor(), await addSensor()];
    for (const [name, account] of Object.entries<AccountBefore>(shelfAccounts))
      made.shelves[name] = await addShelfAccount(account.at === "main" ? shelf.main : shelf.second, account);
    for (const [name, account] of Object.entries<AccountBefore>(sensorAccounts))
      made.sensors[name] = await addAccount([METERS, "meters_probe", sensor.old[sensor.main]!], account);
    await enter(LIBRARY, made.shelves.sameObject!.id, "read");
    for (const { application, type, object, scopes, grants, enters: own } of keysWithoutPermission) {
      const account = await addAccount([application, type, object], { keys: { Import: { scopes } } });
      made.withoutPermission.push(account);
      for (let n = 0; n < grants; n++)
        await sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${account.id}::uuid, 'read')`;
      if (own) await enter(application, account.id, "read");
    }
    const query = (await Bun.file(notes).text()).match(/```sql\n(SELECT account\.name[^`]*)```/)?.[1];
    if (!query) throw new Error("The update notes have no query for accounts with other access");
    listed = await sql.unsafe<Record<string, unknown>[]>(query);
    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
  }, 120_000);
  afterEach(() => {
    hooks.before = undefined;
  });

  const totals = async (appId: string) => {
    const [row] = await sql<
      Record<string, number>[]
    >`SELECT count(*)::int AS accounts, count(*) FILTER (WHERE status = 'waiting')::int AS waiting,
        count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'disabled')::int AS disabled,
        sum((SELECT count(*) FROM auth.service_account_credentials c WHERE c.service_account_id = a.id AND c.status = 'active'
          AND (c.expires_at IS NULL OR c.expires_at > now())))::int AS "validKeys",
        sum((SELECT count(*) FROM auth.access x WHERE x.service_account_id = a.id))::int AS grants
      FROM auth.service_accounts a WHERE app_id = ${appId} AND managed_by_app IS NULL`;
    return { ...row! };
  };
  const levels = async (which: "before" | "after") => {
    const found: Record<string, Opens> = {};
    const said: Record<string, Opens> = {};
    for (const [name, account] of Object.entries<AccountBefore>(shelfAccounts))
      for (const [key, entry] of Object.entries(account.keys)) {
        const { token } = made.shelves[name]!.keys[key]!;
        const [level, elsewhere] = [
          await levelAtShelf(token, account.at === "main" ? shelf.main : shelf.second),
          await levelAtShelf(token, shelf.elsewhere),
        ];
        found[`${name}: ${key}`] = level === "no sign-in" ? NO : { here: level, elsewhere: elsewhere as PermissionLevel };
        said[`${name}: ${key}`] = entry[which].here === "no sign-in" ? NO : { elsewhere: "none", ...entry[which] };
      }
    for (const [name, account] of Object.entries<AccountBefore>(sensorAccounts))
      for (const [key, entry] of Object.entries(account.keys)) {
        const { token } = made.sensors[name]!.keys[key]!;
        const [level, elsewhere] = [await levelAtSensor(token, sensor.main), await levelAtSensor(token, sensor.other)];
        found[`sensor ${name}: ${key}`] = level === "no sign-in" ? NO : { here: level, elsewhere: elsewhere as PermissionLevel };
        said[`sensor ${name}: ${key}`] = entry[which].here === "no sign-in" ? NO : { elsewhere: "none", ...entry[which] };
      }
    return { found, said };
  };

  test("a stricter transaction, another application and a wrong name change nothing", async () => {
    const before = await snapshot();
    for (const isolation of ["repeatable read", "serializable"]) {
      const strict = createSql({ max: 1, connection: { default_transaction_isolation: isolation } });
      const restore = bindPlatformClients({ sql: strict, redis });
      try {
        await expect(startLibrary()).rejects.toThrow("The takeover of service accounts needs a READ COMMITTED transaction");
      } finally {
        restore();
        await strict.close();
      }
    }
    // The application comes from the process, so the type of another one finds nothing. Neither does its own account.
    const everything = async (_tx: unknown, ids: readonly string[]) => ids.map((id) => ({ before: id, id: null }));
    for (const type of ["meters_probe", `${METERS}.meters_probe`, "cloud.app", "book%", ""])
      await startLibrary({ type, objects: everything });
    await startMeters({ ...sensorsBefore, type: "bookcase", objects: everything });
    expect(await snapshot()).toEqual(before);

    const elsewhere = () => as(LIBRARY, () => takeOverServiceAccounts(meters, "sensor", { ...sensorsBefore, scopes: undefined }));
    await expect(elsewhere()).rejects.toThrow("Without grants name the scopes that opened library.sensor");
    const higher = () => startMeters({ ...sensorsBefore, scopes: { "meters:send": "admin" } });
    await expect(higher()).rejects.toThrow("Without grants every scope of meters.sensor has to give write");
    const undeclared = { types: { shelf: { title: "Shelf", description: "A shelf" } } };
    await expect(as(LIBRARY, () => takeOverServiceAccounts(undeclared, "shelf", shelvesBefore))).rejects.toThrow(
      "declares no serviceAccounts",
    );
    expect(await snapshot()).toEqual(before);
  });

  test("a failure anywhere in a package changes nothing, and names the account and the object without a secret", async () => {
    const before = await snapshot();
    const [{ secret_hash: hash }] = await sql<[{ secret_hash: string }]>`SELECT secret_hash FROM auth.service_account_credentials LIMIT 1`;

    hooks.before = (what) => {
      if (what === "objects") throw new Error("The table of the shelves is locked");
    };
    expect((await failure(startLibrary)).message).toBe(
      "The objects of library.bookcase could not be looked up: The table of the shelves is locked",
    );
    expect(await snapshot()).toEqual(before);

    hooks.before = undefined;
    const objects: ServiceAccountsBefore["objects"] = async (tx, ids) => (await shelvesBefore.objects(tx, ids)).slice(1);
    expect((await failure(() => startLibrary({ ...shelvesBefore, objects }))).message).toMatch(
      /^The application did not say what became of library\.bookcase\/[0-9a-f-]{36}$/,
    );
    // The last answer does not win, whichever it is.
    for (const answers of [
      ["today", null],
      [null, "today"],
    ]) {
      const twice: ServiceAccountsBefore["objects"] = async (_tx, ids) => ids.flatMap((before) => answers.map((id) => ({ before, id })));
      expect((await failure(() => startLibrary({ ...shelvesBefore, objects: twice }))).message).toMatch(
        /^The application gave different answers for library\.bookcase\/[0-9a-f-]{36}$/,
      );
    }
    const invalid: ServiceAccountsBefore["objects"] = async (_tx, ids) => ids.map((id) => ({ before: id, id: "" }));
    expect((await failure(() => startLibrary({ ...shelvesBefore, objects: invalid }))).message).toContain("is no reference to an object");
    expect(await snapshot()).toEqual(before);

    // The first grant that the application writes, and the last one, when every other account has its new state.
    for (const failing of [1, 15]) {
      let writes = 0;
      hooks.before = async (what) => {
        if (what === "write" && ++writes === failing) {
          await sql`SELECT ${hash}::int`;
        }
      };
      const error = await failure(startLibrary);
      expect(error.message).toMatch(/^Service account [0-9a-f-]{36} at library\.bookcase\/[0-9a-f-]{36} could not be taken over: /);
      expect(`${Bun.inspect(error)} ${Bun.inspect(error.cause)}`).not.toContain(hash);
      expect(await snapshot()).toEqual(before);
    }
  }, 30_000);

  test("every key opens what the lower one of its grant and its scopes allowed, and never more", async () => {
    const before = await beforeTheUpdate(() => levels("before"));
    expect(before.found).toEqual(before.said);
    expect(await totals(LIBRARY)).toEqual({ accounts: 8, waiting: 6, active: 0, disabled: 2, validKeys: 19, grants: 12 });
    expect(await totals(METERS)).toEqual({ accounts: 3, waiting: 3, active: 0, disabled: 0, validKeys: 8, grants: 0 });
    for (const token of [made.shelves.shared!.keys.Writer!.token, made.sensors.shared!.keys.Station!.token])
      expect(await signIn(token)).toBeNull();
    // A shelf of its own and an account of the application itself stand beside them.
    const beside = { type: "library.shelf", id: shelf.main };
    const managed = await as(LIBRARY, () => ensureManagedServiceAccount({ owner: beside, for: beside, name: "Index" }));
    if (!managed.ok) throw new Error(managed.error.message);
    const managedBefore = await accountRow(managed.data.id);

    await startLibrary();
    // The meters still wait: each application answers for its own accounts only.
    expect(await accountRow(made.sensors.shared!.id)).toMatchObject({ status: "waiting", awaits: true });
    await startMeters();

    const after = await levels("after");
    expect(after.found).toEqual(after.said);
    expect(await totals(LIBRARY)).toEqual({ accounts: 20, waiting: 0, active: 17, disabled: 3, validKeys: 18, grants: 16 });
    expect(await totals(METERS)).toEqual({ accounts: 5, waiting: 0, active: 4, disabled: 1, validKeys: 3, grants: 0 });
    expect(await accountRow(managed.data.id)).toEqual(managedBefore);
  }, 30_000);

  test("every key that goes on has an account of its own, and a shared account stays with its OAuth clients or else with the key used last", async () => {
    const [{ secrets }] = await sql<
      [{ secrets: number }]
    >`SELECT count(DISTINCT secret_hash)::int AS secrets FROM auth.service_account_credentials`;
    expect(secrets).toBeGreaterThan(20);
    for (const [group, accounts, ref] of [
      [
        "shelves",
        shelfAccounts as Record<string, AccountBefore>,
        (at: string) => `library.shelf/${at === "main" ? shelf.main : shelf.second}`,
      ],
      ["sensors", sensorAccounts as Record<string, AccountBefore>, () => `meters.sensor/${sensor.main}`],
    ] as const) {
      for (const [name, account] of Object.entries(accounts)) {
        const { id, keys } = made[group][name]!;
        const row = (await accountRow(id))!;
        expect({ of: name, ...row }).toMatchObject({
          of: name,
          name: account.after.name,
          status: account.after.status,
          awaits: false,
          owner: ref(account.at),
          old: ref(account.at),
          managed: null,
          access: "own",
        });
        if (group === "shelves") {
          expect({ of: name, level: await grantAt(account.at === "main" ? shelf.main : shelf.second, id) }).toEqual({
            of: name,
            level: account.after.grant,
          });
          expect({ of: name, level: await grantAt(shelf.elsewhere, id) }).toEqual({ of: name, level: undefined });
        }
        const accountsOfLiveKeys: string[] = [];
        for (const [keyName, key] of Object.entries(account.keys)) {
          const stored = (await keyRow(keys[keyName]!.id))!;
          expect({ of: keyName, scopes: stored.scopes }).toEqual({ of: keyName, scopes: null });
          const live = !key.revoked && !key.expires;
          const ends = key.after.here === "no sign-in" && !account.disabled;
          expect({ of: keyName, status: stored.status }).toEqual({
            of: keyName,
            status: key.revoked || (live && ends) ? "revoked" : "active",
          });
          if (!live || ends) {
            expect({ of: keyName, account: stored.account }).toEqual({ of: keyName, account: id });
            expect(await entriesAbout(keys[keyName]!.id)).toEqual(
              live
                ? [
                    {
                      action: "service_account_credential.revoke",
                      why: key.scopes.includes("ai:inference") ? "It only opened AI models" : "Its scopes did not open the object",
                      service: group === "shelves" ? LIBRARY : METERS,
                      actor: null,
                    },
                  ]
                : [],
            );
            continue;
          }
          accountsOfLiveKeys.push(stored.account);
          expect({ of: keyName, keeps: stored.account === id }).toEqual({ of: keyName, keeps: key.keeps === true });
          if (key.keeps) continue;
          const own = (await accountRow(stored.account))!;
          expect(own).toEqual({ ...row, name: keyName });
          expect(await entriesAbout(stored.account)).toEqual([
            { action: "service_account.create", why: null, service: group === "shelves" ? LIBRARY : METERS, actor: null },
          ]);
        }
        expect(new Set(accountsOfLiveKeys).size).toBe(accountsOfLiveKeys.length);
        const entries = (await entriesAbout(id)).map((entry) => entry.action);
        // An account without a valid key was disabled by Core already.
        const waited = !account.disabled && Object.values(account.keys).some((key) => !key.revoked && !key.expires);
        const disabledNow = waited && account.after.status === "disabled";
        const removed = account.grantElsewhere !== undefined;
        expect({ of: name, entries }).toEqual({
          of: name,
          entries: [...(removed ? ["service_account.update"] : []), ...(disabledNow ? ["service_account.disable"] : [])],
        });
      }
    }
    const [clients] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oauth.clients
      WHERE service_account_id IN (${made.shelves.withClient!.id}::uuid, ${made.sensors.withClient!.id}::uuid)`;
    expect(clients!.n).toBe(2);
  });

  test("the query in the update notes lists exactly the accounts that lose access", async () => {
    const shelves = Object.entries<AccountBefore>(shelfAccounts);
    const withMore = shelves.filter(([, account]) => account.grantElsewhere);
    expect(withMore).toHaveLength(4);
    // An account whose single permission is the one at its own object keeps it.
    expect(shelves.filter(([, account]) => account.grant && !account.grantElsewhere)).toHaveLength(3);
    const name = `${TITLE} API keys`;
    const expected = [
      ...withMore.map(([, { at }]) => ({
        name,
        application: LIBRARY,
        type: "bookcase",
        object: shelf.old[at === "main" ? shelf.main : shelf.second]!,
        grants: 2,
      })),
      ...keysWithoutPermission
        .filter(({ grants }) => grants > 0)
        .map(({ application, type, object, grants }) => ({ name, application, type, object, grants })),
    ].sort((a, b) => a.application.localeCompare(b.application));
    expect(listed.map((row) => ({ ...row }))).toEqual(expected);

    const point = {
      protocolVersion: CAPABILITY_PROTOCOL_VERSION,
      types: {
        point: {
          title: "Point",
          description: "Where values arrive or leave",
          serviceAccounts: { levels: ["write"], authorize: async (_tx, { id }) => ok({ id, level: "admin" }) },
        },
      },
    } satisfies CapabilityDefinitions;
    for (const { application, type, scopes } of new Map(keysWithoutPermission.map((key) => [key.application, key])).values())
      await as(application, () =>
        takeOverServiceAccounts(point, "point", {
          type,
          objects: async (_tx, ids) => ids.map((id) => ({ before: id, id })),
          scopes: Object.fromEntries(scopes.map((scope) => [scope, "write"])),
        }),
      );
    // The takeover removed as many as the query says, and nothing from any other account.
    const removed = await sql<{ id: string; grants: number }[]>`
      SELECT target_id AS id, (metadata->>'removedGrants')::int AS grants FROM audit.events
      WHERE action = 'service_account.update' AND metadata->>'removedGrants' IS NOT NULL`;
    const expectedRemoved = [
      // The one at its own object is not removed.
      ...withMore.map(([key]) => ({ id: made.shelves[key]!.id, grants: 1 })),
      ...keysWithoutPermission
        .map(({ grants }, index) => ({ id: made.withoutPermission[index]!.id, grants }))
        .filter(({ grants }) => grants),
    ];
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    expect(removed.map((row) => ({ ...row })).sort(byId)).toEqual(expectedRemoved.sort(byId));
    for (const [index, { application, enters: own }] of keysWithoutPermission.entries())
      expect(await entryIn(application, made.withoutPermission[index]!.id)).toEqual(own ? ["read"] : []);
  });

  test("no name keeps the title that the application put into it, and no entry holds a secret", async () => {
    expect(await sql`SELECT name FROM auth.service_accounts WHERE strpos(name, ${TITLE}) > 0`).toHaveLength(0);
    const entries = JSON.stringify(
      await sql`SELECT * FROM audit.events WHERE metadata->>'changeover' = 'true' AND metadata->>'service' <> 'core'`,
    );
    expect(entries).not.toContain(TITLE);
    expect(entries).not.toContain("sha256:");
    for (const { keys } of [...Object.values(made.shelves), ...Object.values(made.sensors)])
      for (const { token } of Object.values(keys)) for (const part of token.split("_").slice(1)) expect(entries).not.toContain(part);
  });

  test("a second start writes nothing, also after a manager changed the grant", async () => {
    const { id } = made.shelves.shared!;
    await sql`UPDATE auth.access SET permission = 'admin' WHERE service_account_id = ${id}::uuid
      AND id IN (SELECT access_id FROM library_access WHERE shelf_id = ${shelf.main})`;
    const before = await snapshot();
    await startLibrary();
    await startMeters();
    expect(await snapshot()).toEqual(before);
    expect(await levelAtShelf(made.shelves.shared!.keys.Writer!.token, shelf.main)).toBe("admin");
  });

  test("an administrator goes on blocking and enabling the accounts, and nobody else ends a block", async () => {
    const id = await addShelf();
    const { id: accountId, keys } = await addShelfAccount(id, {
      grant: "write",
      keys: {
        One: { scopes: ["admin"], used: day(3) },
        Two: { scopes: ["read"] },
        Models: { scopes: ["ai:inference"] },
        Old: { scopes: ["read"], expires: PAST },
      },
    });
    /** What the lists of keys say about each of them. */
    const states = async () => {
      const said = await Promise.all(["One", "Two", "Models", "Old"].map((name) => serviceAccountCredentials.getOverview(keys[name]!)));
      return said.map((key) => key?.state);
    };
    await sql`UPDATE auth.service_accounts SET status = 'waiting', awaits_app = true WHERE id = ${accountId}::uuid`;
    expect(await states()).toEqual(["account_waiting", "account_waiting", "account_waiting", "expired"]);
    expect(await status(accountId, "active")).toBe("SERVICE_ACCOUNT_WAITING");
    expect(await status(accountId, "disabled")).toBe("disabled");
    expect(await status(accountId, "active")).toBe("waiting");
    expect(await status(accountId, "disabled")).toBe("disabled");
    expect(await states()).toEqual(["account_disabled", "account_disabled", "account_disabled", "expired"]);
    await startLibrary();
    expect(await states()).toEqual(["account_disabled", "account_disabled", "revoked", "expired"]);

    const second = (await keyRow(keys.Two!.id))!.account;
    expect(second).not.toBe(accountId);
    // The manager of the shelf sees the block and cannot get around it with another key of the account.
    const manage = await letPersonManage(id);
    const listed = z.object({ items: z.array(ObjectServiceAccountSchema) }).parse(await (await manage("GET")).json());
    expect(listed.items.map((item) => item.status)).toEqual(["disabled", "disabled"]);
    expect((await manage("POST", `/${accountId}/key/${keys.One!.id}/replace`, {})).ok).toBe(false);
    expect((await manage("PATCH", `/${accountId}`, { status: "active" })).ok).toBe(false);
    expect(await accountRow(accountId)).toMatchObject({ status: "disabled" });

    for (const account of [accountId, second]) {
      expect(await status(account)).toBe("disabled");
      expect(await status(account, "active")).toBe("active");
    }
    expect([await levelAtShelf(keys.One!.token, id), await levelAtShelf(keys.Two!.token, id)]).toEqual(["write", "read"]);
    expect(await states()).toEqual(["active", "active", "revoked", "expired"]);
    expect(await status(second, "disabled")).toBe("disabled");
    expect([await levelAtShelf(keys.One!.token, id), await levelAtShelf(keys.Two!.token, id)]).toEqual(["write", "no sign-in"]);
    expect(await states()).toEqual(["active", "account_disabled", "revoked", "expired"]);
    await sql`UPDATE auth.service_account_credentials SET expires_at = ${PAST}::timestamptz WHERE id = ${keys.One!.id}::uuid`;
    expect(await states()).toEqual(["expired", "account_disabled", "revoked", "expired"]);

    // The end of an object deletes its accounts. The database refuses a disabled one that is still there as well.
    await sql`INSERT INTO auth.ended_resources (type, id) VALUES ('library.shelf', ${id})`;
    expect(await status(second, "active")).toBe("SERVICE_ACCOUNT_OBJECT_ENDED");
    expect(await status(second)).toBe("disabled");
    expect(await signIn(keys.Two!.token)).toBeNull();

    // The takeover ended all its keys. Enabled, it still opens nothing.
    const ended = made.sensors.allEnd!;
    expect(await status(ended.id)).toBe("disabled");
    expect(await status(ended.id, "active")).toBe("active");
    for (const { token } of Object.values(ended.keys)) expect(await signIn(token)).toBeNull();
  });

  test("the declared routes list the accounts with their level, and replace a key", async () => {
    const send = await letPersonManage(shelf.second);
    const { id, keys } = made.shelves.sameObject!;
    const listed = z.object({ items: z.array(ObjectServiceAccountSchema) }).parse(await (await send("GET")).json());
    expect(listed.items).toMatchObject([
      { id, name: "Import", level: "read", status: "active", managedBy: null, key: { id: keys.Import!.id } },
    ]);

    const replaced = await send("POST", `/${id}/key/${keys.Import!.id}/replace`, {});
    const { key } = z.object({ key: z.object({ token: z.string() }) }).parse(await replaced.json());
    expect(replaced.status).toBe(201);
    expect(await levelAtShelf(key.token, shelf.second)).toBe("read");
    expect(await signIn(keys.Import!.token)).toBeNull();
    expect((await send("DELETE", `/${id}`)).status).toBe(200);
    expect(await signIn(key.token)).toBeNull();
  });

  test("the older columns name the object of today as well, and nothing moves the account back", async () => {
    const { id } = made.shelves.shared!;
    const today = `library.shelf/${shelf.main}`;
    for (const type of ["library.bookcase", "library.other", "meters.sensor", "cloud.app"])
      expect(
        (
          await failure(() =>
            sql`UPDATE auth.service_accounts SET owned_by_type = ${type}, owned_by_id = 'x' WHERE id = ${id}::uuid`.execute(),
          )
        ).message,
      ).toContain("service_accounts_facts_check");
    await sql`UPDATE auth.service_accounts SET name = 'New name' WHERE id = ${id}::uuid`;
    expect(await accountRow(id)).toMatchObject({ name: "New name", owner: today, old: today });
    // Core runs its migration again at every start.
    await migrateAuth();
    await changeOver();
    expect(await accountRow(id)).toMatchObject({ status: "active", owner: today, old: today });
  });

  describe("accounts that the application created the old way since", () => {
    const createOldWay = async (
      binding: { appId: string; resourceType: string; resourceId: string },
      ...keys: [name: string, scopes: string[]][]
    ) => {
      const account = await serviceAccounts.getOrCreateResourceBound({ ...binding, name: `${TITLE} API keys`, createdBy: person });
      if (!account.ok) throw new Error(account.error.message);
      const actor = (await loadCurrentUser({ userId: person }))!;
      const tokens: string[] = [];
      for (const [name, scopes] of keys) {
        const key = await serviceAccountCredentials.createResourceApiToken({ serviceAccountId: account.data.id, actor, name, scopes });
        if (!key.ok) throw new Error(key.error.message);
        tokens.push(key.data.token);
      }
      return { id: account.data.id, tokens };
    };

    test("are taken over at the next start, and only they", async () => {
      const id = await addShelf();
      const { id: accountId, tokens } = await createOldWay(
        { appId: LIBRARY, resourceType: "bookcase", resourceId: shelf.old[id]! },
        ["Import", ["read"]],
        ["Export", ["admin"]],
      );
      await addGrant(id, accountId, "write");
      expect([await levelAtShelf(tokens[0]!, id), await levelAtShelf(tokens[1]!, id)]).toEqual(["read", "write"]);
      const untouched = await accountRow(made.shelves.shared!.id);
      await startLibrary();
      expect([await levelAtShelf(tokens[0]!, id), await levelAtShelf(tokens[1]!, id)]).toEqual(["read", "write"]);
      expect(await accountRow(accountId)).toMatchObject({ name: "Export", status: "active", owner: `library.shelf/${id}` });
      expect(await accountRow(made.shelves.shared!.id)).toEqual(untouched);
    });

    test("also under a name of the type that stayed, beside accounts that people created in the new way", async () => {
      const id = await addShelf();
      const before: ServiceAccountsBefore = {
        type: "shelf",
        objects: async (_tx, ids) => ids.map((known) => ({ before: known, id: known })),
      };
      const { id: old, tokens } = await createOldWay({ appId: LIBRARY, resourceType: "shelf", resourceId: id }, ["Import", ["read"]]);
      await addGrant(id, old, "admin");
      const [created] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Two\nlines', 'resource_bound', ${LIBRARY}, 'shelf', ${id}) RETURNING id`;
      await sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash, scopes)
        VALUES (${created!.id}::uuid, 'Its key', 'api_token', ${"b".repeat(24)}, 'sha256:x', NULL)`;
      await addGrant(id, created!.id, "admin");
      const newWay = await accountRow(created!.id);
      await startLibrary(before);
      expect(await levelAtShelf(tokens[0]!, id)).toBe("read");
      expect(await accountRow(old)).toMatchObject({ name: "Import", owner: `library.shelf/${id}` });
      expect(await accountRow(created!.id)).toEqual(newWay);
      expect(await grantAt(id, created!.id)).toBe("admin");
      const after = await snapshot();
      await startLibrary(before);
      expect(await snapshot()).toEqual(after);
    });

    test("a key in the order of Spaces and Notebooks never raises the access of a key that is there", async () => {
      type Binding = { appId: string; resourceType: string; resourceId: string };
      const find = async (binding: Binding) => (await serviceAccounts.getByResource(binding))?.id;
      /** An older container of the application has its own copy. This is the one of cloud-v0.102.0. */
      const findOlder = async (binding: Binding) => {
        const [row] = await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts
          WHERE kind = 'resource_bound' AND app_id = ${binding.appId} AND resource_type = ${binding.resourceType}
            AND resource_id = ${binding.resourceId} ORDER BY created_at ASC LIMIT 1`;
        return row?.id;
      };
      /** Finds or creates the account, raises its grant to the level of the new key, and creates the key last. */
      const addKey = async (shelfId: string, binding: Binding, level: "read" | "write" | "admin", lookUp: typeof find) => {
        let account = await lookUp(binding);
        if (!account) {
          const created = await serviceAccounts.createResourceBound({ ...binding, name: `${TITLE} API keys`, createdBy: person });
          if (!created.ok) throw new Error(created.error.message);
          account = created.data.id;
        }
        const known = await grantAt(shelfId, account);
        if (!known) await addGrant(shelfId, account, level);
        else
          await sql`UPDATE auth.access SET permission = ${level} WHERE service_account_id = ${account}::uuid
            AND id IN (SELECT access_id FROM library_access WHERE shelf_id = ${shelfId})`;
        const actor = (await loadCurrentUser({ userId: person }))!;
        const key = await serviceAccountCredentials.createResourceApiToken({
          serviceAccountId: account,
          actor,
          name: level,
          scopes: [level],
        });
        if (!key.ok) throw new Error(key.error.message);
        return key.data.token;
      };
      const sameName: ServiceAccountsBefore = {
        type: "shelf",
        objects: async (_tx, ids) => ids.map((known) => ({ before: known, id: known })),
      };
      for (const [lookUp, resourceType, start] of [
        [find, "bookcase", shelvesBefore],
        [findOlder, "bookcase", shelvesBefore],
        // The type and the id stay the same, so only the function of today can tell the accounts apart.
        [find, "shelf", sameName],
      ] as const) {
        const id = await addShelf();
        const binding = { appId: LIBRARY, resourceType, resourceId: resourceType === "shelf" ? id : shelf.old[id]! };
        const first = await addKey(id, binding, "read", lookUp);
        await startLibrary(start);
        const second = await addKey(id, binding, "admin", lookUp);
        expect([await levelAtShelf(first, id), await levelAtShelf(second, id)]).toEqual(["read", "admin"]);
        await startLibrary(start);
        expect([await levelAtShelf(first, id), await levelAtShelf(second, id)]).toEqual(["read", "admin"]);

        // Also at an object whose only account is blocked.
        const blocked = (await signIn(first))!.account.id;
        await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE owned_by_type = 'library.shelf' AND owned_by_id = ${id}`;
        const third = await addKey(id, binding, "write", lookUp);
        expect([await levelAtShelf(first, id), await levelAtShelf(third, id)]).toEqual(["no sign-in", "write"]);
        expect(await grantAt(id, blocked)).toBe("read");
      }
    });

    test("two containers that start at the same time take every account over once", async () => {
      const waiting = [];
      for (let n = 0; n < 12; n++) {
        const id = await addShelf();
        waiting.push({
          shelf: id,
          ...(await addShelfAccount(id, {
            grant: "write",
            keys: { One: { scopes: ["write"] }, Two: { scopes: ["read"] }, Three: { scopes: ["admin"] } },
          })),
        });
      }
      const [{ accounts }] = await sql<[{ accounts: number }]>`SELECT count(*)::int AS accounts FROM auth.service_accounts`;
      await Promise.all([startLibrary(), startLibrary(), startLibrary()]);
      const [now] = await sql<{ accounts: number }[]>`SELECT count(*)::int AS accounts FROM auth.service_accounts`;
      expect(now!.accounts).toBe(accounts + 24);
      for (const { shelf: id, keys } of waiting) {
        expect(await Promise.all(["One", "Two", "Three"].map((name) => levelAtShelf(keys[name]!.token, id)))).toEqual([
          "write",
          "read",
          "write",
        ]);
        const [{ entries }] = await sql<
          [{ entries: number }]
        >`SELECT count(*)::int AS entries FROM auth.service_accounts WHERE owned_by_id = ${id}`;
        expect(entries).toBe(3);
      }
    }, 30_000);
  });

  test("the log says how much there is to do and when it is done, without a name or an id", async () => {
    await forgetWaiting();
    const id = await addShelf();
    const { id: accountId } = await addShelfAccount(id, {
      grant: "write",
      grantElsewhere: "read",
      keys: { Import: { scopes: ["write"] } },
    });
    await addGrant(shelf.second, accountId, "admin");
    await enter(LIBRARY, accountId, "read");
    await enter(METERS, accountId, "read");
    const gone = await addShelf();
    for (const key of ["Export", "Backup"]) await addShelfAccount(gone, { keys: { [key]: { scopes: ["read"] } } });
    await sql`DELETE FROM library_shelves WHERE id = ${gone}`;
    const lines: unknown[][] = [];
    const log = spyOn(console, "log").mockImplementation((...line: unknown[]) => void lines.push(line));
    const now = performance.now.bind(performance);
    let later = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => now() + later);
    const slow: ServiceAccountsBefore = {
      ...shelvesBefore,
      objects: async (tx, ids) => {
        later += 40_000;
        return shelvesBefore.objects(tx, ids);
      },
    };
    try {
      await startLibrary(slow);
      await startLibrary(slow);
    } finally {
      clock.mockRestore();
      log.mockRestore();
    }
    const own = lines.filter(([prefix]) => String(prefix).includes("service-account-takeover"));
    expect(own.map((line) => line.slice(1))).toEqual([
      [expect.stringMatching(/can take minutes\. A restart does no harm/), { type: "library.shelf", accounts: 3 }],
      ["Still taking over service accounts from before", { type: "library.shelf", done: 3, accounts: 3 }],
      ["Took over service accounts from before", { type: "library.shelf", accounts: 1, removedGrants: 3, objectMissing: 2, seconds: 40 }],
      [expect.stringMatching(/can take minutes/), { type: "library.shelf", accounts: 2 }],
      ["Still taking over service accounts from before", { type: "library.shelf", done: 2, accounts: 2 }],
      ["Took over service accounts from before", { type: "library.shelf", accounts: 0, removedGrants: 0, objectMissing: 2, seconds: 40 }],
    ]);
    const [entry] = await sql<{ metadata: Record<string, unknown> }[]>`SELECT metadata FROM audit.events
      WHERE target_id = ${accountId} AND action = 'service_account.update' AND metadata->>'service' = ${LIBRARY}`;
    expect(entry!.metadata).toMatchObject({ serviceAccountId: accountId, removedGrants: 3, highestRemovedLevel: "admin" });
    for (const word of [TITLE, "Import", "Export", accountId, id, shelf.old[id]!, gone, shelf.old[gone]!])
      expect(JSON.stringify(own)).not.toContain(word);
  });

  test.each([
    ["names", shelvesBefore, LIBRARY],
    ["does not name", { ...shelvesBefore, scopes: undefined }, null],
  ] as const)("a key keeps its level in an application that %s the scopes with its own name", async (_, before, ownName) => {
    const named = ownName !== null;
    const expected: [scopes: string[], level: PermissionLevel][] = [
      [["read", "library:admin"], named ? "admin" : "read"],
      [["library:admin", "read"], named ? "admin" : "read"],
      [["read", "library:*"], named ? "admin" : "read"],
      [["library:*", "read"], named ? "admin" : "read"],
      [["library:admin"], named ? "admin" : "none"],
      [["library:*"], named ? "admin" : "none"],
    ];
    const keys = [];
    for (const [scopes, level] of expected) {
      const id = await addShelf();
      const added = await addShelfAccount(id, { grant: "admin", keys: { Import: { scopes } } });
      // What this application allowed until now, with a grant to manage the object.
      expect({ scopes, level: credentialScopeCeiling({ credentialKind: "api_key", scopes }, ownName) }).toEqual({ scopes, level });
      keys.push({ id, scopes, level, token: added.keys.Import!.token });
    }
    await startLibrary(before);
    for (const { id, scopes, level, token } of keys) expect({ scopes, level: await levelAtShelf(token, id) }).toEqual({ scopes, level });
  });

  describe("a public share", () => {
    const share = async (level: PermissionLevel) => {
      const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (permission) VALUES (${level}) RETURNING id`;
      return access!.id;
    };

    test.each(["read", "write", "admin"] as const)("of %s lets a key from before read, and never more", async (level) => {
      const id = await addShelf();
      const publicShare = await share(level);
      await sql`INSERT INTO library_access (shelf_id, access_id) VALUES (${id}, ${publicShare}::uuid)`;
      const reads = await addShelfAccount(id, {
        grant: "read",
        keys: { Kept: { scopes: ["read"], used: day(3) }, Split: { scopes: ["read"] }, Unusable: { scopes: ["export"] } },
      });
      const withoutGrant = await addShelfAccount(id, {
        keys: { Reader: { scopes: ["read"] }, Writer: { scopes: ["write"], used: day(2) } },
      });
      const writes = await addShelfAccount(id, { grant: "write", keys: { Import: { scopes: ["write"] } } });
      await startLibrary();

      const keys = {
        kept: reads.keys.Kept!,
        split: reads.keys.Split!,
        unusable: reads.keys.Unusable!,
        "reader without a grant": withoutGrant.keys.Reader!,
        "writer without a grant": withoutGrant.keys.Writer!,
        "writer with a grant": writes.keys.Import!,
      };
      const levels = async () => {
        const found: Record<string, unknown> = {};
        for (const [name, { token }] of Object.entries(keys)) found[name] = await levelAtShelf(token, id);
        return found;
      };
      const own = { kept: "read", split: "read", "writer with a grant": "write" };
      expect(await levels()).toEqual({
        ...own,
        unusable: "read",
        "reader without a grant": "read",
        "writer without a grant": "read",
      });

      // A key that wrote only through the public share writes again with a grant of its own.
      const { account } = (await signIn(keys["writer without a grant"].token))!;
      await addGrant(id, account.id, "write");
      expect((await levels())["writer without a grant"]).toBe("write");
      // The takeover gave no account more than its key had, so nothing of the public share stays when it goes.
      await sql`DELETE FROM auth.access WHERE id = ${publicShare}::uuid`;
      expect(await levels()).toEqual({
        ...own,
        unusable: "none",
        "reader without a grant": "none",
        "writer without a grant": "write",
      });
    });
  });

  describe("an account has access only at its own object, and it can still enter its own application", () => {
    /** An object of another application, with grants in a table that the library does not know. */
    const noteGrants = async () => {
      await sql`CREATE TABLE IF NOT EXISTS meters_note_access (access_id uuid NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE)`;
      return (await sql<{ access_id: string }[]>`SELECT access_id FROM meters_note_access`).map((row) => row.access_id);
    };
    const addNoteGrant = async (accountId: string, level: PermissionLevel) => {
      await noteGrants();
      await sql`WITH granted AS (INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, ${level}) RETURNING id)
        INSERT INTO meters_note_access (access_id) SELECT id FROM granted`;
    };
    const levelAtNote = async (accountId: string) =>
      getEffectivePermission({ accessIds: await noteGrants(), subject: { type: "service_account", serviceAccountId: accountId } });
    /** The library runs and brings a Skill. Nobody may use it yet. */
    const addSkill = async () => {
      const apps = spyOn(registry, "listApps").mockResolvedValue([
        {
          id: LIBRARY,
          name: "Library",
          description: "Shelves",
          icon: "ti ti-books",
          routes: [],
          baseUrl: "http://library.invalid",
          access: { kind: "signedIn" },
        },
      ]);
      const user = (await loadCurrentUser({ userId: person }))!;
      const author: RequestAuthority = {
        actor: { kind: "user", user },
        accessSubject: { type: "user", userId: person },
        credentialKind: "session",
        scopes: [],
      };
      const name = `sort-shelves-${++count}`;
      const skill = await aiSkills.create({ subject: author, name, description: "Sorts a shelf.", instructions: "Sort it." }, author);
      await sql`INSERT INTO ai.app_skills (key, app_id, app_name, name, skill_id, available)
        VALUES (${`app:${LIBRARY}/${name}`}, ${LIBRARY}, 'Library', ${name}, ${skill.id}::uuid, true)`;
      return { id: skill.id, [Symbol.dispose]: () => apps.mockRestore() };
    };
    const readsSkill = async (token: string, skillId: string) => {
      const authority = await authorityOf(token);
      return (await aiSkills.get(skillId, authority, "read", authority)) !== null;
    };
    const SCOPES = [["read"], ["write"], ["admin"], ["library:read"], ["library:*"]];

    test("with every kind of scope, alone or beside other keys, and beside a program", async () => {
      await forgetWaiting();
      using skill = await addSkill();
      await aiSkills.admin.grantAccess(skill.id, { principal: { type: "authenticated" }, permission: "read" });
      const open = await addShelf();
      await sql`WITH granted AS (INSERT INTO auth.access (permission) VALUES ('write') RETURNING id)
        INSERT INTO library_access (shelf_id, access_id) SELECT ${open}, id FROM granted`;
      const other = await addShelf();
      const add = async (account: Pick<StoredAccount, "keys" | "client" | "disabled">, entry: PermissionLevel) => {
        const id = await addShelf();
        const added = await addShelfAccount(id, { grant: "write", ...account });
        await addGrant(other, added.id, "admin");
        await addNoteGrant(added.id, "admin");
        await enter(LIBRARY, added.id, entry);
        await enter(METERS, added.id, entry);
        return { ...added, shelf: id, scopes: Object.fromEntries(Object.entries(account.keys).map(([name, key]) => [name, key.scopes])) };
      };
      const each = Object.fromEntries(SCOPES.map((scopes, index) => [scopes[0]!, { scopes, used: day(index + 1) }]));
      const accounts: Awaited<ReturnType<typeof add>>[] = [];
      for (const [name, key] of Object.entries(each)) accounts.push(await add({ keys: { [name]: key } }, "read"));
      accounts.push(await add({ keys: each }, "admin"));
      const program = await add({ keys: each, client: true }, "admin");
      accounts.push(program);
      const blocked = await add({ keys: each, disabled: true }, "read");
      const states = [];
      for (const appId of [LIBRARY, METERS])
        states.push((await sql`SELECT configured_at FROM auth.app_access_state WHERE app_id = ${appId}`)[0]);

      const opens = async () => {
        const found = [];
        for (const { shelf: own, keys, scopes } of accounts)
          for (const [name, { token }] of Object.entries(keys)) {
            const { account } = (await signIn(token))!;
            found.push({
              scopes: scopes[name]!,
              own: await levelAtShelf(token, own),
              open: await levelAtShelf(token, open),
              other: await levelAtShelf(token, other),
              note: await levelAtNote(account.id),
              library: await enters(token, LIBRARY),
              meters: await enters(token, METERS),
              // Open to everybody who is signed in. No account has a grant of its own there.
              skill: await readsSkill(token, skill.id),
            });
          }
        return found;
      };
      const before = await opens();
      expect(before).toHaveLength(15);
      for (const key of before) expect(key).toMatchObject({ library: true, note: "admin", skill: true });
      await startLibrary();

      const after = await opens();
      expect(after).toEqual(
        before.map(({ scopes }) => ({
          scopes,
          own: ["read", "library:read"].includes(scopes[0]!) ? "read" : "write",
          open: "read",
          other: "none",
          note: "none",
          library: true,
          meters: false,
          skill: true,
        })),
      );
      for (const [index, key] of after.entries()) expect(key.own).toBe(before[index]!.own);
      // The program keeps the account with its level at the object.
      expect({ own: await grantAt(program.shelf, program.id), apps: await entryIn(LIBRARY, program.id) }).toEqual({
        own: "write",
        apps: ["read"],
      });
      const all = await sql<{ id: string; status: string; grants: number }[]>`SELECT a.id, a.status,
          (SELECT count(*)::int FROM auth.access x WHERE x.service_account_id = a.id) AS grants
        FROM auth.service_accounts a WHERE a.owned_by_type = 'library.shelf' AND a.owned_by_id = ANY(${toPgTextArray(
          [...accounts, blocked].map((account) => account.shelf),
        )}::text[])`;
      // Five with one key, five for five keys, six beside the program, and five that stay blocked.
      expect(all).toHaveLength(21);
      expect(all.filter((account) => account.status === "disabled")).toHaveLength(5);
      for (const { id, grants } of all) {
        expect(grants).toBe(2);
        expect(await entryIn(LIBRARY, id)).toEqual(["read"]);
        expect(await entryIn(METERS, id)).toEqual([]);
      }
      const now = [];
      for (const appId of [LIBRARY, METERS])
        now.push((await sql`SELECT configured_at FROM auth.app_access_state WHERE app_id = ${appId}`)[0]);
      expect(now).toEqual(states);
    }, 60_000);

    test("an account that was not in the list of its application does not get into it", async () => {
      const id = await addShelf();
      const { keys } = await addShelfAccount(id, {
        grant: "write",
        grantElsewhere: "write",
        keys: { One: { scopes: ["write"], used: day(2) }, Two: { scopes: ["write"] } },
      });
      await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES (${LIBRARY}, now()) ON CONFLICT DO NOTHING`;
      await startLibrary();
      for (const { token } of Object.values(keys)) {
        expect(await levelAtShelf(token, id)).toBe("write");
        expect(await enters(token, LIBRARY)).toBe(false);
      }
    });

    test("without grants of its own, the application leaves its accounts no grant at all", async () => {
      const id = await addSensor();
      const { id: accountId, keys } = await addAccount([METERS, "meters_probe", sensor.old[id]!], {
        keys: { One: { scopes: ["write"], used: day(2) }, Two: { scopes: ["admin"] } },
      });
      await addGrant(shelf.elsewhere, accountId, "admin");
      await enter(METERS, accountId, "admin");
      await enter(LIBRARY, accountId, "admin");
      await startMeters();
      for (const { token } of Object.values(keys)) {
        expect(await levelAtSensor(token, id)).toBe("write");
        expect(await levelAtShelf(token, shelf.elsewhere)).toBe("none");
        expect({ meters: await enters(token, METERS), library: await enters(token, LIBRARY) }).toEqual({ meters: true, library: false });
      }
    });

    test("access that somebody gives afterwards stays at every further start", async () => {
      const id = await addShelf();
      const { id: accountId, keys } = await addShelfAccount(id, {
        grant: "write",
        grantElsewhere: "admin",
        keys: { One: { scopes: ["write"], used: day(2) }, Two: { scopes: ["write"] } },
      });
      await startLibrary();
      const second = (await keyRow(keys.Two!.id))!.account;
      for (const account of [accountId, second]) {
        expect(await grantAt(shelf.elsewhere, account)).toBeUndefined();
        await addGrant(shelf.elsewhere, account, "write");
        await enter(LIBRARY, account, "admin");
        await enter(METERS, account, "read");
      }
      const before = await snapshot();
      for (let start = 0; start < 2; start++) {
        await startLibrary();
        await startMeters();
      }
      expect(await snapshot()).toEqual(before);
      for (const { token } of Object.values(keys)) expect(await levelAtShelf(token, shelf.elsewhere)).toBe("write");
    });

    test("a grant at a model and at a Skill that somebody gives afterwards works, and stays at every further start", async () => {
      using skill = await addSkill();
      const model = `model-${++count}`;
      const id = await addShelf();
      const { id: accountId, keys } = await addShelfAccount(id, { grant: "write", keys: { One: { scopes: ["write"] } } });
      const { token } = keys.One!;
      const principal = { type: "service_account" as const, serviceAccountId: accountId };
      const grant = async () => {
        await sql.begin(async (tx) => {
          const known = (await tx<{ id: string }[]>`SELECT model_id AS id FROM ai.model_access_resources WHERE model_id <> ${model}`).map(
            (row) => row.id,
          );
          const models = [...known, model].map((modelId) => ({ id: modelId, restricted: false }));
          await aiModelAccess.syncModels(models, [], tx);
          const expectedRevision = (await aiModelAccess.listForAdmin(tx))[model]!.revision;
          await aiModelAccess.syncModels(models, [{ modelId: model, expectedRevision, entries: [{ principal, permission: "read" }] }], tx);
        });
        await aiSkills.admin.grantAccess(skill.id, { principal, permission: "read" });
      };
      const works = async () => ({
        model: (await aiModelAccess.filterModels([{ id: model, modelId: model }], (await authorityOf(token)).accessSubject)).length === 1,
        skill: await readsSkill(token, skill.id),
      });
      await grant();
      await startLibrary();
      expect(await works()).toEqual({ model: false, skill: false });

      await grant();
      expect(await works()).toEqual({ model: true, skill: true });
      const before = await snapshot();
      await startLibrary();
      expect(await snapshot()).toEqual(before);
      expect(await works()).toEqual({ model: true, skill: true });
    });

    test("an account that people created since then keeps all its access, also under the same name of the type", async () => {
      const id = await addShelf();
      const user = (await loadCurrentUser({ userId: person }))!;
      const created = await as(LIBRARY, () =>
        serviceAccountCredentials.createServiceAccountWithKey({
          owner: {
            type: "resource",
            appId: LIBRARY,
            resourceType: "shelf",
            resourceId: id,
            actor: user,
            accessSubject: { type: "user", userId: person },
            authorize: async () => ok(),
          },
          name: "Today",
        }),
      );
      if (!created.ok) throw new Error(created.error.message);
      const today = created.data.credential.serviceAccountId;
      await addGrant(id, today, "write");
      await addGrant(shelf.elsewhere, today, "admin");
      await enter(LIBRARY, today, "admin");
      await enter(METERS, today, "read");
      const old = await addAccount([LIBRARY, "shelf", id], { keys: { Import: { scopes: ["write"] } } });
      const before = await sql`SELECT * FROM auth.access WHERE service_account_id = ${today}::uuid ORDER BY id`;
      expect(before).toHaveLength(4);
      await startLibrary();
      await startLibrary({ type: "shelf", objects: async (_tx, ids) => ids.map((known) => ({ before: known, id: known })) });
      expect(await accountRow(old.id)).toMatchObject({ name: "Import" });
      expect(await sql`SELECT * FROM auth.access WHERE service_account_id = ${today}::uuid ORDER BY id`).toEqual(before);
    });

    test("a manager who changes the list meanwhile waits for no function of the application, and has the last word", async () => {
      await forgetWaiting();
      const id = await addShelf();
      const { id: accountId, keys } = await addShelfAccount(id, {
        grant: "write",
        keys: { One: { scopes: ["write"], used: day(2) }, Two: { scopes: ["write"] } },
      });
      for (const appId of [LIBRARY, METERS]) await enter(appId, accountId, "read");
      const removes = await sql.reserve();
      let writes = 0;
      hooks.before = async (what) => {
        if (what !== "write") return;
        // As the settings of an application lock its list.
        for (const appId of [LIBRARY, METERS])
          await sql.begin((tx) => tx`SELECT 1 FROM auth.app_access_state WHERE app_id = ${appId} FOR UPDATE NOWAIT`.execute());
        if (++writes !== 2) return;
        await removes`BEGIN`;
        await removes`SELECT 1 FROM auth.app_access_state WHERE app_id = ${LIBRARY} FOR UPDATE`;
        await removes`DELETE FROM auth.access a USING auth.app_access e
          WHERE e.access_id = a.id AND e.app_id = ${LIBRARY} AND a.service_account_id = ${accountId}::uuid`;
      };
      const taking = startLibrary(withoutIdleLimit(shelvesBefore));
      try {
        await somebodyWaits();
      } finally {
        await removes`COMMIT`;
        removes.release();
      }
      await taking;
      expect(writes).toBe(2);
      for (const { token } of Object.values(keys)) {
        expect(await levelAtShelf(token, id)).toBe("write");
        expect(await enters(token, LIBRARY)).toBe(false);
      }
    }, 30_000);
  });

  describe("the number of accounts from before whose object is gone", () => {
    /** The drawers that are there, by their old id. */
    const drawers = new Map<string, string>();
    const drawer = {
      title: "Drawer",
      description: "A drawer of the library",
      serviceAccounts: { levels: ["write"], authorize: async (_tx, { id }) => ok({ id, level: "admin" }) },
    } satisfies NonNullable<CapabilityDefinitions["types"]>[string];
    const both = { ...library, types: { ...library.types, drawer } };
    const drawersBefore: ServiceAccountsBefore = {
      type: "bookcase",
      objects: async (_tx, ids) => ids.map((before) => ({ before, id: drawers.get(before) ?? null })),
      scopes: { write: "write" },
    };
    const takeOverShelves = () => takeOverServiceAccounts(both, "shelf", shelvesBefore);
    const takeOverDrawers = (before = drawersBefore) => takeOverServiceAccounts(both, "drawer", before);

    /** What the start of an application says about these accounts. */
    const reported = async () => {
      const lines: unknown[][] = [];
      const warn = spyOn(console, "warn").mockImplementation((...line: unknown[]) => void lines.push(line));
      try {
        await startEndingServiceAccounts()();
      } finally {
        warn.mockRestore();
      }
      return lines.map((line) => line.slice(1));
    };
    const WAITING = expect.stringMatching(/no longer exists\. They end with their keys in 10 minutes/);
    const unknownBecause = (why: string) => [
      `Cloud cannot say which service accounts from before have lost their object, because the takeover of ${why}. This container ends none of them before its next start. Another container of the application can still end them`,
      { app: LIBRARY },
    ];
    const key = { keys: { Import: { scopes: ["write"] } } };
    const addWaiting = async (oldId: string = crypto.randomUUID()) => {
      const account = await addAccount([LIBRARY, "bookcase", oldId], key);
      await wait([account.id]);
      return account;
    };

    beforeEach(async () => {
      takeovers.length = 0;
      drawers.clear();
      await forgetWaiting();
    });
    afterAll(() => {
      takeovers.length = 0;
    });

    test("counts only those that wait since the conversion, and changes nothing yet", async () => {
      const gone = [await addWaiting(), await addWaiting()];
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${gone[1]!.id}::uuid`;
      // Somebody created this one the old way since then, so its key works although its object is gone.
      const works = await addAccount([LIBRARY, "bookcase", crypto.randomUUID()], key);
      const id = await addShelf();
      const living = await addShelfAccount(id, { grant: "write", ...key });
      await wait([living.id]);
      await startLibrary();
      expect(await levelAtShelf(living.keys.Import!.token, id)).toBe("write");
      const before = await snapshot();
      const lines = await reported();
      expect(lines).toEqual([[WAITING, { type: "library.shelf", accounts: 2 }]]);
      expect(await snapshot()).toEqual(before);
      for (const { keys } of gone) expect(await signIn(keys.Import!.token)).toBeNull();
      expect(await signIn(works.keys.Import!.token)).not.toBeNull();
    });

    test("says nothing if every object is there, or if nobody took over anything", async () => {
      expect(await reported()).toEqual([]);
      await addShelfAccount(await addShelf(), { grant: "write", ...key });
      await startLibrary();
      expect(await reported()).toEqual([]);
    });

    test.each([
      ["library.shelf, library.drawer", async () => [await takeOverShelves(), await takeOverDrawers()]],
      ["library.drawer, library.shelf", async () => [await takeOverDrawers(), await takeOverShelves()]],
      ["library.shelf, library.drawer", () => Promise.all([takeOverShelves(), takeOverDrawers()])],
    ] as const)(
      "counts each account once if two types had the same old name: %s",
      async (type, start) => {
        // More objects than one package takes, so each takeover meets accounts that the other one has not reached yet.
        for (let i = 0; i < 65; i++) {
          const old = crypto.randomUUID();
          drawers.set(old, `today-${old}`);
          await addWaiting(old);
          await wait([(await addShelfAccount(await addShelf(), key)).id]);
        }
        await addWaiting();
        await as(LIBRARY, start);
        expect(await reported()).toEqual([[WAITING, { type, accounts: 1 }]]);
      },
      30_000,
    );

    /** Every way in which Cloud refuses a takeover, and two in which it fails later. */
    const failing: Record<string, [run: () => Promise<void>, why: string]> = {
      "without a declaration": [
        () =>
          takeOverServiceAccounts(
            { types: { ...library.types, drawer: { title: "Drawer", description: "A drawer" } } },
            "drawer",
            drawersBefore,
          ),
        "library.drawer failed: The type library.drawer declares no serviceAccounts",
      ],
      "with the name of a type of today": [
        () => takeOverDrawers({ ...drawersBefore, type: "shelf" }),
        'library.drawer failed: The accounts of library.drawer cannot come from "shelf", because that is another type of library today. Check `type`: it is the resourceType with which library created the accounts of library.drawer',
      ],
      "with a scope of another level": [
        () => takeOverDrawers({ ...drawersBefore, scopes: { write: "admin" } }),
        "library.drawer failed: Without grants every scope of library.drawer has to give write, the level that the type declares",
      ],
      "without scopes": [
        () => takeOverDrawers({ ...drawersBefore, scopes: undefined }),
        "library.drawer failed: Without grants name the scopes that opened library.drawer. All other keys end.",
      ],
      "with a lookup that throws": [
        () => takeOverDrawers({ ...drawersBefore, objects: async () => Promise.reject(new Error("The drawers cannot be read")) }),
        "library.drawer failed: The objects of library.bookcase could not be looked up: The drawers cannot be read",
      ],
      "with a lookup that leaves out an id": [
        () => takeOverDrawers({ ...drawersBefore, objects: async () => [] }),
        "library.drawer failed: The application did not say what became of library.bookcase/gone-1",
      ],
      ...Object.fromEntries(
        (["type", "objects", "scopes"] as const).map((field): [string, [run: () => Promise<void>, why: string]] => [
          `whose ${field} cannot be read`,
          [
            () => {
              const unreadable = { ...drawersBefore };
              Object.defineProperty(unreadable, field, {
                get: () => {
                  throw new Error("The settings are not loaded");
                },
              });
              return takeOverDrawers(unreadable);
            },
            "library.drawer failed: The settings are not loaded",
          ],
        ]),
      ),
    };
    for (const [name, [run, why]] of Object.entries(failing))
      test.each(["before", "after"])(
        `counts nothing if the application starts although a takeover ${name} failed %s another one`,
        async (when) => {
          await addWaiting("gone-1");
          const fails = () => expect(run()).rejects.toThrow();
          await as(LIBRARY, async () => {
            if (when === "before") await fails();
            await takeOverShelves();
            if (when === "after") await fails();
          });
          expect(await reported()).toEqual([unknownBecause(why)]);
          expect(accountsWithoutObject()).toEqual([]);
          // A later call that goes well does not say what the failed one would have found.
          await as(LIBRARY, () => takeOverDrawers());
          expect(await reported()).toEqual([unknownBecause(why)]);
        },
      );

    test("counts nothing while a takeover is not done, and another application counts all the same", async () => {
      await addWaiting();
      const probe = await addAccount([METERS, "meters_probe", crypto.randomUUID()], key);
      await wait([probe.id]);
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      await startLibrary();
      const open = as(LIBRARY, () =>
        takeOverDrawers(
          withoutIdleLimit({
            ...drawersBefore,
            objects: async (tx, ids) => {
              asked.resolve();
              await answer.promise;
              return drawersBefore.objects(tx, ids);
            },
          }),
        ),
      );
      await asked.promise;
      const meanwhile = await reported();
      answer.resolve();
      await open;
      expect(meanwhile).toEqual([unknownBecause("library.drawer is not done")]);
      await startMeters();
      expect(await reported()).toEqual([
        [WAITING, { type: "library.shelf, library.drawer", accounts: 1 }],
        [WAITING, { type: "meters.sensor", accounts: 1 }],
      ]);
    });

    test("stands in the log of a real start", async () => {
      await addWaiting();
      const { stop, output } = await libraryProcess(
        { DATABASE_URL: database!.url, NATS_SERVERS: requireInfraUrl("nats"), REDIS_URL: requireInfraUrl("valkey") },
        ["write", "0", "start"],
        ["ready", "They end with their keys in 10 minutes"],
      );
      await stop();
      expect(output).toMatch(/They end with their keys in 10 minutes[^\n]*(\n[^\n]*){0,6}accounts"?: 1/);
    }, 60_000);
  });

  describe("an object that is gone", () => {
    test("keeps its accounts during the start, which nothing holds up. If it is back before they end, the next start takes them over", async () => {
      const id = await addShelf();
      const { id: accountId, keys } = await addShelfAccount(id, {
        grant: "admin",
        client: true,
        keys: { Import: { scopes: ["admin"] }, Old: { scopes: [], expires: PAST } },
      });
      await wait([accountId]);
      const inTrash: ServiceAccountsBefore = {
        ...shelvesBefore,
        objects: async (tx, ids) =>
          (await shelvesBefore.objects(tx, ids)).map((object) => (object.id === id ? { ...object, id: null } : object)),
      };
      const before = await snapshot();
      await startLibrary(inTrash);
      await startLibrary(inTrash);
      expect(await snapshot()).toEqual(before);
      expect(await accountRow(accountId)).toMatchObject({ status: "waiting", awaits: true });
      expect(await signIn(keys.Import!.token)).toBeNull();
      await startLibrary();
      expect(await levelAtShelf(keys.Import!.token, id)).toBe("admin");
    });

    test("does not keep the accounts of later objects from being taken over", async () => {
      await forgetWaiting();
      await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, status, awaits_app)
        SELECT 'API key', 'resource_bound', ${LIBRARY}, 'bookcase', '!gone-' || n, 'waiting', true FROM generate_series(1, 150) n`;
      const id = await addShelf();
      const { keys } = await addShelfAccount(id, { grant: "write", keys: { Import: { scopes: ["write"] } } });
      const lookups: number[] = [];
      await startLibrary({
        ...shelvesBefore,
        objects: (tx, ids) => {
          lookups.push(ids.length);
          return shelvesBefore.objects(tx, ids);
        },
      });
      expect(lookups).toEqual([100, 51]);
      expect((await signIn(keys.Import!.token))?.scopes).toBeNull();
      expect(await levelAtShelf(keys.Import!.token, id)).toBe("write");
      await forgetWaiting();
    });

    test("also when only its end is known, or happens while the application starts", async () => {
      const [ended, ending] = [await addShelf(), await addShelf()];
      const first = await addShelfAccount(ended, { grant: "write", keys: { Import: { scopes: ["write"] } } });
      const second = await addShelfAccount(ending, {
        grant: "write",
        keys: { Import: { scopes: ["write"] }, Export: { scopes: ["write"] } },
      });
      await wait([first.id]);
      const end = (id: string) => as(LIBRARY, () => sql.begin((tx) => resourceEnded(tx, { type: "library.shelf", id })));
      await end(ended);
      let deletion: Promise<unknown> | undefined;
      hooks.before = async (what, id) => {
        if (what !== "write" || id !== ending || deletion) return;
        deletion = end(ending);
        await somebodyWaits("advisory");
      };
      await startLibrary(withoutIdleLimit(shelvesBefore));
      expect(deletion).toBeDefined();
      await deletion;
      expect(await accountRow(first.id)).toMatchObject({ status: "waiting" });
      expect(await accountRow(second.id)).toBeUndefined();
      for (const { keys } of [first, second]) for (const { token } of Object.values(keys)) expect(await signIn(token)).toBeNull();
      expect(await sql`SELECT 1 FROM auth.service_accounts WHERE owned_by_id IN (${ended}, ${ending})`).toHaveLength(0);
    });
  });

  describe("a reference from before that means something else today", () => {
    /** An account with a key as people create it today. */
    const createToday = async (resourceType: string, resourceId: string) => {
      const user = (await loadCurrentUser({ userId: person }))!;
      const created = await as(LIBRARY, () =>
        serviceAccountCredentials.createServiceAccountWithKey({
          owner: {
            type: "resource",
            appId: LIBRARY,
            resourceType,
            resourceId,
            actor: user,
            accessSubject: { type: "user", userId: person },
            authorize: async () => ok(),
          },
          name: "Today",
        }),
      );
      if (!created.ok) throw new Error(created.error.message);
      return { id: created.data.credential.serviceAccountId, token: created.data.token };
    };

    test("the name of another type of today is refused before anything changes", async () => {
      const crate = { title: "Crate", description: "A crate", serviceAccounts: { ...meters.types.sensor.serviceAccounts } };
      const both = { types: { ...library.types, crate } };
      const old = await addAccount([LIBRARY, "crate", "crate-1"], { keys: { Import: { scopes: ["write"] } } });
      await wait([old.id]);
      const today = await createToday("crate", "crate-1");
      const everything = async () => {
        const [entries] = await sql`SELECT count(*)::int AS audit FROM audit.events`;
        return { ...entries, all: await snapshot() };
      };
      const before = await everything();
      for (let start = 1; start <= 2; start++)
        await expect(as(LIBRARY, () => takeOverServiceAccounts(both, "shelf", { ...shelvesBefore, type: "crate" }))).rejects.toThrow(
          'The accounts of library.shelf cannot come from "crate", because that is another type of library today',
        );
      expect(await everything()).toEqual(before);
      expect((await signIn(today.token))?.account.id).toBe(today.id);
      expect((await createToday("crate", "crate-1")).id).not.toBe(today.id);

      // Under its own name the type takes over what waits, and leaves alone what people created.
      const same = { type: "crate", scopes: { write: "write" as const } };
      await as(LIBRARY, () =>
        takeOverServiceAccounts(both, "crate", { ...same, objects: async (_tx, ids) => ids.map((id) => ({ before: id, id })) }),
      );
      expect(await accountRow(old.id)).toMatchObject({ name: "Import", status: "active", owner: "library.crate/crate-1" });
      expect((await signIn(today.token))?.account.id).toBe(today.id);
    });

    type Case = {
      /** The number of each object before, and today. */
      objects: Record<string, string | null>;
      /** Objects of today that have ended without this takeover. */
      ended?: string[];
      after: Record<string, PermissionLevel | "no sign-in">;
    };
    const cases: Record<string, Case> = {
      "a living object has the number of a deleted one": {
        objects: { 1: "2", 2: null },
        after: { 1: "write", 2: "no sign-in" },
      },
      "every object has the number of the next one": {
        objects: { 1: "2", 2: "3", 3: "4" },
        after: { 1: "write", 2: "write", 3: "write" },
      },
      "two objects swapped their numbers": { objects: { 1: "2", 2: "1" }, after: { 1: "write", 2: "write" } },
      "the object that has the number today has ended": {
        objects: { 1: "2", 2: "3" },
        ended: ["2"],
        after: { 1: "no sign-in", 2: "write" },
      },
      "both objects that had the number are gone": {
        objects: { 1: "2", 2: null },
        ended: ["2"],
        after: { 1: "no sign-in", 2: "no sign-in" },
      },
    };
    let round = 0;
    for (const [name, { objects, ended = [], after }] of Object.entries(cases))
      for (const order of ["in the order of the numbers", "in the opposite order"])
        test(`the type keeps its name, and ${name}, ${order}`, async () => {
          const own = ++round;
          takeovers.length = 0;
          const at = (number: string) => `round${own}-${number}`;
          const numbers = Object.keys(objects);
          const inOrder = order === "in the order of the numbers" ? numbers : numbers.toReversed();
          const start = crypto.randomUUID().slice(0, -1);
          const made: Record<string, Made> = {};
          for (const number of new Set(Object.values(objects)))
            if (number !== null) await sql`INSERT INTO library_shelves (id, old_id) VALUES (${at(number)}, ${at(number)})`;
          for (const number of numbers) {
            // The accounts are read in the order of their ids.
            const id = `${start}${inOrder.indexOf(number)}`;
            made[number] = await addAccount([LIBRARY, "shelf", at(number)], { id, keys: { Import: { scopes: ["write"] } } });
            const today = objects[number];
            if (today) await addGrant(at(today), id, "admin");
          }
          await wait(Object.values(made).map((account) => account.id));
          // Somebody already has another account at an object of today, and the application has one there.
          const living = Object.values(objects).find((number) => number !== null && !ended.includes(number));
          const beside: string[] = [];
          if (living) {
            const ref = { type: "library.shelf", id: at(living) };
            const managed = await as(LIBRARY, () => ensureManagedServiceAccount({ owner: ref, for: ref, name: "Index" }));
            if (!managed.ok) throw new Error(managed.error.message);
            beside.push(managed.data.id, (await createToday("shelf", at(living))).id);
          }
          for (const number of ended) await sql`INSERT INTO auth.ended_resources (type, id) VALUES ('library.shelf', ${at(number)})`;
          const endedBefore = await sql`SELECT type, id FROM auth.ended_resources ORDER BY type, id`;

          const accountsOf = async () =>
            (await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts ORDER BY id`).map((account) => account.id);
          const accountsBefore = await accountsOf();
          const answers = new Map<string, string | null>();
          const before: ServiceAccountsBefore = {
            type: "shelf",
            objects: async (_tx, ids) =>
              ids.map((id) => {
                // An account of another round.
                if (!id.startsWith(at(""))) return { before: id, id: null };
                const today = objects[id.slice(at("").length)];
                const answer = { before: id, id: today ? at(today) : null };
                answers.set(id, answer.id);
                return answer;
              }),
          };
          const check = async () => {
            for (const number of numbers) {
              const opened = await levelAtShelf(made[number]!.keys.Import!.token, at(objects[number] ?? number));
              expect([number, opened]).toEqual([number, after[number]!]);
            }
            // Whatever still waits stood at an object that is gone. The start deletes nothing.
            const left = new Set(await accountsOf());
            expect(accountsBefore.filter((id) => !left.has(id))).toEqual([]);
            for (const number of numbers) {
              const today = answers.get(at(number));
              const gone = today === null || ended.some((other) => at(other) === today);
              expect([number, (await accountRow(made[number]!.id))?.status]).toEqual([number, gone ? "waiting" : "active"]);
            }
            for (const id of beside) expect(left.has(id)).toBe(true);
          };
          await startLibrary(before);
          expect([...answers.keys()].sort()).toEqual(numbers.map(at));
          await check();
          expect(await sql`SELECT type, id FROM auth.ended_resources ORDER BY type, id`).toEqual(endedBefore);
          const first = await snapshot();
          await startLibrary(before);
          expect(await snapshot()).toEqual(first);

          // After the start the accounts end whose own object is gone, whoever has the number today. No other one does.
          const gone = numbers.filter((number) => {
            const today = answers.get(at(number));
            return today === null || ended.some((other) => at(other) === today);
          });
          const kept = [
            ...Object.keys(made)
              .filter((number) => !gone.includes(number))
              .map((number) => made[number]!.id),
            ...beside,
          ];
          const keptBefore = await Promise.all(kept.map(accountRow));
          expect(await endMissingAccounts(accountsWithoutObject(), () => false)).toEqual([]);
          for (const number of gone) expect([number, await accountRow(made[number]!.id)]).toEqual([number, undefined]);
          expect(keptBefore).not.toContain(undefined);
          expect(await Promise.all(kept.map(accountRow))).toEqual(keptBefore);
          expect(await sql`SELECT type, id FROM auth.ended_resources ORDER BY type, id`).toEqual(endedBefore);
          if (!living) return;

          // A new account at an object of today still works. The end of this object then ends its own accounts only.
          expect(await signIn((await createToday("shelf", at(living))).token)).not.toBeNull();
          await as(LIBRARY, () => sql.begin((tx) => resourceEnded(tx, { type: "library.shelf", id: at(living) })));
          await startLibrary(before);
          for (const number of numbers) {
            const today = objects[number];
            const opened = await levelAtShelf(made[number]!.keys.Import!.token, at(today ?? number));
            expect([number, opened]).toEqual([number, today === living ? "no sign-in" : after[number]!]);
          }
        }, 30_000);
  });

  describe("beside other work", () => {
    /** Objects of both applications, the first ones without their object, with an account from before at each of them. */
    const waitingAtBoth = async ({ missing, present }: { missing: number; present: number }) => {
      await forgetWaiting();
      const accounts = { missing: [] as Made[], present: [] as Made[] };
      const keys = { One: { scopes: ["write"] }, Two: { scopes: ["write"] } };
      for (let n = 0; n < missing + present; n++) {
        const [shelfId, sensorId] = [await addShelf(), await addSensor()];
        const added = [
          await addShelfAccount(shelfId, { grant: "write", keys }),
          await addAccount([METERS, "meters_probe", sensor.old[sensorId]!], { keys }),
        ];
        accounts[n < missing ? "missing" : "present"].push(...added);
        if (n >= missing) continue;
        await sql`DELETE FROM library_shelves WHERE id = ${shelfId}`;
        await sql`DELETE FROM meters_sensors WHERE id = ${sensorId}`;
      }
      return accounts;
    };
    test("two applications that start at the same time both finish, and neither has to try a package again", async () => {
      const { missing, present } = await waitingAtBoth({ missing: 3, present: 2 });
      const lookups: Record<string, number[]> = { [LIBRARY]: [], [METERS]: [] };
      const together = (appId: string, before: ServiceAccountsBefore): ServiceAccountsBefore => ({
        ...before,
        objects: async (tx, ids) => {
          lookups[appId]!.push(ids.length);
          // Each application goes on only when the other one is in the middle of a package too.
          while (!Object.values(lookups).every((calls) => calls.length)) await Bun.sleep(5);
          return before.objects(tx, ids);
        },
      });
      await Promise.all([
        startLibrary(withoutIdleLimit(together(LIBRARY, shelvesBefore))),
        startMeters(withoutIdleLimit(together(METERS, sensorsBefore))),
      ]);
      // A repeated package looks up again.
      expect(lookups).toEqual({ [LIBRARY]: [5], [METERS]: [5] });
      for (const { id } of missing) expect(await accountRow(id)).toMatchObject({ name: `${TITLE} API keys` });
      for (const { id, keys } of present) {
        expect(await accountRow(id)).toMatchObject({ status: "active" });
        for (const { token } of Object.values(keys)) expect(await signIn(token)).not.toBeNull();
      }
    }, 30_000);

    test("people change and delete accounts, and objects end, while a package is open", async () => {
      const managed = await addShelf();
      const accounts: Made[] = [];
      for (let n = 0; n < 3; n++)
        accounts.push(await addShelfAccount(managed, { grant: "write", keys: { Import: { scopes: ["write"] } } }));
      await startLibrary();
      const send = await letPersonManage(managed);
      await waitingAtBoth({ missing: 1, present: 1 });
      const statuses: number[] = [];
      const seen: string[] = [];
      const during = async (what: string) => {
        seen.push(what);
        // The changes below write grants as well.
        hooks.before = undefined;
        const account = accounts.pop()!;
        statuses.push((await send("PATCH", `/${account.id}`, { level: "read" })).status, (await send("DELETE", `/${account.id}`)).status);
        const sensorId = await addSensor();
        const ref = { type: "meters.sensor", id: sensorId };
        const alarm = await as(METERS, () => ensureManagedServiceAccount({ owner: ref, for: ref, name: "Alarm" }));
        if (!alarm.ok) throw new Error(alarm.error.message);
        await as(METERS, () => sql.begin((tx) => resourceEnded(tx, ref)));
        expect(await accountRow(alarm.data.id)).toBeUndefined();
        hooks.before = during;
      };
      hooks.before = during;
      await startLibrary(withoutIdleLimit(shelvesBefore));
      // Also after the grants that it writes for the old account and for the new one.
      expect(seen).toEqual(["objects", "write", "write"]);
      expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
      hooks.before = undefined;
      await startMeters();
    }, 30_000);

    test("an administrator who blocks an account meanwhile is refused, because the block would reach only one key", async () => {
      const id = await addShelf();
      const { id: accountId, keys } = await addShelfAccount(id, {
        grant: "write",
        keys: { One: { scopes: ["write"], used: day(3) }, Two: { scopes: ["read"] } },
      });
      let block: Promise<string | undefined> | undefined;
      hooks.before = async (what) => {
        if (what !== "write" || block) return;
        block = status(accountId, "disabled");
        await somebodyWaits();
      };
      await startLibrary(withoutIdleLimit(shelvesBefore));
      expect(await block).toBe("CONFLICT");
      const second = (await keyRow(keys.Two!.id))!.account;
      expect([await status(accountId), await status(second)]).toEqual(["active", "active"]);
      for (const account of [accountId, second]) expect(await status(account, "disabled")).toBe("disabled");
      for (const { token } of Object.values(keys)) expect(await signIn(token)).toBeNull();
    });

    test("the deletion of an object that deletes its row first waits for the package, and the other way round", async () => {
      const [during, first] = [await addShelf(), await addShelf()];
      const keys = { One: { scopes: ["write"] }, Two: { scopes: ["write"] } };
      const accounts = [];
      for (const id of [during, first]) accounts.push(await addShelfAccount(id, { grant: "write", keys }));
      await wait(accounts.map(({ id }) => id));
      const lookupStarted = Promise.withResolvers<void>();
      const remove = (id: string, meanwhile?: () => Promise<unknown>) =>
        as(LIBRARY, () =>
          sql.begin(async (tx) => {
            await tx`DELETE FROM library_shelves WHERE id = ${id}`;
            await meanwhile?.();
            await resourceEnded(tx, { type: "library.shelf", id });
          }),
        );
      const deleted = Promise.withResolvers<void>();
      const before = remove(first, async () => {
        deleted.resolve();
        await lookupStarted.promise;
        await somebodyWaits();
      });
      await deleted.promise;
      let deletion: Promise<unknown> | undefined;
      hooks.before = async (what, id) => {
        if (what === "objects") return lookupStarted.resolve();
        if (id !== during || deletion) return;
        deletion = remove(during);
        await somebodyWaits();
      };
      await startLibrary(withoutIdleLimit(shelvesBefore));
      expect(deletion).toBeDefined();
      await Promise.all([before, deletion]);
      // One was taken over and then ended with its object. The other one had no object any more.
      expect(await accountRow(accounts[0]!.id)).toBeUndefined();
      expect(await accountRow(accounts[1]!.id)).toMatchObject({ status: "waiting" });
      expect(await sql`SELECT 1 FROM auth.service_accounts WHERE owned_by_id IN (${during}, ${first})`).toHaveLength(0);
    }, 30_000);

    test("a package that stays blocked gives up, and the error says where and why", async () => {
      const { present } = await waitingAtBoth({ missing: 0, present: 1 });
      const change = await sql.reserve();
      await change`BEGIN`;
      await change`SELECT 1 FROM auth.service_accounts WHERE id = ${present[0]!.id}::uuid FOR UPDATE`;
      const now = performance.now.bind(performance);
      let later = 0;
      const clock = spyOn(performance, "now").mockImplementation(() => now() + later);
      try {
        const failed = failure(startLibrary);
        await somebodyWaits();
        later = 5 * 60_000;
        expect((await failed).message).toBe(
          "The service accounts of library.bookcase could not be taken over, because other transactions blocked them for 5 minutes: canceling statement due to lock timeout (55P03). The next start goes on here",
        );
      } finally {
        clock.mockRestore();
        await change`COMMIT`;
        change.release();
      }
      expect(await accountRow(present[0]!.id)).toMatchObject({ status: "active", name: `${TITLE} API keys` });
      await startLibrary();
      expect(await accountRow(present[0]!.id)).toMatchObject({ status: "active", owner: expect.stringMatching(/^library\.shelf/) });
      await startMeters();
    }, 30_000);
  });

  /** One start of the library in a process of its own, which hangs in the middle until it is killed. */
  const hangingAt = (...stop: [what: string, nth: string]) =>
    libraryProcess({ DATABASE_URL: database!.url, NATS_SERVERS: requireInfraUrl("nats"), REDIS_URL: requireInfraUrl("valkey") }, stop, [
      "stopped here",
    ]);

  describe("an application that hangs in the middle of a package", () => {
    test("holds up no other application, and a second container of it stops with an error that says so", async () => {
      await forgetWaiting();
      const shelfIds = [await addShelf(), await addShelf()];
      const sensorId = await addSensor();
      const keys = { One: { scopes: ["write"] }, Two: { scopes: ["write"] } };
      const shelves = [];
      for (const id of shelfIds) shelves.push(await addShelfAccount(id, { grant: "write", keys }));
      const atSensor = await addAccount([METERS, "meters_probe", sensor.old[sensorId]!], { keys });
      const hanging = await hangingAt("write", "2");
      const now = performance.now.bind(performance);
      let later = 0;
      try {
        let lookups = 0;
        await startMeters({
          ...sensorsBefore,
          objects: (tx, ids) => {
            lookups++;
            return sensorsBefore.objects(tx, ids);
          },
        });
        expect(lookups).toBe(1);
        for (const { token } of Object.values(atSensor.keys)) expect(await levelAtSensor(token, sensorId)).toBe("write");

        const before = await snapshot();
        const clock = spyOn(performance, "now").mockImplementation(() => now() + later);
        try {
          const failed = failure(startLibrary);
          await somebodyWaits("advisory");
          later = 5 * 60_000;
          expect((await failed).message).toBe(
            "The service accounts of library.bookcase could not be taken over, because other transactions blocked them for 5 minutes: another container of library is taking them over and has not finished. The next start goes on here",
          );
        } finally {
          clock.mockRestore();
        }
        expect(await snapshot()).toEqual(before);
      } finally {
        await hanging.kill();
      }
      await startLibrary();
      for (const [index, account] of shelves.entries())
        for (const { token } of Object.values(account.keys)) expect(await levelAtShelf(token, shelfIds[index]!)).toBe("write");
    }, 60_000);

    test("holds up nobody after it removed an access, neither another application nor people", async () => {
      await forgetWaiting();
      const ended = await addShelf();
      const atEnded = await addShelfAccount(ended, { grant: "write", keys: { One: { scopes: ["write"] } } });
      await startLibrary();
      const sensorId = await addSensor();
      // The scopes of both keys give less than the grants of their accounts, so both takeovers remove an access.
      const atShelf = await addShelfAccount(await addShelf(), { grant: "admin", keys: { One: { scopes: ["library:read"] } } });
      const atSensor = await addAccount([METERS, "meters_probe", sensor.old[sensorId]!], { keys: { One: { scopes: ["meters:send"] } } });
      await addGrant(shelf.elsewhere, atSensor.id, "write");
      for (const appId of [LIBRARY, METERS]) await enter(appId, atShelf.id, "admin");
      const [group] = await sql<
        { id: string }[]
      >`INSERT INTO auth.groups (cn, provider, name) VALUES ('takeover', 'local', 'Takeover') RETURNING id`;
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${person}::uuid, ${group!.id}::uuid)`;
      const [share] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access (user_id, permission) VALUES (${person}::uuid, 'read') RETURNING id`;

      // This process never loses its transaction, so nothing below can go on only because PostgreSQL ended it.
      const hanging = await hangingAt("write", "1");
      try {
        const promptly = <T>(change: (tx: TransactionSQL) => Promise<T>) =>
          sql.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout = '2s'`;
            return change(tx);
          });
        expect(await promptly((tx) => deleteAccess({ id: share!.id }, tx))).toMatchObject({ ok: true });
        await promptly((tx) => tx`DELETE FROM auth.user_groups_v2 WHERE group_id = ${group!.id}::uuid`.execute());
        await as(LIBRARY, () => promptly((tx) => resourceEnded(tx, { type: "library.shelf", id: ended })));
        // The managers of both applications can change who may enter.
        for (const appId of [LIBRARY, METERS])
          await promptly((tx) => tx`SELECT 1 FROM auth.app_access_state WHERE app_id = ${appId} FOR UPDATE`.execute());
        expect(await accountRow(atEnded.id)).toBeUndefined();

        let lookups = 0;
        await startMeters({
          ...sensorsBefore,
          objects: (tx, ids) => {
            lookups++;
            return sensorsBefore.objects(tx, ids);
          },
        });
        expect(lookups).toBe(1);
        expect(await grantAt(shelf.elsewhere, atSensor.id)).toBeUndefined();
        expect(await accountRow(atShelf.id)).toMatchObject({ old: expect.stringMatching(/^library\.bookcase/) });
      } finally {
        await hanging.kill();
      }
      await startLibrary();
      expect(await accountRow(atShelf.id)).toMatchObject({ owner: expect.stringMatching(/^library\.shelf/) });
    }, 60_000);

    test("loses its transaction after five seconds, so nothing stays locked, and the error says so", async () => {
      const id = await addShelf();
      const { id: accountId, keys } = await addShelfAccount(id, { grant: "write", keys: { One: { scopes: ["write"] } } });
      let limit: string | undefined;
      const hangs: ServiceAccountsBefore = {
        ...shelvesBefore,
        objects: async (tx, ids) => {
          const [row] = await tx<{ value: string; pid: number }[]>`
            SELECT current_setting('idle_in_transaction_session_timeout') AS value, pg_backend_pid() AS pid`;
          limit = row!.value;
          await tx`SET LOCAL idle_in_transaction_session_timeout = '100ms'`;
          for (let open = true; open; await Bun.sleep(20))
            open = (await sql`SELECT 1 FROM pg_stat_activity WHERE pid = ${row!.pid}::int`).length > 0;
          return shelvesBefore.objects(tx, ids);
        },
      };
      expect((await failure(() => startLibrary(hangs))).message).toBe(
        "The objects of library.bookcase could not be looked up: terminating connection due to idle-in-transaction timeout (25P03). The application ran no statement for 5 seconds. Its functions may only wait for the database",
      );
      expect(limit).toBe("5s");
      expect(await accountRow(accountId)).toMatchObject({ old: `library.bookcase/${shelf.old[id]}` });
      await startLibrary();
      expect(await levelAtShelf(keys.One!.token, id)).toBe("write");
    }, 30_000);
  });

  test("a lost connection changes nothing, and the error says what was being taken over", async () => {
    await forgetWaiting();
    const id = await addShelf();
    const { id: accountId, keys } = await addShelfAccount(id, { grant: "write", keys: { One: { scopes: ["read"] } } });
    const before = await snapshot();
    for (const [where, message] of [
      ["objects", "The objects of library.bookcase could not be looked up: "],
      ["write", `Service account ${accountId} at library.bookcase/${shelf.old[id]} could not be taken over: `],
    ] as const) {
      hooks.before = async (what) => {
        if (what !== where) return;
        const ended = await sql<{ ended: boolean }[]>`SELECT pg_terminate_backend(pid, 5000) AS ended FROM pg_stat_activity
          WHERE datname = current_database() AND state = 'idle in transaction' AND pid <> pg_backend_pid()`;
        expect([...ended]).toEqual([{ ended: true }]);
      };
      expect((await failure(startLibrary)).message).toStartWith(message);
      expect(await snapshot()).toEqual(before);
    }
    hooks.before = undefined;

    // Neither an account nor the lookup of the application.
    await sql`ALTER TABLE auth.service_account_changeover RENAME TO service_account_changeover_away`.simple();
    try {
      expect((await failure(startLibrary)).message).toStartWith("The service accounts of library.bookcase could not be taken over: ");
    } finally {
      await sql`ALTER TABLE auth.service_account_changeover_away RENAME TO service_account_changeover`.simple();
    }
    await startLibrary();
    expect(await levelAtShelf(keys.One!.token, id)).toBe("read");
  }, 30_000);

  test("a killed process leaves whole packages, and the next start goes on", async () => {
    await forgetWaiting();
    await sql`INSERT INTO library_shelves (id, old_id) SELECT 'many-' || n, 'old-' || lpad(n::text, 4, '0') FROM generate_series(1, 150) n`;
    await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, status, awaits_app)
      SELECT ${`${TITLE} API keys`}, 'resource_bound', ${LIBRARY}, 'bookcase', 'old-' || lpad(n::text, 4, '0'), 'waiting', true FROM generate_series(1, 150) n`;
    await sql`WITH granted AS (
        INSERT INTO auth.access (service_account_id, permission) SELECT id, 'write' FROM auth.service_accounts WHERE resource_id LIKE 'old-%' RETURNING id, service_account_id)
      INSERT INTO library_access (shelf_id, access_id) SELECT s.id, g.id FROM granted g JOIN auth.service_accounts a ON a.id = g.service_account_id
        JOIN library_shelves s ON s.old_id = a.resource_id`;
    await sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash, scopes)
      SELECT a.id, 'Key ' || n, 'api_token', md5(a.id::text || n), 'sha256:x', CASE n WHEN 1 THEN '{read}'::text[] ELSE '{admin}' END
      FROM auth.service_accounts a CROSS JOIN generate_series(1, 2) n WHERE a.resource_id LIKE 'old-%'`;
    const state = async () => {
      const [row] = await sql<
        Record<string, number>[]
      >`SELECT count(*)::int AS accounts, count(*) FILTER (WHERE taken_over_at IS NOT NULL)::int AS taken,
          count(*) FILTER (WHERE status = 'waiting')::int AS waiting,
          count(*) FILTER (WHERE taken_over_at IS NOT NULL AND (status <> 'active' OR awaits_app OR owned_by_type <> 'library.shelf'
            OR (SELECT count(*) FROM auth.service_account_credentials c WHERE c.service_account_id = a.id AND c.scopes IS NULL) <> 1
            OR (SELECT count(*) FROM library_access s JOIN auth.access x ON x.id = s.access_id WHERE x.service_account_id = a.id AND s.shelf_id = a.owned_by_id) <> 1))::int AS half
        FROM auth.service_accounts a WHERE a.resource_id LIKE 'old-%' OR a.resource_id LIKE 'many-%'`;
      return { ...row! };
    };
    const killedAt = async (...stop: [what: string, nth: string]) => (await hangingAt(...stop)).kill();
    const untouched = { accounts: 150, taken: 0, waiting: 150, half: 0 };
    expect(await state()).toEqual(untouched);
    await killedAt("objects", "1");
    await killedAt("write", "100");
    expect(await state()).toEqual(untouched);
    await killedAt("objects", "2");
    expect(await state()).toEqual({ accounts: 250, taken: 200, waiting: 50, half: 0 });
    await startLibrary();
    expect(await state()).toEqual({ accounts: 300, taken: 300, waiting: 0, half: 0 });
  }, 60_000);

  test("before Core has converted its accounts, an application changes nothing", async () => {
    const id = await addShelf();
    await addShelfAccount(id, { grant: "write", keys: { Import: { scopes: ["write"] } } });
    const [row] = await sql`DELETE FROM auth.service_account_changeover RETURNING *`;
    const before = await snapshot();
    await expect(startLibrary()).rejects.toThrow("Core has not converted the service accounts yet");
    expect(await snapshot()).toEqual(before);
    await sql`INSERT INTO auth.service_account_changeover ${sql(row)}`;
  });
});
