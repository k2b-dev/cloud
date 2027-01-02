import { confirm } from "@k2b/ui/v2";
import { type AiMessageTimelineItem, buildAiMessageTimeline } from "../timeline";
import type { AiStoredMessage } from "../types";
import { aiMessageDialogMessages } from "./message-dialog-messages";
import { aiChatMessages } from "./messages";

type RetryWindow = {
  /** The messages the window shows now. */
  messages: () => readonly AiStoredMessage[];
  /** The turn that runs or waits, which the window shows below its messages. */
  activeTurn: () => { turnId: string } | null;
};

/** A message of the person or of Gustav; a marker of guidance sent to a turn has no entries and draws none. */
const isMessage = (item: AiMessageTimelineItem) => item.type === "user" || (item.type === "assistant" && item.entries.length > 0);

/**
 * How many messages a retry of `entry` deletes beyond the ones it makes anew: the messages of the person and of Gustav
 * that the window shows after the answer to `entry`. The message and its answer are replaced. An answer counts once,
 * whatever its steps; quiet lines, such as an alarm's, are no message; a queued message stays.
 */
export const laterMessages = (window: RetryWindow, entry: Pick<AiStoredMessage, "id">): number => {
  const items = buildAiMessageTimeline([...window.messages()]);
  const from = items.findIndex((item) => item.type === "user" && item.entry.id === entry.id);
  const own = items[from];
  if (own?.type !== "user") return 0;
  const after = items.slice(from + 1);
  // The answer to the message, as the chat offers to answer it again: what Gustav writes next, unless that is a
  // delivered routine result or answers an automatic review instead.
  const next = after.find((item) => isMessage(item) || item.type === "code-review-start");
  const answer = next?.type === "assistant" && !next.entries[0]?.meta?.scheduledTask ? next : undefined;
  const later = after.filter((item) => item !== answer && isMessage(item));
  // A turn that has written nothing down yet already shows its answer, unless it is the one made anew.
  const turnId = window.activeTurn()?.turnId;
  const unstored = turnId && turnId !== own.entry.loopId && !later.some((item) => item.type === "assistant" && item.loopId === turnId);
  return later.length + (unstored ? 1 : 0);
};

/**
 * Asks before a retry of `entry` deletes later messages, and again when the chat grew while the question was open.
 * Resolves `true` when the retry may go on. `onAsk` runs once, before the first question. After Cancel the focus goes
 * back to `pressed`, the control the person used.
 */
export const askToRetry = async (
  window: RetryWindow,
  entry: Pick<AiStoredMessage, "id">,
  locale: string,
  pressed: Element | null,
  onAsk?: () => void | Promise<void>,
): Promise<boolean> => {
  const d = aiMessageDialogMessages(locale);
  let agreed = 0;
  for (let count = laterMessages(window, entry); count > agreed; count = laterMessages(window, entry)) {
    if (!agreed) await onAsk?.();
    const yes = await confirm({
      title: d.retryDeletesTitle({ count }),
      description: d.retryDeletesText({ count }),
      confirm: d.retryDeletes,
      cancel: aiChatMessages(locale).cancel,
      danger: true,
    });
    if (!yes) {
      // A button that showed itself busy while the question stood can take the focus back only now.
      requestAnimationFrame(() => {
        if (pressed instanceof HTMLElement && pressed !== document.body && pressed.isConnected) pressed.focus();
      });
      return false;
    }
    agreed = count;
  }
  return true;
};
