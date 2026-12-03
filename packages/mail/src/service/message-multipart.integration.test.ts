import { beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { createMailbox } from "./mailboxes";
import { createBlobReadable, storeReadableBlob } from "./message-blobs";
import { requestMessageBody } from "./message-body-request";
import { hydrateMessageFromSource } from "./message-hydration";
import { inspectMessage } from "./message-inspector";
import { getMessage, listConversationMessageDetails } from "./messages";

const suite = suiteFor("database", "nats", "valkey");

suite("Mail multipart source to authorized reader", () => {
  let context: MailRequestContext;
  let mailboxId: string;
  const hydrated: Array<{ id: string; token: string; source: Buffer }> = [];
  beforeAll(async () => {
    const [user] = await sql<{ id: string; uid: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`multipart-${newShortId()}`}, 'local', 'user', 'Multipart reader') RETURNING id, uid
    `;
    if (!user) throw new Error("Missing fixture user");
    context = {
      actor: {
        kind: "user",
        user: {
          ...user,
          provider: "local",
          profile: "user",
          displayName: "Multipart reader",
          givenname: "Reader",
          sn: "Test",
          mail: "reader@example.test",
          roles: ["user"],
          avatarHash: null,
          ipa: null,
          accountExpires: null,
          lastLoginLocal: null,
          memberofGroupIds: [],
          memberofGroup: [],
          manages: [],
          managesGroupIds: [],
        },
      },
      accessSubject: { type: "user", userId: user.id },
      requestId: "multipart-reader",
    };
    const mailbox = await createMailbox(context, { name: "Multipart fixtures" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    // The Mail preload drops the entire isolated database after this file.
  });

  test.each(
    [
      { boundary: "Apple-Mail=_AAbbCC12-3456-7890-ABCD-EF1234567890", eol: "\r\n", folded: true, quoted: true, related: false },
      { boundary: "kenitram-1234567890-9876543210-abcdef", eol: "\r\n", folded: true, quoted: true, related: false },
      { boundary: "Apple-Mail-Aa12-34.56", eol: "\r\n", folded: true, quoted: true, related: false },
      { boundary: "Apple-Mail-Aa12-34.56", eol: "\n", folded: false, quoted: false, related: false },
      { boundary: "kenitram-aB.12-34", eol: "\r\n", folded: true, quoted: false, related: false },
      { boundary: "rekceb-Xy.12-34", eol: "\n", folded: true, quoted: true, related: false },
      { boundary: "Apple-Mail-Related.12", eol: "\r\n", folded: true, quoted: true, related: true },
    ].flatMap((variant) => ["present", "empty", "absent"].map((plain) => ({ ...variant, plain }))),
  )("reads $boundary (plain=$plain, folded=$folded, quoted=$quoted, related=$related)", async (variant) => {
    const token = newShortId();
    const boundary = variant.boundary;
    const alternative = [
      `Content-Type: multipart/alternative;${variant.folded ? variant.eol + "\t" : " "}boundary=${variant.quoted ? `"${boundary}"` : boundary}`,
      "",
      "This is a multipart message.",
      `--${boundary}`,
      ...(variant.plain === "absent"
        ? []
        : [
            "Content-Type: text/plain; charset=utf-8",
            "Content-Transfer-Encoding: quoted-printable",
            "",
            variant.plain === "empty" ? "" : `Gr=C3=BC=C3=9Fe aus dem Test ${token}.`,
            `--${boundary}`,
          ]),
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      `<p>Gr=C3=BC=C3=9Fe aus dem Test ${token}.</p>`,
      `--${boundary}--`,
      "End of multipart message.",
    ];
    const source = Buffer.from(
      [
        `Message-ID: <${token}@example.test>`,
        "From: sender@example.test",
        "To: reader@example.test",
        "Subject: Sanitized multipart",
        "Date: Tue, 01 Dec 2026 10:00:00 +0000",
        "MIME-Version: 1.0",
        ...(variant.related
          ? ['Content-Type: multipart/related; boundary="Outer.123"', "", "--Outer.123", ...alternative, "--Outer.123--", ""]
          : alternative),
        "",
      ].join(variant.eol),
    );
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents
        (short_id, mailbox_id, message_id, internal_date, size_bytes, content_hash, hydration_status, mime_structure)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${token}@example.test>`}, ${new Date("2026-12-01T10:00:00Z")},
        ${source.length}, ${token.padEnd(64, "0")}, 'headers', ${{ type: "multipart/alternative" }}::jsonb) RETURNING id
    `;
    if (!message) throw new Error("Missing fixture message");
    expect(await hydrateMessageFromSource({ messageId: message.id, source: Readable.from([source]) })).toMatchObject({
      status: "hydrated",
    });
    const result = await getMessage({ context, mailboxId, messageId: message.id });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.plainText).toContain(`Grüße aus dem Test ${token}.`);
    expect(result.data.sanitizedHtml).toContain(`<p>Grüße aus dem Test ${token}.</p>`);
    const inspection = await inspectMessage({ context, mailboxId, messageId: message.id });
    expect(inspection.ok).toBe(true);
    if (inspection.ok) expect(inspection.data.parts).toHaveLength(2);
    hydrated.push({ id: message.id, token, source });
  });

  const legacy = async (fixture: (typeof hydrated)[number], text: string | null = null) => {
    await sql`DELETE FROM mail.message_parts WHERE message_id = ${fixture.id}::uuid AND content_type = 'text/plain'`;
    await sql`DELETE FROM mail.message_search_chunks WHERE message_id = ${fixture.id}::uuid AND source_kind = 'body'`;
    await sql`UPDATE mail.message_contents SET plain_text = ${text}, hydration_status = 'complete', hydration_attempt = 5
      WHERE id = ${fixture.id}::uuid`;
  };

  test("an old one-part complete message heals from stored source, including its body search index", async () => {
    const fixture = hydrated[2]!;
    await legacy(fixture);
    const result = await getMessage({ context, mailboxId, messageId: fixture.id });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.plainText).toContain(fixture.token);
    expect(result.data.hydrationStatus).toBe("complete");
    const inspection = await inspectMessage({ context, mailboxId, messageId: fixture.id });
    if (!inspection.ok) throw new Error(inspection.error.message);
    expect(inspection.data.parts).toHaveLength(2);
    const [indexed] = await sql<{ found: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM mail.message_search_chunks WHERE message_id = ${fixture.id}::uuid AND source_kind = 'body'
        AND search_document @@ plainto_tsquery('simple', ${fixture.token})
    ) AS found`;
    expect(indexed?.found).toBe(true);
    const chunks: Buffer[] = [];
    const [message] = await sql<
      { source_blob_id: string }[]
    >`SELECT source_blob_id FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
    for await (const chunk of createBlobReadable(message!.source_blob_id)) chunks.push(Buffer.from(chunk));
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(new Uint8Array(fixture.source));
  });

  test("a conversation read repairs at most one legacy source, and a later read advances the next", async () => {
    const first = hydrated[5]!;
    const second = hydrated[8]!;
    await legacy(first, " \n\t");
    await legacy(second);
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Legacy alternatives', ${new Date("2026-12-01T10:00:00Z")}) RETURNING id`;
    if (!conversation) throw new Error("Missing fixture conversation");
    for (const fixture of [first, second]) {
      await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
        VALUES (${conversation.id}::uuid, ${fixture.id}::uuid, ${fixture === first ? 0 : 1})`;
    }
    const read = () => listConversationMessageDetails({ context, mailboxId, conversationId: conversation.id });
    const result = await read();
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.filter((message) => message.plainText?.trim())).toHaveLength(1);
    const next = await read();
    if (!next.ok) throw new Error(next.error.message);
    expect(next.data.filter((message) => message.plainText?.trim())).toHaveLength(2);
  });

  test("a stored source that fails stays visibly failed until an authorized explicit local retry", async () => {
    const fixture = hydrated[11]!;
    await legacy(fixture);
    const malformed = await storeReadableBlob(Readable.from([Buffer.from("No complete headers")]));
    await sql`DELETE FROM mail.message_part_chunks WHERE blob_id = ${malformed.id}::uuid`;
    const valid = await storeReadableBlob(Readable.from([fixture.source]));
    await sql`UPDATE mail.message_contents SET source_blob_id = ${malformed.id}::uuid WHERE id = ${fixture.id}::uuid`;
    const failed = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!failed.ok) throw new Error(failed.error.message);
    expect(failed.data.hydrationStatus).toBe("failed");
    // Ordinary reads do not repeat failed parsing or spend attempts.
    const [before] = await sql`SELECT hydration_attempt FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
    await getMessage({ context, mailboxId, messageId: fixture.id });
    const [after] = await sql`SELECT hydration_attempt FROM mail.message_contents WHERE id = ${fixture.id}::uuid`;
    expect(after).toEqual(before);
    await sql`UPDATE mail.message_contents SET source_blob_id = ${valid.id}::uuid WHERE id = ${fixture.id}::uuid`;
    const denied = await requestMessageBody({ context, mailboxId: crypto.randomUUID(), messageId: fixture.id, retry: true });
    expect(denied.ok).toBe(false);
    // No provider reference exists: retry must parse the local source.
    expect(await requestMessageBody({ context, mailboxId, messageId: fixture.id, retry: true })).toMatchObject({
      ok: true,
      data: { state: "loaded" },
    });
    const repaired = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!repaired.ok) throw new Error(repaired.error.message);
    expect(repaired.data.plainText).toContain(fixture.token);
  });

  test("healthy reads spend no statements on MIME parts or source blobs", async () => {
    const fixture = hydrated[0]!;
    await getMessage({ context, mailboxId, messageId: fixture.id });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const result = await getMessage({ context, mailboxId, messageId: fixture.id });
        expect(result.ok).toBe(true);
      });
      expect(statements).toHaveLength(17);
      expect(statements.filter((statement) => /message_part_chunks|UPDATE mail.message_contents|WITH candidate/.test(statement))).toEqual(
        [],
      );
    } finally {
      await meter.close();
    }
  });

  test("HTML without text records known empty text and is not repaired on every open", async () => {
    const fixture = hydrated[14]!;
    await legacy(fixture);
    const source = fixture.source.toString().replace(/<p>[^\r\n]*<\/p>/, "<div></div>");
    const blob = await storeReadableBlob(Readable.from([Buffer.from(source)]));
    await sql`UPDATE mail.message_contents SET source_blob_id = ${blob.id}::uuid WHERE id = ${fixture.id}::uuid`;
    const first = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!first.ok) throw new Error(first.error.message);
    expect(first.data.hydrationStatus).toBe("complete");
    expect(first.data.plainText).toBe("");
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => getMessage({ context, mailboxId, messageId: fixture.id }));
      expect(statements).toHaveLength(17);
    } finally {
      await meter.close();
    }
  });

  test("HTML beyond the existing text-conversion budget is visibly failed with its source retained", async () => {
    const fixture = hydrated[17]!;
    await legacy(fixture);
    const source = Buffer.from(fixture.source.toString().replace(/<p>[^\r\n]*<\/p>/, `<p>${"x".repeat(10 * 1024 * 1024)}</p>`));
    const blob = await storeReadableBlob(Readable.from([source]));
    await sql`UPDATE mail.message_contents SET source_blob_id = ${blob.id}::uuid, size_bytes = ${source.length}
      WHERE id = ${fixture.id}::uuid`;
    const result = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.hydrationStatus).toBe("failed");
    const inspection = await inspectMessage({ context, mailboxId, messageId: fixture.id });
    if (!inspection.ok) throw new Error(inspection.error.message);
    expect(inspection.data.hydrationErrorCode).toBe("MIME_TEXT_CONVERSION_FAILED");
    expect(inspection.data.source.available).toBe(true);
  }, 30_000);

  test("repairing text preserves existing attachment IDs and their part references", async () => {
    const fixture = hydrated[20]!;
    const source = Buffer.from(
      fixture.source
        .toString()
        .replace(
          "--Outer.123--",
          [
            "--Outer.123",
            "Content-Type: image/png",
            'Content-Disposition: inline; filename="logo.png"',
            "Content-ID: <logo@example.test>",
            "Content-Transfer-Encoding: base64",
            "",
            "aW1hZ2U=",
            "--Outer.123--",
          ].join("\r\n"),
        ),
    );
    await sql`UPDATE mail.message_contents SET hydration_status = 'headers', hydration_attempt = 0, size_bytes = ${source.length}
      WHERE id = ${fixture.id}::uuid`;
    await hydrateMessageFromSource({ messageId: fixture.id, source: Readable.from([source]) });
    const attachments = () =>
      sql`SELECT id, short_id, part_id, blob_id, checksum FROM mail.attachments WHERE message_id = ${fixture.id}::uuid`;
    const before = await attachments();
    expect(before).toHaveLength(1);
    await legacy(fixture);
    const result = await getMessage({ context, mailboxId, messageId: fixture.id });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.plainText).toContain(fixture.token);
    expect(await attachments()).toEqual(before);
  });
});
