import type { ConversationContentSummary } from "../../service/conversation-summary";
import type { mailSummaryMessages } from "./mail-summary-messages";

type MailSummaryText = ReturnType<typeof mailSummaryMessages.resolve>["t"];

export const showsConversationSummary = (state: ConversationContentSummary | null | undefined): state is ConversationContentSummary =>
  !!state?.summary;

export const mailSummarySource = (state: ConversationContentSummary, t: MailSummaryText, now: number): string => {
  const parts: string[] = [];
  if (state.source === "automation") parts.push(t.byAutomation);
  else if (state.source === "person") parts.push(state.author ? t.byPerson({ name: state.author.name }) : t.editedByPerson);
  if (state.generatedAt) {
    const minutes = Math.max(0, Math.floor((now - Date.parse(state.generatedAt)) / 60_000));
    parts.push(minutes < 1 ? t.justNow : minutes < 60 ? t.minutesAgo({ minutes }) : t.hoursAgo({ hours: Math.floor(minutes / 60) }));
  }
  return parts.join(" · ");
};
