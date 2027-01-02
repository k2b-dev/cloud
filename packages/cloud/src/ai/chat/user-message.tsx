import { dates } from "@k2b/stdlib";
import { type ChatAction, type ChatAttachment, MessageQuote, useLocale } from "@k2b/ui";
import { For, type JSX, Show } from "solid-js";
import { importOnDemand } from "../../browser/reload";
import { describeCodeSchedule } from "../../code/schedule";
import type { AiTurnBlock } from "../protocol";
import type { AiQuoteSource } from "../quote-markers";
import type { AiStoredMessage } from "../types";
import type { AiWakeup } from "../wakeup-contracts";
import type { AiChatActions, AiConfirmRetry, AiRetryDraft, AiRetrySend } from "./message-actions";
import {
  copyTextFromMessage,
  resourcesFromMessage,
  textAttachmentSummariesFromMessage,
  userVisibleTextFromMessage,
  vfsAttachmentsFromMessage,
} from "./message-utils";
import { aiChatMessages } from "./messages";

export const aiUserMessageText = (entry: AiStoredMessage): string => userVisibleTextFromMessage(entry.message, entry.meta?.quotes);

/**
 * The passages a user message quotes, above its text: each as the marked passage the composer showed, with whose words
 * it are. Nothing when the message quotes nothing.
 */
export function AiUserMessageQuotes(props: { entry: AiStoredMessage }): JSX.Element {
  const locale = useLocale();
  const t = () => aiChatMessages(locale());
  const author = (from: AiQuoteSource) =>
    from === "assistant" ? "Gustav" : from === "user" ? t().quotedFromYou : t().quotedFromAutomation;
  // The checked quotes of the message are the only source; its text never names one.
  const quotes = () => props.entry.meta?.quotes ?? [];
  return (
    <Show when={quotes().length}>
      <div class="k2b-message-quotes">
        <For each={quotes()}>{(quote) => <MessageQuote quote={{ author: author(quote.from), text: quote.text }} />}</For>
      </div>
    </Show>
  );
}

/**
 * Who wrote a message the person did not type: an automation, alarm or another chat. The server sets the origin from the
 * writer and links it only for a viewer who may open the source. The person's own messages carry none.
 */
/** An alarm message delivered this much later than planned names its planned time as delayed. */
const WAKEUP_DELAYED_MS = 10 * 60_000;

export const aiUserMessageSource = (
  entry: AiStoredMessage,
  locale: string,
  timeZone?: string,
  /** The alarm as the chat knows it: a repeating one names its rhythm instead of the time. */
  wakeup?: Pick<AiWakeup, "cron" | "rhythm">,
): JSX.Element | undefined => {
  // A turn Code started before writers carried their origin names its Code from the turn's own record, without a link.
  const code = entry.meta?.codeOrigin;
  const origin =
    entry.meta?.origin ?? (code ? { kind: "automation" as const, id: code.codeId, name: code.title, href: undefined } : undefined);
  if (!origin || origin.kind === "person") return undefined;
  if (origin.kind === "wakeup") {
    // The alarm names its own planned time, not when the message was written.
    const time = dates.formatTime(origin.scheduledAt, { locale, timeZone: timeZone ?? "UTC" });
    const delayed = Date.parse(entry.createdAt) - Date.parse(origin.scheduledAt) >= WAKEUP_DELAYED_MS;
    // In the reader's language; the rhythm a fact stored is in the language of the turn that set the alarm.
    const rhythm = (cron: string) => {
      const described = describeCodeSchedule(cron, locale);
      return described === cron ? (wakeup?.rhythm ?? described) : described;
    };
    return (
      <>
        <i class={`ai-message-source__icon ti ${wakeup?.cron ? "ti-repeat" : "ti-alarm"}`} data-kind="wakeup" aria-hidden="true" />
        <span>
          {origin.name} · {delayed ? aiChatMessages(locale).wakeupDelayed({ time }) : wakeup?.cron ? rhythm(wakeup.cron) : time}
        </span>
      </>
    );
  }
  const t = aiChatMessages(locale);
  // An automation Cloud could not name for this viewer says only that it is one, never "Automation" as a name.
  const label =
    origin.kind === "automation"
      ? origin.named === false
        ? t.messageFromUnnamedAutomation
        : t.messageFromAutomation({ name: origin.name })
      : t.messageFromChat({ name: origin.name });
  const content = (
    <>
      <i
        class={`ai-message-source__icon ${origin.kind === "automation" ? "ti ti-feat-code" : "ti ti-sparkles"}`}
        data-kind={origin.kind}
        aria-hidden="true"
      />
      <span>{label}</span>
    </>
  );
  // When it was written, quietly after the source, in the request's time zone: server and browser show the same time.
  const time = timeZone ? dates.formatTime(entry.createdAt, { locale, timeZone }) : null;
  return (
    <>
      {origin.href ? (
        <a href={origin.href} title={origin.kind === "automation" ? t.openAutomation : t.openChat}>
          {content}
        </a>
      ) : (
        content
      )}
      {/* One element: its separator is drawn by CSS, so screen readers read only the time. */}
      {time ? (
        <time class="ai-message-source__time" dateTime={entry.createdAt}>
          {time}
        </time>
      ) : undefined}
    </>
  );
};

