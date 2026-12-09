import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, cloudResourceHref } from "@k2b/cloud/contracts";
import { accounts } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { createMailbox } from "./mailboxes";

const suite = suiteFor("database", "nats", "valkey");
const calendar = "BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nEND:VCALENDAR\r\n";

// #4777: other apps draft a message through Cloud's messageDrafts role without naming Mail.
suite("Mail as a message-draft provider", () => {
  let owner: MailRequestContext;
  let userId = "";
  let mailboxId = "";
  let mailboxShortId = "";
  let verifiedShortId = "";

  const context = (idempotencyKey?: string): CapabilityExecutionContext => ({
    ...owner,
    user: owner.actor.kind === "user" ? owner.actor.user : null,
    requestId: "message-drafts-fixture",
    origin: "http",
    locale: "en",
    signal: new AbortController().signal,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });
  const senders = mailCapabilities.queries["message-draft.senders"];
  const create = mailCapabilities.actions["message-draft.create"];
  const draftInput = (subject: string) =>
    create.input.parse({
      account: { type: "mail.mailbox", id: mailboxShortId },
      identity: { type: "mail.sender-identity", id: verifiedShortId },
      to: [{ name: "Lea Berg", address: "lea@outside.test" }],
      subject,
      text: "You are invited.",
      attachments: [
        {
          filename: "invitation.ics",
          contentType: "text/calendar; method=REQUEST; charset=utf-8",
          base64: Buffer.from(calendar).toString("base64"),
        },
      ],
    });

  beforeAll(async () => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`message-drafts-${newShortId()}`}, 'local', 'user', 'Ada', 'ada@example.test') RETURNING id`;
    userId = person!.id;
    const user = await accounts.users.get({ id: userId });
    if (!user) throw new Error("Missing test user");
    owner = { actor: { kind: "user", user }, accessSubject: { type: "user", userId } };
    mailboxId = unwrap(await createMailbox(owner, { name: "Team Ops", description: "Message drafts fixture" })).id;
    const [mailbox] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    mailboxShortId = mailbox!.short_id;
    const [verified] = await sql<{ short_id: string }[]>`INSERT INTO mail.sender_identities
      (short_id, mailbox_id, label, display_name, from_address, status, is_default)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Team', 'Team Ops', 'team@example.test', 'verified', true) RETURNING short_id`;
    verifiedShortId = verified!.short_id;
    await sql`INSERT INTO mail.sender_identities (short_id, mailbox_id, label, display_name, from_address, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Pending', 'Pending', 'pending@example.test', 'unverified')`;
  });
  afterAll(async () => {
    if (mailboxId) await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("the senders are the verified ones of mailboxes the caller may write new mail in", async () => {
    const listed = unwrap(await senders.run(senders.input.parse({}), context()));
    const mine = listed.data.filter((sender) => sender.account.id === mailboxShortId);
    expect(mine).toEqual([
      {
        account: { type: "mail.mailbox", id: mailboxShortId },
        accountTitle: "Team Ops",
        identity: { type: "mail.sender-identity", id: verifiedShortId },
        label: "Team",
        name: "Team Ops",
        address: "team@example.test",
        isDefault: true,
      },
    ]);
  });

  test("the same idempotency key returns the same draft, and another key a new one", async () => {
    const key = crypto.randomUUID();
    const first = unwrap(await create.run(draftInput("Planning"), context(key)));
    const again = unwrap(await create.run(draftInput("Planning"), context(key)));
    expect(first.data.draft).toMatchObject({ type: "mail.draft" });
    expect(again.data.draft).toEqual(first.data.draft);
    const other = unwrap(await create.run(draftInput("Planning"), context(crypto.randomUUID())));
    expect(other.data.draft.id).not.toBe(first.data.draft.id);
    const rows = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM mail.drafts WHERE mailbox_id = ${mailboxId}::uuid`;
    expect(rows[0]!.n).toBe(2);
    // The generic link opens the draft for editing: /open reads it through its type's reader.
    expect(cloudResourceHref(first.data.draft)).toBe(`/open/mail.draft/~${first.data.draft.id}`);
    const read = mailCapabilities.queries["draft.read"];
    const opened = unwrap(await read.run(read.input.parse({ id: first.data.draft.id }), context()));
    expect(opened.links).toContainEqual({ rel: "open", href: `/app/mail/${mailboxShortId}/compose/${first.data.draft.id}` });
    expect(opened.data).toMatchObject({
      subject: "Planning",
      body: "You are invited.",
      to: [{ name: "Lea Berg", address: "lea@outside.test" }],
    });
    expect(opened.data.attachments).toHaveLength(1);
  }, 30_000);

  test("a reference of another type or an unverified sender is refused", async () => {
    const foreign = await create.run(
      { ...draftInput("Foreign"), account: { type: "spaces.space", id: mailboxShortId } },
      context(crypto.randomUUID()),
    );
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.error.code).toBe("BAD_INPUT");
    const [pending] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.sender_identities
      WHERE mailbox_id = ${mailboxId}::uuid AND status = 'unverified'`;
    const unverified = await create.run(
      { ...draftInput("Unverified"), identity: { type: "mail.sender-identity", id: pending!.short_id } },
      context(crypto.randomUUID()),
    );
    expect(unverified.ok).toBe(false);
  });

  test("a person without access to the mailbox cannot draft from its sender", async () => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`message-drafts-${newShortId()}`}, 'local', 'user', 'Eve', 'eve@example.test') RETURNING id`;
    try {
      const user = await accounts.users.get({ id: person!.id });
      if (!user) throw new Error("Missing test user");
      const stranger: CapabilityExecutionContext = {
        ...context(crypto.randomUUID()),
        actor: { kind: "user", user },
        accessSubject: { type: "user", userId: person!.id },
        user,
      };
      const listed = unwrap(await senders.run(senders.input.parse({}), stranger));
      expect(listed.data.some((sender) => sender.account.id === mailboxShortId)).toBe(false);
      const reviewed = await create.review(draftInput("Stranger"), stranger);
      expect(reviewed.ok).toBe(false);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${person!.id}::uuid`;
    }
  });
});
