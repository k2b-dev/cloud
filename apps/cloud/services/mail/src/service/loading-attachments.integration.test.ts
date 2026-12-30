import { afterAll, beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { accounts } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { useMailObjectStore } from "../../test/fixtures/mail-object-store";
import { base64Lines, buildMimeMessage } from "../../test/fixtures/mime-message";
import { newShortId } from "../lib/short-id";
import { createPublicAttachmentLink } from "./attachment-links";
import type { MailRequestContext } from "./auth";
import { activateMailObjects } from "./blob-activation";
import { __test as draftCopies } from "./drafts";
import { createMailbox } from "./mailboxes";
import { createBlobReadable, PENDING_ATTACHMENT_NAME, pendingAttachmentBlob } from "./message-blobs";
import { hydrateMessageFromSource, readFirstText, storeMessageText } from "./message-hydration";
import { getMessage, openAttachment } from "./messages";
import { planFirstText } from "./text-first";

const LOADING = { ok: false, error: { code: "ATTACHMENTS_LOADING", status: 409 } };

/** The same rules hold wherever Mail keeps its files. */
const attachmentsThatStillLoad = () => {
  let context: MailRequestContext;
  let userId = "";
  const mailboxIds: string[] = [];

  const addMailbox = async (): Promise<string> => {
    const { id } = unwrap(await createMailbox(context, { name: `Loading ${crypto.randomUUID()}` }));
    mailboxIds.push(id);
    return id;
  };
  const addMessage = async (mailboxId: string): Promise<string> => {
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${crypto.randomUUID()}@example.test>`}, '2026-11-01T00:00:00Z', 1,
        ${crypto.randomUUID().replaceAll("-", "").repeat(2)}, 'headers')
      RETURNING id
    `;
    return message!.id;
  };
  const build = (text: string, file: string) =>
    buildMimeMessage([`Message-ID: <${crypto.randomUUID()}@example.test>`, "From: sender@example.test", "Subject: Files"], {
      type: "multipart/mixed",
      parameters: { boundary: "parts" },
      children: [
        { type: "text/plain", parameters: { charset: "utf-8" }, encoding: "8bit", content: text },
        {
          type: "application/octet-stream",
          disposition: "attachment",
          filename: "file.bin",
          encoding: "base64",
          content: base64Lines(file),
        },
      ],
    });
  /** A message whose text is here and whose attachment still loads. */
  const addLoading = async (mailboxId: string): Promise<{ messageId: string; attachmentId: string }> => {
    const messageId = await addMessage(mailboxId);
    const { source, structure } = build("The text is here", "The file follows");
    const plan = planFirstText(structure, source.length);
    const text = plan && (await readFirstText({ source, plan, mimeStructure: structure }));
    if (!text) throw new Error("The message has no first text");
    await sql.begin((tx) => storeMessageText(tx, { messageId, mailboxId, text }));
    const [attachment] = await sql<{ id: string }[]>`SELECT id FROM mail.attachments WHERE message_id = ${messageId}::uuid`;
    return { messageId, attachmentId: attachment!.id };
  };
  const expectLoading = async (mailboxId: string, { messageId, attachmentId }: Awaited<ReturnType<typeof addLoading>>): Promise<void> => {
    expect(unwrap(await getMessage({ context, mailboxId, messageId }))).toMatchObject({
      hydrationStatus: "body",
      attachmentsState: "loading",
    });
    expect(await openAttachment({ context, mailboxId, messageId, attachmentId })).toMatchObject(LOADING);
    expect(await link(mailboxId, messageId, attachmentId)).toMatchObject(LOADING);
    for (const forward of await forwards(mailboxId, messageId)) expect(forward).toMatchObject(LOADING);
  };
  /** Both steps of a forward: what the new draft shows, and what it copies. */
  const forwards = async (mailboxId: string, sourceMessageId: string) => [
    await draftCopies.prepareSourceAttachments(sql, mailboxId, sourceMessageId),
    await draftCopies.copyForwardAttachments({ db: sql, mailboxId, draftId: crypto.randomUUID(), sourceMessageId, forwarded: true }),
  ];
  const link = (mailboxId: string, sourceId: string, attachmentId: string) =>
    createPublicAttachmentLink({ context, mailboxId, sourceKind: "message", sourceId, attachmentId, input: {} });
  /** Loads a whole message with this content as its text and as its file, and reads both again. */
  const expectStored = async (mailboxId: string, content: string): Promise<void> => {
    const messageId = await addMessage(mailboxId);
    const { source } = build(content, content);
    expect((await hydrateMessageFromSource({ messageId, source: Readable.from([source]) })).status).toBe("hydrated");
    const message = unwrap(await getMessage({ context, mailboxId, messageId }));
    expect(message).toMatchObject({ hydrationStatus: "complete", attachmentsState: "complete", plainText: content });
    const file = unwrap(await openAttachment({ context, mailboxId, messageId, attachmentId: message.attachments[0]!.id }));
    const parts = await sql<{ blob_id: string }[]>`SELECT blob_id FROM mail.message_parts WHERE message_id = ${messageId}::uuid`;
    expect(parts).toHaveLength(2);
    for (const blobId of [file.blobId, ...parts.map((part) => part.blob_id)]) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of createBlobReadable(blobId)) chunks.push(chunk);
      expect(Buffer.concat(chunks).toString()).toBe(content);
    }
  };

  beforeAll(async () => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`mail-loading-${crypto.randomUUID()}`}, 'local', 'user', 'Test') RETURNING id
    `;
    userId = row!.id;
    const user = await accounts.users.get({ id: userId });
    if (!user) throw new Error("Missing test user");
    context = { actor: { kind: "user", user }, accessSubject: { type: "user", userId } };
  });
  afterAll(async () => {
    for (const id of mailboxIds) await sql`DELETE FROM mail.mailboxes WHERE id = ${id}::uuid`;
    // The next suite of this file starts without it, as an installation does.
    await sql`DELETE FROM mail.message_part_blobs WHERE content_hash = ${PENDING_ATTACHMENT_NAME}`;
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("they stay loading, whatever other files arrive before and after them", async () => {
    const mailboxId = await addMailbox();
    const other = await addMailbox();
    const contents = [PENDING_ATTACHMENT_NAME, "mail:attachment-not-loaded", "Any other content"];
    expect(await sql`SELECT 1 FROM mail.message_part_blobs WHERE content_hash = ${PENDING_ATTACHMENT_NAME}`).toHaveLength(0);
    for (const content of contents) for (const target of [mailboxId, other]) await expectStored(target, content);
    const loading = await addLoading(mailboxId);
    const otherLoading = await addLoading(other);
    await expectLoading(mailboxId, loading);
    await expectLoading(other, otherLoading);
    for (const content of contents) for (const target of [mailboxId, other]) await expectStored(target, content);
    await expectLoading(mailboxId, loading);
    await expectLoading(other, otherLoading);
  });

  test("their name is no hash, and a complete file never takes their place", async () => {
    expect(PENDING_ATTACHMENT_NAME).toHaveLength(64);
    expect(PENDING_ATTACHMENT_NAME).not.toMatch(/^[0-9a-f]+$/i);
    await sql`DELETE FROM mail.mailboxes WHERE id = ANY(SELECT jsonb_array_elements_text(${mailboxIds}::jsonb)::uuid)`;
    await sql`DELETE FROM mail.message_part_blobs WHERE content_hash = ${PENDING_ATTACHMENT_NAME}`;
    const id = await pendingAttachmentBlob();
    expect(await pendingAttachmentBlob()).toBe(id);
    await sql`UPDATE mail.message_part_blobs SET complete = true, database_copy = true WHERE id = ${id}::uuid`;
    await expect(pendingAttachmentBlob()).rejects.toThrow("Pending attachment blob is missing");
    await sql`UPDATE mail.message_part_blobs SET complete = false, database_copy = false WHERE id = ${id}::uuid`;
    expect(await pendingAttachmentBlob()).toBe(id);
  });

  test("a message of another mailbox is not found, as one that does not exist", async () => {
    const mailboxId = await addMailbox();
    const other = await addMailbox();
    const loading = await addLoading(mailboxId);
    const missing = await link(other, crypto.randomUUID(), loading.attachmentId);
    expect(missing).toMatchObject({ ok: false, error: { status: 404 } });
    expect(await link(other, loading.messageId, loading.attachmentId)).toEqual(missing);
    expect(await openAttachment({ context, mailboxId: other, ...loading })).toMatchObject({ ok: false, error: { status: 404 } });
    for (const forward of await forwards(other, loading.messageId)) expect(forward).toMatchObject({ ok: false, error: { status: 404 } });
    await expectLoading(mailboxId, loading);
  });
};

suiteFor("database", "nats", "valkey")("attachments that still load, with files in the database", attachmentsThatStillLoad);

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("attachments that still load, with files in object storage", () => {
  const bucket = useMailObjectStore();
  beforeAll(() => activateMailObjects(bucket));
  attachmentsThatStillLoad();
});
