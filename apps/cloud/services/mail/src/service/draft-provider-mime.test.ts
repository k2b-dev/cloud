import { describe, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { markdown } from "@k2b/cloud/shared";
import { simpleParser } from "mailparser";
import {
  buildDraftProviderMimeStream,
  draftProviderContentSchema,
  draftProviderFingerprint,
  draftProviderMessageId,
} from "./draft-provider-mime";
import { removeMimeTransportLineEnding } from "./draft-provider-projection";

const snapshotId = "00000000-0000-4000-8000-000000000001";
const draftId = "00000000-0000-4000-8000-000000000002";
const attachmentId = "00000000-0000-4000-8000-000000000003";
const blobId = "00000000-0000-4000-8000-000000000004";

describe("draft provider MIME", () => {
  test("uses Mail's formatting and literal formula rules in provider draft copies", async () => {
    const content = draftProviderContentSchema.parse({
      revision: 1,
      senderIdentityId: "00000000-0000-4000-8000-000000000005",
      from: { name: "Support", address: "support@example.com" },
      replyTo: null,
      to: [{ name: null, address: "alice@example.com" }],
      cc: [],
      bcc: [],
      subject: "Divider",
      body: "~~Hello~~\n---\nWorld\n\n| Item | Formula |\n| :---: | ---: |\n| A | =1+2 |",
      format: "markdown",
      inReplyTo: null,
      references: [],
      attachments: [],
    });
    const parsed = await simpleParser(
      buildDraftProviderMimeStream({
        snapshotId,
        draftId,
        content,
        fingerprint: draftProviderFingerprint(content),
        messageId: draftProviderMessageId(snapshotId),
        date: new Date("2026-01-02T03:04:05.000Z"),
        openAttachment: () => {
          throw new Error("Unexpected attachment");
        },
      }),
    );
    expect(parsed.html).toContain("<hr");
    expect(parsed.html).not.toContain("<h2");
    expect(parsed.html).toContain("<del>Hello</del>");
    expect(parsed.html).toContain('align="center"');
    expect(parsed.html).toContain('align="right"');
    expect(parsed.html).toContain("=1+2");
    expect(parsed.html).not.toMatch(/md-formula|ti-math-function/);
    expect(removeMimeTransportLineEnding(parsed.text ?? "")).toBe(content.body);
  });

  // A body that ends in a line break, as it does while someone types a new line, must come back from the
  // provider unchanged. Otherwise the sync imports Cloud's own copy as an outside edit, raises the draft's
  // revision, and the composer's next save fails with a conflict.
  test.each(["Hi\n\n\nDas ist ein **test**", "Hi\n", "Hi\n\n", "", "\n", "Grüße äöü €  \n", `${"a".repeat(200)} b\n`])(
    "returns body %j unchanged through Cloud's own provider copy",
    async (body) => {
      const content = draftProviderContentSchema.parse({
        revision: 2,
        senderIdentityId: "00000000-0000-4000-8000-000000000005",
        from: { name: "Info", address: "info@example.com" },
        replyTo: null,
        to: [],
        cc: [],
        bcc: [],
        subject: "",
        body,
        format: "markdown",
        inReplyTo: null,
        references: [],
        attachments: [],
      });
      const parsed = await simpleParser(
        buildDraftProviderMimeStream({
          snapshotId,
          draftId,
          content,
          fingerprint: draftProviderFingerprint(content),
          messageId: draftProviderMessageId(snapshotId),
          date: new Date("2026-01-02T03:04:05.000Z"),
          openAttachment: () => {
            throw new Error("Unexpected attachment");
          },
        }),
      );
      expect(removeMimeTransportLineEnding(parsed.text ?? "")).toBe(body);
    },
  );

  // The sync compares what it reads back with the fingerprint of the draft, so the text part alone must give the same one.
  test.each(["# Offer\n\n- one\n", "Hi\n", "", "Grüße & <b>more</b> €", `${"a".repeat(200)} b\n`])(
    "carries body %j, which cannot be read as Markdown, in its text part alone and returns it unchanged",
    async (body) => {
      const content = draftProviderContentSchema.parse({
        revision: 3,
        senderIdentityId: "00000000-0000-4000-8000-000000000005",
        from: { name: "Info", address: "info@example.com" },
        replyTo: null,
        to: [],
        cc: [],
        bcc: [],
        subject: "Offer",
        body,
        format: "markdown",
        inReplyTo: null,
        references: [],
        attachments: [],
      });
      const fingerprint = draftProviderFingerprint(content);
      const reader = spyOn(markdown.marked.Lexer.prototype, "blockTokens").mockImplementation(() => {
        throw new Error("Not readable");
      });
      let source: Readable;
      try {
        source = buildDraftProviderMimeStream({
          snapshotId,
          draftId,
          content,
          fingerprint,
          messageId: draftProviderMessageId(snapshotId),
          date: new Date("2026-01-02T03:04:05.000Z"),
          openAttachment: () => {
            throw new Error("Unexpected attachment");
          },
        });
      } finally {
        reader.mockRestore();
      }
      // Read as the import reads it (`parseRemoteDraft`): it makes no HTML from the text part.
      const parsed = await simpleParser(source, { skipTextToHtml: true });
      expect(parsed.html).toBeFalse();
      expect(parsed.headers.get("x-cloud-draft-format")).toBe("markdown");
      expect(parsed.headers.get("x-cloud-draft-fingerprint")).toBe(fingerprint);
      const readBack = { ...content, body: removeMimeTransportLineEnding(parsed.text ?? "") };
      expect(readBack.body).toBe(body);
      expect(draftProviderFingerprint(readBack)).toBe(fingerprint);
    },
  );

  test("keeps Markdown quotes and code blocks in the HTML projection (#932)", async () => {
    const content = draftProviderContentSchema.parse({
      revision: 1,
      senderIdentityId: "00000000-0000-4000-8000-000000000005",
      from: { name: "Support", address: "support@example.com" },
      replyTo: null,
      to: [{ name: null, address: "alice@example.com" }],
      cc: [],
      bcc: [],
      subject: "Quoted code",
      body: "> quoted line\n> second\n\n```ts\nconst a = 1;\nconst b = 2;\n```",
      format: "markdown",
      inReplyTo: null,
      references: [],
      attachments: [],
    });
    const parsed = await simpleParser(
      buildDraftProviderMimeStream({
        snapshotId,
        draftId,
        content,
        fingerprint: draftProviderFingerprint(content),
        messageId: draftProviderMessageId(snapshotId),
        date: new Date("2026-01-02T03:04:05.000Z"),
        openAttachment: () => {
          throw new Error("Unexpected attachment");
        },
      }),
    );

    expect(parsed.html).toContain("<blockquote>\n<p>quoted line<br />second</p>\n</blockquote>");
    expect(parsed.html).toContain("<pre>const a = 1;\nconst b = 2;</pre>");
    expect(parsed.html).not.toContain("<span>ts</span>");
    expect(parsed.html).not.toContain(">ts<");
  });

  test("preserves editable recipients and stable projection headers", async () => {
    const content = draftProviderContentSchema.parse({
      revision: 7,
      senderIdentityId: "00000000-0000-4000-8000-000000000005",
      from: { name: "Support", address: "support@example.com" },
      replyTo: "replies@example.com",
      to: [{ name: "Alice", address: "alice@example.com" }],
      cc: [],
      bcc: [{ name: "Audit", address: "audit@example.com" }],
      subject: "Draft subject",
      body: "Hello **Alice**",
      format: "markdown",
      inReplyTo: "<parent@example.com>",
      references: ["<root@example.com>", "<parent@example.com>"],
      attachments: [],
    });
    const fingerprint = draftProviderFingerprint(content);
    const messageId = draftProviderMessageId(snapshotId);
    const source = buildDraftProviderMimeStream({
      snapshotId,
      draftId,
      content,
      fingerprint,
      messageId,
      date: new Date("2026-07-20T10:00:00.000Z"),
      openAttachment: () => {
        throw new Error("Unexpected attachment");
      },
    });
    const parsed = await simpleParser(source);
    const bcc = Array.isArray(parsed.bcc) ? parsed.bcc[0] : parsed.bcc;

    expect(parsed.messageId).toBe(messageId);
    expect(bcc?.value[0]?.address).toBe("audit@example.com");
    expect(parsed.headers.get("x-cloud-draft-id")).toBe(draftId);
    expect(parsed.headers.get("x-cloud-draft-revision")).toBe("7");
    expect(parsed.headers.get("x-cloud-draft-snapshot")).toBe(snapshotId);
    expect(parsed.headers.get("x-cloud-draft-fingerprint")).toBe(fingerprint);
    expect(parsed.headers.get("x-cloud-draft-format")).toBe("markdown");
    expect(parsed.text?.trim()).toBe("Hello **Alice**");
    expect(parsed.html).toContain("<strong>Alice</strong>");
  });

  test("streams attachments without loading them in the renderer", async () => {
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 37, 0x5a);
    const content = draftProviderContentSchema.parse({
      revision: 1,
      senderIdentityId: "00000000-0000-4000-8000-000000000005",
      from: { name: "", address: "sender@example.com" },
      replyTo: null,
      to: [{ name: null, address: "recipient@example.com" }],
      cc: [],
      bcc: [],
      subject: "Attachment",
      body: "Attached.",
      format: "plain",
      inReplyTo: null,
      references: [],
      attachments: [
        {
          id: attachmentId,
          blobId,
          filename: "payload.bin",
          contentType: "application/octet-stream",
          byteLength: bytes.length,
          contentHash: "a".repeat(64),
        },
      ],
    });
    let opened = 0;
    const parsed = await simpleParser(
      buildDraftProviderMimeStream({
        snapshotId,
        draftId,
        content,
        fingerprint: draftProviderFingerprint(content),
        messageId: draftProviderMessageId(snapshotId),
        date: new Date("2026-07-20T10:00:00.000Z"),
        openAttachment: (requestedBlobId) => {
          expect(requestedBlobId).toBe(blobId);
          opened += 1;
          return Readable.from(
            (async function* () {
              for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
                yield bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.length));
              }
            })(),
          );
        },
      }),
    );

    expect(opened).toBe(1);
    expect(parsed.attachments[0]?.content.equals(bytes)).toBe(true);
  });

  test("clamps thread references instead of rejecting the draft", () => {
    const overlong = `<${"x".repeat(1_200)}@example.com>`;
    const content = draftProviderContentSchema.parse({
      revision: 1,
      senderIdentityId: "00000000-0000-4000-8000-000000000005",
      from: { name: "", address: "sender@example.com" },
      replyTo: null,
      to: [],
      cc: [],
      bcc: [],
      subject: "",
      body: "A",
      format: "plain",
      inReplyTo: overlong,
      references: [...Array.from({ length: 600 }, (_, index) => `<thread-${index}@example.com>`), overlong, "<parent@example.com>"],
      attachments: [],
    });

    expect(content.references).toHaveLength(500);
    expect(content.references.at(-1)).toBe("<parent@example.com>");
    expect(content.references.at(0)).toBe("<thread-101@example.com>");
    expect(content.references).not.toContain(overlong);
    expect(content.inReplyTo).toBeNull();
  });

  test("fingerprint changes only when editable content changes", () => {
    const content = draftProviderContentSchema.parse({
      revision: 1,
      senderIdentityId: "00000000-0000-4000-8000-000000000005",
      from: { name: "", address: "sender@example.com" },
      replyTo: null,
      to: [],
      cc: [],
      bcc: [],
      subject: "",
      body: "A",
      format: "plain",
      inReplyTo: null,
      references: [],
      attachments: [],
    });
    expect(draftProviderFingerprint({ ...content, revision: 2 })).toBe(draftProviderFingerprint(content));
    expect(draftProviderFingerprint({ ...content, body: "B" })).not.toBe(draftProviderFingerprint(content));
  });
});
