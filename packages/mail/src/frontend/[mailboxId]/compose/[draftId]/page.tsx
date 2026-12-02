import { type AuthContext, getLocale, loadPendingApprovals } from "@k2b/cloud/server";
import { ssr } from "../../../../config";
import { drafts, type MailRequestContext, mailboxAccess } from "../../../../service";
import { draftsFolderShortId, mailDraftViewHref } from "../../../mail-draft-reader-data";
import { pageReadStatus, projectComposeData, resolveSsrMailboxId, resolveSsrMailboxResourceId } from "../../../ssr-public-boundary";

export default ssr<AuthContext>(async (c) => {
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
  // The same href the draft's send review links to, so the page shows the approvals that would send this draft.
  const draftLink = `/app/mail/${encodeURIComponent(mailboxShortId)}/compose/${encodeURIComponent(draftShortId)}`;
  const mailboxHref = `/app/mail/${encodeURIComponent(mailboxShortId)}`;
  const popout = c.req.query("window") === "1";
  // Replies open in their conversation; new messages and old own-window links open over the mailbox.
  const editHref = (draft: { id: string; conversationId: string | null }) =>
    `${mailboxHref}?${
      draft.conversationId && !popout
        ? new URLSearchParams({ conversation: draft.conversationId, draft: draft.id })
        : new URLSearchParams({ draft: draft.id })
    }`;
  // Waiting and completed drafts open beside the Drafts list.
  const [draft, access, approvals] = await Promise.all([
    drafts.getDraft(context, mailboxId, draftId),
    mailboxAccess.requireMailboxAccess(context, mailboxId, "write"),
    loadPendingApprovals(c, { app: "mail", link: draftLink }),
  ]);
  if (!draft.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, draft.error.status));
  if (!access.ok) return ssr.error(c, 403);
  if (approvals.count === 0 && draft.data.state === "draft") {
    const conversationId = draft.data.conversationId
      ? (await projectComposeData({ mailbox: { id: mailboxId }, identities: [], draft: draft.data })).draft?.conversationId
      : null;
    return c.redirect(editHref({ id: draftShortId, conversationId: conversationId ?? null }), 302);
  }
  return c.redirect(mailDraftViewHref(mailboxShortId, await draftsFolderShortId(context, mailboxId), draftShortId), 302);
});
