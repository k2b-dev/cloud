import type { MailboxPageData } from "../service/workspace";

/** Only the visible reader. A row selected for a bulk action or a pending URL is not a message. */
export function mailPageContext(
  data: Pick<
    MailboxPageData,
    "mailbox" | "selectedConversationId" | "selectedMessageId" | "draftsMode" | "scheduledMode" | "detailMessages"
  >,
) {
  const scope = { type: "mail.mailbox", id: data.mailbox.id };
  const open = [];
  if (!data.draftsMode && !data.scheduledMode && data.detailMessages.length) {
    const message = data.selectedMessageId;
    if (message && data.detailMessages.some((item) => item.id === message)) open.push({ type: "mail.message", id: message });
    if (data.selectedConversationId) open.push({ type: "mail.conversation", id: data.selectedConversationId });
  }
  return { scope, open };
}
