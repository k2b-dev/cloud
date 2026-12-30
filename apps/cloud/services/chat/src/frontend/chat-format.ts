import { type DateContext, dates } from "@k2b/stdlib";
import type { z } from "zod";
import { chatMessages } from "../messages";
import type { ConversationSchema } from "../service/contracts";

type At = string | Date;
export const messageTime = (at: At, dateConfig: DateContext): string => dates.formatTime(at, dateConfig);
export const sameDay = (a: At, b: At, dateConfig: DateContext): boolean =>
  dates.formatDateKey(a, dateConfig) === dates.formatDateKey(b, dateConfig);
// Compare calendar dates after resolving the reader's zone, so DST days do not count as 23 or 25 hours.
const daysAgo = (at: At, now: Date, dateConfig: DateContext) =>
  (Date.parse(dates.formatDateKey(now, dateConfig)) - Date.parse(dates.formatDateKey(at, dateConfig))) / 86_400_000;
const format = (at: At, dateConfig: DateContext, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(dateConfig.locale ?? "en", { ...options, timeZone: dateConfig.timeZone }).format(new Date(at));
const sameYear = (at: At, now: Date, dateConfig: DateContext) =>
  dates.formatDateKey(at, dateConfig).slice(0, 4) === dates.formatDateKey(now, dateConfig).slice(0, 4);
export const dayLabel = (at: At, now: Date, dateConfig: DateContext): string => {
  const t = chatMessages.resolve(dateConfig.locale ? [dateConfig.locale] : []).t;
  const days = daysAgo(at, now, dateConfig);
  if (days === 0) return t.today;
  if (days === 1) return t.yesterday;
  if (days >= 2 && days <= 6) return format(at, dateConfig, { weekday: "long" });
  return format(at, dateConfig, { day: "numeric", month: "long", ...(sameYear(at, now, dateConfig) ? {} : { year: "numeric" }) });
};
export const listTime = (at: At, now: Date, dateConfig: DateContext): string => {
  const days = daysAgo(at, now, dateConfig);
  if (days === 0) return messageTime(at, dateConfig);
  if (days === 1) return chatMessages.resolve(dateConfig.locale ? [dateConfig.locale] : []).t.yesterday;
  if (days >= 2 && days <= 6) return format(at, dateConfig, { weekday: "short" });
  return format(at, dateConfig, { day: "numeric", month: "short", ...(sameYear(at, now, dateConfig) ? {} : { year: "2-digit" }) });
};
export const lastMessageLine = (conversation: z.infer<typeof ConversationSchema>, viewerId: string, locale: string): string => {
  const t = chatMessages.resolve([locale]).t;
  const message = conversation.lastMessage;
  if (!message) return t.noMessagesYet;
  const line =
    message.author.id === viewerId
      ? t.ownPreview({ text: message.preview })
      : conversation.memberCount <= 2
        ? message.preview
        : t.senderPreview({ name: message.author.name.trim().split(/\s+/u)[0] ?? "", text: message.preview });
  // In a chat with threads, the preview names the thread first: "Problems · Jonas: Done".
  return conversation.threads > 0 && message.thread ? t.threadPreview({ thread: message.thread.name, line }) : line;
};
/** When a muted chat speaks again: "today 18:42", or the short day and date with the time on another day. */
export const untilLabel = (at: At, now: Date, dateConfig: DateContext): string =>
  daysAgo(at, now, dateConfig) === 0
    ? `${chatMessages.resolve(dateConfig.locale ? [dateConfig.locale] : []).t.today.toLocaleLowerCase(dateConfig.locale)} ${messageTime(at, dateConfig)}`
    : format(at, dateConfig, { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });

type Conversation = z.infer<typeof ConversationSchema>;

/** A channel's line under its name: what it is for and how many subscribe. */
export const channelLine = (row: Pick<Conversation, "purpose" | "memberCount">, t: ReturnType<typeof chatMessages.resolve>["t"]) =>
  [row.purpose, t.subscribers({ count: row.memberCount })].filter(Boolean).join(" · ");

/**
 * The row's marks by its notification level: "All messages" shows the unread count, "Mentions only" an "@" count for
 * unread mentions and replies or else a quiet dot, and "Off" a crossed bell with a quiet "@" count. A hidden mark (the
 * open chat being read) leaves only the bell.
 */
export const notificationMarks = (
  row: Pick<Conversation, "notifications" | "mentionsUnread">,
  unread: number | true | undefined,
): { unread?: number | boolean; mention?: boolean; muted?: boolean } => {
  const level = row.notifications?.level ?? "all";
  const mentions = unread === undefined ? 0 : row.mentionsUnread;
  if (level === "none") return { muted: true, ...(mentions > 0 ? { unread: mentions, mention: true } : {}) };
  if (level === "mentions") return mentions > 0 ? { unread: mentions, mention: true } : unread === undefined ? {} : { unread: true };
  return unread === undefined ? {} : { unread };
};

/** Whether a new array holds the same entries in the same order, so what shows them has nothing to measure again. */
export const sameEntries = <T>(before: readonly T[], next: readonly T[]) =>
  before.length === next.length && before.every((entry, index) => entry === next[index]);
