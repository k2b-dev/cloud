import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { crypto as stdlibCrypto } from "@k2b/stdlib";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { createBlobReadable } from "./message-blobs";
import { hydrateMessageFromSource } from "./message-hydration";
import { SEARCH_CHUNK_CHARACTERS, splitSearchText } from "./search-chunks";

const suite = suiteFor("database", "nats", "valkey");

suite("Mail hydration of text Postgres cannot store", () => {
  const mailboxId = crypto.randomUUID();
  const blobIds: string[] = [];

  beforeAll(async () => {
    await sql`INSERT INTO mail.mailboxes (id, short_id, name) VALUES (${mailboxId}::uuid, ${newShortId()}, 'Hydration text tests')`;
  });

  afterAll(async () => {
    const blobs = await sql<{ id: string }[]>`
      SELECT source_blob_id AS id FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid AND source_blob_id IS NOT NULL
      UNION SELECT part.blob_id FROM mail.message_parts part JOIN mail.message_contents message ON message.id = part.message_id
        WHERE message.mailbox_id = ${mailboxId}::uuid AND part.blob_id IS NOT NULL
    `;
    blobIds.push(...blobs.map((blob) => blob.id));
    await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    if (blobIds.length)
      await sql`DELETE FROM mail.message_part_blobs WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${blobIds}::jsonb))`;
  });

  const pendingMessage = async (label: string): Promise<string> => {
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${label}@example.test>`}, ${new Date("2026-11-01T00:00:00Z")}, 1,
        ${crypto.randomUUID().replaceAll("-", "").repeat(2)}, 'headers')
      RETURNING id
    `;
    return message!.id;
  };

  // Invented samples shaped like the production message: an HTML part, a base64 text/plain attachment
  // and an 8bit inline text/plain part. Each places NUL or invalid UTF-8 in one spot.
  const html = Buffer.from("<p>Die Zahlen sind da.</p>").toString("base64");
  const multipart = (variant: { headers?: readonly string[]; filename?: string; attachment?: Buffer; inline?: Buffer }) =>
    Buffer.concat([
      Buffer.from(
        [
          "Message-ID: <text-sample@example.test>",
          "From: Sender <sender@example.test>",
          "To: owner@example.test",
          "Subject: Quarterly report",
          ...(variant.headers ?? []),
          "Date: Sun, 01 Nov 2026 00:00:00 +0000",
          "MIME-Version: 1.0",
          'Content-Type: multipart/mixed; boundary="b1"',
          "",
          "--b1",
          "Content-Type: text/html; charset=utf-8",
          "Content-Transfer-Encoding: base64",
          "",
          html,
          "--b1",
          'Content-Type: text/plain; name="zahlen.txt"',
          `Content-Disposition: attachment; ${variant.filename ?? 'filename="zahlen.txt"'}`,
          "Content-Transfer-Encoding: base64",
          "",
          (variant.attachment ?? Buffer.from("1;2;3\n")).toString("base64"),
          "--b1",
          "Content-Type: text/plain; charset=UTF-8",
          "Content-Transfer-Encoding: 8bit",
          "Content-Disposition: inline",
          "",
          "",
        ].join("\r\n"),
      ),
      variant.inline ?? Buffer.from("Hallo Welt, die Zahlen sind da."),
      Buffer.from("\r\n--b1--\r\n"),
    ]);
  const bytes = (...parts: Array<string | number[]>) =>
    Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part) : Buffer.from(part))));
  const storable = (value: unknown) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return !text.includes("\u0000") && !text.includes("\\u0000") && text.isWellFormed();
  };
  const readBlob = async (blobId: string): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const chunk of createBlobReadable(blobId)) chunks.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks);
  };

  const plainSource = (body: string) =>
    Buffer.from(
      [
        "From: sender@example.test",
        "To: owner@example.test",
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        body,
      ].join("\r\n"),
    );

  test("a surrogate pair at a search chunk boundary hydrates and remains searchable", async () => {
    const messageId = await pendingMessage("astral-search-boundary");
    const body = "a".repeat(65_535) + "😀 astralneedle";
    expect(await hydrateMessageFromSource({ messageId, source: Readable.from([plainSource(body)]) })).toMatchObject({ status: "hydrated" });
    const [stored] = await sql`SELECT hydration_status, plain_text FROM mail.message_contents WHERE id = ${messageId}::uuid`;
    expect(stored).toMatchObject({ hydration_status: "complete", plain_text: body });
    expect(
      await sql`SELECT id FROM mail.message_search_chunks WHERE message_id = ${messageId}::uuid
      AND search_document @@ plainto_tsquery('simple', 'astralneedle')`,
    ).not.toHaveLength(0);
  });

  test("control-heavy text writes search chunks in bounded batches in the body transaction", async () => {
    const messageId = await pendingMessage("bounded-search-writes");
    const body = "\u0001".repeat(32 * SEARCH_CHUNK_CHARACTERS) + " boundedneedle";
    const source = plainSource(body);
    await sql`UPDATE mail.message_contents SET size_bytes = ${source.length}, mime_structure = ${{ type: "text/plain" }}::jsonb
      WHERE id = ${messageId}::uuid`;
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(await hydrateMessageFromSource({ messageId, source: Readable.from([source]) })).toMatchObject({ status: "hydrated" });
      });
      const chunks = splitSearchText(body);
      // Sixteen 64 Ki-character chunks per text[] statement, without JSON's control-character expansion.
      expect(statements.filter((statement) => statement.startsWith("INSERT INTO mail.message_search_chunks"))).toHaveLength(
        Math.ceil(chunks.length / 16) - 1,
      );
      expect(statements, "complete 2 MiB control-text hydration, including two extra search writes").toHaveLength(38);
      const stored = await sql<
        { position: number }[]
      >`SELECT position FROM mail.message_search_chunks WHERE message_id = ${messageId}::uuid ORDER BY position`;
      expect(stored.map((row) => row.position)).toEqual(chunks.map((_, index) => index));
      expect(
        await sql`SELECT id FROM mail.message_search_chunks WHERE message_id = ${messageId}::uuid
        AND search_document @@ plainto_tsquery('simple', 'boundedneedle')`,
      ).toHaveLength(1);
      const projection = () => sql`SELECT id, position, search_document FROM mail.message_search_chunks
        WHERE message_id = ${messageId}::uuid ORDER BY position`;
      const before = await projection();
      const unrelatedMessageId = await pendingMessage("outside-search-batch-guard");
      // The first batch succeeds; rejecting a later one must roll back the preceding
      // delete and insert too, keeping the previous complete search projection intact.
      // DDL needs a literal; messageId is the UUID returned by the fixture's database insert.
      await sql.unsafe(`ALTER TABLE mail.message_search_chunks ADD CONSTRAINT search_batch_failure
        CHECK (message_id <> '${messageId}'::uuid OR position < 16) NOT VALID`);
      try {
        await sql`INSERT INTO mail.message_search_chunks (message_id, mailbox_id, position, search_document)
          VALUES (${unrelatedMessageId}::uuid, ${mailboxId}::uuid, 16, to_tsvector('simple', 'unrelated'))`;
        await sql`UPDATE mail.message_contents SET hydration_status = 'headers' WHERE id = ${messageId}::uuid`;
        await expect(hydrateMessageFromSource({ messageId, source: Readable.from([source]) })).rejects.toMatchObject({ errno: "23514" });
        expect(await projection()).toEqual(before);
      } finally {
        await sql`ALTER TABLE mail.message_search_chunks DROP CONSTRAINT search_batch_failure`;
      }
    } finally {
      await meter.close();
    }
  });

  test.each([0, 8])("body projection replaces %s attachments and many search chunks/images together", async (count) => {
    const messageId = await pendingMessage(`projection-sql-${count}`);
    const images = Array.from({ length: 20 }, (_, index) => `<img src="https://images.example.test/${index}.png">`).join("");
    const body = `<p>${"Searchable words for the body. ".repeat(4_000)}</p>${images}`;
    const source = Buffer.from(
      [
        `Message-ID: <projection-sql-${count}@example.test>`,
        "From: Sender <sender@example.test>",
        "To: owner@example.test",
        "Date: Sun, 01 Nov 2026 00:00:00 +0000",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="projection"',
        "",
        "--projection",
        "Content-Type: text/html; charset=utf-8",
        "",
        body,
        ...Array.from({ length: count }, (_, index) =>
          [
            "--projection",
            `Content-Type: application/octet-stream; name="sample-${index}.bin"`,
            `Content-Disposition: attachment; filename="sample-${index}.bin"`,
            "Content-Transfer-Encoding: base64",
            "",
            Buffer.from(`Fictional attachment ${index}`).toString("base64"),
          ].join("\r\n"),
        ),
        "--projection--",
        "",
      ].join("\r\n"),
    );
    const meter = await meterSql();
    const counts: number[] = [];
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) await sql`UPDATE mail.message_contents SET hydration_status = 'headers' WHERE id = ${messageId}::uuid`;
        const statements = await meter.during(async () => {
          expect(await hydrateMessageFromSource({ messageId, source: Readable.from([source]) })).toMatchObject({ status: "hydrated" });
        });
        // Whole-body cost, including blobs, claims, projection and attachment indexing.
        // Search chunks and twenty remote images add no round trips of their own.
        // The second time, the text of the message is already there: its attachments keep their IDs and its work status stays.
        counts.push(statements.length);
        expect(statements.filter((statement) => statement.startsWith("WITH incoming AS"))).toHaveLength(1);
        const [stored] = await sql<{ images: number; chunks: number; attachments: number; indexed: number }[]>`
          SELECT (SELECT count(*)::int FROM mail.message_remote_images WHERE message_id = ${messageId}::uuid) AS images,
            (SELECT count(*)::int FROM mail.message_search_chunks WHERE message_id = ${messageId}::uuid AND source_kind = 'body') AS chunks,
            (SELECT count(*)::int FROM mail.attachments WHERE message_id = ${messageId}::uuid) AS attachments,
            (SELECT count(*)::int FROM mail.attachment_files WHERE message_id = ${messageId}::uuid) AS indexed
        `;
        expect(stored).toMatchObject({ images: 20, attachments: count, indexed: count });
        expect(stored?.chunks).toBeGreaterThan(1);
      }
      expect(counts).toEqual(count === 0 ? [18, 20] : [46, 48]);
    } finally {
      await meter.close();
    }
  });

  test("an attachment short-ID collision retries the whole projection without duplicating any part", async () => {
    const messageId = await pendingMessage("projection-short-id-collision");
    const source = multipart({})
      .toString()
      .replace(
        "--b1--",
        [
          "--b1",
          "Content-Type: application/octet-stream",
          "Content-Disposition: attachment; filename=second.bin",
          "Content-Transfer-Encoding: base64",
          "",
          Buffer.from("Second attachment").toString("base64"),
          "--b1--",
        ].join("\r\n"),
      );
    const generate = stdlibCrypto.common.readableId;
    let generated = 0;
    const ids = spyOn(stdlibCrypto.common, "readableId").mockImplementation((...pattern) =>
      ++generated <= 2 ? "Clash1" : generate(...pattern),
    );
    try {
      expect(await hydrateMessageFromSource({ messageId, source: Readable.from([source]) })).toMatchObject({ status: "hydrated" });
    } finally {
      ids.mockRestore();
    }
    expect(generated).toBe(4);
    const [state] = await sql`SELECT hydration_status, hydration_attempt FROM mail.message_contents WHERE id = ${messageId}::uuid`;
    expect(state).toMatchObject({ hydration_status: "complete", hydration_attempt: 1 });
    const attachments = await sql<{ short_id: string; part_id: string }[]>`
      SELECT short_id, part_id FROM mail.attachments WHERE message_id = ${messageId}::uuid
    `;
    expect(attachments).toHaveLength(2);
    expect(new Set(attachments.map((row) => row.short_id)).size).toBe(2);
    const parts = await sql`SELECT id FROM mail.message_parts WHERE message_id = ${messageId}::uuid`;
    expect(parts).toHaveLength(4);
    expect(await sql`SELECT attachment_id FROM mail.attachment_files WHERE message_id = ${messageId}::uuid`).toHaveLength(2);
  });

  test("a rejected attachment replacement rolls back the complete stored body projection", async () => {
    const messageId = await pendingMessage("projection-rollback");
    expect(await hydrateMessageFromSource({ messageId, source: Readable.from([multipart({})]) })).toMatchObject({ status: "hydrated" });
    const [original] = await sql<{ source_blob_id: string }[]>`
      SELECT source_blob_id FROM mail.message_contents WHERE id = ${messageId}::uuid
    `;
    blobIds.push(original!.source_blob_id);
    const projection = async () => ({
      parts: await sql`SELECT * FROM mail.message_parts WHERE message_id = ${messageId}::uuid ORDER BY part_path`,
      attachments: await sql`SELECT * FROM mail.attachments WHERE message_id = ${messageId}::uuid ORDER BY id`,
      search: await sql`SELECT * FROM mail.message_search_chunks WHERE message_id = ${messageId}::uuid ORDER BY id`,
      index: await sql`SELECT * FROM mail.attachment_files WHERE message_id = ${messageId}::uuid ORDER BY attachment_id`,
    });
    const before = await projection();
    await sql`ALTER TABLE mail.attachments ADD CONSTRAINT projection_replacement_failure
      CHECK (filename <> 'rejected-projection.bin') NOT VALID`;
    try {
      await sql`UPDATE mail.message_contents SET hydration_status = 'headers' WHERE id = ${messageId}::uuid`;
      await expect(
        hydrateMessageFromSource({
          messageId,
          source: Readable.from([multipart({ filename: 'filename="rejected-projection.bin"' })]),
        }),
      ).rejects.toMatchObject({ errno: "23514" });
      expect(await projection()).toEqual(before);
    } finally {
      await sql`ALTER TABLE mail.attachments DROP CONSTRAINT projection_replacement_failure`;
    }
  });

  test.each([
    { name: "NUL in the 8bit inline text", inline: bytes("Hallo", [0], " Welt, die Zahlen", [0], " sind da.") },
    { name: "invalid UTF-8 in the 8bit inline text", inline: bytes("Gr", [0xfc], "e und ", [0xc3, 0x28], " Zahlen ", [0xff]) },
    { name: "NUL and invalid UTF-8 in the base64 text attachment", attachment: bytes("1;2", [0, 0xff, 0xc3], ";3\n") },
    { name: "NUL and invalid UTF-8 in an RFC 2231 file name", filename: "filename*=utf-8''zahlen%00%FF.txt" },
    { name: "NUL in an encoded-word file name", filename: 'filename="=?utf-8?Q?zahlen=00.txt?="' },
    {
      name: "NUL in a quoted file name and in headers",
      filename: 'filename="zahlen\u0000.txt"',
      headers: ["List-Id: <list\u0000.example.test>", "X-Note: a\u0000b"],
    },
  ])("a message with $name loads, and its attachment keeps its bytes", async (variant) => {
    const id = await pendingMessage(`text-${crypto.randomUUID()}`);
    const source = multipart(variant);
    expect((await hydrateMessageFromSource({ messageId: id, source: Readable.from([source]) })).status).toBe("hydrated");

    const [message] = await sql<{ hydration_status: string; plain_text: string | null; sanitized_html: string | null; headers: unknown }[]>`
      SELECT hydration_status, plain_text, sanitized_html, selected_headers AS headers FROM mail.message_contents WHERE id = ${id}::uuid
    `;
    expect(message?.hydration_status).toBe("complete");
    for (const value of [message?.plain_text, message?.sanitized_html, message?.headers]) expect(storable(value ?? "")).toBe(true);
    expect(message?.sanitized_html).toContain("Die Zahlen sind da.");
    const attachments = await sql<{ filename: string | null; blob_id: string }[]>`
      SELECT filename, blob_id FROM mail.attachments WHERE message_id = ${id}::uuid
    `;
    expect(attachments).toHaveLength(1);
    expect(storable(attachments[0]!.filename ?? "")).toBe(true);
    expect(attachments[0]!.filename).toStartWith("zahlen");
    // The attachment keeps the bytes the sender sent.
    expect(await readBlob(attachments[0]!.blob_id)).toEqual(variant.attachment ?? Buffer.from("1;2;3\n"));
  });

  test("a write Postgres still refuses is logged with its SQLSTATE and the refused parameter, never with what it wrote", async () => {
    const id = await pendingMessage("refused-text");
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    const refused = Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), {
      code: "ERR_POSTGRES_SERVER_ERROR",
      errno: "22021",
      where: "unnamed portal parameter $1 = '...Hallo...'",
      table: undefined,
      column: undefined,
    });
    // The source cannot be stored, as when Postgres refuses the first write of the message.
    const source = new Readable({
      read() {
        this.destroy(refused);
      },
    });
    try {
      await expect(hydrateMessageFromSource({ messageId: id, source })).rejects.toBe(refused);
      expect(warnings.mock.calls).toContainEqual([
        "[mail:hydration]",
        "Mail message hydration failed",
        { messageId: id, code: "ERR_POSTGRES_SERVER_ERROR", sqlState: "22021", parameter: 1 },
      ]);
    } finally {
      warnings.mockRestore();
    }
    const [message] = await sql<{ hydration_status: string; hydration_error_code: string }[]>`
      SELECT hydration_status, hydration_error_code FROM mail.message_contents WHERE id = ${id}::uuid
    `;
    expect(message).toEqual({ hydration_status: "failed", hydration_error_code: "ERR_POSTGRES_SERVER_ERROR" });
  });
});
