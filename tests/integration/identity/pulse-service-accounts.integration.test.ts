// Pulse takes over the API keys of its HTTP sources, and the accounts of a base if there are any, from before Cloud kept one
// account for each key. The database is one of cloud-v0.102.0 that the new Core has converted.

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { migrate as migrateAuth } from "../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateRoomAccess } from "../../../apps/cloud/services/core/src/migrate/core/room-access-events";
import { migrate as changeOver } from "../../../apps/cloud/services/core/src/migrate/core/service-account-changeover";
import { toReleaseSchema } from "../../../apps/cloud/services/core/test/service-account-release.test-fixture";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { credentialScopeCeiling } from "../../../packages/cloud/src/server/credential-scope";
import { useRegisteredTestApp } from "../../../packages/cloud/src/services/identity/application.test-fixture";
import { endMissingAccounts } from "../../../packages/cloud/src/services/service-account-end";
import { accountsWithoutObject } from "../../../packages/cloud/src/services/service-account-takeover";
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

const infra = testInfra.database && testInfra.clickhouse && testInfra.valkey && testInfra.nats;
const database = infra ? await useMigratedDatabase("pulse_takeover") : null;
await import("../../../scripts/fixtures/authorization-preload");
const { pulseCapabilities } = await import("../../../apps/cloud/services/pulse/src/capabilities");
const lifecycle = await import("../../../apps/cloud/services/pulse/src/service/base-lifecycle");
const { ingestBatch } = await import("../../../apps/cloud/services/pulse/src/service/ingest-writer");
const { takeOverPulseAccounts } = await import("../../../apps/cloud/services/pulse/src/service/service-accounts");
const { accountsAt, accountWorld, askWith } = await import("../../../apps/cloud/services/pulse/src/service-accounts.test-fixture");
const { quoteIdentifier } = await import("../../../apps/cloud/services/pulse/src/store/validation");
if (database) {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  // After the hooks of the fixtures, which still delete rows.
  afterAll(() => database.drop());
}

type Level = "read" | "write" | "admin";
type Key = { name: string; scopes: string[]; used?: string; revoked?: true };
type Before = { type?: "pulse_source" | "pulse_base"; at: string; keys: Key[]; entry?: Level; client?: true };
type Made = { id: string; tokens: Record<string, string> };

const RANK = { none: 0, read: 1, write: 2, admin: 3 };
const SCOPES = [
  [],
  ["openid"],
  ["read"],
  ["write"],
  ["admin"],
  ["pulse:ingest"],
  ["read", "write"],
  ["read", "admin"],
  ["pulse:ingest", "write"],
  ["read", "pulse:ingest"],
  // Pulse never counted these for sending.
  ["pulse:write"],
  ["pulse:admin"],
  ["pulse:*"],
  ["read", "pulse:write"],
  ["spaces:write"],
];
const batch = { events: [{ kind: "backup.done" }] };

