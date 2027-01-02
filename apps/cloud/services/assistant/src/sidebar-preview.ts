import { sql } from "@k2b/cloud";
import { AI_WORKING_FILES_FOLDER, aiConversations, listAssistantAiModels } from "@k2b/cloud/ai";
import type { RequestAuthority } from "@k2b/cloud/server";
import { chatToRead } from "./asked-chat";

/** How many files the details of a chat name. For the others they only say how many there are. */
const FILES_SHOWN = 5;

/** Bounded, permission-aware details fetched only when a sidebar preview opens. */
export async function loadAssistantSidebarPreview(asker: RequestAuthority, chatId: string) {
  if (asker.accessSubject.type !== "user") throw new Error("A user-backed identity is required.");
  const userId = asker.accessSubject.userId;
  const conversation = await chatToRead(chatId, asker);
  if (!conversation) return null;
  const [sources, files, turn, models] = await Promise.all([
    aiConversations.listConversationSources({ conversationId: conversation.id, limit: 20 }),
    // Working files come last, so the preview names what the person brought and received.
    sql<{ path: string; total: number }[]>`SELECT path, (count(*) OVER ())::int AS total FROM ai.files
      WHERE conversation_id = ${conversation.id}::uuid
      ORDER BY starts_with(path, ${AI_WORKING_FILES_FOLDER}), updated_at DESC, path LIMIT ${FILES_SHOWN}`,
    aiConversations.getLatestTurn({ conversationId: conversation.id }),
    listAssistantAiModels({ type: "user", userId }),
  ]);
  return {
    model: turn ? (models.find((model) => model.id === turn.modelId)?.label ?? turn.modelId) : null,
    files: files.map(({ path }) => ({ path })),
    fileCount: files[0]?.total ?? 0,
    hasMoreSources: Boolean(sources.nextCursor),
  };
}
export type AssistantSidebarPreview = NonNullable<Awaited<ReturnType<typeof loadAssistantSidebarPreview>>>;
