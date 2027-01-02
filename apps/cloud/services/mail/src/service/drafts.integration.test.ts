import { afterAll, beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { lazySync, sql } from "@k2b/cloud";
import { ok } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { DRAFT_LEASE_ERROR_CODES } from "../contracts";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import type { MailRequestContext } from "./auth";
import { sha256Json } from "./canonical";
import { reviewDraftComposeSafety, validateDraftComposeSafety } from "./compose-safety";
import { acquireDraftLease, heartbeatDraftLease, releaseDraftLease, withOwnedDraftLease } from "./draft-leases";
import { appendDraftAttachmentUpload, createDraftAttachmentUpload, finalizeDraftAttachmentUpload } from "./draft-uploads";
import { validateIdentity } from "./draft-validation";
import {
  createDraft,
  discardDraft,
  getDraft,
  listDraftRecoveryCopies,
  prepareDraftSeed,
  removeDraftAttachment,
  restoreDraftRecoveryCopy,
  switchDraftIntent,
  updateDraft,
} from "./drafts";
import { localizeMailError } from "./error-messages";
import { createMailbox, updateMailbox } from "./mailboxes";
import { storeReadableBlob } from "./message-blobs";
import { loadSendContent } from "./send-content";

const suite = suiteFor("database", "nats");

const userContext = (id: string, uid: string, displayName: string, mail: string): MailRequestContext =>
  ({
    actor: {
      kind: "user",
      user: {
        id,
        uid,
        provider: "local",
        profile: "user",
        displayName,
        givenName: displayName,
        sn: "Owner",
        mail,
        roles: ["user"],
        memberofGroupIds: [],
        memberofGroups: [],
      },
    },
    accessSubject: { type: "user", userId: id },
    requestId: `draft-limit-test-${id}`,
  }) as never;

const draftModeTests = (draftEditMode: "shared" | "lock") => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const serviceAccountIds: string[] = [];
  const accessIds: string[] = [];
  const blobIds: string[] = [];
  let mailboxId = "";
  let identityId = "";
  let conversationId = "";
  let messageId = "";
  let owner: MailRequestContext;
  const fillerHash = `${suffix}${"d".repeat(64)}`.slice(0, 64);

  beforeAll(async () => {
    const [ownerRow] = await sql<{ id: string; uid: string; display_name: string; mail: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`draft-limit-owner-${suffix}`}, 'local', 'user', 'Ada Owner', ${`draft-limit-${suffix}@example.test`})
      RETURNING id, uid, display_name, mail
    `;
    if (!ownerRow) throw new Error("Draft limit test user was not created");
    userIds.push(ownerRow.id);
    owner = userContext(ownerRow.id, ownerRow.uid, ownerRow.display_name, ownerRow.mail);

    const mailbox = await createMailbox(owner, { name: `Draft limits ${suffix}`, description: "Draft limit test" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    expect(mailbox.data.draftEditMode).toBe("shared");
    if (draftEditMode === "lock") {
      const mode = await updateMailbox({ context: owner, mailboxId, draftEditMode });
      if (!mode.ok) throw new Error(mode.error.message);
    }
    const granted = await grantMailboxAccess({
      context: owner,
      mailboxId,
      principal: { type: "user", userId: ownerRow.id },
      permission: "write",
    });
    if (granted.ok) accessIds.push(granted.data.id);

    const [identity] = await sql<{ id: string }[]>`
      INSERT INTO mail.sender_identities (
        short_id, mailbox_id, label, display_name, from_address, automation_policy, is_default, status
      ) VALUES (
        ${newShortId()}, ${mailboxId}::uuid, 'Support', 'Support', 'support@example.com', 'disabled', true, 'verified'
      )
      RETURNING id
    `;
    identityId = identity!.id;
    // An identity that is not verified must never count as one of the mailbox's own addresses.
    await sql`
      INSERT INTO mail.sender_identities (
        short_id, mailbox_id, label, display_name, from_address, automation_policy, is_default, status
      ) VALUES (
        ${newShortId()}, ${mailboxId}::uuid, 'Claimed', 'Claimed', 'customer@example.com', 'disabled', false, 'unverified'
      )
    `;

    const internalDate = new Date(Date.now() - 60 * 60_000);
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (
        short_id, mailbox_id, message_id, subject, normalized_subject, internal_date, size_bytes,
        content_hash, hydration_status, plain_text
      ) VALUES (
        ${newShortId()}, ${mailboxId}::uuid, ${`<draft-limit-${suffix}@example.com>`}, 'Long thread', 'long thread',
        ${internalDate}, 128, ${"c".repeat(64)}, 'complete', 'Original message'
      )
      RETURNING id
    `;
    messageId = message!.id;
    await sql`
      INSERT INTO mail.message_addresses (message_id, role, position, display_name, email, normalized_email)
      VALUES
        (${messageId}::uuid, 'from', 0, 'Customer', 'customer@example.com', 'customer@example.com'),
        (${messageId}::uuid, 'to', 0, 'Support', 'support@example.com', 'support@example.com')
    `;
    const [conversation] = await sql<{ id: string }[]>`
      INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_inbound_at, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Long thread', 'customer@example.com', ${internalDate}, ${internalDate})
      RETURNING id
    `;
    conversationId = conversation!.id;
    await sql`
      INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversationId}::uuid, ${messageId}::uuid, ${internalDate.getTime()}, 'headers')
    `;
  });

  afterAll(async () => {
    if (mailboxId) {
      const rows = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
      accessIds.push(...rows.map((row) => row.access_id));
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    }
    const uniqueAccessIds = [...new Set(accessIds)];
    if (uniqueAccessIds.length > 0) {
      await sql`DELETE FROM auth.access WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${uniqueAccessIds}::jsonb))`;
    }
    if (userIds.length > 0) {
      await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
    }
    if (serviceAccountIds.length > 0) {
      await sql`DELETE FROM auth.service_accounts WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${serviceAccountIds}::jsonb))`;
    }
    await sql`DELETE FROM mail.message_part_blobs WHERE content_hash = ${fillerHash}`;
    if (blobIds.length > 0) {
      await sql`DELETE FROM mail.message_part_blobs WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${blobIds}::jsonb))`;
    }
  });

  test("draft creation and send review name an unverified sender with a stable localizable reason", async () => {
    const [unverified] = await sql<{ id: string; from_address: string }[]>`
      SELECT id, from_address FROM mail.sender_identities
      WHERE mailbox_id = ${mailboxId}::uuid AND from_address = 'customer@example.com' AND status = 'unverified'
    `;
    if (!unverified || owner.actor.kind !== "user") throw new Error("Missing sender validation fixture");
    const input = {
      senderIdentityId: identityId,
      to: [{ address: "recipient@example.test" }],
      cc: [],
      bcc: [],
      quoteSource: null,
      subject: "Sender validation",
      body: "Hello",
      format: "plain" as const,
    };
    const actor = { kind: "user" as const, userId: owner.actor.user.id };
    const rejection = { code: "SENDER_IDENTITY_UNVERIFIED", status: 400, senderAddress: unverified.from_address };
    expect(
      await validateIdentity({ db: sql, mailboxId: "00000000-0000-4000-8000-000000000001", senderIdentityId: unverified.id }),
    ).toMatchObject({ ok: false, error: { ...rejection, senderAddress: null } });
    const [disabled] = await sql<{ id: string }[]>`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, label, from_address, automation_policy, is_default, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Disabled sender', 'disabled@example.test', 'disabled', false, 'disabled')
      RETURNING id
    `;
    if (!disabled) throw new Error("Missing disabled sender fixture");
    expect(await validateIdentity({ db: sql, mailboxId, senderIdentityId: disabled.id })).toMatchObject({
      ok: false,
      error: { ...rejection, senderAddress: null },
    });
    const invalidInput = { ...input, senderIdentityId: unverified.id };
    const prepared = await prepareDraftSeed({ context: owner, mailboxId, origin: { kind: "compose", input: invalidInput } });
    expect(prepared).toMatchObject({ ok: false, error: rejection });
    const rejectedCreate = await createDraft({ context: owner, mailboxId, input: invalidInput });
    expect(rejectedCreate).toMatchObject({ ok: false, error: rejection });

    const created = await createDraft({ context: owner, mailboxId, input });
    if (!created.ok) throw new Error(created.error.message);
    // An identity can lose verification after the draft was created, before review or execution.
    await sql`UPDATE mail.drafts SET sender_identity_id = ${unverified.id}::uuid WHERE id = ${created.data.id}::uuid`;
    for (const lock of [false, true]) {
      const sent = await sql.begin((db) =>
        loadSendContent({
          db,
          mailboxId,
          draftId: created.data.id,
          expectedRevision: created.data.revision,
          actor,
          context: owner,
          lock,
        }),
      );
      expect(sent).toMatchObject({ ok: false, error: rejection });
      if (!sent.ok) expect(localizeMailError(sent.error, "de").message).toContain(unverified.from_address);
    }
    const [after] = await sql<
      { revision: number | string; state: string }[]
    >`SELECT revision, state FROM mail.drafts WHERE id = ${created.data.id}::uuid`;
    expect(after?.state).toBe("draft");
    expect(Number(after?.revision)).toBe(created.data.revision);
  });

  test("persists self-addressed replies with no recipient but still refuses delivery", async () => {
    const [selfIdentity] = await sql<{ id: string }[]>`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, label, from_address, automation_policy, is_default, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Test', 'info@example.test', 'mailbox', false, 'verified')
      RETURNING id
    `;
    for (const intent of ["reply", "reply_all"] as const) {
      const date = new Date("2026-11-18T10:00:00.000Z");
      const [source] = await sql<{ id: string }[]>`
        INSERT INTO mail.message_contents (
          short_id, mailbox_id, message_id, subject, normalized_subject, internal_date, size_bytes,
          content_hash, hydration_status, plain_text
        ) VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<self-${intent}-${suffix}@example.test>`},
          'Note to self', 'note to self', ${date}, 64, ${(intent === "reply" ? "a" : "b").repeat(64)}, 'complete', 'Note to self')
        RETURNING id
      `;
      const [conversation] = await sql<{ id: string }[]>`
        INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_inbound_at, latest_message_at)
        VALUES (${newShortId()}, ${mailboxId}::uuid, 'Note to self', 'info@example.test', ${date}, ${date})
        RETURNING id
      `;
      await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
        VALUES (${conversation!.id}::uuid, ${source!.id}::uuid, ${date.getTime()}, 'headers')`;
      for (const role of ["from", "reply_to", "to", "cc"] as const) {
        await sql`INSERT INTO mail.message_addresses (message_id, role, position, email, normalized_email)
          VALUES (${source!.id}::uuid, ${role}, 0, 'info@example.test', 'info@example.test')`;
      }
      const result = await createDraft({
        context: owner,
        mailboxId,
        input: {
          conversationId: conversation!.id,
          sourceMessageId: source!.id,
          senderIdentityId: selfIdentity!.id,
          signatureTemplateId: null,
          quoteSource: null,
          intent,
          to: [],
          cc: [],
          bcc: [],
          subject: "",
          body: "Note to self",
          format: "plain",
        },
      });
      expect(result).toMatchObject({ ok: true, data: { intent, to: [], cc: [], bcc: [], subject: "Re: Note to self" } });
      if (!result.ok) continue;
      const send = await loadSendContent({
        db: sql,
        mailboxId,
        draftId: result.data.id,
        expectedRevision: result.data.revision,
        actor: { kind: "user", userId: userIds[0]! },
        context: owner,
      });
      expect(send).toMatchObject({ ok: false, error: { code: "BAD_INPUT", message: "At least one recipient is required before sending" } });
      if (!send.ok) expect(localizeMailError(send.error, "de").message).toBe("Gib mindestens eine Empfängeradresse an.");
      const switched = await switchDraftIntent({
        context: owner,
        mailboxId,
        draftId: result.data.id,
        expectedRevision: result.data.revision,
        intent: intent === "reply" ? "reply_all" : "reply",
      });
      expect(switched).toMatchObject({
        ok: true,
        data: { id: result.data.id, intent: intent === "reply" ? "reply_all" : "reply", to: [], cc: [], body: "Note to self" },
      });
      if (!switched.ok) continue;
      const discarded = await discardDraft({
        context: owner,
        mailboxId,
        draftId: switched.data.id,
        expectedRevision: switched.data.revision,
      });
      expect(discarded.ok).toBe(true);
      if (intent === "reply") {
        // Workflows are retired on feat/code. Gustav's suggestion uses the same preparation and insertion
        // as draft.create's materialization; empty recipients stay editable, but a human still cannot send them.
        const [account] = await sql<{ id: string }[]>`
          INSERT INTO auth.service_accounts (name, kind) VALUES ('Self-reply review agent', 'agent') RETURNING id
        `;
        if (!account) throw new Error("Self-reply review agent was not created");
        serviceAccountIds.push(account.id);
        const grant = await grantMailboxAccess({
          context: owner,
          mailboxId,
          principal: { type: "service_account", serviceAccountId: account.id },
          permission: "write",
        });
        if (!grant.ok) throw new Error(grant.error.message);
        accessIds.push(grant.data.id);
        const agent: MailRequestContext = {
          actor: {
            kind: "service_account",
            serviceAccount: {
              id: account.id,
              name: "Self-reply review agent",
              owner: { kind: "organization" },
              access: "own",
              managedBy: null,
              status: "active",
              appId: null,
              resourceType: null,
              resourceId: null,
              createdBy: null,
              createdAt: "2026-11-18T10:00:00.000Z",
            },
            delegatedUser: null,
            scopes: ["mail:write"],
            credentialId: null,
            credentialExpiresAt: null,
          },
          accessSubject: { type: "service_account", serviceAccountId: account.id },
        };
        const review = await createDraft({
          context: agent,
          mailboxId,
          input: {
            conversationId: conversation!.id,
            sourceMessageId: source!.id,
            senderIdentityId: selfIdentity!.id,
            signatureTemplateId: null,
            quoteSource: null,
            intent: "reply",
            to: [],
            cc: [],
            bcc: [],
            subject: "",
            body: "Review note to self",
            format: "plain",
          },
        });
        expect(review).toMatchObject({ ok: true, data: { deliveryClass: "normal" } });
        expect(review).toMatchObject({
          ok: true,
          data: { createdBy: { kind: "service_account", serviceAccountId: account.id }, suggestion: true },
        });
        if (review.ok) {
          expect(await getDraft(owner, mailboxId, review.data.id)).toMatchObject({
            ok: true,
            data: { to: [], cc: [], body: "Review note to self", intent: "reply" },
          });
          const suggestionSend = await loadSendContent({
            db: sql,
            mailboxId,
            draftId: review.data.id,
            expectedRevision: review.data.revision,
            actor: { kind: "user", userId: userIds[0]! },
            context: owner,
          });
          expect(suggestionSend).toMatchObject({
            ok: false,
            error: { code: "BAD_INPUT", message: "At least one recipient is required before sending" },
          });
        }
      }
    }
  });

  test("keeps a reply editable when the thread carries more references than a MIME message can", async () => {
    const overlongReference = `<${"x".repeat(1_200)}@example.com>`;
    const references = [...Array.from({ length: 600 }, (_, index) => `<thread-${index}@example.com>`), overlongReference];
    await sql`
      UPDATE mail.message_contents
      SET reference_ids = (SELECT array_agg(value) FROM jsonb_array_elements_text(${references}::jsonb))
      WHERE id = ${messageId}::uuid
    `;

    const draft = await createDraft({
      context: owner,
      mailboxId,
      input: {
        quoteSource: null,
        conversationId,
        intent: "reply",
        sourceMessageId: messageId,
        senderIdentityId: identityId,
        to: [],
        cc: [],
        bcc: [],
        subject: "Re: Long thread",
        body: "Reply body",
        format: "plain",
      },
    });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    // The unverified identity claiming the sender address must not remove it from the reply.
    expect(draft.data.to).toEqual([{ name: "Customer", address: "customer@example.com" }]);

    const edited = await updateDraft({
      context: owner,
      mailboxId,
      draftId: draft.data.id,
      expectedRevision: draft.data.revision,
      input: {
        quoteSource: null,
        senderIdentityId: identityId,
        to: draft.data.to,
        cc: [],
        bcc: [],
        subject: "Re: Long thread",
        body: "Edited reply body",
        format: "plain",
      },
    });
    expect(edited.ok && edited.data.body).toBe("Edited reply body");

    const [snapshot] = await sql<{ content_snapshot: { references: string[] } | string }[]>`
      SELECT content_snapshot
      FROM mail.draft_provider_snapshots
      WHERE draft_id = ${draft.data.id}::uuid AND direction = 'export'
      ORDER BY created_at DESC
      LIMIT 1
    `;
    const snapshotContent =
      typeof snapshot!.content_snapshot === "string"
        ? (JSON.parse(snapshot!.content_snapshot) as { references: string[] })
        : snapshot!.content_snapshot;
    expect(snapshotContent.references.length).toBe(500);
    expect(snapshotContent.references).not.toContain(overlongReference);
    expect(snapshotContent.references.at(-1)).toBe(`<draft-limit-${suffix}@example.com>`);
  });

  test("rejects an attachment that would push a draft past the projection and send limits", async () => {
    const draft = await createDraft({
      context: owner,
      mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: identityId,
        to: [{ name: "Customer", address: "customer@example.com" }],
        cc: [],
        bcc: [],
        subject: "Attachment limits",
        body: "Body",
        format: "plain",
      },
    });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    const [blob] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_part_blobs (content_hash, byte_length, chunk_size, chunk_count, complete, completed_at)
      VALUES (${fillerHash}, 1, 1048576, 1, true, now())
      RETURNING id
    `;
    const fill = async (count: number, byteLength: number): Promise<void> => {
      const shortIds = Array.from({ length: count }, () => newShortId());
      await sql`
        INSERT INTO mail.draft_attachments (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position)
        SELECT
          entry.short_id, ${draft.data.id}::uuid, ${blob!.id}::uuid, 'filler.bin', 'application/octet-stream',
          ${byteLength}, ${fillerHash}, 1000 + entry.ordinality::int
        FROM jsonb_array_elements_text(${shortIds}::jsonb) WITH ORDINALITY AS entry(short_id, ordinality)
      `;
    };
    const attach = async (revision: number) => {
      const upload = await createDraftAttachmentUpload({
        context: owner,
        mailboxId,
        draftId: draft.data.id,
        input: { filename: "extra.bin", contentType: "application/octet-stream", byteLength: 1 },
      });
      if (!upload.ok) throw new Error(upload.error.message);
      const appended = await appendDraftAttachmentUpload({
        context: owner,
        mailboxId,
        draftId: draft.data.id,
        uploadId: upload.data.id,
        offset: 0,
        bytes: Buffer.alloc(1, 9),
      });
      if (!appended.ok) throw new Error(appended.error.message);
      return finalizeDraftAttachmentUpload({
        context: owner,
        mailboxId,
        draftId: draft.data.id,
        uploadId: upload.data.id,
        expectedRevision: revision,
      });
    };

    await fill(200, 1);
    const beyondCount = await attach(draft.data.revision);
    expect(beyondCount.ok).toBe(false);
    if (!beyondCount.ok) {
      expect(beyondCount.error.status).toBe(400);
      expect(beyondCount.error.message).toContain("200 attachments");
    }
    await sql`DELETE FROM mail.draft_attachments WHERE draft_id = ${draft.data.id}::uuid`;

    await fill(2, 60 * 1024 * 1024);
    const beyondBytes = await attach(draft.data.revision);
    expect(beyondBytes.ok).toBe(false);
    if (!beyondBytes.ok) {
      expect(beyondBytes.error.status).toBe(400);
      expect(beyondBytes.error.message).toContain("100 MiB");
    }
  });

  test("keeps the original case of default carbon-copy recipients", async () => {
    await sql`
      UPDATE mail.sender_identities
      SET default_cc = ${[{ name: "Ops", address: "Ops@Example.com" }]}::jsonb
      WHERE id = ${identityId}::uuid
    `;
    const draft = await createDraft({
      context: owner,
      mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: identityId,
        to: [{ name: "Customer", address: "customer@example.com" }],
        cc: [],
        bcc: [],
        subject: "Default carbon copy",
        body: "Body",
        format: "plain",
      },
    });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(draft.data.cc).toEqual([{ name: "Ops", address: "Ops@Example.com" }]);
  });

  // This test exercises exclusive writer leases, which only lock mode uses.
  if (draftEditMode === "lock")
    test("lease answers distinguish live holders, stale tokens, and state mutex contention", async () => {
      const [grace] = await sql<{ id: string; uid: string; display_name: string; mail: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`lease-codes-${suffix}`}, 'local', 'user', 'Grace Example', ${`lease-codes-${suffix}@example.test`})
      RETURNING id, uid, display_name, mail
    `;
      if (!grace) throw new Error("Lease codes collaborator was not created");
      userIds.push(grace.id);
      const collaborator = userContext(grace.id, grace.uid, grace.display_name, grace.mail);
      const granted = await grantMailboxAccess({
        context: owner,
        mailboxId,
        principal: { type: "user", userId: grace.id },
        permission: "write",
      });
      expect(granted.ok).toBe(true);
      if (granted.ok) accessIds.push(granted.data.id);
      const created = await createDraft({
        context: owner,
        mailboxId,
        input: {
          quoteSource: null,
          senderIdentityId: identityId,
          to: [{ name: "Ada Example", address: "ada@example.test" }],
          cc: [],
          bcc: [],
          subject: "Lease codes",
          body: "Local text",
          format: "plain",
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const target = { mailboxId, draftId: created.data.id };
      const acquired = await acquireDraftLease({ ...target, context: owner });
      expect(acquired.ok).toBe(true);
      if (!acquired.ok) return;
      try {
        expect(await acquireDraftLease({ ...target, context: collaborator })).toMatchObject({
          ok: false,
          error: { code: DRAFT_LEASE_ERROR_CODES.HELD, status: 409 },
        });
        const stale = { ...target, context: owner, token: crypto.randomUUID() };
        expect(await heartbeatDraftLease(stale)).toMatchObject({
          ok: false,
          error: { code: DRAFT_LEASE_ERROR_CODES.NOT_OWNED, status: 409 },
        });
        expect(await releaseDraftLease(stale)).toMatchObject({
          ok: false,
          error: { code: DRAFT_LEASE_ERROR_CODES.NOT_OWNED, status: 409 },
        });
        let ran = false;
        expect(
          await withOwnedDraftLease({
            ...stale,
            operation: async () => {
              ran = true;
              return ok();
            },
          }),
        ).toMatchObject({ ok: false, error: { code: DRAFT_LEASE_ERROR_CODES.NOT_OWNED, status: 409 } });
        expect(ran).toBe(false);
        const mutex = lazySync((sync) =>
          sync.mutex({ id: "mail:draft-lease-state", ttlMs: 30_000, retry: { maxAttempts: 4, delayMs: 25 } }),
        );
        const lock = await mutex().acquire({ resource: created.data.id, ttlMs: 30_000 });
        expect(lock).not.toBeNull();
        if (lock) {
          try {
            expect(await heartbeatDraftLease({ ...target, context: owner, token: acquired.data.token })).toMatchObject({
              ok: false,
              error: { code: DRAFT_LEASE_ERROR_CODES.BUSY, status: 409 },
            });
          } finally {
            await mutex().release(lock);
          }
        }
      } finally {
        await releaseDraftLease({ ...target, context: owner, token: acquired.data.token });
      }

      // A repeated acquire from the same editor instance, e.g. after its answer was lost, returns its own lease.
      const editorId = crypto.randomUUID();
      const first = await acquireDraftLease({ ...target, context: owner, editorId });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      try {
        const renewed = await acquireDraftLease({ ...target, context: owner, editorId });
        expect(renewed).toMatchObject({
          ok: true,
          data: { token: first.data.token },
        });
        if (renewed.ok) expect(Date.parse(renewed.data.expiresAt)).toBeGreaterThan(Date.parse(first.data.expiresAt));
        for (const retry of [{ context: owner, editorId: crypto.randomUUID() }, { context: owner }]) {
          expect(await acquireDraftLease({ ...target, ...retry })).toMatchObject({ ok: true, data: { token: first.data.token } });
        }
        // A cancelled acquire or a closing own tab must not release another own writer.
        expect(await heartbeatDraftLease({ ...target, context: owner, token: first.data.token })).toMatchObject({ ok: true });
        expect(await releaseDraftLease({ ...target, context: owner, token: first.data.token })).toMatchObject({ ok: true });
        expect(await acquireDraftLease({ ...target, context: collaborator, editorId })).toMatchObject({
          ok: false,
          error: { code: DRAFT_LEASE_ERROR_CODES.HELD, status: 409 },
        });
      } finally {
        await releaseDraftLease({ ...target, context: owner, token: first.data.token });
      }
    });

  // This test exercises exclusive writer leases, which only lock mode uses.
  if (draftEditMode === "lock")
    test("protects the writer and preserves an offline proposal after takeover", async () => {
      const [collaboratorRow] = await sql<{ id: string; uid: string; display_name: string; mail: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`draft-lease-mate-${suffix}`}, 'local', 'user', 'Bea Mate', ${`draft-lease-mate-${suffix}@example.test`})
      RETURNING id, uid, display_name, mail
    `;
      if (!collaboratorRow) throw new Error("Draft lease test collaborator was not created");
      userIds.push(collaboratorRow.id);
      const collaborator = userContext(collaboratorRow.id, collaboratorRow.uid, collaboratorRow.display_name, collaboratorRow.mail);
      const granted = await grantMailboxAccess({
        context: owner,
        mailboxId,
        principal: { type: "user", userId: collaboratorRow.id },
        permission: "write",
      });
      if (granted.ok) accessIds.push(granted.data.id);

      const draft = await createDraft({
        context: owner,
        mailboxId,
        input: {
          quoteSource: null,
          senderIdentityId: identityId,
          to: [{ name: "Customer", address: "customer@example.com" }],
          cc: [],
          bcc: [],
          subject: "Shared draft",
          body: "Body",
          format: "plain",
        },
      });
      expect(draft.ok).toBe(true);
      if (!draft.ok) return;
      const content = {
        senderIdentityId: identityId,
        to: draft.data.to,
        cc: [],
        bcc: [],
        subject: "Shared draft",
        format: "plain" as const,
      };

      const lease = await acquireDraftLease({ context: owner, mailboxId, draftId: draft.data.id });
      expect(lease.ok).toBe(true);
      if (!lease.ok) return;

      const blocked = await updateDraft({
        context: collaborator,
        mailboxId,
        draftId: draft.data.id,
        expectedRevision: draft.data.revision,
        input: { ...content, body: "Collaborator body" },
      });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.error.code).toBe("DRAFT_LEASE_HELD");
        expect(blocked.error.status).toBe(409);
        expect(blocked.error.message).toContain("Ada Owner");
      }
      const [copies] = await sql<{ count: string | number }[]>`
      SELECT count(*) AS count FROM mail.draft_recovery_copies WHERE draft_id = ${draft.data.id}::uuid
    `;
      expect(Number(copies!.count)).toBe(0);

      const holderSave = await updateDraft({
        context: owner,
        mailboxId,
        draftId: draft.data.id,
        expectedRevision: draft.data.revision,
        input: { ...content, body: "Holder body" },
      });
      expect(holderSave.ok && holderSave.data.body).toBe("Holder body");
      if (!holderSave.ok) return;

      const takeover = await acquireDraftLease({ context: collaborator, mailboxId, draftId: draft.data.id, takeover: true });
      expect(takeover.ok).toBe(true);
      if (!takeover.ok) return;
      expect(await heartbeatDraftLease({ context: owner, mailboxId, draftId: draft.data.id, token: lease.data.token })).toMatchObject({
        ok: false,
        error: { code: DRAFT_LEASE_ERROR_CODES.NOT_OWNED },
      });

      const afterTakeover = await updateDraft({
        context: collaborator,
        mailboxId,
        draftId: draft.data.id,
        expectedRevision: holderSave.data.revision,
        input: { ...content, body: "Collaborator body" },
      });
      expect(afterTakeover.ok && afterTakeover.data.body).toBe("Collaborator body");
      if (!afterTakeover.ok) return;
      expect(
        await releaseDraftLease({ context: collaborator, mailboxId, draftId: draft.data.id, token: takeover.data.token }),
      ).toMatchObject({ ok: true });
      const offlineInput = await updateDraft({
        context: owner,
        mailboxId,
        draftId: draft.data.id,
        expectedRevision: holderSave.data.revision,
        input: { ...content, body: "Offline owner proposal" },
      });
      expect(offlineInput).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
      const recovery = await listDraftRecoveryCopies({ context: owner, mailboxId, draftId: draft.data.id });
      expect(recovery.ok && recovery.data.some((copy) => copy.content.body === "Offline owner proposal")).toBe(true);
      const [retained] = await sql<{ body_markdown: string }[]>`SELECT body_markdown FROM mail.drafts WHERE id = ${draft.data.id}::uuid`;
      expect(retained?.body_markdown).toBe("Collaborator body");
    });

  test.each(["", "   ", "A subject"])("reviews the saved subject %p before sending", async (subject) => {
    const draft = await createDraft({
      context: owner,
      mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: identityId,
        to: [{ address: "customer@example.com" }],
        cc: [],
        bcc: [],
        subject,
        body: "Hello",
        format: "plain",
      },
    });
    if (!draft.ok) throw new Error(draft.error.message);
    const target = { db: sql, mailboxId, draftId: draft.data.id, expectedRevision: draft.data.revision };
    const review = await reviewDraftComposeSafety({ ...target, context: owner });
    if (!review.ok) throw new Error(review.error.message);
    expect(review.data.warnings.map((warning) => warning.id)).toEqual(subject.trim() ? [] : ["missing_subject"]);
    const unapproved = await validateDraftComposeSafety(target);
    expect(unapproved.ok).toBe(Boolean(subject.trim()));
    const approval = {
      revision: review.data.revision,
      fingerprint: review.data.fingerprint,
      warningIds: review.data.warnings.map((warning) => warning.id),
    };
    expect(await validateDraftComposeSafety({ ...target, approval })).toMatchObject({ ok: true });
    if (!subject.trim()) {
      expect(await validateDraftComposeSafety({ ...target, approval: { ...approval, revision: approval.revision + 1 } })).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
      expect(await validateDraftComposeSafety({ ...target, approval: { ...approval, fingerprint: "0".repeat(64) } })).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
    }
  });

  test("refuses an unapproved send when template text would leave the mailbox verbatim", async () => {
    const draft = await createDraft({
      context: owner,
      mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: identityId,
        to: [{ name: "Customer", address: "customer@example.com" }],
        cc: [],
        bcc: [],
        subject: "Externally edited",
        body: "Regards\n{{ sender.email }}",
        format: "plain",
      },
    });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;

    const unapproved = await validateDraftComposeSafety({
      db: sql,
      mailboxId,
      draftId: draft.data.id,
      expectedRevision: draft.data.revision,
    });
    expect(unapproved.ok).toBe(false);
    if (!unapproved.ok) expect(unapproved.error.status).toBe(409);

    const review = await reviewDraftComposeSafety({
      context: owner,
      mailboxId,
      draftId: draft.data.id,
      expectedRevision: draft.data.revision,
    });
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    expect(review.data.warnings.map((warning) => warning.id)).toContain("unrendered_template");

    const approved = await validateDraftComposeSafety({
      db: sql,
      mailboxId,
      draftId: draft.data.id,
      expectedRevision: draft.data.revision,
      approval: {
        revision: review.data.revision,
        fingerprint: review.data.fingerprint,
        warningIds: review.data.warnings.map((warning) => warning.id),
      },
    });
    expect(approved.ok).toBe(true);
  });

  test("forwards the original attachments in their MIME order", async () => {
    const internalDate = new Date(Date.now() - 30 * 60_000);
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (
        short_id, mailbox_id, message_id, subject, normalized_subject, internal_date, size_bytes,
        content_hash, hydration_status, plain_text
      ) VALUES (
        ${newShortId()}, ${mailboxId}::uuid, ${`<forward-order-${suffix}@example.com>`}, 'Three files', 'three files',
        ${internalDate}, 256, ${"e".repeat(64)}, 'complete', 'See attached'
      )
      RETURNING id
    `;
    const [conversation] = await sql<{ id: string }[]>`
      INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_inbound_at, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Three files', 'customer@example.com', ${internalDate}, ${internalDate})
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, ${internalDate.getTime()}, 'headers')
    `;
    // MIME order is 2, 3, 10. The attachment ids sort the other way round, and the part paths sort
    // as text into 10, 2, 3, so neither the id nor the plain path may decide the order.
    const files = [
      { partPath: "2", filename: "first.txt", id: "ffffffff-0000-4000-8000-000000000000" },
      { partPath: "3", filename: "second.txt", id: "88888888-0000-4000-8000-000000000000" },
      { partPath: "10", filename: "third.txt", id: "11111111-0000-4000-8000-000000000000" },
    ];
    for (const file of files) {
      const bytes = Buffer.from(`${file.filename} ${suffix}`);
      const blob = await storeReadableBlob(Readable.from([bytes]), bytes.length);
      blobIds.push(blob.id);
      const [part] = await sql<{ id: string }[]>`
        INSERT INTO mail.message_parts (
          message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status
        ) VALUES (
          ${message!.id}::uuid, ${file.partPath}, 'text/plain', 'attachment', ${file.filename}, ${bytes.length}, ${blob.id}::uuid, 'complete'
        )
        RETURNING id
      `;
      await sql`
        INSERT INTO mail.attachments (
          id, short_id, message_id, part_id, filename, content_type, disposition, checksum, size_bytes, blob_id
        ) VALUES (
          ${file.id}::uuid, ${newShortId()}, ${message!.id}::uuid, ${part!.id}::uuid, ${file.filename}, 'text/plain',
          'attachment', ${blob.contentHash}, ${bytes.length}, ${blob.id}::uuid
        )
      `;
    }
    const expected = files.map((file, position) => ({ filename: file.filename, position }));
    const input = {
      quoteSource: null,
      conversationId: conversation!.id,
      intent: "forward" as const,
      sourceMessageId: message!.id,
      includeSourceAttachments: true,
      senderIdentityId: identityId,
      to: [],
      cc: [],
      bcc: [],
      subject: "Fwd: Three files",
      body: "Forwarding",
    };

    const seed = await prepareDraftSeed({ context: owner, mailboxId, origin: { kind: "compose", input } });
    expect(seed.ok).toBe(true);
    if (!seed.ok) return;
    expect(seed.data.attachments.map(({ filename, position }) => ({ filename, position }))).toEqual(expected);

    const draft = await createDraft({ context: owner, mailboxId, input: { ...input, format: "plain" } });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(draft.data.attachments.map(({ filename, position }) => ({ filename, position }))).toEqual(expected);
  });
  if (draftEditMode === "shared")
    test("shared editors preserve offline text and lost-response retries without an exclusive writer", async () => {
      const [collaboratorRow] = await sql<{ id: string; uid: string; display_name: string; mail: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${`draft-shared-mate-${suffix}`}, 'local', 'user', 'Bea Mate', ${`shared-mate-${suffix}@example.test`})
      RETURNING id, uid, display_name, mail`;
      if (!collaboratorRow) throw new Error("Shared draft collaborator was not created");
      userIds.push(collaboratorRow.id);
      const collaborator = userContext(collaboratorRow.id, collaboratorRow.uid, collaboratorRow.display_name, collaboratorRow.mail);
      const granted = await grantMailboxAccess({
        context: owner,
        mailboxId,
        principal: { type: "user", userId: collaboratorRow.id },
        permission: "write",
      });
      if (!granted.ok) throw new Error(granted.error.message);
      accessIds.push(granted.data.id);
      const input = {
        senderIdentityId: identityId,
        signatureTemplateId: null,
        quoteSource: null,
        to: [],
        cc: [],
        bcc: [],
        subject: "Offline shared editing",
        body: "One\nTwo\nThree",
        format: "plain" as const,
      };
      const created = await createDraft({ context: owner, mailboxId, input });
      if (!created.ok) throw new Error(created.error.message);
      const target = { mailboxId, draftId: created.data.id };
      const unchanged = await updateDraft({ ...target, context: owner, expectedRevision: created.data.revision, input });
      expect(unchanged).toMatchObject({ ok: true, data: { body: input.body } });
      if (!unchanged.ok) throw new Error(unchanged.error.message);
      const baseRevision = unchanged.data.revision;
      const lease = await acquireDraftLease({ ...target, context: owner });
      if (!lease.ok) throw new Error(lease.error.message);
      try {
        const current = await updateDraft({
          ...target,
          context: owner,
          expectedRevision: baseRevision,
          input: { ...input, body: "One owner\nTwo\nThree" },
        });
        if (!current.ok) throw new Error(current.error.message);
        // The second editor reconnects with the old revision while the first still has a legacy lease.
        const offline = { ...input, body: "One\nTwo\nThree offline" };
        const merged = await updateDraft({ ...target, context: collaborator, expectedRevision: baseRevision, input: offline });
        if (!merged.ok) throw new Error(merged.error.message);
        expect(merged.data.body).toBe("One owner\nTwo\nThree offline");
        const retry = await updateDraft({ ...target, context: collaborator, expectedRevision: baseRevision, input: offline });
        expect(retry).toMatchObject({ ok: true, data: { body: merged.data.body, revision: merged.data.revision, recoveryCopyCount: 0 } });
      } finally {
        await releaseDraftLease({ ...target, context: owner, token: lease.data.token });
      }
    });

  // This test exercises exclusive writer leases, which only lock mode uses.
  if (draftEditMode === "lock")
    test("lock draft no-op saves and a lost-response retry keep the confirmed revision", async () => {
      const created = await createDraft({
        context: owner,
        mailboxId,
        input: {
          quoteSource: null,
          senderIdentityId: identityId,
          to: [],
          cc: [],
          bcc: [],
          subject: "Autosave",
          body: "Initial",
          format: "plain",
        },
      });
      if (!created.ok) throw new Error(created.error.message);
      const target = { context: owner, mailboxId, draftId: created.data.id };
      const {
        senderIdentityId,
        signatureTemplateId,
        to,
        cc,
        bcc,
        subject,
        body,
        format,
        priority,
        requestDeliveryReceipt,
        requestReadReceipt,
      } = created.data;
      const initialContent = {
        quoteSource: null,
        senderIdentityId,
        signatureTemplateId,
        to,
        cc,
        bcc,
        subject,
        body,
        format,
        priority,
        requestDeliveryReceipt,
        requestReadReceipt,
      };
      const unchanged = await updateDraft({ ...target, expectedRevision: created.data.revision, input: initialContent });
      if (!unchanged.ok) throw new Error(JSON.stringify(unchanged.error));
      expect(unchanged.ok).toBe(true);
      expect(unchanged.data.revision).toBe(created.data.revision);
      const input = { ...initialContent, body: "Saved before timeout" };
      const saved = await updateDraft({ ...target, expectedRevision: created.data.revision, input });
      if (!saved.ok) throw new Error(saved.error.message);
      const retried = await updateDraft({ ...target, expectedRevision: created.data.revision, input });
      expect(retried.ok).toBe(true);
      if (!retried.ok) throw new Error(retried.error.message);
      expect(retried.data.revision).toBe(saved.data.revision);
      expect(retried.data.recoveryCopyCount).toBe(0);
      const later = await updateDraft({ ...target, expectedRevision: retried.data.revision, input: { ...input, body: "Latest typing" } });
      expect(later.ok).toBe(true);
      if (!later.ok) throw new Error(later.error.message);
      expect(later.data.body).toBe("Latest typing");
      const stale = await updateDraft({ ...target, expectedRevision: created.data.revision, input });
      expect(stale.ok).toBe(false);
      expect(!stale.ok && stale.error.code).toBe("CONFLICT");
      const copies = await listDraftRecoveryCopies(target);
      if (!copies.ok || !copies.data[0]) throw new Error("Missing conflicting input copy");
      const bytes = Buffer.from(`Recovery attachment ${suffix}`);
      const blob = await storeReadableBlob(Readable.from([bytes]), bytes.length);
      blobIds.push(blob.id);
      await sql`
      INSERT INTO mail.draft_attachments (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position)
      VALUES (${newShortId()}, ${created.data.id}::uuid, ${blob.id}::uuid, 'peer.txt', 'text/plain', ${bytes.length}, ${blob.contentHash}, 0)
    `;
      // A prior rejected write can have retained this exact version without an
      // attachment snapshot. Restore must upgrade that copy instead of skipping it.
      const peerContent = { ...initialContent, body: "Latest typing" };
      if (owner.actor.kind !== "user") throw new Error("Expected a user actor");
      await sql`
      INSERT INTO mail.draft_recovery_copies (draft_id, base_revision, content, content_hash, creator_kind, creator_id)
      VALUES (${created.data.id}::uuid, ${later.data.revision}, ${peerContent}::jsonb, ${sha256Json(peerContent)}, 'user', ${owner.actor.user.id}::uuid)
    `;
      const lease = await acquireDraftLease(target);
      if (!lease.ok) throw new Error(lease.error.message);
      try {
        const restored = await restoreDraftRecoveryCopy({
          ...target,
          recoveryCopyId: copies.data[0].id,
          expectedRevision: later.data.revision,
          leaseToken: lease.data.token,
        });
        if (!restored.ok) throw new Error(restored.error.message);
        expect(restored.data.body).toBe("Saved before timeout");
        const retained = await listDraftRecoveryCopies(target);
        if (!retained.ok) throw new Error(retained.error.message);
        const previous = retained.data.find((copy) => !copy.restoredAt && copy.content.body === "Latest typing");
        expect(previous).toBeDefined();
        const [snapshot] = await sql<
          { has_attachment_snapshot: boolean }[]
        >`SELECT has_attachment_snapshot FROM mail.draft_recovery_copies WHERE id = ${previous!.id}::uuid`;
        expect(snapshot?.has_attachment_snapshot).toBe(true);
        const removed = await removeDraftAttachment({
          ...target,
          attachmentId: restored.data.attachments[0]!.id,
          expectedRevision: restored.data.revision,
        });
        if (!removed.ok) throw new Error(removed.error.message);
        const recoveredPeer = await restoreDraftRecoveryCopy({
          ...target,
          recoveryCopyId: previous!.id,
          expectedRevision: removed.data.revision,
          leaseToken: lease.data.token,
        });
        if (!recoveredPeer.ok) throw new Error(recoveredPeer.error.message);
        expect(recoveredPeer.data.body).toBe("Latest typing");
        expect(recoveredPeer.data.attachments.map((attachment) => attachment.filename)).toEqual(["peer.txt"]);
      } finally {
        await releaseDraftLease({ ...target, token: lease.data.token });
      }
    });
};

for (const draftEditMode of ["shared", "lock"] as const) suite(`mail draft limits (${draftEditMode})`, () => draftModeTests(draftEditMode));
