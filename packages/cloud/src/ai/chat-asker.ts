import type { SQLQuery } from "bun";
import { sql } from "../runtime/clients";
import { askerOf, type ChatLevel, chatAccessSql, storedPersonChatAccessSql } from "./agents/chat-access";
import type { AiChatAsker, AiChatAskerInput, AiStoredPerson } from "./types";

const isStoredPerson = (asker: AiChatAsker): asker is AiStoredPerson => "storedPersonId" in asker;

/** Who asks, in both forms of the input. Nobody who asks is a mistake of the caller and never means "every chat". */
export const askerIn = ({ asker, ownerUserId }: AiChatAskerInput): AiChatAsker => {
  if (asker && ownerUserId === undefined) return asker;
  if (!asker && ownerUserId) return { storedPersonId: ownerUserId };
  throw new Error("Say who asks for the chat, in exactly one form.");
};

/**
 * The rule for chats in a query, for a request and for a stored person alike: the condition that lets through exactly the chats
 * at which the asker has at least this level. Use it where a query reads chats itself, such as a transaction that locks one.
 * `alias` names `ai.conversations` in the query.
 *
 * ```ts
 * const mayUse = chatsOfAskerSql(asker, { atLeast: "use", alias: "chat" });
 * await tx`SELECT chat.id FROM ai.conversations chat WHERE chat.id = ${chatId}::uuid AND ${mayUse} FOR UPDATE`;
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
