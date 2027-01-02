import type { SQL } from "bun";
import { sql } from "../runtime/clients";
import { chatCountsForPersonSql } from "./agents/chat-access";
import { chatsOfAskerSql, identityOfAsker, personOfRunSql } from "./chat-asker";
import type { AiChatAsker, AiChatAskerInput } from "./types";

/** `mayEdit`: change it or take it back into the draft. `maySend`: send it now or try it again. */
export type QueuedMessageRights = { mayEdit: boolean; maySend: boolean; mayRemove: boolean };

/**
 * What the asker may do with the waiting message `queued` of the chat `chat`, as SQL values.
 *
 * A message belongs to the person who wrote it. What a program wrote for a person is theirs too, such as a message of their
 * agent from another chat, and an alarm is of the person who set it. A message of Code or of a trigger belongs to nobody, so
 * nobody makes it their own words by changing it. In the chat of one person they can send it ahead or remove it, and in the
 * chat of a team nobody can send it ahead. Whoever manages the agent can remove every message.
 */
export const queuedMessageRightsSql = (asker: AiChatAsker) => {
  const at = (level: "use" | "manage") => chatsOfAskerSql(asker, { atLeast: level, alias: "chat" });
  const writer = sql`CASE WHEN queued.origin->>'kind' <> 'automation'
    THEN COALESCE(queued.author_user_id, ${personOfRunSql(sql`(queued.submission->'runConfig')`)}) END`;
  const person = sql`${identityOfAsker(asker).userId}::uuid`;
  const theirs = sql`COALESCE(COALESCE(${writer}, ${chatCountsForPersonSql("chat")}) = ${person}, false)`;
  return {
    mayUse: at("use"),
    mayEdit: sql`(COALESCE(${writer} = ${person}, false) AND ${at("use")})`,
    maySend: sql`(${theirs} AND ${at("use")})`,
    mayRemove: sql`((${theirs} AND ${at("use")}) OR ${at("manage")})`,
  };
};

/**
 * The same for one message. `null` when it does not wait or the asker may not use the chat: the change itself answers both. A
 * change asks in its own transaction, under the lock of the chat.
 */
export const queuedMessageRights = async (
  { asker, conversationId, id }: AiChatAskerInput & { conversationId: string; id: string },
  db: SQL = sql,
): Promise<QueuedMessageRights | null> => {
  const { mayUse, mayEdit, maySend, mayRemove } = queuedMessageRightsSql(asker);
  const [rights] = await db<QueuedMessageRights[]>`SELECT ${mayEdit} AS "mayEdit", ${maySend} AS "maySend", ${mayRemove} AS "mayRemove"
    FROM ai.queued_messages queued JOIN ai.conversations chat ON chat.id = queued.conversation_id
    WHERE queued.id = ${id}::uuid AND chat.id = ${conversationId}::uuid AND queued.status IN ('pending', 'failed') AND ${mayUse}`;
  return rights ? { ...rights } : null;
};

/** Whether the message waits and this is not for the asker to do. Whose message it is never changes, so this needs no lock. */
export const isQueuedMessageOfOthers = async (
  input: AiChatAskerInput & { conversationId: string; id: string },
  right: "mayEdit" | "maySend",
): Promise<boolean> => (await queuedMessageRights(input))?.[right] === false;
