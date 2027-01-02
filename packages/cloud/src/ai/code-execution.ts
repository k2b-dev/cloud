import { aiChatAccessSubject } from "./assistant-models";
import { identityOfAsker } from "./chat-asker";
import { aiConversations } from "./store";
import type { AiChatAsker } from "./types";

/**
 * Trusted run context. Never accept a mandate or background flag from sandbox input.
 *
 * Only the person for whom the turn runs, who still needs `read`: the code works with their rights, also in a chat that
 * several people use. Whoever started the turn was asked for `use`.
 */
export async function authorizeCodeExecution(
  conversationId: string,
  turnId: string,
  asker: AiChatAsker,
  dependencies: {
    store: Pick<typeof aiConversations, "getConversation" | "getTurn" | "getActiveTurn" | "getTurnRunConfig">;
  } = { store: aiConversations },
) {
  const { store } = dependencies;
  const [conversation, turn, config] = await Promise.all([
    store.getConversation({ conversationId, asker }),
    store.getTurn({ conversationId, turnId }),
    store.getTurnRunConfig({ conversationId, turnId }),
  ]);
  const person = config && config.kind !== "compact" ? (config.accessSubject ?? aiChatAccessSubject(config.actor)) : null;
  if (
    !conversation ||
    person?.type !== "user" ||
    person.userId !== identityOfAsker(asker).userId ||
    conversation.archivedAt ||
    !turn ||
    turn.cancelRequestedAt ||
    !["running", "waiting_for_action"].includes(turn.status) ||
    !config ||
    config.kind === "compact" ||
    Object.hasOwn(config, "background") ||
    Object.hasOwn(config, "mandate")
  )
    throw new Error("Code execution is no longer authorized");
  const active = await store.getActiveTurn({ conversationId });
  if (active?.turn.id !== turnId) throw new Error("The code host's conversation turn is no longer active");
  return { conversation, turn, config };
}
