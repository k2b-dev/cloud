import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { type AttachmentStream, MailParser, type MessageText } from "mailparser";
import type { StoredFile } from "../../src/service/compact-source";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const storedFile = (bytes: Uint8Array): StoredFile => ({
  size: bytes.byteLength,
  read: async function* () {
    // Stored files come in chunks that fit neither lines nor groups of three bytes.
    for (let from = 0; from < bytes.byteLength; from += 65_536) yield bytes.subarray(from, from + 65_536);
  },
});

/** The attachments that Mail stores for a message: it reads every message with the same parser when it arrives. */
export const attachmentsOf = async (raw: Buffer): Promise<Map<string, StoredFile>> => {
  const files = new Map<string, StoredFile>();
  const parser = new MailParser({ skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  const reading = (async () => {
    for await (const value of parser as AsyncIterable<AttachmentStream | MessageText>) {
      if (value.type !== "attachment") continue;
      const chunks: Buffer[] = [];
      for await (const chunk of value.content as Readable) chunks.push(Buffer.from(chunk));
      value.release?.();
      const bytes = Buffer.concat(chunks);
      files.set(sha256(bytes), storedFile(bytes));
    }
  })();
  Readable.from([raw]).pipe(parser);
  await reading;
  return files;
};
