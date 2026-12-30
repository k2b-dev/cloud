import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import * as registry from "../../_internal/registry";
import type { RequestActor } from "../../contracts/shared";
import { bindPlatformClients, createSql, redis, sql } from "../../runtime/clients";
import { historyActorLabel } from "../../shared/history-actor";
import { flushLogWrites } from "../logging";
import { serviceAccounts } from "../service-accounts";
import { buildProjectedUser } from "../session/user";
import { outgoingMailLog } from "./admin";
import { type AcceptedProfile, insertMailMessage, outgoingMailMessages, recordMailSend } from "./messages";
import { outgoingMailStore } from "./store";

if (testInfra.database) {
  const database = await useMigratedDatabase("mail_log_actors");
  afterAll(() => database.drop());
}

const APP = "mail-actors";
let count = 0;
const addPerson = async (name: string) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${`mail-actor-${++count}`}, 'local', 'user', ${name}) RETURNING id`;
  if (!row) throw new Error("The person is missing");
  return buildProjectedUser({ id: row.id, uid: `mail-actor-${count}`, provider: "local", profile: "user", display_name: name });
};
const addAccount = async (columns: string, values: string) => {
  const [row] = await sql.unsafe<{ id: string }[]>(`INSERT INTO auth.service_accounts (${columns}) VALUES (${values}) RETURNING id`);
  const account = row && (await serviceAccounts.get(row));
  if (!account) throw new Error("The account is missing");
  return account;
};
const byAccount = (
  serviceAccount: Awaited<ReturnType<typeof addAccount>>,
  delegatedUser: ReturnType<typeof buildProjectedUser> | null = null,
): RequestActor => ({ kind: "service_account", serviceAccount, delegatedUser, scopes: [] });
let profile: AcceptedProfile | undefined;
const sender = async () => {
  if (profile) return profile;
  await outgoingMailStore.put(
    "actors",
    {
      name: "Actors",
      fromAddress: "actors@example.org",
      fromName: null,
      smtpHost: "smtp.example.org",
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: null,
      pacePerMinute: 60,
      dailyRecipientLimit: null,
      maxAttachmentBytes: 1024,
    },
    { actor: { uid: "mail-actors-test" } },
  );
  const [row] = await sql<AcceptedProfile[]>`SELECT id, key, from_address, max_attachment_bytes, daily_recipient_limit, pace_per_minute
    FROM outgoing_mail.profiles WHERE key = 'actors'`;
  if (!row) throw new Error("The profile is missing");
  profile = row;
  return row;
};

/** One mail as an app sends it, with the entry of the audit log for it. */
const send = async (actor?: RequestActor, app = APP) => {
  const id = crypto.randomUUID();
  const message = { to: ["reader@example.org"], subject: "Hello", text: "Text", ...(actor ? { actor } : {}) };
  const row = await insertMailMessage(sql, app, id, message, { metadata: [], refs: [] }, await sender());
  await recordMailSend(app, message, row);
  return id;
};
/** A mail from before the log stored only ids. */
const sendOld = async (type: "user" | "service_account", actorId: string, name: string, app = APP) => {
  const id = await send(undefined, app);
  await sql`UPDATE outgoing_mail.messages SET actor_type = ${type}, actor_id = ${actorId}, actor_name = ${name} WHERE id = ${id}::uuid`;
  return id;
};
const label = async (id: string) => {
  const { sentBy } = await outgoingMailLog.get(id, "en");
  return sentBy ? historyActorLabel(sentBy, "en") : null;
};

databaseSuite()("the log of outgoing mails names who sent a mail", () => {
  let registered: ReturnType<typeof spyOn<typeof registry, "listApps">>;
  beforeAll(() => {
    registered = spyOn(registry, "listApps").mockResolvedValue([]);
  });
  afterAll(() => registered.mockRestore());

  test("a person, their accounts, and an account of an object, as the shared display shows them", async () => {
    const anna = await addPerson("Anna Example");
    const script = await addAccount("name, kind, delegated_user_id", `'Backup script', 'user_delegated', '${anna.id}'`);
    const invoices = await addAccount(
      "name, kind, app_id, resource_type, resource_id",
      "'Invoices', 'resource_bound', 'mail-files', 'file', '1'",
    );
    const mails = {
      person: await send({ kind: "user", user: anna }),
      viaScript: await send(byAccount(script, anna)),
      ofObject: await send(byAccount(invoices)),
      ofApp: await send(),
    };
    expect(await label(mails.person)).toBe("Anna Example");
    expect(await label(mails.viaScript)).toBe("Anna Example via Backup script");
    expect(await label(mails.ofObject)).toBe("Invoices");
    expect(await label(mails.ofApp)).toBeNull();
    const list = await outgoingMailLog.list({ app: APP }, {}, "de");
    expect(list.items.find((item) => item.id === mails.viaScript)?.sentBy).toMatchObject({
      person: { id: anna.id, name: "Anna Example" },
      account: { id: script.id, name: "Backup script" },
    });
    // What an app reads about its own mail keeps its form.
    const own = await outgoingMailMessages.list({ apps: [APP] }, {}, false, APP);
    expect(own.items.find((item) => item.id === mails.ofObject)?.actor).toEqual({ id: invoices.id, name: "Invoices" });

    // The rows and the audit log store ids, so a new name counts for old entries too.
    const rows = await sql<{ actor_name: string | null }[]>`SELECT actor_name FROM outgoing_mail.messages WHERE app_id = ${APP}`;
    expect(rows.every((row) => row.actor_name === null)).toBe(true);
    await sql`UPDATE auth.service_accounts SET name = 'Night script' WHERE id = ${script.id}::uuid`;
    expect(await label(mails.viaScript)).toBe("Anna Example via Night script");
    const audited = await sql<{ target_id: string; actor_user_id: string | null; actor_account_id: string | null; text: string }[]>`
      SELECT target_id, actor_user_id, actor_account_id, metadata::text || coalesce(actor_uid, '') AS text FROM audit.events
      WHERE action = 'outgoing_mail.send' AND target_id IN ${sql(Object.values(mails))}`;
    const entry = (id: string) => audited.find((event) => event.target_id === id);
    expect(entry(mails.person)).toMatchObject({ actor_user_id: anna.id });
    expect(entry(mails.viaScript)).toMatchObject({ actor_user_id: anna.id, actor_account_id: script.id });
    expect(entry(mails.ofObject)).toMatchObject({ actor_user_id: null, actor_account_id: invoices.id });
    for (const event of audited) expect(event.text).not.toMatch(/Backup script|Invoices|Anna Example/);
  });

  for (const missing of ["auth.deleted_service_accounts", "auth.service_accounts"])
    test(`a database role without the right on ${missing} reads the log without names`, async () => {
      const app = `mail-role-${++count}`;
      const dora = await addPerson("Dora Example");
      const account = await addAccount("name, kind", `'Export ${count}', 'standalone'`);
      const mails = {
        account: await send(byAccount(account), app),
        person: await send({ kind: "user", user: dora }, app),
        old: await sendOld("service_account", account.id, "Former export", app),
        app: await send(undefined, app),
      };
      // Roles belong to the whole server, so each run has its own.
      const role = `mail_log_${crypto.randomUUID().replaceAll("-", "")}`;
      await sql.unsafe(`CREATE ROLE ${role} NOLOGIN`).simple();
      for (const schema of ["auth", "outgoing_mail", "logging"])
        await sql
          .unsafe(
            `GRANT USAGE ON SCHEMA ${schema} TO ${role};
            GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ${schema} TO ${role};
            GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`,
          )
          .simple();
      await sql.unsafe(`REVOKE ALL ON ${missing} FROM ${role}`).simple();
      const application = createSql({ max: 2, connection: { role } });
      const warned = spyOn(console, "warn").mockImplementation(() => {});
      const restore = bindPlatformClients({ sql: application, redis });
      try {
        const own = await outgoingMailMessages.list({ apps: [app] }, {}, false, app);
        expect(own.total).toBe(4);
        const actorOf = (id: string) => own.items.find((item) => item.id === id)?.actor;
        expect(actorOf(mails.account)).toEqual({ id: account.id, name: "Unknown service account" });
        expect(actorOf(mails.person)).toEqual({ id: dora.id, name: "Unknown person" });
        expect(actorOf(mails.old)).toEqual({ id: account.id, name: "Former export" });
        expect(actorOf(mails.app)).toBeUndefined();
        // Nothing says that the account is deleted, because nobody could look.
        expect((await outgoingMailLog.get(mails.account, "de")).sentBy).toEqual({ person: null, account: { id: account.id } });
        expect(await label(mails.account)).toBe("Unknown service account");
        const warnings = JSON.stringify(warned.mock.calls);
        expect(warnings).toContain(`permission denied for table ${missing.replace("auth.", "")}`);
        // Only a name may be missing. A log that the role cannot read is still an error.
        await flushLogWrites();
      } finally {
        restore();
        warned.mockRestore();
      }
      await sql.unsafe(`REVOKE ALL ON outgoing_mail.messages FROM ${role}`).simple();
      const locked = bindPlatformClients({ sql: application, redis });
      try {
        await expect(outgoingMailMessages.list({ apps: [app] }, {}, false, app)).rejects.toThrow("permission denied");
      } finally {
        locked();
        await application.close({ timeout: 0 });
        await sql.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`).simple();
      }
    }, 30_000);

  test("a deleted account keeps its name, and entries from before still say who it was", async () => {
    const gone = await addAccount("name, kind", "'Old export', 'standalone'");
    const mail = await send(byAccount(gone));
    const removed = await serviceAccounts.delete({ id: gone.id });
    expect(removed.ok).toBe(true);
    expect(await label(mail)).toBe("Old export");
    expect((await outgoingMailLog.get(mail, "en")).sentBy?.account).toMatchObject({ id: gone.id, deleted: true });

    const ben = await addPerson("Ben Example");
    expect(await label(await sendOld("user", ben.id, "Former name"))).toBe("Ben Example");
    expect(await label(await sendOld("user", crypto.randomUUID(), "Carla Example"))).toBe("Carla Example");
    // Cloud kept no name of an account that was deleted long ago; the row has one.
    expect(await label(await sendOld("service_account", crypto.randomUUID(), "Very old export"))).toBe("Very old export");
    expect(await label(await sendOld("service_account", "not-an-id", "Import"))).toBe("Import");
  });
});
