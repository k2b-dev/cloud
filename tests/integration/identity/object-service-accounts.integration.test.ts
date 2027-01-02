// Service accounts of an object, for any application: two applications of this file, which nothing in Cloud names. One
// keeps grants in a table of its own, in the other one belonging to the object is the whole right.

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import { Hono } from "hono";
import { hc } from "hono/client";
import { z } from "zod";
import { createCodeServiceAccount } from "../../../apps/cloud/services/core/src/code/service-account";
import { CHANGEOVER_STEPS, migrate as changeOver } from "../../../apps/cloud/services/core/src/migrate/core/service-account-changeover";
import oauthRoutes from "../../../apps/cloud/services/oauth/src/oauth";
import * as clients from "../../../apps/cloud/services/oauth/src/service/clients";
import * as refreshTokens from "../../../apps/cloud/services/oauth/src/service/refresh-tokens";
import { createObjectServiceAccountRoutes, ObjectServiceAccountSchema } from "../../../packages/cloud/src/api/object-service-accounts";
import type { CloudCliFlags } from "../../../packages/cloud/src/cli";
import serviceAccountCommands from "../../../packages/cloud/src/cli/service-accounts";
import { type AppAccessRule, appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { CAPABILITY_PROTOCOL_VERSION, type CapabilityDefinitions } from "../../../packages/cloud/src/contracts/capabilities";
import { type ObjectServiceAccountsDeclaration, objectIdInPath } from "../../../packages/cloud/src/contracts/object-service-accounts";
import { AvatarStateSchema } from "../../../packages/cloud/src/contracts/profile";
import { bindPlatformClients, createSql, redis, sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import { withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import {
  type AuthContext,
  auth,
  createAccess,
  deleteAccess,
  getEffectivePermission,
  type PermissionLevel,
  updateAccess,
} from "../../../packages/cloud/src/server";
import { appAccessRevalidator, requireAppAccess } from "../../../packages/cloud/src/server/middleware/app-access";
import { AccessMutationBusyError } from "../../../packages/cloud/src/server/services/access";
import { updateServiceAccountAvatarIn } from "../../../packages/cloud/src/services/accounts/avatar";
import { ensureManagedServiceAccount, removeManagedServiceAccount } from "../../../packages/cloud/src/services/object-service-accounts";
import { resourceEnded, resourceRestored } from "../../../packages/cloud/src/services/resource-end";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { createTestBrowserSignIn, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../scripts/fixtures/code-account";
import { tinyPng } from "../../../scripts/fixtures/image-metadata";
import { inLockOrder } from "../../../scripts/fixtures/lock-order";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("object_accounts");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const SHELVES = "shelves";
const SENSORS = "sensors";
const shelfRef = (id: string) => ({ type: `${SHELVES}.shelf`, id });
const sensorRef = (id: string) => ({ type: `${SENSORS}.sensor`, id });

const shelfAccess = async (tx: TransactionSQL | typeof sql, id: string) =>
  (await tx<{ access_id: string }[]>`SELECT access_id FROM shelf_access WHERE shelf_id = ${id}`).map((row) => row.access_id);

/** Runs inside `authorize`, after the lock on the object. A test holds a request there with it. */
let whileLocked: ((tx: TransactionSQL) => Promise<unknown>) | undefined;
/** Runs first inside `authorize`, before the lock on the object. */
let beforeLock: ((tx: TransactionSQL, id: string) => Promise<unknown>) | undefined;
/** A change of an account asks for the object twice. The second time it is in the transaction that makes the change. */
const makesTheChange = async (tx: TransactionSQL) =>
  (await tx`SELECT 1 FROM pg_locks WHERE pid = pg_backend_pid() AND relation = 'auth.groups'::regclass AND mode = 'ShareLock'`).length > 0;

const shelfAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  authorize: async (tx, { id }, { authority }) => {
    await beforeLock?.(tx, id);
    const [shelf] = await tx<{ id: string }[]>`SELECT id FROM shelves WHERE id = ${id} FOR UPDATE`;
    if (!shelf) return ok(null);
    const level = await getEffectivePermission({ accessIds: await shelfAccess(tx, id), subject: authority.accessSubject }, tx);
    await whileLocked?.(tx);
    return ok({ id: shelf.id, level });
  },
  grants: {
    read: (tx, { id }, accountIds) =>
      tx<{ serviceAccountId: string; level: "read" | "write" | "admin" }[]>`
        SELECT a.service_account_id AS "serviceAccountId", a.permission AS level FROM shelf_access s
        JOIN auth.access a ON a.id = s.access_id
        WHERE s.shelf_id = ${id} AND a.service_account_id IN ${tx(accountIds)} AND a.permission <> 'none'`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const [known] = await tx<{ id: string }[]>`SELECT a.id FROM shelf_access s JOIN auth.access a ON a.id = s.access_id
        WHERE s.shelf_id = ${id} AND a.service_account_id = ${serviceAccountId}::uuid`;
      if (known) return updateAccess({ id: known.id, permission: level, object: ref }, tx);
      const created = await createAccess({ principal: { type: "service_account", serviceAccountId }, permission: level, object: ref }, tx);
      if (created.ok) await tx`INSERT INTO shelf_access (shelf_id, access_id) VALUES (${id}, ${created.data.id}::uuid)`;
      return created;
    },
    remove: async (tx, { id }, serviceAccountId) => {
      const [known] = await tx<{ id: string }[]>`SELECT a.id FROM shelf_access s JOIN auth.access a ON a.id = s.access_id
        WHERE s.shelf_id = ${id} AND a.service_account_id = ${serviceAccountId}::uuid`;
      return known ? deleteAccess({ id: known.id }, tx) : ok();
    },
  },
};
/** A sensor belongs to a site, and only an active site lets anybody change it. */
const sensorAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["write"],
  authorize: async (tx, { id }, { authority }) => {
    // Finds an id in capitals too, as a uuid column does.
    const [sensor] = await tx<{ id: string; manager: string; editor: string }[]>`
      SELECT id, manager, editor FROM sensors WHERE id = lower(${id}) AND site_active FOR UPDATE`;
    const { accessSubject } = authority;
    if (!sensor || accessSubject.type !== "user") return ok(null);
    const level = sensor.manager === accessSubject.userId ? "admin" : sensor.editor === accessSubject.userId ? "write" : "none";
    return ok({ id: sensor.id, level });
  },
};

const definitionsOf = (localType: string, serviceAccounts: ObjectServiceAccountsDeclaration): CapabilityDefinitions => ({
  protocolVersion: CAPABILITY_PROTOCOL_VERSION,
  types: { [localType]: { title: "Example", description: "An example object", serviceAccounts } },
});

const CreatedSchema = z.object({
  account: ObjectServiceAccountSchema,
  key: z.object({ id: z.uuid(), expiresAt: z.string().nullable(), token: z.string() }).nullable(),
});
const ListSchema = z.object({ items: z.array(ObjectServiceAccountSchema), pagination: z.object({ total: z.number() }).loose() });
const ErrorSchema = z.object({ code: z.string().optional(), message: z.string() }).loose();

type Credential = { cookie: string } | { bearer: string } | null;
const headersOf = (credential: Credential): Record<string, string> =>
  !credential
    ? {}
    : "bearer" in credential
      ? { authorization: `Bearer ${credential.bearer}` }
      : { cookie: credential.cookie, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin", origin: "http://cloud.test" };

suiteFor(
  "database",
  "valkey",
  "nats",
)("service accounts of an object", () => {
  // One manager sends the requests of every test, and the limit counts them by person.
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  let count = 0;
  let manager: string;
  let editor: string;
  let stranger: string;
  let managerSession: Credential;
  let editorSession: Credential;
  let strangerSession: Credential;

  const root = new Hono<AuthContext>();
  const entry = (id: string, access: AppAccessRule) => requireAppAccess({ id, access }, async (c) => c.json({ message: "No entry" }, 403));
  root.use("/api/shelves/*", entry(SHELVES, appAccess.signedIn()));
  root.use("/api/sensors/*", entry(SENSORS, appAccess.signedIn()));
  root.route("/api/shelves/_cloud/service-accounts", createObjectServiceAccountRoutes(SHELVES, definitionsOf("shelf", shelfAccounts))!);
  root.route("/api/sensors/_cloud/service-accounts", createObjectServiceAccountRoutes(SENSORS, definitionsOf("sensor", sensorAccounts))!);
  root.get("/api/shelves/shelves/:id", auth.requireRole("authenticated"), async (c) => {
    const { accessSubject } = auth.getAuthority(c);
    const level = await getEffectivePermission({ accessIds: await shelfAccess(sql, c.req.param("id")), subject: accessSubject });
    return level === "none" ? c.json({ message: "Not found" }, 404) : c.json({ level });
  });
  root.get("/api/sensors/sensors/:id", auth.requireRole("authenticated"), async (c) => {
    const { actor } = auth.getAuthority(c);
    const account = actor.kind === "service_account" ? actor.serviceAccount : null;
    const own =
      account?.owner?.kind === "resource" && account.owner.ref.type === `${SENSORS}.sensor` && account.owner.ref.id === c.req.param("id");
    return own ? c.json({ level: "write" }) : c.json({ message: "Not found" }, 404);
  });

  const SHELF_ROUTES = "/api/shelves/_cloud/service-accounts/shelf";
  const SENSOR_ROUTES = "/api/sensors/_cloud/service-accounts/sensor";
  /** In the scope of a request, as every application answers. The audit log takes the acting account from there. */
  const send = async (credential: Credential, method: string, path: string, body?: unknown) => {
    const request = new Request(`http://cloud.test${path}`, {
      method,
      headers: {
        ...headersOf(credential),
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return withRequestSql(request, () => root.fetch(request));
  };
  const answered = async <T>(schema: z.ZodType<T>, response: Response, status = 200): Promise<T> => {
    const body = await response.json();
    expect({ status: response.status, body }).toMatchObject({ status });
    return schema.parse(body);
  };
  const refusedWith = async (response: Response) => ({
    status: response.status,
    code: ErrorSchema.parse(await response.json()).code,
  });
  const levelAt = async (token: string, path: string) => {
    const response = await send({ bearer: token }, "GET", path);
    return response.ok ? z.object({ level: z.string() }).parse(await response.json()).level : response.status;
  };

  const person = async (admin = false) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`object-accounts-${++count}`}, 'local', 'user', 'Mia Muster', ${admin}) RETURNING id`;
    return row!.id;
  };
  const sessionOf = async (userId: string): Promise<Credential> => ({ cookie: `session_token=${await createTestSession(userId)}` });
  const share = async (shelfId: string, userId: string, permission: PermissionLevel) => {
    const [access] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, ${permission}) RETURNING id`;
    await sql`INSERT INTO shelf_access (shelf_id, access_id) VALUES (${shelfId}, ${access!.id}::uuid)`;
    return access!.id;
  };
  const shelf = async () => {
    const id = `shelf-${++count}`;
    await sql`INSERT INTO shelves (id) VALUES (${id})`;
    await share(id, manager, "admin");
    await share(id, editor, "write");
    return id;
  };
  const sensor = async () => {
    const id = `sensor-${++count}`;
    await sql`INSERT INTO sensors (id, manager, editor) VALUES (${id}, ${manager}::uuid, ${editor}::uuid)`;
    return id;
  };
  const create = async (path: string, level: string, credential = managerSession, key: { expiresAt?: string } | null = {}) =>
    answered(CreatedSchema, await send(credential, "POST", path, { name: `Import ${++count}`, level, key }), 201);
  const createWithKey = async (path: string, level = "write", credential = managerSession) => {
    const { account, key } = await create(path, level, credential);
    if (!key) throw new Error("The key is missing");
    return { account, key };
  };
  const listOf = async (path: string) => (await answered(ListSchema, await send(managerSession, "GET", path))).items;
  const signsIn = async (token: string) => (await serviceAccountCredentials.authenticateApiToken(token)) !== null;

  /** What this application's process would do. Every refusal of another application's object depends on this identity. */
  const as = async <T>(appId: string, run: () => Promise<T>): Promise<T> => {
    const own = connectionState.connections();
    const spy = spyOn(connectionState, "connections").mockReturnValue({ ...own, appId });
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  };
  const deleteShelf = (id: string) =>
    as(SHELVES, () =>
      sql.begin(async (tx) => {
        await tx`SELECT 1 FROM shelves WHERE id = ${id} FOR UPDATE`;
        await resourceEnded(tx, shelfRef(id));
        await tx`DELETE FROM shelves WHERE id = ${id}`;
      }),
    );
  /** Holds a transaction or a request until the test resolves it. A test that fails before lets go too, so the next one does not wait. */
  const gates = new Set<() => void>();
  const gate = () => {
    const held = Promise.withResolvers<void>();
    gates.add(held.resolve);
    return held;
  };
  afterEach(() => {
    whileLocked = undefined;
    beforeLock = undefined;
    for (const open of gates) open();
    gates.clear();
  });
  /** What ended too early, so the test fails at once with it and does not hang: an answer such as 429, or an error. */
  const tooEarly = async (outcome: unknown) =>
    new Error(
      `Nobody waits for a lock: ${outcome instanceof Response ? `${outcome.status} ${await outcome.clone().text()}` : String(outcome)}`,
    );
  /** Until some transaction of this database waits for a lock: `run` then stands exactly where the test wants it. */
  const untilItWaits = async (run: Promise<unknown>, waiting = 1) => {
    const state: { ended?: { outcome: unknown } } = {};
    const end = (outcome: unknown) => {
      state.ended = { outcome };
    };
    run.then(end, end);
    for (;;) {
      const [row] = await sql<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row!.waiting >= waiting) return;
      if (state.ended) throw await tooEarly(state.ended.outcome);
      await Bun.sleep(5);
    }
  };
  const writtenAt = async (ref: { type: string; id: string }) => {
    const [row] = await sql<{ accounts: number; keys: number }[]>`
      SELECT count(DISTINCT sa.id)::int AS accounts, count(c.id)::int AS keys FROM auth.service_accounts sa
      LEFT JOIN auth.service_account_credentials c ON c.service_account_id = sa.id
      WHERE sa.owned_by_type = ${ref.type} AND sa.owned_by_id = ${ref.id}`;
    return row;
  };

  beforeAll(async () => {
    await sql`CREATE TABLE shelves (id text PRIMARY KEY)`;
    await sql`CREATE TABLE shelf_access (shelf_id text NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
      access_id uuid NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE)`;
    await sql`CREATE TABLE sensors (id text PRIMARY KEY, manager uuid NOT NULL, editor uuid NOT NULL, site_active boolean NOT NULL DEFAULT true)`;
    [manager, editor, stranger] = [await person(true), await person(), await person()];
    managerSession = await sessionOf(manager);
    editorSession = await sessionOf(editor);
    strangerSession = await sessionOf(stranger);
  });

  test("a person who manages an object gives it accounts, each with one key and one level", async () => {
    const id = await shelf();
    const other = await shelf();
    const path = `${SHELF_ROUTES}/${id}`;
    const [reader, writer, admin] = [
      await createWithKey(path, "read"),
      await createWithKey(path, "write"),
      await createWithKey(path, "admin"),
    ];
    for (const [{ key }, level] of [
      [reader, "read"],
      [writer, "write"],
      [admin, "admin"],
    ] as const) {
      expect(await levelAt(key.token, `/api/shelves/shelves/${id}`)).toBe(level);
      expect(await levelAt(key.token, `/api/shelves/shelves/${other}`)).toBe(404);
    }

    const listed = await listOf(path);
    expect(listed.map(({ level, managedBy, status }) => ({ level, managedBy, status }))).toEqual([
      { level: "read", managedBy: null, status: "active" },
      { level: "write", managedBy: null, status: "active" },
      { level: "admin", managedBy: null, status: "active" },
    ]);
    expect(listed[0]?.key).toMatchObject({ id: reader.key.id, expiresAt: null });
    expect(listed[0]?.key?.lastUsedAt).not.toBeNull();
    const secret = reader.key.token.split("_")[2]!;
    expect(await (await send(managerSession, "GET", path)).text()).not.toContain(secret);
    expect(await listOf(`${SHELF_ROUTES}/${other}`)).toEqual([]);

    const account = `${path}/${writer.account.id}`;
    const changed = await answered(
      ObjectServiceAccountSchema,
      await send(managerSession, "PATCH", account, { name: "Scale", level: "read" }),
    );
    expect(changed).toMatchObject({ name: "Scale", level: "read", key: { id: writer.key.id } });
    expect(await levelAt(writer.key.token, `/api/shelves/shelves/${id}`)).toBe("read");

    // A second key only takes the place of the first one.
    expect((await send(managerSession, "POST", `${account}/key`, {})).status).toBe(409);
    const replaced = await answered(CreatedSchema, await send(managerSession, "POST", `${account}/key/${writer.key.id}/replace`, {}), 201);
    expect([await signsIn(writer.key.token), await signsIn(replaced.key!.token)]).toEqual([false, true]);
    expect((await send(managerSession, "POST", `${account}/key/${writer.key.id}/replace`, {})).status).toBe(409);

    // Without a key the account and its grant stay.
    const without = await answered(ObjectServiceAccountSchema, await send(managerSession, "DELETE", `${account}/key/${replaced.key!.id}`));
    expect(without).toMatchObject({ level: "read", key: null, status: "active" });
    expect(await signsIn(replaced.key!.token)).toBe(false);
    const again = await answered(CreatedSchema, await send(managerSession, "POST", `${account}/key`, {}), 201);
    expect(await levelAt(again.key!.token, `/api/shelves/shelves/${id}`)).toBe("read");

    expect((await send(managerSession, "DELETE", account)).status).toBe(200);
    expect(await signsIn(again.key!.token)).toBe(false);
    expect((await listOf(path)).map((item) => item.id)).toEqual([reader.account.id, admin.account.id]);
    expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${writer.account.id}::uuid`).toHaveLength(0);

    const history = await sql<{ action: string; actor_user_id: string }[]>`
      SELECT action, actor_user_id FROM audit.events WHERE outcome = 'allowed'
        AND action <> 'service_account_credential.authenticate' AND (target_id = ${writer.account.id} OR metadata->>'serviceAccountId' = ${writer.account.id}) ORDER BY created_at, id`;
    expect(history.map((entry) => entry.action)).toEqual([
      "service_account_credential.create",
      "service_account.update",
      "service_account_credential.replace",
      "service_account_credential.revoke",
      "service_account_credential.create",
      "service_account.delete",
    ]);
    expect(new Set(history.map((entry) => entry.actor_user_id))).toEqual(new Set([manager]));
  });

  test("the picture is the robot of every service account, and a person can change it", async () => {
    const path = `${SENSOR_ROUTES}/${await sensor()}`;
    const { account, key } = await create(path, "write", managerSession, null);
    expect(key).toBeNull();
    const before = await answered(AvatarStateSchema, await send(managerSession, "GET", `${path}/${account.id}/avatar`));
    const photo = `data:image/png;base64,${Buffer.from(tinyPng()).toString("base64")}`;
    const after = await answered(AvatarStateSchema, await send(managerSession, "PUT", `${path}/${account.id}/avatar`, { dataUrl: photo }));
    expect([before.hasPhoto, after.kind]).toEqual([false, "photo"]);
    expect((await listOf(path))[0]?.avatarHash).toBe(after.avatarHash);
    const cleared = await answered(AvatarStateSchema, await send(managerSession, "DELETE", `${path}/${account.id}/avatar`));
    expect(cleared.kind).not.toBe("photo");
    expect((await send(editorSession, "GET", `${path}/${account.id}/avatar`)).status).toBe(403);
  });

  test("an account starts with the picture that somebody chose, or it does not start at all", async () => {
    const path = `${SENSOR_ROUTES}/${await sensor()}`;
    const photo = `data:image/png;base64,${Buffer.from(tinyPng()).toString("base64")}`;
    const input = { name: "Harbour scale", level: "write", key: {} };
    const { account } = await answered(
      CreatedSchema,
      await send(managerSession, "POST", path, { ...input, picture: { dataUrl: photo } }),
      201,
    );
    expect(account.avatarHash).not.toBeNull();
    expect(await answered(AvatarStateSchema, await send(managerSession, "GET", `${path}/${account.id}/avatar`))).toMatchObject({
      kind: "photo",
      hasPhoto: true,
    });
    const broken = `data:image/png;base64,${Buffer.from("not a picture").toString("base64")}`;
    expect((await send(managerSession, "POST", path, { ...input, picture: { dataUrl: broken } })).status).toBe(400);
    expect(await listOf(path)).toHaveLength(1);
  });

  test("the account of a Code says when its Code last ran, and nothing while no run is on record", async () => {
    const id = await shelf();
    const path = `${SHELF_ROUTES}/${id}`;
    const byHand = await create(path, "read", managerSession, null);
    const owner = { kind: "resource" as const, ref: shelfRef(id) };
    const codeId = `c_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const version = crypto.randomUUID();
    const account = await sql.begin(async (tx) => {
      const made = await createCodeServiceAccount(tx, { codeId, owner, title: "Weekly order", createdBy: manager });
      await tx`INSERT INTO code.codes (id, owner_kind, owner_type, owner_id, title, service_account_id)
        VALUES (${codeId}, 'resource', ${owner.ref.type}, ${id}, 'Weekly order', ${made.id}::uuid)`;
      return made;
    });
    await sql`INSERT INTO code.versions (id, code_id, number, source_files, bundle, source_hash, bundle_hash, source_bytes, bundle_bytes)
      VALUES (${version}::uuid, ${codeId}, 1, '{}', 'fixture', ${"a".repeat(64)}, ${"b".repeat(64)}, 0, 7)`;
    const run = (createdAt: string, startedAt: string | null) =>
      sql`INSERT INTO code.runs (code_id, version_id, trigger, entrypoint, state, payload_bytes, calls_limit, created_at, started_at)
        VALUES (${codeId}, ${version}::uuid, 'schedule', 'fixture', ${startedAt ? "running" : "queued"}, 32768, 10,
          ${createdAt}::timestamptz, ${startedAt}::timestamptz)`;
    const shown = async () => (await listOf(path)).map(({ id, managedBy }) => [id, managedBy?.lastRunAt ?? null]);

    expect(await shown()).toEqual([
      [byHand.account.id, null],
      [account.id, null],
    ]);
    await run("2027-01-01T08:00:00Z", "2027-01-01T08:00:05Z");
    await run("2027-01-02T08:00:00Z", "2027-01-02T08:00:05Z");
    // It waits for its turn, so it has not used the account yet.
    await run("2027-01-03T08:00:00Z", null);
    expect(await shown()).toEqual([
      [byHand.account.id, null],
      [account.id, "2027-01-02T08:00:05.000Z"],
    ]);
  });

  test("an ID with signs of an address reaches exactly its own object, from the command and from the routes", async () => {
    // `../x` and `a/b` would name another route, `a?b` and `a#b` would end the path, `a%b` is no escape.
    for (const id of ["a#b", "a?b", "a/b", "a%b", "../x", "a%2Fb"]) {
      await sql`INSERT INTO shelves (id) VALUES (${id})`;
      await share(id, manager, "admin");
      const path = `${SHELF_ROUTES}/${objectIdInPath(id)}`;
      const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = new URL(String(input), "http://cloud.test");
        if (url.pathname.startsWith("/api/resources/types/"))
          return Response.json({ path: SHELF_ROUTES, levels: ["read", "write", "admin"] });
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        return send(managerSession, init?.method ?? "GET", url.pathname + url.search, body);
      };
      const printed: unknown[] = [];
      const print = (value: unknown) => void printed.push(value);
      const cld = (args: string[], flags: CloudCliFlags) =>
        serviceAccountCommands.run({
          args,
          flags,
          options: { profile: "test", server: "http://cloud.test", token: "", output: "json", locale: "en" },
          getDefault: async () => undefined,
          setDefault: async () => undefined,
          createApiClient: (base) =>
            hc(new URL(base, "http://cloud.test").href, { fetch: Object.assign(answer, { preconnect: () => {} }) }),
          fetch: (input, init) => answer(input, init),
          readJson: async (response) => response.json(),
          print,
          write: async (value) => print(value),
          error: () => {},
          json: print,
          jsonLine: print,
          table: print,
        });
      await cld(["add", "shelves.shelf", id], { name: "Website form", level: "write" });
      const { account, key } = CreatedSchema.parse(printed[0]);
      expect(await listOf(path)).toMatchObject([{ id: account.id, level: "write", key: { id: key?.id } }]);
      const [owned] = await sql<{ id: string }[]>`SELECT owned_by_id AS id FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
      expect(owned?.id).toBe(id);
      await cld(["set", "shelves.shelf", id, account.id], { level: "read" });
      await cld(["replace-key", "shelves.shelf", id, account.id], { yes: true });
      const [changed] = await listOf(path);
      expect(changed?.level).toBe("read");
      expect(changed?.key?.id).not.toBe(key?.id);
      await cld(["rm", "shelves.shelf", id, account.id], { yes: true });
      expect(await listOf(path)).toEqual([]);
    }
  });

  test("without grants, belonging to the object is the whole right", async () => {
    const id = await sensor();
    const other = await sensor();
    const path = `${SENSOR_ROUTES}/${id}`;
    const { account, key } = await createWithKey(path);
    expect(account.level).toBe("write");
    expect(await levelAt(key.token, `/api/sensors/sensors/${id}`)).toBe("write");
    expect(await levelAt(key.token, `/api/sensors/sensors/${other}`)).toBe(404);
    expect((await send(managerSession, "POST", path, { name: "Too much", level: "admin" })).status).toBe(400);
    expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${account.id}::uuid`).toHaveLength(0);
    // An account under another spelling of the id would not end with the object.
    const capitals = `${SENSOR_ROUTES}/${id.toUpperCase()}`;
    expect((await send(managerSession, "POST", capitals, { name: "Capitals", level: "write", key: {} })).status).toBe(404);
    expect((await send(managerSession, "GET", capitals)).status).toBe(404);
    // The rule of this application: nothing changes while the site rests.
    await sql`UPDATE sensors SET site_active = false WHERE id = ${id}`;
    expect((await send(managerSession, "GET", path)).status).toBe(404);
  });

  describe("who may use the routes", () => {
    /** Every route of one account. The body is valid, so a refusal is about the caller. */
    const requests = (path: string, account: { id: string }, keyId: string): [string, string, unknown?][] => [
      ["GET", path],
      ["POST", path, { name: "Second", level: "write", key: {} }],
      ["POST", path, { name: "Second", level: "write" }],
      ["PATCH", `${path}/${account.id}`, { name: "Renamed" }],
      ["PATCH", `${path}/${account.id}`, { level: "write" }],
      ["GET", `${path}/${account.id}/avatar`],
      ["PUT", `${path}/${account.id}/avatar`, { use: "built" }],
      ["DELETE", `${path}/${account.id}/avatar`],
      ["POST", `${path}/${account.id}/key`, {}],
      ["POST", `${path}/${account.id}/key/${keyId}/replace`, {}],
      ["DELETE", `${path}/${account.id}/key/${keyId}`],
      ["DELETE", `${path}/${account.id}`],
    ];
    const answersOf = async (credential: Credential, list: ReturnType<typeof requests>) => {
      const answers: { status: number; code?: string }[] = [];
      for (const [method, path, body] of list) answers.push(await refusedWith(await send(credential, method, path, body)));
      return answers;
    };
    const statuses = async (credential: Credential, list: ReturnType<typeof requests>) => [
      ...new Set((await answersOf(credential, list)).map((answer) => answer.status)),
    ];
    const keyFor = async (kind: "standalone" | "agent") => {
      const [row] = await sql<
        { id: string }[]
      >`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Organization ${++count}`}, ${kind}) RETURNING id`;
      const made = await serviceAccountCredentials.createApiToken({ serviceAccountId: row!.id, name: "Key", scopes: null });
      if (!made.ok) throw new Error(made.error.message);
      return { id: row!.id, token: made.data.token };
    };
    const limited = async (scopes: ("openid" | "read" | "write" | "admin")[], userId = manager): Promise<Credential> => {
      const client = await clients.getByClientId({ clientId: "cloud-cli" });
      const refresh = await refreshTokens.reserve({
        userId,
        authEpoch: 0,
        client: client!,
        scopes,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      await sql`UPDATE oauth.refresh_token_families SET status = 'active' WHERE id = ${refresh.familyId}::uuid`;
      const answer = await oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
        body: new URLSearchParams({ grant_type: "refresh_token", client_id: "cloud-cli", refresh_token: refresh.refreshToken }),
      });
      return { bearer: z.object({ access_token: z.string() }).parse(await answer.json()).access_token };
    };

    test.each(["with grants", "without grants"])("%s: nobody but a person who manages the object", async (kind) => {
      const [id, elsewhere] = kind === "with grants" ? [await shelf(), await shelf()] : [await sensor(), await sensor()];
      const base = kind === "with grants" ? SHELF_ROUTES : SENSOR_ROUTES;
      const path = `${base}/${id}`;
      const own = await createWithKey(path, kind === "with grants" ? "admin" : "write");
      const other = await createWithKey(`${base}/${elsewhere}`, kind === "with grants" ? "admin" : "write");
      const organization = await keyFor("standalone");
      if (kind === "with grants") {
        const granted = await createAccess({
          principal: { type: "service_account", serviceAccountId: organization.id },
          permission: "admin",
        });
        if (!granted.ok) throw new Error(granted.error.message);
        await sql`INSERT INTO shelf_access (shelf_id, access_id) VALUES (${id}, ${granted.data.id}::uuid)`;
      }
      const list = requests(path, own.account, own.key.id);
      const before = await sql`SELECT id, name, status FROM auth.service_accounts ORDER BY id`;
      expect(await statuses(editorSession, list)).toEqual([403]);
      expect(await statuses({ bearer: own.key.token }, list)).toEqual([403]);
      expect(await statuses({ bearer: other.key.token }, list)).toEqual([403]);
      expect(await statuses({ bearer: organization.token }, list)).toEqual([403]);
      expect(await statuses(null, list)).toEqual([401]);
      expect(await statuses(await limited(["openid", "read"]), list)).toEqual([403]);
      expect(await statuses(await limited(["openid", "read", "write"]), list)).toEqual([403]);

      // Hidden and missing look the same, on every route.
      const missing = requests(`${base}/not-there`, own.account, own.key.id);
      const hidden = await answersOf(strangerSession, list);
      expect(new Set(hidden.map((answer) => answer.status))).toEqual(new Set([404]));
      expect(hidden).toEqual(await answersOf(strangerSession, missing));
      expect(hidden).toEqual(await answersOf(managerSession, missing));

      // The account of one object cannot be reached through another one that the same person manages.
      const crossed = requests(`${base}/${elsewhere}`, own.account, own.key.id).filter(([, route]) => route.includes(own.account.id));
      expect(await statuses(managerSession, crossed)).toEqual([404]);

      expect(await sql`SELECT id, name, status FROM auth.service_accounts ORDER BY id`).toEqual(before);
      expect([await signsIn(own.key.token), await signsIn(other.key.token)]).toEqual([true, true]);
      expect((await send(managerSession, "GET", path)).status).toBe(200);
    });

    test.each(
      (["read", "read write"] as const).flatMap((scope) =>
        (["manager", "editor", "stranger"] as const).map((who) => [scope, who] as const),
      ),
    )("a sign-in with only %s reads what it lacks, whatever is there: %s", async (scope, who) => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const own = await createWithKey(path);
      const before = await listOf(path);
      const credential = await limited(
        ["openid", "read", ...(scope === "read" ? [] : ["write" as const])],
        { manager, editor, stranger }[who],
      );
      for (const at of [path, `${SHELF_ROUTES}/not-there`])
        for (const [method, route, body] of requests(at, own.account, own.key.id)) {
          const answer = await send(credential, method, route, body);
          expect({ method, route, status: answer.status, body: await answer.json() }).toEqual({
            method,
            route,
            status: 403,
            body: {
              code: "ADMIN_SCOPE_REQUIRED",
              message: "This sign-in cannot manage service accounts. Sign in with the OAuth scope admin.",
            },
          });
        }
      expect(await listOf(path)).toEqual(before);
    });

    test("with the scope admin everybody gets the answer that a browser gets", async () => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const own = await createWithKey(path);
      const list = requests(path, own.account, own.key.id);
      const signedIn = (userId: string) => limited(["openid", "read", "write", "admin"], userId);
      const refused = await answersOf(await signedIn(editor), list);
      expect(refused).toEqual(list.map(() => ({ status: 403, code: "FORBIDDEN" })));
      const hidden = await answersOf(await signedIn(stranger), list);
      expect(hidden).toEqual(await answersOf(strangerSession, list));
      const managing = await signedIn(manager);
      expect(hidden).toEqual(await answersOf(managing, requests(`${SHELF_ROUTES}/not-there`, own.account, own.key.id)));
      expect((await send(managing, "GET", path)).status).toBe(200);
      const second = await createWithKey(path, "read", managing);
      expect((await send(managing, "PATCH", `${path}/${second.account.id}`, { level: "write" })).status).toBe(200);
      expect((await send(managing, "DELETE", `${path}/${second.account.id}`)).status).toBe(200);
    });

    test("an administrator without access to the object gets no more than anybody else", async () => {
      const id = await shelf();
      const own = await createWithKey(`${SHELF_ROUTES}/${id}`);
      const list = requests(`${SHELF_ROUTES}/${id}`, own.account, own.key.id);
      const administrator = await person(true);
      expect(await statuses(await sessionOf(administrator), list)).toEqual([404]);
      expect(await statuses(await limited(["openid", "read", "write", "admin"], administrator), list)).toEqual([404]);
    });

    test("a personal key manages accounts, but no key makes, replaces or ends a key", async () => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const own = await createWithKey(path);
      const user = await loadCurrentUser({ userId: manager });
      const personal = await serviceAccountCredentials.createUserApiToken({
        user: user!,
        browserSignIn: await createTestBrowserSignIn(manager),
        name: "Laptop",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      if (!personal.ok) throw new Error(personal.error.message);
      const credential = { bearer: personal.data.token };
      const account = `${path}/${own.account.id}`;
      for (const [method, route, body] of [
        ["POST", path, { name: "Second", level: "write", key: {} }],
        ["POST", `${account}/key`, {}],
        ["POST", `${account}/key/${own.key.id}/replace`, {}],
        ["DELETE", `${account}/key/${own.key.id}`],
        ["DELETE", account],
      ] as const)
        expect(await refusedWith(await send(credential, method, route, body))).toEqual({ status: 403, code: "API_KEY_CANNOT_CHANGE_KEYS" });
      expect((await send(credential, "GET", path)).status).toBe(200);
      expect((await send(credential, "PATCH", account, { level: "read" })).status).toBe(200);
      expect((await create(path, "read", credential, null)).key).toBeNull();

      expect((await send(credential, "PATCH", account, { level: "admin" })).status).toBe(200);
      const [raised] = await sql`SELECT actor_user_id, actor_account_kind, actor_account_id, metadata->>'level' AS level FROM audit.events
        WHERE action = 'service_account.update' AND outcome = 'allowed' AND target_id = ${own.account.id}
        ORDER BY created_at DESC, id DESC LIMIT 1`;
      expect(raised).toEqual({
        actor_user_id: manager,
        actor_account_kind: "service_account",
        actor_account_id: personal.data.credential.serviceAccountId,
        level: "admin",
      });
      // The level stays when the personal key ends.
      const ended = await serviceAccountCredentials.revoke({ credentialId: personal.data.credential.id, actor: user! });
      expect([ended.ok, await signsIn(personal.data.token)]).toEqual([true, false]);
      expect(await levelAt(own.key.token, `/api/shelves/shelves/${id}`)).toBe("admin");
    });
  });

  describe("a change to an account of an object first checks that the account belongs to this object", () => {
    type Target = { account: string; key: string };
    /** Every change of an account that exists, with its action in the audit log. */
    const changes: Record<string, { method: string; rest: (keyId: string) => string; body?: unknown; action: string }> = {
      "its name": { method: "PATCH", rest: () => "", body: { name: "Renamed" }, action: "service_account.update" },
      "its level": { method: "PATCH", rest: () => "", body: { level: "read" }, action: "service_account.update" },
      "its picture": { method: "PUT", rest: () => "/avatar", body: { use: "built" }, action: "service_account.avatar.update" },
      "its photo": { method: "DELETE", rest: () => "/avatar", action: "service_account.avatar.clear" },
      "a new key": { method: "POST", rest: () => "/key", body: {}, action: "service_account_credential.create" },
      "another key": {
        method: "POST",
        rest: (key) => `/key/${key}/replace`,
        body: {},
        action: "service_account_credential.replace",
      },
      "no key any more": { method: "DELETE", rest: (key) => `/key/${key}`, action: "service_account_credential.revoke" },
      "its deletion": { method: "DELETE", rest: () => "", action: "service_account.delete" },
    };
    const NOT_FOUND = { status: 404, body: { code: "NOT_FOUND", message: "Service account not found" } };
    const HIDDEN = { status: 404, body: { code: "NOT_FOUND", message: "Object not found" } };
    const NOT_MANAGING = {
      status: 403,
      body: { code: "FORBIDDEN", message: "Only a person who manages this object can use its service accounts." },
    };
    const NAME = "Night report";
    let id: string;
    let owner: string;
    /** The account of another person, the one of another object, and an ID that nobody has. */
    let elsewhere: Target[];
    let here: Target;
    const unknown: Target = { account: crypto.randomUUID(), key: crypto.randomUUID() };

    beforeAll(async () => {
      id = await shelf();
      owner = await person();
      const made = await serviceAccounts.createOwnOfPerson({ name: NAME, userId: owner, createdBy: owner });
      if (!made.ok) throw new Error(made.error.message);
      const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: made.data.id, name: NAME, scopes: null });
      if (!key.ok) throw new Error(key.error.message);
      const atOther = await createWithKey(`${SHELF_ROUTES}/${await shelf()}`);
      await sql`UPDATE auth.service_accounts SET name = ${NAME} WHERE id = ${atOther.account.id}::uuid`;
      const own = await createWithKey(`${SHELF_ROUTES}/${id}`);
      elsewhere = [{ account: made.data.id, key: key.data.credential.id }, { account: atOther.account.id, key: atOther.key.id }, unknown];
      here = { account: own.account.id, key: own.key.id };
    });

    const withChange = async <T>(account: string, run: () => Promise<T>): Promise<T> => {
      const changed = Promise.withResolvers<void>();
      const go = gate();
      const other = sql.begin(async (tx) => {
        await tx`UPDATE auth.service_accounts SET created_at = created_at WHERE id = ${account}::uuid`;
        changed.resolve();
        await go.promise;
      });
      await Promise.race([changed.promise, other]);
      try {
        return await run();
      } finally {
        go.resolve();
        await other;
      }
    };
    type Change = (typeof changes)[string];
    /** The answer, and what the audit log has of this request. */
    const answerOf = async (credential: Credential, { method, rest, body }: Change, target: Target, changed: boolean) => {
      const [last] = await sql<{ id: string }[]>`SELECT COALESCE(max(id), 0)::text AS id FROM audit.events`;
      const ask = () => send(credential, method, `${SHELF_ROUTES}/${id}/${target.account}${rest(target.key)}`, body);
      const response = await (changed ? withChange(target.account, ask) : ask());
      const logged = await sql`SELECT action, outcome, actor_user_id, target_type, target_id, target_label, error_code, reason, metadata
        FROM audit.events WHERE id > ${last!.id}::bigint AND action <> 'service_account_credential.authenticate' ORDER BY id`;
      return { answer: { status: response.status, body: await response.json() }, logged: [...logged] };
    };
    const entryOf = ({ action }: Change, target: Target, actor: string, { status, body }: typeof NOT_FOUND) => {
      const key = action === "service_account_credential.create" || action === "service_account_credential.replace";
      return {
        action,
        outcome: status === 403 ? "denied" : "failed",
        actor_user_id: actor,
        target_type: key ? "service_account_credential" : "service_account",
        target_id: key ? null : target.account,
        target_label: null,
        error_code: body.code,
        reason: body.message,
        metadata: {
          appId: SHELVES,
          resourceType: "shelf",
          resourceId: id,
          ...(key ? { kind: "api_token", serviceAccountId: target.account } : {}),
          ...(action === "service_account_credential.create" ? { access: "full" } : {}),
          ...(action === "service_account_credential.replace" ? { replacedCredentialId: target.key } : {}),
        },
      };
    };
    const callers = {
      "a person who manages the object": () => ({ id: manager, session: managerSession, elsewhere: NOT_FOUND, here: null }),
      "a person who may only change the object": () => ({
        id: editor,
        session: editorSession,
        elsewhere: NOT_MANAGING,
        here: NOT_MANAGING,
      }),
      "a person without access to the object": () => ({ id: stranger, session: strangerSession, elsewhere: HIDDEN, here: HIDDEN }),
    };
    const cases = Object.keys(changes).flatMap((change) =>
      (Object.keys(callers) as (keyof typeof callers)[]).map((caller) => [change, caller] as const),
    );

    test.each(cases)("%s, for %s", async (name, who) => {
      const change = changes[name]!;
      const caller = callers[who]();
      const before = await sql`SELECT * FROM auth.service_accounts ORDER BY id`;
      const keys = await sql`SELECT id, status FROM auth.service_account_credentials ORDER BY id`;
      for (const changed of [false, true]) {
        for (const target of elsewhere) {
          const seen = await answerOf(caller.session, change, target, changed);
          expect(seen).toEqual({ answer: caller.elsewhere, logged: [entryOf(change, target, caller.id, caller.elsewhere)] });
          expect(JSON.stringify(seen)).not.toContain(NAME);
          expect(JSON.stringify(seen)).not.toContain(owner);
        }
        if (caller.here)
          expect(await answerOf(caller.session, change, here, changed)).toEqual({
            answer: caller.here,
            logged: [entryOf(change, here, caller.id, caller.here)],
          });
      }
      expect(await sql`SELECT * FROM auth.service_accounts ORDER BY id`).toEqual(before);
      expect(await sql`SELECT id, status FROM auth.service_account_credentials ORDER BY id`).toEqual(keys);
      if (caller.here) return;
      // At the account of this object every answer is as before.
      const own = await createWithKey(`${SHELF_ROUTES}/${id}`);
      const target = { account: own.account.id, key: own.key.id };
      if (name === "a new key") await send(managerSession, "DELETE", `${SHELF_ROUTES}/${id}/${target.account}/key/${target.key}`);
      const busy = await answerOf(caller.session, change, target, true);
      expect(busy.answer).toEqual({
        status: 409,
        body: { code: "CONFLICT", message: "Access permissions are being updated. Try again.", retryable: true },
      });
      const done = await answerOf(caller.session, change, target, false);
      expect(done.answer.status).toBe(change.method === "POST" ? 201 : 200);
      expect(done.logged).toMatchObject([{ action: change.action, outcome: "allowed", actor_user_id: caller.id }]);
    });

    test("a change that the sign-in does not allow is in the audit log too", async () => {
      for (const change of Object.values(changes)) {
        const { account, key } = await createWithKey(`${SHELF_ROUTES}/${id}`, "admin");
        const target = { account: account.id, key: key.id };
        const seen = await answerOf({ bearer: key.token }, change, target, false);
        expect(seen.answer).toEqual(NOT_MANAGING);
        expect(seen.logged).toMatchObject([{ ...entryOf(change, target, manager, NOT_MANAGING), actor_user_id: null }]);
      }
    });

    test("a key that was replaced before is refused, and the audit log says so", async () => {
      const own = await createWithKey(`${SHELF_ROUTES}/${id}`);
      const target = { account: own.account.id, key: own.key.id };
      const replace = changes["another key"]!;
      expect((await answerOf(managerSession, replace, target, false)).answer.status).toBe(201);
      const gone = { status: 409, body: { code: "CONFLICT", message: "This API key was already replaced or revoked" } };
      expect(await answerOf(managerSession, replace, target, false)).toEqual({
        answer: gone,
        logged: [entryOf(replace, target, manager, gone)],
      });
    });

    test("the key of a disabled account is not replaced, and the audit log says so", async () => {
      const own = await createWithKey(`${SHELF_ROUTES}/${id}`);
      const target = { account: own.account.id, key: own.key.id };
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${target.account}::uuid`;
      const disabled = { status: 400, body: { code: "SERVICE_ACCOUNT_NOT_ACTIVE", message: "Service account is disabled" } };
      const replace = changes["another key"]!;
      expect(await answerOf(managerSession, replace, target, false)).toEqual({
        answer: disabled,
        logged: [entryOf(replace, target, manager, disabled)],
      });
    });

    test("of two new keys for one account one is refused, and the audit log has both", async () => {
      const { account } = await create(`${SHELF_ROUTES}/${id}`, "write", managerSession, null);
      const add = () => send(managerSession, "POST", `${SHELF_ROUTES}/${id}/${account.id}/key`, {});
      const answers = await Promise.all([add(), add()]);
      expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
      const logged = await sql<{ outcome: string }[]>`SELECT outcome FROM audit.events
        WHERE action = 'service_account_credential.create' AND metadata->>'serviceAccountId' = ${account.id} ORDER BY outcome`;
      expect(logged.map(({ outcome }) => outcome)).toEqual(["allowed", "failed"]);
    });
  });

  test("a new key enters every application for all signed-in people and finds only what is shared with its account", async () => {
    const id = await shelf();
    const { account, key } = await createWithKey(`${SENSOR_ROUTES}/${await sensor()}`);
    const enters = async (access: AppAccessRule, appId = "elsewhere") => {
      const app = new Hono<AuthContext>().use("*", entry(appId, access)).get("/", (c) => c.text("in"));
      return (await app.request("http://cloud.test/", { headers: headersOf({ bearer: key.token }) })).status;
    };
    expect(await enters(appAccess.signedIn())).toBe(200);
    expect(await enters(appAccess.roles(["admin"]))).toBe(403);
    expect(await enters(appAccess.grants(), "listed")).toBe(403);
    await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES ('listed', now())
      ON CONFLICT (app_id) DO UPDATE SET configured_at = now()`;
    const listed = await createAccess({ principal: { type: "service_account", serviceAccountId: account.id }, permission: "read" });
    if (!listed.ok) throw new Error(listed.error.message);
    await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES ('listed', ${listed.data.id}::uuid)`;
    expect(await enters(appAccess.grants(), "listed")).toBe(200);

    expect(await levelAt(key.token, `/api/shelves/shelves/${id}`)).toBe(404);
    const shared = await createAccess({ principal: { type: "service_account", serviceAccountId: account.id }, permission: "write" });
    if (!shared.ok) throw new Error(shared.error.message);
    await sql`INSERT INTO shelf_access (shelf_id, access_id) VALUES (${id}, ${shared.data.id}::uuid)`;
    expect(await levelAt(key.token, `/api/shelves/shelves/${id}`)).toBe("write");
  });

  describe("the account of an object manages only this object", () => {
    test("for a new entry and for a raised one, whoever writes it", async () => {
      const id = await shelf();
      const other = await shelf();
      const { account } = await createWithKey(`${SHELF_ROUTES}/${id}`, "read");
      const principal = { type: "service_account" as const, serviceAccountId: account.id };
      const refused = { ok: false, error: { code: "ACCOUNT_MANAGES_ONLY_ITS_OBJECT", status: 403 } };
      for (const object of [undefined, shelfRef(other), { type: "other.shelf", id }])
        expect(await createAccess({ principal, permission: "admin", object })).toMatchObject(refused);
      const elsewhere = await createAccess({ principal, permission: "write" });
      if (!elsewhere.ok) throw new Error(elsewhere.error.message);
      for (const object of [undefined, shelfRef(other), { type: "other.shelf", id }])
        expect(await updateAccess({ id: elsewhere.data.id, permission: "admin", object })).toMatchObject(refused);
      const [entry] = await sql`SELECT permission FROM auth.access WHERE id = ${elsewhere.data.id}::uuid`;
      expect(entry).toEqual({ permission: "write" });
      expect(await createAccess({ principal, permission: "admin", object: shelfRef(id) })).toMatchObject({ ok: true });
      expect(await updateAccess({ id: elsewhere.data.id, permission: "admin", object: shelfRef(id) })).toMatchObject({ ok: true });
    });
  });

  describe("at the same moment", () => {
    /** Runs `first` until it holds the object, then starts `second`, and lets `first` finish once `second` waits. */
    const overlap = async <A, B>(first: () => Promise<A>, second: () => Promise<B>) => {
      const reached = Promise.withResolvers<void>();
      const go = gate();
      whileLocked = async () => {
        whileLocked = undefined;
        reached.resolve();
        await go.promise;
      };
      const one = first();
      await Promise.race([reached.promise, one.then(async (outcome) => Promise.reject(await tooEarly(outcome)))]);
      const two = second();
      await untilItWaits(two);
      go.resolve();
      return Promise.all([one, two]);
    };

    // Both changes wait before the object, which somebody else holds, each with every lock that it takes before. Whoever takes
    // less than it needs there asks for the rest later, and the two then block each other.
    describe("a deletion and another change of accounts, in both orders", () => {
      let colleague: string;
      let colleagueSession: Credential;
      beforeAll(async () => {
        colleague = await person();
        colleagueSession = await sessionOf(colleague);
      });
      const shared = async () => {
        const id = await shelf();
        await share(id, colleague, "admin");
        const path = `${SHELF_ROUTES}/${id}`;
        return { id, path, account: (await createWithKey(path)).account.id };
      };
      type Shared = Awaited<ReturnType<typeof shared>>;
      const remove =
        (credential: Credential, { path }: Shared, account: string) =>
        () =>
          send(credential, "DELETE", `${path}/${account}`);
      const answersInOrder = async (objects: Shared[], changes: (() => Promise<Response>)[]) => {
        const ids = objects.map(({ id }) => id);
        const take = (id: string) => sql`SELECT pg_advisory_xact_lock(hashtextextended('shelf:' || ${id}, 0))`;
        beforeLock = async (tx, id) => {
          if (await makesTheChange(tx)) await tx`${take(id)}`;
        };
        const answers = await inLockOrder(async (holder) => {
          for (const id of ids) await holder`${take(id)}`;
        }, changes);
        return Promise.all(answers.map(async (answer) => ({ status: answer.status, body: await answer.json() })));
      };
      const done = { status: 200, body: { deleted: true } };
      const orders = [
        ["the first person before the second", false],
        ["the second person before the first", true],
      ] as const;

      test.each(orders)(
        "of two deletions of one account one deletes it, and the other one reads that it is gone: %s",
        async (_, turned) => {
          const object = await shared();
          const people = [managerSession, colleagueSession];
          const changes = (turned ? people.reverse() : people).map((credential) => remove(credential, object, object.account));
          const [first, second] = await answersInOrder([object], changes);
          expect(first).toEqual(done);
          expect(second).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
          expect(await writtenAt(shelfRef(object.id))).toEqual({ accounts: 0, keys: 0 });
        },
      );

      test.each(orders)("two people delete two accounts, of one object and of two: %s", async (_, turned) => {
        const [one, two] = [await shared(), await shared()];
        const next = (await createWithKey(one.path)).account.id;
        for (const pair of [
          [remove(managerSession, one, one.account), remove(colleagueSession, one, next)],
          [remove(managerSession, one, (await createWithKey(one.path)).account.id), remove(colleagueSession, two, two.account)],
        ])
          expect(await answersInOrder([one, two], turned ? pair.reverse() : pair)).toEqual([done, done]);
        for (const { id } of [one, two]) expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
      });

      test.each([
        [
          "an account is created",
          (object: Shared) => () => send(colleagueSession, "POST", object.path, { name: "Late", level: "write", key: {} }),
          201,
        ],
        [
          "another account changes",
          (object: Shared, next: string) => () => send(colleagueSession, "PATCH", `${object.path}/${next}`, { level: "read" }),
          200,
        ],
        [
          "another account gets a key",
          (object: Shared, next: string) => () => send(colleagueSession, "POST", `${object.path}/${next}/key`, {}),
          201,
        ],
      ] as const)("while one account is deleted, %s", async (_, change, status) => {
        for (const turned of [false, true]) {
          const object = await shared();
          const next = (await create(object.path, "write", managerSession, null)).account.id;
          const pair = [remove(managerSession, object, object.account), change(object, next)];
          const answers = await answersInOrder([object], turned ? pair.reverse() : pair);
          expect(answers.map((answer) => answer.status)).toEqual(turned ? [status, 200] : [200, status]);
          expect((await listOf(object.path)).map(({ id }) => id)).not.toContain(object.account);
        }
      });
    });

    test("an object that ends while an account is created leaves none", async () => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const [created] = await overlap(
        () => send(managerSession, "POST", path, { name: "Late", level: "admin", key: {} }),
        () => deleteShelf(id),
      );
      // Created before the end: it ends with the object. The answer may already say that nothing is there.
      expect([201, 404]).toContain(created.status);
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
    });

    test("an account that is created while the object ends is refused", async () => {
      const id = await shelf();
      const reached = Promise.withResolvers<void>();
      const go = gate();
      const ended = as(SHELVES, () =>
        sql.begin(async (tx) => {
          await tx`DELETE FROM shelves WHERE id = ${id}`;
          await resourceEnded(tx, shelfRef(id));
          reached.resolve();
          await go.promise;
        }),
      );
      await reached.promise;
      const created = send(managerSession, "POST", `${SHELF_ROUTES}/${id}`, { name: "Late", level: "admin", key: {} });
      await untilItWaits(created);
      go.resolve();
      await ended;
      expect((await created).status).toBe(404);
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
    });

    test("the database refuses an account for an application that did not lock its object", async () => {
      const actor = await loadCurrentUser({ userId: manager });
      const creations = [
        (id: string) => serviceAccounts.createResourceBound({ name: "Late", appId: SHELVES, resourceType: "shelf", resourceId: id }),
        (id: string) =>
          serviceAccountCredentials.createServiceAccountWithKey({
            owner: {
              type: "resource",
              appId: SHELVES,
              resourceType: "shelf",
              resourceId: id,
              actor: actor!,
              accessSubject: { type: "user", userId: manager },
              authorize: async () => ok(),
            },
            name: "Late",
          }),
      ];
      for (const create of creations) {
        const id = await shelf();
        const reached = Promise.withResolvers<void>();
        const go = gate();
        const ended = as(SHELVES, () =>
          sql.begin(async (tx) => {
            await resourceEnded(tx, shelfRef(id));
            reached.resolve();
            await go.promise;
          }),
        );
        await reached.promise;
        const created = create(id);
        await untilItWaits(created);
        go.resolve();
        await ended;
        expect(await created).toMatchObject({ ok: false, error: { status: 404 } });
        expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
      }
    });

    // One change holds the account and waits for the object, the deletion holds the object and waits for the account, and
    // the read waits in between. Postgres ends the one that waited first, which is the read.
    test.each([
      ["the list", 200, "GET", "", undefined],
      ["the picture", 200, "GET", "/avatar", undefined],
      ["a new key", 201, "POST", "/key", {}],
    ] as const)("%s survives two changes that block each other", async (_name, status, method, rest, body) => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const { account } = await create(path, "write", managerSession, null);
      const holdsAccount = Promise.withResolvers<void>();
      const goOn = gate();
      beforeLock = async (tx) => {
        if (!(await makesTheChange(tx))) return;
        beforeLock = undefined;
        holdsAccount.resolve();
        await goOn.promise;
      };
      const changed = send(managerSession, "PATCH", `${path}/${account.id}`, { level: "read" });
      await Promise.race([holdsAccount.promise, changed.then(async (outcome) => Promise.reject(await tooEarly(outcome)))]);
      const reached = Promise.withResolvers<void>();
      const go = gate();
      const ended = as(SHELVES, () =>
        sql.begin(async (tx) => {
          await tx`SELECT 1 FROM shelves WHERE id = ${id} FOR UPDATE`;
          reached.resolve();
          await go.promise;
          await resourceEnded(tx, shelfRef(id));
        }),
      ).then(
        () => "ended",
        (error: unknown) => error,
      );
      await reached.promise;
      const read = send(managerSession, method, rest ? `${path}/${account.id}${rest}` : path, body);
      await untilItWaits(read);
      goOn.resolve();
      await untilItWaits(changed, 2);
      go.resolve();
      // Which of the two changes goes through is up to Postgres. If the object ended, the read finds nothing.
      const outcome = await ended;
      if (outcome !== "ended") expect(outcome).toBeInstanceOf(AccessMutationBusyError);
      expect((await read).status).toBe(outcome === "ended" ? 404 : status);
      expect([200, 404, 409]).toContain((await changed).status);
    });

    test("no route answers with an internal error when another change gets in the way", async () => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const { account, key } = await createWithKey(path);
      const bare = (await create(path, "write", managerSession, null)).account;
      const one = `${path}/${account.id}`;
      const routes = [
        ["GET", path, undefined],
        ["GET", `${one}/avatar`, undefined],
        ["POST", `${path}/${bare.id}/key`, {}],
        ["POST", `${one}/key/${key.id}/replace`, {}],
        ["POST", path, { name: "Late", level: "write", key: {} }],
        ["POST", path, { name: "Late", level: "write" }],
        ["PATCH", one, { name: "Late" }],
        ["PUT", `${one}/avatar`, { use: "built" }],
        ["DELETE", `${one}/avatar`, undefined],
        ["DELETE", `${one}/key/${key.id}`, undefined],
        ["DELETE", one, undefined],
      ] as const;
      let tries = 0;
      const conflict = (state: string) => () => {
        tries++;
        return sql.unsafe(`DO $$ BEGIN RAISE EXCEPTION 'In the way' USING ERRCODE = '${state}'; END $$`);
      };
      const before = await listOf(path);
      try {
        // A deadlock, a lock that took too long, and a transaction that could not be put in an order. What only reads runs
        // again, also the question before a change. The change itself does not.
        for (const state of ["40P01", "55P03", "40001"])
          for (const onlyInTheChange of [false, true])
            for (const [method, route, body] of routes) {
              if (onlyInTheChange && method === "GET") continue;
              tries = 0;
              const inTheWay = conflict(state);
              whileLocked = async (tx) => {
                if (!onlyInTheChange || (await makesTheChange(tx))) await inTheWay();
              };
              const response = await send(managerSession, method, route, body);
              expect({ method, route, state, tries, ...(await refusedWith(response)) }).toEqual({
                method,
                route,
                state,
                tries: onlyInTheChange || (method === "POST" && route === path) ? 1 : 3,
                status: 409,
                code: "CONFLICT",
              });
            }
        // Once in the way: a read runs again and answers as always.
        whileLocked = () => {
          whileLocked = undefined;
          return conflict("40P01")();
        };
        expect(await listOf(path)).toEqual(before);
      } finally {
        whileLocked = undefined;
      }
    });

    /** `run` waits for what the other transaction holds, which then waits for a row of the first one. */
    const blocked = async (hold: (tx: TransactionSQL) => Promise<unknown>, run: (tx: TransactionSQL) => Promise<unknown>) => {
      const row = await shelf();
      const held = Promise.withResolvers<void>();
      const running = Promise.withResolvers<{ run: Promise<unknown> }>();
      const other = sql.begin(async (tx) => {
        // Postgres ends the transaction that notices the deadlock first. This one looks much later, so it is always `run`.
        await tx`SET LOCAL deadlock_timeout = '1min'`.simple();
        await hold(tx);
        held.resolve();
        await untilItWaits((await running.promise).run);
        await tx`SELECT 1 FROM shelves WHERE id = ${row} FOR UPDATE`;
      });
      const outcome = await sql
        .begin(async (tx) => {
          await tx`SELECT 1 FROM shelves WHERE id = ${row} FOR UPDATE`;
          await held.promise;
          const started = (async () => run(tx))();
          running.resolve({ run: started });
          await started;
        })
        .then(
          () => "done",
          (error: unknown) => error,
        );
      await other;
      return outcome;
    };
    const ruleOf = (id: string) => ({ owner: shelfRef(id), for: { type: "shelves.rule", id: "1" } });
    const keep = (id: string) => (tx: TransactionSQL) => ensureManagedServiceAccount({ ...ruleOf(id), name: "Rule" }, { db: tx });
    const end = (id: string) => (tx: TransactionSQL) => resourceEnded(tx, shelfRef(id));
    test.each([
      ["resourceEnded()", keep, end],
      ["resourceRestored()", keep, (id: string) => (tx: TransactionSQL) => resourceRestored(tx, shelfRef(id))],
      ["ensureManagedServiceAccount()", end, keep],
      [
        "removeManagedServiceAccount()",
        (id: string) => (tx: TransactionSQL) => tx`SELECT 1 FROM auth.service_accounts WHERE owned_by_id = ${id} FOR UPDATE`,
        (id: string) => (tx: TransactionSQL) => removeManagedServiceAccount(ruleOf(id), { db: tx }),
      ],
      [
        "createResourceBound()",
        end,
        (id: string) => (tx: TransactionSQL) =>
          serviceAccounts.createResourceBound({ name: "Late", appId: SHELVES, resourceType: "shelf", resourceId: id }, tx),
      ],
    ])("%s tells the application that its transaction can run again", async (name, hold, run) => {
      const id = await shelf();
      await as(SHELVES, async () => {
        if (name === "removeManagedServiceAccount()") await ensureManagedServiceAccount({ ...ruleOf(id), name: "Rule" });
        expect(await blocked(hold(id), run(id))).toBeInstanceOf(AccessMutationBusyError);
      });
    });

    test("a person who loses the right to manage while creating creates nothing", async () => {
      const id = await shelf();
      const [entry] = await sql<{ id: string }[]>`SELECT a.id FROM shelf_access s JOIN auth.access a ON a.id = s.access_id
        WHERE s.shelf_id = ${id} AND a.user_id = ${manager}::uuid`;
      const reached = Promise.withResolvers<void>();
      const go = gate();
      const lost = sql.begin(async (tx) => {
        await tx`SELECT 1 FROM shelves WHERE id = ${id} FOR UPDATE`;
        await updateAccess({ id: entry!.id, permission: "write" }, tx);
        reached.resolve();
        await go.promise;
      });
      await reached.promise;
      const created = send(managerSession, "POST", `${SHELF_ROUTES}/${id}`, { name: "Late", level: "admin", key: {} });
      await untilItWaits(created);
      go.resolve();
      await lost;
      expect((await created).status).toBe(403);
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
    });

    test("of two replacements of one key one is refused, and one key works", async () => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const { account, key } = await createWithKey(path);
      const replace = () => send(managerSession, "POST", `${path}/${account.id}/key/${key.id}/replace`, {});
      const answers = await Promise.all([replace(), replace()]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      const [row] = await sql<{ active: number }[]>`SELECT count(*)::int AS active FROM auth.service_account_credentials
        WHERE service_account_id = ${account.id}::uuid AND status = 'active'`;
      expect(row).toEqual({ active: 1 });
      expect(await signsIn(key.token)).toBe(false);
    });
  });

  test("the account keeps working after the person who created it is gone", async () => {
    const id = await shelf();
    const creator = await person();
    await share(id, creator, "admin");
    const { key } = await create(`${SHELF_ROUTES}/${id}`, "write", await sessionOf(creator));
    await sql`DELETE FROM auth.users WHERE id = ${creator}::uuid`;
    expect(await levelAt(key!.token, `/api/shelves/shelves/${id}`)).toBe("write");
  });

  describe("the end of an object", () => {
    test("ends every account in the same transaction, at every object and with an open connection", async () => {
      const id = await shelf();
      const other = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const byHand = await createWithKey(path, "admin");
      const survivor = await createWithKey(`${SHELF_ROUTES}/${other}`);
      const kept = await as(SHELVES, () =>
        ensureManagedServiceAccount({ owner: shelfRef(id), for: { type: "shelves.rule", id: "1" }, name: "Rule" }),
      );
      if (!kept.ok) throw new Error(kept.error.message);
      const code = await insertCodeAccount(`${shelfRef(id).type}:${id}`);
      for (const serviceAccountId of [byHand.account.id, kept.data.id, code.id]) {
        const granted = await createAccess({ principal: { type: "service_account", serviceAccountId }, permission: "write" });
        if (!granted.ok) throw new Error(granted.error.message);
        await sql`INSERT INTO shelf_access (shelf_id, access_id) VALUES (${other}, ${granted.data.id}::uuid)`;
      }
      let revalidate = async () => false;
      const live = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => {
        revalidate = appAccessRevalidator(c, { id: SHELVES, access: appAccess.signedIn() });
        return c.text("open");
      });
      expect((await live.request("http://cloud.test/", { headers: headersOf({ bearer: byHand.key.token }) })).status).toBe(200);
      expect([await revalidate(), await levelAt(byHand.key.token, `/api/shelves/shelves/${other}`)]).toEqual([true, "write"]);

      // A rollback changes nothing.
      await expect(
        as(SHELVES, () =>
          sql.begin(async (tx) => {
            await resourceEnded(tx, shelfRef(id));
            throw new Error("Rolled back");
          }),
        ),
      ).rejects.toThrow("Rolled back");
      expect([await revalidate(), await signsIn(byHand.key.token), (await listOf(path)).length]).toEqual([true, true, 3]);
      expect(await sql`SELECT 1 FROM auth.ended_resources WHERE id = ${id}`).toHaveLength(0);

      await sql`DELETE FROM events.outbox`;
      await deleteShelf(id);
      expect([await revalidate(), await signsIn(byHand.key.token)]).toEqual([false, false]);
      const left = await sql`SELECT id, status FROM auth.service_accounts WHERE owned_by_id = ${id}`;
      // Core ends the Code together with its account. Until then the account is disabled.
      expect(left).toEqual([{ id: code.id, status: "disabled" }]);
      expect(
        await sql`SELECT 1 FROM auth.access WHERE service_account_id IN ${sql([byHand.account.id, kept.data.id, code.id])}`,
      ).toHaveLength(0);
      const told = await sql<{ kind: string; payload: unknown }[]>`SELECT kind, payload FROM events.outbox`;
      expect(told.filter((row) => row.kind === "code_owner_deleted")).toHaveLength(1);
      const heard = JSON.stringify(told.filter((row) => row.kind === "live"));
      for (const accountId of [byHand.account.id, kept.data.id, code.id]) expect(heard).toContain(accountId);
      expect(await signsIn(survivor.key.token)).toBe(true);
      expect(await serviceAccounts.setStatus({ id: code.id, status: "active" })).toMatchObject({
        ok: false,
        error: { code: "SERVICE_ACCOUNT_OBJECT_ENDED", status: 409 },
      });
    });

    test("nothing comes back, also not with a restored object, which gets new accounts", async () => {
      const id = await shelf();
      const { key } = await createWithKey(`${SHELF_ROUTES}/${id}`);
      await deleteShelf(id);
      const late = () => serviceAccounts.createResourceBound({ name: "Late", appId: SHELVES, resourceType: "shelf", resourceId: id });
      expect(await late()).toMatchObject({ ok: false, error: { status: 404 } });
      expect(
        await as(SHELVES, () => ensureManagedServiceAccount({ owner: shelfRef(id), for: { type: "shelves.rule", id: "1" }, name: "Rule" })),
      ).toMatchObject({ ok: false, error: { status: 404 } });
      await as(SHELVES, () =>
        sql.begin(async (tx) => {
          await tx`INSERT INTO shelves (id) VALUES (${id})`;
          await resourceRestored(tx, shelfRef(id));
        }),
      );
      await share(id, manager, "admin");
      expect(await signsIn(key.token)).toBe(false);
      expect(await listOf(`${SHELF_ROUTES}/${id}`)).toEqual([]);
      const fresh = await createWithKey(`${SHELF_ROUTES}/${id}`);
      expect(await levelAt(fresh.key.token, `/api/shelves/shelves/${id}`)).toBe("write");
    });

    test("an application ends and restores only its own objects", async () => {
      const id = await shelf();
      for (const change of [resourceEnded, resourceRestored])
        await expect(as(SENSORS, () => sql.begin((tx) => change(tx, shelfRef(id))))).rejects.toThrow("its own objects");
    });

    test("a refused account leaves the transaction of the application usable", async () => {
      const id = await shelf();
      await deleteShelf(id);
      const creations = [
        (tx: TransactionSQL) =>
          serviceAccounts.createResourceBound({ name: "Late", appId: SHELVES, resourceType: "shelf", resourceId: id }, tx),
        (tx: TransactionSQL) =>
          ensureManagedServiceAccount({ owner: shelfRef(id), for: { type: "shelves.rule", id: "1" }, name: "Rule" }, { db: tx }),
      ];
      for (const create of creations) {
        const done = await as(SHELVES, () =>
          sql.begin(async (tx) => {
            const refused = await create(tx);
            const [after] = await tx`SELECT 1 AS works`;
            return { refused, after };
          }),
        );
        expect(done).toMatchObject({ refused: { ok: false, error: { status: 404 } }, after: { works: 1 } });
      }
    });

    test("an end that waits too long for one of the accounts says that it can run again", async () => {
      const id = await shelf();
      const { account } = await createWithKey(`${SHELF_ROUTES}/${id}`);
      await sql.begin(async (holder) => {
        await holder`SELECT 1 FROM auth.service_accounts WHERE id = ${account.id}::uuid FOR UPDATE`;
        await expect(deleteShelf(id)).rejects.toBeInstanceOf(AccessMutationBusyError);
      });
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 1, keys: 1 });
      await deleteShelf(id);
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
    });

    test("Code that is created while its object ends is refused", async () => {
      // Core asked the application before. The database asks again under the lock.
      const id = await shelf();
      const reached = Promise.withResolvers<void>();
      const go = gate();
      const ended = as(SHELVES, () =>
        sql.begin(async (tx) => {
          await resourceEnded(tx, shelfRef(id));
          reached.resolve();
          await go.promise;
        }),
      );
      await reached.promise;
      const created = insertCodeAccount(`${shelfRef(id).type}:${id}`).then(
        () => "created",
        (error: { constraint?: string }) => error.constraint,
      );
      await untilItWaits(created);
      go.resolve();
      await ended;
      expect(await created).toBe("service_account_object_ended");
    });
  });

  // An application that does not lock its object: it finds the object, then the object ends, then it adds the account.
  describe("a transaction that began before the object ended", () => {
    const LEVELS = ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"];
    const NEEDS = "needs a READ COMMITTED transaction";
    const inLevel = <T>(level: string, run: (tx: TransactionSQL) => Promise<T>) => sql.begin(`ISOLATION LEVEL ${level}`, run);
    const ownRef = (id: string) => ({ owner: shelfRef(id), for: { type: "shelves.rule", id: "1" } });
    const codeAt = (tx: TransactionSQL, id: string) =>
      createCodeServiceAccount(tx, {
        codeId: `c_${id}`,
        owner: { kind: "resource", ref: shelfRef(id) },
        title: "Late",
        createdBy: manager,
      });
    let token: string | undefined;
    const ways = {
      "an account with a key": async (tx: TransactionSQL, id: string) => {
        const account = await serviceAccounts.createResourceBound(
          { name: "Late", appId: SHELVES, resourceType: "shelf", resourceId: id },
          tx,
        );
        if (!account.ok) return account.error.status;
        const key = await serviceAccountCredentials.createApiToken(
          { serviceAccountId: account.data.id, name: "Late", scopes: null },
          { db: tx },
        );
        if (!key.ok) return key.error.status;
        token = key.data.token;
        return "added";
      },
      "an account that the application keeps": async (tx: TransactionSQL, id: string) => {
        const account = await as(SHELVES, () => ensureManagedServiceAccount({ ...ownRef(id), name: "Late" }, { db: tx }));
        return account.ok ? "added" : account.error.status;
      },
      "the account of a Code": async (tx: TransactionSQL, id: string) => {
        await codeAt(tx, id);
        return "added";
      },
    };
    const wayNames = Object.keys(ways) as (keyof typeof ways)[];
    const cases = wayNames.flatMap((way) => LEVELS.map((level) => [way, level] as const));

    test.each(cases)("adds nothing: %s in %s", async (way, level) => {
      const id = await shelf();
      token = undefined;
      const outcome = await inLevel(level, async (tx) => {
        expect(await tx`SELECT 1 FROM shelves WHERE id = ${id}`).toHaveLength(1);
        await deleteShelf(id);
        return ways[way](tx, id);
      }).catch((error: Error & { constraint?: string }) => error.constraint ?? error.message);
      const gone = way === "the account of a Code" ? "service_account_object_ended" : 404;
      if (level === "READ COMMITTED") expect(outcome).toBe(gone);
      else expect(String(outcome)).toContain(NEEDS);
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
      expect(token).toBeUndefined();
    });

    test.each(cases)("at an object that stays: %s in %s", async (way, level) => {
      const id = await shelf();
      token = undefined;
      const added = inLevel(level, async (tx) => {
        expect(await tx`SELECT 1 FROM shelves WHERE id = ${id}`).toHaveLength(1);
        return ways[way](tx, id);
      });
      if (level === "READ COMMITTED") {
        expect(await added).toBe("added");
        expect((await writtenAt(shelfRef(id)))?.accounts).toBe(1);
        if (way === "an account with a key") expect(await signsIn(token!)).toBe(true);
      } else {
        await expect(added).rejects.toThrow(NEEDS);
        expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
      }
    });

    const stateOf = async (accountId: string) => {
      const [row] = await sql<{ status: string; owner: string }[]>`SELECT status, owned_by_id AS owner FROM auth.service_accounts
        WHERE id = ${accountId}::uuid`;
      return { ...row };
    };
    const refusalIn = (level: string) => (level === "READ COMMITTED" ? "The object of this account no longer exists" : NEEDS);
    /** Changes the account in a transaction that saw the object before it ended. */
    const changeAfterEnd = (level: string, id: string, change: (tx: TransactionSQL) => Promise<unknown>) =>
      inLevel(level, async (tx) => {
        expect(await tx`SELECT 1 FROM shelves WHERE id = ${id}`).toHaveLength(1);
        await deleteShelf(id);
        await change(tx);
      });

    test.each(LEVELS)("moves no account to it in %s", async (level) => {
      const [id, other] = [await shelf(), await shelf()];
      const { account } = await createWithKey(`${SHELF_ROUTES}/${other}`);
      await expect(
        changeAfterEnd(level, id, (tx) => tx`UPDATE auth.service_accounts SET resource_id = ${id} WHERE id = ${account.id}::uuid`),
      ).rejects.toThrow(refusalIn(level));
      expect(await stateOf(account.id)).toEqual({ status: "active", owner: other });
    });

    test.each(LEVELS)("switches no account on again in %s", async (level) => {
      const id = await shelf();
      const { id: code } = await insertCodeAccount(`${shelfRef(id).type}:${id}`);
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${code}::uuid`;
      await expect(
        changeAfterEnd(level, id, (tx) => tx`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${code}::uuid`),
      ).rejects.toThrow(refusalIn(level));
      expect(await stateOf(code)).toEqual({ status: "disabled", owner: id });
    });

    type Account = { id: string; token?: string };
    const rowOf = async (db: TransactionSQL | typeof sql, values: Record<string, unknown>) => {
      const [row] = await db<{ id: string }[]>`INSERT INTO auth.service_accounts ${db(values)} RETURNING id`;
      return row!.id;
    };
    const atShelf = (id: string) => ({ kind: "resource_bound", app_id: SHELVES, resource_type: "shelf", resource_id: id });
    const withKey = async (db: TransactionSQL | typeof sql, values: Record<string, unknown>): Promise<Account> => {
      const id = await rowOf(db, { name: "Late", ...values });
      const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: id, name: "Late", scopes: null }, { db });
      if (!key.ok) throw new Error(key.error.message);
      return { id, token: key.data.token };
    };
    const change = async (tx: TransactionSQL, { id }: Account, values: Record<string, unknown>) => {
      const changed = await tx`UPDATE auth.service_accounts SET ${tx(values)} WHERE id = ${id}::uuid`;
      return changed.count;
    };
    const waiting = { status: "waiting", awaits_app: true };
    const takenOver = { status: "active", awaits_app: false };

    /** Every way on which an account can come to an object. `before` is committed, `run` races with the end of the object. */
    const comings: Record<
      string,
      {
        before?: (id: string, other: string) => Promise<Account>;
        run: (tx: TransactionSQL, id: string, account: Account) => Promise<unknown>;
      }
    > = {
      "added as active": { run: (tx, id) => withKey(tx, atShelf(id)) },
      "added as waiting, then active": {
        run: async (tx, id) => {
          const account = await withKey(tx, { ...atShelf(id), ...waiting });
          await change(tx, account, takenOver);
          return account;
        },
      },
      "added as disabled, then enabled": {
        run: async (tx, id) => {
          const account = await withKey(tx, { ...atShelf(id), status: "disabled" });
          await change(tx, account, { status: "active" });
          const principal = { type: "service_account" as const, serviceAccountId: account.id };
          const elsewhere = await shelf();
          expect((await createAccess({ principal, permission: "write", object: shelfRef(elsewhere) }, tx)).ok).toBe(true);
          return account;
        },
      },
      "moved while active": {
        before: (_, other) => withKey(sql, atShelf(other)),
        run: (tx, id, account) => change(tx, account, { resource_id: id }),
      },
      "moved while disabled, then enabled": {
        before: (_, other) => withKey(sql, { ...atShelf(other), status: "disabled" }),
        run: async (tx, id, account) => {
          await change(tx, account, { resource_id: id });
          await change(tx, account, { status: "active" });
        },
      },
      "moved by the application": {
        before: (id) => withKey(sql, { ...atShelf(id), app_id: SENSORS }),
        run: (tx, _, account) => change(tx, account, { app_id: SHELVES }),
      },
      "moved by the type": {
        before: (id) => withKey(sql, { ...atShelf(id), resource_type: "box" }),
        run: (tx, _, account) => change(tx, account, { resource_type: "shelf" }),
      },
      "moved by a statement that also names the owner": {
        before: (_, other) => withKey(sql, atShelf(other)),
        run: (tx, id, account) => change(tx, account, { resource_id: id, owned_by_id: id }),
      },
      // An account of Code without its Code belongs to the object that its name says.
      "moved by the kind": {
        before: async (id) => ({ id: await rowOf(sql, { name: `code:shelves.shelf:${id}`, kind: "standalone" }) }),
        run: (tx, _, account) => change(tx, account, { kind: "code" }),
      },
      "moved by the name": {
        before: async (_, other) => ({ id: await rowOf(sql, { name: `code:shelves.shelf:${other}`, kind: "code" }) }),
        run: (tx, id, account) => change(tx, account, { name: `code:shelves.shelf:${id}` }),
      },
      "moved and enabled by ON CONFLICT DO UPDATE": {
        before: (_, other) => withKey(sql, { ...atShelf(other), status: "disabled" }),
        run: (tx, id, account) => tx`INSERT INTO auth.service_accounts (id, name, kind) VALUES (${account.id}::uuid, 'Late', 'standalone')
          ON CONFLICT (id) DO UPDATE SET resource_id = ${id}, status = 'active'`,
      },
    };
    const comingNames = Object.keys(comings);
    const activeAt = async (id: string) => {
      const [row] = await sql<{ active: number }[]>`SELECT count(*)::int AS active FROM auth.service_accounts
        WHERE owned_by_type = ${shelfRef(id).type} AND owned_by_id = ${id} AND status <> 'disabled'`;
      return row!.active;
    };
    /** Whether `work` stands still at a lock or comes to its end. */
    const waitsOrEnds = async (work: Promise<unknown>) => {
      let settled = false;
      const settle = () => {
        settled = true;
      };
      void work.then(settle, settle);
      while (!settled) {
        const [row] = await sql<{ waits: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock') AS waits`;
        if (row!.waits) return "waits";
        await Bun.sleep(5);
      }
      return "ends";
    };
    const outcomeOf = (work: Promise<unknown>) =>
      work.then(
        () => "done",
        (error: Error & { constraint?: string }) => error.constraint ?? error.message,
      );
    /** The object ends in a transaction that stays open until `finish()`. */
    const openEnd = async (id: string) => {
      const reached = Promise.withResolvers<void>();
      const go = gate();
      const ended = as(SHELVES, () =>
        sql.begin(async (tx) => {
          await resourceEnded(tx, shelfRef(id));
          reached.resolve();
          await go.promise;
        }),
      );
      await reached.promise;
      return () => {
        go.resolve();
        return ended;
      };
    };

    test.each(comingNames)("the end waits for an account that is %s, and ends it", async (name) => {
      const { before, run } = comings[name]!;
      const [id, other] = [await shelf(), await shelf()];
      let account = (await before?.(id, other)) ?? { id: "" };
      let ended = Promise.resolve();
      await sql.begin(async (tx) => {
        const added = await run(tx, id, account);
        if (!before) account = added as Account;
        ended = deleteShelf(id);
        expect(await waitsOrEnds(ended)).toBe("waits");
      });
      await ended;
      expect(await activeAt(id)).toBe(0);
      if (account.token) expect(await signsIn(account.token)).toBe(false);
    });

    test.each(comingNames)("while the object ends, an account that is %s waits and is refused", async (name) => {
      const { before, run } = comings[name]!;
      const [id, other] = [await shelf(), await shelf()];
      const account = (await before?.(id, other)) ?? { id: "" };
      const was = before && (await stateOf(account.id));
      const finish = await openEnd(id);
      const late = outcomeOf(sql.begin((tx) => run(tx, id, account)));
      expect(await waitsOrEnds(late)).toBe("waits");
      await finish();
      expect(await late).toBe("service_account_object_ended");
      expect(await activeAt(id)).toBe(0);
      if (before) expect(await stateOf(account.id)).toEqual(was!);
    });

    /** Accounts that are at the object already and become active there. */
    const enablings: Record<string, { before: (id: string) => Promise<Account>; values: Record<string, unknown>; late: string }> = {
      "a disabled account": {
        before: (id) => withKey(sql, { ...atShelf(id), status: "disabled" }),
        values: { status: "active" },
        late: "done",
      },
      "a waiting account": { before: (id) => withKey(sql, { ...atShelf(id), ...waiting }), values: takenOver, late: "done" },
      // This one stays in the table until Core deletes the Code.
      "the disabled account of a Code": {
        before: async (id) => {
          const code = await insertCodeAccount(`${shelfRef(id).type}:${id}`);
          await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${code.id}::uuid`;
          return code;
        },
        values: { status: "active" },
        late: "service_account_object_ended",
      },
    };
    test.each(Object.keys(enablings))("enabling %s and the end of its object do not block each other", async (name) => {
      const { before, values, late } = enablings[name]!;
      const first = await shelf();
      const enabled = await before(first);
      let ended = Promise.resolve();
      await sql.begin(async (tx) => {
        // The row is held before the end begins, as `serviceAccounts.setStatus()` does it. The end has its lock and waits.
        await tx`SELECT 1 FROM auth.service_accounts WHERE id = ${enabled.id}::uuid FOR UPDATE`;
        ended = deleteShelf(first);
        expect(await waitsOrEnds(ended)).toBe("waits");
        expect(await change(tx, enabled, values)).toBe(1);
      });
      await ended;
      expect(await activeAt(first)).toBe(0);

      const second = await shelf();
      const tooLate = await before(second);
      const finish = await openEnd(second);
      const outcome = outcomeOf(sql.begin((tx) => change(tx, tooLate, values)));
      expect(await waitsOrEnds(outcome)).toBe("waits");
      await finish();
      expect(await outcome).toBe(late);
      expect(await activeAt(second)).toBe(0);
      for (const { token } of [enabled, tooLate]) if (token) expect(await signsIn(token)).toBe(false);
    });

    test("an object with a Code ends, and the account of the Code stays disabled", async () => {
      const id = await shelf();
      const code = await insertCodeAccount(`${shelfRef(id).type}:${id}`);
      await deleteShelf(id);
      expect(await stateOf(code.id)).toEqual({ status: "disabled", owner: id });
    });

    test.each(LEVELS)("an account that is or becomes disabled can be added, moved and changed in %s", async (level) => {
      const [id, other] = [await shelf(), await shelf()];
      const active = await withKey(sql, atShelf(id));
      const moved = await withKey(sql, { ...atShelf(other), status: "disabled" });
      // An account that is still active at an ended object, as an older version could leave it.
      await sql`INSERT INTO auth.ended_resources (type, id) VALUES (${shelfRef(id).type}, ${id})`;
      const added = await inLevel(level, async (tx) => {
        await change(tx, active, { status: "disabled" });
        await change(tx, active, { name: "New name", status: "disabled" });
        await change(tx, moved, { resource_id: id });
        return rowOf(tx, { ...atShelf(id), name: "Off", status: "disabled" });
      });
      for (const account of [active.id, moved.id, added]) expect(await stateOf(account)).toEqual({ status: "disabled", owner: id });
    });

    test.each(LEVELS)("the name, the picture, the title and switching off stay possible in %s", async (level) => {
      const id = await shelf();
      const { account } = await createWithKey(`${SHELF_ROUTES}/${id}`);
      const code = await insertCodeAccount(`${shelfRef(id).type}:${id}`);
      const kept = await as(SHELVES, () => ensureManagedServiceAccount({ ...ownRef(id), name: "Rule" }));
      if (!kept.ok) throw new Error(kept.error.message);
      const photo = `data:image/png;base64,${Buffer.from(tinyPng()).toString("base64")}`;
      await inLevel(level, async (tx) => {
        for (const one of [account.id, kept.data.id]) {
          await tx`UPDATE auth.service_accounts SET name = 'New name' WHERE id = ${one}::uuid`;
          expect((await updateServiceAccountAvatarIn(tx, { id: one, change: { dataUrl: photo } })).ok).toBe(true);
        }
        await tx`UPDATE auth.service_accounts SET title = 'New title' WHERE id = ${code.id}::uuid`;
        await tx`UPDATE auth.service_accounts SET status = 'disabled' WHERE id IN (${account.id}::uuid, ${kept.data.id}::uuid, ${code.id}::uuid)`;
        await tx`UPDATE auth.service_accounts SET name = 'Name when off' WHERE id = ${account.id}::uuid`;
      });
      const after = await sql<
        Record<string, unknown>[]
      >`SELECT id, name, title, status, avatar_hash IS NOT NULL AS picture FROM auth.service_accounts
        WHERE owned_by_type = ${shelfRef(id).type} AND owned_by_id = ${id} ORDER BY kind, name`;
      expect(after.map((row) => ({ ...row }))).toEqual([
        { id: code.id, name: `code:${shelfRef(id).type}:${id}`, title: "New title", status: "disabled", picture: false },
        { id: account.id, name: "Name when off", title: null, status: "disabled", picture: true },
        { id: kept.data.id, name: "New name", title: null, status: "disabled", picture: true },
      ]);
    });

    test.each(LEVELS)("takes over no account that got a key or Manage meanwhile, in %s", async (level) => {
      const rights = [
        [
          (account: string) => serviceAccountCredentials.createApiToken({ serviceAccountId: account, name: "Late", scopes: null }),
          "Account credentials do not match",
        ],
        [
          (account: string, id: string) =>
            createAccess({ principal: { type: "service_account", serviceAccountId: account }, permission: "admin", object: shelfRef(id) }),
          "cannot keep admin access",
        ],
      ] as const;
      for (const [give, refusal] of rights) {
        const id = await shelf();
        const account = await serviceAccounts.createResourceBound({
          name: "By hand",
          appId: SHELVES,
          resourceType: "shelf",
          resourceId: id,
        });
        if (!account.ok) throw new Error(account.error.message);
        await expect(
          inLevel(level, async (tx) => {
            await tx`SELECT 1 FROM shelves WHERE id = ${id}`;
            expect((await give(account.data.id, id)).ok).toBe(true);
            await tx`UPDATE auth.service_accounts SET managed_by_app = ${SHELVES}, managed_for_type = 'shelves.rule', managed_for_id = '1'
              WHERE id = ${account.data.id}::uuid`;
          }),
        ).rejects.toThrow(level === "READ COMMITTED" ? refusal : NEEDS);
        expect(await serviceAccounts.get({ id: account.data.id })).toMatchObject({ managedBy: null });
      }
    });
  });

  describe("an account that the application keeps itself", () => {
    const rule = (id: string) => ({ owner: shelfRef(id), for: { type: "shelves.rule", id: "1" } });

    test("two calls at the same moment give one account, which gets neither a key nor Manage", async () => {
      const id = await shelf();
      const both = await as(SHELVES, () => Promise.all([1, 2].map(() => ensureManagedServiceAccount({ ...rule(id), name: "Rule" }))));
      const ids = both.map((result) => (result.ok ? result.data.id : result.error.code));
      expect(ids[0]).toBe(ids[1]!);
      const account = ids[0]!;
      expect((await serviceAccounts.get({ id: account }))?.access).toBe("own");
      expect(await listOf(`${SHELF_ROUTES}/${id}`)).toMatchObject([
        { id: account, key: null, managedBy: { appId: SHELVES, for: rule(id).for, lastRunAt: null } },
      ]);
      const path = `${SHELF_ROUTES}/${id}/${account}`;
      for (const [method, route, body] of [
        ["PATCH", path, { name: "Mine" }],
        ["DELETE", path],
        ["POST", `${path}/key`, {}],
        ["DELETE", `${path}/avatar`],
      ] as const)
        expect(await refusedWith(await send(managerSession, method, route, body))).toEqual({
          status: 403,
          code: "SERVICE_ACCOUNT_MANAGED",
        });
      expect(
        await createAccess({
          principal: { type: "service_account", serviceAccountId: account },
          permission: "admin",
          object: shelfRef(id),
        }),
      ).toMatchObject({ ok: false, error: { status: 400 } });
      expect(await as(SHELVES, () => removeManagedServiceAccount(rule(id)))).toBe(true);
      expect(await as(SHELVES, () => removeManagedServiceAccount(rule(id)))).toBe(false);
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
    });

    test("is never the account for the keys of people that an application looks up", async () => {
      const id = await shelf();
      const at = { appId: SHELVES, resourceType: "shelf", resourceId: id };
      const kept = await as(SHELVES, () => ensureManagedServiceAccount({ ...rule(id), name: "Rule" }));
      if (!kept.ok) throw new Error(kept.error.message);
      expect(await serviceAccounts.getByResource(at)).toBeNull();
      const forPeople = await serviceAccounts.getOrCreateResourceBound({ ...at, name: "Keys" });
      if (!forPeople.ok) throw new Error(forPeople.error.message);
      expect(forPeople.data.id).not.toBe(kept.data.id);
      // The older of the two is the kept one.
      expect(await serviceAccounts.getByResource(at)).toMatchObject({ id: forPeople.data.id });
    });

    test("of an application itself only the account that it looks after counts, not one made by hand", async () => {
      const at = { appId: "greenhouse", resourceType: "cloud.app", resourceId: "greenhouse" };
      const [own, byHand] = [
        await serviceAccounts.createResourceBound({ ...at, name: "Greenhouse" }),
        await serviceAccounts.createResourceBound({ ...at, name: "By hand" }),
      ];
      if (!own.ok || !byHand.ok) throw new Error("The accounts of the application are missing");
      expect(await serviceAccounts.getByResource(at)).toMatchObject({ id: own.data.id });
      expect((await serviceAccounts.delete({ id: own.data.id })).ok).toBe(true);
      expect(await serviceAccounts.getByResource(at)).toBeNull();
    });

    test("an application keeps none for the object of another one", async () => {
      const id = await shelf();
      await expect(as(SENSORS, () => ensureManagedServiceAccount({ ...rule(id), name: "Rule" }))).rejects.toThrow("its own objects");
      await expect(
        as(SENSORS, () => ensureManagedServiceAccount({ owner: sensorRef("1"), for: rule(id).for, name: "Rule" })),
      ).rejects.toThrow("its own objects");
    });
  });

  test("the list says of each key whether it works, by the clock of the database, and an end in the past is refused", async () => {
    const id = await shelf();
    const path = `${SHELF_ROUTES}/${id}`;
    const [works, ended, disabled, both] = [
      await createWithKey(path, "read"),
      await createWithKey(path, "read"),
      await createWithKey(path, "read"),
      await createWithKey(path, "read"),
    ];
    for (const { key } of [ended, both])
      await sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 day' WHERE id = ${key.id}::uuid`;
    for (const { account } of [disabled, both])
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account.id}::uuid`;
    const listed = new Map((await listOf(path)).map(({ id: account, status, key }) => [account, [status, key?.state]]));
    const seen = [];
    for (const { account, key } of [works, ended, disabled, both]) seen.push([...(listed.get(account.id) ?? []), await signsIn(key.token)]);
    expect(seen).toEqual([
      ["active", "active", true],
      ["active", "expired", false],
      ["disabled", "account_disabled", false],
      // The key itself comes first: enabling the account would not bring it back.
      ["disabled", "expired", false],
    ]);

    const past = new Date(Date.now() - 60_000).toISOString();
    const end = `${path}/${ended.account.id}/key/${ended.key.id}/replace`;
    for (const [at, body] of [
      [path, { name: "Late", level: "read", key: { expiresAt: past } }],
      [end, { expiresAt: past }],
      // Without an end the new key would get the old one, which is over.
      [end, {}],
    ] as const) {
      const refused = await send(managerSession, "POST", at, body);
      expect([refused.status, await refused.json()]).toMatchObject([400, { code: "API_KEY_END_IN_PAST" }]);
    }
    expect((await listOf(path)).length).toBe(4);
  });

  test("the IDs of an account and of its key in capitals name the same ones, and the audit log has the stored spelling", async () => {
    const id = await shelf();
    const path = `${SHELF_ROUTES}/${id}`;
    const { account, key } = await createWithKey(path);
    const capitals = `${path}/${account.id.toUpperCase()}`;
    const replaced = await answered(
      CreatedSchema,
      await send(managerSession, "POST", `${capitals}/key/${key.id.toUpperCase()}/replace`, {}),
      201,
    );
    expect([await signsIn(key.token), await signsIn(replaced.key!.token)]).toEqual([false, true]);
    expect((await send(managerSession, "PATCH", capitals, { level: "read" })).status).toBe(200);
    expect((await send(managerSession, "DELETE", `${capitals}/key/${replaced.key!.id.toUpperCase()}`)).status).toBe(200);
    expect((await send(managerSession, "DELETE", capitals)).status).toBe(200);
    expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
    const logged = await sql<{ action: string }[]>`SELECT action FROM audit.events
      WHERE target_id = ${account.id} AND outcome = 'allowed' AND action IN ('service_account.update', 'service_account.delete')
      ORDER BY action`;
    expect(logged.map(({ action }) => action)).toEqual(["service_account.delete", "service_account.update"]);
  });

  // The role has every right on what was there before, and on new tables only what the notes for the update grant.
  test("an application with a database role of its own creates, ends and restores with the documented grants", async () => {
    const role = `shelves_${crypto.randomUUID().slice(0, 8)}`;
    const notes = await Bun.file(new URL("../../../apps/cloud/docs/docs/en/operations/deployment-upgrades.md", import.meta.url)).text();
    const [, grants] = /^```sql\n(GRANT [^`]*auth\.ended_resources[^`]*)^```$/m.exec(notes) ?? [];
    if (!grants) throw new Error("The notes for the update name no grant for auth.ended_resources");
    await sql.unsafe(`CREATE ROLE ${role} NOLOGIN`).simple();
    const schemas = await sql<{ name: string }[]>`SELECT nspname AS name FROM pg_namespace
      WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'`;
    for (const { name } of schemas)
      await sql
        .unsafe(
          `GRANT USAGE ON SCHEMA "${name}" TO ${role};
          GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${name}" TO ${role};
          GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${name}" TO ${role}`,
        )
        .simple();
    await sql
      .unsafe(
        `REVOKE ALL ON auth.ended_resources, auth.deleted_service_accounts, auth.changeover_disabled_accounts, code.runs FROM ${role};
        REVOKE USAGE ON SCHEMA code FROM ${role}`,
      )
      .simple();
    const application = createSql({ max: 4, connection: { role } });
    const asApplication = async <T>(run: () => Promise<T>): Promise<T> => {
      const restore = bindPlatformClients({ sql: application, redis });
      try {
        return await run();
      } finally {
        restore();
      }
    };
    try {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const first = await createWithKey(path, "admin");
      // The list names the last run of a Code, and the end of an object is on record.
      expect((await asApplication(() => send(managerSession, "GET", path))).status).toBe(500);
      // An answer that cannot be built takes back what it is about: nobody would have the key, or know of the account.
      const bare = (await create(path, "write", managerSession, null)).account.id;
      const before = await writtenAt(shelfRef(id));
      for (const [route, body] of [
        [path, { name: "Lost", level: "write", key: {} }],
        [path, { name: "Lost", level: "write", key: null }],
        [`${path}/${bare}/key`, {}],
        [`${path}/${first.account.id}/key/${first.key.id}/replace`, {}],
      ] as const)
        expect((await asApplication(() => send(managerSession, "POST", route, body))).status).toBe(500);
      expect(await writtenAt(shelfRef(id))).toEqual(before);
      expect(await asApplication(() => deleteShelf(id)).catch((error) => error.errno)).toBe("42501");
      expect(await signsIn(first.key.token)).toBe(true);

      await sql.unsafe(grants.replaceAll("application_role", role)).simple();
      expect((await asApplication(() => send(managerSession, "GET", path))).status).toBe(200);
      // What Code received and answered stays closed, also that of Code at objects of other applications.
      for (const column of ["input", "output", "console_output"])
        expect(
          await application.unsafe(`SELECT ${column} FROM code.runs`).then(
            () => "read",
            (error) => error.errno,
          ),
        ).toBe("42501");
      await asApplication(() => deleteShelf(id));
      expect(await signsIn(first.key.token)).toBe(false);
      await asApplication(() => as(SHELVES, () => sql.begin((tx) => resourceRestored(tx, shelfRef(id)))));
      await sql`INSERT INTO shelves (id) VALUES (${id})`;
      await share(id, manager, "admin");
      const second = await asApplication(() => createWithKey(path, "write"));
      expect(await levelAt(second.key.token, `/api/shelves/shelves/${id}`)).toBe("write");
    } finally {
      await application.close({ timeout: 0 });
      await sql.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`).simple();
    }
  });

  test("an ordinary request with a key needs no more statements than before", async () => {
    const id = await sensor();
    const { key } = await createWithKey(`${SENSOR_ROUTES}/${id}`);
    const meter = await meterSql();
    try {
      await levelAt(key.token, `/api/sensors/sensors/${id}`);
      const statements = await meter.during(() => levelAt(key.token, `/api/sensors/sensors/${id}`));
      expect(statements.filter((statement) => /ended_resources|owned_by_type = /.test(statement))).toEqual([]);
      expect(statements.length).toBeLessThanOrEqual(2);
    } finally {
      await meter.close();
    }
  });

  // Last, because the conversion makes every account of an object wait that is there.
  describe("an account from before the changeover, which waits for its application", () => {
    const wait = (accountId: string) =>
      sql`UPDATE auth.service_accounts SET awaits_app = true, status = 'waiting' WHERE id = ${accountId}::uuid`;
    const statusOf = async (accountId: string) => {
      const [row] = await sql<{ status: string }[]>`SELECT status FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
      return row?.status ?? "gone";
    };

    test("gets no key and cannot sign in, and no route ends the wait", async () => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const old = await createWithKey(path);
      const { account: bare } = await create(path, "write", managerSession, null);
      for (const account of [old.account, bare]) await wait(account.id);
      const account = `${path}/${old.account.id}`;

      expect(await levelAt(old.key.token, `/api/shelves/shelves/${id}`)).toBe(401);
      expect((await send(managerSession, "POST", `${path}/${bare.id}/key`, {})).status).toBe(409);
      expect((await send(managerSession, "POST", `${account}/key/${old.key.id}/replace`, {})).status).toBe(400);
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 2, keys: 1 });

      for (const [method, route, body] of [
        ["PATCH", account, { name: "Renamed", level: "admin" }],
        ["PUT", `${account}/avatar`, { use: "built" }],
        ["DELETE", `${account}/avatar`],
        ["DELETE", `${account}/key/${old.key.id}`],
      ] as const) {
        expect((await send(managerSession, method, route, body)).status).toBe(200);
        expect(await statusOf(old.account.id)).toBe("waiting");
      }
      // Now without a key, it still gets none.
      expect((await send(managerSession, "POST", `${account}/key`, {})).status).toBe(409);
      const kept = await as(SHELVES, () =>
        ensureManagedServiceAccount({ owner: shelfRef(id), for: { type: "shelves.rule", id: "1" }, name: "Rule" }),
      );
      expect(kept).toMatchObject({ ok: true, data: { status: "active" } });
      expect([await statusOf(old.account.id), await statusOf(bare.id)]).toEqual(["waiting", "waiting"]);
    });

    test("stands in the list with its state, and a person who manages the object can delete it", async () => {
      const path = `${SHELF_ROUTES}/${await shelf()}`;
      const { account, key } = await createWithKey(path);
      await wait(account.id);
      expect(await listOf(path)).toMatchObject([{ id: account.id, status: "waiting", level: "write", key: { id: key.id } }]);
      expect((await send(editorSession, "DELETE", `${path}/${account.id}`)).status).toBe(403);
      expect((await send(managerSession, "DELETE", `${path}/${account.id}`)).status).toBe(200);
      expect([await listOf(path), await statusOf(account.id)]).toEqual([[], "gone"]);
    });

    test("ends with its object, also a disabled one, and does not come back with it", async () => {
      const id = await shelf();
      const path = `${SHELF_ROUTES}/${id}`;
      const [waiting, disabled] = [await createWithKey(path), await createWithKey(path)];
      for (const { account } of [waiting, disabled]) await wait(account.id);
      expect(await serviceAccounts.setStatus({ id: disabled.account.id, status: "disabled" })).toEqual({ ok: true, data: "disabled" });
      await deleteShelf(id);
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
      await as(SHELVES, () => sql.begin((tx) => resourceRestored(tx, shelfRef(id))));
      expect(await writtenAt(shelfRef(id))).toEqual({ accounts: 0, keys: 0 });
      for (const { key } of [waiting, disabled]) expect(await signsIn(key.token)).toBe(false);
    });

    test("an object that ends before or while Core converts leaves no account that works", async () => {
      const [before, during, after] = [await shelf(), await shelf(), await shelf()];
      const made: { account: { id: string }; key: { token: string } }[] = [];
      for (const id of [before, during, after]) made.push(await createWithKey(`${SHELF_ROUTES}/${id}`));
      const statuses = () => Promise.all(made.map(({ account }) => statusOf(account.id)));
      await deleteShelf(before);

      await sql`DELETE FROM auth.service_account_changeover`;
      let ending: Promise<unknown> = Promise.resolve();
      // The accounts wait already, but nothing is committed. The end of the object has to wait for the conversion.
      const endsNow = {
        name: "an object ends",
        run: async () => {
          ending = deleteShelf(during);
          await untilItWaits(ending);
        },
      };
      await changeOver(sql, [...CHANGEOVER_STEPS.slice(0, -1), endsNow, ...CHANGEOVER_STEPS.slice(-1)]);
      await ending;
      expect(await statuses()).toEqual(["gone", "gone", "waiting"]);
      await deleteShelf(after);
      expect(await statuses()).toEqual(["gone", "gone", "gone"]);
      for (const { key } of made) expect(await signsIn(key.token)).toBe(false);
    });
  });
});
