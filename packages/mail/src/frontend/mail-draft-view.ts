import type { DateContext } from "@k2b/stdlib";
import type { MailAddress, MailDraft } from "../contracts";
import { mailComposerMessages } from "./_components/mail-composer-messages";
import { mailConversationUiMessages } from "./_components/mail-conversation-ui-messages";
import { mailV2FileIcon, mailV2FileSize } from "./_components/v2/mail-v2-files";
import { mailV2MessageTime } from "./_components/v2/mail-v2-time";
import type { MailDraftFact, MailDraftReviewData } from "./MailDraftReviewV2";
import { mailPageMessages } from "./pages-messages";

const addressList = (addresses: readonly MailAddress[]): string =>
  addresses.map((address) => (address.name ? `${address.name} <${address.address}>` : address.address)).join(", ");

type DraftShown = Pick<
  MailDraft,
  "subject" | "to" | "cc" | "bcc" | "body" | "format" | "attachments" | "state" | "lastEditedByDisplayName" | "updatedAt"
>;

/**
 * What the draft's head and message show, the same on its review page and on its composer page (the mockup's
 * "Entwurf"): who wrote it and when, where it stands (waiting for an approval, or what became of it), who writes it,
 * what the person may do, the version under review, and the draft as a message with its files.
 */
export const mailDraftView = (input: {
  locale: string;
  dateConfig: DateContext;
  /** The public ids of the mailbox and the draft, as the page's address has them (for the files' links). */
  mailboxId: string;
  draftId: string;
  draft: DraftShown;
  rights: "read" | "edit";
  /** An approval waits for this draft before it is sent. */
  waiting?: boolean;
  /** The version a review link shows. */
  revision?: number;
  /** Who sends it, when the page knows. */
  from?: string;
}): Pick<MailDraftReviewData, "meta" | "facts" | "message" | "body" | "attachments"> => {
  const t = mailPageMessages.resolve([input.locale]).t;
  const ui = mailConversationUiMessages.resolve([input.locale]).t;
  const composer = mailComposerMessages.resolve([input.locale]).t;
  const draft = input.draft;
  const name = draft.lastEditedByDisplayName;
  const time = mailV2MessageTime(draft.updatedAt, input.dateConfig);
  const state: MailDraftFact =
    draft.state === "draft"
      ? input.waiting
        ? { label: t.draftFactState, value: t.draftStateWaiting, dot: "warn" }
        : { label: t.draftFactState, value: t.draftStateDraft }
      : {
          label: t.draftFactState,
          value: {
            scheduled: t.draftStateScheduled,
            sending: t.draftStateSending,
            sent: t.draftStateSent,
            discarded: t.draftStateDiscarded,
          }[draft.state],
          ...(draft.state === "discarded" ? {} : { dot: "ok" as const }),
        };
  const copy = [draft.cc.length > 0 ? `Cc ${addressList(draft.cc)}` : "", draft.bcc.length > 0 ? `Bcc ${addressList(draft.bcc)}` : ""]
    .filter(Boolean)
    .join(" · ");
  return {
    // what became of a draft that left says who did it, as the composer says it when the draft closes
    meta:
      draft.state === "draft"
        ? t.draftMeta({ name, time })
        : `${{ scheduled: composer.lifecycleScheduled, sending: composer.lifecycleSending, sent: composer.lifecycleSent, discarded: composer.lifecycleDiscarded }[draft.state]({ name }).replace(/\.$/, "")} · ${time}`,
    facts: [
      state,
      { label: t.draftFactWriter, value: name, face: name },
      {
        label: t.draftFactRights,
        value: input.rights === "read" ? t.draftRightsRead : t.draftRightsEdit,
        icon: input.rights === "read" ? "eye" : "pencil",
        wide: true,
      },
      ...(input.revision !== undefined
        ? [{ label: t.draftFactReview, value: t.draftReviewVersion({ revision: input.revision }), wide: true }]
        : []),
      ...(input.from ? [{ label: ui.from, value: input.from, wide: true }] : []),
    ],
    message: { face: name, to: addressList(draft.to) || ui.noRecipients, ...(copy ? { copy } : {}) },
    body: draft.body.trim()
      ? draft.format === "markdown"
        ? // Mail sends a single line break as a break (the send renderer's breaks), so the page shows the lines as sent
          { format: "markdown", text: draft.body.replace(/([^\n])\n(?=[^\n])/g, "$1  \n") }
        : { format: "text", text: draft.body }
      : null,
    attachments: draft.attachments.map((attachment) => ({
      name: attachment.filename,
      size: mailV2FileSize(attachment.byteLength, input.locale),
      icon: mailV2FileIcon(attachment.contentType, attachment.filename),
      href: `/api/mail/mailboxes/${encodeURIComponent(input.mailboxId)}/drafts/${encodeURIComponent(input.draftId)}/attachments/${encodeURIComponent(attachment.id)}`,
    })),
  };
};
