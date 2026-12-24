import { afterAll, beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { MAX_DRAFT_ATTACHMENT_BYTES } from "../contracts";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import type { MailRequestContext } from "./auth";
import { acquireDraftLease, getDraftLease, releaseDraftLease } from "./draft-leases";
import { MAX_DRAFT_ATTACHMENTS } from "./draft-provider-mime";
import { copyDraftAsNew, createDraft, getDraft, removeDraftAttachment } from "./drafts";
import { createMailbox, updateMailbox } from "./mailboxes";
import { createBlobReadable, storeReadableBlob } from "./message-blobs";

const suite = suiteFor("database", "nats");

for (const mode of ["shared", "lock"] as const)
  suite(`copy a draft as new (${mode})`, () => {
    const userIds: string[] = [];
    const mailboxIds: string[] = [];
    const blobIds: string[] = [];
    let owner: MailRequestContext;
    let reader: MailRequestContext;
    let outsider: MailRequestContext;
    let sourceMailboxId = "";
    let targetMailboxId = "";
    let sourceSenderId = "";
    let targetSenderId = "";
    const bytes = Buffer.from(`Invented draft attachment in ${mode} mode.`);

    const person = async (label: string): Promise<MailRequestContext> => {
      const uid = `draft-copy-${label}-${crypto.randomUUID()}`;
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, display_name, mail)
        VALUES (${uid}, 'local', 'user', ${label}, ${`${uid}@example.test`}) RETURNING id
      `;
      if (!row) throw new Error("Missing draft-copy user");
      userIds.push(row.id);
      const user = {
        id: row.id,
        uid,
        provider: "local",
        profile: "user",
        displayName: label,
        givenname: label,
        sn: "Copy",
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
      return { actor: { kind: "user", user }, accessSubject: { type: "user", userId: row.id }, requestId: "draft-copy-test" };
    };

    const mailbox = async (name: string) => {
      const created = unwrap(await createMailbox(owner, { name }));
      mailboxIds.push(created.id);
      if (mode === "lock") unwrap(await updateMailbox({ context: owner, mailboxId: created.id, draftEditMode: mode }));
      const [identity] = await sql<{ id: string }[]>`
        INSERT INTO mail.sender_identities
          (short_id, mailbox_id, label, display_name, from_address, automation_policy, is_default, status)
        VALUES (${newShortId()}, ${created.id}::uuid, ${name}, ${name}, ${`${newShortId()}@example.test`}, 'disabled', true, 'verified')
        RETURNING id
      `;
      if (!identity) throw new Error("Missing draft-copy sender");
      return { mailboxId: created.id, senderId: identity.id };
    };

    const grant = async (
      mailboxId: string,
      context: MailRequestContext,
      permission: "read" | "write",
      scope: "mailbox" | "assigned" = "mailbox",
    ) => {
      if (context.accessSubject.type !== "user") throw new Error("Expected a person");
      unwrap(await grantMailboxAccess({ context: owner, mailboxId, principal: context.accessSubject, permission, scope }));
    };

    const source = async (cc = [{ address: "cc@example.test" }]) => {
      const draft = unwrap(
        await createDraft({
          context: owner,
          mailboxId: sourceMailboxId,
          input: {
            senderIdentityId: sourceSenderId,
            to: [{ name: "Recipient", address: "recipient@example.test" }],
            cc,
            bcc: [{ address: "bcc@example.test" }],
            subject: "Invented draft copy",
            body: mode === "shared" ? "**A shared draft**" : "A locked draft",
            format: mode === "shared" ? "markdown" : "plain",
            signatureTemplateId: null,
            quoteSource: null,
          },
        }),
      );
      const blob = await storeReadableBlob(Readable.from([bytes]), bytes.length);
      blobIds.push(blob.id);
      await sql`
        INSERT INTO mail.draft_attachments (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position)
        VALUES (${newShortId()}, ${draft.id}::uuid, ${blob.id}::uuid, 'example.txt', 'text/plain', ${bytes.length}, ${blob.contentHash}, 0)
      `;
      return unwrap(await getDraft(owner, sourceMailboxId, draft.id));
    };

    const snapshot = async (draftId: string) => {
      const [row] = await sql<{ draft: unknown; attachments: unknown }[]>`
        SELECT to_jsonb(d) AS draft,
          (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM mail.draft_attachments a WHERE a.draft_id = d.id) AS attachments
        FROM mail.drafts d WHERE id = ${draftId}::uuid
      `;
      return row;
    };

    const counts = async () => {
      const [row] = await sql<{ drafts: number; attachments: number; events: number }[]>`
        SELECT
          (SELECT count(*)::int FROM mail.drafts WHERE mailbox_id = ANY(${mailboxIds}::uuid[])) AS drafts,
          (SELECT count(*)::int FROM mail.draft_attachments a JOIN mail.drafts d ON d.id = a.draft_id
            WHERE d.mailbox_id = ANY(${mailboxIds}::uuid[])) AS attachments,
          (SELECT count(*)::int FROM mail.activity_events WHERE mailbox_id = ANY(${mailboxIds}::uuid[])) AS events
      `;
      return row;
    };

    beforeAll(async () => {
      owner = await person("Author");
      reader = await person("Reader");
      outsider = await person("Outsider");
      const sourceBox = await mailbox("Source");
      sourceMailboxId = sourceBox.mailboxId;
      sourceSenderId = sourceBox.senderId;
      const target = await mailbox("Target");
      targetMailboxId = target.mailboxId;
      targetSenderId = target.senderId;
      await grant(sourceMailboxId, reader, "read");
      await grant(targetMailboxId, reader, "write");
      // Copy must preserve the source recipients even when the target has automatic copies configured.
      await sql`UPDATE mail.sender_identities SET default_cc = ${[{ address: "default-cc@example.test" }]}::jsonb,
        default_bcc = ${[{ address: "default-bcc@example.test" }]}::jsonb WHERE id = ${targetSenderId}::uuid`;
    });

    afterAll(async () => {
      const grants = mailboxIds.length
        ? await sql<{ access_id: string }[]>`
        SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ANY(${mailboxIds}::uuid[])
        UNION SELECT access_id FROM mail.mailbox_assigned_access WHERE mailbox_id = ANY(${mailboxIds}::uuid[])
      `
        : [];
      if (mailboxIds.length) await sql`DELETE FROM mail.mailboxes WHERE id = ANY(${mailboxIds}::uuid[])`;
      if (grants.length) await sql`DELETE FROM auth.access WHERE id = ANY(${grants.map((grant) => grant.access_id)}::uuid[])`;
      if (userIds.length) await sql`DELETE FROM auth.users WHERE id = ANY(${userIds}::uuid[])`;
      if (blobIds.length) await sql`DELETE FROM mail.message_part_blobs WHERE id = ANY(${blobIds}::uuid[])`;
    });

    test("a read-only member copies another person's draft, attachment bytes and one audit event without touching the source", async () => {
      const original = await source();
      const target = { context: owner, mailboxId: sourceMailboxId, draftId: original.id };
      const lease = mode === "lock" ? unwrap(await acquireDraftLease({ ...target, editorId: crypto.randomUUID() })) : null;
      try {
        const before = await snapshot(original.id);
        const leaseBefore = await getDraftLease(target);
        const copied = unwrap(
          await copyDraftAsNew({
            context: reader,
            mailboxId: sourceMailboxId,
            draftId: original.id,
            targetMailboxId,
            idempotencyKey: crypto.randomUUID(),
          }),
        );
        expect(copied.id).not.toBe(original.id);
        expect(copied).toMatchObject({
          mailboxId: targetMailboxId,
          senderIdentityId: targetSenderId,
          intent: "new",
          conversationId: null,
          sourceMessageId: null,
          derivedFromMessageId: null,
          derivationKind: null,
          to: original.to,
          cc: original.cc,
          bcc: original.bcc,
          subject: original.subject,
          body: original.body,
          format: original.format,
          createdBy: reader.actor.kind === "user" ? { kind: "user", userId: reader.actor.user.id } : {},
        });
        expect(copied.attachments).toHaveLength(1);
        const attachment = copied.attachments[0]!;
        expect(attachment.id).not.toBe(original.attachments[0]!.id);
        expect(attachment.contentHash).toBe(original.attachments[0]!.contentHash);
        const [stored] = await sql<{ blob_id: string }[]>`SELECT blob_id FROM mail.draft_attachments WHERE id = ${attachment.id}::uuid`;
        if (!stored) throw new Error("Missing copied attachment");
        const chunks: Buffer[] = [];
        for await (const chunk of createBlobReadable(stored.blob_id)) chunks.push(Buffer.from(chunk));
        expect(Buffer.concat(chunks)).toEqual(bytes);
        expect(await snapshot(original.id)).toEqual(before);
        expect(await getDraftLease(target)).toEqual(leaseBefore);
        const events = await sql<{ action: string; metadata: Record<string, unknown> }[]>`
          SELECT action, metadata FROM mail.activity_events WHERE target_id = ${copied.id}::uuid ORDER BY created_at
        `;
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          action: "draft.copied",
          metadata: { sourceMailboxId, sourceDraftId: original.id, targetMailboxId, attachmentCount: 1 },
        });
        const [projection] = await sql<{ content_snapshot: { attachments: { contentHash: string }[] } }[]>`
          SELECT content_snapshot FROM mail.draft_provider_snapshots WHERE draft_id = ${copied.id}::uuid
        `;
        expect(projection?.content_snapshot.attachments).toHaveLength(1);
        expect(projection?.content_snapshot.attachments[0]?.contentHash).toBe(attachment.contentHash);
        unwrap(
          await removeDraftAttachment({
            context: reader,
            mailboxId: targetMailboxId,
            draftId: copied.id,
            attachmentId: attachment.id,
            expectedRevision: copied.revision,
          }),
        );
        expect(await snapshot(original.id)).toEqual(before);
      } finally {
        if (lease) unwrap(await releaseDraftLease({ ...target, token: lease.token }));
      }
    });

    test("200 Cc recipients remain valid without applying the target's default Cc or Bcc", async () => {
      const original = await source(Array.from({ length: 200 }, (_, index) => ({ address: `cc-${index}@example.test` })));
      const copied = unwrap(
        await copyDraftAsNew({
          context: reader,
          mailboxId: sourceMailboxId,
          draftId: original.id,
          targetMailboxId,
          idempotencyKey: crypto.randomUUID(),
        }),
      );
      expect(copied.to).toEqual(original.to);
      expect(copied.cc).toEqual(original.cc);
      expect(copied.bcc).toEqual(original.bcc);
    });

    test("concurrent requests and a lost-response retry produce one draft, attachment set and activity", async () => {
      const original = await source();
      const before = await counts();
      const request = {
        context: reader,
        mailboxId: sourceMailboxId,
        draftId: original.id,
        targetMailboxId,
        idempotencyKey: crypto.randomUUID(),
      };
      const copies = (await Promise.all([copyDraftAsNew(request), copyDraftAsNew(request)])).map(unwrap);
      const retried = unwrap(await copyDraftAsNew(request));
      expect(copies[1]!.id).toBe(copies[0]!.id);
      expect(retried.id).toBe(copies[0]!.id);
      expect(retried.attachments.map((attachment) => attachment.id)).toEqual(copies[0]!.attachments.map((attachment) => attachment.id));
      expect(await counts()).toEqual({ drafts: before!.drafts + 1, attachments: before!.attachments + 1, events: before!.events + 1 });
      const [activity] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM mail.activity_events WHERE target_id = ${retried.id}::uuid AND action = 'draft.copied'
      `;
      expect(activity?.count).toBe(1);
    });

    test("the same author's key conflicts with a different source or target", async () => {
      const original = await source();
      const another = await source();
      const request = {
        context: owner,
        mailboxId: sourceMailboxId,
        draftId: original.id,
        targetMailboxId,
        idempotencyKey: crypto.randomUUID(),
      };
      unwrap(await copyDraftAsNew(request));
      const before = await counts();
      for (const changed of [{ draftId: another.id }, { targetMailboxId: sourceMailboxId }]) {
        expect(await copyDraftAsNew({ ...request, ...changed })).toMatchObject({
          ok: false,
          error: { status: 409, code: "IDEMPOTENCY_CONFLICT" },
        });
      }
      expect(await counts()).toEqual(before);
    });

    // A retry answers only with a copy that is still in its target: once someone moved it to another mailbox (where the
    // author may not look) and wrote there, the retry gets a conflict and none of that content.
    test("a retry after the copy moved to another mailbox answers with a conflict and none of its content", async () => {
      const original = await source();
      const request = {
        context: reader,
        mailboxId: sourceMailboxId,
        draftId: original.id,
        targetMailboxId,
        idempotencyKey: crypto.randomUUID(),
      };
      const copy = unwrap(await copyDraftAsNew(request));
      const elsewhere = await mailbox("Elsewhere");
      await sql`
        UPDATE mail.drafts SET mailbox_id = ${elsewhere.mailboxId}::uuid, sender_identity_id = ${elsewhere.senderId}::uuid,
          subject = 'Written after the move', body_markdown = 'Only for Elsewhere'
        WHERE id = ${copy.id}::uuid
      `;
      const before = await counts();
      const retried = await copyDraftAsNew(request);
      expect(retried).toMatchObject({ ok: false, error: { status: 409, code: "IDEMPOTENCY_CONFLICT" } });
      expect(JSON.stringify(retried)).not.toContain("Elsewhere");
      expect(JSON.stringify(retried)).not.toContain("Written after the move");
      expect(await counts()).toEqual(before);
    });

    test("different authors may use the same key independently", async () => {
      const original = await source();
      const request = { mailboxId: sourceMailboxId, draftId: original.id, targetMailboxId, idempotencyKey: crypto.randomUUID() };
      const first = unwrap(await copyDraftAsNew({ ...request, context: owner }));
      const second = unwrap(await copyDraftAsNew({ ...request, context: reader }));
      expect(second.id).not.toBe(first.id);
    });

    test("a target without write access creates no draft, attachment or audit entry", async () => {
      const original = await source();
      const target = await mailbox("Read only");
      await grant(target.mailboxId, reader, "read");
      const before = await counts();
      expect(
        await copyDraftAsNew({
          context: reader,
          mailboxId: sourceMailboxId,
          draftId: original.id,
          targetMailboxId: target.mailboxId,
          idempotencyKey: crypto.randomUUID(),
        }),
      ).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await counts()).toEqual(before);
    });

    test("an unreadable source has the same not-found answer as a missing source", async () => {
      const original = await source();
      await grant(targetMailboxId, outsider, "write");
      const before = await counts();
      const request = { context: outsider, mailboxId: sourceMailboxId, targetMailboxId, idempotencyKey: crypto.randomUUID() };
      const denied = await copyDraftAsNew({ ...request, draftId: original.id });
      expect(denied).toMatchObject({ ok: false, error: { status: 404 } });
      expect(await copyDraftAsNew({ ...request, draftId: crypto.randomUUID() })).toEqual(denied);
      expect(await counts()).toEqual(before);
    });

    test("a writable source mailbox also accepts an independent copy", async () => {
      const original = await source();
      const before = await snapshot(original.id);
      const copied = unwrap(
        await copyDraftAsNew({
          context: owner,
          mailboxId: sourceMailboxId,
          draftId: original.id,
          targetMailboxId: sourceMailboxId,
          idempotencyKey: crypto.randomUUID(),
        }),
      );
      expect(copied).toMatchObject({ mailboxId: sourceMailboxId, senderIdentityId: sourceSenderId, intent: "new", conversationId: null });
      expect(copied.id).not.toBe(original.id);
      expect(copied.attachments[0]?.id).not.toBe(original.attachments[0]?.id);
      expect(await snapshot(original.id)).toEqual(before);
    });

    test("copying an unopened draft does not seed or otherwise update its document", async () => {
      const original = unwrap(
        await createDraft({
          context: owner,
          mailboxId: sourceMailboxId,
          input: {
            senderIdentityId: sourceSenderId,
            quoteSource: null,
            to: [],
            cc: [],
            bcc: [],
            subject: "Unopened",
            body: "Unopened text",
          },
        }),
      );
      const before = await snapshot(original.id);
      const copied = unwrap(
        await copyDraftAsNew({
          context: reader,
          mailboxId: sourceMailboxId,
          draftId: original.id,
          targetMailboxId,
          idempotencyKey: crypto.randomUUID(),
        }),
      );
      expect(copied.body).toBe(original.body);
      expect(await snapshot(original.id)).toEqual(before);
    });

    test("assigned-only target writers cannot start a new conversation", async () => {
      const original = await source();
      const target = await mailbox("Assigned only");
      await grant(target.mailboxId, reader, "write", "assigned");
      const before = await counts();
      expect(
        await copyDraftAsNew({
          context: reader,
          mailboxId: sourceMailboxId,
          draftId: original.id,
          targetMailboxId: target.mailboxId,
          idempotencyKey: crypto.randomUUID(),
        }),
      ).toMatchObject({ ok: false, error: { status: 403, message: "New conversations require mailbox-wide write access" } });
      expect(await counts()).toEqual(before);
    });

    test("attachment count and byte limits reject the entire copy", async () => {
      const original = await source();
      const [blob] = await sql<{ blob_id: string }[]>`SELECT blob_id FROM mail.draft_attachments WHERE draft_id = ${original.id}::uuid`;
      if (!blob) throw new Error("Missing attachment limit fixture");
      const shortIds = Array.from({ length: MAX_DRAFT_ATTACHMENTS }, () => newShortId());
      await sql`
        INSERT INTO mail.draft_attachments (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position)
        SELECT item.short_id, ${original.id}::uuid, ${blob.blob_id}::uuid, 'extra.txt', 'text/plain', ${bytes.length},
          ${original.attachments[0]!.contentHash}, item.position::int
        FROM unnest(${shortIds}::text[]) WITH ORDINALITY AS item(short_id, position)
      `;
      const request = {
        context: reader,
        mailboxId: sourceMailboxId,
        draftId: original.id,
        targetMailboxId,
        idempotencyKey: crypto.randomUUID(),
      };
      let before = await counts();
      expect(await copyDraftAsNew(request)).toMatchObject({ ok: false, error: { status: 400 } });
      expect(await counts()).toEqual(before);
      await sql`DELETE FROM mail.draft_attachments WHERE draft_id = ${original.id}::uuid AND id <> ${original.attachments[0]!.id}::uuid`;
      // Invented metadata tests the service's size guard without allocating 100 MiB of fixture bytes.
      await sql`UPDATE mail.message_part_blobs SET byte_length = ${MAX_DRAFT_ATTACHMENT_BYTES + 1} WHERE id = ${blob.blob_id}::uuid`;
      await sql`UPDATE mail.draft_attachments SET byte_length = ${MAX_DRAFT_ATTACHMENT_BYTES + 1} WHERE draft_id = ${original.id}::uuid`;
      before = await counts();
      expect(await copyDraftAsNew(request)).toMatchObject({ ok: false, error: { status: 400 } });
      expect(await counts()).toEqual(before);
    });
  });
