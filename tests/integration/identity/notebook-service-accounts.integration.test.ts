// Notebooks takes over the API keys that it gave its notebooks before Cloud kept one account for each key. All keys of a
// notebook shared one account then. The database is one of cloud-v0.102.0 that the new Core has converted.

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
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

const infra = testInfra.database && testInfra.valkey && testInfra.nats;
const database = infra ? await useMigratedDatabase("notebook_takeover") : null;
await import("../../../scripts/fixtures/authorization-preload");
const { notebooksCapabilities } = await import("../../../apps/cloud/services/notebooks/src/capabilities");
const { takeOverNotebookAccounts } = await import("../../../apps/cloud/services/notebooks/src/service/service-accounts");
const { accountsAt, accountWorld } = await import("../../../apps/cloud/services/notebooks/src/service-accounts.test-fixture");
createAppEventTestHarness("notebooks", notebooksCapabilities);
// After the hooks of the fixtures, which still delete rows.
if (database) afterAll(() => database.drop());
setDefaultTimeout(120_000);

type Level = "read" | "write" | "admin";
type Key = { name: string; scopes: string[]; usedDaysAgo?: number; ended?: "expired" | "revoked" };
type Before = {
  name: string;
  /** The notebook as the account names it. */
  at: string;
  entries: { notebookId: string; level: Level }[];
  keys: Key[];
  client?: true;
  blocked?: true;
};
type Made = { id: string; tokens: string[] };
type Book = { id: string; shortId: string; note: string };

