import type { ConversationContentSummary } from "../../service/conversation-summary";
import type { mailSummaryMessages } from "./mail-summary-messages";

type MailSummaryText = ReturnType<typeof mailSummaryMessages.resolve>["t"];

/** A summary shows while it has a text or is doing something (writing, failed, limited). */
export const showsConversationSummary = (state: ConversationContentSummary | null | undefined): state is ConversationContentSummary =>
  !!state && (!!state.summary || state.status !== "idle");

/** What a conversation's summary shows: its text, or what it is doing instead of it. v1's card and v2's reader read it here. */
export type MailSummaryView = "writing" | "failed" | "limited" | "text";

export const mailSummaryView = (state: ConversationContentSummary, generating: boolean): MailSummaryView => {
  if (generating || state.status === "writing" || state.status === "pending") return "writing";
  if (state.status === "failed" && !state.summary) return "failed";
  if (state.status === "limited" && !state.summary) return "limited";
  return "text";
};

/** Plum only for what the AI wrote, and for AI work in progress. */
export const mailSummaryIsAi = (state: ConversationContentSummary): boolean => (state.summary ? state.ai : true);

export const mailSummaryFailureText = (state: ConversationContentSummary, t: MailSummaryText): string => {
  switch (state.failure?.code) {
    case "timeout":
      return t.failed_timeout;
    case "provider_unavailable":
      return t.failed_provider_unavailable;
    case "input_too_large":
      return t.failed_input_too_large;
    case "allowance_exhausted":
      return t.failed_allowance_exhausted;
    default:
      return t.failed_internal;
  }
};

export const mailSummaryLimitText = (state: ConversationContentSummary, t: MailSummaryText): string => {
  const limit = state.limit;
  return limit?.scope === "rule" && limit.workflow
    ? t.limitRule({ limit: limit.limit, name: limit.workflow.name })
    : t.limitMailbox({ limit: limit?.limit ?? 0 });
};

const formatTime = (iso: string, locale: string) => new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });

/** Who failed and how often, as "Regel X · 3 Versuche, zuletzt 09:12". */
export const mailSummaryFailureMeta = (state: ConversationContentSummary, t: MailSummaryText, locale: string): string =>
  [
    state.failure?.workflow ? t.byRule({ name: state.failure.workflow.name }) : null,
    state.failure ? t.attempts({ count: state.failure.attempts, time: formatTime(state.failure.lastAttemptAt, locale) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

/** Where the text comes from and when: "aus 4 Nachrichten · per Regel X · vor 5 Min.". */
export const mailSummarySource = (state: ConversationContentSummary, t: MailSummaryText, now: number): string => {
  const parts: string[] = [];
  if (state.ai && state.coveredMessageCount !== null)
    parts.push(state.truncated ? t.fromNewest({ count: state.coveredMessageCount }) : t.fromMessages({ count: state.coveredMessageCount }));
  if (state.source === "workflow" && state.author) parts.push(t.byRule({ name: state.author.name }));
  else if (state.source === "manual_ai" && state.author) parts.push(t.onRequestOf({ name: state.author.name }));
  else if (state.source === "automation") parts.push(t.byAutomation);
  else if (state.source === "person") parts.push(state.author ? t.byPerson({ name: state.author.name }) : t.editedByPerson);
  if (state.generatedAt) {
    const minutes = Math.max(0, Math.floor((now - Date.parse(state.generatedAt)) / 60_000));
    parts.push(minutes < 1 ? t.justNow : minutes < 60 ? t.minutesAgo({ minutes }) : t.hoursAgo({ hours: Math.floor(minutes / 60) }));
  }
  return parts.join(" · ");
};
