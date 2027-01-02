// Venue takes over the API keys that it gave its venues before Cloud kept one account for each key. The database is one
// of cloud-v0.102.0 that the new Core has converted.

import { afterAll, beforeAll, expect, test } from "bun:test";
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
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

const infra = testInfra.database && testInfra.valkey && testInfra.nats;
const database = infra ? await useMigratedDatabase("venue_takeover") : null;
await import("../../../scripts/fixtures/authorization-preload");
const { venueCapabilities } = await import("../../../apps/cloud/services/venue/src/capabilities");
const { takeOverVenueAccounts } = await import("../../../apps/cloud/services/venue/src/service/service-accounts");
const { accountsAt, api, person, venue } = await import("../../../apps/cloud/services/venue/src/service-accounts.test-fixture");
// After the hooks of the fixtures, which still delete rows.
if (database) afterAll(() => database.drop());

type Level = "read" | "write" | "admin";
type Before = {
  name: string;
  at: string;
  entry?: Level;
  entryAt?: string;
  keys: { name: string; scopes: string[]; usedAt?: string }[];
  clients?: number;
};
type Made = { id: string; tokens: string[] };

suiteFor(
  "database",
  "valkey",
  "nats",
)("Venue takes over the API keys of its venues", () => {
  useRegisteredTestApp("venue");
  // The title has the same words as the names that Venue gave its accounts.
  const TITLE = "Harbour API key: North";
  const GONE = crypto.randomUUID();
  const HARBOUR = { id: "5b0c8a1e-7d42-4f6b-9a3d-c1e2f4a6b8d0", shortId: "hArb27" };
  /** What a key with these scopes and an account that manages the venue could do there. */
  const SCOPES: [scopes: string[], level: Level | "none"][] = [
    [["read"], "read"],
    [["write", "read"], "write"],
    [["read", "admin"], "admin"],
    [["read", "venue:admin"], "read"],
    [["venue:admin", "read"], "read"],
    [["write", "venue:*"], "write"],
    [["venue:*", "write"], "write"],
    [["venue:admin"], "none"],
    [["venue:*"], "none"],
    [[], "none"],
  ];
  let manager: Awaited<ReturnType<typeof person>>;
  let harbour: Awaited<ReturnType<typeof venue>>;
  let cellar: Awaited<ReturnType<typeof venue>>;
  const byScopes: Made[] = [];
  const made: Record<string, Made> = {};

  /** Writes like the release before, which knew only these columns. */
  const add = async ({ name, at, entry, entryAt = harbour.id, keys, clients = 0 }: Before): Promise<Made> => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, status, app_id, resource_type, resource_id, created_by)
      VALUES (${name}, 'resource_bound', 'active', 'venue', 'venue', ${at}, ${manager.user.id}::uuid) RETURNING id`;
    const { id } = account!;
    const tokens: string[] = [];
    for (const key of keys) {
      const [prefix, secret] = [
        createHash("md5").update(`${id}${key.name}`).digest("hex").slice(0, 24),
        createHash("sha256").update(`${id}${key.name}`).digest("hex"),
      ];
      await sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash, scopes, status, last_used_at, created_by)
        VALUES (${id}::uuid, ${key.name}, 'api_token', ${prefix}, ${`sha256:${createHash("sha256").update(secret).digest("hex")}`},
          ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(key.scopes)}::text::jsonb)), 'active', ${key.usedAt ?? null}::timestamptz, ${manager.user.id}::uuid)`;
      tokens.push(`cld_${prefix}_${secret}`);
    }
    for (let client = 1; client <= clients; client++)
      await sql`INSERT INTO oauth.clients (name, redirect_uris, service_account_id) VALUES (${`${name} ${client}`}, '{}', ${id}::uuid)`;
    if (entry) {
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, ${entry}) RETURNING id`;
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${entryAt}::uuid, ${access!.id}::uuid)`;
    }
    return { id, tokens };
  };
  /** The level that a key has at the venue, or the status of the refusal. */
  const levelOf = async (token: string, at = harbour) => {
    const response = await api({ authorization: `Bearer ${token}` }, "GET", `/venues/${at.shortId}/dashboard`);
    return response.ok ? ((await response.json()) as { venue: { permission: string } }).venue.permission : response.status;
  };
  const listedAccounts = async () => {
    const listed = await api(manager.headers, "GET", accountsAt(harbour.shortId));
    expect(listed.status).toBe(200);
    return ((await listed.json()) as { items: { id: string; name: string; level: string | null; key: { id: string } | null }[] }).items;
  };
  /** Every row that the takeover could write, with the transaction that wrote it. */
  const snapshot = async () => {
    const [row] = await sql<{ all: unknown }[]>`SELECT jsonb_build_object(
      'accounts', (SELECT jsonb_agg(to_jsonb(a) || jsonb_build_object('written', a.xmin::text) ORDER BY a.id) FROM auth.service_accounts a),
      'keys', (SELECT jsonb_agg(to_jsonb(c) - 'last_used_at' ORDER BY c.id) FROM auth.service_account_credentials c),
      'access', (SELECT jsonb_agg(to_jsonb(x) || jsonb_build_object('written', x.xmin::text) ORDER BY x.id) FROM auth.access x),
      'links', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.access_id) FROM venue.venue_access l)) AS all`;
    return row!.all;
  };

  beforeAll(async () => {
    await initializeTestPlatform("venue");
    manager = await person("Mia Muster");
    harbour = await venue(TITLE, { manager, ...HARBOUR });
    cellar = await venue("Cellar", { manager });
    await toReleaseSchema();
    const at = harbour.id;
    const own = (key: string) => `${TITLE} API key: ${key}`;
    const before: Record<string, Before> = {
      same: { name: own("Lobby screen"), at, entry: "read", keys: [{ name: "Lobby screen", scopes: ["read"] }] },
      scopeBelowEntry: { name: own("Till"), at, entry: "admin", keys: [{ name: "Till", scopes: ["write"] }] },
      entryBelowScope: { name: own("Website"), at, entry: "read", keys: [{ name: "Website", scopes: ["admin"] }] },
      manages: { name: own("Backup"), at, entry: "admin", keys: [{ name: "Backup", scopes: ["admin"] }] },
      withoutEntry: { name: own("Old display"), at, keys: [{ name: "Old display", scopes: ["admin"] }] },
      publicId: { name: own("Import"), at: harbour.shortId, entry: "write", keys: [{ name: "Import", scopes: ["write"] }] },
      program: { name: own("Till software"), at, entry: "write", keys: [], clients: 1 },
      keyAndProgram: { name: own("Shop"), at, entry: "write", keys: [{ name: "Shop", scopes: ["read"] }], clients: 2 },
      twoKeys: {
        name: own("Kitchen"),
        at,
        entry: "write",
        keys: [
          { name: "Counter", scopes: ["read"] },
          { name: "Kitchen", scopes: ["write"], usedAt: "2026-12-01T10:00:00Z" },
        ],
      },
      inCapitals: { name: own("Kiosk"), at: at.toUpperCase(), entry: "read", keys: [{ name: "Kiosk", scopes: ["read"] }] },
      otherPublicId: { name: own("Elsewhere"), at: harbour.shortId.toUpperCase(), keys: [{ name: "Elsewhere", scopes: ["read"] }] },
      deletedVenue: { name: own("Forgotten"), at: GONE, keys: [{ name: "Forgotten", scopes: ["admin"] }] },
    };
    for (const [name, account] of Object.entries(before)) made[name] = await add(account);
    for (const [index, [scopes]] of SCOPES.entries())
      byScopes.push(
        await add({ name: "Program", at: cellar.id, entry: "admin", entryAt: cellar.id, keys: [{ name: `Key ${index}`, scopes }] }),
      );
    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
  }, 120_000);

  test("every valid key works on with the lower one of its two levels, and a shared account stays with its OAuth clients or else with the key used last", async () => {
    // Until Venue starts, the keys wait.
    expect(await levelOf(made.same!.tokens[0]!)).toBe(401);
    // Two containers start at the same time.
    await Promise.all([takeOverVenueAccounts(venueCapabilities), takeOverVenueAccounts(venueCapabilities)]);

    const levels: Record<string, unknown> = {};
    const { publicId, inCapitals, ...others } = made;
    for (const [name, { tokens }] of Object.entries(others))
      for (const [index, token] of tokens.entries()) levels[index ? `${name}, ${index + 1}` : name] = await levelOf(token);
    expect(levels).toEqual({
      same: "read",
      scopeBelowEntry: "write",
      entryBelowScope: "read",
      manages: "admin",
      withoutEntry: 403,
      keyAndProgram: "read",
      twoKeys: "read",
      "twoKeys, 2": "write",
      otherPublicId: 401,
      deletedVenue: 401,
    });
    const items = (await listedAccounts()).filter(({ id }) => id !== publicId!.id && id !== inCapitals!.id);
    // A script finds the account of a key by the ID of the key.
    const accountOf = async (token: string) => {
      const [stored] = await sql<{ id: string }[]>`
        SELECT id FROM auth.service_account_credentials WHERE token_prefix = ${token.split("_")[1]!}`;
      return items.find(({ key }) => key?.id === stored!.id)!.id;
    };
    // Both clients keep the account with its ID. Without a client, one key keeps it, here the one used last.
    expect(await sql`SELECT id FROM oauth.clients WHERE service_account_id = ${made.keyAndProgram!.id}::uuid`).toHaveLength(2);
    const besideProgram = await accountOf(made.keyAndProgram!.tokens[0]!);
    expect(besideProgram).not.toBe(made.keyAndProgram!.id);
    const [counter, kitchen] = [await accountOf(made.twoKeys!.tokens[0]!), await accountOf(made.twoKeys!.tokens[1]!)];
    expect(kitchen).toBe(made.twoKeys!.id);
    expect(counter).not.toBe(made.twoKeys!.id);
    const byName = (left: { id: string; name: string }, right: { id: string; name: string }) =>
      left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
    // Everybody who sees an account reads its name, so the title that Venue put in front of the name of the key is gone.
    expect(items.map(({ id, name, level }) => ({ id, name, level })).sort(byName)).toEqual(
      [
        { id: made.same!.id, name: "Lobby screen", level: "read" },
        { id: made.scopeBelowEntry!.id, name: "Till", level: "write" },
        { id: made.entryBelowScope!.id, name: "Website", level: "read" },
        { id: made.manages!.id, name: "Backup", level: "admin" },
        { id: made.withoutEntry!.id, name: "Old display", level: null },
        // An OAuth client has no key whose name could stand here.
        { id: made.program!.id, name: "API key", level: "write" },
        { id: made.keyAndProgram!.id, name: "API key", level: "write" },
        { id: besideProgram, name: "Shop", level: "read" },
        { id: kitchen, name: "Kitchen", level: "write" },
        { id: counter, name: "Counter", level: "read" },
      ].sort(byName),
    );
  });

  test("an internal ID in capitals and a public ID belong to the same object", async () => {
    const items = await listedAccounts();
    for (const [name, key, level] of [
      ["publicId", "Import", "write"],
      ["inCapitals", "Kiosk", "read"],
    ] as const) {
      const { id, tokens } = made[name]!;
      expect(await levelOf(tokens[0]!)).toBe(level);
      expect(items.find((item) => item.id === id)).toMatchObject({ name: key, level });
    }
  });

  test("at its own venue, a key never allows more than Venue allowed before", async () => {
    for (const [index, [scopes, level]] of SCOPES.entries()) {
      // Venue read the scopes like this until now.
      const before = credentialScopeCeiling({ credentialKind: "api_key", scopes }, null);
      const after = await levelOf(byScopes[index]!.tokens[0]!, cellar);
      expect({ scopes, before, after }).toEqual({ scopes, before: level, after: level === "none" ? 403 : level });
    }
  });

  test("a second start changes nothing", async () => {
    const before = await snapshot();
    await takeOverVenueAccounts(venueCapabilities);
    expect(await snapshot()).toEqual(before);
  });

  test("only the accounts whose venue is not there still wait", async () => {
    const waiting = await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts WHERE awaits_app AND app_id = 'venue'`;
    expect(waiting.map(({ id }) => id).sort()).toEqual([made.deletedVenue!.id, made.otherPublicId!.id].sort());
  });

  test("the deletion after the start ends only these, and not the account with the ID of its venue in capitals", async () => {
    expect(await endMissingAccounts(accountsWithoutObject(), () => false)).toEqual([]);
    const accounts = await sql<
      { id: string }[]
    >`SELECT id FROM auth.service_accounts WHERE id IN ${sql(Object.values(made).map(({ id }) => id))}`;
    const there = new Set(accounts.map(({ id }) => id));
    const gone = Object.keys(made).filter((name) => !there.has(made[name]!.id));
    expect(gone.sort()).toEqual(["deletedVenue", "otherPublicId"]);
    expect(await levelOf(made.inCapitals!.tokens[0]!)).toBe("read");
  });

  test("a venue that is deleted ends the accounts that it had before", async () => {
    const gone = await api(manager.headers, "DELETE", `/venues/${harbour.shortId}`);
    expect(gone.status).toBe(200);
    for (const name of ["same", "scopeBelowEntry", "manages", "publicId", "keyAndProgram", "twoKeys", "inCapitals"])
      expect(await levelOf(made[name]!.tokens[0]!)).toBe(401);
    expect(
      await sql`SELECT id FROM auth.service_accounts WHERE owned_by_type = 'venue.venue' AND owned_by_id = ${harbour.shortId}`,
    ).toHaveLength(0);
  });
});
