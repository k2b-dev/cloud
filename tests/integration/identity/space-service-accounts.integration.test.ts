// Spaces takes over the API keys that it gave its Spaces before Cloud kept one account for each key. All keys of a Space
// shared one account then. The database is one of cloud-v0.102.0 that the new Core has converted.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { migrate as migrateAuth } from "../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateRoomAccess } from "../../../apps/cloud/services/core/src/migrate/core/room-access-events";
import { migrate as changeOver } from "../../../apps/cloud/services/core/src/migrate/core/service-account-changeover";
import { toReleaseSchema } from "../../../apps/cloud/services/core/test/service-account-release.test-fixture";
import { createAppEventTestHarness } from "../../../packages/cloud/src/events/testing";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { credentialScopeCeiling } from "../../../packages/cloud/src/server/credential-scope";
import { hasPermission } from "../../../packages/cloud/src/server/services/access";
import { useRegisteredTestApp } from "../../../packages/cloud/src/services/identity/application.test-fixture";
import { endMissingAccounts } from "../../../packages/cloud/src/services/service-account-end";
import { accountsWithoutObject } from "../../../packages/cloud/src/services/service-account-takeover";
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

const infra = testInfra.database && testInfra.valkey && testInfra.nats;
const database = infra ? await useMigratedDatabase("space_takeover") : null;
await import("../../../scripts/fixtures/authorization-preload");
const { spacesCapabilities } = await import("../../../apps/cloud/services/spaces/src/capabilities");
const { backfillClaimAssignees } = await import("../../../apps/cloud/services/spaces/src/migrate");
const { takeOverSpaceAccounts } = await import("../../../apps/cloud/services/spaces/src/service/service-accounts");
const { accountsAt, addPerson, addSpace, addTask, withKey } = await import(
  "../../../apps/cloud/services/spaces/src/service-accounts.test-fixture"
);
createAppEventTestHarness("spaces", spacesCapabilities);
// After the hooks of the fixtures, which still delete rows.
if (database) afterAll(() => database.drop());
setDefaultTimeout(120_000);

type Level = "read" | "write" | "admin";
type Key = { name: string; scopes: string[]; usedDaysAgo?: number; ended?: "expired" | "revoked" };
type Before = {
  name: string;
  /** The Space as the account names it. */
  at: string;
  entries: { spaceId: string; level: Level }[];
  keys: Key[];
  client?: true;
  blocked?: true;
};
type Made = { id: string; tokens: string[] };
type Space = Awaited<ReturnType<typeof addSpace>>;
type Task = Awaited<ReturnType<typeof addTask>>;

