// Contacts takes over the API keys that it gave its address books before Cloud kept one account for each key. The database
// is one of cloud-v0.102.0 that the new Core has converted.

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
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

const infra = testInfra.database && testInfra.valkey && testInfra.nats;
const database = infra ? await useMigratedDatabase("contacts_takeover") : null;
await import("../../../scripts/fixtures/authorization-preload");
const { contactsCapabilities } = await import("../../../apps/cloud/services/contacts/src/capabilities");
const { takeOverBookAccounts } = await import("../../../apps/cloud/services/contacts/src/service/service-accounts");
const { accountsAt, api, book, person, share } = await import("../../../apps/cloud/services/contacts/src/service-accounts.test-fixture");
if (database) {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  // After the hooks of the fixtures, which still delete rows.
  afterAll(() => database.drop());
}

type Level = "read" | "write" | "admin";
type Before = { name: string; at: string; entry?: Level; entryAt?: string; keys: { name: string; scopes: string[] }[]; client?: true };
type Made = { id: string; tokens: string[] };

/** They have a test of their own. */
const SAME_OBJECT = ["publicId", "inCapitals"];
const RANK = { none: 0, read: 1, write: 2, admin: 3 };
const ENTRIES = [undefined, "read", "write", "admin"] as const;
const SCOPES = [
  [],
  ["openid"],
  ["read"],
  ["write"],
  ["admin"],
  ["read", "write"],
  ["write", "admin"],
  ["read", "write", "admin"],
  // Contacts never counted a scope with its own name in front.
  ["contacts:admin"],
  ["contacts:*"],
  ["read", "contacts:admin"],
  ["write", "contacts:*"],
];

