import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { captureTableAction, fromBase64, toBase64 } from "@k2b/cloud/shared-text";
import type { Result } from "@k2b/stdlib";
import { findTables, gridLine, inspectTableStructure } from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { prepareDraftSendBinding } from "../../test/fixtures/draft-send";
import { draftContentInputSchema } from "../contracts";
import { newShortId } from "../lib/short-id";
import { migrate } from "../migrate";
import * as access from "./access";
import type { MailRequestContext } from "./auth";
import { sha256Json } from "./canonical";
import { createActorCommand } from "./commands";
import { reviewDraftComposeSafety } from "./compose-safety";
import { createComposeTemplate } from "./compose-templates";
import * as revisionBase from "./draft-document-revision";
import { mailDraftRoom } from "./draft-document-room";
import { draftDocumentSnapshots } from "./draft-document-snapshots";
import * as documentService from "./draft-documents";
import { acceptDraftDocumentUpdate, lockDraftDocumentInTransaction, mailDraftDocumentLog, readDraftDocument } from "./draft-documents";
import { draftProviderContentSchema } from "./draft-provider-mime";
import { queueDraftProjectionInTransaction } from "./draft-provider-projection";
import { applyDraftTableAction } from "./draft-table-actions";
import {
  createDeliveryRecoveryDraft,
  createDraft,
  deriveDraftFromMessage,
  discardDraft,
  __test as draftInternals,
  getDraft,
  listDraftFolder,
  listDraftRecoveryCopies,
  listDrafts,
  materializeDraftSeed,
  persistDraftDocument,
  prepareDraftSeed,
  recoverDraftDocumentRest,
  removeDraftAttachment,
  restoreDraftRecoveryCopy,
  updateDraft,
} from "./drafts";
import { localizeMailError } from "./error-messages";
import { mailLive } from "./live";
import { createMailbox, getMailbox, updateMailbox } from "./mailboxes";
import { storeReadableBlob } from "./message-blobs";
import { cancelScheduledSend } from "./scheduled-sends";
import { loadSendContent } from "./send-content";

