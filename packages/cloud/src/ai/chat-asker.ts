import type { SQL, SQLQuery } from "bun";
import { sql } from "../runtime/clients";
import { askerOf, type ChatQuestion, chatAccessSql, chatCountsForPersonSql, storedPersonChatAccessSql } from "./agents/chat-access";
import type { AiChatAsker, AiChatAskerInput, AiStoredPerson } from "./types";

const isStoredPerson = (asker: AiChatAsker): asker is AiStoredPerson => "storedPersonId" in asker;

/**
 * The rule for chats in a query, for a request and for a stored person alike: the condition that lets through exactly the chats
 * at which the asker has at least this level. Use it where a query reads chats itself. `alias` names `ai.conversations` in
 * the query, and `ownAgentOnly` leaves out the chats of shared agents.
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
export const chatsOfAskerSql = (asker: AiChatAsker, question: ChatQuestion): SQLQuery =>
  isStoredPerson(asker) ? storedPersonChatAccessSql(asker.storedPersonId, question) : chatAccessSql(asker, question).condition;

/** Whether the asker may read this chat now. For work that asks again and again and needs nothing else of the chat. */
export const mayReadChat = async ({ conversationId, asker }: AiChatAskerInput & { conversationId: string }): Promise<boolean> => {
  const [chat] = await sql`SELECT 1 FROM ai.conversations chat WHERE chat.id = ${conversationId}::uuid
    AND ${chatsOfAskerSql(asker, { atLeast: "read", alias: "chat" })}`;
  return chat !== undefined;
};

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
  if (isStoredPerson(asker)) {
    if (!asker.storedPersonId) throw new Error("The stored person is missing.");
    return { userId: asker.storedPersonId, accountId: null };
  }
  const subject = askerOf(asker)?.subject;
  if (!subject) throw new Error("The account and the rights of this request contradict each other.");
  return subject.type === "user" ? { userId: subject.userId, accountId: null } : { userId: null, accountId: subject.serviceAccountId };
};

/**
 * The person whose chat this is, when nobody else can write there: the one of a personal agent or of a private chat. `null` in
 * the chat of a team.
 */
export const onlyPersonOfChat = async (chatId: string): Promise<string | null> => {
  const [chat] = await sql<{ person: string | null }[]>`
    SELECT ${chatCountsForPersonSql("chat")} AS person FROM ai.conversations chat WHERE chat.id = ${chatId}::uuid`;
  return chat?.person ?? null;
};

/**
 * The person for whom a turn or a waiting message runs, as an SQL value from its stored `runConfig`, or `NULL`. It is the
 * person of `accessSubject ?? aiChatAccessSubject(actor)`. In the chat of a team it is the one who wrote.
 */
export const personOfRunSql = (runConfig: SQLQuery): SQLQuery =>
  sql`(CASE WHEN ${runConfig} ? 'accessSubject' THEN ${runConfig}#>>'{accessSubject,userId}'
    ELSE COALESCE(${runConfig}#>>'{actor,user,id}', ${runConfig}#>>'{actor,delegatedUser,id}') END)::uuid`;

/**
 * The person for whom a stored answer ran, as an SQL value, or `NULL`. Only they rate it, and only they read the words of the
 * rating. The answers in a copy still name the turn of the first chat.
 */
export const personOfAnswerSql = ({ message, chat }: { message: string; chat: string }): SQLQuery => {
  const loopId = sql.unsafe(`${message}.loop_id`);
  return sql`COALESCE(${chatCountsForPersonSql(chat)}, (SELECT ${personOfRunSql(sql`turn.run_config`)} FROM ai.turns turn
    WHERE turn.id = CASE WHEN ${loopId} ~ '^[0-9a-f-]{36}$' THEN ${loopId}::uuid END))`;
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

type Hold = {
  /** The chat must be archived. Without this it must not be. */
  archived?: boolean;
  /** Take the weaker lock for a change that holds an answer too: work for an answer locks the answer first and then points to the chat. */
  strength?: "FOR UPDATE" | "FOR NO KEY UPDATE";
};

/** Holds a chat until the end of the transaction, if the asker may use it. It asks before the wait and after it. */
export const lockChatToUse = async (
  tx: SQL,
  { conversationId, asker }: AiChatAskerInput & { conversationId: string },
  { archived = false, strength = "FOR UPDATE" }: Hold = {},
): Promise<boolean> =>
  (await askUnderLock(
    (lock) => tx<{ id: string }[]>`SELECT chat.id FROM ai.conversations chat WHERE chat.id = ${conversationId}::uuid
      AND ${chatsOfAskerSql(asker, { atLeast: "use", alias: "chat" })} AND (chat.archived_at IS NOT NULL) = ${archived}
      ${lock ? tx.unsafe(strength) : tx``}`,
  )) !== undefined;

/**
 * Changes a chat while it is locked. Somebody who lost the chat before the lock came changes nothing, and `AiChatGone` says
 * so. Use it for a function that only takes the id of the chat, such as those of the queue.
 */
export const changeChatToUse = async <T>(
  input: AiChatAskerInput & { conversationId: string },
  change: (tx: SQL) => Promise<T>,
  hold?: Hold,
): Promise<T> =>
  sql.begin(async (tx) => {
    if (!(await lockChatToUse(tx, input, hold))) throw new AiChatGone();
    return change(tx);
  });
