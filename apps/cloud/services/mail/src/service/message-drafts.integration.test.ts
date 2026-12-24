import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, cloudResourceHref } from "@k2b/cloud/contracts";
import { accounts, toPgUuidArray } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { withAuthority } from "../permissions.test-fixture";
import { grantMailboxAccess } from "./access";
import type { MailRequestContext } from "./auth";
import { createMailbox } from "./mailboxes";

const suite = suiteFor("database", "nats", "valkey");
const calendar = "BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nEND:VCALENDAR\r\n";

// #4777: other apps draft a message through Cloud's messageDrafts role without naming Mail.
suite("Mail as a message-draft provider", () => {
  let owner: MailRequestContext;
  const userIds: string[] = [];
  const mailboxIds: string[] = [];
  let mailboxShortId = "";
  let verifiedShortId = "";
  let otherMailboxShortId = "";
  let otherVerifiedShortId = "";

  const person = async (name: string): Promise<MailRequestContext> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`message-drafts-${newShortId()}`}, 'local', 'user', ${name}, ${`${name.toLowerCase()}@example.test`}) RETURNING id`;
    userIds.push(row!.id);
    const user = await accounts.users.get({ id: row!.id });
    if (!user) throw new Error("Missing test user");
    return { actor: { kind: "user", user }, accessSubject: { type: "user", userId: row!.id } };
  };
  const contextOf = (who: MailRequestContext, idempotencyKey?: string): CapabilityExecutionContext =>
    withAuthority({
      ...who,
      user: who.actor.kind === "user" ? who.actor.user : null,
      requestId: "message-drafts-fixture",
      origin: "http",
      locale: "en",
      signal: new AbortController().signal,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  const context = (idempotencyKey?: string) => contextOf(owner, idempotencyKey);
  const mailbox = async (name: string, sender: string) => {
    const id = unwrap(await createMailbox(owner, { name, description: "Message drafts fixture" })).id;
    mailboxIds.push(id);
    const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${id}::uuid`;
    const [identity] = await sql<{ short_id: string }[]>`INSERT INTO mail.sender_identities
      (short_id, mailbox_id, label, display_name, from_address, status, is_default)
      VALUES (${newShortId()}, ${id}::uuid, ${sender}, ${name}, ${`${sender.toLowerCase()}@example.test`}, 'verified', true)
      RETURNING short_id`;
    return { id, shortId: row!.short_id, identity: identity!.short_id };
  };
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
  const draftRows = async () =>
    (
      await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM mail.drafts WHERE mailbox_id = ANY(${toPgUuidArray(mailboxIds)}::uuid[])`
    )[0]!.n;

  beforeAll(async () => {
    owner = await person("Ada");
    const team = await mailbox("Team Ops", "Team");
    mailboxShortId = team.shortId;
    verifiedShortId = team.identity;
    await sql`INSERT INTO mail.sender_identities (short_id, mailbox_id, label, display_name, from_address, status)
      VALUES (${newShortId()}, ${team.id}::uuid, 'Pending', 'Pending', 'pending@example.test', 'unverified')`;
    const other = await mailbox("Zeta Desk", "Zeta");
    otherMailboxShortId = other.shortId;
    otherVerifiedShortId = other.identity;
  });
  afterAll(async () => {
    if (mailboxIds.length) await sql`DELETE FROM mail.mailboxes WHERE id = ANY(${toPgUuidArray(mailboxIds)}::uuid[])`;
    if (userIds.length) await sql`DELETE FROM auth.users WHERE id = ANY(${toPgUuidArray(userIds)}::uuid[])`;
  });

  test("the senders are the verified ones of mailboxes the caller may write new mail in", async () => {
    const listed = unwrap(await senders.run(senders.input.parse({}), context()));
    const mine = listed.data.filter((sender) => [mailboxShortId, otherMailboxShortId].includes(sender.account.id));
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
      {
        account: { type: "mail.mailbox", id: otherMailboxShortId },
        accountTitle: "Zeta Desk",
        identity: { type: "mail.sender-identity", id: otherVerifiedShortId },
        label: "Zeta",
        name: "Zeta Desk",
        address: "zeta@example.test",
        isDefault: true,
      },
    ]);
  });

  test("a cursor after a sender that is gone answers CONFLICT, and a new listing starts over", async () => {
    const extra = await mailbox("Alpha Desk", "Alpha");
    const first = unwrap(await senders.run(senders.input.parse({ limit: 1 }), context()));
    expect(first.data[0]?.identity.id).toBe(extra.identity);
    expect(first.page?.hasMore).toBe(true);
    const cursor = first.page?.hasMore ? first.page.nextCursor : "";
    await sql`DELETE FROM mail.mailboxes WHERE id = ${extra.id}::uuid`;
    expect(await senders.run(senders.input.parse({ limit: 1, cursor }), context())).toMatchObject({
      ok: false,
      error: { code: "CONFLICT" },
    });
    const again = unwrap(await senders.run(senders.input.parse({ limit: 1 }), context()));
    expect(again.data[0]?.identity.id).not.toBe(extra.identity);
  });

  test("the same idempotency key returns the same draft, another key a new one, and another input a conflict", async () => {
    const before = await draftRows();
    const key = crypto.randomUUID();
    const first = unwrap(await create.run(draftInput("Planning"), context(key)));
    const again = unwrap(await create.run(draftInput("Planning"), context(key)));
    expect(first.data.draft).toMatchObject({ type: "mail.draft" });
    expect(again.data.draft).toEqual(first.data.draft);
    const other = unwrap(await create.run(draftInput("Planning"), context(crypto.randomUUID())));
    expect(other.data.draft.id).not.toBe(first.data.draft.id);
    expect(await create.run(draftInput("Another subject"), context(key))).toMatchObject({
      ok: false,
      error: { code: "IDEMPOTENCY_CONFLICT" },
    });
    expect(await draftRows()).toBe(before + 2);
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

  test("a reference of another type, a sender of another mailbox, or an unverified sender is refused", async () => {
    const before = await draftRows();
    const foreignType = await create.run(
      { ...draftInput("Foreign"), account: { type: "spaces.space", id: mailboxShortId } },
      context(crypto.randomUUID()),
    );
    expect(foreignType).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
    const crossed = { ...draftInput("Crossed"), identity: { type: "mail.sender-identity", id: otherVerifiedShortId } };
    expect(await create.review(crossed, context(crypto.randomUUID()))).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await create.run(crossed, context(crypto.randomUUID()))).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    const [pending] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.sender_identities
      WHERE mailbox_id = ${mailboxIds[0]!}::uuid AND status = 'unverified'`;
    const unverified = await create.run(
      { ...draftInput("Unverified"), identity: { type: "mail.sender-identity", id: pending!.short_id } },
      context(crypto.randomUUID()),
    );
    expect(unverified).toMatchObject({ ok: false, error: { code: "SENDER_IDENTITY_UNVERIFIED" } });
    expect(await draftRows()).toBe(before);
  });

  test("a person without access, or with read access only, cannot draft from the mailbox's sender", async () => {
    const before = await draftRows();
    const stranger = contextOf(await person("Eve"), crypto.randomUUID());
    const strangerSenders = unwrap(await senders.run(senders.input.parse({}), stranger));
    expect(strangerSenders.data.some((sender) => sender.account.id === mailboxShortId)).toBe(false);
    // An unknown and an unreadable mailbox answer alike.
    expect(await create.review(draftInput("Stranger"), stranger)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await create.run(draftInput("Stranger"), stranger)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

    const reader = await person("Rita");
    unwrap(
      await grantMailboxAccess({
        context: owner,
        mailboxId: mailboxIds[0]!,
        principal: { type: "user", userId: reader.accessSubject.type === "user" ? reader.accessSubject.userId : "" },
        permission: "read",
      }),
    );
    const readOnly = contextOf(reader, crypto.randomUUID());
    const readerSenders = unwrap(await senders.run(senders.input.parse({}), readOnly));
    expect(readerSenders.data.some((sender) => sender.account.id === mailboxShortId)).toBe(false);
    expect(await create.review(draftInput("Reader"), readOnly)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(await create.run(draftInput("Reader"), readOnly)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(await draftRows()).toBe(before);
  });
});