suiteFor(
  "database",
  "clickhouse",
  "valkey",
  "nats",
)("Pulse takes over the API keys of its sources", () => {
  useRegisteredTestApp("pulse");
  const world = accountWorld();
  let anna: Awaited<ReturnType<typeof world.addPerson>>;
  let station: Awaited<ReturnType<typeof world.addBase>>;
  let archive: typeof station;
  let ending: typeof station;
  const sources: Record<"shared" | "client" | "off" | "removed" | "entered", { id: string; shortId: string }> = {
    shared: { id: "", shortId: "sHar27" },
    client: { id: "", shortId: "cLie27" },
    off: { id: "", shortId: "oFff27" },
    removed: { id: "", shortId: "gOne27" },
    entered: { id: "", shortId: "eNtr27" },
  };
  const made: Record<string, Made> = {};
  const atSource: { scopes: string[]; token: string }[] = [];
  const atBase: { entry: Level | undefined; scopes: string[]; token: string }[] = [];

  const addSource = async (baseId: string, shortId: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO pulse.sources (short_id, base_id, kind, name)
      VALUES (${shortId}, ${baseId}::uuid, 'http_ingest', 'Sensors') RETURNING id`;
    return row!.id;
  };
  /** Writes like the release before, which knew only these columns. */
  const add = async ({ type = "pulse_source", at, keys, entry, client }: Before): Promise<Made> => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, status, app_id, resource_type, resource_id, created_by)
      VALUES ('Sensors API keys', 'resource_bound', 'active', 'pulse', ${type}, ${at}, ${anna.id}::uuid) RETURNING id`;
    const { id } = account!;
    const tokens: Made["tokens"] = {};
    for (const { name, scopes, used, revoked } of keys) {
      const [prefix, secret] = [
        createHash("md5").update(`${id}${name}`).digest("hex").slice(0, 24),
        createHash("sha256").update(`${id}${name}`).digest("hex"),
      ];
      await sql`INSERT INTO auth.service_account_credentials
        (service_account_id, name, kind, token_prefix, secret_hash, scopes, last_used_at, status, revoked_at, created_by)
        VALUES (${id}::uuid, ${name}, 'api_token', ${prefix}, ${`sha256:${createHash("sha256").update(secret).digest("hex")}`},
          ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(scopes)}::text::jsonb)), ${used ?? null}::timestamptz,
          ${revoked ? "revoked" : "active"}, ${revoked ? "2026-10-01T00:00:00Z" : null}::timestamptz, ${anna.id}::uuid)`;
      tokens[name] = `cld_${prefix}_${secret}`;
    }
    if (client) await sql`INSERT INTO oauth.clients (name, redirect_uris, service_account_id) VALUES ('Station', '{}', ${id}::uuid)`;
    if (entry) {
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, ${entry}) RETURNING id`;
      await sql`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${archive.id}::uuid, ${access!.id}::uuid)`;
    }
    return { id, tokens };
  };
  const withKey = (token: string) => askWith({ authorization: `Bearer ${token}` });
  const send = async (token: string, requestKey?: string) =>
    (await withKey(token)("/ingest", "POST", batch, requestKey ? { "idempotency-key": requestKey } : {})).status;
  /** The level that a key has at a base, or the status of the refusal. */
  const levelAt = async (token: string, shortId: string) => {
    const api = withKey(token);
    const read = await api(`/bases/${shortId}`);
    if (!read.ok) return read.status === 403 ? "none" : read.status;
    if ((await api(`/bases/${shortId}/access`)).ok) return "admin";
    return (await api(`/bases/${shortId}/sources`, "POST", { kind: "http_ingest", name: "Mine" })).ok ? "write" : "read";
  };
  const listed = async (shortId: string) => {
    const response = await anna.api(accountsAt("source", shortId));
    expect(response.status).toBe(200);
    const { items } = (await response.json()) as { items: { id: string; name: string; level: string | null; key: unknown }[] };
    return items;
  };
  /** Every row that the takeover could write, with the transaction that wrote it. */
  const snapshot = async () => {
    const [row] = await sql<{ all: unknown }[]>`SELECT jsonb_build_object(
      'accounts', (SELECT jsonb_agg(to_jsonb(a) || jsonb_build_object('written', a.xmin::text) ORDER BY a.id) FROM auth.service_accounts a),
      'keys', (SELECT jsonb_agg(to_jsonb(c) - 'last_used_at' ORDER BY c.id) FROM auth.service_account_credentials c),
      'access', (SELECT jsonb_agg(to_jsonb(x) || jsonb_build_object('written', x.xmin::text) ORDER BY x.id) FROM auth.access x),
      'links', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.access_id) FROM pulse.base_access l)) AS all`;
    return row!.all;
  };

  beforeAll(async () => {
    await world.open();
    anna = await world.addPerson("Anna");
    station = await world.addBase(anna, "Weather station");
    archive = await world.addBase(anna, "Archive", { clickhouse: false });
    ending = await world.addBase(anna, "Old station", { clickhouse: false });
    for (const source of Object.values(sources)) source.id = await addSource(station.id, source.shortId);
    // The batch that a program sent before the update, and repeats after it.
    const sent = await ingestBatch({ baseId: station.id, sourceId: sources.client.id, batch, idempotencyKey: "night-1" });
    expect(sent.ok).toBe(true);

    await toReleaseSchema();
    const sends = ["pulse:ingest", "write"];
    made.shared = await add({
      at: sources.shared.shortId,
      keys: [
        { name: "Roof", scopes: sends, used: "2026-12-20T00:00:00Z" },
        { name: "Cellar", scopes: ["admin"], used: "2026-12-19T00:00:00Z" },
        { name: "Display", scopes: ["read"], used: "2026-12-21T00:00:00Z" },
        { name: "Lost", scopes: sends, revoked: true },
      ],
    });
    made.client = await add({ at: sources.client.shortId, keys: [{ name: "Garden", scopes: sends }], client: true });
    made.off = await add({ at: sources.off.shortId, keys: [{ name: "Winter", scopes: sends }] });
    made.removed = await add({ at: sources.removed.shortId, keys: [{ name: "Forgotten", scopes: sends }] });
    made.ending = await add({ at: ending.source, keys: [{ name: "Old", scopes: sends }] });
    made.otherLetters = await add({ at: sources.shared.shortId.toUpperCase(), keys: [{ name: "Elsewhere", scopes: sends }] });
    made.entered = await add({ at: sources.entered.shortId, keys: [{ name: "Window", scopes: sends }], entry: "write" });
    for (const scopes of SCOPES) {
      const shortId = `sc${String(atSource.length).padStart(2, "0")}Xy`;
      await addSource(station.id, shortId);
      const { tokens } = await add({ at: shortId, keys: [{ name: "Program", scopes }] });
      atSource.push({ scopes, token: tokens.Program! });
    }
    for (const entry of [undefined, "read", "write", "admin"] as const)
      for (const scopes of SCOPES) {
        const { tokens } = await add({ type: "pulse_base", at: archive.shortId, keys: [{ name: "Program", scopes }], entry });
        atBase.push({ entry, scopes, token: tokens.Program! });
      }
    await sql`UPDATE pulse.sources SET enabled = false WHERE id = ${sources.off.id}::uuid`;
    await sql`UPDATE pulse.sources SET deleted = true, enabled = false WHERE id = ${sources.removed.id}::uuid`;
    await sql`UPDATE pulse.bases SET deletion_started_at = now() WHERE id = ${ending.id}::uuid`;
    await sql`UPDATE pulse.base_stores SET state = 'deleting', operation = 'delete' WHERE base_id = ${ending.id}::uuid`;
    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
  }, 120_000);
  afterAll(() => world.close());

  test("a key that could send waits until Pulse starts, and then sends with the same key", async () => {
    const roof = made.shared!.tokens.Roof!;
    expect(await send(roof)).toBe(401);
    // Two containers start at the same time, and the program goes on sending.
    const [, , ...during] = await Promise.all([
      takeOverPulseAccounts(pulseCapabilities),
      takeOverPulseAccounts(pulseCapabilities),
      ...Array.from({ length: 6 }, () => send(roof)),
    ]);
    for (const status of during) expect([200, 401]).toContain(status);
    const answers: Record<string, number> = {};
    for (const { tokens } of Object.values(made)) for (const [name, token] of Object.entries(tokens)) answers[name] = await send(token);
    expect(answers).toEqual({
      Roof: 200,
      Cellar: 200,
      // It could not send before either.
      Display: 401,
      Lost: 401,
      Garden: 200,
      Winter: 409,
      Forgotten: 401,
      Old: 401,
      Elsewhere: 401,
      Window: 200,
    });
    expect((await anna.api(`/bases/${station.shortId}/sources/${sources.off.shortId}`, "PATCH", { enabled: true })).status).toBe(200);
    expect(await send(made.off!.tokens.Winter!)).toBe(200);
  });

  test("each key has an account of its own at its source, and the one used last keeps the ID", async () => {
    const items = await listed(sources.shared.shortId);
    expect(items.map(({ name, level }) => ({ name, level })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "Cellar", level: "write" },
      { name: "Roof", level: "write" },
    ]);
    expect(items.find(({ name }) => name === "Roof")!.id).toBe(made.shared!.id);
    // Belonging to the source is the whole right, so nothing stands in the lists of access, and it reads nothing.
    const [entries] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM auth.access a
      JOIN auth.service_accounts s ON s.id = a.service_account_id WHERE s.owned_by_type = 'pulse.source'`;
    expect(entries!.count).toBe(0);
    expect(await levelAt(made.entered!.tokens.Window!, archive.shortId)).toBe("none");
  });

  test("an OAuth client keeps the account, and a repeated batch of the key counts once although its account is a new one", async () => {
    const items = await listed(sources.client.shortId);
    const ofKey = items.find(({ key }) => key !== null)!;
    expect(ofKey).toMatchObject({ name: "Garden", level: "write" });
    expect(ofKey.id).not.toBe(made.client!.id);
    expect(items.find(({ key }) => key === null)?.id).toBe(made.client!.id);
    for (const [scopes, status] of [
      [["pulse:ingest"], 200],
      [["read"], 403],
    ] as const)
      expect((await (await world.oauth(made.client!.id, [...scopes]))("/ingest", "POST", batch)).status).toBe(status);

    const stored = async () => {
      const [row] = await world.store.query(
        `SELECT count() AS n FROM ${quoteIdentifier(station.database)}._events WHERE source_id = {source:UUID}`,
        { source: sources.client.id },
      );
      return Number(row!.n);
    };
    const before = await stored();
    expect(await send(made.client!.tokens.Garden!, "night-1")).toBe(200);
    expect(await stored()).toBe(before);
    expect(await send(made.client!.tokens.Garden!, "night-2")).toBe(200);
    expect(await stored()).toBe(before + 1);
  });

  test("a key sends after the update exactly if its scopes let it send before, for every scope", async () => {
    for (const { scopes, token } of atSource) {
      const could = scopes.some((scope) => ["pulse:ingest", "write", "admin"].includes(scope));
      expect({ scopes, status: await send(token) }).toEqual({ scopes, status: could ? 200 : 401 });
    }
  });

  test("at a base a key never allows more than before, for every entry and every scope", async () => {
    for (const { entry, scopes, token } of atBase) {
      // Pulse lowered the entry to the scopes like this until now.
      const scope = credentialScopeCeiling({ credentialKind: "api_key", scopes }, null);
      const before = entry && RANK[entry] < RANK[scope] ? entry : entry ? scope : "none";
      const after = await levelAt(token, archive.shortId);
      const rank = typeof after === "number" ? 0 : RANK[after];
      expect({ entry, scopes, before, after, more: rank > RANK[before] }).toMatchObject({ more: false });
      if (entry && scopes.length === 1 && ["read", "write", "admin"].includes(scopes[0]!))
        expect({ entry, scopes, after }).toEqual({ entry, scopes, after: before });
    }
  });

  test("a second start changes nothing", async () => {
    const before = await snapshot();
    await takeOverPulseAccounts(pulseCapabilities);
    expect(await snapshot()).toEqual(before);
  });

  test("the deletion after the start ends only the accounts whose source is gone", async () => {
    expect(await endMissingAccounts(accountsWithoutObject(), () => false)).toEqual([]);
    const accounts = await sql<{ id: string }[]>`
      SELECT id FROM auth.service_accounts WHERE id IN ${sql(Object.values(made).map(({ id }) => id))}`;
    const there = new Set(accounts.map(({ id }) => id));
    const gone = Object.keys(made).filter((name) => !there.has(made[name]!.id));
    expect(gone.sort()).toEqual(["ending", "otherLetters", "removed"]);
    expect(await send(made.shared!.tokens.Roof!)).toBe(200);
  });

  test("a base that is deleted ends the accounts that its sources had before", async () => {
    // The steps that remove the data are not part of this test.
    const queued = spyOn(lifecycle, "submitBaseLifecycleJob").mockResolvedValue(undefined);
    expect((await anna.api(`/bases/${station.shortId}`, "DELETE")).status).toBe(200);
    queued.mockRestore();
    for (const token of [made.shared!.tokens.Roof!, made.shared!.tokens.Cellar!, made.client!.tokens.Garden!])
      expect(await send(token)).toBe(401);
    expect(await sql`SELECT 1 FROM auth.service_accounts WHERE owned_by_type = 'pulse.source'`).toHaveLength(0);
  });
});
