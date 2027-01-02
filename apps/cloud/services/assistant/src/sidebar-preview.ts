import { aiConversations, isAiWorkingFilePath, listAiConversationFiles, listAssistantAiModels } from "@k2b/cloud/ai";
import type { RequestAuthority } from "@k2b/cloud/server";
import { chatToRead } from "./asked-chat";

/** Bounded, permission-aware details fetched only when a sidebar preview opens. */
export async function loadAssistantSidebarPreview(asker: RequestAuthority, chatId: string) {
  if (asker.accessSubject.type !== "user") throw new Error("A user-backed identity is required.");
  const userId = asker.accessSubject.userId;
  const conversation = await chatToRead(chatId, asker);
  if (!conversation) return null;
  const [sources, files, turn, models] = await Promise.all([
    aiConversations.listConversationSources({ conversationId: conversation.id, limit: 20 }),
    listAiConversationFiles(conversation.id),
    aiConversations.getLatestTurn({ conversationId: conversation.id }),
    listAssistantAiModels({ type: "user", userId }),
  ]);
  return {
    model: turn ? (models.find((model) => model.id === turn.modelId)?.label ?? turn.modelId) : null,
    // Working files below /temp/ come last, so the preview names what the user brought and received.
    files: [...files.filter((file) => !isAiWorkingFilePath(file.path)), ...files.filter((file) => isAiWorkingFilePath(file.path))].map(
      (file) => ({
        path: file.path,
      }),
    ),
    hasMoreSources: Boolean(sources.nextCursor),
  };
}
export type AssistantSidebarPreview = NonNullable<Awaited<ReturnType<typeof loadAssistantSidebarPreview>>>;
