import { dates } from "@k2b/stdlib";
import { z } from "zod";
import type { DraftIntent } from "../../contracts";
import type { MailWorkspaceMessage } from "../../service/workspace";

/**
 * The reply box's modes. The three mail modes write the conversation's one reply draft; "note" writes an internal
 * note through the comments API and never touches the draft or the send path.
 */
export type MailReplyMode = Exclude<DraftIntent, "new"> | "note";
export type MailReplyMailMode = Exclude<MailReplyMode, "note">;

export const isMailReplyMailMode = (mode: MailReplyMode | DraftIntent): mode is MailReplyMailMode =>
  mode === "reply" || mode === "reply_all" || mode === "forward";

type Delivery = NonNullable<MailWorkspaceMessage["delivery"]>;

/**
 * What a committed send means for the box. While the reply draft is scheduled, the box shows the time with its two
 * ways back. While it waits in the undo window or is on its way, the draft still occupies the conversation's one reply
 * place: the box looks empty and takes typing, but creates the next draft only once that send has left (`hold`).
 */
export type MailReplyBoxDelivery =
  | { kind: "scheduled"; submissionId: string; draftId: string; scheduledAt: string }
  | { kind: "hold"; submissionId: string; draftId: string; undoUntil: string | null };

export const replyBoxDelivery = (messages: readonly Pick<MailWorkspaceMessage, "delivery">[]): MailReplyBoxDelivery | null => {
  // The newest committed send decides; an older one has long left the box.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const delivery: Delivery | null | undefined = messages[index]!.delivery;
    if (!delivery) continue;
    if (delivery.state === "scheduled" && !delivery.lastErrorCode)
      return { kind: "scheduled", submissionId: delivery.submissionId, draftId: delivery.draftId, scheduledAt: delivery.scheduledAt };
    // A retry is still a committed send: it keeps the place like the undo window does.
    if (delivery.state === "undo_window" || delivery.state === "sending" || delivery.state === "scheduled")
      return { kind: "hold", submissionId: delivery.submissionId, draftId: delivery.draftId, undoUntil: delivery.undoUntil };
  }
  return null;
};

/**
 * The box's local text per conversation, in the signed-in person's Mail storage (cleared when they sign out):
 * `note` is unsaved note text (never in the draft), `pending` what was typed while another send held the reply place
 * or what a closed box had not saved yet, `sent` the text of that box's first save, which the server may have stored,
 * and `meanwhile` the texts that met a draft, to restore into it (a JSON list, newest first).
 */
export type MailReplyBoxPart = "note" | "pending" | "sent" | "meanwhile";
export const mailReplyBoxKey = (mailboxId: string, conversationId: string, part: MailReplyBoxPart): string =>
  `reply-box:${mailboxId}:${conversationId}:${part}`;

/**
 * Replies whose box closed before the server had their draft, by conversation. The box that opens there next waits for
 * that draft; without it, it would start an empty reply beside the text that is still on its way.
 */
const closingReplies = new Map<string, Promise<string | null>>();
const closingReplyKey = (mailboxId: string, conversationId: string) => `${mailboxId}:${conversationId}`;
export const closingReply = (mailboxId: string, conversationId: string) => closingReplies.get(closingReplyKey(mailboxId, conversationId));
export const keepClosingReply = (mailboxId: string, conversationId: string, saved: Promise<string | null>): void => {
  const key = closingReplyKey(mailboxId, conversationId);
  closingReplies.set(key, saved);
  void saved.finally(() => {
    if (closingReplies.get(key) === saved) closingReplies.delete(key);
  });
};

export const readMailReplyNote = (storage: Pick<Storage, "getItem"> | null, key: string): string => {
  try {
    return storage?.getItem(key) ?? "";
  } catch {
    return "";
  }
};

/** Empty text removes the entry; a storage failure only loses the copy, never the text on screen. */
export const writeMailReplyNote = (storage: Pick<Storage, "setItem" | "removeItem"> | null, key: string, text: string): void => {
  try {
    if (text) storage?.setItem(key, text);
    else storage?.removeItem(key);
  } catch {
    /* The text stays in the box. */
  }
};

/** A text kept on this device beside a draft. `sent` is the earlier version of it that the draft may have started with. */
export type KeptReplyText = { text: string; sent: string };
const keptReplyTexts = z.array(
  z.union([
    z.object({ text: z.string().min(1), sent: z.string() }),
    // Stored by earlier releases, which kept only the text.
    z
      .string()
      .min(1)
      .transform((text) => ({ text, sent: "" })),
  ]),
);

/** The stored `meanwhile` copies, newest first. */
export const readMeanwhileCopies = (stored: string): KeptReplyText[] => {
  if (!stored) return [];
  try {
    return keptReplyTexts.safeParse(JSON.parse(stored)).data ?? [];
  } catch {
    return [];
  }
};

/** Where `part` stands in `text` as whole words, or -1: "Tue" is not in "Tuesday". */
const indexOfWords = (text: string, part: string): number => {
  const splitsWord = (at: number) => at > 0 && /^[\p{L}\p{N}]{2}/u.test(text.slice(at - 1, at + 1));
  for (let at = part ? text.indexOf(part) : -1; at >= 0; at = text.indexOf(part, at + 1))
    if (!splitsWord(at) && !splitsWord(at + part.length)) return at;
  return -1;
};

/**
 * The reply with a kept text in it, or the reply itself when it already holds that text. A reply that still holds
 * exactly what was sent gets the newer text in that place, so nothing stands there twice and what others wrote around
 * it stays. Every other reply gets the whole text at its end: how two changed texts belong together is not guessed.
 */
export const withKeptReplyText = (reply: string, kept: KeptReplyText): string => {
  const text = kept.text.trim();
  const sent = kept.sent.trim();
  if (!text || indexOfWords(reply, text) >= 0) return reply;
  const at = indexOfWords(reply, sent);
  if (at >= 0) return reply.slice(0, at) + text + reply.slice(at + sent.length);
  return `${reply}${!reply || reply.endsWith("\n") ? "" : "\n\n"}${text}`;
};

const SEND_LATER_HOUR = "08:00";

/**
 * "Tomorrow morning" and "Monday morning" at 08:00 in the person's time zone. On a Sunday, Monday morning is
 * tomorrow morning; on a Monday it is next week's.
 */
export const mailSendLaterPresets = (now: Date, timeZone: string): { tomorrow: string; monday: string } => {
  const wall = dates.instantToZonedInput(now, timeZone);
  const [year, month, day] = wall.slice(0, 10).split("-").map(Number) as [number, number, number];
  const at = (offsetDays: number) => {
    const date = new Date(Date.UTC(year, month - 1, day + offsetDays));
    const iso = date.toISOString().slice(0, 10);
    return dates.zonedDateTimeToInstant(`${iso}T${SEND_LATER_HOUR}`, timeZone, { disambiguation: "compatible" });
  };
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const untilMonday = ((8 - weekday) % 7 || 7) as number;
  return { tomorrow: at(1), monday: at(untilMonday) };
};