suiteFor(
  "database",
  "valkey",
  "nats",
)("Spaces takes over the API keys of its Spaces", () => {
  useRegisteredTestApp("spaces");
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const LAUNCH = { id: "5b0c8a1e-7d42-4f6b-9a3d-c1e2f4a6b8d0", shortId: "sPrb27" };
  const GONE = crypto.randomUUID();
  let mia: Awaited<ReturnType<typeof addPerson>>;
  let launch: Space;
  let archive: Space;
  let ledger: Space;
  const made: Record<string, Made> = {};
  const held: Record<string, Task> = {};
  const probes = new Map<string, Task>();
  const SCOPES = [
    [],
    ["read"],
    ["write"],
    ["admin"],
    ["read", "write"],
    ["spaces:read"],
    ["spaces:write"],
    ["spaces:admin"],
    ["spaces:*"],
    ["read", "spaces:admin"],
    ["write", "spaces:*"],
    ["mail:admin"],
    ["read", "mail:*"],
    ["spaces:other"],
  ];
  const ENTRIES = [null, "read", "write", "admin"] as const;
  const combinations: { scopes: string[]; entry: Level | null; made: Made }[] = [];

  /** Writes like the release before, which knew only these columns. */
  const add = async ({ name, at, entries, keys, client, blocked }: Before): Promise<Made> => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, status, app_id, resource_type, resource_id, created_by)
      VALUES (${name}, 'resource_bound', ${blocked ? "disabled" : "active"}, 'spaces', 'space', ${at}, ${mia.id}::uuid) RETURNING id`;
    const { id } = account!;
    const tokens: string[] = [];
    for (const key of keys) {
      const prefix = createHash("md5").update(`${id}${key.name}`).digest("hex").slice(0, 24);
      const secret = createHash("sha256").update(`${id}${key.name}`).digest("hex");
      await sql`INSERT INTO auth.service_account_credentials
          (service_account_id, name, kind, token_prefix, secret_hash, scopes, status, created_by, last_used_at, expires_at, revoked_at)
        VALUES (${id}::uuid, ${key.name}, 'api_token', ${prefix}, ${`sha256:${createHash("sha256").update(secret).digest("hex")}`},
          ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(key.scopes)}::text::jsonb)),
          ${key.ended === "revoked" ? "revoked" : "active"}, ${mia.id}::uuid,
          now() - make_interval(days => ${key.usedDaysAgo ?? null}::int), ${key.ended === "expired" ? "2020-01-01T00:00:00Z" : null}::timestamptz,
          ${key.ended === "revoked" ? "2020-01-01T00:00:00Z" : null}::timestamptz)`;
      tokens.push(`cld_${prefix}_${secret}`);
    }
    if (client)
      await sql`INSERT INTO oauth.clients (name, redirect_uris, service_account_id) VALUES (${`Client ${id}`}, '{}', ${id}::uuid)`;
    for (const { spaceId, level } of entries) {
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, ${level}) RETURNING id`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access!.id}::uuid)`;
    }
    return { id, tokens };
  };

  /** A task that this account took over, with the assignment that the last release wrote, or without it like older ones. */
  const take = async (name: string, accountId: string, assigned = true) => {
    const task = await addTask(launch, `Held by ${name}`);
    const claim = { id: crypto.randomUUID(), actor: { kind: "service_account", id: accountId }, claimedAt: "2026-10-01T09:00:00.000Z" };
    await sql`INSERT INTO spaces.task_work (item_id, claim) VALUES (${task.id}::uuid, ${claim}::jsonb)`;
    if (assigned) await sql`INSERT INTO spaces.item_assignees (item_id, service_account_id) VALUES (${task.id}::uuid, ${accountId}::uuid)`;
    held[name] = task;
  };
  /** Who holds each of these tasks, and who is assigned, as Mia reads it. */
  const holders = async () => {
    const read: Record<string, { holder: string | null; assigned: string[] }> = {};
    for (const [name, task] of Object.entries(held)) {
      const response = await mia.api(`/${launch.shortId}/items/${task.shortId}`);
      const item = (await response.json()) as { claim?: { actor: { id: string } } | null; assignees?: { id: string }[] };
      expect({ name, status: response.status }).toEqual({ name, status: 200 });
      read[name] = { holder: item.claim?.actor.id ?? null, assigned: (item.assignees ?? []).map(({ id }) => id) };
    }
    return read;
  };
  /** What Spaces does at every start, in this order. */
  const start = async () => {
    await takeOverSpaceAccounts(spacesCapabilities);
    await backfillClaimAssignees();
  };

  /** The answers to one call for each thing that a level opens. */
  const calls = async (token: string, space: Space) => {
    const api = withKey(token);
    const { shortId } = probes.get(space.shortId)!;
    const status = async (path: string, method = "GET", body?: unknown) => (await api(`/${space.shortId}${path}`, method, body)).status;
    return {
      space: await status(""),
      task: await status(`/items/${shortId}`),
      "a changed task": await status(`/items/${shortId}`, "PATCH", { priority: "high" }),
      "who has access": await status("/access"),
      wormholes: await status("/wormholes/configured"),
    };
  };
  const answers = (level: Level | "none", refused = 403) => {
    const from = (minimum: Level) => (hasPermission(level, minimum) ? 200 : refused);
    return {
      space: from("read"),
      task: from("read"),
      "a changed task": from("write"),
      "who has access": from("admin"),
      wormholes: from("admin"),
    };
  };
  const levelAt = async (token: string, space: Space): Promise<Level | "none"> => {
    const seen = await calls(token, space);
    return seen["who has access"] === 200 ? "admin" : seen["a changed task"] === 200 ? "write" : seen.space === 200 ? "read" : "none";
  };
  /** Every row that a start could write, with the transaction that wrote it. */
  const snapshot = async () => {
    const [row] = await sql<{ all: unknown }[]>`SELECT jsonb_build_object(
      'accounts', (SELECT jsonb_agg(to_jsonb(a) || jsonb_build_object('written', a.xmin::text) ORDER BY a.id) FROM auth.service_accounts a),
      'keys', (SELECT jsonb_agg(to_jsonb(c) - 'last_used_at' ORDER BY c.id) FROM auth.service_account_credentials c),
      'access', (SELECT jsonb_agg(to_jsonb(x) || jsonb_build_object('written', x.xmin::text) ORDER BY x.id) FROM auth.access x),
      'links', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.access_id) FROM spaces.space_access l),
      'claims', (SELECT jsonb_agg(to_jsonb(w) ORDER BY w.item_id) FROM spaces.task_work w),
      'assignees', (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.item_id, i.user_id, i.service_account_id) FROM spaces.item_assignees i)) AS all`;
    return row!.all;
  };
  const accountOf = async (token: string) => {
    const [row] = await sql<{ id: string }[]>`
      SELECT service_account_id AS id FROM auth.service_account_credentials WHERE token_prefix = ${token.split("_")[1]!}`;
    return row!.id;
  };

  beforeAll(async () => {
    await initializeTestPlatform("spaces");
    mia = await addPerson("Mia");
    launch = await addSpace(mia, "Launch", LAUNCH);
    archive = await addSpace(mia, "Archive");
    ledger = await addSpace(mia, "Ledger");
    for (const space of [launch, archive, ledger]) probes.set(space.shortId, await addTask(space, "Probe"));
    await toReleaseSchema();
    const at = launch.id;
    const here = (level: Level) => [{ spaceId: launch.id, level }];
    const name = "Launch API keys";
    const before: Record<string, Before> = {
      threeKeys: {
        name,
        at,
        entries: [...here("admin"), { spaceId: archive.id, level: "write" }],
        keys: [
          { name: "Lobby screen", scopes: ["read"], usedDaysAgo: 9 },
          { name: "Import", scopes: ["write"], usedDaysAgo: 1 },
          { name: "Backup", scopes: ["admin"], usedDaysAgo: 5 },
        ],
      },
      entryBelowScope: { name, at, entries: here("read"), keys: [{ name: "Website", scopes: ["admin"] }] },
      withoutEntry: { name, at, entries: [], keys: [{ name: "Old display", scopes: ["admin"] }] },
      ended: {
        name,
        at,
        entries: here("write"),
        keys: [
          { name: "Expired", scopes: ["write"], ended: "expired" },
          { name: "Revoked", scopes: ["write"], ended: "revoked" },
        ],
      },
      blocked: { name, at, entries: here("write"), keys: [{ name: "Blocked", scopes: ["write"] }], blocked: true },
      program: { name, at, entries: here("write"), keys: [], client: true },
      keyAndProgram: { name, at, entries: here("write"), keys: [{ name: "Shop", scopes: ["read"] }], client: true },
      withoutKey: { name, at, entries: here("read"), keys: [] },
      publicId: { name, at: launch.shortId, entries: here("write"), keys: [{ name: "By short ID", scopes: ["write"] }] },
      inCapitals: { name, at: at.toUpperCase(), entries: here("read"), keys: [{ name: "Kiosk", scopes: ["read"] }] },
      otherPublicId: { name, at: launch.shortId.toUpperCase(), entries: [], keys: [{ name: "Elsewhere", scopes: ["read"] }] },
      deletedSpace: { name, at: GONE, entries: [], keys: [{ name: "Forgotten", scopes: ["admin"] }] },
    };
    for (const [key, account] of Object.entries(before)) made[key] = await add(account);
    for (const key of ["threeKeys", "ended", "blocked", "program", "withoutKey", "deletedSpace"]) await take(key, made[key]!.id);
    await take("without the assignment", made.threeKeys!.id, false);
    await take("blocked without the assignment", made.blocked!.id, false);
    for (const scopes of SCOPES)
      for (const entry of ENTRIES)
        combinations.push({
          scopes,
          entry,
          made: await add({
            name: "Ledger API keys",
            at: ledger.id,
            entries: entry ? [{ spaceId: ledger.id, level: entry }] : [],
            keys: [{ name: "Program", scopes }],
          }),
        });
    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
  });

  test("every valid key opens what it opened before, and nothing at a Space that was not shared with it", async () => {
    const token = (name: string, index = 0) => made[name]!.tokens[index]!;
    // Until Spaces starts, the keys wait.
    expect(await calls(token("publicId"), launch)).toEqual(answers("none", 401));
    // Two containers start at the same time.
    await Promise.all([start(), start()]);

    for (const [name, key, level, refused] of [
      ["the key that reads", token("threeKeys", 0), "read"],
      ["the key that edits", token("threeKeys", 1), "write"],
      ["the key that manages", token("threeKeys", 2), "admin"],
      ["an entry below the scope", token("entryBelowScope"), "read"],
      ["without an entry", token("withoutEntry"), "none"],
      ["an expired key", token("ended", 0), "none", 401],
      ["a revoked key", token("ended", 1), "none", 401],
      ["a blocked account", token("blocked"), "none", 401],
      ["a key beside an OAuth client", token("keyAndProgram"), "read"],
      ["another public ID", token("otherPublicId"), "none", 401],
      ["a deleted Space", token("deletedSpace"), "none", 401],
    ] as const) {
      expect({ name, ...(await calls(key, launch)) }).toEqual({ name, ...answers(level, refused) });
      expect({ name, ...(await calls(key, ledger)) }).toEqual({ name, ...answers("none", refused) });
    }
  });

  test("an internal ID in capitals and a public ID belong to the same object", async () => {
    expect(await calls(made.inCapitals!.tokens[0]!, launch)).toEqual(answers("read"));
    expect(await calls(made.publicId!.tokens[0]!, launch)).toEqual(answers("write"));
  });

  test("each key has an account of its own with its name, and without an OAuth client the key used last keeps the old one", async () => {
    const [screen, latest, backup] = await Promise.all(made.threeKeys!.tokens.map(accountOf));
    expect(latest).toBe(made.threeKeys!.id);
    expect(new Set([screen, latest, backup]).size).toBe(3);
    // An OAuth client keeps the account with its ID, so the key beside it moves.
    const shop = await accountOf(made.keyAndProgram!.tokens[0]!);
    expect(shop).not.toBe(made.keyAndProgram!.id);
    const listed = await mia.api(`${accountsAt(launch)}?per_page=100`);
    expect(listed.status).toBe(200);
    const { items } = (await listed.json()) as { items: { id: string; name: string; level: string | null }[] };
    const levels = new Map(items.map(({ id, name, level }) => [id, `${name}: ${level}`]));
    expect(levels.get(screen!)).toBe("Lobby screen: read");
    expect(levels.get(latest!)).toBe("Import: write");
    expect(levels.get(backup!)).toBe("Backup: admin");
    expect(levels.get(shop)).toBe("Shop: read");
    expect(levels.get(made.entryBelowScope!.id)).toBe("Website: read");
    expect(levels.get(made.withoutEntry!.id)).toBe("Old display: null");
    expect(levels.get(made.program!.id)).toEndWith(": write");
    // The name of the Space stood in the name of the account, and everybody who sees the account reads its name.
    expect(items.filter(({ name }) => name.includes("Launch"))).toEqual([]);
  });

  test("a task stays with the account that took it, and is free when this account is not active any more", async () => {
    const { threeKeys, ended, blocked, program, withoutKey, deletedSpace } = made;
    const wanted = {
      threeKeys: { holder: threeKeys!.id, assigned: [threeKeys!.id] },
      // Nobody can sign in with these. They stay assigned, and nobody holds the task.
      ended: { holder: null, assigned: [ended!.id] },
      blocked: { holder: null, assigned: [blocked!.id] },
      program: { holder: program!.id, assigned: [program!.id] },
      withoutKey: { holder: null, assigned: [withoutKey!.id] },
      deletedSpace: { holder: null, assigned: [deletedSpace!.id] },
      "without the assignment": { holder: threeKeys!.id, assigned: [threeKeys!.id] },
      "blocked without the assignment": { holder: null, assigned: [] },
    };
    expect(await holders()).toEqual(wanted);
    await start();
    expect(await holders()).toEqual(wanted);
    // Whoever is taken off the task does not come back with the next start.
    const { shortId } = held["without the assignment"]!;
    const path = `/${launch.shortId}/items/${shortId}`;
    const item = (await (await mia.api(path)).json()) as { claim: { id: string } };
    const removed = await mia.api(path, "PATCH", { assigneeIds: [], claimId: item.claim.id, force: true });
    expect(removed.status).toBe(200);
    await start();
    expect((await holders())["without the assignment"]).toEqual({ holder: null, assigned: [] });
  });

  test("after the takeover, an account has access only at its own Space", async () => {
    const accounts = await sql<{ id: string; space: string }[]>`
      SELECT id, owned_by_id AS space FROM auth.service_accounts WHERE owned_by_type = 'spaces.space' AND NOT awaits_app`;
    expect(accounts.length).toBeGreaterThan(SCOPES.length * ENTRIES.length);
    const entries = await sql<{ account: string; space: string | null }[]>`
      SELECT a.service_account_id AS account, s.short_id AS space FROM auth.access a
      LEFT JOIN spaces.space_access sa ON sa.access_id = a.id LEFT JOIN spaces.spaces s ON s.id = sa.space_id
      WHERE a.service_account_id IN ${sql(accounts.map(({ id }) => id))}`;
    const own = new Map(accounts.map(({ id, space }) => [id, space]));
    expect(entries.filter(({ account, space }) => own.get(account) !== space)).toEqual([]);
    expect(new Set(entries.map(({ account }) => account)).size).toBe(entries.length);
    for (const token of made.threeKeys!.tokens) expect(await calls(token, archive)).toEqual(answers("none"));
  });

  test("a key never allows more than the last release allowed it, and not less", async () => {
    const compared = [];
    for (const { scopes, entry, made } of combinations) {
      // The last release took the lower one of the entry and the scopes. A scope such as `spaces:write` opened nothing.
      const ceiling = credentialScopeCeiling({ credentialKind: "api_key", scopes }, null);
      const before = !entry || !hasPermission(ceiling, entry) ? (entry ? ceiling : "none") : entry;
      compared.push({ scopes, entry, before, after: await levelAt(made.tokens[0]!, ledger) });
    }
    expect(compared.filter(({ before, after }) => before !== after)).toEqual([]);
    expect(new Set(compared.map(({ after }) => after)).size).toBe(4);
  });

  test("a second start changes nothing", async () => {
    const before = await snapshot();
    await start();
    expect(await snapshot()).toEqual(before);
  });

  test("the deletion after the start ends only the accounts without a Space, and their tasks are free", async () => {
    expect(await endMissingAccounts(accountsWithoutObject(), () => false)).toEqual([]);
    const rows = await sql<{ id: string }[]>`
      SELECT id FROM auth.service_accounts WHERE id IN ${sql(Object.values(made).map(({ id }) => id))}`;
    const there = new Set(rows.map(({ id }) => id));
    expect(
      Object.keys(made)
        .filter((name) => !there.has(made[name]!.id))
        .sort(),
    ).toEqual(["deletedSpace", "otherPublicId"]);
    expect(await calls(made.inCapitals!.tokens[0]!, launch)).toEqual(answers("read"));
    expect((await holders()).deletedSpace).toEqual({ holder: null, assigned: [] });
  });

  test("a Space that is deleted ends the accounts that it had before", async () => {
    expect((await mia.api(`/${launch.shortId}`, "DELETE")).status).toBe(200);
    for (const name of ["threeKeys", "entryBelowScope", "keyAndProgram", "publicId", "inCapitals"])
      for (const token of made[name]!.tokens) expect((await withKey(token)("/")).status).toBe(401);
    expect(
      await sql`SELECT id FROM auth.service_accounts WHERE owned_by_type = 'spaces.space' AND owned_by_id = ${launch.shortId}`,
    ).toHaveLength(0);
  });
});