suiteFor(
  "database",
  "valkey",
  "nats",
)("Notebooks takes over the API keys of its notebooks", () => {
  useRegisteredTestApp("notebooks");
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const world = accountWorld();
  const HANDBOOK = { id: "5b0c8a1e-7d42-4f6b-9a3d-c1e2f4a6b8d0", shortId: "hArb27" };
  const GONE = crypto.randomUUID();
  let mia: Awaited<ReturnType<typeof world.addPerson>>;
  let handbook: Book;
  let archive: Book;
  let ledger: Book;
  const made: Record<string, Made> = {};
  const SCOPES = [
    [],
    ["read"],
    ["write"],
    ["admin"],
    ["read", "write"],
    ["notebooks:read"],
    ["notebooks:write"],
    ["notebooks:admin"],
    ["notebooks:*"],
    ["read", "notebooks:admin"],
    ["write", "notebooks:*"],
    ["mail:admin"],
    ["read", "mail:*"],
    ["notebooks:other"],
  ];
  const ENTRIES = [null, "read", "write", "admin"] as const;
  const combinations: { scopes: string[]; entry: Level | null; made: Made }[] = [];

  /** Writes like the release before, which knew only these columns. */
  const add = async ({ name, at, entries, keys, client, blocked }: Before): Promise<Made> => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, status, app_id, resource_type, resource_id, created_by)
      VALUES (${name}, 'resource_bound', ${blocked ? "disabled" : "active"}, 'notebooks', 'notebook', ${at}, ${mia.id}::uuid) RETURNING id`;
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
    for (const { notebookId, level } of entries) {
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, ${level}) RETURNING id`;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${access!.id}::uuid)`;
    }
    return { id, tokens };
  };

  /** The answers to one call for each thing that a level opens. */
  const calls = async (token: string, { shortId, note }: Book) => {
    const api = world.withKey(token);
    const status = async (path: string, method = "GET", body?: unknown) => (await api(`/${shortId}${path}`, method, body)).status;
    return {
      notebook: await status(""),
      note: await status(`/notes/${note}`),
      graph: await status("/graph"),
      "a new note": await status("/notes", "POST", { contentMd: "# Draft\n" }),
      "a change of a note": await status(`/notes/${note}/content`, "PATCH", { operations: [{ kind: "append", content: "line\n" }] }),
      "who has access": await status("/access"),
      snapshots: await status("/snapshots/config"),
    };
  };
  const answers = (level: Level | "none", refused = 403) => {
    const from = (minimum: Level) => (hasPermission(level, minimum) ? 200 : refused);
    return {
      notebook: from("read"),
      note: from("read"),
      graph: from("read"),
      "a new note": from("write"),
      "a change of a note": from("write"),
      "who has access": from("admin"),
      snapshots: from("admin"),
    };
  };
  const levelAt = async (token: string, { shortId }: Book): Promise<Level | "none"> => {
    const api = world.withKey(token);
    if ((await api(`/${shortId}/access`)).status === 200) return "admin";
    if ((await api(`/${shortId}/notes`, "POST", { contentMd: "# Draft\n" })).status === 200) return "write";
    return (await api(`/${shortId}`)).status === 200 ? "read" : "none";
  };
  /** Every row that the takeover could write, with the transaction that wrote it. */
  const snapshot = async () => {
    const [row] = await sql<{ all: unknown }[]>`SELECT jsonb_build_object(
      'accounts', (SELECT jsonb_agg(to_jsonb(a) || jsonb_build_object('written', a.xmin::text) ORDER BY a.id) FROM auth.service_accounts a),
      'keys', (SELECT jsonb_agg(to_jsonb(c) - 'last_used_at' ORDER BY c.id) FROM auth.service_account_credentials c),
      'access', (SELECT jsonb_agg(to_jsonb(x) || jsonb_build_object('written', x.xmin::text) ORDER BY x.id) FROM auth.access x),
      'links', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.access_id) FROM notebooks.notebook_access l)) AS all`;
    return row!.all;
  };
  const accountOf = async (token: string) => {
    const [row] = await sql<{ id: string }[]>`
      SELECT service_account_id AS id FROM auth.service_account_credentials WHERE token_prefix = ${token.split("_")[1]!}`;
    return row!.id;
  };

  beforeAll(async () => {
    await world.open();
    mia = await world.addPerson("Mia");
    handbook = await world.addNotebook(mia, "Handbook", "", HANDBOOK);
    archive = await world.addNotebook(mia, "Archive");
    ledger = await world.addNotebook(mia, "Ledger");
    await toReleaseSchema();
    const at = handbook.id;
    const here = (level: Level) => [{ notebookId: handbook.id, level }];
    const name = "Handbook API keys";
    const before: Record<string, Before> = {
      threeKeys: {
        name,
        at,
        entries: [...here("admin"), { notebookId: archive.id, level: "write" }],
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
      publicId: { name, at: handbook.shortId, entries: here("write"), keys: [{ name: "By short ID", scopes: ["write"] }] },
      inCapitals: { name, at: at.toUpperCase(), entries: here("read"), keys: [{ name: "Kiosk", scopes: ["read"] }] },
      otherPublicId: { name, at: handbook.shortId.toUpperCase(), entries: [], keys: [{ name: "Elsewhere", scopes: ["read"] }] },
      deletedNotebook: { name, at: GONE, entries: [], keys: [{ name: "Forgotten", scopes: ["admin"] }] },
    };
    for (const [key, account] of Object.entries(before)) made[key] = await add(account);
    for (const scopes of SCOPES)
      for (const entry of ENTRIES)
        combinations.push({
          scopes,
          entry,
          made: await add({
            name: "Ledger API keys",
            at: ledger.id,
            entries: entry ? [{ notebookId: ledger.id, level: entry }] : [],
            keys: [{ name: "Program", scopes }],
          }),
        });
    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
  });
  afterAll(() => world.close());

  test("every valid key opens what it opened before, and nothing at a notebook that was not shared with it", async () => {
    const token = (name: string, index = 0) => made[name]!.tokens[index]!;
    // Until Notebooks starts, the keys wait.
    expect(await calls(token("publicId"), handbook)).toEqual(answers("none", 401));
    // Two containers start at the same time.
    await Promise.all([takeOverNotebookAccounts(notebooksCapabilities), takeOverNotebookAccounts(notebooksCapabilities)]);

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
      ["a deleted notebook", token("deletedNotebook"), "none", 401],
    ] as const) {
      expect({ name, ...(await calls(key, handbook)) }).toEqual({ name, ...answers(level, refused) });
      expect({ name, ...(await calls(key, ledger)) }).toEqual({ name, ...answers("none", refused) });
    }
  });

  test("an internal ID in capitals and a public ID belong to the same object", async () => {
    expect(await calls(made.inCapitals!.tokens[0]!, handbook)).toEqual(answers("read"));
    expect(await calls(made.publicId!.tokens[0]!, handbook)).toEqual(answers("write"));
  });

  test("each key has an account of its own with its name, and without an OAuth client the key used last keeps the old one", async () => {
    const [screen, latest, backup] = await Promise.all(made.threeKeys!.tokens.map(accountOf));
    expect(latest).toBe(made.threeKeys!.id);
    expect(new Set([screen, latest, backup]).size).toBe(3);
    // An OAuth client keeps the account with its ID, so the key beside it moves.
    const shop = await accountOf(made.keyAndProgram!.tokens[0]!);
    expect(shop).not.toBe(made.keyAndProgram!.id);
    const listed = await mia.api(`${accountsAt(handbook)}?per_page=100`);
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
    // The name of the notebook stood in the name of the account, and everybody who sees the account reads its name.
    expect(items.filter(({ name }) => name.includes("Handbook"))).toEqual([]);
  });

  test("after the takeover, an account has access only at its own notebook", async () => {
    const accounts = await sql<{ id: string; notebook: string }[]>`
      SELECT id, owned_by_id AS notebook FROM auth.service_accounts WHERE owned_by_type = 'notebooks.notebook' AND NOT awaits_app`;
    expect(accounts.length).toBeGreaterThan(SCOPES.length * ENTRIES.length);
    const entries = await sql<{ account: string; notebook: string | null }[]>`
      SELECT a.service_account_id AS account, n.short_id AS notebook FROM auth.access a
      LEFT JOIN notebooks.notebook_access na ON na.access_id = a.id LEFT JOIN notebooks.notebooks n ON n.id = na.notebook_id
      WHERE a.service_account_id IN ${sql(accounts.map(({ id }) => id))}`;
    const own = new Map(accounts.map(({ id, notebook }) => [id, notebook]));
    expect(entries.filter(({ account, notebook }) => own.get(account) !== notebook)).toEqual([]);
    expect(new Set(entries.map(({ account }) => account)).size).toBe(entries.length);
    for (const token of made.threeKeys!.tokens) expect(await calls(token, archive)).toEqual(answers("none"));
  });

  test("a key never allows more than the last release allowed it, and not less", async () => {
    const compared = [];
    for (const { scopes, entry, made } of combinations) {
      // The last release took the lower one of the entry and the scopes, and counted the scopes of Notebooks too.
      const ceiling = credentialScopeCeiling({ credentialKind: "api_key", scopes }, "notebooks");
      const before = !entry || !hasPermission(ceiling, entry) ? (entry ? ceiling : "none") : entry;
      compared.push({ scopes, entry, before, after: await levelAt(made.tokens[0]!, ledger) });
    }
    expect(compared.filter(({ before, after }) => before !== after)).toEqual([]);
    expect(new Set(compared.map(({ after }) => after)).size).toBe(4);
  });

  test("a second start changes nothing", async () => {
    const before = await snapshot();
    await takeOverNotebookAccounts(notebooksCapabilities);
    expect(await snapshot()).toEqual(before);
  });

  test("the deletion after the start ends only the accounts without a notebook", async () => {
    expect(await endMissingAccounts(accountsWithoutObject(), () => false)).toEqual([]);
    const rows = await sql<{ id: string }[]>`
      SELECT id FROM auth.service_accounts WHERE id IN ${sql(Object.values(made).map(({ id }) => id))}`;
    const there = new Set(rows.map(({ id }) => id));
    expect(
      Object.keys(made)
        .filter((name) => !there.has(made[name]!.id))
        .sort(),
    ).toEqual(["deletedNotebook", "otherPublicId"]);
    expect(await calls(made.inCapitals!.tokens[0]!, handbook)).toEqual(answers("read"));
  });

  test("a notebook that is deleted ends the accounts that it had before", async () => {
    expect((await mia.api(`/${handbook.shortId}`, "DELETE")).status).toBe(200);
    for (const name of ["threeKeys", "entryBelowScope", "keyAndProgram", "publicId", "inCapitals"])
      for (const token of made[name]!.tokens) expect((await world.withKey(token)("/")).status).toBe(401);
    expect(
      await sql`SELECT id FROM auth.service_accounts WHERE owned_by_type = 'notebooks.notebook' AND owned_by_id = ${handbook.shortId}`,
    ).toHaveLength(0);
  });
});
