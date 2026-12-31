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
  // People mentioned in the draft; their identity travels as "type:id" in the composer's mention.
  const [mentions, setMentions] = createSignal<readonly ChatMention[]>([]);
  return {
    key,
    shared,
    setShared,
    uploads: new Map<string, { file: File; abort: AbortController; preview?: string }>(),
    /** Uploads a failed file again; the conversation on screen sets it. */
    retry: (_id: string) => {},
    mentions,
    setMentions,
    /** How often it is being handed over right now; if that fails, its files are needed again. */
    sending: 0,
    /** It could not be sent, so it stays together until the person sends it or empties the field, wherever they go. */
    failed: false,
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
 * held one, held ones that were refused, and one that is still being sent or could not be sent. Everything else goes
 * with its chat, and nothing waits longer than the session.
 */
export const createKeptMessages = (options: {
  behind(): string | null;
  refused(): string | null;
  /** The session is over: whoever comes back next is maybe somebody else. */
  over(): boolean;
  discard(message: NextMessage, attachmentId: string): void;
}) => {
  let behind: NextMessage | undefined;
  const waiting = new Map<string, NextMessage>();
  const unsent = (message: NextMessage) => message.sending > 0 || message.failed;
  /** Its chat opens anew then, so where the reader stood and what they had seen does not count any more. */
  const wait = (message: NextMessage) => {
    message.place = undefined;
    message.newest = undefined;
    message.focused = null;
    message.setArrived(0);
    waiting.set(message.key, message);
  };
  const end = () => {
    for (const message of waiting.values()) releaseFiles(message);
    waiting.clear();
  };
  return {
    take(key: string) {
      const message = behind?.key === key ? behind : waiting.get(key);
      if (message === behind) behind = undefined;
      waiting.delete(key);
      return message;
    },
    /** Says for whom the message stays; undefined if it goes. */
    keep(message: NextMessage): "behind" | "waiting" | undefined {
      if (message.key === options.behind()) {
        behind = message;
        return "behind";
      }
      if (options.over() || (message.key !== options.refused() && !unsent(message))) return undefined;
      wait(message);
      return "waiting";
    },
    /** Its reader is elsewhere, and it stays for them. */
    has: (message: NextMessage) => behind === message || waiting.get(message.key) === message,
    /** Another chat was answered, or the chat closed: the one behind is left. `shown` is the chat that is open now. */
    left(shown: string | undefined) {
      const message = behind;
      behind = undefined;
      if (!message) return;
      if (unsent(message) && !options.over()) return wait(message);
      releaseFiles(message, message.key.startsWith(`${shown}:`) ? (attachment) => options.discard(message, attachment) : undefined);
    },
    /** The session is over. The chat behind a held one goes back on the screen, so its message is not among these. */
    end,
    dispose() {
      end();
      if (behind) releaseFiles(behind);
      behind = undefined;
    },
  };
};
export type KeptMessages = ReturnType<typeof createKeptMessages>;