export const aiUserMessageAttachments = (entry: AiStoredMessage, actions: AiChatActions = {}): ChatAttachment[] => [
  ...textAttachmentSummariesFromMessage(entry.message).map((attachment, index) => ({
    id: `${entry.id}-text-${index}`,
    name: attachment.name,
    kind: "file" as const,
    icon: `ti ${attachment.icon}`,
  })),
  ...vfsAttachmentsFromMessage(entry.message).map((attachment, index) => ({
    id: `${entry.id}-vfs-${index}`,
    name: attachment.name,
    size: attachment.size,
    kind: attachment.mediaType.startsWith("image/") ? ("image" as const) : ("file" as const),
    previewUrl: attachment.mediaType.startsWith("image/") ? (actions.fileUrl?.(attachment.path) ?? undefined) : undefined,
    icon: attachment.mediaType.startsWith("image/") ? "ti ti-photo" : `ti ${attachment.icon}`,
  })),
  ...resourcesFromMessage(entry.message).map((resource, index) => ({
    id: `${entry.id}-resource-${index}`,
    name: resource.title ?? resource.ref.id,
    kind: "resource" as const,
    icon: resource.icon ?? "ti ti-cloud",
    href: resource.href,
  })),
];

/** The older dialog's code is on its way: a second press opens no second dialog. */
let openingEdit = false;

/**
 * "Edit and try again". When the retry would delete later messages, the dialog makes way for the question and comes back
 * with the changed words: to send them, or with nothing changed in the chat when the person cancelled.
 */
const openEditAndRetry = (
  entry: AiStoredMessage,
  actions: AiChatActions,
  locale: string,
  confirmRetry: AiConfirmRetry,
  draft?: AiRetryDraft,
  /** The newest message when the person agreed to the question that `draft` comes back from. */
  agreedNewest?: string,
) => {
  let agreed = draft?.send === true;
  const send: AiRetrySend = async (input, dialog) => {
    let left = false;
    let newestMessageId = agreedNewest;
    if (!agreed) {
      const answer = await confirmRetry(
        entry,
        dialog &&
          (async () => {
            left = true;
            await dialog.leave();
          }),
      );
      // What the person agreed to ends here: when the chat has gone on since, the server deletes nothing.
      newestMessageId = actions.newestMessageId?.();
      if (dialog && left) {
        const draft = { text: dialog.text, send: answer === true };
        return openEditAndRetry(entry, actions, locale, confirmRetry, draft, newestMessageId);
      }
      // The dialog stays open and says that it did not work.
      if (!answer) throw new Error(aiChatMessages(locale).retryFailed);
    }
    agreed = false;
    await actions.onRetryMessage!(entry, { ...input, newestMessageId });
  };
  if (actions.messageDialogs) return actions.messageDialogs.editAndRetry({ locale, entry, draft, send });
  if (openingEdit) return;
  openingEdit = true;
  // The dialog loads with the first press; a chat's first frame never needs it.
  void importOnDemand(() => import("./user-message-retry")).then((dialog) => {
    openingEdit = false;
    dialog?.openModifyRetryDialog(entry, send, locale, draft);
  });
};

export const createAiUserMessageActions = (
  entry: AiStoredMessage,
  actions: AiChatActions,
  locale: string,
  confirmRetry: AiConfirmRetry,
): ChatAction[] => {
  const t = aiChatMessages(locale);
  const result: ChatAction[] = [];
  const copyText = copyTextFromMessage(entry.message);

  if (copyText) {
    result.push({ id: "copy", label: t.actionCopy, icon: "ti ti-copy", copyText });
  }
  // The person's own words, as a whole; a message an automation wrote is no passage of theirs.
  const ownText = entry.meta?.codeOrigin ? "" : userVisibleTextFromMessage(entry.message, entry.meta?.quotes);
  if (actions.onQuote && ownText) {
    result.push({
      id: "quote",
      label: t.actionQuote,
      icon: "ti ti-quote",
      overflow: true,
      onSelect: () => actions.onQuote!({ messageId: entry.shortId, from: "user", text: ownText }),
    });
  }
  // Answering again and its variants sit under the answer; here the person's own message can be edited and sent again.
  // A message an automation or another chat wrote is not theirs to rewrite (Feinschliff v6, F12).
  const ownMessage = !entry.meta?.codeOrigin && (!entry.meta?.origin || entry.meta.origin.kind === "person");
  if (ownMessage && !entry.compactedAt && !entry.meta?.form && actions.onRetryMessage) {
    result.push({
      id: "edit",
      label: t.actionEditPrompt,
      icon: "ti ti-pencil",
      onSelect: () => openEditAndRetry(entry, actions, locale, confirmRetry),
    });
  }
  return result;
};

export const aiSteerMessageText = (block: Extract<AiTurnBlock, { kind: "steer_message" }>): string => block.text;

export const createAiSteerMessageActions = (
  block: Extract<AiTurnBlock, { kind: "steer_message" }>,
  actions: AiChatActions,
  locale: string,
): ChatAction[] => {
  if (block.status !== "failed" || !actions.onRetrySteer) return [];
  return [
    {
      id: "retry-steer",
      label: aiChatMessages(locale).actionRetryGuidance,
      icon: "ti ti-refresh",
      onSelect: () => actions.onRetrySteer?.(block),
    },
  ];
};
