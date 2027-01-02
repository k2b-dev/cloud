import { aiRecordingPath, conversationFileSource } from "@k2b/cloud/ai/solid";
import type { FileSource } from "@k2b/ui";
import type { AssistantChatContextSnapshot } from "../chat-context";

export const formatDictationTimestamp = (timestamp: string, locale: string): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }).format(new Date(timestamp));

/**
 * The chat with the person's recordings among its files, where "Voice recordings" shows them beside those from before, which
 * are files of the chat. Newest first, as the server lists the files. `conversationFileSource()` reads and deletes both.
 */
export const withRecordings = (snapshot: AssistantChatContextSnapshot): AssistantChatContextSnapshot => {
  const recordings = snapshot.recordings ?? [];
  return {
    ...snapshot,
    files: [
      ...snapshot.files,
      ...recordings.map((recording) => ({
        path: aiRecordingPath(recording),
        size: recording.size,
        mediaType: recording.mediaType,
        origin: "user" as const,
        dictationRecordedAt: recording.recordedAt,
        updatedAt: recording.recordedAt,
        version: 1,
      })),
    ].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    fileCount: snapshot.fileCount + recordings.length,
    storage: { ...snapshot.storage, usedBytes: recordings.reduce((sum, { size }) => sum + size, snapshot.storage.usedBytes) },
  };
};

/** Grouped presentation; reads and downloads retain the original file identity. */
export function assistantConversationFileSource(
  conversationId: string,
  locale: () => string,
  voiceInputs: () => string,
): FileSource & { actualPath(path: string): string } {
  const source = conversationFileSource("/api/ai", conversationId);
  const paths = new Map<string, string>();
  const actualPath = (path: string) => paths.get(path) ?? path;
  return {
    ...source,
    actualPath,
    async list() {
      const files = await source.listFiles();
      paths.clear();
      return files.map((file) => {
        const path = `/${file.dictationRecordedAt ? voiceInputs() : "Chat"}${file.path}`;
        paths.set(path, file.path);
        return {
          path,
          mediaType: file.mediaType,
          size: file.size,
          updatedAt: file.updatedAt,
          ...(file.dictationRecordedAt
            ? { displayName: formatDictationTimestamp(file.dictationRecordedAt, locale()), icon: "ti-microphone" }
            : {}),
        };
      });
    },
    read: (path) => source.read(actualPath(path)),
    downloadHref: (path) => source.downloadHref?.(actualPath(path)) ?? null,
    isReadOnly: () => true,
    write: undefined,
    rename: undefined,
    remove: undefined,
    upload: undefined,
  };
}
