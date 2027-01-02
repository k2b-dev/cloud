import { spyOn } from "bun:test";
import { type AiChatAsker, type AiConversation, aiConversations } from "@k2b/cloud/ai";

type Question = { asker?: AiChatAsker; conversationId?: string; shortId?: string };

/**
 * Answers every question for a chat with what `find` gives the person whose request asks, for tests without rows of chats.
 * Who may do what there is not decided here: `chat-askers.integration.test.ts` asks the real rule.
 */
export const answerForChats = (find: (personId: string, chat: string) => AiConversation | null) => {
  const answer = async ({ asker, conversationId, shortId }: Question) => {
    const person = asker && "accessSubject" in asker && asker.accessSubject.type === "user" ? asker.accessSubject.userId : null;
    return person ? find(person, conversationId ?? shortId ?? "") : null;
  };
  const spies = [
    spyOn(aiConversations, "getConversation").mockImplementation(answer),
    spyOn(aiConversations, "getConversationByShortId").mockImplementation(answer),
    spyOn(aiConversations, "getConversationToUse").mockImplementation(async (input) => {
      const conversation = await answer(input);
      return conversation ? { ok: true, conversation } : { ok: false, reason: "not_found" };
    }),
  ];
  return {
    mockRestore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
};
