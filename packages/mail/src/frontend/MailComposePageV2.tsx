import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";
import type { MailAddress, MailDraft, SenderIdentity } from "../contracts";
import { mailComposerMessages } from "./_components/mail-composer-messages";
import { mailConversationUiMessages } from "./_components/mail-conversation-ui-messages";
import MailDraftApprovals from "./MailDraftApprovals.island";
import { MailDraftReviewV2 } from "./MailDraftReviewV2";
import { mailPageMessages } from "./pages-messages";

const addressList = (addresses: MailAddress[]): string =>
  addresses.map((address) => (address.name ? `${address.name} <${address.address}>` : address.address)).join(", ");

/** The sign before what became of a draft that no longer waits to be written. */
const stateIcon: Record<MailDraft["state"], string> = {
  draft: "shield-check",
  scheduled: "calendar-time",
  sending: "send",
  sent: "circle-check",
  discarded: "trash",
};

/**
 * The composer's page of a draft on UI v2, where the page stays: a draft that waits for an approval, and one that is no
 * longer a draft. It reads the draft (who sends it to whom, its text and attachments) and shows the approvals beside it
 * with their decisions; its one deed edits a waiting draft in Mail (its window, or its conversation) or opens the
 * message a sent draft became. Rendered on the server; only the approvals are an island.
 */
export function MailComposePageV2(props: {
  locale: string;
  mailbox: { name: string; href: string };
  draft: MailDraft;
  identities: SenderIdentity[];
  approvals: ApprovalPage;
  link: string;
  edit: string;
}) {
  const locale = props.locale;
  const t = mailPageMessages.resolve([locale]).t;
  const ui = mailConversationUiMessages.resolve([locale]).t;
  const composer = mailComposerMessages.resolve([locale]).t;
  const draft = props.draft;
  const subject = draft.subject || ui.noSubject;
  const name = draft.lastEditedByDisplayName;
  const sender = props.identities.find((identity) => identity.id === draft.senderIdentityId);
  const note = {
    draft: t.draftAwaitsApproval,
    scheduled: composer.lifecycleScheduled({ name }),
    sending: composer.lifecycleSending({ name }),
    sent: composer.lifecycleSent({ name }),
    discarded: composer.lifecycleDiscarded({ name }),
  }[draft.state];
  const action =
    draft.state === "draft"
      ? { label: t.editDraft, icon: "pencil", href: props.edit }
      : draft.conversationId && draft.state !== "discarded"
        ? {
            label: composer.openMessage,
            icon: "mail-opened",
            href: `${props.mailbox.href}?${new URLSearchParams({ conversation: draft.conversationId })}`,
          }
        : undefined;
  return (
    <MailDraftReviewV2
      mailbox={props.mailbox}
      subject={subject}
      note={note}
      noteIcon={stateIcon[draft.state]}
      facts={[
        ...(sender ? [{ label: ui.from, value: addressList([{ name: sender.displayName || null, address: sender.fromAddress }]) }] : []),
        { label: ui.to, value: addressList(draft.to) || ui.noRecipients },
        { label: "Cc", value: addressList(draft.cc) },
        { label: "Bcc", value: addressList(draft.bcc) },
      ].filter((row) => row.value)}
      body={draft.body.trim() ? { format: draft.format === "markdown" ? "markdown" : "text", text: draft.body } : null}
      attachments={draft.attachments.map((attachment) => attachment.filename)}
      {...(action ? { action } : {})}
      {...(props.approvals.count > 0 ? { approvals: <MailDraftApprovals link={props.link} initial={props.approvals} /> } : {})}
      text={{ attachments: ui.attachments, noMessageBody: ui.noMessageBody, text: t.draftText, approvals: t.draftApprovals }}
    />
  );
}
