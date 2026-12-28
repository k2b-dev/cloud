import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { audit } from "@k2b/cloud/services/audit";
import { useTestAppRegistry } from "../../../../../../../scripts/fixtures/app-registry";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { toReleaseSchema } from "../../../test/service-account-release.test-fixture";
import { migrate as migrateAuth } from "./auth";
import { migrate } from "./service-account-changeover";

// Every form in which a writer of Cloud stored the name of an account in the audit log or in the log of outgoing mail, in any
// release up to cloud-v0.102.0, with every owner an account can have. Only the name of an account at an object may change.

const uuid = (group: string, n: number) => `${group.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PERSON = uuid("1", 1);
const NEUTRAL = "API key";
const PERSONAL = "Personal API keys";

type Owner = "person" | "object" | "organization" | "app" | "code";
type Account = { id: string; name: string; owner: Owner };
const actorOf = ({ id, name }: Account) => ({ type: "service_account", id, name });
const auditActor = ({ name }: Account) => ({ uid: name, provider: "service_account" });
const mailLog = (id: string, { id: actorId, name }: Account) => sql`INSERT INTO outgoing_mail.messages(id, app_id, profile_key, lane,
    to_addresses, recipient_count, subject, text_body, message_id_header, status, deadline_at, actor_type, actor_id, actor_name)
  VALUES (${id}::uuid, 'inventory', 'default', 'immediate', ARRAY['someone@example.test'], 1, 'Order', 'Text', ${`<${id}@example.test>`},
    'sent', now(), 'service_account', ${actorId}, ${name})`;

/** Writes one entry the way Cloud did. `entry` finds it again. */
const FORMS = {
  // An administrator created, enabled or disabled the account: `admin-identity.ts`.
  administration: (account: Account, entry: string) =>
    audit.record({
      action: "service_account.disable",
      outcome: "allowed",
      target: { type: "service_account", id: account.id, label: account.name },
      requestId: entry,
      metadata: {
        serviceAccountId: account.id,
        ...(account.owner === "organization" ? { serviceAccountKind: "agent" } : {}),
        ...(account.owner === "app" ? { appId: account.name.split(" ")[0], status: "disabled" } : {}),
      },
    }),
  // Files, an access to the storage: `machine-access.ts`.
  storage: (account: Account, entry: string) =>
    audit.record({
      action: "files.storage.read",
      outcome: "allowed",
      actor: auditActor(account),
      target: { type: "filesv2.storage", id: "a" },
      requestId: entry,
      metadata: {
        principalType: "service_account",
        principalId: account.id,
        serviceAccountId: account.id,
        delegatedUserId: account.owner === "person" ? PERSON : null,
      },
    }),
  // Files, a share: `sharing.ts`. It stores no id.
  share: (account: Account, entry: string) =>
    audit.record({
      action: "filesv2.share.create",
      outcome: "allowed",
      actor: auditActor(account),
      target: { type: "filesv2.share", id: "a" },
      requestId: entry,
      metadata: { via: "api", item_count: 1 },
    }),
  // Work on a queue: `sync-ops.ts`. It stores no id and no provider.
  sync: (account: Account, entry: string) =>
    audit.record({
      action: "sync.dead_letter.delete",
      outcome: "allowed",
      actor: { uid: account.name, roles: [] },
      target: { type: "sync_dead_letter", id: "a", label: "mail" },
      requestId: entry,
      metadata: { kind: "queue" },
    }),
  // An application sent a mail for the account, or several at once: `outgoing-mail/messages.ts`.
  mail: (account: Account, entry: string) =>
    audit.record({
      action: "outgoing_mail.send",
      outcome: "allowed",
      actor: auditActor(account),
      target: { type: "outgoing_mail_message", id: "a" },
      requestId: entry,
      metadata: { appId: "inventory", recipientCount: 1, actor: actorOf(account) },
    }),
  batch: (account: Account, entry: string) =>
    audit.record({
      action: "outgoing_mail.send",
      outcome: "allowed",
      actor: auditActor(account),
      target: { type: "outgoing_mail_batch", id: "a" },
      requestId: entry,
      metadata: { appId: "inventory", count: 1, actors: [actorOf(account)] },
    }),
  mailLog: (account: Account, entry: string) => mailLog(entry, account),
};
type Form = keyof typeof FORMS;
const forms = Object.keys(FORMS) as Form[];

const living = {
  person: { id: uuid("a", 1), name: PERSONAL, owner: "person" },
  oneKey: { id: uuid("a", 2), name: "Salaries API key: Sync", owner: "object" },
  twoKeys: { id: uuid("a", 3), name: "Salaries API keys", owner: "object" },
  agent: { id: uuid("a", 4), name: "Backup", owner: "organization" },
  app: { id: uuid("a", 5), name: "inventory workload", owner: "app" },
  code: { id: uuid("a", 6), name: "code:grids.base:b_1", owner: "code" },
  sharedAgent: { id: uuid("a", 7), name: "Shared API keys", owner: "organization" },
  sharedObject: { id: uuid("a", 8), name: "Shared API keys", owner: "object" },
} satisfies Record<string, Account>;

/** Entries that say to whom an account belonged that no longer exists: it signed in, or an administrator added its key. */
const signedIn = ({ id }: Account) =>
  audit.record({
    action: "service_account_credential.authenticate",
    outcome: "allowed",
    target: { type: "service_account_credential", id: "a", label: "Laptop" },
    metadata: { serviceAccountId: id, serviceAccountKind: "user_delegated" },
  });
const keyOfApp = ({ id }: Account) =>
  audit.record({
    action: "app_key.create",
    outcome: "allowed",
    target: { type: "service_account_credential", id: "a", label: "Key" },
    metadata: { appId: "tasks", serviceAccountId: id, fingerprint: "a", grants: [] },
  });

type Row = {
  owner: string;
  /** An account that was deleted has another id in every entry, so that no entry speaks for another one. */
  account: Account | (Omit<Account, "id"> & { also?: (account: Account) => Promise<unknown> });
  /** The name afterward. A form that is left out never holds the name of such an account: it names the person, or nobody wrote it. */
  after: Partial<Record<Form, string>>;
};
const every = (name: string): Record<Form, string> => ({
  administration: name,
  storage: name,
  share: name,
  sync: name,
  mail: name,
  batch: name,
  mailLog: name,
});
const ROWS: Row[] = [
  {
    owner: "a person",
    account: living.person,
    after: { storage: PERSONAL, mail: PERSONAL, batch: PERSONAL, mailLog: PERSONAL },
  },
  { owner: "an object, one key", account: living.oneKey, after: { ...every("Sync"), share: NEUTRAL, sync: NEUTRAL } },
  { owner: "an object, two keys", account: living.twoKeys, after: every(NEUTRAL) },
  { owner: "the organization", account: living.agent, after: every("Backup") },
  { owner: "an app", account: living.app, after: every("inventory workload") },
  { owner: "Code", account: living.code, after: every("code:grids.base:b_1") },
  // Two accounts with one name. Without an id nobody can tell them apart, and the title must not stay.
  {
    owner: "the organization, with the name of an account at an object",
    account: living.sharedAgent,
    after: { ...every("Shared API keys"), share: NEUTRAL, sync: NEUTRAL },
  },
  { owner: "an object, with the name of an agent", account: living.sharedObject, after: every(NEUTRAL) },
  { owner: "a deleted object", account: { name: "Payroll API keys", owner: "object" }, after: every(NEUTRAL) },
  {
    owner: "a deleted person whose sign-in is in the log",
    account: { name: PERSONAL, owner: "person", also: signedIn },
    after: { storage: PERSONAL, mail: PERSONAL, batch: PERSONAL, mailLog: PERSONAL },
  },
  // A mail does not say to whom its sender belongs. If nothing else does either, the name could hold a title.
  {
    owner: "a deleted person of whom nothing else is left",
    account: { name: PERSONAL, owner: "person" },
    after: { storage: PERSONAL, mail: NEUTRAL, batch: NEUTRAL, mailLog: NEUTRAL },
  },
  {
    owner: "a removed app whose key is in the log",
    account: { name: "tasks workload", owner: "app", also: keyOfApp },
    after: every("tasks workload"),
  },
  {
    owner: "a removed app of which nothing else is left",
    account: { name: "faq workload", owner: "app" },
    after: { ...every(NEUTRAL), administration: "faq workload" },
  },
  { owner: "deleted Code", account: { name: "code:grids.base:b_9", owner: "code" }, after: every("code:grids.base:b_9") },
];

const cells = ROWS.flatMap(({ owner, account, after }, row) =>
  forms.flatMap((form, column) => {
    const expected = after[form];
    if (expected === undefined) return [];
    const place = row * forms.length + column + 1;
    const written: Account = "id" in account ? account : { id: uuid("d", place), name: account.name, owner: account.owner };
    return [{ owner, form, expected, entry: uuid("f", place), account: written, also: "also" in account ? account.also : undefined }];
  }),
);

databaseSuite()("the names in old entries after the changeover", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  useTestAppRegistry(["core", "grids", "spaces", "inventory"]);

  beforeAll(async () => {
    database = await useMigratedDatabase("service_account_changeover_names");
    await toReleaseSchema();
    await sql`DELETE FROM auth.service_accounts`;
    await sql`INSERT INTO auth.users(id, uid, provider, profile, display_name, mail, status)
      VALUES (${PERSON}::uuid, 'ada', 'local', 'user', 'Ada Example', 'ada@example.test', 'active')`;
    const places: Record<keyof typeof living, [kind: string, app: string | null, type: string | null, id: string | null]> = {
      person: ["user_delegated", null, null, null],
      oneKey: ["resource_bound", "contacts", "contact_book", "c_1"],
      twoKeys: ["resource_bound", "spaces", "space", "s_1"],
      agent: ["agent", null, null, null],
      app: ["resource_bound", "inventory", "cloud.app", "inventory"],
      code: ["code", null, null, null],
      sharedAgent: ["agent", null, null, null],
      sharedObject: ["resource_bound", "spaces", "space", "s_2"],
    };
    for (const [name, [kind, app, type, object]] of Object.entries(places) as [keyof typeof living, (typeof places)["person"]][])
      await sql`INSERT INTO auth.service_accounts(id, name, kind, status, delegated_user_id, app_id, resource_type, resource_id)
        VALUES (${living[name].id}::uuid, ${living[name].name}, ${kind}, 'active', ${name === "person" ? PERSON : null}::uuid, ${app}, ${type}, ${object})`;
    // One key for the person: the conversion gives its account the name of the key, and no account keeps "Personal API keys".
    for (const [index, [account, key]] of (
      [
        ["person", "Laptop"],
        ["oneKey", "Sync"],
        ["twoKeys", "Import"],
        ["twoKeys", "Export"],
      ] as const
    ).entries())
      await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, status, scopes, token_prefix, secret_hash)
        VALUES (${living[account].id}::uuid, ${key}, 'api_token', 'active', '{}', ${`prefix${index}`}, ${`hash${index}`})`;
    for (const { form, account, entry, also } of cells) {
      await FORMS[form](account, entry);
      await also?.(account);
    }
    await migrateAuth();
    await migrate();
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });

  /** Every place of an entry that holds the name. */
  const namesIn = async (form: Form, entry: string) => {
    if (form === "mailLog")
      return (await sql<{ name: string }[]>`SELECT actor_name AS name FROM outgoing_mail.messages WHERE id = ${entry}::uuid`).map(
        (row) => row.name,
      );
    const [row] = await sql<{ label: string; uid: string; sender: string | null; first: string | null }[]>`
      SELECT target_label AS label, actor_uid AS uid, metadata->'actor'->>'name' AS sender, metadata->'actors'->0->>'name' AS first
      FROM audit.events WHERE request_id = ${entry}`;
    if (form === "administration") return [row!.label];
    if (form === "mail") return [row!.uid, row!.sender];
    if (form === "batch") return [row!.uid, row!.first];
    return [row!.uid];
  };

  test("only the name of an account at an object changes, in every form and for every owner", async () => {
    const [person] = await sql<{ name: string }[]>`SELECT name FROM auth.service_accounts WHERE id = ${living.person.id}::uuid`;
    expect(person?.name).toBe("Laptop");
    expect(await sql`SELECT 1 FROM auth.service_accounts WHERE name = ${PERSONAL}`).toHaveLength(0);

    const found = [];
    const expected = [];
    for (const { owner, form, account, entry, expected: after } of cells) {
      const names = [...new Set(await namesIn(form, entry))];
      found.push({ owner, form, before: account.name, after: names });
      expected.push({ owner, form, before: account.name, after: [after] });
    }
    expect(found).toEqual(expected);
    for (const title of ["Salaries", "Payroll"]) expect((await audit.list({ filter: { search: title } })).items).toEqual([]);
  });
});
