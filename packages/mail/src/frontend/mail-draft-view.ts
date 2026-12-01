import type { DateContext } from "@k2b/stdlib";
import type { MailAddress, MailDraft } from "../contracts";
import { mailComposerMessages } from "./_components/mail-composer-messages";
import { mailConversationUiMessages } from "./_components/mail-conversation-ui-messages";
import type { MailDraftFact, MailDraftReaderData } from "./_components/v2/MailDraftReaderV2";
import { mailV2FileIcon, mailV2FileSize } from "./_components/v2/mail-v2-files";
import { mailV2MessageTime } from "./_components/v2/mail-v2-time";
import { mailPageMessages } from "./pages-messages";

const addressList = (addresses: readonly MailAddress[]): string =>
  addresses.map((address) => (address.name ? `${address.name} <${address.address}>` : address.address)).join(", ");

type DraftShown = Pick<MailDraft, "subject" | "to" | "cc" | "bcc" | "body" | "format" | "state" | "lastEditedByDisplayName" | "updatedAt">;

/** A file of the draft: one of its own (`id`, public, with its download) or one the send adds (logo, contact card). */
export type DraftFileShown = { id?: string; filename: string; contentType?: string; byteLength?: number };

/**
 * What the draft's head and message show in the mailbox's reader place (the mockup's "Entwurf"): who wrote it and when,
 * where it stands (waiting for an approval, or what became of it), who writes it, what the person may do, the version
 * under review, and the draft as a message with every recipient, its text as it goes out, and its files.
 */
export const mailDraftView = (input: {
  locale: string;
  dateConfig: DateContext;
  /** The public ids of the mailbox and the draft (the files' links). */
  mailboxId: string;
  draftId: string;
  draft: DraftShown;
  /** The draft's files with public ids, or a review's files (the send's own last, without a download). */
  files: readonly DraftFileShown[];
  /**
   * The send path's own Markdown renderer (`renderDraftBodyHtml`), so the page shows the lines that go out; null when
   * it refuses the text, which then shows as written.
   */
  renderMarkdown: (source: string) => string | null;
  rights: "read" | "edit";
  /** An approval waits for this draft before it is sent. */
  waiting?: boolean;
  /** The version a review link shows. */
  revision?: number;
  /** Who sends it, when the page knows. */
  from?: string;
}): Pick<MailDraftReaderData, "meta" | "facts" | "message" | "body" | "attachments"> => {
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
  const html = draft.body.trim() && draft.format === "markdown" ? input.renderMarkdown(draft.body) : null;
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
    message: {
      face: name,
      to: addressList(draft.to) || ui.noRecipients,
      copies: [
        ...(draft.cc.length > 0 ? [`Cc ${addressList(draft.cc)}`] : []),
        ...(draft.bcc.length > 0 ? [`Bcc ${addressList(draft.bcc)}`] : []),
      ],
    },
    body: !draft.body.trim() ? null : html !== null ? { html } : { text: draft.body },
    attachments: input.files.map((file) => ({
      name: file.filename,
      size: file.byteLength === undefined ? "" : mailV2FileSize(file.byteLength, input.locale),
      icon: mailV2FileIcon(file.contentType ?? "", file.filename),
      ...(file.id
        ? {
            href: `/api/mail/mailboxes/${encodeURIComponent(input.mailboxId)}/drafts/${encodeURIComponent(input.draftId)}/attachments/${encodeURIComponent(file.id)}`,
          }
        : {}),
    })),
  };
};
