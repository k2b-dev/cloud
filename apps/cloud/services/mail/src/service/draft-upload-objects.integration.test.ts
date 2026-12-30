import { beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { accounts, coreSettings } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { prepareDraftSendBinding } from "../../test/fixtures/draft-send";
import { useMailObjectStore } from "../../test/fixtures/mail-object-store";
import { logoPng } from "../../test/mailbox-logo-fixtures";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { activateMailObjects } from "./blob-activation";
import { collectMailObjects, MAIL_OBJECT_LIMIT, objectFile, DRAFT_OBJECT_PART_BYTES as partSize } from "./blob-objects";
import { createActorCommand } from "./commands";
import { reviewDraftComposeSafety } from "./compose-safety";
import { getMailboxComposeLogo, updateMailboxComposeLogo } from "./compose-templates";
import {
  appendDraftAttachmentUpload,
  cancelDraftAttachmentUpload,
  createDraftAttachmentUpload,
  finalizeDraftAttachmentUpload,
  getDraftAttachmentUpload,
  uploadDraftAttachmentStream,
} from "./draft-uploads";
import { createDraft } from "./drafts";
import { createMailbox } from "./mailboxes";
import { getStoredBlob, readStoredBlobPrefix } from "./message-blobs";
import { hydrateMessageFromSource } from "./message-hydration";
import { requireLoadedAttachments } from "./message-text-state";
import { getMessage, openAttachment } from "./messages";

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("Resumable Mail drafts on S3", () => {
  const bucket = useMailObjectStore();
  let context: MailRequestContext, mailboxId: string, senderIdentityId: string;
  const start = async (byteLength: number) => {
    const draft = unwrap(
      await createDraft({
        context,
        mailboxId,
        input: {
          senderIdentityId,
          to: [{ address: "recipient@example.test" }],
          cc: [],
          bcc: [],
          subject: "Files",
          body: "Attached",
          format: "plain",
          quoteSource: null,
        },
      }),
    );
    const upload = unwrap(
      await createDraftAttachmentUpload({
        context,
        mailboxId,
        draftId: draft.id,
        input: { filename: "draft.bin", contentType: "application/octet-stream", byteLength },
      }),
    );
    const target = { context, mailboxId, draftId: draft.id, uploadId: upload.id };
    return {
      target,
      upload,
      revision: draft.revision,
      append: (offset: number, bytes: Uint8Array) => appendDraftAttachmentUpload({ ...target, offset, bytes }),
      finish: (expectedRevision = draft.revision) => finalizeDraftAttachmentUpload({ ...target, expectedRevision }),
    };
  };
  let legacy: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users(uid,provider,profile,display_name) VALUES(${"mail-s3-" + crypto.randomUUID()},'local','user','Test') RETURNING id`;
    const user = await accounts.users.get({ id: row!.id });
    if (!user) throw new Error("Missing test user");
    context = { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } };
    mailboxId = unwrap(await createMailbox(context, { name: "Drafts on S3" })).id;
    const [sender] = await sql<{ id: string }[]>`
      INSERT INTO mail.sender_identities(short_id,mailbox_id,label,display_name,from_address,automation_policy,is_default,status)
      VALUES(${newShortId()},${mailboxId}::uuid,'Writer','Writer','writer@example.test','disabled',true,'verified') RETURNING id`;
    senderIdentityId = sender!.id;
    legacy = await start(3);
    await activateMailObjects(bucket);
  });

  test("a legacy upload may finish in SQL after activation", async () => {
    expect(legacy.upload.chunkSize).toBe(1024 ** 2);
    unwrap(await legacy.append(0, Buffer.from("old")));
    const draft = unwrap(await legacy.finish());
    expect(draft.attachments).toHaveLength(1);
    expect(
      await sql`SELECT 1 FROM mail.draft_attachments a JOIN mail.message_part_chunks c ON c.blob_id=a.blob_id WHERE draft_id=${draft.id}::uuid`,
    ).toHaveLength(1);
  });

  for (const size of [0, 37, partSize, partSize + 31, 100 * 1024 ** 2]) {
    test(`accepts ${size} bytes, including retries, without staging any SQL chunks`, async () => {
      const session = await start(size);
      expect(session.upload.chunkSize).toBe(partSize);
      const hash = new Bun.CryptoHasher("sha256");
      for (let offset = 0; offset < size; offset += partSize) {
        const bytes = Buffer.alloc(Math.min(size - offset, partSize), offset / partSize + 1);
        hash.update(bytes);
        const accepted = unwrap(await session.append(offset, bytes));
        expect(accepted.receivedBytes).toBe(offset + bytes.byteLength);
        if (offset === 0) {
          expect(unwrap(await session.append(offset, bytes)).receivedBytes).toBe(accepted.receivedBytes);
          expect(await session.append(offset, Buffer.alloc(bytes.length, 90))).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
        }
      }
      expect(unwrap(await getDraftAttachmentUpload(session.target)).state).toBe("uploaded");
      // The first complete reaches S3 but loses the SQL commit to a newer revision.
      if (size === partSize + 31)
        expect(await session.finish(session.revision + 1)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
      const attached = unwrap(await session.finish());
      expect(attached.attachments).toHaveLength(1);
      expect(unwrap(await session.finish()).revision).toBe(attached.revision);
      const [row] = await sql<{ id: string }[]>`SELECT blob_id AS id FROM mail.draft_attachments WHERE draft_id=${attached.id}::uuid`;
      const blob = await getStoredBlob(row!.id);
      expect(blob.object).toBeDefined();
      expect(blob.contentHash).toBe(hash.digest("hex"));
      expect(blob.byteLength).toBe(size);
      expect((await readStoredBlobPrefix(blob.id, 32)).bytes.byteLength).toBe(Math.min(32, size));
      expect(await sql`SELECT 1 FROM mail.message_part_chunks WHERE blob_id=${blob.id}::uuid`).toHaveLength(0);
    }, 120000);
  }

  test("fragments crossing a part boundary produce the exact file and reject trailing bytes", async () => {
    const bytes = Buffer.alloc(partSize + 19, 84);
    bytes.writeUInt32BE(0x00112233, partSize - 2);
    const streamed = async (size: number) => {
      const session = await start(size);
      function* fragments() {
        for (let offset = 0; offset < bytes.length; offset += 4093) yield bytes.subarray(offset, offset + 4093);
      }
      return uploadDraftAttachmentStream({
        ...session.target,
        expectedRevision: session.revision,
        byteLength: size,
        stream: Readable.from(fragments()),
        filename: "draft.bin",
        contentType: "application/octet-stream",
      });
    };
    const attached = unwrap(await streamed(bytes.length));
    const [row] = await sql<{ id: string }[]>`SELECT blob_id AS id FROM mail.draft_attachments WHERE draft_id=${attached.id}::uuid`;
    expect((await getStoredBlob(row!.id)).contentHash).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    for (const size of [bytes.length - 1, bytes.length + 1])
      expect(await streamed(size)).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
  });

  test("an active multipart session cannot be collected, and cancellation aborts the upload", async () => {
    const session = await start(partSize + 1);
    unwrap(await session.append(0, Buffer.alloc(partSize, 4)));
    const [row] = await sql<
      { id: string; upload_id: string }[]
    >`UPDATE mail.object_cleanup q SET due_at=now()-interval '1 hour' FROM mail.draft_attachment_uploads u WHERE u.id=${session.upload.id}::uuid AND u.object_id=q.object_id RETURNING q.object_id AS id,q.upload_id`;
    expect(row?.upload_id).toBeTruthy();
    expect((await collectMailObjects()).removed).toBe(0);
    unwrap(await cancelDraftAttachmentUpload(session.target));
    expect((await collectMailObjects()).removed).toBe(1);
    const file = objectFile({ id: row!.id, bucket });
    expect(await file.exists()).toBe(false);
    await expect(file.upload.part(row!.upload_id, 2, new Uint8Array([5]))).rejects.toThrow();
  });

  test("a failed object write does not exhaust hydration and the same message can be retried", async () => {
    const source = Buffer.from(
      "Message-ID: <retry@example.test>\r\nFrom: Alice <alice@example.test>\r\nSubject: Storage\r\nContent-Type: text/plain\r\n\r\nTry again",
    );
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO mail.message_contents(short_id,mailbox_id,internal_date,content_hash,size_bytes,hydration_attempt)
      VALUES(${newShortId()},${mailboxId}::uuid,'2026-04-04T00:00:00Z',repeat('1',64),${source.length},4) RETURNING id`;
    const hydrate = () =>
      hydrateMessageFromSource({ messageId: row!.id, source: Readable.from([source]), expectedSize: source.byteLength });
    await coreSettings.set("storage.max_object_bytes", 1);
    try {
      await expect(hydrate()).rejects.toMatchObject({ code: "MAIL_STORAGE_UNAVAILABLE" });
      expect(
        await sql`SELECT 1 FROM mail.message_contents WHERE id=${row!.id}::uuid AND hydration_attempt=4 AND hydration_status='envelope' AND hydration_claim_id IS NULL AND source_blob_id IS NULL`,
      ).toHaveLength(1);
    } finally {
      await coreSettings.set("storage.max_object_bytes", MAIL_OBJECT_LIMIT);
    }
    expect((await hydrate()).status).toBe("hydrated");
    expect(
      await sql`SELECT 1 FROM mail.message_contents m JOIN mail.message_part_blobs b ON m.source_blob_id=b.id WHERE m.id=${row!.id}::uuid AND m.plain_text LIKE '%Try again%' AND b.object_id IS NOT NULL AND NOT b.database_copy`,
    ).toHaveLength(1);
  });

  test("a send pins its S3 attachment and an idempotent retry records no new delivery", async () => {
    await prepareDraftSendBinding(mailboxId, senderIdentityId);
    const session = await start(11);
    unwrap(await session.append(0, Buffer.from("test upload")));
    const draft = unwrap(await session.finish());
    const checked = unwrap(await reviewDraftComposeSafety({ context, mailboxId, draftId: draft.id, expectedRevision: draft.revision }));
    const idempotencyKey = crypto.randomUUID();
    const enqueue = () =>
      createActorCommand({
        context,
        mailboxId,
        enqueue: false,
        input: {
          kind: "send",
          draftId: draft.id,
          senderIdentityId,
          expectedDraftRevision: checked.revision,
          expectedContentHash: checked.contentHash,
          undoSeconds: 60,
          idempotencyKey,
          safetyApproval: { revision: checked.revision, fingerprint: checked.fingerprint, warningIds: checked.warnings.map((w) => w.id) },
        },
      });
    const first = unwrap(await enqueue());
    expect(unwrap(await enqueue()).id).toBe(first.id);
    expect(await sql`SELECT 1 FROM mail.outbox_submissions WHERE draft_id=${draft.id}::uuid AND preflight_byte_length>11`).toHaveLength(1);
    // Mail has the file of its own message from the start, long before a copy comes back from the server.
    const [sent] = await sql<{ message_id: string }[]>`SELECT message_id FROM mail.outbox_submissions WHERE draft_id=${draft.id}::uuid`;
    const message = unwrap(await getMessage({ context, mailboxId, messageId: sent!.message_id }));
    expect(message).toMatchObject({ hydrationStatus: "body", attachmentsState: "complete", attachments: [{ filename: "draft.bin" }] });
    unwrap(await openAttachment({ context, mailboxId, messageId: message.id, attachmentId: message.attachments[0]!.id }));
    unwrap(await requireLoadedAttachments({ mailboxId, messageId: message.id }));
  });

  test("a signature keeps its sanitized bytes and version without a database copy", async () => {
    const uploaded = unwrap(await updateMailboxComposeLogo({ context, mailboxId, input: { content: logoPng().toString("base64") } }));
    expect(uploaded.logo).not.toBeNull();
    expect(unwrap(await getMailboxComposeLogo(context, mailboxId))).toEqual(uploaded);
    expect(
      await sql`SELECT 1 FROM mail.mailbox_logo_versions l JOIN mail.message_part_blobs b ON b.id=l.blob_id
      WHERE l.id=${uploaded.logo!.versionId}::uuid AND l.content IS NULL AND l.sha256=b.content_hash AND NOT b.database_copy`,
    ).toHaveLength(1);
  });
});
