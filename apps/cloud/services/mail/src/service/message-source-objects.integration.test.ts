import { beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { accounts } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { attachment, lines, multipart, noise, text } from "../../test/fixtures/built-messages";
import { makeCompact } from "../../test/fixtures/compact-message";
import { useMailObjectStore } from "../../test/fixtures/mail-object-store";
import { sha256 } from "../../test/fixtures/stored-files";
import type { MailRequestContext } from "./auth";
import { activateMailObjects } from "./blob-activation";
import { objectFile } from "./blob-objects";
import { controlMailTransfer, runMailTransferBatch } from "./blob-transfer";
import { createMailbox } from "./mailboxes";
import { hydrateMessageFromSource } from "./message-hydration";
import { inspectMessage, openMessageSource, previewMessageSource, recheckMessageSource } from "./message-inspector";
import { openMessageSourceBytes } from "./message-source";
import { createAttachmentStream } from "./messages";

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("reading an original from object storage", () => {
  const bucket = useMailObjectStore();
  let context: MailRequestContext;
  let mailboxId: string;
  // Stored while Mail still kept its files in the database.
  const early: { messageId: string; raw: Buffer }[] = [];

  beforeAll(async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`mail-objects-${crypto.randomUUID()}`}, 'local', 'user', 'Reader') RETURNING id`;
    const user = await accounts.users.get({ id: row!.id });
    if (!user) throw new Error("Missing fixture user");
    context = { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } };
    mailboxId = unwrap(await createMailbox(context, { name: "Objects" })).id;
    for (const [seed, compact] of [
      [11, false],
      [13, true],
    ] as const) {
      const raw = multipart([text, attachment(lines(noise(4 * 1024 * 1024 + 11, seed)))]);
      const messageId = await addMessage(raw);
      if (compact) await makeCompact(messageId);
      early.push({ messageId, raw });
    }
    await activateMailObjects(bucket);
  });

  const addMessage = async (raw: Buffer) => {
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${testShortId()}, ${mailboxId}::uuid, ${`<${crypto.randomUUID()}@sender.example>`}, ${new Date("2026-12-01T10:00:00Z")},
        ${raw.length}, ${sha256(Buffer.from(crypto.randomUUID()))}, 'headers') RETURNING id`;
    if (!message) throw new Error("Missing fixture message");
    await hydrateMessageFromSource({ messageId: message.id, source: Readable.from([raw]) });
    return message.id;
  };
  const objectOf = async (content: Buffer) => {
    const [stored] = await sql<{ object_id: string | null }[]>`
      SELECT object_id FROM mail.message_part_blobs WHERE content_hash = ${sha256(content)}`;
    if (!stored?.object_id) throw new Error("The file is not in object storage");
    return objectFile({ bucket, id: stored.object_id });
  };
  /** The operator's move of all files into object storage. */
  const moveFiles = async () => {
    expect(await controlMailTransfer("copy")).toBe(true);
    expect((await runMailTransferBatch()).failed).toBe(false);
    expect(await sql`SELECT 1 FROM mail.message_part_blobs WHERE object_id IS NULL`).toHaveLength(0);
  };
  /** The operator's check of all files. It needs every file in object storage. */
  const verify = async () => {
    expect(await controlMailTransfer("verify")).toBe(true);
    return (await runMailTransferBatch()).failed;
  };

  /** Downloads an original with the checks that the API makes before every block. */
  const download = async (messageId: string, beforeThirdBlock?: () => Promise<unknown>) => {
    const params = { context, mailboxId, messageId };
    const { blobId, ...source } = unwrap(await openMessageSource(params));
    let blocks = 0;
    let received = 0;
    const hash = new Bun.CryptoHasher("sha256");
    const stream = createAttachmentStream({
      ...source,
      blobId,
      start: 0,
      endExclusive: source.total,
      assertCurrentAccess: async (last) => {
        blocks += 1;
        if (blocks === 3) await beforeThirdBlock?.();
        await recheckMessageSource(params, blobId, last);
      },
    });
    try {
      for await (const chunk of stream) {
        hash.update(chunk);
        received += chunk.byteLength;
      }
      return { received, sha256: hash.digest("hex"), error: null };
    } catch (error) {
      return { received, sha256: null, error };
    }
  };

  test("a running download goes on while Mail moves its files from the database to object storage", async () => {
    for (const { messageId, raw } of early)
      for (const beforeThirdBlock of [moveFiles, undefined])
        expect(await download(messageId, beforeThirdBlock)).toEqual({ received: raw.length, sha256: sha256(raw), error: null });
  }, 60_000);

  test("gives the same bytes, and fails without the object", async () => {
    const file = noise(2 * 1024 * 1024 + 5);
    const raw = multipart([text, attachment(lines(file))]);
    const messageId = await addMessage(raw);
    expect((await makeCompact(messageId)).parts).toBe(1);

    const read = async () => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of (await openMessageSourceBytes(messageId))!.read()) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    expect((await read()).equals(raw)).toBe(true);
    const object = await objectOf(file);
    await object.delete();
    // As for every file in object storage: Mail cannot tell a lost object from a storage that does not answer.
    await expect(read()).rejects.toMatchObject({ code: "MAIL_STORAGE_UNAVAILABLE" });
    await object.write(file);
  }, 30_000);

  for (const form of ["complete", "compact"]) {
    test(`a running download stops when Mail marks a stored file as damaged or lost (${form})`, async () => {
      await moveFiles();
      const file = noise(4 * 1024 * 1024 + 11, form === "complete" ? 3 : 5);
      const raw = multipart([text, attachment(lines(file))]);
      const messageId = await addMessage(raw);
      if (form === "compact") expect((await makeCompact(messageId)).parts).toBe(1);
      const params = { context, mailboxId, messageId };
      const content = form === "complete" ? raw : file;
      const object = await objectOf(content);
      const damaged = Buffer.from(content);
      damaged[damaged.length - 100]! ^= 1;

      for (const lost of [false, true]) {
        // The download itself reads the damaged bytes. The mark arrives after its second block.
        if (!lost) await object.write(damaged);
        const broken = await download(messageId, async () => {
          if (lost) await object.delete();
          expect(await verify()).toBe(true);
        });
        expect(broken).toMatchObject({ error: { code: "ACCESS_REVOKED" }, received: 2 * 1024 * 1024 });
        // A new download does not even begin.
        const refused = form === "complete" ? { status: 404 } : { status: 409, code: "MESSAGE_SOURCE_UNBUILDABLE" };
        expect(await openMessageSource(params)).toMatchObject({ ok: false, error: refused });
        expect(await previewMessageSource(params)).toMatchObject({ ok: false, error: refused });
        const inspected = unwrap(await inspectMessage(params));
        expect(inspected.source.unbuildable).toBe(form === "compact" ? true : undefined);

        await object.write(content);
        expect(await verify()).toBe(false);
        expect(await download(messageId)).toEqual({ received: raw.length, sha256: sha256(raw), error: null });
      }
    }, 90_000);
  }
});
