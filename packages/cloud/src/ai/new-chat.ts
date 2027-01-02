import type { SQL } from "bun";
import { capabilityRequestHash } from "../capabilities/claims";
import { sql } from "../runtime/clients";
import { ensureDefaultAgent } from "./agents/personal-agents";
import { chatsOfAskerSql, identityOfAsker } from "./chat-asker";
import type { AiChatAsker, AiChatAskerInput, AiConversationPlace } from "./types";

/**
 * Why a chat was not created:
 *
 * - `conflict`: the same request came before with other input or for another agent. `unavailable`: its chat was deleted, and it gets no second one.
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
  /** The identity of one logical creation. The same request of a person never creates a second chat, whatever agent it names. */
  requestId?: string;
  /** The place for which the chat is. A person has one open chat there. */
  place?: AiConversationPlace;
  /** What the request asks for beside its agent. */
  content: object;
};

/** The chat that this request of the person has created before, or null for a new one. */
const chatOfRequest = async (userId: string, requestId: string, hash: string): Promise<string | null> => {
  const [before] = await sql<{ input_hash: string; conversation_id: string | null }[]>`
    SELECT input_hash, conversation_id FROM ai.conversation_creations WHERE owner_user_id = ${userId}::uuid AND request_id = ${requestId}::uuid`;
  if (!before) return null;
  if (before.input_hash !== hash) throw new AiConversationCreationError("conflict");
  if (!before.conversation_id) throw new AiConversationCreationError("unavailable");
  return before.conversation_id;
};

const agentOfNewChat = async (userId: string, agentShortId: string | undefined): Promise<NewChatAgent> => {
  if (agentShortId) {
    const [agent] = await sql<NewChatAgent[]>`SELECT id, CASE WHEN private_chats THEN ${userId}::uuid END AS "privateTo"
      FROM ai.agents WHERE short_id = ${agentShortId}`;
    if (!agent) throw new AiConversationCreationError("no_agent");
    return { ...agent };
  }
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
 * `insert` creates it, asks `requireNewChat()` and adds what belongs to it. `existing` is the chat that this person has there
 * already: their private chat with the agent, or the open one for the place. It is locked before anything else, so the locks
 * stay in their order: first the chat, then the person. `insert` returns `null` when another window of the person created that
 * chat meanwhile.
 */
export const createChat = async (
  request: NewChatRequest,
  insert: (tx: SQL, agent: NewChatAgent, existing: string | null) => Promise<string | null>,
): Promise<string> => {
  const { userId } = identityOfAsker(request.asker);
  if (!userId) throw new AiConversationCreationError("no_person");
  const { requestId, agentShortId, place, content } = request;
  // The agent counts as the request names it, or names none. So it stays one request when the default agent changes.
  const hash = capabilityRequestHash(agentShortId ? { ...content, agentShortId } : content);
  const create = async (tx: SQL, agent: NewChatAgent) => {
    const there = agent.privateTo
      ? sql`private_to = ${agent.privateTo}::uuid AND is_main`
      : place && sql`private_to IS NULL AND place_type = ${place.ref.type} AND place_id = ${place.ref.id} AND archived_at IS NULL`;
    const [existing] = there
      ? await tx<{ id: string }[]>`SELECT id FROM ai.conversations WHERE agent_id = ${agent.id}::uuid AND ${there} FOR NO KEY UPDATE`
      : [];
    if (requestId) {
      // Waits while the same request creates its chat.
      const first = await tx`INSERT INTO ai.conversation_creations (owner_user_id, request_id, input_hash)
        VALUES (${userId}::uuid, ${requestId}::uuid, ${hash}) ON CONFLICT DO NOTHING RETURNING request_id`;
      if (!first.length) throw new StartAgain();
    }
    const id = await insert(tx, agent, existing?.id ?? null);
    if (!id) throw new StartAgain();
    if (requestId)
      await tx`UPDATE ai.conversation_creations SET conversation_id = ${id}::uuid
        WHERE owner_user_id = ${userId}::uuid AND request_id = ${requestId}::uuid`;
    return id;
  };
  for (let attempt = 1; ; attempt++) {
    // Before the agent, which can be gone by now.
    const known = requestId ? await chatOfRequest(userId, requestId, hash) : null;
    if (known) return known;
    const agent = await agentOfNewChat(userId, agentShortId);
    try {
      return await sql.begin((tx) => create(tx, agent));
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