const suite = suiteFor("database", "nats");
const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const table = "| A | B |\n| --- | --- |\n| one | two |";
suite("Mail document lifecycle boundaries", () => {
  const extraUsers: string[] = [];
  const blobs: string[] = [];
  let context: MailRequestContext;
  let userId: string;
  let mailboxId: string;
  let senderId: string;
  let senderShortId: string;
  let otherWriter: MailRequestContext;
  beforeAll(async () => {
    await migrate();
    const suffix = newShortId();
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`draft-life-${suffix}`}, 'local', 'user', 'Draft Writer', ${`${suffix}@example.test`}) RETURNING id`;
    if (!user) throw new Error("Missing fixture user");
    userId = user.id;
    context = {
      actor: {
        kind: "user",
        user: {
          id: userId,
          uid: `draft-life-${suffix}`,
          provider: "local",
          profile: "user",
          roles: ["user"],
          displayName: "Draft Writer",
          givenname: "Draft",
          sn: "Writer",
          mail: `${suffix}@example.test`,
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
      accessSubject: { type: "user", userId },
    };
    mailboxId = value(await createMailbox(context, { name: `Draft lifecycle ${suffix}`, description: "Fictional fixture" })).id;
    value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
    const [sender] = await sql<{ id: string; short_id: string }[]>`INSERT INTO mail.sender_identities
      (short_id, mailbox_id, label, display_name, from_address, automation_policy, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Writer', 'Writer', 'writer@example.test', 'disabled', 'verified') RETURNING id, short_id`;
    if (!sender) throw new Error("Missing fixture sender");
    senderId = sender.id;
    senderShortId = sender.short_id;
    await prepareDraftSendBinding(mailboxId, senderId);
    const [other] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`draft-life-other-${suffix}`}, 'local', 'user', 'Other Writer', ${`other-${suffix}@example.test`}) RETURNING id`;
    if (!other || context.actor.kind !== "user") throw new Error("Missing other writer");
    extraUsers.push(other.id);
    otherWriter = {
      actor: { kind: "user", user: { ...context.actor.user, id: other.id, uid: `draft-life-other-${suffix}` } },
      accessSubject: { type: "user", userId: other.id },
    };
    value(await access.grantMailboxAccess({ context, mailboxId, principal: otherWriter.accessSubject, permission: "write" }));
  });
  afterAll(async () => {
    if (mailboxId) {
      const grants = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      for (const row of grants) await sql`DELETE FROM auth.access WHERE id = ${row.access_id}::uuid`;
    }
    for (const id of blobs) await sql`DELETE FROM mail.message_part_blobs WHERE id = ${id}::uuid`;
    for (const id of extraUsers) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });
  const draft = async (body = table) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO mail.drafts
      (short_id, mailbox_id, sender_identity_id, author_kind, author_id, last_editor_kind, last_editor_id, subject, body_markdown, edit_mode, to_addresses)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${senderId}::uuid, 'user', ${userId}::uuid, 'user', ${userId}::uuid, 'Shared draft', ${body}, 'shared', ${[{ address: "recipient@example.test" }]}::jsonb) RETURNING id`;
    if (!row) throw new Error("Missing fixture draft");
    return { context, mailboxId, draftId: row.id };
  };
  const freeze = async (target: Awaited<ReturnType<typeof draft>>) =>
    sql.begin(async (db) => {
      const handle = value(await lockDraftDocumentInTransaction({ ...target, db }));
      const frozen = value(await handle.freeze({ generation: handle.generation }));
      await db`INSERT INTO mail.draft_document_freezes (draft_id,generation,revision,cursor,state)
      VALUES (${target.draftId}::uuid,${frozen.generation}::bigint,${frozen.revision},${frozen.cursor},${Buffer.from(frozen.state)})`;
      await db`UPDATE mail.drafts SET state='scheduled' WHERE id=${target.draftId}::uuid`;
      return frozen;
    });

  const review = async (target: Awaited<ReturnType<typeof draft>>) => {
    const current = value(await readDraftDocument(target));
    return value(await reviewDraftComposeSafety({ ...target, expectedRevision: current.revision }));
  };
  const send = (target: Awaited<ReturnType<typeof draft>>, checked: Awaited<ReturnType<typeof review>>, revision = checked.revision) =>
    createActorCommand({
      context: target.context,
      mailboxId,
      input: {
        kind: "send",
        draftId: target.draftId,
        senderIdentityId: senderId,
        expectedDraftRevision: revision,
        expectedContentHash: checked.contentHash,
        undoSeconds: 60,
        idempotencyKey: crypto.randomUUID(),
        safetyApproval: { revision: checked.revision, fingerprint: checked.fingerprint, warningIds: checked.warnings.map((w) => w.id) },
      },
    });
  const nothingQueued = async (draftId: string) => {
    expect(await sql`SELECT 1 FROM mail.commands WHERE target->>'draftId' = ${draftId}`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM mail.outbox_submissions WHERE draft_id = ${draftId}::uuid`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM mail.draft_document_freezes WHERE draft_id = ${draftId}::uuid`).toHaveLength(0);
  };

  test("only an admin can select shared editing, and the retention gate refuses activation without changing settings", async () => {
    expect(value(await getMailbox(context, mailboxId)).draftEditMode).toBe("lock");
    expect(await updateMailbox({ context: otherWriter, mailboxId, draftEditMode: "shared" })).toMatchObject({
      ok: false,
      error: { status: 403 },
    });
    expect(await documentService.sharedDraftsSupported()).toBe(false);
    expect(await updateMailbox({ context, mailboxId, draftEditMode: "shared", name: "Must roll back" })).toMatchObject({
      ok: false,
      error: { status: 409, code: "SHARED_DRAFTS_UNSUPPORTED" },
    });
    expect(value(await getMailbox(context, mailboxId))).toMatchObject({ draftEditMode: "lock" });
    expect(value(await getMailbox(context, mailboxId)).name).not.toBe("Must roll back");
  });

  test("creation and seed materialization read the setting; rollback changes only new drafts and preserves retries", async () => {
    const publicInput = draftContentInputSchema.parse({
      senderIdentityId: senderShortId,
      to: [{ address: "recipient@example.test" }],
      body: "Created body",
    });
    // The transport validates short IDs; the service receives resolved internal IDs.
    const input = { ...publicInput, senderIdentityId: senderId };
    const locked = value(await createDraft({ context, mailboxId, input }));
    expect(locked.editMode).toBe("lock");
    const seed = value(await prepareDraftSeed({ context, mailboxId, origin: { kind: "compose", input } }));
    const supported = spyOn(documentService, "sharedDraftsSupported").mockResolvedValue(true);
    try {
      expect(value(await updateMailbox({ context, mailboxId, draftEditMode: "shared" })).draftEditMode).toBe("shared");
      expect(
        await sql`SELECT 1 FROM audit.events WHERE action='mail.mailbox.update'
        AND target_id=${mailboxId} AND metadata->'changed' ? 'draftEditMode'`,
      ).not.toHaveLength(0);
      const shared = value(await createDraft({ context, mailboxId, input }));
      expect(shared.editMode).toBe("shared");
      const materialization = { context, mailboxId, input: { idempotencyKey: seed.id, origin: seed.origin, draft: seed.content } };
      const materialized = value(await materializeDraftSeed(materialization));
      expect(materialized.editMode).toBe("shared");
      expect(value(await getDraft(context, mailboxId, locked.id)).editMode).toBe("lock");
      value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
      expect(value(await createDraft({ context, mailboxId, input })).editMode).toBe("lock");
      expect(value(await materializeDraftSeed(materialization))).toMatchObject({ id: materialized.id, editMode: "shared" });
      const target = { context, mailboxId, draftId: shared.id };
      const base = value(await readDraftDocument(target));
      const local = new Y.Doc();
      try {
        Y.applyUpdate(local, base.durable.state);
        local.getText("codemirror").insert(0, "After rollback ");
        expect(
          value(
            await acceptDraftDocumentUpdate({
              ...target,
              generation: base.generation,
              baseCursor: base.durable.cursor,
              update: Y.encodeStateAsUpdate(local),
            }),
          ).status,
        ).toBe("accepted");
        expect(value(await persistDraftDocument({ ...target, generation: base.generation })).durable.content.body).toBe(
          "After rollback Created body",
        );
      } finally {
        local.destroy();
      }
    } finally {
      supported.mockRestore();
      value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
    }
  });

  test("an empty compose wakes Drafts and both writers edit the same document before it has recipients or a thread", async () => {
    const supported = spyOn(documentService, "sharedDraftsSupported").mockResolvedValue(true);
    const editors = [new Y.Doc(), new Y.Doc()];
    try {
      value(await updateMailbox({ context, mailboxId, draftEditMode: "shared" }));
      const input = {
        ...draftContentInputSchema.parse({ senderIdentityId: senderShortId, intent: "new", to: [], subject: "", body: "" }),
        senderIdentityId: senderId,
      };
      const seed = value(await prepareDraftSeed({ context, mailboxId, origin: { kind: "compose", input } }));
      const request = { context, mailboxId, input: { idempotencyKey: seed.id, origin: seed.origin, draft: seed.content } };
      const wake = spyOn(mailLive, "wake");
      const create = async () => {
        try {
          const created = value(await materializeDraftSeed(request));
          expect(wake).toHaveBeenCalled();
          return created;
        } finally {
          wake.mockRestore();
        }
      };
      const created = await create();
      expect(created).toMatchObject({ editMode: "shared", conversationId: null, subject: "", to: [] });
      expect(value(await materializeDraftSeed(request)).id).toBe(created.id);
      const visible = value(await listDraftFolder({ context: otherWriter, mailboxId }));
      expect(visible.items.filter((item) => item.id === created.id)).toHaveLength(1);
      const targets = [context, otherWriter].map((writer) => ({ context: writer, mailboxId, draftId: created.id }));
      const bases = await Promise.all(targets.map(async (target) => value(await readDraftDocument(target))));
      expect(bases[0]!.generation).toBe(bases[1]!.generation);
      for (const [index, editor] of editors.entries()) {
        editor.clientID = 100 + index;
        Y.applyUpdate(editor, bases[index]!.durable.state);
        editor.getText("codemirror").insert(0, index === 0 ? "A" : "B");
      }
      await Promise.all(
        targets.map(async (target, index) => {
          const base = bases[index]!;
          expect(
            value(
              await acceptDraftDocumentUpdate({
                ...target,
                generation: base.generation,
                baseCursor: base.durable.cursor,
                update: Y.encodeStateAsUpdate(editors[index]!),
              }),
            ).status,
          ).toBe("accepted");
        }),
      );
      for (const target of targets) {
        expect(value(await readDraftDocument(target)).durable.content.body).toBe("AB");
      }
    } finally {
      for (const editor of editors) editor.destroy();
      supported.mockRestore();
      value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
    }
  });

  test("derived user drafts inherit shared editing", async () => {
    const supported = spyOn(documentService, "sharedDraftsSupported").mockResolvedValue(true);
    try {
      value(await updateMailbox({ context, mailboxId, draftEditMode: "shared" }));
      const [source] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
        (short_id, mailbox_id, message_id, subject, plain_text, hydration_status, internal_date, content_hash)
        VALUES (${newShortId()}, ${mailboxId}::uuid, '<shared-source@example.test>', 'Source', 'Original source', 'complete',
          '2026-01-01T00:00:00Z', ${"b".repeat(64)}) RETURNING id`;
      if (!source) throw new Error("Missing derivation source");
      const derived = value(
        await deriveDraftFromMessage({
          context,
          mailboxId,
          messageId: source.id,
          input: { kind: "edit_as_new", senderIdentityId: senderId, includeAttachments: false, idempotencyKey: crypto.randomUUID() },
        }),
      );
      expect(derived.editMode).toBe("shared");
    } finally {
      supported.mockRestore();
      value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
    }
  });

  test("delivery recovery inherits the setting when materialized and keeps that mode on idempotent retry after rollback", async () => {
    const target = await draft("Ambiguous delivery");
    const command = value(await send(target, await review(target)));
    const [outbox] = await sql<{ id: string }[]>`SELECT id FROM mail.outbox_submissions WHERE command_id=${command.id}::uuid`;
    if (!outbox) throw new Error("Missing ambiguous delivery");
    await sql`UPDATE mail.outbox_submissions SET state='unknown', last_error_code='AMBIGUOUS_SMTP_OUTCOME' WHERE id=${outbox.id}::uuid`;
    const supported = spyOn(documentService, "sharedDraftsSupported").mockResolvedValue(true);
    try {
      value(await updateMailbox({ context, mailboxId, draftEditMode: "shared" }));
      const request = {
        context,
        mailboxId,
        deliveryId: outbox.id,
        input: { recipientMode: "all" as const, includeAttachments: false, idempotencyKey: crypto.randomUUID() },
      };
      const recovered = value(await createDeliveryRecoveryDraft(request));
      expect(recovered).toMatchObject({ body: "Ambiguous delivery", editMode: "shared", state: "draft" });
      value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
      expect(value(await createDeliveryRecoveryDraft(request))).toMatchObject({ id: recovered.id, editMode: "shared" });
    } finally {
      supported.mockRestore();
      value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
    }
  });

  test.each(["same", "new"] as const)(
    "API replacement with %s recipient remains readable and sends without another content revision",
    async (recipient) => {
      const address = recipient === "same" ? "recipient@example.test" : "replacement@example.test";
      const target = await draft("Original reply");
      const signature = value(
        await createComposeTemplate({
          context,
          mailboxId,
          input: {
            kind: "signature",
            scope: "mailbox",
            name: `Reply signature ${recipient}`,
            shortcut: `api_reply_${recipient}`,
            body: "Regards",
          },
        }),
      );
      const [source] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, plain_text, hydration_status, internal_date, content_hash)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<api-reply-${recipient}@example.test>`}, 'Original', 'Original message',
        'complete', '2026-01-01T00:00:00Z', ${(recipient === "same" ? "e" : "f").repeat(64)}) RETURNING id`;
      const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, participant_summary, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Original', 'recipient@example.test', '2026-01-01T00:00:00Z') RETURNING id`;
      if (!source || !conversation) throw new Error("Missing reply source");
      await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversation.id}::uuid, ${source.id}::uuid, 1, 'headers')`;
      await sql`UPDATE mail.drafts SET intent = 'reply', signature_template_id = ${signature.id}::uuid, source_message_id = ${source.id}::uuid,
      conversation_id = ${conversation.id}::uuid,
      to_addresses = ${[{ name: "Recipient", address: "recipient@example.test" }]}::jsonb
      WHERE id = ${target.draftId}::uuid`;
      const original = value(await getDraft(context, mailboxId, target.draftId));
      const peer = { ...target, context: otherWriter };
      const opened = value(await readDraftDocument(peer));
      expect(opened.durable.content.body).toBe("Original reply");
      const updated = value(
        await updateDraft({
          ...target,
          expectedRevision: original.revision,
          input: {
            senderIdentityId: senderId,
            signatureTemplateId: original.signatureTemplateId,
            to: [{ address }],
            cc: original.cc,
            bcc: original.bcc,
            subject: original.subject,
            body: "Updated reply",
            format: "plain",
          },
        }),
      );
      expect(updated.revision).toBe(original.revision + 1);
      expect(updated.generation).toBe(original.generation);
      expect(value(await getDraft(context, mailboxId, target.draftId))).toMatchObject({
        revision: updated.revision,
        body: "Updated reply",
        to: [{ address, name: null }],
      });
      const reopened = value(await readDraftDocument(peer));
      expect(reopened.generation).toBe(opened.generation);
      expect(reopened.durable.content).toMatchObject({ body: "Updated reply", to: [{ address }] });
      const checked = await review(target);
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await send(target, { ...checked, contentHash: "0".repeat(64) })).toMatchObject({
          ok: false,
          error: { code: "SEND_CONTENT_CHANGED", status: 409 },
        });
        expect(value(await getDraft(context, mailboxId, target.draftId)).revision).toBe(updated.revision);
        await nothingQueued(target.draftId);
      }
      const sent = await send(target, checked);
      expect(sent).toMatchObject({ ok: true });
      const [stored] =
        await sql`SELECT revision::int AS revision, state, doc_history_complete FROM mail.drafts WHERE id = ${target.draftId}::uuid`;
      expect(stored).toMatchObject({ revision: updated.revision, state: "scheduled", doc_history_complete: true });
    },
  );

  test("a failed send after snapshot commit reports its retained lease without changing marker-only content", async () => {
    const target = await draft("Keep this reply");
    const checked = await review(target);
    const before = value(await getDraft(context, mailboxId, target.draftId));
    const flush = draftDocumentSnapshots.flushNow;
    const failure = spyOn(draftDocumentSnapshots, "flushNow").mockImplementationOnce(async (...args) => {
      await flush(...args);
      throw new Error("Fixture failure after snapshot commit");
    });
    try {
      const rejected = await send(target, checked);
      expect(rejected).toMatchObject({ ok: false, error: { code: "DRAFT_DOCUMENT_UNAVAILABLE", status: 503 } });
      if (rejected.ok) throw new Error("The failed freeze queued a send");
      expect(localizeMailError(rejected.error, "de").message).toContain("bis zu einer Minute");
      const after = value(await getDraft(context, mailboxId, target.draftId));
      expect(after).toMatchObject({ body: before.body, revision: before.revision, state: "draft" });
      const authority = mailDraftDocumentLog.lifecycle;
      if (!authority) throw new Error("Missing draft lifecycle authority");
      const lease = await authority.get(target.draftId);
      expect(lease?.value.state).toBe("frozen");
      if (lease?.value.state !== "frozen" || !lease.value.freezeCursor) throw new Error("Missing committed freeze marker");
      expect(await send(target, checked)).toMatchObject({ ok: false, error: { code: "DOCUMENT_FROZEN", status: 409 } });
      expect(value(await getDraft(context, mailboxId, target.draftId)).revision).toBe(before.revision);
      await nothingQueued(target.draftId);
      const persistedCursor = value(await readDraftDocument(target)).durable.cursor;
      if (!persistedCursor) throw new Error("Missing persisted freeze coverage");
      expect(mailDraftDocumentLog.topic().cursorSequence(persistedCursor)).toBeGreaterThanOrEqual(
        mailDraftDocumentLog.topic().cursorSequence(lease.value.freezeCursor),
      );
      // Release only this fixture's owned token after checking the real blocked retry.
      await mailDraftRoom.thaw(target.draftId, { freezeCursor: lease.value.freezeCursor });
    } finally {
      failure.mockRestore();
    }
    expect(await send(target, checked)).toMatchObject({ ok: true });
  });

  test("two writers sending the same reviewed draft concurrently queue exactly one delivery", async () => {
    const first = await draft("One shared message");
    const second = { ...first, context: otherWriter };
    const [a, b] = await Promise.all([review(first), review(second)]);
    const results = await Promise.all([send(first, a), send(second, b)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await sql`SELECT 1 FROM mail.commands WHERE target->>'draftId' = ${first.draftId}`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM mail.outbox_submissions WHERE draft_id = ${first.draftId}::uuid`).toHaveLength(1);
  });

  test("two editors in the same second cannot send a previously reviewed body, even with the current revision", async () => {
    const target = await draft("Base");
    const checked = await review(target);
    const base = value(await readDraftDocument(target));
    const editors = [new Y.Doc(), new Y.Doc()];
    try {
      for (const [index, editor] of editors.entries()) {
        editor.clientID = 100 + index;
        Y.applyUpdate(editor, base.durable.state);
      }
      const clock = spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T12:00:00Z"));
      try {
        editors[0]!.getText("codemirror").insert(0, "A ");
        editors[1]!.getText("codemirror").insert(4, " B");
      } finally {
        clock.mockRestore();
      }
      for (const editor of editors) {
        expect(
          value(
            await acceptDraftDocumentUpdate({
              ...target,
              generation: base.generation,
              baseCursor: base.durable.cursor,
              update: Y.encodeStateAsUpdate(editor),
            }),
          ).status,
        ).toBe("accepted");
      }
      const current = value(await readDraftDocument(target));
      expect(current.durable.content.body).toBe("A Base B");
      expect(await send(target, checked, current.revision)).toMatchObject({
        ok: false,
        error: { code: "SEND_CONTENT_CHANGED", status: 409 },
      });
      expect(await send(target, checked)).toMatchObject({ ok: false, error: { code: "CONFLICT", status: 409 } });
      await nothingQueued(target.draftId);
    } finally {
      for (const editor of editors) editor.destroy();
    }
  });

  test.each(["headers", "attachment"] as const)("a concurrent %s change invalidates the reviewed send content", async (change) => {
    const target = await draft("Reviewed body");
    let attachmentId: string | null = null;
    if (change === "attachment") {
      const blob = await storeReadableBlob(Readable.from([Buffer.from("Concurrent attachment fixture")]));
      blobs.push(blob.id);
      const [attachment] = await sql<{ id: string }[]>`INSERT INTO mail.draft_attachments
        (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position)
        VALUES (${newShortId()}, ${target.draftId}::uuid, ${blob.id}::uuid, 'review.txt', 'text/plain', ${blob.byteLength}, ${blob.contentHash}, 0)
        RETURNING id`;
      if (!attachment) throw new Error("Missing review attachment");
      attachmentId = attachment.id;
    }
    const checked = await review(target);
    const base = value(await readDraftDocument(target));
    if (attachmentId) {
      value(await removeDraftAttachment({ ...target, context: otherWriter, attachmentId, expectedRevision: base.revision }));
    } else {
      value(
        await updateDraft({
          ...target,
          context: otherWriter,
          expectedRevision: base.revision,
          input: {
            ...base.durable.content,
            senderIdentityId: senderId,
            subject: "Changed subject",
            to: [{ address: "changed@example.test" }],
          },
        }),
      );
    }
    const current = value(await readDraftDocument(target));
    expect(await send(target, checked, current.revision)).toMatchObject({
      ok: false,
      error: { code: "SEND_CONTENT_CHANGED", status: 409 },
    });
    await nothingQueued(target.draftId);
  });

  test("published input with failed projection cannot send the old durable state", async () => {
    const target = await draft("Durable");
    const checked = await review(target);
    const base = value(await readDraftDocument(target));
    const editor = new Y.Doc();
    editor.clientID = 104;
    try {
      Y.applyUpdate(editor, base.durable.state);
      editor.getText("codemirror").insert(0, "Unprojected ");
      const update = Y.encodeStateAsUpdate(editor);
      const admitted = await sql.begin(async (db) => {
        const locked = value(await lockDraftDocumentInTransaction({ ...target, db }));
        const projection = spyOn(locked.store, "save").mockRejectedValueOnce(new Error("Fixture projection failure"));
        try {
          return value(await locked.accept({ generation: base.generation, baseCursor: base.durable.cursor, update }));
        } finally {
          projection.mockRestore();
        }
      });
      expect(admitted.status).toBe("pendingPersistence");
      const unprojected = value(await readDraftDocument(target));
      expect(unprojected.fresh.content.body).toBe("Unprojected Durable");
      expect(unprojected.fresh.cursor).toBe(admitted.status === "pendingPersistence" ? admitted.cursor : null);
      expect(unprojected.durable.cursor).toBe(base.durable.cursor);
      expect(unprojected.revision).toBe(base.revision);
      expect(await send(target, checked)).toMatchObject({ ok: false, error: { code: "SEND_CONTENT_CHANGED", status: 409 } });
      await nothingQueued(target.draftId);
      // The platform freeze repairs the failed lazy projection before refusing the stale review.
      expect(value(await readDraftDocument(target)).durable.content.body).toBe("Unprojected Durable");
    } finally {
      editor.destroy();
    }
  });

  test("B can undo A's mailbox-wide send after rollback and continue the same document without changing the command snapshot", async () => {
    const target = await draft("Reviewed");
    const base = value(await readDraftDocument(target));
    const checked = await review(target);
    const local = new Y.Doc();
    const supported = spyOn(documentService, "sharedDraftsSupported").mockResolvedValue(true);
    try {
      value(await updateMailbox({ context, mailboxId, draftEditMode: "shared" }));
      Y.applyUpdate(local, base.durable.state);
      local.getText("codemirror").insert(8, " offline");
      const command = value(await send(target, checked));
      value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
      const [submission] = await sql<{ id: string }[]>`SELECT id FROM mail.outbox_submissions WHERE command_id=${command.id}::uuid`;
      if (!submission) throw new Error("Missing undo submission");
      const cancelled = value(
        await cancelScheduledSend({ context: otherWriter, mailboxId, scheduledSendId: submission.id, input: { disposition: "draft" } }),
      );
      expect(cancelled.draftId).toBe(target.draftId);
      const reopened = value(await readDraftDocument({ ...target, context: otherWriter }));
      expect(reopened.generation).toBe(base.generation);
      expect(reopened.durable.content.body).toBe("Reviewed");
      expect(value(await getDraft(context, mailboxId, target.draftId)).editMode).toBe("shared");
      const oldInput = { ...target, generation: base.generation, baseCursor: base.durable.cursor, update: Y.encodeStateAsUpdate(local) };
      expect((await acceptDraftDocumentUpdate(oldInput)).ok).toBe(true);
      expect(value(await readDraftDocument(target)).fresh.content.body).toBe("Reviewed offline");
      const [outbox] = await sql<{ state: string; draft_snapshot: { body: string } }[]>`
        SELECT state, draft_snapshot FROM mail.outbox_submissions WHERE command_id=${command.id}::uuid`;
      expect(outbox?.state).toBe("cancelled");
      expect(outbox?.draft_snapshot.body).toBe("Reviewed");
      expect(
        await sql`SELECT 1 FROM mail.draft_document_freezes WHERE draft_id=${target.draftId}::uuid AND generation=${base.generation}::bigint`,
      ).toHaveLength(1);
    } finally {
      local.destroy();
      supported.mockRestore();
      value(await updateMailbox({ context, mailboxId, draftEditMode: "lock" }));
    }
  });

  test.each([{ subject: "Approved subject" }, { body: "Approved body" }, { subject: "Approved subject", body: "Approved body" }])(
    "approval edits %j reach every send boundary and undo; retry never reapplies them",
    async (edits) => {
      const target = await draft("Base body");
      const checked = await review(target);
      const subject = edits.subject ?? "Shared draft";
      const body = edits.body ?? "Base body";
      const input = {
        kind: "send" as const,
        draftId: target.draftId,
        senderIdentityId: senderId,
        expectedDraftRevision: checked.revision,
        expectedContentHash: checked.contentHash,
        ...edits,
        undoSeconds: 60,
        idempotencyKey: crypto.randomUUID(),
        safetyApproval: {
          revision: checked.revision,
          fingerprint: checked.fingerprint,
          warningIds: checked.warnings.map((warning) => warning.id),
        },
      };
      const command = value(await createActorCommand({ ...target, input, enqueue: false }));
      const stored = value(await getDraft(context, mailboxId, target.draftId));
      expect(stored).toMatchObject({ subject, body, revision: checked.revision + 1 });
      const [submission] = await sql<{ id: string; draft_snapshot: { subject: string; body: string; revision: number } }[]>`
      SELECT id, draft_snapshot FROM mail.outbox_submissions WHERE command_id=${command.id}::uuid`;
      if (!submission) throw new Error("Missing edited submission");
      expect(submission.draft_snapshot).toMatchObject({ subject, body, revision: stored.revision });
      const read = value(await readDraftDocument(target));
      expect(read.fresh.content).toMatchObject({ subject, body });
      expect(read.durable.content).toMatchObject({ subject, body });
      const [boundary] = await sql<{ matches: boolean }[]>`SELECT sends.state = drafts.doc_state AS matches
      FROM mail.draft_document_sends sends JOIN mail.drafts drafts ON drafts.id = sends.draft_id
      WHERE sends.command_id=${command.id}::uuid`;
      expect(boundary?.matches).toBeTrue();
      value(await cancelScheduledSend({ context, mailboxId, scheduledSendId: submission.id, input: { disposition: "draft" } }));
      const restored = value(await getDraft(context, mailboxId, target.draftId));
      expect(restored).toMatchObject({ subject, body, state: "draft" });
      expect(value(await readDraftDocument(target)).fresh.content).toMatchObject({ subject, body });
      const freeze = spyOn(mailDraftRoom, "freeze");
      try {
        expect(value(await createActorCommand({ ...target, input, enqueue: false })).id).toBe(command.id);
        expect(freeze).not.toHaveBeenCalled();
        expect(value(await getDraft(context, mailboxId, target.draftId)).revision).toBe(restored.revision);
      } finally {
        freeze.mockRestore();
      }
    },
    30_000,
  );

  test("approval edits stay saved when the subsequent room freeze fails", async () => {
    const target = await draft("Base body");
    const checked = await review(target);
    const freeze = spyOn(mailDraftRoom, "freeze").mockRejectedValueOnce(
      Object.assign(new Error("Freeze failed"), {
        code: "SEND_CONTENT_CHANGED",
        status: 409,
      }),
    );
    try {
      expect(
        await createActorCommand({
          ...target,
          enqueue: false,
          input: {
            kind: "send",
            draftId: target.draftId,
            senderIdentityId: senderId,
            expectedDraftRevision: checked.revision,
            expectedContentHash: checked.contentHash,
            subject: "Saved approval edit",
            body: "Saved body",
            undoSeconds: 60,
            idempotencyKey: crypto.randomUUID(),
          },
        }),
      ).toMatchObject({ ok: false, error: { code: "SEND_CONTENT_CHANGED", status: 409 } });
      expect(value(await getDraft(context, mailboxId, target.draftId))).toMatchObject({
        subject: "Saved approval edit",
        body: "Saved body",
        state: "draft",
      });
      expect(value(await readDraftDocument(target)).fresh.content).toMatchObject({ subject: "Saved approval edit", body: "Saved body" });
      expect(await sql`SELECT 1 FROM mail.outbox_submissions WHERE draft_id=${target.draftId}::uuid`).toHaveLength(0);
    } finally {
      freeze.mockRestore();
    }
  }, 30_000);

  test("approval edits reject a changed base revision or content hash with SEND_CONTENT_CHANGED", async () => {
    for (const change of ["revision", "hash"]) {
      const target = await draft("Base body");
      const checked = await review(target);
      if (change === "revision") {
        const base = value(await readDraftDocument(target));
        value(
          await updateDraft({
            ...target,
            expectedRevision: checked.revision,
            input: {
              ...base.durable.content,
              senderIdentityId: senderId,
              subject: "Changed base",
            },
          }),
        );
      } else {
        // A sender display name changes the MIME snapshot without changing the draft revision.
        await sql`UPDATE mail.sender_identities SET display_name='Changed base' WHERE id=${senderId}::uuid`;
      }
      expect(
        await createActorCommand({
          ...target,
          enqueue: false,
          input: {
            kind: "send",
            draftId: target.draftId,
            senderIdentityId: senderId,
            expectedDraftRevision: checked.revision,
            expectedContentHash: checked.contentHash,
            subject: "Approval edit",
            undoSeconds: 60,
            idempotencyKey: crypto.randomUUID(),
          },
        }),
      ).toMatchObject({ ok: false, error: { code: "SEND_CONTENT_CHANGED", status: 409 } });
      expect(await sql`SELECT 1 FROM mail.outbox_submissions WHERE draft_id=${target.draftId}::uuid`).toHaveLength(0);
    }
  }, 30_000);

  test("approval subject/body edits cannot silently approve new safety warnings in shared or lock mode", async () => {
    for (const mode of ["shared", "lock"]) {
      for (const edits of [{ subject: "" }, { body: "See the attachment." }]) {
        const target = await draft("Base body");
        await sql`UPDATE mail.drafts SET edit_mode=${mode} WHERE id=${target.draftId}::uuid`;
        const checked =
          mode === "shared" ? await review(target) : value(await reviewDraftComposeSafety({ ...target, expectedRevision: 1 }));
        expect(
          await createActorCommand({
            ...target,
            enqueue: false,
            input: {
              kind: "send",
              draftId: target.draftId,
              senderIdentityId: senderId,
              expectedDraftRevision: checked.revision,
              expectedContentHash: checked.contentHash,
              ...edits,
              undoSeconds: 60,
              idempotencyKey: crypto.randomUUID(),
              safetyApproval: {
                revision: checked.revision,
                fingerprint: checked.fingerprint,
                warningIds: checked.warnings.map((warning) => warning.id),
              },
            },
          }),
        ).toMatchObject({ ok: false, error: { code: "CONFLICT", status: 409 } });
        expect(value(await getDraft(context, mailboxId, target.draftId))).toMatchObject({
          subject: "Shared draft",
          body: "Base body",
          state: "draft",
        });
        expect(await sql`SELECT 1 FROM mail.outbox_submissions WHERE draft_id=${target.draftId}::uuid`).toHaveLength(0);
      }
    }
  }, 30_000);

  test("an idempotent send retry after undo skips room freeze and flush", async () => {
    const target = await draft("Retry after Undo");
    const checked = await review(target);
    const request = {
      context,
      mailboxId,
      enqueue: false,
      input: {
        kind: "send" as const,
        draftId: target.draftId,
        senderIdentityId: senderId,
        expectedDraftRevision: checked.revision,
        expectedContentHash: checked.contentHash,
        undoSeconds: 60,
        idempotencyKey: crypto.randomUUID(),
        safetyApproval: { revision: checked.revision, fingerprint: checked.fingerprint, warningIds: checked.warnings.map((w) => w.id) },
      },
    };
    const command = value(await createActorCommand(request));
    const [submission] = await sql<{ id: string }[]>`SELECT id FROM mail.outbox_submissions WHERE command_id = ${command.id}::uuid`;
    if (!submission) throw new Error("Missing undo submission");
    value(await cancelScheduledSend({ context, mailboxId, scheduledSendId: submission.id, input: { disposition: "draft" } }));
    const head = await mailDraftDocumentLog.topic().head();
    const freeze = spyOn(mailDraftRoom, "freeze");
    try {
      expect(value(await createActorCommand(request))).toMatchObject({ id: command.id, state: "cancelled" });
      expect(freeze).not.toHaveBeenCalled();
      expect(await mailDraftDocumentLog.topic().head()).toBe(head);
    } finally {
      freeze.mockRestore();
    }
  });

  test("the Drafts folder lists what its rows need to delete a draft, and a scheduled draft stays out and cannot be discarded", async () => {
    const listed = await draft("Folder body");
    const blob = await storeReadableBlob(Readable.from([Buffer.from("Folder fixture attachment")]));
    blobs.push(blob.id);
    await sql`INSERT INTO mail.draft_attachments
      (short_id,draft_id,blob_id,filename,content_type,byte_length,content_hash,position)
      VALUES (${newShortId()},${listed.draftId}::uuid,${blob.id}::uuid,'folder.txt','text/plain',${blob.byteLength},${blob.contentHash},0)`;
    const scheduled = await draft("Scheduled body");
    await sql`UPDATE mail.drafts SET state = 'scheduled' WHERE id = ${scheduled.draftId}::uuid`;
    const current = value(await getDraft(context, mailboxId, listed.draftId));
    const page = value(await listDraftFolder({ context, mailboxId }));
    expect(page.items.find((item) => item.id === listed.draftId)).toMatchObject({ revision: current.revision, attachmentCount: 1 });
    expect(page.items.some((item) => item.id === scheduled.draftId)).toBe(false);
    // Waiting for delivery: the list never offers it, and the delete path refuses it even with its current revision.
    const waitingState = async () =>
      (await sql<{ revision: string; state: string }[]>`SELECT revision, state FROM mail.drafts WHERE id = ${scheduled.draftId}::uuid`)[0]!;
    const refused = await discardDraft({ ...scheduled, expectedRevision: Number((await waitingState()).revision) });
    expect(refused.ok).toBe(false);
    expect((await waitingState()).state).toBe("scheduled");
    // A list row deletes the revision it shows; a stale one is refused and the draft stays.
    const stale = await discardDraft({ ...listed, expectedRevision: current.revision + 1 });
    expect(stale.ok ? null : stale.error.code).toBe("CONFLICT");
    expect(value(await discardDraft({ ...listed, expectedRevision: current.revision })).state).toBe("discarded");
    expect(value(await listDraftFolder({ context, mailboxId })).items.some((item) => item.id === listed.draftId)).toBe(false);
  });

  test("send marker excludes later input; Rest retains the device's whole deletion and is idempotent", async () => {
    const target = await draft("Old body");
    const base = value(await readDraftDocument(target));
    const frozen = await freeze(target);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base.durable.state);
      doc.getText("codemirror").delete(0, "Old body".length);
      const state = Y.encodeStateAsUpdate(doc);
      expect(
        (await acceptDraftDocumentUpdate({ ...target, generation: base.generation, baseCursor: base.durable.cursor, update: state })).ok,
      ).toBe(false);
      const request = { ...target, generation: frozen.generation, clientId: crypto.randomUUID(), state };
      const first = value(await recoverDraftDocumentRest(request));
      const second = value(await recoverDraftDocumentRest(request));
      expect(first.status).toBe("recovered");
      expect(second).toEqual(first);
      if (first.status !== "recovered") throw new Error("Expected Rest draft");
      expect(first.draft.body).toBe("");
      expect(first.draft.subject).toBe("Shared draft");
      doc.getText("codemirror").insert(0, "Different request");
      expect((await recoverDraftDocumentRest({ ...request, state: Y.encodeStateAsUpdate(doc) })).ok).toBe(false);
      expect(value(await recoverDraftDocumentRest({ ...request, clientId: crypto.randomUUID(), state: frozen.state })).status).toBe(
        "unchanged",
      );
    } finally {
      doc.destroy();
    }
  });

  test("unchanged Rest durably covers a device's type-then-delete identities", async () => {
    const target = await draft("Unchanged body");
    const base = value(await readDraftDocument(target));
    const frozen = await freeze(target);
    const local = new Y.Doc();
    try {
      Y.applyUpdate(local, base.durable.state);
      local.getText("codemirror").insert(0, "temporary");
      local.getText("codemirror").delete(0, "temporary".length);
      const state = Y.encodeStateAsUpdate(local);
      const request = { ...target, generation: frozen.generation, clientId: crypto.randomUUID(), state };
      const first = value(await recoverDraftDocumentRest(request));
      expect(first.status).toBe("unchanged");
      const durable = new Y.Doc();
      try {
        Y.applyUpdate(durable, first.durableSourceState);
        expect(Y.snapshotContainsUpdate(Y.snapshot(durable), state)).toBe(true);
      } finally {
        durable.destroy();
      }
      const [receipt] = await sql<{ rest_draft_id: string | null; source_state: Uint8Array }[]>`
        SELECT rest_draft_id,source_state FROM mail.draft_document_rests
        WHERE source_draft_id=${target.draftId}::uuid AND client_id=${request.clientId}::uuid
      `;
      expect(receipt?.rest_draft_id).toBeNull();
      expect(Buffer.from(receipt!.source_state)).toEqual(Buffer.from(state));
      expect(value(await recoverDraftDocumentRest(request))).toEqual(first);
    } finally {
      local.destroy();
    }
  });

  test("peer discard without a send marker preserves offline text as an idempotent new draft", async () => {
    const target = await draft("Before discard");
    const base = value(await readDraftDocument(target));
    value(await discardDraft({ ...target, expectedRevision: base.revision }));
    expect(await sql`SELECT 1 FROM mail.draft_document_freezes WHERE draft_id=${target.draftId}::uuid`).toHaveLength(0);
    const local = new Y.Doc();
    try {
      Y.applyUpdate(local, base.durable.state);
      local.getText("codemirror").insert(0, "Offline ");
      const request = { ...target, generation: base.generation, clientId: crypto.randomUUID(), state: Y.encodeStateAsUpdate(local) };
      const recovered = value(await recoverDraftDocumentRest(request));
      expect(recovered.status).toBe("recovered");
      if (recovered.status !== "recovered") throw new Error("Expected recovery draft");
      expect(recovered.draft.body).toBe("Offline Before discard");
      expect(value(await recoverDraftDocumentRest(request))).toEqual(recovered);
      const unchanged = value(await recoverDraftDocumentRest({ ...request, clientId: crypto.randomUUID(), state: base.durable.state }));
      expect(unchanged.status).toBe("recovered");
      expect(
        (await recoverDraftDocumentRest({ ...request, generation: String(BigInt(base.generation) + 1n), clientId: crypto.randomUUID() }))
          .ok,
      ).toBe(false);
    } finally {
      local.destroy();
    }
  });

  test.each(["sent", "scheduled", "discarded"] as const)(
    "the author opens refused device input from a %s draft as a new draft",
    async (state) => {
      const target = await draft("Final source text");
      const base = value(await readDraftDocument(target));
      const local = new Y.Doc();
      try {
        Y.applyUpdate(local, base.durable.state);
        local.getText("codemirror").insert(0, "Refused input: ");
        expect(
          value(
            await recoverDraftDocumentRest({
              ...target,
              generation: base.generation,
              clientId: crypto.randomUUID(),
              state: Y.encodeStateAsUpdate(local),
            }),
          ).status,
        ).toBe("kept");
        const [copy] = value(await listDraftRecoveryCopies(target));
        if (!copy) throw new Error("Missing refused-input copy");
        if (state === "discarded") value(await discardDraft({ ...target, expectedRevision: base.revision }));
        else {
          value(await send(target, await review(target)));
          if (state === "sent") await sql`UPDATE mail.drafts SET state = 'sent' WHERE id = ${target.draftId}::uuid`;
        }
        const [before] = await sql<
          { source: unknown }[]
        >`SELECT to_jsonb(draft) AS source FROM mail.drafts draft WHERE id = ${target.draftId}::uuid`;
        const current = value(await getDraft(context, mailboxId, target.draftId));
        expect(current.refusedRecoveryCopyCount).toBe(1);
        expect(value(await getDraft(otherWriter, mailboxId, target.draftId)).refusedRecoveryCopyCount).toBe(0);
        const request = { ...target, recoveryCopyId: copy.id, expectedRevision: current.revision, asNew: true };
        expect(
          await restoreDraftRecoveryCopy({ ...request, context: otherWriter }),
          "another mailbox writer is not the author",
        ).toMatchObject({ ok: false, error: { status: 403 } });
        const [opened, concurrent] = (await Promise.all([restoreDraftRecoveryCopy(request), restoreDraftRecoveryCopy(request)])).map(value);
        if (!opened || !concurrent) throw new Error("Missing recovery results");
        expect(concurrent.id).toBe(opened.id);
        expect(opened.id).not.toBe(target.draftId);
        expect(opened).toMatchObject({
          intent: "new",
          conversationId: null,
          sourceMessageId: null,
          state: "draft",
          body: "Refused input: Final source text",
        });
        expect(value(await restoreDraftRecoveryCopy(request)).id, "retry opens the same new draft").toBe(opened.id);
        expect(value(await listDraftRecoveryCopies(target)).find((item) => item.id === copy.id)?.openedDraftId).toBe(opened.id);
        const [after] = await sql<
          { source: unknown }[]
        >`SELECT to_jsonb(draft) AS source FROM mail.drafts draft WHERE id = ${target.draftId}::uuid`;
        expect(after?.source, "the sent or scheduled source is untouched").toEqual(before?.source);
        expect(
          value(await listDraftRecoveryCopies(target)).some((item) => item.id === copy.id),
          "the copy stays stored",
        ).toBe(true);
      } finally {
        local.destroy();
      }
    },
  );

  test("other recovery copies never become new drafts through the refused-input action", async () => {
    const target = await draft("Final source text");
    const base = value(await readDraftDocument(target));
    const content = { ...base.durable.content, senderIdentityId: senderId, body: "A different ordinary recovery" };
    const [copy] = await sql<{ id: string }[]>`INSERT INTO mail.draft_recovery_copies
      (draft_id, base_revision, content, content_hash, creator_kind, creator_id)
      VALUES (${target.draftId}::uuid, ${base.revision}, ${content}::jsonb, ${sha256Json(content)}, 'user', ${userId}::uuid) RETURNING id`;
    if (!copy) throw new Error("Missing ordinary recovery copy");
    const closed = value(await discardDraft({ ...target, expectedRevision: base.revision }));
    const request = { ...target, recoveryCopyId: copy.id, expectedRevision: closed.revision, asNew: true };
    expect(await restoreDraftRecoveryCopy(request)).toMatchObject({ ok: false, error: { status: 404 } });
    expect(value(await listDraftRecoveryCopies(target))).toHaveLength(1);
  });

  test("only the contributor opens their refused input on another author's shared draft", async () => {
    const target = await draft("Author A's text");
    const base = value(await readDraftDocument(target));
    const local = new Y.Doc();
    try {
      Y.applyUpdate(local, base.durable.state);
      local.getText("codemirror").insert(0, "Contributor B: ");
      value(
        await recoverDraftDocumentRest({
          ...target,
          context: otherWriter,
          generation: base.generation,
          clientId: crypto.randomUUID(),
          state: Y.encodeStateAsUpdate(local),
        }),
      );
      const [copy] = value(await listDraftRecoveryCopies(target));
      if (!copy) throw new Error("Missing contributor copy");
      const closed = value(await discardDraft({ ...target, expectedRevision: base.revision }));
      expect(value(await getDraft(context, mailboxId, target.draftId)).refusedRecoveryCopyCount).toBe(0);
      expect(value(await getDraft(otherWriter, mailboxId, target.draftId)).refusedRecoveryCopyCount).toBe(1);
      const request = { ...target, recoveryCopyId: copy.id, expectedRevision: closed.revision, asNew: true };
      expect(await restoreDraftRecoveryCopy(request)).toMatchObject({ ok: false, error: { status: 403 } });
      expect(value(await restoreDraftRecoveryCopy({ ...request, context: otherWriter }))).toMatchObject({
        intent: "new",
        body: "Contributor B: Author A's text",
        createdBy: { kind: "user", userId: otherWriter.actor.kind === "user" ? otherWriter.actor.user.id : "" },
      });
    } finally {
      local.destroy();
    }
  });

  test("refused-input counts belong to the caller consistently, with one bounded draft read", async () => {
    const target = await draft("Saved source");
    const base = value(await readDraftDocument(target));
    const local = new Y.Doc();
    try {
      Y.applyUpdate(local, base.durable.state);
      local.getText("codemirror").insert(0, "B's copy: ");
      const kept = value(
        await recoverDraftDocumentRest({
          ...target,
          context: otherWriter,
          generation: base.generation,
          clientId: crypto.randomUUID(),
          state: Y.encodeStateAsUpdate(local),
        }),
      );
      if (kept.status !== "kept") throw new Error("Expected a copy on the source");
      expect(kept.draft.refusedRecoveryCopyCount).toBe(1);
      expect(value(await listDrafts(otherWriter, mailboxId)).find((item) => item.id === target.draftId)?.refusedRecoveryCopyCount).toBe(1);
      expect(value(await listDrafts(context, mailboxId)).find((item) => item.id === target.draftId)?.refusedRecoveryCopyCount).toBe(0);
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          expect(value(await getDraft(otherWriter, mailboxId, target.draftId)).refusedRecoveryCopyCount).toBe(1);
        });
        // Includes permission checks and document projection; both recovery
        // counts are projected by the draft SELECT, without another request.
        expect(statements.length, JSON.stringify(statements)).toBe(16);
      } finally {
        await meter.close();
      }
    } finally {
      local.destroy();
    }
  });

  test("upgrading refused provenance with an existing attachment snapshot never copies its files twice", async () => {
    const target = await draft("Snapshot source");
    const base = value(await readDraftDocument(target));
    const blob = await storeReadableBlob(Readable.from([Buffer.from("Recovery attachment")]));
    blobs.push(blob.id);
    await sql`INSERT INTO mail.draft_attachments (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position)
      VALUES (${newShortId()}, ${target.draftId}::uuid, ${blob.id}::uuid, 'input.txt', 'text/plain', ${blob.byteLength}, ${blob.contentHash}, 0)`;
    const input = {
      db: sql,
      draftId: target.draftId,
      baseRevision: base.revision,
      content: { ...base.durable.content, senderIdentityId: senderId },
      actor: { kind: "user" as const, userId },
      includeAttachments: true,
    };
    await draftInternals.storeRecoveryCopy(input);
    let invalid: unknown;
    try {
      await draftInternals.storeRecoveryCopy({ ...input, refusedDeviceInput: true });
    } catch (error) {
      invalid = error;
    }
    expect(invalid).toBeInstanceOf(Error);
    expect(invalid instanceof Error && invalid.message).toContain("must be stored separately");
    await draftInternals.storeRecoveryCopy({ ...input, includeAttachments: false, refusedDeviceInput: true });
    const copies = value(await listDraftRecoveryCopies(target));
    expect(copies).toHaveLength(1);
    expect(copies[0]?.refusedDeviceInput).toBe(true);
    expect(await sql`SELECT position FROM mail.draft_recovery_attachments WHERE recovery_copy_id = ${copies[0]!.id}::uuid`).toHaveLength(1);
  });

  test("opening saved input and cancelling a scheduled send lock the mailbox before the draft", async () => {
    const target = await draft("Scheduled source");
    const base = value(await readDraftDocument(target));
    const local = new Y.Doc();
    const mailboxLocked = Promise.withResolvers<number>();
    const releaseCancel = Promise.withResolvers<void>();
    let opening: ReturnType<typeof restoreDraftRecoveryCopy> | undefined;
    let cancelling: ReturnType<typeof cancelScheduledSend> | undefined;
    let restorePermission = () => {};
    try {
      Y.applyUpdate(local, base.durable.state);
      local.getText("codemirror").insert(0, "Saved input: ");
      value(
        await recoverDraftDocumentRest({
          ...target,
          generation: base.generation,
          clientId: crypto.randomUUID(),
          state: Y.encodeStateAsUpdate(local),
        }),
      );
      const [copy] = value(await listDraftRecoveryCopies(target));
      if (!copy) throw new Error("Missing refused-input copy");
      const command = value(await send(target, await review(target)));
      const [submission] = await sql<{ id: string }[]>`SELECT id FROM mail.outbox_submissions WHERE command_id = ${command.id}::uuid`;
      if (!submission) throw new Error("Missing scheduled submission");
      const realPermission = access.requireMailboxAccess;
      const permission = spyOn(access, "requireMailboxAccess").mockImplementation(async (ctx, id, level, db) => {
        const result = await realPermission(ctx, id, level, db);
        if (db && id === mailboxId) {
          const [backend] = await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          mailboxLocked.resolve(backend!.pid);
          await releaseCancel.promise;
        }
        return result;
      });
      restorePermission = () => permission.mockRestore();
      cancelling = cancelScheduledSend({ context, mailboxId, scheduledSendId: submission.id, input: { disposition: "discard" } });
      const cancellerPid = await mailboxLocked.promise;
      restorePermission();
      opening = restoreDraftRecoveryCopy({ ...target, recoveryCopyId: copy.id, expectedRevision: base.revision, asNew: true });
      // Observe a real waiter on this cancellation's mailbox lock. Before the
      // fix that waiter already owns the source row; afterwards it owns no row.
      const deadline = performance.now() + 10_000;
      for (;;) {
        const [blocked] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
            AND ${cancellerPid} = ANY(pg_blocking_pids(pid)) AND query LIKE '%mail.mailboxes%'
            AND wait_event_type = 'Lock') AS waiting`;
        if (blocked?.waiting) break;
        if (performance.now() >= deadline) throw new Error("Opening recovery did not wait for the mailbox lock");
        await Bun.sleep(10);
      }
      releaseCancel.resolve();
      const [opened, cancelled] = await Promise.all([opening, cancelling]);
      expect(opened, "opening must not deadlock with schedule cancellation").toMatchObject({
        ok: true,
        data: { body: "Saved input: Scheduled source" },
      });
      expect(cancelled, "cancellation must not deadlock with recovery").toMatchObject({ ok: true });
      expect(value(await getDraft(context, mailboxId, target.draftId))).toMatchObject({ state: "discarded", body: "Scheduled source" });
    } finally {
      releaseCancel.resolve();
      await Promise.allSettled([...(opening ? [opening] : []), ...(cancelling ? [cancelling] : [])]);
      restorePermission();
      local.destroy();
    }
  });

  test("typing coalesces obsolete unsent exports and retains possible remote effects", async () => {
    const target = await draft("First");
    value(await readDraftDocument(target));
    const original = await sql.begin((db) => queueDraftProjectionInTransaction({ db, draftId: target.draftId }));
    expect(original).not.toBeNull();
    await sql`UPDATE mail.draft_provider_snapshots SET state='appending',attempt=1,provider_effect_started_at=now() WHERE id=${original}::uuid`;
    for (let index = 0; index < 10; index++) {
      // Provider preflight failures must not accumulate old full bodies either.
      await sql`UPDATE mail.draft_provider_snapshots SET state='needs_attention'
        WHERE draft_id=${target.draftId}::uuid AND state='prepared'`;
      await sql.begin(async (db) => {
        await db`UPDATE mail.drafts SET revision=revision+1,body_markdown=${`Input ${index}`} WHERE id=${target.draftId}::uuid`;
        await queueDraftProjectionInTransaction({ db, draftId: target.draftId });
      });
    }
    const rows = await sql<
      { id: string; state: string; attempt: number; provider_effect_started_at: Date | null; content_snapshot: unknown }[]
    >`SELECT id,state,attempt,provider_effect_started_at,content_snapshot FROM mail.draft_provider_snapshots
      WHERE draft_id=${target.draftId}::uuid AND direction='export' ORDER BY cloud_revision`;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: original, state: "appending", attempt: 1 });
    expect(rows[0]?.provider_effect_started_at).toBeInstanceOf(Date);
    expect(rows[1]?.state).toBe("prepared");
    expect(draftProviderContentSchema.parse(rows[1]?.content_snapshot).body).toBe("Input 9");
  });

  test.each([true, false])("recovery exports the final attachment set (replacement=%s)", async (replace) => {
    const target = await draft("Before recovery");
    const oldBlob = await storeReadableBlob(Readable.from([Buffer.from("Old fixture attachment")]));
    blobs.push(oldBlob.id);
    await sql`INSERT INTO mail.draft_attachments
      (short_id,draft_id,blob_id,filename,content_type,byte_length,content_hash,position)
      VALUES (${newShortId()},${target.draftId}::uuid,${oldBlob.id}::uuid,'old.txt','text/plain',${oldBlob.byteLength},${oldBlob.contentHash},0)`;
    const base = value(await readDraftDocument(target));
    const content = { ...base.durable.content, senderIdentityId: senderId, body: "Recovered body" };
    const [copy] = await sql<{ id: string }[]>`INSERT INTO mail.draft_recovery_copies
      (draft_id,base_revision,content,content_hash,creator_kind,creator_id,has_attachment_snapshot)
      VALUES (${target.draftId}::uuid,${base.revision},${content}::jsonb,${sha256Json(content)},'user',${userId}::uuid,true) RETURNING id`;
    if (!copy) throw new Error("Missing recovery fixture");
    const expectedBlobs: string[] = [];
    if (replace) {
      const replacement = await storeReadableBlob(Readable.from([Buffer.from("Replacement fixture attachment")]));
      blobs.push(replacement.id);
      expectedBlobs.push(replacement.id);
      await sql`INSERT INTO mail.draft_recovery_attachments
        (recovery_copy_id,blob_id,filename,content_type,byte_length,content_hash,position)
        VALUES (${copy.id}::uuid,${replacement.id}::uuid,'replacement.txt','text/plain',${replacement.byteLength},${replacement.contentHash},0)`;
    }
    // Fail after the text publication and attachment writes. SQL must keep
    // the copy and old attachment set available for the exact retry.
    const record = spyOn(revisionBase, "recordDraftDocumentRevision").mockRejectedValueOnce(new Error("Fixture attachment rollback"));
    try {
      expect((await restoreDraftRecoveryCopy({ ...target, recoveryCopyId: copy.id, expectedRevision: base.revision })).ok).toBe(false);
    } finally {
      record.mockRestore();
    }
    const [pending] = await sql<
      { restored_at: Date | null }[]
    >`SELECT restored_at FROM mail.draft_recovery_copies WHERE id=${copy.id}::uuid`;
    expect(pending?.restored_at).toBeNull();
    const originalAttachments = await sql<{ blob_id: string }[]>`SELECT blob_id FROM mail.draft_attachments
      WHERE draft_id=${target.draftId}::uuid AND removed_at IS NULL`;
    expect(originalAttachments.map((item) => item.blob_id)).toEqual([oldBlob.id]);
    const restored = value(await restoreDraftRecoveryCopy({ ...target, recoveryCopyId: copy.id, expectedRevision: base.revision }));
    expect(restored.body).toBe("Recovered body");
    const [snapshot] = await sql<{ content_snapshot: unknown }[]>`SELECT content_snapshot FROM mail.draft_provider_snapshots
      WHERE draft_id=${target.draftId}::uuid AND cloud_revision=${restored.revision} AND direction='export'`;
    const projected = draftProviderContentSchema.parse(snapshot?.content_snapshot);
    expect(projected.body).toBe(restored.body);
    expect(projected.attachments.map((item) => item.blobId)).toEqual(expectedBlobs);
    const attachments = await sql<{ id: string }[]>`SELECT id FROM mail.draft_attachments
      WHERE draft_id=${target.draftId}::uuid AND removed_at IS NULL ORDER BY position,id`;
    expect(projected.attachments.map((item) => item.id)).toEqual(attachments.map((item) => item.id));
  });

  test("snapshot requests cannot acknowledge another generation", async () => {
    const target = await draft();
    const base = value(await readDraftDocument(target));
    expect((await persistDraftDocument({ ...target, generation: "2" })).ok).toBe(false);
    const saved = value(await persistDraftDocument({ ...target, generation: base.generation }));
    expect(saved.generation).toBe(base.generation);
    expect(saved.durable.state).toEqual(base.durable.state);
  });

  test("revision writes merge against their exact base and reads return matching content/revision", async () => {
    const target = await draft("old");
    const base = value(await readDraftDocument(target));
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base.durable.state);
      doc.getText("codemirror").insert(3, " peer");
      value(
        await acceptDraftDocumentUpdate({
          ...target,
          generation: base.generation,
          baseCursor: base.durable.cursor,
          update: Y.encodeStateAsUpdate(doc),
        }),
      );
      const saved = value(
        await updateDraft({
          ...target,
          expectedRevision: base.revision,
          input: { ...base.durable.content, senderIdentityId: senderId, body: "own" },
        }),
      );
      expect(saved.body).toBe("own peer");
      const read = value(await getDraft(context, mailboxId, target.draftId));
      expect(read.body).toBe(saved.body);
      expect(read.revision).toBe(saved.revision);
    } finally {
      doc.destroy();
    }
  });

  test("inserted-column undo retains peer input and a valid table", async () => {
    const target = await draft();
    const base = value(await readDraftDocument(target));
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base.durable.state);
      const text = doc.getText("codemirror");
      const parsed = findTables(text.toString())[0]!;
      const intent = captureTableAction(text, "colRight", {
        tableFrom: parsed.from,
        rowFrom: parsed.lines[0]!.from,
        columnFrom: parsed.lines[0]!.cells[0]!.from,
        row: 0,
        column: 0,
      });
      const actionId = crypto.randomUUID();
      const inserted = value(await applyDraftTableAction({ ...target, generation: base.generation, actionId, intent }));
      expect(inserted.persisted).toBe(true);
      expect(inserted.receipt).not.toBeNull();
      Y.applyUpdate(doc, fromBase64(inserted.receipt!.update));
      const beforePeer = Y.encodeStateVector(doc);
      const blank = gridLine(findTables(text.toString())[0]!, 1)!.cells[1]!.from;
      text.insert(blank, "PEER");
      value(
        await acceptDraftDocumentUpdate({
          ...target,
          generation: base.generation,
          baseCursor: inserted.cursor,
          update: Y.encodeStateAsUpdate(doc, beforePeer),
          originPeerId: "other-device",
        }),
      );
      const undone = value(
        await applyDraftTableAction({
          ...target,
          generation: base.generation,
          actionId: crypto.randomUUID(),
          intent: { action: "undo", receiptCursor: inserted.cursor! },
        }),
      );
      expect(undone.persisted).toBe(true);
      const body = value(await readDraftDocument(target)).durable.content.body;
      expect(body).toContain("PEER");
      expect(findTables(body)[0]!.columns).toBe(3);
      expect(inspectTableStructure(body)).toMatchObject({ extraCells: false, missingSeparator: false });
    } finally {
      doc.destroy();
    }
  });

  test("an orphan marker permits review; platform drain rejects a stale send after unprojected input", async () => {
    const target = await draft("Reviewed body");
    const base = value(await readDraftDocument(target));
    await expect(
      sql.begin(async (db) => {
        const handle = value(await lockDraftDocumentInTransaction({ ...target, db }));
        value(await handle.freeze({ generation: base.generation }));
        throw new Error("Outbox transaction rolled back");
      }),
    ).rejects.toThrow("Outbox transaction rolled back");
    const request = {
      db: sql,
      mailboxId,
      draftId: target.draftId,
      expectedRevision: base.revision,
      actor: { kind: "user" as const, userId },
    };
    expect((await loadSendContent(request)).ok).toBe(true);
    const checked = await review(target);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base.durable.state);
      const vector = Y.encodeStateVector(doc);
      doc.getText("codemirror").insert(0, "Unprojected ");
      await mailDraftDocumentLog.topic().publish({
        tenantId: target.draftId,
        data: {
          kind: "sync",
          payload: toBase64(Y.encodeStateAsUpdate(doc, vector)),
          restoreRevision: base.generation,
          originNodeId: "test-node",
          originPeerId: "test-peer",
        },
      });
      expect(await send(target, checked)).toMatchObject({ ok: false, error: { code: "SEND_CONTENT_CHANGED" } });
      await nothingQueued(target.draftId);
    } finally {
      doc.destroy();
    }
  });

  test("Rest rechecks draft access after waiting for the lifecycle lock", async () => {
    const target = await draft("Sent");
    const base = value(await readDraftDocument(target));
    await freeze(target);
    const suffix = newShortId();
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid,provider,profile,display_name,mail)
      VALUES (${`waiting-${suffix}`},'local','user','Writer',${`${suffix}@example.test`}) RETURNING id`;
    if (!row || context.actor.kind !== "user") throw new Error("Missing writer fixture");
    extraUsers.push(row.id);
    const writer: MailRequestContext = {
      actor: { kind: "user", user: { ...context.actor.user, id: row.id, uid: `waiting-${suffix}` } },
      accessSubject: { type: "user", userId: row.id },
    };
    const grant = value(await access.grantMailboxAccess({ context, mailboxId, principal: writer.accessSubject, permission: "write" }));
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const checked = Promise.withResolvers<void>();
    const realCheck = access.requireDraftAccess;
    let first = true;
    const check = spyOn(access, "requireDraftAccess").mockImplementation(async (...args) => {
      const result = await realCheck(...args);
      if (args[0] === writer && first) {
        first = false;
        checked.resolve();
      }
      return result;
    });
    const blocker = sql.begin(async (db) => {
      await db`SELECT id FROM mail.drafts WHERE id=${target.draftId}::uuid FOR UPDATE`;
      held.resolve();
      await release.promise;
    });
    const doc = new Y.Doc();
    let recovery: ReturnType<typeof recoverDraftDocumentRest> | undefined;
    try {
      await held.promise;
      Y.applyUpdate(doc, base.durable.state);
      doc.getText("codemirror").insert(0, "Local ");
      recovery = recoverDraftDocumentRest({
        ...target,
        context: writer,
        generation: base.generation,
        clientId: crypto.randomUUID(),
        state: Y.encodeStateAsUpdate(doc),
      });
      await checked.promise;
      await sql`DELETE FROM auth.access WHERE id=${grant.id}::uuid`;
      release.resolve();
      await blocker;
      expect((await recovery).ok).toBe(false);
      const [copies] = await sql<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM mail.draft_document_rests WHERE source_draft_id=${target.draftId}::uuid`;
      expect(copies?.count).toBe(0);
    } finally {
      release.resolve();
      await blocker;
      await recovery;
      check.mockRestore();
      doc.destroy();
    }
  });
});
