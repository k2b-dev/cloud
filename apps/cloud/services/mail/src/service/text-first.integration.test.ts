import { expect, test } from "bun:test";
import { Readable } from "node:stream";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { answerSections, type BuiltMimeMessage, buildMimeMessage, divideByPrefix, type MimePart } from "../../test/fixtures/mime-message";
import { file, largeFile, linesLikeBoundaries, multipart, structures, text } from "../../test/fixtures/mime-structures";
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

/** What a person reads first, or null when the message is loaded as a whole. */
const firstText = async (message: BuiltMimeMessage): Promise<MessageTextContent | null> => {
  const plan = planFirstText(message.structure, message.source.length);
  const copy = plan && assembleFirstText(plan, answerSections(message, plan.requests));
  return plan && copy ? readFirstText({ source: copy, plan, mimeStructure: message.structure }) : null;
};
const headers = ["From: sender@example.test", "To: owner@example.test", "Subject: Lines", "Message-ID: <lines@example.test>"];

suiteFor("database")("text before attachments", () => {
  for (const { name, root, early } of structures) {
    test(`${name}: ${early ? "the first text is the final one" : "loaded as a whole"}`, async () => {
      const message = buildMimeMessage(
        ["From: sender@example.test", "To: owner@example.test", "Subject: =?utf-8?Q?Gr=C3=BC=C3=9Fe?=", "Message-ID: <first@example.test>"],
        root,
      );
      const plan = planFirstText(message.structure, message.source.length);
      expect(plan !== null).toBe(early);
      if (!plan) return;
      const copy = assembleFirstText(plan, answerSections(message, plan.requests));
      if (!copy) throw new Error("The first text was not assembled");
      const signal = new AbortController().signal;
      const first = await readFirstText({ source: copy, plan, mimeStructure: message.structure, signal });
      if (!first) throw new Error("The first text does not match the structure");
      const whole = await readMessageText({ source: Readable.from([message.source]), mimeStructure: message.structure, signal });
      expect(comparable(first)).toEqual(comparable(whole));
      expect(first.parts.filter((part) => part.attachment).every((part) => part.blob === null)).toBe(true);
    });
  }

  for (const { name, root, doubt } of linesLikeBoundaries) {
    test(`${name}: ${doubt ? `loaded as a whole${doubt === true ? "" : ` ${doubt}`}` : "the first text is the final one"}`, async () => {
      const divided = buildMimeMessage(headers, root);
      const { source } = divided;
      for (const message of [divided, divideByPrefix(source)]) {
        const first = await firstText(message);
        expect(first === null).toBe(doubt === "if divided there" ? message !== divided : doubt);
        const whole = await readMessageText({
          source: Readable.from([source]),
          mimeStructure: message.structure,
          signal: new AbortController().signal,
        });
        // Mail can store the whole message, also when the server names other parts than the parser.
        const paths = whole.parts.map((part) => part.partPath);
        expect(new Set(paths).size).toBe(paths.length);
        if (first) expect(comparable(first)).toEqual(comparable(whole));
      }
    });
  }

  test("sizes that do not add up between two attachments show nothing early", async () => {
    const message = buildMimeMessage(headers, multipart("mixed", [largeFile("a.pdf"), text("Between"), largeFile("b.pdf")]));
    expect((await firstText(message))?.plainText?.trim()).toBe("Between");
    const [, between] = message.structure.childNodes as Record<string, unknown>[];
    between!.size = Number(between!.size) - 1;
    const plan = planFirstText(message.structure, message.source.length)!;
    const parts = answerSections(message, plan.requests);
    parts.set("2", parts.get("2")!.subarray(0, Number(between!.size)));
    expect(assembleFirstText(plan, parts)).toBeNull();
  });

  test("a structure that names other attachments than the message has shows nothing early", async () => {
    const message = buildMimeMessage(["From: sender@example.test"], multipart("mixed", [text("Body"), file("a.pdf")]));
    // The server took a text for a file.
    const wrong = buildMimeMessage(["From: sender@example.test"], multipart("mixed", [file("body.pdf"), file("a.pdf")])).structure;
    const plan = planFirstText({ ...wrong, parameters: message.structure.parameters }, message.source.length);
    if (!plan) throw new Error("Expected a plan");
    const copy = assembleFirstText(plan, answerSections(message, plan.requests));
    expect(await readFirstText({ source: copy!, plan, mimeStructure: wrong })).toBeNull();
  });

  test("a message without a stored structure, or with a broken one, has no plan", () => {
    for (const structure of [null, undefined, {}, [], "text", { type: "multipart/mixed" }, { childNodes: [{ type: "text/plain" }] }])
      expect(planFirstText(structure, 0)).toBeNull();
    const deep = (level: number): MimePart => multipart("mixed", level === 0 ? [text("Deep"), file("a.pdf")] : [deep(level - 1)]);
    expect(planFirstText(buildMimeMessage([], deep(30)).structure, 0)).toBeNull();
    const many = multipart("mixed", [text("Body"), ...Array.from({ length: 250 }, (_, index) => file(`${index}.pdf`))]);
    expect(planFirstText(buildMimeMessage([], many).structure, 0)).toBeNull();
  });
});