suiteFor(
  "database",
  "valkey",
  "nats",
)("Contacts takes over the API keys of its address books", () => {
  useRegisteredTestApp("contacts");
  // The title has the same words as the names that Contacts gave its accounts.
  const TITLE = "Suppliers API key: North";
  const GONE = crypto.randomUUID();
  const SUPPLIERS = { id: "7c1d9b2e-4f63-4a8b-8e5c-d2f3a5b7c9e1", shortId: "sUpp27" };
  let manager: Awaited<ReturnType<typeof person>>;
  let suppliers: Awaited<ReturnType<typeof book>>;
  let archive: Awaited<ReturnType<typeof book>>;
  let publicView: Awaited<ReturnType<typeof book>>;
  let publicEdit: Awaited<ReturnType<typeof book>>;
  const atPublic: Record<"openedNothing" | "wroteThroughPublic", string> = { openedNothing: "", wroteThroughPublic: "" };
  const made: Record<string, Made> = {};
  const combined: { entry: Level | undefined; scopes: string[]; token: string }[] = [];

  /** Writes like the release before, which knew only these columns. */
  const add = async ({ name, at, entry, entryAt = suppliers.id, keys, client }: Before): Promise<Made> => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, status, app_id, resource_type, resource_id, created_by)
      VALUES (${name}, 'resource_bound', 'active', 'contacts', 'contact_book', ${at}, ${manager.user.id}::uuid) RETURNING id`;
    const { id } = account!;
    const tokens: string[] = [];
    for (const key of keys) {
      const [prefix, secret] = [
        createHash("md5").update(`${id}${key.name}`).digest("hex").slice(0, 24),
        createHash("sha256").update(`${id}${key.name}`).digest("hex"),
      ];
      await sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash, scopes, status, created_by)
        VALUES (${id}::uuid, ${key.name}, 'api_token', ${prefix}, ${`sha256:${createHash("sha256").update(secret).digest("hex")}`},
          ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(key.scopes)}::text::jsonb)), 'active', ${manager.user.id}::uuid)`;
      tokens.push(`cld_${prefix}_${secret}`);
    }
    if (client) await sql`INSERT INTO oauth.clients (name, redirect_uris, service_account_id) VALUES (${name}, '{}', ${id}::uuid)`;
    if (entry) {
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, ${entry}) RETURNING id`;
      await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${entryAt}::uuid, ${access!.id}::uuid)`;
    }
    return { id, tokens };
  };
  /** The level that a key has at an address book, or the status of the refusal. */
  const levelOf = async (token: string, at: Pick<typeof suppliers, "shortId"> = suppliers) => {
    const caller = { headers: { authorization: `Bearer ${token}` } };
    const response = await api(caller, "GET", "/directory/navigation");
    if (!response.ok) return response.status;
    const { books } = (await response.json()) as { books: { id: string; permission: Level }[] };
    return books.find(({ id }) => id === at.shortId)?.permission ?? (await api(caller, "GET", `/books/${at.shortId}`)).status;
  };
  /** The accounts of the address book as its settings list them. */
  const listed = async () => {
    const response = await api(manager, "GET", accountsAt(suppliers.shortId));
    expect(response.status).toBe(200);
    const { items } = (await response.json()) as {
      items: { id: string; name: string; level: string | null; key: { id: string } | null }[];
    };
    return items;
  };
  /** Every row that the takeover could write, with the transaction that wrote it. */
  const snapshot = async () => {
    const [row] = await sql<{ all: unknown }[]>`SELECT jsonb_build_object(
      'accounts', (SELECT jsonb_agg(to_jsonb(a) || jsonb_build_object('written', a.xmin::text) ORDER BY a.id) FROM auth.service_accounts a),
      'keys', (SELECT jsonb_agg(to_jsonb(c) - 'last_used_at' ORDER BY c.id) FROM auth.service_account_credentials c),
      'access', (SELECT jsonb_agg(to_jsonb(x) || jsonb_build_object('written', x.xmin::text) ORDER BY x.id) FROM auth.access x),
      'links', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.access_id) FROM contacts.book_access l)) AS all`;
    return row!.all;
  };

  beforeAll(async () => {
    await initializeTestPlatform("contacts");
    manager = await person("Mia Muster");
    suppliers = await book(TITLE, { manager, ...SUPPLIERS });
    archive = await book("Archive", { manager });
    publicView = await book("Opening hours", { manager });
    await share(publicView, { type: "public" }, "read");
    publicEdit = await book("Guest book", { manager });
    await share(publicEdit, { type: "public" }, "write");
    await toReleaseSchema();
    const at = suppliers.id;
    const own = (key: string) => `${TITLE} API key: ${key}`;
    const before: Record<string, Before> = {
      same: { name: own("Phone system"), at, entry: "read", keys: [{ name: "Phone system", scopes: ["read"] }] },
      scopeBelowEntry: { name: own("Website form"), at, entry: "admin", keys: [{ name: "Website form", scopes: ["write"] }] },
      entryBelowScope: { name: own("Newsletter"), at, entry: "read", keys: [{ name: "Newsletter", scopes: ["admin"] }] },
      manages: { name: own("Backup"), at, entry: "admin", keys: [{ name: "Backup", scopes: ["admin"] }] },
      withoutEntry: { name: own("Old form"), at, keys: [{ name: "Old form", scopes: ["admin"] }] },
      publicId: { name: own("Import"), at: suppliers.shortId, entry: "write", keys: [{ name: "Import", scopes: ["write"] }] },
      program: { name: own("Shop software"), at, entry: "write", keys: [], client: true },
      keyAndProgram: { name: own("Shop"), at, entry: "write", keys: [{ name: "Shop", scopes: ["read"] }], client: true },
      inCapitals: { name: own("Scanner"), at: at.toUpperCase(), entry: "read", keys: [{ name: "Scanner", scopes: ["read"] }] },
      otherPublicId: { name: own("Elsewhere"), at: suppliers.shortId.toUpperCase(), keys: [{ name: "Elsewhere", scopes: ["read"] }] },
      deletedBook: { name: own("Forgotten"), at: GONE, keys: [{ name: "Forgotten", scopes: ["admin"] }] },
    };
    for (const [name, account] of Object.entries(before)) made[name] = await add(account);
    for (const entry of ENTRIES)
      for (const scopes of SCOPES) {
        const key = `${entry ?? "none"} with ${scopes.join(" ") || "nothing"}`;
        const { tokens } = await add({ name: "Program", at: archive.id, entry, entryAt: archive.id, keys: [{ name: key, scopes }] });
        combined.push({ entry, scopes, token: tokens[0]! });
      }
    const withoutEntry = async (at: string, name: string, scopes: string[]) =>
      (await add({ name: own(name), at, keys: [{ name, scopes }] })).tokens[0]!;
    atPublic.openedNothing = await withoutEntry(publicView.id, "Sign", ["contacts:admin"]);
    atPublic.wroteThroughPublic = await withoutEntry(publicEdit.id, "Guests", ["write"]);
    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
  }, 120_000);

  test("every valid key works on with the lower one of its two levels, and its account keeps its ID unless an OAuth client uses it", async () => {
    // Until Contacts starts, the keys wait.
    expect(await levelOf(made.same!.tokens[0]!)).toBe(401);
    // Two containers start at the same time.
    await Promise.all([takeOverBookAccounts(contactsCapabilities), takeOverBookAccounts(contactsCapabilities)]);

    const levels: Record<string, unknown> = {};
    for (const [name, { tokens }] of Object.entries(made))
      if (tokens[0] && !SAME_OBJECT.includes(name)) levels[name] = await levelOf(tokens[0]);
    expect(levels).toEqual({
      same: "read",
      scopeBelowEntry: "write",
      entryBelowScope: "read",
      manages: "admin",
      withoutEntry: 403,
      keyAndProgram: "read",
      otherPublicId: 401,
      deletedBook: 401,
    });
    const items = (await listed()).filter(({ id }) => !SAME_OBJECT.some((name) => made[name]!.id === id));
    // The client keeps the account with its ID. The key has a new one, and a script finds it by the ID of the key.
    const [moved] = await sql<{ id: string }[]>`
      SELECT id FROM auth.service_account_credentials WHERE token_prefix = ${made.keyAndProgram!.tokens[0]!.split("_")[1]!}`;
    const ofKey = items.find(({ key }) => key?.id === moved!.id)!;
    expect(ofKey.id).not.toBe(made.keyAndProgram!.id);
    const byName = (left: { id: string; name: string }, right: { id: string; name: string }) =>
      left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
    // Everybody who sees an account reads its name, so the title of the address book does not stand in it.
    expect(items.map(({ id, name, level }) => ({ id, name, level })).sort(byName)).toEqual(
      [
        { id: made.same!.id, name: "Phone system", level: "read" },
        { id: made.scopeBelowEntry!.id, name: "Website form", level: "write" },
        { id: made.entryBelowScope!.id, name: "Newsletter", level: "read" },
        { id: made.manages!.id, name: "Backup", level: "admin" },
        { id: made.withoutEntry!.id, name: "Old form", level: null },
        // An OAuth client has no key whose name could stand here.
        { id: made.program!.id, name: "API key", level: "write" },
        { id: made.keyAndProgram!.id, name: "API key", level: "write" },
        { id: ofKey.id, name: "Shop", level: "read" },
      ].sort(byName),
    );
  });

  test("an internal ID in capitals and a public ID belong to the same object", async () => {
    const items = await listed();
    for (const [account, name, level] of [
      [made.inCapitals!, "Scanner", "read"],
      [made.publicId!, "Import", "write"],
    ] as const) {
      expect(items.find(({ id }) => id === account.id)).toMatchObject({ name, level });
      expect(await levelOf(account.tokens[0]!)).toBe(level);
    }
  });

  test("at a book that is not public, a key never allows more than Contacts allowed before, for every entry and every scope", async () => {
    for (const { entry, scopes, token } of combined) {
      // Contacts lowered the entry to the scopes like this until now.
      const scope = credentialScopeCeiling({ credentialKind: "api_key", scopes }, null);
      const before = entry && RANK[entry] < RANK[scope] ? entry : entry ? scope : "none";
      const after = await levelOf(token, archive);
      expect({ entry, scopes, after }).toEqual({ entry, scopes, after: before === "none" ? 403 : before });
    }
  });

  test("an old key reads what is public, even if its scopes opened nothing, and no longer writes through a public share", async () => {
    const change = async (token: string, { shortId, contact }: typeof publicEdit) => {
      const caller = { headers: { authorization: `Bearer ${token}` } };
      return (await api(caller, "PATCH", `/books/${shortId}/contacts/${contact.shortId}`, { jobTitle: "Curator" })).status;
    };
    for (const [token, at] of [
      [atPublic.openedNothing, publicView],
      [atPublic.wroteThroughPublic, publicEdit],
    ] as const) {
      expect(await levelOf(token, at)).toBe("read");
      expect(await change(token, at)).toBe(403);
    }
  });

  test("a second start changes nothing", async () => {
    const before = await snapshot();
    await takeOverBookAccounts(contactsCapabilities);
    expect(await snapshot()).toEqual(before);
  });

  test("the deletion after the start ends only the accounts without an address book, and not the one with the ID of its book in capitals", async () => {
    const waiting = await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts WHERE awaits_app AND app_id = 'contacts'`;
    expect(waiting.map(({ id }) => id).sort()).toEqual([made.deletedBook!.id, made.otherPublicId!.id].sort());
    expect(await endMissingAccounts(accountsWithoutObject(), () => false)).toEqual([]);
    const accounts = await sql<
      { id: string }[]
    >`SELECT id FROM auth.service_accounts WHERE id IN ${sql(Object.values(made).map(({ id }) => id))}`;
    const there = new Set(accounts.map(({ id }) => id));
    const gone = Object.keys(made).filter((name) => !there.has(made[name]!.id));
    expect(gone.sort()).toEqual(["deletedBook", "otherPublicId"]);
    expect(await levelOf(made.inCapitals!.tokens[0]!)).toBe("read");
  });

  test("an address book that is deleted ends the accounts that it had before", async () => {
    expect((await api(manager, "DELETE", `/books/${suppliers.shortId}`)).status).toBe(200);
    for (const name of ["same", "scopeBelowEntry", "manages", "publicId", "keyAndProgram", "inCapitals"])
      expect(await levelOf(made[name]!.tokens[0]!)).toBe(401);
    expect(
      await sql`SELECT id FROM auth.service_accounts WHERE owned_by_type = 'contacts.book' AND owned_by_id = ${suppliers.shortId}`,
    ).toHaveLength(0);
  });
});
