import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";
import type { DateContext } from "@k2b/stdlib";
import type { MailDraft, SenderIdentity } from "../contracts";
import { mailComposerMessages } from "./_components/mail-composer-messages";
import { mailConversationUiMessages } from "./_components/mail-conversation-ui-messages";
import MailDraftApprovals from "./MailDraftApprovals.island";
import { MailDraftReviewV2 } from "./MailDraftReviewV2";
import { mailDraftView } from "./mail-draft-view";
import { mailPageMessages } from "./pages-messages";

/**
 * The composer's page of a draft on UI v2, where the page stays: a draft that waits for an approval, and one that is no
 * longer a draft. It reads the draft in the frame of the mockup's "Entwurf" (where it stands, who writes it, to whom,
 * its text and files) and shows the approvals before its text with their decisions; its one deed edits a waiting draft
 * in Mail (its window, or its conversation) or opens the message a sent draft became. Rendered on the server; only the
 * approvals are an island.
 */
export function MailComposePageV2(props: {
  locale: string;
  dateConfig: DateContext;
  mailbox: { id: string; name: string; href: string };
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
  const sender = props.identities.find((identity) => identity.id === draft.senderIdentityId);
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
      subject={draft.subject || ui.noSubject}
      {...mailDraftView({
        locale,
        dateConfig: props.dateConfig,
        mailboxId: props.mailbox.id,
        draftId: draft.id,
        draft,
        // the page stays for a draft only while it waits or after it left; who reaches it may write in the mailbox
        rights: draft.state === "draft" ? "edit" : "read",
        waiting: props.approvals.count > 0,
        ...(sender ? { from: sender.displayName ? `${sender.displayName} <${sender.fromAddress}>` : sender.fromAddress } : {}),
      })}
      {...(action ? { action } : {})}
      {...(props.approvals.count > 0 ? { approvals: <MailDraftApprovals link={props.link} initial={props.approvals} /> } : {})}
      text={{
        attachments: ui.attachments,
        noMessageBody: ui.noMessageBody,
        to: ui.to,
        close: t.draftClose,
        approvals: t.draftApprovals,
      }}
    />
  );
}
