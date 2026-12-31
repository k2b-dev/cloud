import type { SQL } from "bun";
import { capabilityRequestHash } from "../capabilities/claims";
import { sql } from "../runtime/clients";

/**
 * The key that a sender chose for one message. It belongs to the chat and to the account that sends: the key of somebody
 * else finds nothing.
 */
export type AiMessageSend = { key: string; senderId: string; inputHash: string };

/** What the first attempt became. A queued message can have started since then, or been taken back. */
export type AiMessageSendResult = { turnId: string } | { queuedMessageId: string };

/** The key was used before. `result` is null when it stood for another message. */
export class AiMessageAlreadySent extends Error {
  constructor(readonly result: AiMessageSendResult | null) {
    super(result ? "This message was already sent." : "This key was already used for another message.");
  }
}

/** What makes two attempts the same message: the version of the draft, or the content that the sender brought along. */
export const messageSendHash = (input: { draftRevision: number } | { content: unknown }): string => capabilityRequestHash(input);

export const findMessageSend = async (
  input: { conversationId: string; key: string; senderId: string },
  db: SQL = sql,
): Promise<{ inputHash: string; result: AiMessageSendResult | null } | null> => {
  const [row] = await db<{ input_hash: string; turn_id: string | null; queued_message_id: string | null }[]>`
    SELECT input_hash, turn_id, queued_message_id FROM ai.message_sends
    WHERE conversation_id = ${input.conversationId}::uuid AND sender_id = ${input.senderId}::uuid AND send_key = ${input.key}::uuid`;
  if (!row) return null;
  const result = row.turn_id ? { turnId: row.turn_id } : row.queued_message_id ? { queuedMessageId: row.queued_message_id } : null;
  return { inputHash: row.input_hash, result };
};

/** The key under which a message with this input was sent, or a new one: for a page that names no key. */
export const messageSendKeyOf = async (input: { conversationId: string; senderId: string; inputHash: string }): Promise<string> => {
  const [row] = await sql<{ send_key: string }[]>`SELECT send_key FROM ai.message_sends
    WHERE conversation_id = ${input.conversationId}::uuid AND sender_id = ${input.senderId}::uuid AND input_hash = ${input.inputHash}`;
  return row?.send_key ?? crypto.randomUUID();
};

/** Throws `AiMessageAlreadySent` when the key is known. In a transaction, the caller has locked the chat before. */
export const assertNewMessageSend = async (conversationId: string, send: AiMessageSend, db: SQL = sql): Promise<void> => {
  const known = await findMessageSend({ conversationId, key: send.key, senderId: send.senderId }, db);
  if (known) throw new AiMessageAlreadySent(known.inputHash === send.inputHash ? known.result : null);
};

export const recordMessageSend = async (
  tx: SQL,
  conversationId: string,
  send: AiMessageSend,
  result: AiMessageSendResult,
): Promise<void> => {
  await tx`INSERT INTO ai.message_sends (conversation_id, sender_id, send_key, input_hash, turn_id, queued_message_id)
    VALUES (${conversationId}::uuid, ${send.senderId}::uuid, ${send.key}::uuid, ${send.inputHash},
      ${"turnId" in result ? result.turnId : null}::uuid, ${"queuedMessageId" in result ? result.queuedMessageId : null}::uuid)`;
};
