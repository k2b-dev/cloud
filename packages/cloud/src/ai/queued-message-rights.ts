import type { SQL } from "bun";
import { sql } from "../runtime/clients";
import { isAppSessionActor } from "../server/actor";
import { chatCountsForPersonSql } from "./agents/chat-access";
import { chatsOfAskerSql, identityOfAsker, personOfRunSql } from "./chat-asker";
import { isQueuedByProgram, queuedMessageHoldsChat } from "./queue-waits";
import type { AiChatAsker, AiChatAskerInput } from "./types";

/** `mayEdit`: change it or take it back into the draft. `maySend`: send it now or try it again. */
export type QueuedMessageRights = { mayEdit: boolean; maySend: boolean; mayRemove: boolean };

/**
 * What the asker may do with the waiting message `queued` of the chat `chat`, as SQL values.
 *
 * A message belongs to the person who wrote it. What something else wrote for a person is theirs too: a program with their
 * key, their agent in another chat, and an alarm that they set. A message of Code or of a trigger belongs to nobody, so
 * nobody makes it their own words by changing it. In the chat of one person they can send it ahead or remove it, and in the
 * chat of a team nobody can send it ahead. Whoever manages the agent can remove every message.
 *
 * A message runs as the actor that queued it. So sending asks the same as `mayWriteIntoAiTurn`: it is the person of this actor,
 * and a session of the Cloud app sends only what was queued in the app.
 */
export const queuedMessageRightsSql = (asker: AiChatAsker) => {
  const at = (level: "use" | "manage") => chatsOfAskerSql(asker, { atLeast: level, alias: "chat" });
  const writer = sql`CASE WHEN queued.origin->>'kind' <> 'automation' OR ${isQueuedByProgram(sql, "queued")}
    THEN COALESCE(queued.author_user_id, ${personOfRunSql(sql`(queued.submission->'runConfig')`)}) END`;
  const person = sql`${identityOfAsker(asker).userId}::uuid`;
  const theirs = sql`COALESCE(COALESCE(${writer}, ${chatCountsForPersonSql("chat")}) = ${person}, false)`;
  const actor = sql`(queued.submission#>'{runConfig,actor}')`;
  const runsAsThem = sql`COALESCE(COALESCE(${actor}#>>'{user,id}', ${actor}#>>'{delegatedUser,id}')::uuid = ${person}, true)`;
  const startedHere =
    "actor" in asker && isAppSessionActor(asker.actor) ? sql`COALESCE(${actor}->>'sessionKind' = 'app', false)` : sql`TRUE`;
  return {
    mayUse: at("use"),
    isTheirs: theirs,
    mayEdit: sql`(COALESCE(${writer} = ${person}, false) AND ${at("use")})`,
    maySend: sql`(${theirs} AND ${runsAsThem} AND ${startedHere} AND ${at("use")})`,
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
): Promise<(QueuedMessageRights & { isTheirs: boolean }) | null> => {
  const { mayUse, isTheirs, mayEdit, maySend, mayRemove } = queuedMessageRightsSql(asker);
  const [rights] = await db<(QueuedMessageRights & { isTheirs: boolean })[]>`
    SELECT ${isTheirs} AS "isTheirs", ${mayEdit} AS "mayEdit", ${maySend} AS "maySend", ${mayRemove} AS "mayRemove"
    FROM ai.queued_messages queued JOIN ai.conversations chat ON chat.id = queued.conversation_id
    WHERE queued.id = ${id}::uuid AND chat.id = ${conversationId}::uuid AND ${queuedMessageHoldsChat(sql, "queued")} AND ${mayUse}`;
  return rights ? { ...rights } : null;
};

/**
 * Why the asker may not do this with a message that waits, or `null`: it is `of_others`, or it is theirs and `started_elsewhere`.
 * Whose message it is and where it was queued never change, so this needs no lock.
 */
export const queuedMessageRefusal = async (
  input: AiChatAskerInput & { conversationId: string; id: string },
  right: "mayEdit" | "maySend",
): Promise<"of_others" | "started_elsewhere" | null> => {
  const rights = await queuedMessageRights(input);
  if (!rights || rights[right]) return null;
  return right === "maySend" && rights.isTheirs ? "started_elsewhere" : "of_others";
};
