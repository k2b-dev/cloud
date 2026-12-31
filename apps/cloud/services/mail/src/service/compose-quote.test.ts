import { describe, expect, test } from "bun:test";
import { bodyQuotes, forwardMessageBody, quoteReplyBody } from "../compose-quotation";
import { draftEditableContentInputSchema, draftQuoteSourceSchema } from "../contracts";
import { serializeMailDraftContent } from "../frontend/_components/mail-draft-journal";
import { createDraftDocument, readDraftDocument, writeLocalDraftHeaders } from "../lib/draft-document";
import { sha256Json } from "./canonical";
import { type ComposeRenderContext, renderComposeContent } from "./compose-renderer";
import { outboundDraftSnapshotSchema } from "./outbound-mime";

const context: ComposeRenderContext = {
  actor: { display_name: "Ada", email: "ada@example.test" },
  mailbox: { name: "Support", description: "" },
  sender: { display_name: "Support", email: "support@example.test", reply_to: "" },
  message: { subject: "Reply", to: [], cc: [] },
};
const sourceQuote = quoteReplyBody(
  {
    from: [{ name: "Reader", address: "reader@example.test" }],
    to: [],
    subject: "Hello",
    internalDate: "2026-10-20T06:00:00.000Z",
    plainText: "Original",
  },
  "Original\n{{ actor.email }}",
  { locale: "en", timeZone: "UTC" },
);

for (const format of ["plain", "markdown"] as const) {
  test(`${format}: quote is opt-in, follows the signature, and never evaluates source templates`, () => {
    const input = {
      body: "Reply",
      format,
      context,
      customCss: "",
      renderLiquid: true,
      signature: "Regards {{ actor.display_name }}",
      sourceQuote,
    };
    const off = renderComposeContent(input);
    const explicitOff = renderComposeContent({ ...input, quoteSource: null });
    expect(off).toEqual(explicitOff);
    if (!off.ok) throw new Error(off.error.message);
    expect(off.data.text).not.toContain("Original");
    const on = renderComposeContent({ ...input, quoteSource: { locale: "de", timeZone: "Europe/Berlin" } });
    if (!on.ok) throw new Error(on.error.message);
    expect(on.data.text.indexOf("Regards Ada")).toBeGreaterThan(on.data.text.indexOf("Reply"));
    expect(on.data.text.indexOf("Original")).toBeGreaterThan(on.data.text.indexOf("Regards Ada"));
    expect(on.data.text).toContain("{{ actor.email }}");
    expect(on.data.text).not.toContain("ada@example.test");
    expect(renderComposeContent({ ...input, quoteSource: { locale: "de", timeZone: "Europe/Berlin" }, sourceQuote: null })).toEqual(off);
  });
}

