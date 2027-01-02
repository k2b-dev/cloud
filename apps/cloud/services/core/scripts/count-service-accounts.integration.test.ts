import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { credentialScopeCeiling } from "@k2b/cloud/server/credential-scope";
import { directoryShares } from "@k2b/cloud/services/accounts/directory-shares";
import { createDisposableDatabase, databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { readOnly } from "./count-service-accounts";

const script = new URL("./count-service-accounts.ts", import.meta.url).pathname;
// Validity depends on the clock of the database, so every date is far away from any day on which this test runs.
const PAST = "2001-02-03T04:05:00Z";
const FUTURE = "2999-01-01T00:00:00Z";

const id = (group: string, number: number) => `${group.repeat(8)}-0000-4000-8000-${String(number).padStart(12, "0")}`;
const user = (number: number) => id("1", number);
const account = (number: number) => id("a", number);
const key = (number: number) => id("c", number);

type AccountFixture = {
  kind: string;
  name?: string;
  status?: string;
  user?: number;
  object?: [app: string, type: string, id: string | null];
};
type KeyFixture = {
  name?: string;
  kind?: string;
  status?: string;
  /** `null`: a new key, which has no scopes and counts like the full key from before. */
  scopes?: string[] | null;
  used?: string;
  expires?: string;
};

/** Whatever the output must never contain. */
const secrets: string[] = [];
let accounts = 0;
let keys = 0;

const addPerson = async (number: number, uid: string, name: string, more: { status?: string; expires?: string } = {}) => {
  const mail = `${uid}-private@example.test`;
  secrets.push(mail);
  await sql`INSERT INTO auth.users(id, uid, provider, profile, source, display_name, mail, status, account_expires)
    VALUES (${user(number)}::uuid, ${uid}, 'local', 'user', 'core', ${name}, ${mail}, ${more.status ?? "active"}, ${more.expires ?? null}::timestamptz)`;
};

/** Accounts and keys get their number, id and creation time from their place in the fixture. */
const addAccount = async (fixture: AccountFixture, ...own: KeyFixture[]) => {
  accounts += 1;
  const [app, type, object] = fixture.object ?? [null, null, null];
  await sql`INSERT INTO auth.service_accounts(id, name, kind, status, delegated_user_id, app_id, resource_type, resource_id, created_at)
    VALUES (${account(accounts)}::uuid, ${fixture.name ?? `Account ${accounts}`}, ${fixture.kind}, ${fixture.status ?? "active"},
      ${fixture.user ? user(fixture.user) : null}::uuid, ${app}, ${type}, ${object},
      '2020-01-01T10:00:00Z'::timestamptz + ${accounts} * interval '1 day')`;
  for (const entry of own) {
    keys += 1;
    const kind = entry.kind ?? "api_token";
    const publicKey = kind === "app_key" ? `public${keys}`.padEnd(43, "P") : null;
    const fingerprint = kind === "app_key" ? `f1f1${keys}`.padEnd(32, "f") : null;
    const prefix = kind === "app_key" ? null : `prefix${keys}`.padEnd(24, "b");
    const hash = kind === "app_key" ? null : `sha256:${`5ec${keys}`.padEnd(64, "d")}`;
    secrets.push(...[publicKey, fingerprint, prefix, hash].filter((value) => value !== null));
    const status = entry.status ?? "active";
    await sql`INSERT INTO auth.service_account_credentials(id, service_account_id, name, kind, status, scopes, created_at, last_used_at,
        expires_at, revoked_at, token_prefix, secret_hash, public_key, fingerprint)
      VALUES (${key(keys)}::uuid, ${account(accounts)}::uuid, ${entry.name ?? `Key ${keys}`}, ${kind}, ${status},
        CASE WHEN ${entry.scopes !== null} THEN ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(entry.scopes ?? [])}::text::jsonb)) END,
        '2020-06-01T10:00:00Z'::timestamptz + ${keys} * interval '1 day', ${entry.used ?? null}::timestamptz, ${entry.expires ?? null}::timestamptz,
        ${status === "revoked" ? PAST : null}::timestamptz, ${prefix}, ${hash}, ${publicKey}, ${fingerprint})`;
  }
  return { account: account(accounts), lastKey: key(keys), previousKey: key(keys - 1) };
};

const addClient = async (name: string, serviceAccount: string) => {
  secrets.push(`client-secret-${name}`);
  await sql`INSERT INTO oauth.clients(name, redirect_uris, service_account_id, client_secret_hash)
    VALUES (${name}, '{}', ${serviceAccount}::uuid, ${`client-secret-${name}`})`;
};

/** Every row with the transaction that wrote it, so that a write without a visible change shows as well. */
const checksum = async () => {
  const sums: Record<string, string> = {};
  for (const table of [
    "auth.users",
    "auth.service_accounts",
    "auth.service_account_credentials",
    "auth.app_workload_instances",
    "auth.directory_shares",
    "oauth.clients",
  ]) {
    const [row] = await sql.unsafe(
      `SELECT count(*) || ':' || md5(string_agg(t.xmin::text || t::text, '|' ORDER BY t::text)) AS sum FROM ${table} t`,
    );
    sums[table] = row.sum;
  }
  return sums;
};

const FULL = ["read", "write", "admin"];
const hostileName = '\u001b[31mRed"\r\nSecond line\u202e\u0007 \u009b2J\\';

const expected = String.raw`SERVICE ACCOUNTS AND API KEYS OF THIS CLOUD

This output contains names of people. Only administrators may see it. Nothing was changed.
All times are UTC. Names stand in quotes, and unusual characters in them are written as \u{...}.
The groups add up: each of the 29 service accounts and 42 keys is in exactly one group.

1. PEOPLE AND SERVICE ACCOUNTS

                                                                all   active   disabled   with a valid key   without one
  People                                                          6        3          3                  2             4
  Personal (user_delegated)                                       5        4          1                  2             3
  At an object (resource_bound): "spaces\u{a}9. FAKE" / space     1        1          0                  0             1
  At an object (resource_bound): gateway-ops / metrics            2        2          0                  2             0
  At an object (resource_bound): grids / base                     1        1          0                  1             0
  At an object (resource_bound): notebooks / notebook             1        0          1                  0             1
  At an object (resource_bound): spaces / space                   2        2          0                  1             1
  Of an app (resource_bound at cloud.app)                         6        5          1                  4             2
  Of the organization (standalone)                                3        3          0                  3             0
  Of the organization (agent)                                     2        1          1                  1             1
  Of Code (code)                                                  3        2          1                  1             2
  Unknown                                                         3        2          1                  2             1
  All service accounts                                           29       23          6                 17            12
    of these, unknown with the kind resource_bound: 1
    of these, unknown with the kind robot: 1
    of these, unknown with the kind standalone: 1

  A person counts as disabled when locked, removed, or expired.
  A key is valid when it is active, has not expired, and its account is active.

2. KEYS

  Keys of people
                                  all   valid
  Full access (no scopes)           4       1
  Only AI models (ai:inference)     3       2
  Any other scopes                  1       1

  Keys of the organization (standalone and agent)
                                          all   valid
  Full access (read, write, and admin)      2       2
  Only AI models (ai:inference)             1       1
  admin without read and without write      3       1
  admin with only one of read and write     2       2
  Any other scopes                          3       2

  Counted above: keys of the organization with admin but without read
                                                       all   valid
  All of them                                            4       2
  At an account with entries in the shared directory     2       1

  Keys of the organization with admin go on after the changeover and count as full access.
  Today they can already do what a full key can do, because Cloud counts only the highest
  level of a key. There is one exception: the search in the shared directory refuses a key
  without read. It opens with the changeover, so only the keys in the last line above can do
  more than today. Apps that are not part of Cloud were not checked.

  Keys at objects, by app, type, and highest level
                                                           all   valid
  gateway-ops / metrics, no level (scopes: metrics:read)     1       1
  gateway-ops / metrics, read                                1       1
  grids / base, admin                                        1       1
  notebooks / notebook, admin                                2       0
  spaces / space, admin                                      1       0
  spaces / space, read                                       1       1
  spaces / space, write                                      1       1

  Accounts at objects that two or more valid keys share: 1
    of these, at spaces / space: 1

  Keys of apps (cloud.app)
                                                           all   valid
  Public app keys (app_key)                                  2       1
  Runtime keys of running apps                               2       2
  Issued by hand with a workload scope (identity:invoke)     2       1
  Anything else                                              3       2
    of these, at an account whose resource_id is not its app_id: 1
    of these, with the scopes identity:invoke, read: 1
    of these, with the scopes read: 1

  Total
             all   valid
  All keys    42      28
  Unknown      6       5
    of these, unknown with the kind api_token at an account of the kind code: 1
    of these, unknown with the kind api_token at an account of the kind resource_bound: 1
    of these, unknown with the kind api_token at an account of the kind robot: 1
    of these, unknown with the kind api_token at an account of the kind standalone: 1
    of these, unknown with the kind app_key at an account of the kind standalone: 1
    of these, unknown with the kind ssh_key at an account of the kind standalone: 1

3. KEYS THAT END WITH THE CHANGEOVER: 7

  Valid keys of people, of the organization, and of the metrics, the last used first.
  Keys of objects that are gone or in the trash end later. The update notes have a query for them.

  "Old dashboard"
    of the metrics, account "Metrics"
    created 2020-07-13 10:00, last used 2026-05-07 08:00, expires never
    ends because it cannot read the metrics, its scopes: read

  "Writer"
    of the organization, account "Helper"
    created 2020-07-02 10:00, last used 2026-05-06 08:00, expires never
    ends because it has only these scopes: write

  "\u{1b}[31mRed\"\u{d}\u{a}Second line\u{202e}\u{7} \u{9b}2J\\"
    of "\u{1b}[31mRed\"\u{d}\u{a}Second line\u{202e}\u{7} \u{9b}2J\\", user name "mallory"
    created 2020-06-08 10:00, last used 2026-05-04 08:00, expires never
    ends because it is only for AI models

  "Models"
    of the organization, account "Backup"
    created 2020-06-27 10:00, last used 2026-05-03 08:00, expires never
    ends because it is only for AI models

  "Editor"
    of "Ada Example", user name "ada"
    created 2020-06-05 10:00, last used 2026-05-02 08:00, expires 2999-01-01 00:00
    ends because it is only for AI models

  "Models and more"
    of the organization, account "Helper"
    created 2020-07-03 10:00, last used never, expires never
    ends because it has only these scopes: admin, ai:inference, read, write

  "Reader"
    of "Ada Example", user name "ada"
    created 2020-06-07 10:00, last used never, expires never
    ends because it has only these scopes: read

  Not in this number: valid keys of the organization with admin but without read or write: 3
  They go on and count as full access.

  "Only admin"
    of the organization, account "Backup"
    created 2020-06-28 10:00, last used 2026-05-05 08:00, expires never
    its scopes: admin

  "Admin and write"
    of the organization, account "Directory reader"
    created 2020-07-11 10:00, last used never, expires never
    its scopes: admin, write

  "Admin and read"
    of the organization, account "Backup"
    created 2020-06-29 10:00, last used never, expires never
    its scopes: admin, read

4. APPS WITH TWO OR MORE ACTIVE ACCOUNTS OF THEIR OWN: 2

  mail: 2 accounts, the oldest first
    aaaaaaaa-0000-4000-8000-000000000012, created 2020-01-13 10:00
      valid keys: public app key (1), runtime key (2); OAuth clients: 0
    aaaaaaaa-0000-4000-8000-000000000013, created 2020-01-14 10:00
      valid keys: workload key issued by hand (1); OAuth clients: 1
  notes: 2 accounts, the oldest first
    aaaaaaaa-0000-4000-8000-000000000016, created 2020-01-17 10:00
      valid keys: other key (1); OAuth clients: 0
      its resource_id is not its app_id
    aaaaaaaa-0000-4000-8000-000000000017, created 2020-01-18 10:00
      valid keys: none; OAuth clients: 0

5. OAUTH CLIENTS THAT USE A SERVICE ACCOUNT

                                            clients   accounts
  Personal (user_delegated)                       1          1
  At an object (resource_bound)                   1          1
  Of an app (resource_bound at cloud.app)         1          1
  Of the organization (standalone)                2          1
  Of the organization (agent)                     0          0
  Of Code (code)                                  0          0
  Unknown                                         0          0

  Accounts at objects that an OAuth client shares with valid API keys: 1
    of these, at gateway-ops / metrics: 1

6. ACCOUNTS THAT THE CHANGEOVER DISABLES: 6

  Active accounts that no valid key and no OAuth client uses afterward, and accounts of Code that
  no longer exists. The one account that an app keeps for itself is not among them.
                                            accounts
  Personal (user_delegated)                        2
  At an object (resource_bound)                    2
  Of an app (resource_bound at cloud.app)          0
  Of Code (code)                                   2`;

databaseSuite()("count-service-accounts", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  /** Without the workspace, its settings or its packages, as in a container of an older version. */
  let emptyFolder: string;

  const run = async (command: string[], env: Record<string, string>, piped = false) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", ...command], {
      cwd: emptyFolder,
      env: { PATH: process.env.PATH ?? "", HOME: emptyFolder, TZ: "Asia/Tokyo", ...env },
      stdin: piped ? Bun.file(script) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, exitCode };
  };

  beforeAll(async () => {
    emptyFolder = await mkdtemp(join(tmpdir(), "count-service-accounts-"));
    database = await useMigratedDatabase("count_service_accounts");
    const [existing] = await sql<{ rows: number }[]>`SELECT (SELECT count(*) FROM auth.service_accounts)::int
      + (SELECT count(*) FROM auth.users)::int + (SELECT count(*) FROM auth.service_account_credentials)::int AS rows`;
    if (existing?.rows !== 0) throw new Error("This test needs a database without people and accounts");
    // As before the changeover, which the setup of Core has already recorded.
    await sql`DELETE FROM auth.service_account_changeover`;
    // Only this way shapes exist that Cloud does not know.
    await sql.unsafe(`
      ALTER TABLE auth.service_accounts DROP CONSTRAINT service_accounts_kind_check, DROP CONSTRAINT service_accounts_binding_check,
        DROP CONSTRAINT service_accounts_status_check, DROP CONSTRAINT service_accounts_owner_check,
        DROP CONSTRAINT service_accounts_access_check, DROP CONSTRAINT service_accounts_managed_check,
        DROP CONSTRAINT service_accounts_facts_check;
      ALTER TABLE auth.service_account_credentials DROP CONSTRAINT service_account_credentials_kind_check,
        DROP CONSTRAINT service_account_credentials_material_check, DROP CONSTRAINT service_account_credentials_status_check,
        DROP CONSTRAINT service_account_credentials_revoked_check;
      ALTER TABLE auth.service_accounts DISABLE TRIGGER USER;
      ALTER TABLE auth.service_account_credentials DISABLE TRIGGER USER;`);

    await addPerson(1, "ada", "Ada Example");
    await addPerson(2, "mallory", hostileName);
    await addPerson(3, "ben", "Ben Example", { status: "locked" });
    await addPerson(4, "cleo", "Cleo Example", { expires: PAST });
    await addPerson(5, "dana", "Dana Example", { status: "removed" });
    await addPerson(6, "eli", "Eli Example", { expires: FUTURE });

    // People
    await addAccount(
      { kind: "user_delegated", user: 1 },
      { name: "Laptop", used: "2026-05-01T08:00:00Z" },
      { name: "Old laptop", expires: PAST },
      { name: "Lost laptop", status: "revoked" },
      { name: "Editor", scopes: ["ai:inference"], used: "2026-05-02T08:00:00Z", expires: FUTURE },
      { name: "Old editor", scopes: ["ai:inference"], expires: PAST },
      { name: "Reader", scopes: ["read"] },
    );
    await addAccount({ kind: "user_delegated", user: 2 }, { name: hostileName, scopes: ["ai:inference"], used: "2026-05-04T08:00:00Z" });
    await addAccount({ kind: "user_delegated", user: 3, status: "disabled" }, { name: "Key of a disabled account" });
    await addAccount({ kind: "user_delegated", user: 4 });
    const personWithClient = await addAccount({ kind: "user_delegated", user: 5 });
    // Objects
    await addAccount(
      { kind: "resource_bound", object: ["spaces", "space", "private-space-id"] },
      { scopes: ["write"] },
      { scopes: ["read"] },
      { scopes: ["admin"], status: "revoked" },
    );
    await addAccount({ kind: "resource_bound", object: ["spaces", "space", "private-space-id"] });
    const metrics = await addAccount(
      { kind: "resource_bound", object: ["gateway-ops", "metrics", "global"] },
      { scopes: ["metrics:read"] },
    );
    await addAccount(
      { kind: "resource_bound", object: ["notebooks", "notebook", "private-notebook-id"], status: "disabled" },
      { scopes: ["admin"] },
      { scopes: ["admin"], expires: PAST },
    );
    await addAccount({ kind: "resource_bound", object: ["grids", "base", "private-base-id"] }, { scopes: ["grids:*"] });
    await addAccount({ kind: "resource_bound", object: ["spaces\n9. FAKE", "space", "private-space-id"] });
    // Apps
    const mail = await addAccount(
      { kind: "resource_bound", object: ["mail", "cloud.app", "mail"] },
      { kind: "app_key" },
      { scopes: ["identity:invoke"], expires: FUTURE },
      { scopes: ["identity:invoke"], expires: FUTURE },
    );
    await sql`INSERT INTO auth.app_workload_instances(app_id, instance_id, credential_id, previous_credential_id)
      VALUES ('mail', 'instance', ${mail.lastKey}::uuid, ${mail.previousKey}::uuid)`;
    const secondMail = await addAccount(
      { kind: "resource_bound", object: ["mail", "cloud.app", "mail"] },
      { scopes: ["identity:invoke"] },
      { scopes: ["identity:invoke"], status: "revoked" },
    );
    await addAccount({ kind: "resource_bound", object: ["mail", "cloud.app", "mail"], status: "disabled" });
    await addAccount(
      { kind: "resource_bound", object: ["pulse", "cloud.app", "pulse"] },
      { scopes: ["read"] },
      { kind: "app_key", status: "revoked" },
      { scopes: ["identity:invoke", "read"], expires: PAST },
    );
    await addAccount({ kind: "resource_bound", object: ["notes", "cloud.app", "other"] }, { scopes: ["identity:invoke"] });
    await addAccount({ kind: "resource_bound", object: ["notes", "cloud.app", "notes"] });
    // The organization
    const organization = await addAccount(
      { kind: "standalone", name: "Backup" },
      { scopes: null },
      { name: "Models", scopes: ["ai:inference"], used: "2026-05-03T08:00:00Z" },
      { name: "Only admin", scopes: ["admin"], used: "2026-05-05T08:00:00Z" },
      { name: "Admin and read", scopes: ["read", "admin"] },
      { name: "No scopes", expires: PAST },
    );
    await addAccount(
      { kind: "agent", name: "Helper" },
      { scopes: [...FULL, "extra"] },
      { name: "Writer", scopes: ["write"], used: "2026-05-06T08:00:00Z" },
      { name: "Models and more", scopes: ["ai:inference", ...FULL] },
      { scopes: ["admin"], expires: PAST },
    );
    await addAccount({ kind: "agent", status: "disabled" });
    // Code
    await addAccount({ kind: "code" });
    await addAccount({ kind: "code", status: "disabled" });
    // Shapes that do not exist
    await addAccount({ kind: "robot" }, {});
    await addAccount({ kind: "resource_bound", object: ["spaces", "space", null] }, { scopes: ["read"] });
    await addAccount({ kind: "standalone", status: "paused" });
    await addAccount({ kind: "standalone" }, { kind: "app_key" }, { kind: "ssh_key", scopes: FULL }, { status: "paused", scopes: FULL });
    await addAccount({ kind: "code" }, { scopes: FULL });
    // The one account with entries in the shared directory
    const directoryReader = await addAccount(
      { kind: "standalone", name: "Directory reader" },
      { name: "Admin and write", scopes: ["admin", "write"] },
      { scopes: ["admin"], expires: PAST },
    );
    // A metrics token that could not read the metrics. The one above goes on.
    await addAccount(
      { kind: "resource_bound", name: "Metrics", object: ["gateway-ops", "metrics", "global"] },
      { name: "Old dashboard", scopes: ["read"], used: "2026-05-07T08:00:00Z" },
    );
    await sql`INSERT INTO auth.directory_shares(recipient_id, user_id)
      VALUES (${directoryReader.account}::uuid, ${user(1)}::uuid), (${directoryReader.account}::uuid, ${user(2)}::uuid)`;

    for (const [name, serviceAccount] of [
      ["person", personWithClient.account],
      ["metrics", metrics.account],
      ["mail", secondMail.account],
      ["backup-1", organization.account],
      ["backup-2", organization.account],
    ] as const)
      await addClient(name, serviceAccount);
    secrets.push("private-space-id", "private-notebook-id", "private-base-id");
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
    if (emptyFolder) await rm(emptyFolder, { recursive: true, force: true });
  });

  for (const [way, command, piped] of [
    ["from a checkout", [script], false],
    ["piped into Bun, as in the Core container", ["run", "-"], true],
  ] as const)
    test(`prints every sort of account and key and changes nothing, ${way}`, async () => {
      const before = await checksum();
      const result = await run([...command], { DATABASE_URL: database.url }, piped);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(`${expected}\n`);
      expect(result.exitCode).toBe(0);
      expect(await checksum()).toEqual(before);
      expect(result.stdout).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
      expect(secrets.filter((secret) => result.stdout.includes(secret))).toEqual([]);
    });

  test("tells an account with rights of its own from one that is managed and has all rights of its person", async () => {
    const [own, managed] = [account(901), account(902)];
    await sql`INSERT INTO auth.service_accounts(id, name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
      VALUES (${own}::uuid, 'Program', ${user(1)}::uuid, 'own', NULL, NULL, NULL),
        (${managed}::uuid, 'Example agent', ${user(1)}::uuid, 'owner', 'core', 'example.thing', '1')`;
    try {
      await addClient("managed", managed);
      const { stdout, stderr, exitCode } = await run([script], { DATABASE_URL: database.url });
      expect({ stderr, exitCode }).toEqual({ stderr: "", exitCode: 0 });
      // all, active, disabled, with a valid key, without one
      expect(stdout).toMatch(/\n {2}Of a person, with rights of its own +1 +1 +0 +0 +1\n/);
      expect(stdout).toMatch(/\n {2}Of a person, with all rights of that person, managed +1 +1 +0 +0 +1\n/);
      // clients, accounts
      expect(stdout).toMatch(/\n {2}Of a person, with all rights of that person, managed +1 +1\n/);
      expect(stdout).toMatch(/\n {2}Unknown +3 +2 +1 +2 +1\n/);
    } finally {
      await sql`DELETE FROM oauth.clients WHERE name = 'managed'`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${own}::uuid, ${managed}::uuid)`;
    }
  });

  test("the database refuses a write inside the transaction of the command", async () => {
    const before = await checksum();
    const write = readOnly(sql, (tx) => tx`UPDATE auth.service_accounts SET status = 'disabled'`);
    await expect(Promise.resolve(write)).rejects.toMatchObject({ errno: "25006" });
    const [settings] = await readOnly(
      sql,
      (tx) => tx<{ isolation: string; timeout: string }[]>`
        SELECT current_setting('transaction_isolation') AS isolation, current_setting('statement_timeout') AS timeout`,
    );
    expect(settings).toEqual({ isolation: "repeatable read", timeout: "1min" });
    expect(await checksum()).toEqual(before);
  });

  test("says which table is missing and counts the rest", async () => {
    await sql.unsafe(
      "ALTER SCHEMA oauth RENAME TO oauth_away; ALTER TABLE auth.app_workload_instances RENAME TO workload_away; ALTER TABLE auth.directory_shares RENAME TO shares_away",
    );
    try {
      const result = await run([script], { DATABASE_URL: database.url });
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("The table oauth.clients does not exist, so the OAuth app never ran here and has no clients.");
      expect(result.stdout).toContain(
        "The table auth.app_workload_instances does not exist, so runtime keys cannot be told from keys issued by hand.",
      );
      expect(result.stdout).toContain("The table auth.directory_shares does not exist, so no account has entries in the shared directory.");
      expect(result.stdout).toMatch(/All of them +4 +2\n {2}At an account with entries in the shared directory +0 +0\n/);
      expect(result.stdout).toMatch(/With a workload scope \(identity:invoke\), by hand or of a running app +4 +3\n/);
      expect(result.stdout).toMatch(/Runtime keys of running apps +0 +0\n/);
    } finally {
      await sql.unsafe(
        "ALTER SCHEMA oauth_away RENAME TO oauth; ALTER TABLE auth.workload_away RENAME TO app_workload_instances; ALTER TABLE auth.shares_away RENAME TO directory_shares",
      );
    }
  });

  test("counts people in a database from before they had a status", async () => {
    await sql.unsafe("ALTER TABLE auth.users RENAME COLUMN status TO status_away");
    try {
      const result = await run([script], { DATABASE_URL: database.url });
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      // Without a status only an expired account is not active.
      expect(result.stdout).toMatch(/\n {2}People +6 +5 +1 +2 +4\n/);
    } finally {
      await sql.unsafe("ALTER TABLE auth.users RENAME COLUMN status_away TO status");
    }
  });

  test("a failure ends with 1 and one sentence without the address or the password", async () => {
    const wrong = new URL(database.url);
    wrong.username = "nobody_here";
    wrong.password = "wrong-password";
    const closed = "postgres://nobody_here:wrong-password@127.0.0.1:1/secret_database";
    const connect =
      "Could not connect to the database: check that it runs and that the address, user name, password, and database name in DATABASE_URL are right.\n";
    for (const url of [
      wrong.toString(),
      closed,
      "mysql://nobody_here:wrong-password@127.0.0.1:1/secret_database",
      "nobody_here:wrong-password",
    ])
      for (const [command, piped] of [
        [[script], false],
        [["run", "-"], true],
      ] as const)
        expect(await run([...command], { DATABASE_URL: url }, piped)).toEqual({ stdout: "", stderr: connect, exitCode: 1 });

    expect(await run([script], {})).toEqual({
      stdout: "",
      stderr: "DATABASE_URL is not set: run the command with --help to see the two ways to use it.\n",
      exitCode: 1,
    });
    expect(await run([script, "--apply"], { DATABASE_URL: database.url })).toEqual({
      stdout: "",
      stderr: "This command takes no arguments: run it with --help to see how to use it.\n",
      exitCode: 1,
    });
    const empty = await createDisposableDatabase("count_service_accounts_empty");
    try {
      expect(await run([script], { DATABASE_URL: empty.url })).toEqual({
        stdout: "",
        stderr: "This database has no Cloud service accounts: let DATABASE_URL point to the database that Core uses.\n",
        exitCode: 1,
      });
    } finally {
      await empty.drop();
    }
  }, 30_000);

  test("--help explains both ways and who may see the output, without a database", async () => {
    for (const [command, piped] of [
      [[script, "--help"], false],
      [["run", "-", "--help"], true],
    ] as const) {
      const result = await run([...command], {}, piped);
      expect(result).toMatchObject({ stderr: "", exitCode: 0 });
      expect(result.stdout).toContain("docker compose exec -T app-core bun run - < count-service-accounts.ts");
      expect(result.stdout).toContain("bun apps/cloud/services/core/scripts/count-service-accounts.ts");
      expect(result.stdout).toContain("The output contains names of people. Only administrators may see it.");
    }
  });

  test("what the output says about admin without read or write is true", async () => {
    const level = (scopes: string[]) => credentialScopeCeiling({ credentialKind: "api_key", scopes }, "mail");
    expect([level(["admin"]), level(["admin", "write"]), level(FULL)]).toEqual(["admin", "admin", "admin"]);
    const search = (scopes: string[]) =>
      directoryShares.search({
        actor: {
          kind: "service_account",
          serviceAccount: {
            id: account(1),
            name: "Backup",
            kind: "standalone",
            status: "active",
            delegatedUserId: null,
            appId: null,
            resourceType: null,
            resourceId: null,
            createdBy: null,
            createdAt: PAST,
          },
          delegatedUser: null,
          scopes,
        },
        query: { page: 1, perPage: 10 },
      });
    expect(await search(FULL)).toMatchObject({ ok: true });
    expect(await search(["admin"])).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  });
});
