import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { listMailboxes, writableMailboxForNewMail } from "./mailboxes";

suiteFor("database")("writable mailbox for new mail", () => {
  const mailboxIds = Array.from({ length: 204 }, () => crypto.randomUUID());
  const shortIds = mailboxIds.map(() => newShortId());
  const firstWritableId = mailboxIds[1]!;
  const olderWritableId = mailboxIds[0]!;
  const assignedId = mailboxIds.at(-1)!;
  const readOnlyId = mailboxIds.at(-2)!;
  const accessIds: string[] = [];
  let context: MailRequestContext;
  let userId = "";

  beforeAll(async () => {
    const uid = `writable-mailbox-${crypto.randomUUID()}`;
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${uid}, 'local', 'user', 'Mailbox chooser', ${`${uid}@example.test`}) RETURNING id
    `;
    if (!row) throw new Error("Missing writable-mailbox person");
    userId = row.id;
    const user = {
      id: userId,
      uid,
      provider: "local",
      profile: "user",
      displayName: "Mailbox chooser",
      givenname: "Mailbox",
      sn: "Chooser",
      mail: `${uid}@example.test`,
      roles: ["user"],
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    } satisfies User;
    context = { actor: { kind: "user", user }, accessSubject: { type: "user", userId } };
    await sql`
      INSERT INTO mail.mailboxes (id, short_id, name, created_at, updated_at)
      SELECT item.id, item.short_id, 'Invented mailbox ' || item.position,
        '2026-01-01T00:00:00Z'::timestamptz,
        '2026-01-01T00:00:00Z'::timestamptz + item.position * interval '1 minute'
      FROM unnest(${mailboxIds}::uuid[], ${shortIds}::text[]) WITH ORDINALITY AS item(id, short_id, position)
    `;
    const grants = await sql<{ id: string; permission: string }[]>`
      INSERT INTO auth.access (user_id, permission)
      VALUES (${userId}::uuid, 'read'), (${userId}::uuid, 'write'), (${userId}::uuid, 'admin')
      RETURNING id, permission
    `;
    accessIds.push(...grants.map((grant) => grant.id));
    const read = grants.find((grant) => grant.permission === "read")!;
    const write = grants.find((grant) => grant.permission === "write")!;
    const admin = grants.find((grant) => grant.permission === "admin")!;
    await sql`
      INSERT INTO mail.mailbox_access (mailbox_id, access_id)
      SELECT item.id,
        CASE WHEN item.id = ${firstWritableId}::uuid THEN ${write.id}::uuid
          WHEN item.id = ${olderWritableId}::uuid THEN ${admin.id}::uuid ELSE ${read.id}::uuid END
      FROM unnest(${mailboxIds.slice(0, -1)}::uuid[]) item(id)
    `;
    await sql`INSERT INTO mail.mailbox_assigned_access (mailbox_id, access_id) VALUES (${assignedId}::uuid, ${write.id}::uuid)`;
  });

  afterAll(async () => {
    await sql`DELETE FROM mail.mailboxes WHERE id = ANY(${mailboxIds}::uuid[])`;
    if (accessIds.length) await sql`DELETE FROM auth.access WHERE id = ANY(${accessIds}::uuid[])`;
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("finds the first mailbox-wide writer beyond the first 200 readable mailboxes", async () => {
    const page = unwrap(await listMailboxes(context, 200));
    expect(page).toHaveLength(200);
    expect(page.every((mailbox) => mailbox.id !== firstWritableId && mailbox.id !== olderWritableId)).toBe(true);
    expect(await writableMailboxForNewMail(context, readOnlyId)).toEqual({ ok: true, data: { id: firstWritableId } });
    expect(await writableMailboxForNewMail(context, null)).toEqual({ ok: true, data: { id: firstWritableId } });
  });

  test("prefers a writable mailbox and skips an assigned-only writer", async () => {
    expect(await writableMailboxForNewMail(context, olderWritableId)).toEqual({ ok: true, data: { id: olderWritableId } });
    expect(await writableMailboxForNewMail(context, assignedId)).toEqual({ ok: true, data: { id: firstWritableId } });
  });

  test("returns null when the person's remaining grants cannot start new mail", async () => {
    await sql`DELETE FROM mail.mailbox_access WHERE mailbox_id = ANY(${[olderWritableId, firstWritableId]}::uuid[])`;
    expect(await writableMailboxForNewMail(context, firstWritableId)).toEqual({ ok: true, data: null });
  });
});
