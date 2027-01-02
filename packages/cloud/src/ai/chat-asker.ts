import type { SQLQuery } from "bun";
import { sql } from "../runtime/clients";
import { askerOf, type ChatLevel, chatAccessSql, storedPersonChatAccessSql } from "./agents/chat-access";
import type { AiChatAsker, AiStoredPerson } from "./types";

const isStoredPerson = (asker: AiChatAsker): asker is AiStoredPerson => "storedPersonId" in asker;

/**
 * The rule for chats in a query, for a request and for a stored person alike: the condition that lets through exactly the chats
 * at which the asker has at least this level. Use it where a query reads chats itself. `alias` names `ai.conversations` in
 * the query.
 *
 * ```ts
 * const mayUse = chatsOfAskerSql(asker, { atLeast: "use", alias: "chat" });
 * await sql`SELECT chat.id FROM ai.conversations chat WHERE chat.id = ${chatId}::uuid AND ${mayUse}`;
 * ```
 *
 * A statement that waits for a lock still decides on the rights from before the wait. So a transaction that locks the chat
 * asks again afterward, in a statement of its own. It asks with the lock as well, because nobody may wait for a chat that
 * is not theirs, or hold it:
 *
 * ```ts
 * const find = (lock: boolean) => tx`SELECT chat.id FROM ai.conversations chat
 *   WHERE chat.id = ${chatId}::uuid AND ${mayUse} ${lock ? tx`FOR UPDATE` : tx``}`;
 * if (!(await find(true)).length || !(await find(false)).length) return null;
 * ```
 */
export const chatsOfAskerSql = (
  asker: AiChatAsker,
  { atLeast, alias }: { atLeast: Exclude<ChatLevel, "none">; alias: string },
): SQLQuery =>
  isStoredPerson(asker)
    ? storedPersonChatAccessSql(asker.storedPersonId, { atLeast, alias })
    : chatAccessSql(asker, { atLeast, alias }).condition;

/**
 * What the lists of the Assistant show until it has pages for every agent: the threads of the person's default agent. Its
 * main chat is not among them, and neither is a chat of a team. Who may read a chat still decides the one rule.
 */
export const listedChatsSql = (asker: AiChatAsker, alias: string): SQLQuery => {
  const subject = isStoredPerson(asker) ? { type: "user" as const, userId: asker.storedPersonId } : askerOf(asker)?.subject;
  if (subject?.type !== "user") return sql`FALSE`;
  // `chatsOfAskerSql` refuses an alias that is not a plain identifier.
  return sql`(${chatsOfAskerSql(asker, { atLeast: "read", alias })} AND NOT ${sql.unsafe(`${alias}.is_main`)}
    AND ${sql.unsafe(`${alias}.agent_id`)} = (SELECT agent.id FROM ai.agents agent WHERE agent.owner_user_id = ${subject.userId}::uuid AND agent.is_default))`;
};

/**
 * In whose name a new chat begins, or something is asked that only one person can answer: the person, also when a program
 * asks for them, or the service account with rights of its own.
 */
export const identityOfAsker = (asker: AiChatAsker): { userId: string; accountId: null } | { userId: null; accountId: string } => {
  if (isStoredPerson(asker)) return { userId: asker.storedPersonId, accountId: null };
  const subject = askerOf(asker)?.subject;
  if (!subject) throw new Error("The account and the rights of this request contradict each other.");
  return subject.type === "user" ? { userId: subject.userId, accountId: null } : { userId: null, accountId: subject.serviceAccountId };
};

/** Runs a query that locks and asks who may use the chat, and then asks it again without the lock. See `chatsOfAskerSql()`. */
export const askUnderLock = async <Row>(find: (lock: boolean) => Promise<Row[]>): Promise<Row | undefined> =>
  (await find(true)).length > 0 ? (await find(false))[0] : undefined;

/**
 * Somebody may not use a chat any more, asked again while it is locked. They get the answer for a chat that does not exist.
 */
export class AiChatGone extends Error {
  constructor() {
    super("Conversation not found.");
  }
}
