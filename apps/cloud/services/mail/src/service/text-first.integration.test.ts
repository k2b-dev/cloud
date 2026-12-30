import { expect, test } from "bun:test";
import { Readable } from "node:stream";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { type BuiltMimeMessage, buildMimeMessage, divideSource, type MimePart, serveSource } from "../../test/fixtures/mime-message";
import {
  file,
  largeFile,
  linesLikeBoundaries,
  misplacedBoundaries,
  multipart,
  structures,
  text,
} from "../../test/fixtures/mime-structures";
import { randomMessages } from "../../test/fixtures/random-messages";
import { type MessageTextContent, readFirstText, readMessageText } from "./message-hydration";
import { endBytes, isAnnouncedSize, planFirstText, readWithoutLargeFiles } from "./text-first";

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
  if (!plan) return null;
  const server = serveSource(message.source);
  const ends = server.ends({ beginningBytes: plan.stretches[0]!.maxBytes, endStart: plan.endStart, endBytes: endBytes(plan) });
  const copy = await readWithoutLargeFiles(plan, ends, async (start, maxBytes) => server.read(start, maxBytes));
  return copy && readFirstText({ source: copy, plan, mimeStructure: message.structure });
};
const wholeText = ({ source, structure }: BuiltMimeMessage): Promise<MessageTextContent> =>
  readMessageText({ source: Readable.from([source]), mimeStructure: structure });
/** The first text is the final one, and the same files are listed. */
const expectSameContent = (first: MessageTextContent, whole: MessageTextContent): void =>
  expect(comparable(first)).toEqual(comparable(whole));
/** Every file also has a size that lets it keep its ID. */
const expectSame = (first: MessageTextContent, whole: MessageTextContent): void => {
  expectSameContent(first, whole);
  const files = whole.parts.filter((part) => part.attachment);
  for (const [index, part] of first.parts.filter((part) => part.attachment).entries()) {
    expect(part.blob).toBeNull();
    const { sizeBytes: bytes } = files[index]!;
    expect(isAnnouncedSize({ encoding: part.transferEncoding ?? "", firstBytes: part.sizeBytes, bytes })).toBe(true);
  }
};
const headers = ["From: sender@example.test", "To: owner@example.test", "Subject: Lines", "Message-ID: <lines@example.test>"];

suiteFor("database")("text before attachments", () => {
  for (const { name, root, early } of structures) {
    test(`${name}: ${early ? "the first text is the final one" : "loaded as a whole"}`, async () => {
      const message = buildMimeMessage(
        ["From: sender@example.test", "To: owner@example.test", "Subject: =?utf-8?Q?Gr=C3=BC=C3=9Fe?=", "Message-ID: <first@example.test>"],
        root,
      );
      const first = await firstText(message);
      expect(first !== null).toBe(early);
      if (first) expectSame(first, await wholeText(message));
    });
  }

  for (const { name, root, doubt } of linesLikeBoundaries) {
    test(`${name}: ${doubt ? `loaded as a whole${doubt === true ? "" : ` ${doubt}`}` : "the first text is the final one"}`, async () => {
      const { source } = buildMimeMessage(headers, root);
      for (const reads of ["exact", "prefix"] as const) {
        const message = divideSource(source, reads);
        const first = await firstText(message);
        expect(first === null).toBe(doubt === "if divided there" ? reads === "prefix" : doubt);
        const whole = await wholeText(message);
        // Mail can store the whole message, also when the server names other parts than the parser.
        const paths = whole.parts.map((part) => part.partPath);
        expect(new Set(paths).size).toBe(paths.length);
        if (first) expectSame(first, whole);
      }
    });
  }

  for (const { name, root } of misplacedBoundaries) {
    test(`${name}: loaded as a whole`, async () => {
      expect(await firstText(divideSource(buildMimeMessage(headers, root).source, "prefix"))).toBeNull();
    });
  }

  test("whatever a server makes of a random message, what is shown early stays", async () => {
    const next = randomMessages(7347);
    const shown = { intact: 0, malformed: 0 };
    for (let index = 0; index < 400; index += 1) {
      const kind = index % 2 === 0 ? "intact" : "malformed";
      for (const message of next(kind === "malformed")) {
        const first = await firstText(message);
        if (!first) continue;
        shown[kind] += 1;
        // Lines that lost their boundary can make a file longer than its size says. Then the files get new IDs.
        (kind === "intact" ? expectSame : expectSameContent)(first, await wholeText(message));
      }
    }
    // The random messages reach both ways.
    expect(shown.intact).toBeGreaterThan(100);
    expect(shown.malformed).toBeGreaterThan(10);
  });

  test("a server that announces inexact sizes still gives the text early", async () => {
    const message = buildMimeMessage(headers, multipart("mixed", [text("Body"), largeFile("a.pdf"), text("Between"), largeFile("b.pdf")]));
    const [, first, , last] = message.structure.childNodes as Record<string, unknown>[];
    for (const error of [-900, 900]) {
      const structure = structuredClone(message.structure);
      const files = structure.childNodes as Record<string, unknown>[];
      files[1]!.size = Number(first!.size) + error;
      files[3]!.size = Number(last!.size) + error;
      expect((await firstText({ ...message, structure }))?.plainText).toContain("Between");
      files[1]!.size = Number(first!.size) + 20 * error;
      expect(await firstText({ ...message, structure })).toBeNull();
    }
  });

  test("a boundary line that the server overlooked at the start of a large file is a doubt", async () => {
    const { content } = largeFile("a.pdf");
    const message = buildMimeMessage(
      headers,
      multipart("mixed", [text("Body"), { ...largeFile("a.pdf"), content: `AAAA\r\n--mix\r\n\r\nSecond text\r\n${content}` }], {
        parameters: { boundary: "mix" },
      }),
    );
    expect(await firstText(message)).toBeNull();
  });

  test("a message with more large files than Mail reads around is loaded as a whole", async () => {
    const files = (count: number) => multipart("mixed", [text("Body"), ...Array.from({ length: count }, () => largeFile("a.pdf"))]);
    expect(await firstText(buildMimeMessage(headers, files(20)))).not.toBeNull();
    expect(await firstText(buildMimeMessage(headers, files(21)))).toBeNull();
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
