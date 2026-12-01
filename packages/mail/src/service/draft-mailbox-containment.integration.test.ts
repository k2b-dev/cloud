import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import type { Result } from "@k2b/stdlib";
import * as Y from "yjs";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess, requireMailboxPermission } from "./access";
import * as integrations from "./app-integrations";
import type { MailRequestContext } from "./auth";
import { createResponseDraft } from "./calendar-invitations";
import { lockDraftDocumentInTransaction, readDraftDocument } from "./draft-documents";
import * as leases from "./draft-leases";
import * as drafts from "./drafts";
import { createMailbox, updateMailbox } from "./mailboxes";
import { storeReadableBlob } from "./message-blobs";

const suite = suiteFor("database", "nats");
const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const at = "2026-11-01T12:00:00.000Z";
const subject = "Mailbox-specific fixture subject";
const body = "Mailbox-specific fixture body";

suite("Mail draft reads and writes stay within the requested mailbox", () => {
  const users: string[] = [];
  const mailboxes: string[] = [];
  const blobs: string[] = [];
  let owner: MailRequestContext;
  let writer: MailRequestContext;
  let requested: string;
  let other: string;
  let requestedSender: string;
  let otherSender: string;

  const user = async (label: string): Promise<MailRequestContext> => {
    const uid = `draft-containment-${newShortId()}`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${uid}, 'local', 'user', ${label}, ${`${uid}@example.test`}) RETURNING id`;
    if (!row) throw new Error("Missing fixture user");
    users.push(row.id);
    return {
      actor: {
        kind: "user",
        user: {
          id: row.id,
          uid,
          provider: "local",
          profile: "user",
          roles: ["user"],
          displayName: label,
          givenname: label,
          sn: "Fixture",
          mail: `${uid}@example.test`,
          avatarHash: null,
          accountExpires: null,
          lastLoginLocal: null,
          ipa: null,
          memberofGroup: [],
          memberofGroupIds: [],
          manages: [],
          managesGroupIds: [],
        },
      },
      accessSubject: { type: "user", userId: row.id },
    };
  };
  const sender = async (mailboxId: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO mail.sender_identities
      (short_id, mailbox_id, label, display_name, from_address, automation_policy, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Fixture sender', 'Fixture sender',
        ${`${newShortId()}@example.test`}, 'disabled', 'verified') RETURNING id`;
    if (!row) throw new Error("Missing fixture sender");
    return row.id;
  };
  const draft = async (mailboxId = other, editMode = "lock") => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO mail.drafts
      (short_id, mailbox_id, sender_identity_id, author_kind, author_id, last_editor_kind, last_editor_id,
        subject, body_markdown, edit_mode, consolidated_count)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${mailboxId === requested ? requestedSender : otherSender}::uuid,
        'user', ${users[0]}::uuid, 'user', ${users[0]}::uuid, ${subject}, ${body}, ${editMode}, 2) RETURNING id`;
    if (!row) throw new Error("Missing fixture draft");
    return row.id;
  };
  const snapshot = async (draftId: string) => {
    const [row] = await sql<{ row: Record<string, unknown>; attachments: Record<string, unknown>[] }[]>`
      SELECT to_jsonb(d) AS row,
        (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.position, a.id), '[]'::jsonb)
          FROM mail.draft_attachments a WHERE a.draft_id = d.id) AS attachments
      FROM mail.drafts d WHERE d.id = ${draftId}::uuid`;
    if (!row) throw new Error("Missing draft snapshot");
    return row;
  };
  const moveToOther = (draftId: string) => sql`UPDATE mail.drafts
    SET mailbox_id = ${other}::uuid, sender_identity_id = ${otherSender}::uuid WHERE id = ${draftId}::uuid`;
  const noContent = (result: unknown) => {
    expect(JSON.stringify(result)).not.toContain(subject);
    expect(JSON.stringify(result)).not.toContain(body);
  };
  const notFound = (result: unknown) => {
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND", status: 404 } });
    noContent(result);
  };

  beforeAll(async () => {
    owner = await user("Fixture Lease Holder");
    writer = await user("Fixture Mailbox Writer");
    requested = value(await createMailbox(owner, { name: `Requested ${newShortId()}` })).id;
    mailboxes.push(requested);
    other = value(await createMailbox(owner, { name: `Other ${newShortId()}` })).id;
    mailboxes.push(other);
    value(await updateMailbox({ context: owner, mailboxId: requested, draftEditMode: "lock" }));
    value(await grantMailboxAccess({ context: owner, mailboxId: requested, principal: writer.accessSubject, permission: "write" }));
    value(await requireMailboxPermission(writer, requested, "write"));
    expect(await requireMailboxPermission(writer, other, "read")).toMatchObject({ ok: false });
    requestedSender = await sender(requested);
    otherSender = await sender(other);
  });
  afterAll(async () => {
    const grants = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access
      WHERE mailbox_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${mailboxes}::jsonb))`;
    await sql`DELETE FROM mail.mailboxes WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${mailboxes}::jsonb))`;
    await sql`DELETE FROM mail.message_part_blobs WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${blobs}::jsonb))`;
    for (const grant of grants) await sql`DELETE FROM auth.access WHERE id = ${grant.access_id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("an intent preview treats a draft in another mailbox as not found and leaves it unchanged", async () => {
    const draftId = await draft();
    const before = await snapshot(draftId);
    notFound(await drafts.previewDraftIntent({ context: writer, mailboxId: requested, draftId, expectedRevision: 1, intent: "reply" }));
    expect(await snapshot(draftId)).toEqual(before);
  });

  test("an intent switch treats a draft in another mailbox as not found and leaves it unchanged", async () => {
    const draftId = await draft();
    const before = await snapshot(draftId);
    notFound(await drafts.switchDraftIntent({ context: writer, mailboxId: requested, draftId, expectedRevision: 1, intent: "reply" }));
    expect(await snapshot(draftId)).toEqual(before);
  });

  test("an intent switch reads the draft within its mailbox again after the lease check", async () => {
    const draftId = await draft(requested);
    const requireLease = leases.requireDraftLeaseAvailable;
    let before: Awaited<ReturnType<typeof snapshot>> | undefined;
    const checked = spyOn(leases, "requireDraftLeaseAvailable").mockImplementation(async (params) => {
      const result = await requireLease(params);
      value(result);
      await moveToOther(draftId);
      before = await snapshot(draftId);
      return result;
    });
    try {
      notFound(await drafts.switchDraftIntent({ context: writer, mailboxId: requested, draftId, expectedRevision: 1, intent: "reply" }));
      expect(checked).toHaveBeenCalledTimes(1);
      if (!before) throw new Error("Expected a snapshot after the draft moved");
      expect(await snapshot(draftId)).toEqual(before);
    } finally {
      checked.mockRestore();
    }
  });

  test("consolidation acknowledgement leaves a draft and its count in the other mailbox unchanged", async () => {
    const draftId = await draft();
    const before = await snapshot(draftId);
    const result = await drafts.acknowledgeDraftConsolidation({ context: writer, mailboxId: requested, draftId });
    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT", status: 409 } });
    noContent(result);
    expect(await snapshot(draftId)).toEqual(before);
  });

  test("a lease check for another mailbox returns not found without the lease holder's name", async () => {
    const draftId = await draft();
    const target = { context: owner, mailboxId: other, draftId };
    const lease = value(await leases.acquireDraftLease(target));
    const before = await snapshot(draftId);
    try {
      const result = await leases.requireDraftLeaseAvailable({ context: writer, mailboxId: requested, draftId });
      notFound(result);
      expect(JSON.stringify(result)).not.toContain("Fixture Lease Holder");
      expect(await snapshot(draftId)).toEqual(before);
      expect(value(await leases.getDraftLease(target))?.holder.displayName).toBe("Fixture Lease Holder");
    } finally {
      value(await leases.releaseDraftLease({ ...target, token: lease.token }));
    }
  });

  test("an idempotent rest recovery reads its rest draft only while it stays in the requested mailbox", async () => {
    const draftId = await draft(requested, "shared");
    const target = { context: writer, mailboxId: requested, draftId };
    const base = value(await readDraftDocument(target));
    const frozen = await sql.begin(async (db) => {
      const handle = value(await lockDraftDocumentInTransaction({ ...target, db }));
      const saved = value(await handle.freeze({ generation: handle.generation }));
      await db`INSERT INTO mail.draft_document_freezes (draft_id, generation, revision, cursor, state)
        VALUES (${draftId}::uuid, ${saved.generation}::bigint, ${saved.revision}, ${saved.cursor}, ${Buffer.from(saved.state)})`;
      await db`UPDATE mail.drafts SET state = 'scheduled' WHERE id = ${draftId}::uuid`;
      return saved;
    });
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base.durable.state);
      doc.getText("codemirror").insert(0, "Retained device text. ");
      const request = { ...target, generation: frozen.generation, clientId: crypto.randomUUID(), state: Y.encodeStateAsUpdate(doc) };
      const first = value(await drafts.recoverDraftDocumentRest(request));
      if (first.status !== "recovered") throw new Error("Expected a separate rest draft");
      expect(first.draft.body).toBe(`Retained device text. ${body}`);
      expect(value(await drafts.recoverDraftDocumentRest(request))).toEqual(first);
      await moveToOther(first.draft.id);
      const before = await snapshot(first.draft.id);
      const result = await drafts.recoverDraftDocumentRest(request);
      notFound(result);
      expect(result).toMatchObject({ error: { message: "Rest draft not found" } });
      expect(JSON.stringify(result)).not.toContain("Retained device text.");
      expect(await snapshot(first.draft.id)).toEqual(before);
    } finally {
      doc.destroy();
    }
  });

  test("a calendar response does not attach to a draft that moved before the attachment transaction", async () => {
    const calendar = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
    const blob = await storeReadableBlob(Readable.from([Buffer.from(calendar)]));
    blobs.push(blob.id);
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${newShortId()}, ${requested}::uuid, 'Fixture event', ${at}) RETURNING id`;
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${requested}::uuid, ${`<${newShortId()}@example.test>`}, 'Fixture event', ${at},
        ${blob.byteLength}, ${blob.contentHash}, 'complete') RETURNING id`;
    if (!conversation || !message) throw new Error("Missing calendar message fixture");
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversation.id}::uuid, ${message.id}::uuid, 0, 'headers')`;
    const [part] = await sql<{ id: string }[]>`INSERT INTO mail.message_parts
      (message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status)
      VALUES (${message.id}::uuid, '1', 'text/calendar', 'attachment', 'fixture.ics', ${blob.byteLength}, ${blob.id}::uuid, 'complete')
      RETURNING id`;
    if (!part) throw new Error("Missing calendar part fixture");
    await sql`INSERT INTO mail.attachments (short_id, message_id, part_id, filename, content_type, disposition, size_bytes, blob_id)
      VALUES (${newShortId()}, ${message.id}::uuid, ${part.id}::uuid, 'fixture.ics', 'text/calendar', 'attachment', ${blob.byteLength}, ${blob.id}::uuid)`;
    const imported = spyOn(integrations, "importCalendarInvitation").mockResolvedValue({
      ok: true,
      data: { itemId: "Event1", spaceId: "Space1", href: "/spaces/Space1/Event1", outcome: "created" },
    });
    const prepared = spyOn(integrations, "buildCalendarInvitationResponse").mockResolvedValue({
      ok: true,
      data: { to: { name: "Fixture organizer", address: "organizer@example.test" }, subject, body, calendar },
    });
    const materialize = drafts.materializeDraftSeed;
    let movedId: string | undefined;
    let before: Awaited<ReturnType<typeof snapshot>> | undefined;
    const created = spyOn(drafts, "materializeDraftSeed").mockImplementation(async (params) => {
      const result = await materialize(params);
      const current = value(result);
      movedId = current.id;
      await moveToOther(current.id);
      before = await snapshot(current.id);
      return result;
    });
    try {
      const result = await createResponseDraft({
        context: writer,
        mailboxId: requested,
        messageId: message.id,
        participationStatus: "accepted",
        idempotencyKey: crypto.randomUUID(),
        spaceId: "Space1",
        request: {},
      });
      expect(created).toHaveBeenCalledTimes(1);
      expect(movedId).toBeDefined();
      if (!movedId) throw new Error("Expected the response draft to move");
      expect(result).toMatchObject({ ok: false, error: { status: 500 } });
      noContent(result);
      if (!before) throw new Error("Expected a snapshot after the response draft moved");
      expect(await snapshot(movedId)).toEqual(before);
    } finally {
      created.mockRestore();
      prepared.mockRestore();
      imported.mockRestore();
    }
  });
});
