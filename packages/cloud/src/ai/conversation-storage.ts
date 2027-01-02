import type { SQL } from "bun";
import { AiFileWriteError } from "./file-content-version";
import { AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT } from "./limits";

// The names and the room that the files of a chat share with the files of drafts and of waiting messages. The store of the
// chats needs this too, so nothing here may load it, and `files-store.ts` does.

const numberedAiFilePath = (path: string, number: number): string => {
  if (number === 1) return path;
  const slash = path.lastIndexOf("/");
  const directory = path.slice(0, slash + 1);
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${directory}${name.slice(0, dot)}-${number}${name.slice(dot)}` : `${directory}${name}-${number}`;
};

/**
 * A path for each wanted one that no file of the chat has, and none of the others here: the path itself, or with the next
 * free number. A path that a draft or a waiting message names is taken too, also after its file was deleted: otherwise
 * that message would go out with another file than the one that the person chose. Half a character, where somebody cut a
 * name, becomes the sign that the database stores for it, so that both sides compare the same. The caller locked the chat,
 * as every writer does.
 */
export const freeAiFilePaths = async (tx: SQL, conversationId: string, wanted: readonly string[]): Promise<string[]> => {
  const rows = await tx<{ path: string }[]>`SELECT path FROM ai.files WHERE conversation_id = ${conversationId}
    UNION SELECT waiting.path FROM ai.queued_message_files waiting JOIN ai.queued_messages message ON message.id = waiting.message_id
      WHERE message.conversation_id = ${conversationId}
    UNION SELECT part->>'path' FROM ai.message_drafts draft, jsonb_array_elements(draft.content) part
      WHERE draft.conversation_id = ${conversationId} AND part->>'type' = 'file'`;
  const taken = new Set(rows.map((row) => row.path.normalize("NFC")));
  return wanted.map((name) => {
    const path = name.toWellFormed();
    let number = 1;
    while (taken.has(numberedAiFilePath(path, number).normalize("NFC"))) number++;
    const free = numberedAiFilePath(path, number);
    taken.add(free.normalize("NFC"));
    return free;
  });
};

/** How many bytes are missing for `bytes` more in this chat; nothing is missing at 0 or less. The caller locked the chat. */
export const missingAiConversationStorage = async (
  tx: SQL,
  conversationId: string,
  bytes: number,
  max = AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT,
): Promise<number> => (await aiConversationStoredBytes(tx, conversationId)) + bytes - max;

/** Throws when `bytes` more do not fit into the chat. The caller locked the chat. */
export const assertAiConversationStorage = async (
  tx: SQL,
  conversationId: string,
  bytes: number,
  max = AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT,
): Promise<void> => {
  if ((await missingAiConversationStorage(tx, conversationId, bytes, max)) > 0)
    throw new AiFileWriteError("STORAGE_FULL", `Conversation storage limit of ${Math.floor(max / (1024 * 1024))} MB exceeded.`);
};

/** What everybody who may read the chat sees of its storage. A recording belongs to one person, so it does not show here. */
export const aiConversationFileBytes = async (db: SQL, conversationId: string, excludingPath: string | null = null): Promise<number> => {
  const [row] = await db<{ total: number | string }[]>`
    SELECT COALESCE(SUM(size), 0) AS total FROM ai.files
    WHERE conversation_id = ${conversationId} AND (${excludingPath}::text IS NULL OR path <> ${excludingPath})
  `;
  return Number(row?.total ?? 0);
};

/**
 * What the storage limit of a chat counts: its files, the recordings of everybody, the files of drafts, and those that only a waiting
 * message has. Such a file counts once on its whole way from the draft into the chat. A waiting message also holds copies of
 * files in the chat; one of these counts by itself only once the file in the chat changed or is gone, and then once for all
 * messages. Every file mutation holds the conversation row lock before it asks.
 */
export const aiConversationStoredBytes = async (db: SQL, conversationId: string, excludingPath: string | null = null): Promise<number> => {
  const [row] = await db<{ total: number | string }[]>`
    SELECT (SELECT COALESCE(SUM(octet_length(source_bytes)), 0) FROM ai.dictations WHERE conversation_id = ${conversationId})
      + (SELECT COALESCE(SUM(size), 0) FROM ai.message_draft_files WHERE conversation_id = ${conversationId})
      + (SELECT COALESCE(SUM(size), 0) FROM (
          SELECT DISTINCT waiting.path, waiting.version, waiting.size FROM ai.queued_message_files waiting
          JOIN ai.queued_messages message ON message.id = waiting.message_id
          WHERE message.conversation_id = ${conversationId} AND NOT EXISTS (SELECT 1 FROM ai.files file
            WHERE file.conversation_id = message.conversation_id AND file.path = waiting.path AND file.version = waiting.version
              AND (${excludingPath}::text IS NULL OR file.path <> ${excludingPath}))
        ) alone) AS total
  `;
  return Number(row?.total ?? 0) + (await aiConversationFileBytes(db, conversationId, excludingPath));
};
