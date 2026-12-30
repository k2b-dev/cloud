import { expect, test } from "bun:test";
import { Readable } from "node:stream";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { buildMimeMessage, type MimePart } from "../../test/fixtures/mime-message";
import { file, multipart, structures, text } from "../../test/fixtures/mime-structures";
import { type MessageTextContent, readFirstText, readMessageText } from "./message-hydration";
import { assembleFirstText, planFirstText } from "./text-first";

const comparable = (content: MessageTextContent) => ({
  plainText: content.plainText,
  html: content.sanitizedHtml?.replaceAll(/data-mail-remote-image="[^"]+"/g, "") ?? null,
  images: content.remoteImages.map((image) => image.sourceUrl),
  headers: content.selectedHeaders,
  facts: content.protocolFacts,
  files: content.parts
    .filter((part) => part.attachment)
    .map(({ partPath, filename, contentType, disposition, contentId }) => ({ partPath, filename, contentType, disposition, contentId })),
});

suiteFor("database")("text before attachments", () => {
  for (const { name, root, early } of structures) {
    test(`${name}: ${early ? "the first text is the final one" : "loaded as a whole"}`, async () => {
      const message = buildMimeMessage(
        ["From: sender@example.test", "To: owner@example.test", "Subject: =?utf-8?Q?Gr=C3=BC=C3=9Fe?=", "Message-ID: <first@example.test>"],
        root,
      );
      const plan = planFirstText(message.structure);
      expect(plan !== null).toBe(early);
      if (!plan) return;
      const parts = new Map(plan.requests.map(({ key }) => [key, message.section(key) ?? Buffer.alloc(0)]));
      const copy = assembleFirstText(plan, parts);
      if (!copy) throw new Error("The first text was not assembled");
      const signal = new AbortController().signal;
      const first = await readFirstText({ source: copy, plan, mimeStructure: message.structure, signal });
      if (!first) throw new Error("The first text does not match the structure");
      const whole = await readMessageText({ source: Readable.from([message.source]), mimeStructure: message.structure, signal });
      expect(comparable(first)).toEqual(comparable(whole));
      expect(first.parts.filter((part) => part.attachment).every((part) => part.blob === null)).toBe(true);
    });
  }

  test("a structure that names other attachments than the message has shows nothing early", async () => {
    const message = buildMimeMessage(["From: sender@example.test"], multipart("mixed", [text("Body"), file("a.pdf")]));
    // The server took a text for a file.
    const wrong = buildMimeMessage(["From: sender@example.test"], multipart("mixed", [file("body.pdf"), file("a.pdf")])).structure;
    const plan = planFirstText({ ...wrong, parameters: message.structure.parameters });
    if (!plan) throw new Error("Expected a plan");
    const copy = assembleFirstText(plan, new Map(plan.requests.map(({ key }) => [key, message.section(key)!])));
    expect(await readFirstText({ source: copy!, plan, mimeStructure: wrong })).toBeNull();
  });

  test("a message without a stored structure, or with a broken one, has no plan", () => {
    for (const structure of [null, undefined, {}, [], "text", { type: "multipart/mixed" }, { childNodes: [{ type: "text/plain" }] }])
      expect(planFirstText(structure)).toBeNull();
    const deep = (level: number): MimePart => multipart("mixed", level === 0 ? [text("Deep"), file("a.pdf")] : [deep(level - 1)]);
    expect(planFirstText(buildMimeMessage([], deep(30)).structure)).toBeNull();
    const many = multipart("mixed", [text("Body"), ...Array.from({ length: 250 }, (_, index) => file(`${index}.pdf`))]);
    expect(planFirstText(buildMimeMessage([], many).structure)).toBeNull();
  });
});
