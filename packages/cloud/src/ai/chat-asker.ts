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
 * Who a new chat belongs to, and in whose name something is asked that only one person can answer: the person, also when a
 * program asks for them, or the service account with rights of its own.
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

/** The creations that this asker has asked for. A repeated request finds its chat here. */
export const creationsOfAskerSql = (asker: AiChatAsker): SQLQuery => {
  const { userId, accountId } = identityOfAsker(asker);
  return userId ? sql`owner_user_id = ${userId}::uuid` : sql`owner_service_account_id = ${accountId}::uuid`;
};

/**
 * Somebody may not use a chat any more, asked again while it is locked. They get the answer for a chat that does not exist.
 */
export class AiChatGone extends Error {
  constructor() {
    super("Conversation not found.");
  }
}
