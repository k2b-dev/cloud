import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { accounts, serviceAccounts } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { withAuthority } from "../permissions.test-fixture";
import { grantMailboxAccess } from "./access";
import { createMailbox } from "./mailboxes";

const suite = suiteFor("database", "nats", "valkey");

// Cloud reads a 403 or 404 from an operation as a missing right, so Code offers to give access. A caller that is not a
// person can never use these operations, with or without a grant: the refusal has to be a different one.
suite("Mail operations made for people", () => {
  const userIds: string[] = [];
  let accountId = "";
  let mailboxId = "";
  let mailboxShortId = "";
  let conversationShortId = "";
  let person: CapabilityExecutionContext;
  let outsider: CapabilityExecutionContext;
  let account: CapabilityExecutionContext;

  const context = (
    actor: CapabilityExecutionContext["actor"],
    accessSubject: CapabilityExecutionContext["accessSubject"],
    locale = "en",
  ): CapabilityExecutionContext =>
    withAuthority({
      actor,
      accessSubject,
      user: actor.kind === "user" ? actor.user : null,
      requestId: `people-only-${newShortId()}`,
      origin: actor.kind === "user" ? "assistant" : "app",
      locale,
      signal: new AbortController().signal,
    });
  const createUser = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`people-only-${newShortId()}`}, 'local', 'user', ${name}) RETURNING id`;
    userIds.push(row!.id);
    const user = (await accounts.users.get({ id: row!.id }))!;
    return context({ kind: "user", user }, { type: "user", userId: user.id });
  };

  beforeAll(async () => {
    person = await createUser("Member");
    outsider = await createUser("Outsider");
    const mailbox = unwrap(
      await createMailbox(
        { actor: person.actor, accessSubject: person.accessSubject },
        { name: "People only", description: "Operations made for people" },
      ),
    );
    mailboxId = mailbox.id;
    mailboxShortId = (await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`)[0]!.short_id;
    const [conversation] = await sql<{ id: string; short_id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Invoice', '2026-10-20T06:00:00.000Z') RETURNING id, short_id`;
    conversationShortId = conversation!.short_id;
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${newShortId()}@example.test>`}, 'Invoice', '2026-10-20T06:00:00.000Z', 1,
        ${new Bun.CryptoHasher("sha256").update(mailboxId).digest("hex")}, 'complete') RETURNING id`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
      VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, 0)`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      VALUES (${`people-only-${newShortId()}`}, 'standalone') RETURNING id`;
    accountId = row!.id;
    const serviceAccount = (await serviceAccounts.get({ id: accountId }))!;
    account = context(
      { kind: "service_account", serviceAccount, delegatedUser: null, scopes: ["read", "write"] },
      { type: "service_account", serviceAccountId: accountId },
    );
    unwrap(
      await grantMailboxAccess({
        context: { actor: person.actor, accessSubject: person.accessSubject },
        mailboxId,
        principal: { type: "service_account", serviceAccountId: accountId },
        permission: "write",
      }),
    );
  }, 60_000);

  afterAll(async () => {
    if (mailboxId) await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    if (accountId) await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    for (const id of userIds) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  }, 60_000);

  type Outcome = Promise<{ ok: boolean; error?: { code: string; status: number; message: string } }>;
  const calls = (): Record<string, (context: CapabilityExecutionContext) => Outcome> => {
    const { queries, actions } = mailCapabilities;
    const at = (c: CapabilityExecutionContext) => ({ ...c, target: { type: "mail.mailbox", id: mailboxShortId } });
    const conversationId = conversationShortId;
    const set = { conversationId, dueAt: "2099-01-05T08:00:00.000Z", expectedRevision: null };
    const cancel = { conversationId, expectedRevision: 1 };
    const acknowledge = { draftId: newShortId() };
    return {
      "conversation.reminder.get": (c) => queries["conversation.reminder.get"].run({ conversationId }, at(c)),
      "reminder.read": (c) => queries["reminder.read"].run({ id: newShortId() }, c),
      "conversation.reminder.set.review": (c) => actions["conversation.reminder.set"].review(set, at(c)),
      "conversation.reminder.set": (c) => actions["conversation.reminder.set"].run(set, at(c)),
      "conversation.reminder.cancel.review": (c) => actions["conversation.reminder.cancel"].review(cancel, at(c)),
      "conversation.reminder.cancel": (c) => actions["conversation.reminder.cancel"].run(cancel, at(c)),
      "draft.consolidation.acknowledge.review": (c) => actions["draft.consolidation.acknowledge"].review(acknowledge, at(c)),
      "draft.consolidation.acknowledge": (c) => actions["draft.consolidation.acknowledge"].run(acknowledge, at(c)),
    };
  };

  test("a service account is told that only people can, not that a right is missing", async () => {
    for (const [name, call] of Object.entries(calls())) {
      const result = await call(account);
      expect([name, result.ok, result.error?.status, result.error?.code]).toEqual([name, false, 400, "ONLY_FOR_PEOPLE"]);
    }
    const german = await calls()["conversation.reminder.set"]!({ ...account, locale: "de" });
    expect(german.error?.message).toBe("Persönliche Erinnerungen gibt es nur für Personen");
  });

  test("a person without the mailbox still learns nothing about it", async () => {
    for (const [name, call] of Object.entries(calls())) {
      const result = await call(outsider);
      expect([name, result.ok, result.error?.status]).toEqual([name, false, 404]);
    }
  });

  test("a person with the mailbox sets and reads the reminder", async () => {
    expect(await calls()["conversation.reminder.set"]!(person)).toMatchObject({ ok: true });
    expect((await calls()["conversation.reminder.get"]!(person)).ok).toBeTrue();
    const [stored] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM mail.conversation_reminders
      WHERE mailbox_id = ${mailboxId}::uuid`;
    expect(stored!.count).toBe(1);
  });
});
