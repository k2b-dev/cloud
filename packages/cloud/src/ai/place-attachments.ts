import type { Message } from "@k2b/nessi";
import { canonicalizeAiAttachmentMarkers } from "./attachments";
import type { AiFileStat } from "./files-store";
import { AI_FILE_MANIFEST_MAX_ITEMS } from "./limits";
import type { AiChatTurnRunConfig, AiConversationFileSnapshot, AiConversationFileSnapshotEntry } from "./types";

/** Every attachment that `refs` knows by its path gets the path and the details from there. */
export const nameAttachments = <T extends Message>(message: T, refs: ReadonlyMap<string, AiConversationFileSnapshotEntry>): T => {
  if (message.role !== "user") return message;
  return {
    ...message,
    content: message.content.map((part) => {
      if (typeof part === "string") return canonicalizeAiAttachmentMarkers(part, refs);
      if (part.type === "text") return { ...part, text: canonicalizeAiAttachmentMarkers(part.text, refs) };
      return part;
    }),
  };
};

/**
 * The message as it starts, once its files are in the chat: `placed` says for each path that the message named until then
 * which file it is now. The words for the model, the message of the person and the list of files all name the final path.
 */
export const placeAiAttachments = <
  T extends { userMessage: Message; runConfig: { input: AiChatTurnRunConfig["input"]; files?: AiConversationFileSnapshot } },
>(
  turn: T,
  placed: ReadonlyMap<string, AiFileStat>,
): T => {
  const { input, files } = turn.runConfig;
  const named = nameAttachments({ role: "user", content: typeof input === "string" ? [input] : input }, placed);
  const added = [...placed.values()];
  return {
    ...turn,
    userMessage: nameAttachments(turn.userMessage, placed),
    runConfig: {
      ...turn.runConfig,
      input: named.content,
      files: {
        attached: (files?.attached ?? []).map((file) => placed.get(file.path) ?? file),
        available: [...added, ...(files?.available ?? [])].slice(0, AI_FILE_MANIFEST_MAX_ITEMS),
        total: (files?.total ?? 0) + added.length,
      },
    },
  };
};