describe("text of somebody else that starts with [!word] stays a quotation", () => {
  const dateContext = { locale: "en", timeZone: "UTC" };
  const message = (plainText: string) => ({
    from: [{ name: "Bob", address: "bob@example.test" }],
    to: [],
    subject: "Room",
    internalDate: "2026-10-20T06:00:00.000Z",
    plainText,
  });
  const quoteOf = (text: string) => quoteReplyBody(message(text), text, dateContext);
  const send = (body: string, quote: string | null = null, signature: string | null = null) => {
    const sent = renderComposeContent({
      body,
      format: "markdown",
      context,
      customCss: "",
      renderLiquid: true,
      signature,
      quoteSource: quote === null ? null : dateContext,
      sourceQuote: quote,
    });
    if (!sent.ok) throw new Error(sent.error.message);
    return { html: sent.data.html ?? "", text: sent.data.text };
  };
  /** What the same text without the meaning of `[!` sends, which is what every quotation has to look like. */
  const asText = (render: (mark: string) => { html: string; text: string }) => {
    const { html, text } = render("[?");
    return { html: html.replaceAll("[?", "[!"), text: text.replaceAll("[?", "[!") };
  };
  /** The drafts of Mail before `[!word]` made an info block have no empty line above such a quote. */
  const before = (body: string) => body.replaceAll(">\n> [", "> [");

  const texts: [string, (mark: string) => string][] = [
    ["in the first line", (mark) => `${mark}important] The room moved\nWe meet in room 4.\nBob`],
    ["alone on its line", (mark) => `${mark}NOTE]\nPlease read.`],
    ["in the middle after an empty line", (mark) => `Hello\n\n${mark}important] The room moved\nBob`],
    ["two levels deep", (mark) => `> ${mark}important] The room moved\n> Carol\n\nI know.`],
    ["with two empty lines inside", (mark) => `${mark}important] The room moved\n\n\nBob`],
  ];

  test.each(texts)("%s", (_name, text) => {
    for (const draft of [(body: string) => body, before]) {
      const answered = (mark: string) => send(`Yes.\n\n${draft(quoteOf(text(mark)))}`);
      const above = (mark: string) => send(`${draft(quoteOf(text(mark)))}Yes.`);
      const signed = (mark: string) => send(`Yes.\n\n${draft(quoteOf(text(mark)))}`, null, "Regards");
      const original = (mark: string) => send("Yes.", draft(quoteOf(text(mark))), "Regards");
      const forwarded = (mark: string) => send(`See below.${draft(forwardMessageBody(message(`> ${text(mark)}`), dateContext))}`);
      for (const render of [answered, above, signed, original, forwarded]) {
        const sent = render("[!");
        expect(sent.html).toContain("<blockquote");
        expect(sent.html).not.toContain("<aside");
        // Without the empty line, only the space of several empty lines inside the quotation can be smaller.
        if (draft !== before || !text("[!").includes("\n\n\n")) expect(sent).toEqual(asText(render));
      }
      expect(bodyQuotes(draft(quoteOf(text("[!"))))).toBe(true);
    }
  });

  test("the sent message shows the words as they stand in the original", () => {
    const { html, text } = send(`Yes.\n\n${quoteOf("[!important] The room moved\nWe meet in room 4.")}`);
    expect(html).toMatch(/<blockquote[^>]*>\s*<p[^>]*>\[!important\] The room moved<br \/>We meet in room 4\.<\/p>\s*<\/blockquote>/);
    expect(text).toEndWith("Bob wrote:\n\n> [!important] The room moved\n> We meet in room 4.");
  });

  test("the draft shows an empty quote line and no other sign, and any other text stays as it was", () => {
    expect(quoteOf("[!important] The room moved")).toEndWith("Bob wrote:\n>\n> [!important] The room moved\n\n");
    expect(quoteOf("[important] The room moved")).toEndWith("Bob wrote:\n> [important] The room moved\n\n");
    expect(quoteOf("[!room](https://example.test)")).toEndWith("Bob wrote:\n> [!room](https://example.test)\n\n");
  });

  test("the quotation stays when the person deletes the line above it", () => {
    const quote = quoteOf("[!important] The room moved");
    expect(send(quote.slice(quote.indexOf("\n") + 1)).text).toBe("> [!important] The room moved");
  });

  test("an info block that the writer puts into the message stays one", () => {
    const { text } = send(`> [!note] Mine\n> Text\n\n${quoteOf("[!important] The room moved")}`);
    expect(text).toStartWith("Mine\n\nText");
    expect(text).toEndWith("> [!important] The room moved");
  });
});

test("shared settings, journals and recovery content retain quote changes", () => {
  const content = draftEditableContentInputSchema.parse({ senderIdentityId: "Send01", signatureTemplateId: null, body: "Reply" });
  const doc = createDraftDocument(content);
  try {
    expect(readDraftDocument(doc).quoteSource).toBeNull();
    writeLocalDraftHeaders(doc, content, { ...content, quoteSource: { locale: "de", timeZone: "Europe/Berlin" } });
    const quoted = readDraftDocument(doc);
    expect(quoted.quoteSource).toEqual({ locale: "de", timeZone: "Europe/Berlin" });
    expect(serializeMailDraftContent(quoted)).not.toBe(serializeMailDraftContent(content));
    const { quoteSource: _, signatureTemplateId, ...old } = content;
    expect(serializeMailDraftContent(content)).toBe(JSON.stringify({ ...old, signatureTemplateId: null }));
  } finally {
    doc.destroy();
  }
});

