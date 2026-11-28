import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { oauthTokens } from "@k2b/cloud/services";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "../service/auth";
import { createMailbox } from "../service/mailboxes";
import app from ".";

// The production API stack includes the Valkey-backed rate limit, so these requests need all three services.
const suite = suiteFor("database", "nats", "valkey");

suite("Mail draft move through the API", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const mailboxIds: string[] = [];
  let user: User;
  let verifyAccessToken: { mockRestore: () => void } | undefined;
  const ids = { source: "", target: "", sourceSender: "", targetSender: "", draft: "" };

  const request = (path: string, init: { method: string; body?: unknown }) =>
    app.request(path, {
      method: init.method,
      headers: {
        authorization: "Bearer owner",
        "x-forwarded-for": uniqueCallerAddress(),
        "content-type": "application/json",
        "accept-language": "de",
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const shortIdOf = async (table: "mailboxes" | "sender_identities" | "drafts", id: string) =>
    (await sql<{ short_id: string }[]>`SELECT short_id FROM ${sql(`mail.${table}`)} WHERE id = ${id}::uuid`)[0]!.short_id;

  beforeAll(async () => {
    const [row] = await sql<{ id: string; uid: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${`mail-move-api-${suffix}`}, 'local', 'user', 'Owner')
      RETURNING id, uid`;
    user = {
      id: row!.id,
      uid: row!.uid,
      roles: ["user"],
      provider: "local",
      profile: "user",
      givenname: row!.uid,
      sn: "Test",
      displayName: row!.uid,
      mail: `${row!.uid}@example.test`,
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    };
    verifyAccessToken = spyOn(oauthTokens, "verifyAccessToken").mockImplementation(async (token: string) =>
      token === "owner" ? { kind: "user", payload: {}, user, scopes: ["read", "write"] } : null,
    );
    const context: MailRequestContext = { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } };
    for (const name of ["source", "target"] as const) {
      const mailbox = await createMailbox(context, { name: `Move API ${name} ${suffix}` });
      if (!mailbox.ok) throw new Error(mailbox.error.message);
      mailboxIds.push(mailbox.data.id);
    }
    const [sourceSender, targetSender] = await Promise.all(
      mailboxIds.map(async (mailboxId) => {
        const [created] = await sql<{ id: string }[]>`
          INSERT INTO mail.sender_identities (short_id, mailbox_id, label, display_name, from_address, automation_policy, status)
          VALUES (${newShortId()}, ${mailboxId}::uuid, 'Sender', 'Sender', ${`sender-${newShortId()}@example.test`}, 'disabled', 'verified')
          RETURNING id`;
        return created!.id;
      }),
    );
    const [draft] = await sql<{ id: string }[]>`
      INSERT INTO mail.drafts (short_id, mailbox_id, sender_identity_id, author_kind, author_id, last_editor_kind, last_editor_id,
        to_addresses, cc_addresses, bcc_addresses, subject, body_markdown, edit_mode)
      VALUES (${newShortId()}, ${mailboxIds[0]}::uuid, ${sourceSender}::uuid, 'user', ${user.id}::uuid, 'user', ${user.id}::uuid,
        '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 'Moving', 'Body', 'lock')
      RETURNING id`;
    ids.source = await shortIdOf("mailboxes", mailboxIds[0]!);
    ids.target = await shortIdOf("mailboxes", mailboxIds[1]!);
    ids.sourceSender = await shortIdOf("sender_identities", sourceSender!);
    ids.targetSender = await shortIdOf("sender_identities", targetSender!);
    ids.draft = await shortIdOf("drafts", draft!.id);
  });
  afterAll(async () => {
    verifyAccessToken?.mockRestore();
    const access = await sql<{ access_id: string }[]>`
      SELECT access_id FROM mail.mailbox_access WHERE mailbox_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${mailboxIds}::jsonb))`;
    await sql`DELETE FROM mail.mailboxes WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${mailboxIds}::jsonb))`;
    await sql`DELETE FROM auth.access WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${access.map((x) => x.access_id)}::jsonb))`;
    await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
  });

  test("the From picker reads every writable sender with public IDs, and the move answers in the target mailbox", async () => {
    const senders = await request("/sender-identities", { method: "GET" });
    expect(senders.status).toBe(200);
    const listed = ((await senders.json()) as { items: { id: string; mailboxId: string; mailboxName: string }[] }).items;
    expect(listed.filter((item) => [ids.source, ids.target].includes(item.mailboxId)).map((item) => item.mailboxId)).toEqual([
      ids.source,
      ids.target,
    ]);
    expect(listed).toContainEqual(expect.objectContaining({ id: ids.targetSender, mailboxName: `Move API target ${suffix}` }));

    const path = `/mailboxes/${ids.source}/drafts/${ids.draft}/move`;
    // A sender is resolved in the target mailbox: the target's sender does not exist in the source.
    const foreign = await request(path, {
      method: "POST",
      body: { targetMailboxId: ids.source, targetSenderIdentityId: ids.targetSender, expectedRevision: 1 },
    });
    expect(foreign.status).toBe(404);
    const refused = await request(path, {
      method: "POST",
      body: { targetMailboxId: ids.source, targetSenderIdentityId: ids.sourceSender, expectedRevision: 1 },
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "DRAFT_MOVE_NOT_ALLOWED", reason: "same_mailbox" });

    // The same request twice, as after a lost response: the repeat finds the draft in the target and answers the same.
    for (const attempt of [1, 2]) {
      const moved = await request(path, {
        method: "POST",
        body: { targetMailboxId: ids.target, targetSenderIdentityId: ids.targetSender, expectedRevision: 1 },
      });
      expect({ attempt, status: moved.status }).toEqual({ attempt, status: 200 });
      expect(await moved.json()).toMatchObject({ id: ids.draft, mailboxId: ids.target, senderIdentityId: ids.targetSender, revision: 2 });
    }
    const opened = await request(`/mailboxes/${ids.target}/drafts/${ids.draft}`, { method: "GET" });
    expect(opened.status).toBe(200);
  });
});
