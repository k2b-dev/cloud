import { getLiveDictationStatus } from "@k2b/cloud/ai";
import { type AuthContext, getDateConfig, getLocale, loadPendingApprovals } from "@k2b/cloud/server";
import { appAccessAuthority } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../../config";
import {
  calendarInvitations,
  composeTemplates,
  drafts,
  draftUploads,
  type MailRequestContext,
  mailboxAccess,
  mailboxes,
  senderIdentities,
} from "../../../../service";
import { requestContactDirectory } from "../../../../service/contact-directory";
import MailComposerPage from "../../../_components/MailComposerPage.island";
import { mailDraftReturnHref } from "../../../_components/mail-compose-route";
import { readMailComposerPanesFromCookieHeader, reconcileMailComposerPanes } from "../../../_components/mail-composer-panes";
import { mailConversationUiMessages } from "../../../_components/mail-conversation-ui-messages";
import { MailComposePageV2 } from "../../../MailComposePageV2";
import { readMailV2Pilot, showsMailV2 } from "../../../mail-v2-pilot";
import { mailPageMessages } from "../../../pages-messages";
import { pageReadStatus, projectComposeData, resolveSsrMailboxId, resolveSsrMailboxResourceId } from "../../../ssr-public-boundary";

export default ssr<AuthContext>(async (c) => {
  const { t } = mailPageMessages.resolve([getLocale(c)]);
  const mailboxShortId = c.req.param("mailboxId") ?? "";
  const draftShortId = c.req.param("draftId") ?? "";
  const mailboxId = await resolveSsrMailboxId(mailboxShortId);
  if (!mailboxId) return ssr.error(c, 404);
  const draftId = await resolveSsrMailboxResourceId("drafts", mailboxId, draftShortId);
  if (!draftId) return ssr.error(c, 404);
  const context: MailRequestContext = {
    actor: c.get("actor"),
    accessSubject: c.get("accessSubject"),
    requestId: c.req.header("x-request-id") ?? null,
    locale: getLocale(c),
  };
  const currentUserEmail = (context.actor.kind === "user" ? context.actor.user : context.actor.delegatedUser)?.mail ?? null;
  const currentActor =
    context.actor.kind === "user"
      ? { kind: "user" as const, id: context.actor.user.id }
      : { kind: "service_account" as const, id: context.actor.serviceAccount.id };
  // The same href the draft's send review links to, so the page shows the approvals that would send this draft.
  const draftLink = `/app/mail/${encodeURIComponent(mailboxShortId)}/compose/${encodeURIComponent(draftShortId)}`;
  const mailboxHref = `/app/mail/${encodeURIComponent(mailboxShortId)}`;
  const popout = c.req.query("window") === "1";
  // A draft is written in Mail now: a reply in its conversation, a new message in a floating window over the mailbox.
  // An old link opens the conversation with the draft open; a new message and an old "own window" link (`?window=1`)
  // open the draft's window. A draft with an open approval or one that is no longer a draft keeps this page, so nothing
  // that waits here disappears.
  const editHref = (draft: { id: string; conversationId: string | null }) =>
    `${mailboxHref}?${
      draft.conversationId && !popout
        ? new URLSearchParams({ conversation: draft.conversationId, draft: draft.id })
        : new URLSearchParams({ draft: draft.id })
    }`;
  // the same pilot as the mailbox page: who sees mailboxes on v2 also sees this page on v2
  if (showsMailV2(readMailV2Pilot(c), currentUserEmail)) {
    const [mailbox, access, identities, draft, approvals] = await Promise.all([
      mailboxes.getMailbox(context, mailboxId),
      mailboxAccess.requireMailboxAccess(context, mailboxId, "write"),
      senderIdentities.listSenderIdentities(context, mailboxId),
      drafts.getDraft(context, mailboxId, draftId),
      loadPendingApprovals(c, { app: "mail", link: draftLink }),
    ]);
    if (!mailbox.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, mailbox.error.status));
    if (!draft.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, draft.error.status));
    if (!access.ok) return ssr.error(c, 403);
    const publicData = await projectComposeData({
      mailbox: mailbox.data,
      identities: identities.ok ? identities.data : [],
      draft: draft.data,
      signatures: [],
      personalSignatureDefaults: [],
    });
    const shown = publicData.draft;
    if (!shown) return ssr.error(c, 404);
    if (approvals.count === 0 && shown.state === "draft") return c.redirect(editHref(shown), 302);
    const subject = shown.subject || mailConversationUiMessages.resolve([getLocale(c)]).t.noSubject;
    return () => (
      <Layout c={c} printHint={t.printHint} ui="v2" title={[{ title: mailbox.data.name, href: mailboxHref }, { title: subject }]}>
        <MailComposePageV2
          locale={getLocale(c)}
          dateConfig={getDateConfig(c)}
          mailbox={{ id: mailboxShortId, name: mailbox.data.name, href: mailboxHref }}
          draft={shown}
          identities={publicData.identities}
          approvals={approvals}
          link={draftLink}
          edit={editHref(shown)}
        />
      </Layout>
    );
  }
  const [
    mailbox,
    access,
    identities,
    draft,
    uploads,
    calendarIntegrationAvailable,
    approvals,
    signatures,
    signatureDefaults,
    liveDictation,
  ] = await Promise.all([
    mailboxes.getMailbox(context, mailboxId),
    // Assigned-only writers reply here too; the draft and seed services refuse anything they cannot see.
    mailboxAccess.requireMailboxAccess(context, mailboxId, "write"),
    senderIdentities.listSenderIdentities(context, mailboxId),
    drafts.getDraft(context, mailboxId, draftId),
    draftUploads.listUnfinishedDraftAttachmentUploads({ context, mailboxId, draftId }),
    calendarInvitations.composerIntegrationAvailable(appAccessAuthority(c)),
    loadPendingApprovals(c, { app: "mail", link: draftLink }),
    composeTemplates.listComposeTemplates(context, mailboxId),
    composeTemplates.listComposeSignatureDefaults(context, mailboxId),
    getLiveDictationStatus(c.get("accessSubject")),
  ]);
  if (!mailbox.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, mailbox.error.status));
  if (!draft.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, draft.error.status));
  if (!access.ok) return ssr.error(c, 403);
  const publicData = await projectComposeData({
    mailbox: mailbox.data,
    identities: identities.ok ? identities.data : [],
    draft: draft.data,
    signatures: signatures.ok
      ? signatures.data.filter((template) => template.kind === "signature").map(({ id, name }) => ({ id, name }))
      : [],
    personalSignatureDefaults: signatureDefaults.ok
      ? signatureDefaults.data
          .filter((entry) => entry.userId !== null)
          .map(({ senderIdentityId, templateId }) => ({ senderIdentityId, templateId }))
      : [],
  });
  const returnHref = mailDraftReturnHref(c.req.query("return") ?? "", mailboxShortId);
  if (approvals.count === 0 && publicData.draft?.state === "draft") return c.redirect(editHref(publicData.draft), 302);
  const initialPanes = reconcileMailComposerPanes(
    readMailComposerPanesFromCookieHeader(c.req.header("cookie")),
    draft.data.format,
    Boolean(draft.data.conversationId),
  );
  const directory = await requestContactDirectory(c);
  return () => (
    <Layout
      c={c}
      printHint={t.printHint}
      fullPage
      focusMode
      flushCanvas={popout}
      title={[{ title: t.breadcrumbMail, href: returnHref }, { title: draft.data.subject || t.draft }]}
    >
      <MailComposerPage
        mailboxId={mailboxShortId}
        mailboxRecipientSuggestions={access.data.scope === "mailbox"}
        currentActor={currentActor}
        identities={publicData.identities}
        signatures={{ templates: publicData.signatures, personalDefaults: publicData.personalSignatureDefaults }}
        initialDraft={publicData.draft}
        unfinishedUploads={(uploads.ok ? uploads.data : []).map(({ id, filename, byteLength, receivedBytes }) => ({
          id,
          filename,
          byteLength,
          receivedBytes,
        }))}
        initialPanes={initialPanes}
        returnHref={returnHref}
        popout={popout}
        dateConfig={getDateConfig(c)}
        canShareAttachments={access.data.permission === "admin"}
        canManageMailbox={access.data.permission === "admin"}
        currentUserEmail={currentUserEmail}
        calendarIntegrationAvailable={calendarIntegrationAvailable}
        liveDictation={liveDictation.available}
        contactDirectory={directory}
        approvals={{ link: draftLink, page: approvals }}
      />
    </Layout>
  );
});
