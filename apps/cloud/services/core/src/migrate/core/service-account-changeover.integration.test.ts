import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import { createAiOpenAiRoutes } from "@k2b/cloud/api";
import { createAccess } from "@k2b/cloud/server";
import { hasCredentialScope } from "@k2b/cloud/server/credential-scope";
import { oauthTokens, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { directoryShares } from "@k2b/cloud/services/accounts/directory-shares";
import { audit } from "@k2b/cloud/services/audit";
import { resolveInvocationAuthority } from "@k2b/cloud/services/identity";
import { mandates } from "@k2b/cloud/services/mandates";
import { outgoingMailMessages } from "@k2b/cloud/services/outgoing-mail/messages";
import type { SQL } from "bun";
import { useTestAppRegistry } from "../../../../../../../scripts/fixtures/app-registry";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { toReleaseSchema } from "../../../test/service-account-release.test-fixture";
import { brokenRules } from "../../../test/service-account-rules.test-fixture";
import { migrate as migrateAuth } from "./auth";
import { CHANGEOVER_STEPS, migrate } from "./service-account-changeover";

const script = new URL("../../../scripts/count-service-accounts.ts", import.meta.url).pathname;
const PAST = "2001-02-03T04:05:00Z";
/** Stands in the name of every account at an object, as the apps write it. */
const TITLE = "Salaries";
const NEUTRAL = "API key";
const FULL = ["read", "write", "admin"];

const uuid = (group: string, n: number) => `${group.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;

const people = { ada: 1, ben: 2, cleo: 3, dora: 4, eli: 5, fay: 6, gus: 7 };
type Person = keyof typeof people;
const user = (person: Person) => uuid("1", people[person]);

type KeyBefore = {
  scopes?: string[];
  /** A stored list can hold an empty element. It neither gives nor takes anything. */
  emptyElement?: true;
  status?: "revoked";
  used?: string;
  expires?: string;
  /** What the changeover does with it. */
  after: "keeps its account" | "own account" | "ended" | "converted" | "untouched";
};
type AccountBefore = {
  name: string;
  kind?: string;
  person?: Person;
  object?: [app: string, type: string, id: string];
  status?: "disabled";
  client?: true;
  keys?: Record<string, KeyBefore>;
  after: { status: string; name?: string; managed?: string; owner?: string };
};

/** One account of every row of the table in #6929, as the newest release stores it. */
const accounts = {
  ada: {
    name: "Personal API keys",
    person: "ada",
    keys: {
      Laptop: { used: "2026-05-03T08:00:00Z", after: "keeps its account" },
      Server: { used: "2026-05-02T08:00:00Z", after: "own account" },
      "Old phone": { expires: PAST, used: "2026-05-04T08:00:00Z", after: "converted" },
      "Lost tablet": { status: "revoked", after: "converted" },
      Editor: { scopes: ["ai:inference"], used: "2026-05-05T08:00:00Z", after: "ended" },
      "Empty element": { emptyElement: true, after: "ended" },
    },
    after: { status: "active", name: "Laptop" },
  },
  cleo: {
    name: "Personal API keys",
    person: "cleo",
    keys: {
      "Never one": { after: "own account" },
      "Never two": { after: "keeps its account" },
      Reader: { scopes: ["read"], after: "ended" },
    },
    after: { status: "active", name: "Never two" },
  },
  // This person is locked.
  ben: {
    name: "Personal API keys",
    person: "ben",
    keys: { Locked: { after: "keeps its account" } },
    after: { status: "active", name: "Locked" },
  },
  // An administrator disabled this account.
  dora: {
    name: "Personal API keys",
    person: "dora",
    status: "disabled",
    keys: { "Blocked one": { after: "own account" }, "Blocked two": { after: "keeps its account" } },
    after: { status: "disabled", name: "Blocked two" },
  },
  eli: {
    name: "Personal API keys",
    person: "eli",
    keys: { "Only read": { scopes: ["read"], after: "ended" } },
    after: { status: "disabled" },
  },
  fay: {
    name: "Program of Fay",
    person: "fay",
    client: true,
    keys: { "Beside a program": { after: "own account" } },
    after: { status: "active" },
  },
  gus: { name: "Personal API keys", person: "gus", after: { status: "disabled" } },
  backup: {
    name: "Backup",
    kind: "standalone",
    keys: {
      Everything: { scopes: FULL, after: "converted" },
      "Only admin": { scopes: ["admin"], after: "converted" },
      "Admin and models": { scopes: ["admin", "ai:inference"], after: "ended" },
      Writer: { scopes: ["write"], after: "ended" },
      Models: { scopes: ["ai:inference"], after: "ended" },
      Nothing: { scopes: [], after: "ended" },
      "Writer and empty": { scopes: ["write"], emptyElement: true, after: "ended" },
      "Admin and empty": { scopes: ["admin"], emptyElement: true, after: "converted" },
      "Admin, models and empty": { scopes: ["admin", "ai:inference"], emptyElement: true, after: "ended" },
      "Only empty": { emptyElement: true, after: "ended" },
    },
    after: { status: "active" },
  },
  helper: { name: "Helper", kind: "agent", after: { status: "active" } },
  blockedAgent: {
    name: "Blocked agent",
    kind: "agent",
    status: "disabled",
    keys: { "Of a blocked agent": { scopes: ["admin"], after: "converted" } },
    after: { status: "disabled" },
  },
  spaces: {
    name: `${TITLE} API keys`,
    object: ["spaces", "space", "s_1"],
    keys: { Import: { scopes: ["read"], after: "untouched" }, Export: { scopes: ["admin"], after: "untouched" } },
    after: { status: "waiting", name: NEUTRAL },
  },
  notebooks: {
    name: `${TITLE} API keys`,
    object: ["notebooks", "notebook", "n_1"],
    keys: { "Reader of notes": { scopes: ["read"], status: "revoked", after: "untouched" } },
    after: { status: "disabled", name: "Reader of notes" },
  },
  contacts: {
    name: `${TITLE} API key: Sync`,
    object: ["contacts", "contact_book", "c_1"],
    keys: { Sync: { scopes: ["write"], after: "untouched" } },
    after: { status: "waiting", name: "Sync" },
  },
  venue: {
    name: `${TITLE} API key: Door`,
    object: ["venue", "venue", "v_1"],
    status: "disabled",
    keys: { Door: { scopes: ["read"], after: "untouched" } },
    after: { status: "disabled", name: "Door" },
  },
  pulse: {
    name: `${TITLE} ingest API keys`,
    object: ["pulse", "source", "p_1"],
    client: true,
    after: { status: "waiting", name: NEUTRAL },
  },
  metrics: {
    name: `${TITLE} metrics`,
    object: ["gateway-ops", "metrics", "global"],
    client: true,
    keys: { Scraper: { scopes: ["metrics:read"], after: "untouched" } },
    after: { status: "waiting", name: "Scraper" },
  },
  removedApp: { name: `${TITLE} of an old app`, object: ["retired", "list", "r_1"], after: { status: "disabled", name: NEUTRAL } },
  inventory: { name: "Inventory", object: ["inventory", "cloud.app", "inventory"], after: { status: "active", managed: "inventory" } },
  inventoryKey: {
    name: "By hand with a key",
    object: ["inventory", "cloud.app", "inventory"],
    keys: { Workload: { scopes: ["identity:invoke"], after: "untouched" } },
    after: { status: "active" },
  },
  inventoryClient: {
    name: "By hand with a program",
    object: ["inventory", "cloud.app", "inventory"],
    client: true,
    after: { status: "active" },
  },
  inventoryUnused: { name: "By hand, unused", object: ["inventory", "cloud.app", "inventory"], after: { status: "disabled" } },
  orphanFirst: { name: "Deleted before the changeover", object: ["orphan", "cloud.app", "orphan"], after: { status: "deleted" } },
  orphanSecond: { name: "Orphan", object: ["orphan", "cloud.app", "orphan"], after: { status: "active", managed: "orphan" } },
  orphanThird: { name: "Orphan too", object: ["orphan", "cloud.app", "orphan"], after: { status: "disabled" } },
  codeReadable: {
    name: "code:grids.base:b_1",
    kind: "code",
    after: { status: "active", owner: "grids.base/b_1", managed: "core" },
  },
  codeKnown: {
    name: "code:grids.base:b_2",
    kind: "code",
    after: { status: "active", name: "code:grids.base:b_2", owner: "grids.base/b_2", managed: "core" },
  },
  codeLost: { name: "Code that nobody can name", kind: "code", after: { status: "disabled" } },
} satisfies Record<string, AccountBefore>;
type Name = keyof typeof accounts;
const names = Object.keys(accounts) as Name[];
const before = (name: Name): AccountBefore => accounts[name];
const account = (name: Name) => uuid("a", names.indexOf(name) + 1);

type Key = KeyBefore & { name: string; id: string; account: Name; token: string; hash: string };
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const keys: Key[] = names
  .flatMap((name) => Object.entries(before(name).keys ?? {}).map(([key, value]) => ({ ...value, name: key, account: name })))
  .map((key, index) => {
    const secret = digest(key.name);
    return {
      ...key,
      id: uuid("c", index + 1),
      token: `cld_${digest(secret).slice(0, 24)}_${secret}`,
      hash: `sha256:${digest(key.scopes?.includes("ai:inference") ? `ai:inference:${secret}` : secret)}`,
    };
  });
const key = (name: string) => keys.find((entry) => entry.name === name)!;
const storedScopes = ({ scopes = [], emptyElement }: Partial<KeyBefore>) => [...scopes, ...(emptyElement ? [null] : [])];
const GROUP = uuid("e", 1);
const DELETED = uuid("d", 1);
/** Accounts at objects that were deleted before Cloud kept the names of deleted accounts. */
const [GONE_TARGET, GONE_SENDER] = [uuid("d", 2), uuid("d", 3)];

/** Entries whose actor is a name without an id, with the name that the changeover leaves there. */
const ACTORS: [uid: string, provider: string | null, after: string][] = [
  [accounts.contacts.name, null, NEUTRAL],
  [`${TITLE} old space API keys`, null, NEUTRAL],
  [`${TITLE} old space API keys`, "service_account", NEUTRAL],
  [TITLE, "service_account", NEUTRAL],
  // What says nothing about an object stays.
  [accounts.backup.name, null, accounts.backup.name],
  [accounts.blockedAgent.name, "service_account", accounts.blockedAgent.name],
  ["Helper in spring", "service_account", "Helper in spring"],
  [`service-account:${uuid("d", 9)}`, "service_account", `service-account:${uuid("d", 9)}`],
  [uuid("d", 9), "service_account", uuid("d", 9)],
  ["code:grids.base:b_9", "service_account", "code:grids.base:b_9"],
  ["inventory", null, "inventory"],
  ["core-code-policy", "system", "core-code-policy"],
];
/** Who sent a mail, and the name that the log shows afterward. */
const SENDERS: [type: "service_account" | "user", id: string, name: string, after: string][] = [
  ["service_account", account("contacts"), accounts.contacts.name, "Sync"],
  ["service_account", account("spaces"), accounts.spaces.name, NEUTRAL],
  ["service_account", GONE_SENDER, `${TITLE} API keys of a deleted object`, NEUTRAL],
  ["service_account", DELETED, `${TITLE} of a deleted object`, NEUTRAL],
  ["service_account", account("helper"), "Helper in spring", "Helper in spring"],
  ["user", user("ada"), "Ada Example", "Ada Example"],
];

const list = (values: readonly (string | null)[]) => sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(values)}::text::jsonb))`;
const insertAccount = async (id: string, row: AccountBefore, place: number) => {
  const [app, type, object] = row.object ?? [null, null, null];
  await sql`INSERT INTO auth.service_accounts(id, name, kind, status, delegated_user_id, app_id, resource_type, resource_id, created_at)
    VALUES (${id}::uuid, ${row.name}, ${row.kind ?? (row.person ? "user_delegated" : "resource_bound")}, ${row.status ?? "active"},
      ${row.person ? user(row.person) : null}::uuid, ${app}, ${type}, ${object}, '2020-01-01Z'::timestamptz + ${place} * interval '1 day')`;
};
const insertKey = (entry: Pick<Key, "id" | "name" | "token" | "hash"> & Partial<KeyBefore>, accountId: string, place: number) =>
  sql`INSERT INTO auth.service_account_credentials(id, service_account_id, name, kind, status, scopes, created_at, last_used_at, expires_at,
      revoked_at, token_prefix, secret_hash)
    VALUES (${entry.id}::uuid, ${accountId}::uuid, ${entry.name}, 'api_token', ${entry.status ?? "active"}, ${list(storedScopes(entry))},
      '2020-06-01Z'::timestamptz + ${place} * interval '1 day', ${entry.used ?? null}::timestamptz, ${entry.expires ?? null}::timestamptz,
      ${entry.status ? PAST : null}::timestamptz, ${entry.token.split("_")[1]!}, ${entry.hash})`;

const fill = async () => {
  await sql`DELETE FROM auth.service_accounts`;
  for (const [name, n] of Object.entries(people))
    await sql`INSERT INTO auth.users(id, uid, provider, profile, display_name, mail, status)
      VALUES (${uuid("1", n)}::uuid, ${name}, 'local', 'user', ${`${name} Example`}, ${`${name}@example.test`}, ${name === "ben" ? "locked" : "active"})`;
  for (const name of names) {
    await insertAccount(account(name), before(name), names.indexOf(name));
    if (before(name).client)
      await sql`INSERT INTO oauth.clients(name, client_id, redirect_uris, service_account_id)
        VALUES (${name}, ${`client-${name}`}, '{}', ${account(name)}::uuid)`;
  }
  for (const [index, entry] of keys.entries()) await insertKey(entry, account(entry.account), index);
  await sql`INSERT INTO code.codes(id, owner_kind, owner_type, owner_id, service_account_id, title) VALUES
    ('c_readable', 'resource', 'grids.base', 'b_1', ${account("codeReadable")}::uuid, 'One'),
    ('c_known', 'resource', 'grids.base', 'b_2', ${account("codeKnown")}::uuid, 'Two')`;
  await sql`UPDATE auth.service_accounts SET name = 'A name that nobody can read' WHERE id = ${account("codeKnown")}::uuid`;

  // What points to an account and must stay there.
  await sql`INSERT INTO auth.groups(id, cn, name, provider) VALUES (${GROUP}::uuid, 'example-group', 'Example group', 'local')`;
  for (const name of ["ada", "fay", "backup", "spaces", "contacts"] as const)
    await sql`INSERT INTO auth.access(service_account_id, permission) VALUES (${account(name)}::uuid, 'write')`;
  // An account of the organization can manage something, and an app signs in with the key of an app.
  await sql`INSERT INTO auth.access(service_account_id, permission) VALUES (${account("helper")}::uuid, 'admin')`;
  await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, public_key, fingerprint)
    VALUES (${account("inventory")}::uuid, 'Example', 'app_key', ${"A".repeat(43)}, ${"a".repeat(32)})`;
  await sql`INSERT INTO auth.service_account_groups(service_account_id, group_id) VALUES (${account("backup")}::uuid, ${GROUP}::uuid)`;
  await sql`INSERT INTO auth.group_manager_service_accounts(service_account_id, group_id) VALUES (${account("backup")}::uuid, ${GROUP}::uuid)`;
  await sql`INSERT INTO auth.directory_shares(recipient_id, user_id) VALUES (${account("backup")}::uuid, ${user("ada")}::uuid)`;
  for (const [name, app] of [
    ["backup", "grids"],
    ["spaces", "spaces"],
  ] as const)
    await sql`INSERT INTO auth.mandates(subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy)
      VALUES ('service_account', ${account(name)}::uuid, ${app}, ${`${app}.workflow`}, ${name},
        ${JSON.stringify({ version: 1, apps: [app], operations: ["workflow.run"], actions: "deny" })}::text::jsonb)`;

  // Entries from before, one that names the account of an object and one that names it as the one who acted.
  await sql`INSERT INTO audit.events(action, outcome, target_type, target_id, target_label, actor_uid) VALUES
    ('service_account.create', 'allowed', 'service_account', ${account("spaces")}, ${accounts.spaces.name}, NULL),
    ('service_account.create', 'allowed', 'service_account', ${DELETED}, ${`${TITLE} of a deleted object`}, NULL),
    ('service_account.create', 'allowed', 'service_account', ${GONE_TARGET}, ${`${TITLE} API keys`}, NULL),
    ('service_account.create', 'allowed', 'service_account', ${account("helper")}, ${accounts.helper.name}, NULL)`;
  for (const [index, [uid, provider]] of ACTORS.entries())
    await sql`INSERT INTO audit.events(action, outcome, target_type, target_id, target_label, actor_uid, actor_provider)
      VALUES ('contacts.contact.update', 'allowed', 'contact', ${String(index)}, 'A contact', ${uid}, ${provider})`;
  // An application that sends mail names its caller: one entry for each mail, one for a batch, and the log of outgoing mail.
  const snapshots = SENDERS.map(([type, id, name]) => ({ type, id, name }));
  for (const [index, actor] of snapshots.entries()) {
    await sql`INSERT INTO audit.events(action, outcome, target_type, target_id, actor_user_id, actor_uid, actor_provider, metadata)
      VALUES ('outgoing_mail.send', 'allowed', 'outgoing_mail_message', ${uuid("f", index)}, ${actor.type === "user" ? actor.id : null}::uuid,
        ${actor.name}, ${actor.type}, ${JSON.stringify({ appId: "inventory", recipientCount: 1, actor })}::text::jsonb)`;
    await sql`INSERT INTO outgoing_mail.messages(id, app_id, profile_key, lane, to_addresses, recipient_count, subject, text_body,
        message_id_header, attachments, status, deadline_at, actor_type, actor_id, actor_name)
      VALUES (${uuid("f", index)}::uuid, 'inventory', 'default', 'immediate', ARRAY['someone@example.test'], 1, 'Order', 'Text',
        ${`<${index}@example.test>`}, '[]', 'sent', now(), ${actor.type}, ${actor.id}, ${actor.name})`;
  }
  await sql`INSERT INTO audit.events(action, outcome, target_type, actor_uid, actor_provider, metadata)
    VALUES ('outgoing_mail.send', 'allowed', 'outgoing_mail_batch', ${snapshots[0]!.name}, 'service_account',
      ${JSON.stringify({ appId: "inventory", count: 60, actors: [...snapshots, "[10 more]"] })}::text::jsonb),
      ('outgoing_mail.send', 'allowed', 'outgoing_mail_batch', 'inventory', NULL, ${JSON.stringify({ appId: "inventory", actors: [] })}::text::jsonb)`;
};

/** The schema of this version, up to the moment at which the accounts are converted. */
const prepare = async () => {
  await migrateAuth();
  // The state that a version between the release and this one could leave.
  await sql`DELETE FROM auth.service_accounts WHERE id = ${account("orphanFirst")}::uuid`;
  await sql`INSERT INTO auth.deleted_service_accounts(id, name, kind, access)
    VALUES (${DELETED}::uuid, ${`${TITLE} of a deleted object`}, 'resource_bound', 'own')`;
};

const REFERENCES = [
  "auth.access",
  "auth.service_account_groups",
  "auth.group_manager_service_accounts",
  "auth.directory_shares",
  "auth.mandates",
  "oauth.clients",
];
const TABLES = [
  ...REFERENCES,
  "auth.service_accounts",
  "auth.service_account_credentials",
  "auth.deleted_service_accounts",
  "auth.service_account_changeover",
  "auth.changeover_disabled_accounts",
  "audit.events",
  "outgoing_mail.messages",
  "code.codes",
  "events.outbox",
];
/** Every row with the transaction that wrote it, and whether the triggers are on. */
const snapshot = async (tables: readonly string[] = TABLES) => {
  const rows: Record<string, unknown> = {};
  for (const table of tables)
    rows[table] = (await sql.unsafe(`SELECT xmin::text AS written, to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`)).map(
      (row: object) => ({ ...row }),
    );
  rows.triggers = (
    await sql`SELECT tgrelid::regclass::text AS "table", tgname, tgenabled::text AS enabled FROM pg_trigger
      WHERE tgrelid IN ('auth.service_accounts'::regclass, 'auth.service_account_credentials'::regclass) AND NOT tgisinternal ORDER BY 1, 2`
  ).map((row: object) => ({ ...row }));
  return rows;
};

const count = async (url: string) => {
  const child = Bun.spawn([process.execPath, "--no-env-file", script], {
    env: { PATH: process.env.PATH ?? "", DATABASE_URL: url },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (stderr) throw new Error(stderr);
  return stdout;
};
/** The first number after a label of the output. */
const numberOf = (output: string, label: string) => Number(output.split(label)[1]?.match(/\d+/)?.[0]);

databaseSuite()("the changeover to one account for each API key", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let forecast: string;
  let unconverted: Awaited<ReturnType<typeof snapshot>>;
  useTestAppRegistry(["core", "grids", "spaces", "inventory", "orphan"]);

  type AccountRow = {
    id: string;
    name: string;
    status: string;
    awaits_app: boolean;
    person: string | null;
    owner: string | null;
    managed: string | null;
    access: string;
  };
  const accountRow = async (id: string) =>
    (
      await sql<AccountRow[]>`SELECT id, name, status, awaits_app, owned_by_user_id AS person, owned_by_type || '/' || owned_by_id AS owner,
        managed_by_app AS managed, account_access AS access FROM auth.service_accounts WHERE id = ${id}::uuid`
    )[0];
  const keyRow = async (id: string) =>
    (
      await sql<
        { service_account_id: string; name: string; status: string; scopes: string[] | null; secret_hash: string; token_prefix: string }[]
      >`
        SELECT service_account_id, name, status, scopes, secret_hash, token_prefix FROM auth.service_account_credentials WHERE id = ${id}::uuid`
    )[0];
  const entriesOf = async (action: string) =>
    (
      await sql<{ target_id: string }[]>`SELECT target_id FROM audit.events
        WHERE action = ${action} AND metadata->>'changeover' = 'true' ORDER BY target_id`
    ).map((row) => row.target_id);

  beforeAll(async () => {
    database = await useMigratedDatabase("service_account_changeover");
    await toReleaseSchema();
    await fill();
    forecast = await count(database.url);
    await prepare();
    unconverted = await snapshot();
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });

  test("an error in any step leaves every table as it was", async () => {
    for (const [index, step] of CHANGEOVER_STEPS.entries()) {
      const breaking = CHANGEOVER_STEPS.with(index, {
        ...step,
        run: async (tx: SQL) => {
          await step.run(tx);
          throw new Error(`stopped after: ${step.name}`);
        },
      });
      await expect(migrate(sql, breaking)).rejects.toThrow(`stopped after: ${step.name}`);
      expect(await snapshot(), step.name).toEqual(unconverted);
    }
  }, 60_000);

  test("every account and every key gets what #6929 says", async () => {
    const references = await snapshot(REFERENCES);
    await migrate();
    // No row that points to an account was written.
    expect(await snapshot(REFERENCES)).toEqual({ ...references, triggers: unconverted.triggers });

    for (const name of names) {
      const { after, person, object, name: old } = before(name);
      const row = await accountRow(account(name));
      if (after.status === "deleted") {
        expect(row).toBeUndefined();
        continue;
      }
      expect(row, name).toMatchObject({
        name: after.name ?? old,
        status: after.status,
        awaits_app: object !== undefined && object[1] !== "cloud.app",
        person: person ? user(person) : null,
        managed: after.managed ?? null,
        access: person ? "owner" : "own",
      });
      if (after.owner) expect(row!.owner).toBe(after.owner);
    }
    const split: string[] = [];
    for (const entry of keys) {
      const row = (await keyRow(entry.id))!;
      const stays = entry.after === "ended" || entry.after === "untouched";
      expect(row, entry.name).toMatchObject({
        name: entry.name,
        status: entry.after === "ended" ? "revoked" : (entry.status ?? "active"),
        scopes: stays ? storedScopes(entry) : null,
        secret_hash: entry.hash,
      });
      if (entry.after !== "own account") {
        expect(row.service_account_id, entry.name).toBe(account(entry.account));
        continue;
      }
      split.push(row.service_account_id);
      expect(row.service_account_id).not.toBe(account(entry.account));
      expect(await accountRow(row.service_account_id)).toMatchObject({
        name: entry.name,
        status: before(entry.account).status ?? "active",
        person: user(before(entry.account).person!),
        access: "owner",
        managed: null,
      });
    }
    expect(new Set(split).size).toBe(keys.filter((entry) => entry.after === "own account").length);

    // One entry in the audit log for each ended key, each split and each disabled account, and no secret in them.
    expect(await entriesOf("service_account_credential.revoke")).toEqual(
      keys
        .filter((entry) => entry.after === "ended")
        .map((entry) => entry.id)
        .sort(),
    );
    expect(await entriesOf("service_account.create")).toEqual(split.sort());
    const disabled = names.filter((name) => before(name).after.status === "disabled" && before(name).status !== "disabled");
    expect(await entriesOf("service_account.disable")).toEqual(disabled.map(account).sort());
    const written = await sql<
      { entry: string }[]
    >`SELECT to_jsonb(e)::text AS entry FROM audit.events e WHERE metadata->>'changeover' = 'true'`;
    for (const { entry } of written) {
      expect(entry).toContain("Changeover to one account for each API key");
      for (const { hash, token } of keys)
        for (const secret of [hash, token.split("_")[1]!, token.split("_")[2]!]) expect(entry).not.toContain(secret);
    }
  });

  test("after the changeover, every key, grant and mandate follows the rules for its account", async () => {
    expect(await brokenRules()).toEqual([]);
  });

  test("the forecast of the command equals the result", async () => {
    const ended = keys.filter((entry) => entry.after === "ended");
    const section = forecast.split("3. KEYS THAT END")[1]!.split("Not in this number")[0]!;
    const listed = [...section.matchAll(/^ {2}"(.+)"$/gm)].map((match) => match[1]!);
    expect(listed.sort()).toEqual(ended.map((entry) => entry.name).sort());
    expect(numberOf(forecast, "KEYS THAT END WITH THE CHANGEOVER:")).toBe(ended.length);
    // `orphanFirst` was deleted after the command ran, and its place went to the next account of the app.
    const disabled = await sql`SELECT service_account_id FROM auth.changeover_disabled_accounts`;
    expect(numberOf(forecast, "ACCOUNTS THAT THE CHANGEOVER DISABLES:")).toBe(disabled.length + 1);

    const output = await count(database.url);
    expect(output).toContain("  It ran at 2");
    expect(output).not.toContain(TITLE);
    expect(output).not.toContain("KEYS THAT END");
    const waiting = output.split("Accounts that wait for their app, by app\n")[1]!.split("\n\n")[0]!;
    expect([...waiting.matchAll(/^ {2}(\S+) +(\d+)$/gm)].map(([, app, n]) => [app, Number(n)])).toEqual([
      ["contacts", 1],
      ["gateway-ops", 1],
      ["pulse", 1],
      ["spaces", 1],
    ]);
    expect(numberOf(output, "Accounts that it disabled and that nobody has enabled since:")).toBe(disabled.length);
    for (const { service_account_id: id } of disabled) expect(output).toContain(id);
    for (const owner of [
      'of "eli Example", user name "eli"',
      "at notebooks / notebook n_1",
      "at retired / list r_1",
      "of the app inventory",
    ])
      expect(output).toContain(owner);
    // The same keys are valid as before, without those that ended and those that wait.
    expect(numberOf(output, "Full access (no scopes)")).toBe(numberOf(forecast, "Full access (no scopes)"));
  });

  test("no name and no entry shows the title of an object", async () => {
    for (const table of ["auth.service_accounts", "auth.deleted_service_accounts", "audit.events", "outgoing_mail.messages"])
      expect(await sql.unsafe(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE to_jsonb(t)::text LIKE '%${TITLE}%'`), table).toHaveLength(
        0,
      );
    const [deleted] = await sql<{ name: string }[]>`SELECT name FROM auth.deleted_service_accounts WHERE id = ${DELETED}::uuid`;
    expect(deleted?.name).toBe(NEUTRAL);
    expect((await audit.list({ filter: { search: TITLE } })).items).toEqual([]);
    expect((await audit.browse({ filter: { search: TITLE }, perPage: 50, at: { page: 1 } })).items).toEqual([]);
    const renamed = await audit.list({ filter: { search: NEUTRAL, action: "service_account.create" } });
    expect(renamed.items.some((entry) => entry.target.id === account("spaces"))).toBe(true);
  });

  test("a history keeps who acted, without the title of an object", async () => {
    const actors = await sql<
      { actor_uid: string }[]
    >`SELECT actor_uid FROM audit.events WHERE action = 'contacts.contact.update' ORDER BY target_id::int`;
    expect(actors.map((row) => row.actor_uid)).toEqual(ACTORS.map(([, , after]) => after));

    const senders = SENDERS.map(([type, id, , name]) => ({ type, id, name }));
    const mails = await sql<
      { actor_uid: string; metadata: unknown }[]
    >`SELECT actor_uid, metadata FROM audit.events WHERE target_type = 'outgoing_mail_message' ORDER BY target_id`;
    expect(mails.map((row) => row.metadata)).toEqual(senders.map((actor) => ({ appId: "inventory", recipientCount: 1, actor })));
    expect(mails.map((row) => row.actor_uid)).toEqual(["Sync", NEUTRAL, NEUTRAL, NEUTRAL, "Helper in spring", "Ada Example"]);
    const batches = await sql<
      { actor_uid: string; metadata: unknown }[]
    >`SELECT actor_uid, metadata FROM audit.events WHERE target_type = 'outgoing_mail_batch' ORDER BY id`;
    expect(batches.map((row) => ({ ...row }))).toEqual([
      { actor_uid: "Sync", metadata: { appId: "inventory", count: 60, actors: [...senders, "[10 more]"] } },
      { actor_uid: "inventory", metadata: { appId: "inventory", actors: [] } },
    ]);
    const log = await outgoingMailMessages.list({});
    expect(log.items.map((mail) => [mail.id, mail.actor?.name]).sort()).toEqual(senders.map(({ name }, index) => [uuid("f", index), name]));
  });

  test("a key that stays signs in as the same person or account with every right, and no other key does", async () => {
    for (const entry of keys) {
      const signedIn = await serviceAccountCredentials.authenticateApiToken(entry.token);
      const { person, status, object } = before(entry.account);
      const opens =
        entry.after !== "ended" &&
        !entry.status &&
        !entry.expires &&
        status !== "disabled" &&
        person !== "ben" &&
        (object === undefined || object[1] === "cloud.app");
      if (!opens) {
        expect(signedIn, entry.name).toBeNull();
        continue;
      }
      expect(signedIn?.delegatedUser?.id ?? null, entry.name).toBe(person ? user(person) : null);
      expect(signedIn?.delegatedUser?.roles, entry.name).toEqual(person ? ["user", "local", "local/user"] : undefined);
      const row = (await keyRow(entry.id))!;
      expect(signedIn?.serviceAccount.id).toBe(row.service_account_id);
      expect(signedIn?.credential.scopes, entry.name).toEqual(entry.after === "untouched" ? (entry.scopes ?? []) : null);
    }
  });

  test("a key only for AI models never opens the models again, also when its account is enabled and the key called valid", async () => {
    const routes = createAiOpenAiRoutes({
      limit: async (_c, next) => next(),
      settings: { get: async <T>() => true as T },
      listModels: async () => [],
      assignments: async () => [],
    });
    const opens = async (token: string) => (await routes.request("/models", { headers: { authorization: `Bearer ${token}` } })).status;
    // Those that stayed open the models of their person or their account.
    for (const name of ["Laptop", "Server", "Everything"]) expect(await opens(key(name).token), name).toBe(200);
    const former = keys.filter(({ scopes }) => scopes?.includes("ai:inference"));
    expect(former.length).toBeGreaterThan(3);
    for (const { id, name, token } of former) {
      const { service_account_id, status } = (await keyRow(id))!;
      expect(status, name).toBe("revoked");
      expect(await opens(token), name).toBe(401);
      expect((await accountRow(service_account_id))?.status, name).toBe("active");
      const [stored] = await sql<{ revoked_at: Date }[]>`SELECT revoked_at FROM auth.service_account_credentials WHERE id = ${id}::uuid`;
      await sql`UPDATE auth.service_account_credentials SET status = 'active', revoked_at = NULL WHERE id = ${id}::uuid`;
      expect(await opens(token), name).toBe(401);
      await sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = ${stored!.revoked_at} WHERE id = ${id}::uuid`;
    }
  });

  test("a waiting account is refused at every way to sign in, and only its app ends the wait", async () => {
    const signIns = async (name: Name) => {
      const id = account(name);
      const [mandate] = await sql<{ id: string }[]>`SELECT id FROM auth.mandates WHERE subject_service_account_id = ${id}::uuid`;
      const principal = {
        sub: id,
        principal_type: "service_account" as const,
        access_subject_type: "service_account" as const,
        access_subject_id: id,
        act: { sub: "app:core" as const },
        jti: crypto.randomUUID(),
        exp: Math.floor(Date.now() / 1_000) + 60,
      };
      const app = before(name).object?.[0] ?? "grids";
      const issued = await mandates.validateIssueAuthority({
        mandateId: mandate!.id,
        ownerAppId: app,
        targetAppId: app,
        operation: "workflow.run",
      });
      return {
        key: (await serviceAccountCredentials.authenticateApiToken(keys.find((entry) => entry.account === name)!.token)) !== null,
        oauth: (await oauthTokens.resolveOAuthTokenActor({ client_id: "client-metrics", service_account_id: id })) !== null,
        passedOn: (await resolveInvocationAuthority({ ...principal, credential_kind: "api_key", scopes: ["read"] })) !== null,
        mandate: issued.ok,
      };
    };
    const refused = { key: false, oauth: false, passedOn: false, mandate: false };
    expect(await signIns("backup")).toEqual({ key: true, oauth: true, passedOn: true, mandate: true });
    expect(await signIns("spaces")).toEqual(refused);

    const id = account("spaces");
    expect(await serviceAccounts.setStatus({ id, status: "active" })).toMatchObject({
      ok: false,
      error: { code: "SERVICE_ACCOUNT_WAITING", status: 409 },
    });
    expect(await signIns("spaces")).toEqual(refused);
    // A block of an administrator is something else: when it ends, the account waits again.
    expect(await serviceAccounts.setStatus({ id, status: "disabled" })).toEqual({ ok: true, data: "disabled" });
    expect(await serviceAccounts.setStatus({ id, status: "active" })).toEqual({ ok: true, data: "waiting" });
    // The database holds the state also against a writer that does not know it.
    await expect(sql`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${id}::uuid`.execute()).rejects.toMatchObject({
      errno: "23514",
    });

    for (const name of ["eli", "notebooks", "inventoryUnused", "codeLost"] as const) {
      const enabled = await serviceAccounts.setStatus({ id: account(name), status: "active" });
      expect(enabled, name).toEqual({ ok: true, data: name === "notebooks" ? "waiting" : "active" });
    }
    const listed = await count(database.url);
    for (const name of ["eli", "notebooks", "inventoryUnused", "codeLost"] as const) expect(listed).not.toContain(`\n  ${account(name)}\n`);
  });

  test("an app that has not moved yet gets a new account at its object, and nobody gets around a block", async () => {
    const at = (name: Name) => {
      const [appId, resourceType, resourceId] = before(name).object!;
      return { appId, resourceType, resourceId };
    };
    for (const name of ["spaces", "removedApp"] as const) {
      expect(await serviceAccounts.getByResource(at(name)), name).toBeNull();
      const created = await serviceAccounts.getOrCreateResourceBound({ ...at(name), name: "The old way" });
      expect(created).toMatchObject({ ok: true, data: { status: "active" } });
      if (!created.ok) continue;
      expect(created.data.id).not.toBe(account(name));
      const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: created.data.id, name: "New", scopes: ["read"] });
      if (!token.ok) throw new Error(token.error.message);
      expect(await serviceAccountCredentials.authenticateApiToken(token.data.token)).not.toBeNull();
    }
    expect(await serviceAccounts.getByResource(at("venue"))).toMatchObject({ id: account("venue"), status: "disabled" });
    expect(await serviceAccounts.getByResource(at("orphanSecond"))).toMatchObject({ id: account("orphanSecond") });
  });

  test("a key of the organization with admin alone gets only the search in the shared directory", async () => {
    const search = async (scopes: string[] | null) => {
      const signedIn = await serviceAccountCredentials.authenticateApiToken(key("Only admin").token);
      if (!signedIn) throw new Error("The key does not sign in");
      const { serviceAccount } = signedIn;
      return directoryShares.search({
        actor: {
          kind: "service_account",
          serviceAccount,
          delegatedUser: null,
          credentialId: signedIn.credential.id,
          scopes: scopes ?? [],
          ...(scopes === null ? { unscoped: true as const } : {}),
        },
        query: { page: 1, perPage: 10 },
      });
    };
    expect(await search(["admin"])).toMatchObject({ ok: false });
    const found = await search(null);
    if (!found.ok) throw new Error(found.error.message);
    // Only what an administrator shared with exactly this account.
    expect(JSON.stringify(found.data)).toContain(user("ada"));
    for (const other of ["cleo", "dora"] as const) expect(JSON.stringify(found.data)).not.toContain(user(other));

    const signedIn = (await serviceAccountCredentials.authenticateApiToken(key("Only admin").token))!;
    const levels = (scopes: string[] | null) =>
      (["read", "write", "admin"] as const).map((level) =>
        hasCredentialScope(
          {
            actor: {
              kind: "service_account",
              serviceAccount: signedIn.serviceAccount,
              delegatedUser: null,
              scopes: scopes ?? [],
              ...(scopes === null ? { unscoped: true as const } : {}),
            },
            accessSubject: { type: "service_account", serviceAccountId: signedIn.serviceAccount.id },
            credentialKind: "api_key",
            scopes: scopes ?? [],
          },
          "mail",
          level,
        ),
      );
    for (const scopes of [["admin"], FULL, null]) expect(levels(scopes)).toEqual([true, true, true]);
    expect(levels([])).toEqual([false, false, false]);
  });

  test("a second start writes no row, also after a key was created the old way", async () => {
    const id = uuid("a", 900);
    await insertAccount(id, { name: "New API keys", object: ["spaces", "space", "s_2"], after: { status: "active" } }, 900);
    await insertKey(
      { id: uuid("c", 900), name: "The old way", scopes: ["read"], token: `cld_${"9".repeat(24)}_x`, hash: "sha256:x" },
      id,
      900,
    );
    const converted = await snapshot();
    await migrate();
    expect(await snapshot()).toEqual(converted);
    expect(await accountRow(id)).toMatchObject({ status: "active", awaits_app: false, name: "New API keys" });
  });

  test("an account of a person with rights of its own keeps everything", async () => {
    // Apart from what the first conversion recorded, the database is the one of the tests above.
    await sql`DELETE FROM auth.service_account_changeover`;
    await sql`DELETE FROM auth.changeover_disabled_accounts`;
    const [ending, disabled] = ["3. KEYS THAT END WITH THE CHANGEOVER:", "6. ACCOUNTS THAT THE CHANGEOVER DISABLES:"];
    const without = await count(database.url);

    const own = async (name: string) => {
      const created = await serviceAccounts.createOwnOfPerson({ name, userId: user("ada"), createdBy: user("ada") });
      if (!created.ok) throw new Error(created.error.message);
      return created.data.id;
    };
    const [account, unused, gone] = [await own("Backup at night"), await own("Without a key"), await own("Gone script")];
    await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
      VALUES (${account}::uuid, 'Own', 'api_token', ${"0".repeat(24)}, 'sha256:x', NULL)`;
    const [basis] = await sql<{ id: string }[]>`
      INSERT INTO auth.access(user_id, permission) VALUES (${user("ada")}::uuid, 'admin') RETURNING id`;
    const granted = await createAccess({
      principal: { type: "service_account", serviceAccountId: account },
      permission: "write",
      resourceAccess: { own: [basis!.id], inherited: null },
      requestedBy: { type: "user", userId: user("ada") },
    });
    if (!granted.ok) throw new Error(granted.error.message);
    // An entry that names each of them, and the name that is kept of a deleted one.
    for (const [id, name] of [
      [account, "Backup at night"],
      [gone, "Gone script"],
    ] as const)
      await sql`INSERT INTO audit.events(action, outcome, target_type, target_id, target_label)
        VALUES ('test.own-account', 'allowed', 'service_account', ${id}, ${name})`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${gone}::uuid`;

    const rows = async () => ({
      accounts: await sql`SELECT xmin::text AS written, to_jsonb(t) AS row FROM auth.service_accounts t
        WHERE owned_by_user_id IS NOT NULL AND account_access = 'own' ORDER BY id`.values(),
      keys: await sql`SELECT xmin::text, to_jsonb(t) FROM auth.service_account_credentials t
        WHERE service_account_id = ${account}::uuid ORDER BY id`.values(),
      access: await sql`SELECT xmin::text, to_jsonb(t) FROM auth.access t WHERE id = ${granted.data.id}::uuid`.values(),
      deleted: await sql`SELECT xmin::text, to_jsonb(t) FROM auth.deleted_service_accounts t WHERE id = ${gone}::uuid`.values(),
      entries: await sql`SELECT xmin::text, to_jsonb(t) FROM audit.events t WHERE action = 'test.own-account' ORDER BY id`.values(),
    });
    const before = await rows();
    expect(Object.values(before).map((found) => found.length)).toEqual([2, 1, 1, 1, 2]);
    const forecast = await count(database.url);
    for (const label of [ending, disabled]) expect(numberOf(forecast, label), label).toBe(numberOf(without, label));
    expect(numberOf(forecast, "\n  Of a person, with rights of its own")).toBe(2);

    await migrate();
    expect(await rows()).toEqual(before);
    expect(await brokenRules()).toEqual([]);
    expect(
      await sql`SELECT 1 FROM auth.changeover_disabled_accounts WHERE service_account_id IN (${account}::uuid, ${unused}::uuid)`,
    ).toHaveLength(0);
    expect(numberOf(await count(database.url), "\n  Of a person, with rights of its own")).toBe(2);
  });

  test("two starts at the same time convert once, and an empty installation is recorded, too", async () => {
    const reset = async () => {
      await sql`DELETE FROM auth.service_account_changeover`;
      await sql`DELETE FROM auth.changeover_disabled_accounts`;
      await sql`DELETE FROM auth.service_accounts WHERE kind IS DISTINCT FROM 'code'`;
      await sql`DELETE FROM audit.events`;
    };
    await reset();
    await insertAccount(uuid("a", 901), { name: "Personal", person: "ada", after: { status: "active" } }, 901);
    for (const n of [901, 902])
      await insertKey({ id: uuid("c", n), name: `Key ${n}`, token: `cld_${String(n).repeat(8)}_x`, hash: "sha256:x" }, uuid("a", 901), n);
    // A key from after #6932 has an account of its own and no scopes. The conversion leaves both alone.
    const [newAccount, newKey] = [uuid("a", 903), uuid("c", 903)];
    await insertAccount(newAccount, { name: "Already new", person: "ada", after: { status: "active" } }, 903);
    await insertKey({ id: newKey, name: "Already new", token: `cld_${"8".repeat(24)}_x`, hash: "sha256:x" }, newAccount, 903);
    await sql`UPDATE auth.service_account_credentials SET scopes = NULL WHERE id = ${newKey}::uuid`;
    const newRows = async () =>
      (
        await sql`SELECT a.xmin::text AS account, c.xmin::text AS key FROM auth.service_accounts a
          JOIN auth.service_account_credentials c ON c.service_account_id = a.id WHERE a.id = ${newAccount}::uuid`
      ).map((row: object) => ({ ...row }));
    const untouched = await newRows();
    expect(untouched).toHaveLength(1);
    await Promise.all([migrate(), migrate(), migrate()]);
    expect(await newRows()).toEqual(untouched);
    expect(await entriesOf("service_account.create")).toHaveLength(1);
    expect(await sql`SELECT id FROM auth.service_accounts WHERE owned_by_user_id = ${user("ada")}::uuid`).toHaveLength(3);

    await reset();
    await sql`DELETE FROM code.codes`;
    await sql`DELETE FROM auth.service_accounts`;
    await migrate();
    expect(await sql`SELECT converted_at FROM auth.service_account_changeover`).toHaveLength(1);
    expect(await sql`SELECT action FROM audit.events`).toHaveLength(0);
  });
});
