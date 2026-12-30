import { sql } from "@k2b/cloud";
import { type CompactSource, takeApart } from "../../src/service/compact-source";
import { messageAttachmentFiles } from "../../src/service/message-blobs";
import { openMessageSourceBytes } from "../../src/service/message-source";

export const storeCompactForm = (messageId: string, { pieces }: Pick<CompactSource, "pieces">, keepComplete = false) =>
  sql.begin(async (tx) => {
    await tx`DELETE FROM mail.message_compact_sources WHERE message_id = ${messageId}::uuid`;
    for (const [position, bytes] of pieces.entries())
      await tx`INSERT INTO mail.message_compact_sources (message_id, position, bytes) VALUES (${messageId}::uuid, ${position}, ${bytes})`;
    if (!keepComplete) await tx`UPDATE mail.message_contents SET source_blob_id = NULL WHERE id = ${messageId}::uuid`;
  });

/** Gives a stored message its compact form. No part of Mail does this for a real message. */
export const makeCompact = async (messageId: string, { keepComplete = false } = {}) => {
  const source = await openMessageSourceBytes(messageId);
  if (!source) throw new Error("The fixture message has no original");
  const compact = await takeApart(() => source.read() as AsyncIterable<Uint8Array>, await messageAttachmentFiles(messageId));
  await storeCompactForm(messageId, compact, keepComplete);
  return compact;
};
