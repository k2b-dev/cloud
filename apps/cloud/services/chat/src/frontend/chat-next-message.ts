import type { ChatAttachment, ChatMention } from "@k2b/ui";
import { createSignal } from "solid-js";
import type { AttachmentView } from "../service/contracts";

/** A file picked for the next message; its chip shows how far it is. */
export type Upload = { upload: true; state: "pending" | "done" | "failed"; view?: AttachmentView };
export const uploadOf = (attachment: ChatAttachment) =>
  attachment.data && typeof attachment.data === "object" && "upload" in attachment.data ? (attachment.data as Upload) : null;

/** What a person has under way in one chat or thread beside the text of the draft, and where they were in it. */
export const createNextMessage = (key: string) => {
  // Elements and files picked for the message; an upload that ends later finds its own list here, whatever shows then.
  const [shared, setShared] = createSignal<readonly ChatAttachment[]>([]);
  // Counts for "Jump to latest" what arrived while the reader was further up; `newest` is the last message it knows.
  const [arrived, setArrived] = createSignal(0);
  return {
    key,
    shared,
    setShared,
    uploads: new Map<string, { file: File; abort: AbortController; preview?: string }>(),
    /** Uploads a failed file again; the conversation on screen sets it. */
    retry: (_id: string) => {},
    mentions: [] as readonly ChatMention[],
    arrived,
    setArrived,
    newest: undefined as string | undefined,
    /** The linked message that was highlighted, so coming back does not do it again. */
    focused: null as string | null,
    /** Where the reader stood when a held chat took the screen; they are back there if they return before its answer. */
    place: undefined as "end" | { key: string; offset: number } | undefined,
  };
};
export type NextMessage = ReturnType<typeof createNextMessage>;

export const forgetUpload = (message: NextMessage, id: string) => {
  const entry = message.uploads.get(id);
  if (!entry) return;
  entry.abort.abort();
  if (entry.preview) URL.revokeObjectURL(entry.preview);
  message.uploads.delete(id);
};
/** Lets go of the files; with `discard`, the server deletes those it has already, so they stop counting as unsent. */
export const releaseFiles = (message: NextMessage, discard?: (attachmentId: string) => void) => {
  for (const attachment of message.shared()) {
    const view = message.uploads.has(attachment.id) ? uploadOf(attachment)?.view : undefined;
    if (view) discard?.(view.id);
  }
  for (const id of [...message.uploads.keys()]) forgetUpload(message, id);
};

/**
 * The next messages of chats that do not show now, but whose reader did not leave them either: the live chat behind a
 * held one, and held ones that were refused. Everything else goes with its chat.
 */
export const createKeptMessages = (options: {
  behind(): string | null;
  refused(): string | null;
  discard(message: NextMessage, attachmentId: string): void;
}) => {
  let behind: NextMessage | undefined;
  const refused = new Map<string, NextMessage>();
  return {
    take(key: string) {
      const message = behind?.key === key ? behind : refused.get(key);
      if (message === behind) behind = undefined;
      refused.delete(key);
      return message;
    },
    /** Says for whom the message stays; undefined if it goes. */
    keep(message: NextMessage): "behind" | "refused" | undefined {
      if (message.key === options.behind()) {
        behind = message;
        return "behind";
      }
      if (message.key !== options.refused()) return undefined;
      refused.set(message.key, message);
      return "refused";
    },
    /** Another chat was answered, or the chat closed: the one behind is left. `shown` is the chat that is open now. */
    left(shown: string | undefined) {
      const message = behind;
      behind = undefined;
      if (message)
        releaseFiles(message, message.key.startsWith(`${shown}:`) ? (attachment) => options.discard(message, attachment) : undefined);
    },
    dispose() {
      for (const message of [...refused.values(), ...(behind ? [behind] : [])]) releaseFiles(message);
      refused.clear();
      behind = undefined;
    },
  };
};
export type KeptMessages = ReturnType<typeof createKeptMessages>;
