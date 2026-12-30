import { expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { attachment, lines, multipart, noise, text } from "../../test/fixtures/built-messages";
import { makeCompact } from "../../test/fixtures/compact-message";
import { useMailObjectStore } from "../../test/fixtures/mail-object-store";
import { sha256 } from "../../test/fixtures/stored-files";
import { activateMailObjects } from "./blob-activation";
import { objectFile } from "./blob-objects";
import { hydrateMessageFromSource } from "./message-hydration";
import { openMessageSourceBytes } from "./message-source";

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("reading a compact original whose attachment is in object storage", () => {
  const bucket = useMailObjectStore();

  test("gives the same bytes, and fails without the object", async () => {
    await activateMailObjects(bucket);
    const file = noise(2 * 1024 * 1024 + 5);
    const raw = multipart([text, attachment(lines(file))]);
    const [message] = await sql<{ id: string }[]>`
      WITH mailbox AS (INSERT INTO mail.mailboxes (short_id, name) VALUES (${testShortId()}, 'Objects') RETURNING id)
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, internal_date, size_bytes, content_hash, hydration_status)
      SELECT ${testShortId()}, id, '<objects@sender.example>', ${new Date("2026-12-01T10:00:00Z")}, ${raw.length}, ${"a".repeat(64)}, 'headers'
      FROM mailbox RETURNING id`;
    if (!message) throw new Error("Missing fixture message");
    await hydrateMessageFromSource({ messageId: message.id, source: Readable.from([raw]) });
    const [stored] = await sql<{ object_id: string | null }[]>`
      SELECT object_id FROM mail.message_part_blobs WHERE content_hash = ${sha256(file)}`;
    if (!stored?.object_id) throw new Error("The attachment is not in object storage");
    expect((await makeCompact(message.id)).parts).toBe(1);

    const read = async () => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of (await openMessageSourceBytes(message.id))!.read()) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    expect((await read()).equals(raw)).toBe(true);
    await objectFile({ bucket, id: stored.object_id }).delete();
    // As for every file in object storage: Mail cannot tell a lost object from a storage that does not answer.
    await expect(read()).rejects.toMatchObject({ code: "MAIL_STORAGE_UNAVAILABLE" });
  }, 30_000);
});