test("send hashes include opt-in even without source text and keep legacy off snapshots unchanged", () => {
  const legacy = outboundDraftSnapshotSchema.parse({
    revision: 1,
    from: { name: "Support", address: "support@example.test" },
    replyTo: null,
    envelopeFrom: null,
    to: [{ address: "reader@example.test" }],
    cc: [],
    bcc: [],
    subject: "Reply",
    body: "Reply",
    format: "plain",
    renderedText: "Reply",
    renderedHtml: null,
  });
  expect(Object.hasOwn(legacy, "quoteSource")).toBe(false);
  const off = outboundDraftSnapshotSchema.parse(legacy);
  expect(sha256Json(off)).toBe(sha256Json(legacy));
  const on = outboundDraftSnapshotSchema.parse({ ...legacy, quoteSource: { locale: "de", timeZone: "Europe/Berlin" } });
  expect(sha256Json(on)).not.toBe(sha256Json(legacy));
});

test("an unfinished code fence in the reply cannot move the automatic quote before the signature", () => {
  const rendered = renderComposeContent({
    body: "Reply\n\n```text\nUnfinished code",
    format: "markdown",
    context,
    customCss: "",
    renderLiquid: true,
    signature: "Regards Ada",
    quoteSource: { locale: "de", timeZone: "Europe/Berlin" },
    sourceQuote,
  });
  if (!rendered.ok) throw new Error(rendered.error.message);
  expect(rendered.data.text.indexOf("Original")).toBeGreaterThan(rendered.data.text.indexOf("Regards Ada"));
  expect(rendered.data.html).toContain("<blockquote");
});

test("quote context validates BCP-47 locales, resolves shipped languages and rejects invalid IANA zones", () => {
  for (const [locale, expected] of [
    ["de-CH", "de"],
    ["en-US", "en"],
    ["fr-FR", "en"],
  ] as const) {
    expect(draftQuoteSourceSchema.parse({ locale, timeZone: "Europe/Berlin" }).locale).toBe(expected);
  }
  for (const locale of ["", "not_a_locale", "de-DE, en"]) {
    expect(draftQuoteSourceSchema.safeParse({ locale, timeZone: "UTC" }).success).toBe(false);
  }
  for (const timeZone of ["", "Mars/Olympus", "+01:00"]) {
    expect(draftQuoteSourceSchema.safeParse({ locale: "de", timeZone }).success).toBe(false);
  }
  expect(draftEditableContentInputSchema.safeParse({ senderIdentityId: "Send01", quoteSource: true }).success).toBe(false);
});

test("quote locale and time zone each affect the hash, even without source text", () => {
  const content = { body: "Reply", quoteSource: { locale: "de", timeZone: "Europe/Berlin" } };
  expect(sha256Json(content)).not.toBe(sha256Json({ ...content, quoteSource: { ...content.quoteSource, locale: "en" } }));
  expect(sha256Json(content)).not.toBe(sha256Json({ ...content, quoteSource: { ...content.quoteSource, timeZone: "UTC" } }));
});

test("equal quote contexts do not rewrite shared settings during unrelated edits", () => {
  const content = draftEditableContentInputSchema.parse({
    senderIdentityId: "Send01",
    quoteSource: { locale: "de", timeZone: "Europe/Berlin" },
  });
  const doc = createDraftDocument(content);
  try {
    const updates: unknown[] = [];
    doc.on("update", (update) => updates.push(update));
    writeLocalDraftHeaders(doc, readDraftDocument(doc), draftEditableContentInputSchema.parse(content));
    expect(updates).toEqual([]);
  } finally {
    doc.destroy();
  }
});
