import { importOnDemand } from "@k2b/cloud/browser/reload";
import type { DateContext } from "@k2b/stdlib";
import { copyToClipboard } from "@k2b/stdlib/browser";
import { toast } from "@k2b/ui";
import { apiClient } from "../../../api/client";
import type { MailCopyTextLabels, MailCopyTextMessage } from "./mail-copy-text";
import type { MailV2Text } from "./mail-v2-messages";

const labelsOf = (text: MailV2Text): MailCopyTextLabels => ({
  from: text.copyFrom,
  to: text.copyTo,
  cc: text.copyCc,
  date: text.copyDate,
  subject: text.copySubject,
  linkRemoved: text.copyLinkRemoved,
});

const dateFormat = (config: DateContext) => {
  const format = new Intl.DateTimeFormat(config.locale, { dateStyle: "full", timeStyle: "short", timeZone: config.timeZone });
  return (value: string) => format.format(new Date(value));
};

/**
 * Writes text that is still being made. WebKit allows a clipboard write only while the click is handled, so the write
 * starts in the click with the pending text; stdlib's `copyToClipboard` covers browsers without `ClipboardItem`.
 */
const write = (text: Promise<string>): Promise<void> =>
  typeof ClipboardItem === "function" && typeof navigator.clipboard?.write === "function"
    ? navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((value) => new Blob([value], { type: "text/plain" })) })])
    : text.then(copyToClipboard);

/** "Als Text kopieren": the messages as plain text on the clipboard, "Kopiert" when done, a visible error when not. */
export const copyMailAsText = (input: {
  messages: () => Promise<readonly MailCopyTextMessage[]>;
  text: MailV2Text;
  dateConfig: DateContext;
}): void => {
  const made = Promise.all([importOnDemand(() => import("./mail-copy-text")), input.messages()]).then(([module, messages]) => {
    if (!module) throw new Error("Copy code unavailable");
    return module.mailConversationCopyText(messages, labelsOf(input.text), dateFormat(input.dateConfig));
  });
  void write(made).then(
    () => void toast.success(input.text.copied),
    () => void toast.error(input.text.copyTextFailed, { title: input.text.notCopied }),
  );
};

/** A conversation's messages as the reader loads them (the same bounded, read-only detail), for a row's copy. */
export const loadConversationMessages = async (mailboxId: string, conversationId: string): Promise<readonly MailCopyTextMessage[]> => {
  const response = await apiClient.mailboxes[":mailboxId"]["workspace-detail"][":conversationId"].$get({
    param: { mailboxId, conversationId },
    query: {},
  });
  if (!response.ok) throw new Error(`Conversation ${response.status}`);
  return (await response.json()).detailMessages;
};
