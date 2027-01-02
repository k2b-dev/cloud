import type { SQL } from "bun";
import { sql } from "../runtime/clients";
import { ensureDefaultAgent } from "./agents/personal-agents";
import { chatsOfAskerSql, identityOfAsker } from "./chat-asker";
import type { AiChatAsker, AiChatAskerInput } from "./types";

/**
 * Why a chat was not created:
 *
 * - `conflict`: the same request came before with other input. `unavailable`: its chat was deleted, and it gets no second one.
 * - `no_person`: a service account asks for itself. Chats belong to agents, and only people talk to them.
 * - `no_agent`: the agent does not exist for the asker. `only_in_person`: a program asks for the private chat of its person.
 * - `no_threads`: an agent with private chats has one chat for each person, and no copy of it.
 */
export type AiConversationCreationRefusal = "conflict" | "unavailable" | "no_person" | "no_agent" | "only_in_person" | "no_threads";

const MESSAGES: Record<AiConversationCreationRefusal, string> = {
  conflict: "This creation request was already used with different input.",
  unavailable: "The conversation from this request is no longer available.",
  no_person: "A service account has no chats of its own.",
  no_agent: "The agent was not found.",
  only_in_person: "Only the person themselves can begin their private chat.",
  no_threads: "A private chat cannot be copied.",
};

export class AiConversationCreationError extends Error {
  constructor(readonly reason: AiConversationCreationRefusal) {
    super(MESSAGES[reason]);
  }
}

/** `privateTo` is the person when the agent has private chats. */
export type NewChatAgent = { id: string; privateTo: string | null };

type NewChatRequest = AiChatAskerInput & {
  /** The public ID of an agent. Without it, the chat belongs to the default agent of the person for whom the request runs. */
  agentShortId?: string;
  /** The identity of one logical creation. The same request never creates a second chat. */
  requestId?: string;
  /** What the request asks for. A repeated request with other input is refused. */
  hash: string;
};

const agentOfNewChat = async (userId: string, { agentShortId, requestId }: NewChatRequest): Promise<NewChatAgent> => {
  // A request that comes again finds its chat, also when its person has another default agent by now.
  const known = agentShortId
    ? sql`agent.short_id = ${agentShortId}`
    : sql`agent.id IN (SELECT agent_id FROM ai.conversation_creations
        WHERE owner_user_id = ${userId}::uuid AND request_id = ${requestId ?? null}::uuid)`;
  const [agent] = await sql<NewChatAgent[]>`SELECT agent.id, CASE WHEN agent.private_chats THEN ${userId}::uuid END AS "privateTo"
    FROM ai.agents agent WHERE ${known}`;
  if (agent) return { ...agent };
  if (agentShortId) throw new AiConversationCreationError("no_agent");
  // The page may not have given this person an agent yet, such as when somebody only writes with `cld`.
  const created = await ensureDefaultAgent({ userId });
  if (!created.ok) throw new Error(created.error.message);
  return { id: created.data.id, privateTo: null };
};

/** Bun names the SQLSTATE `errno`. */
const isForeignKeyViolation = (error: unknown) => (error as { errno?: unknown } | null)?.errno === "23503";

/** Somebody else was faster, so this attempt begins again and finds what they created. */
class StartAgain extends Error {}
const ATTEMPTS = 3;

/**
 * Creates the chat of a request in one transaction, or finds the one that the same request has created before. Returns its ID.
 *
 * `insert` creates it, asks `requireNewChat()` and adds what belongs to it. `existing` is the private chat that this person
 * has with the agent already. It is locked before anything else, so the locks stay in their order: first the chat, then the
 * person. `insert` returns `null` when another window of the person created that chat meanwhile.
 */
export const createChat = async (
  request: NewChatRequest,
  insert: (tx: SQL, agent: NewChatAgent, existing: string | null) => Promise<string | null>,
): Promise<string> => {
  const { userId } = identityOfAsker(request.asker);
  if (!userId) throw new AiConversationCreationError("no_person");
  const agent = await agentOfNewChat(userId, request);
  const { requestId = null, hash } = request;
  const create = async (tx: SQL) => {
    const [existing] = agent.privateTo
      ? await tx<{ id: string }[]>`SELECT id FROM ai.conversations
          WHERE agent_id = ${agent.id}::uuid AND private_to = ${agent.privateTo}::uuid AND is_main FOR SHARE`
      : [];
    const thisRequest = sql`owner_user_id = ${userId}::uuid AND request_id = ${requestId}::uuid AND agent_id = ${agent.id}::uuid`;
    if (requestId) {
      const first = await tx`INSERT INTO ai.conversation_creations (owner_user_id, request_id, agent_id, input_hash)
        VALUES (${userId}::uuid, ${requestId}::uuid, ${agent.id}::uuid, ${hash}) ON CONFLICT DO NOTHING RETURNING request_id`;
      if (!first.length) {
        const [before] = await tx<{ input_hash: string; conversation_id: string | null }[]>`
          SELECT input_hash, conversation_id FROM ai.conversation_creations WHERE ${thisRequest}`;
        if (before?.input_hash !== hash) throw new AiConversationCreationError("conflict");
        if (!before.conversation_id) throw new AiConversationCreationError("unavailable");
        return before.conversation_id;
      }
    }
    const id = await insert(tx, agent, existing?.id ?? null);
    if (!id) throw new StartAgain();
    if (requestId) await tx`UPDATE ai.conversation_creations SET conversation_id = ${id}::uuid WHERE ${thisRequest}`;
    return id;
  };
  for (let attempt = 1; ; attempt++) {
    try {
      return await sql.begin(create);
    } catch (error) {
      // The agent or its person was deleted at this moment.
      if (isForeignKeyViolation(error)) throw new AiConversationCreationError("no_agent");
      if (!(error instanceof StartAgain) || attempt === ATTEMPTS) throw error;
    }
  }
};

/** Whether the asker may write in the chat that they have just created, in the words of the one rule. */
export const requireNewChat = async (tx: SQL, { asker }: { asker: AiChatAsker }, chatId: string): Promise<void> => {
  const may = (atLeast: "read" | "use") => chatsOfAskerSql(asker, { atLeast, alias: "chat" });
  const [chat] = await tx<{ use: boolean; read: boolean }[]>`SELECT ${may("use")} AS use, ${may("read")} AS read
    FROM ai.conversations chat WHERE chat.id = ${chatId}::uuid`;
  if (!chat?.use) throw new AiConversationCreationError(chat?.read ? "only_in_person" : "no_agent");
};
