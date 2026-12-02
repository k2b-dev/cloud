import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { ssr } from "../../../../config";
import { drafts, mailboxes } from "../../../../service";
import { requireMailboxAccess } from "../../../../service/access";
import { draftsFolderShortId, mailDraftViewHref } from "../../../mail-draft-reader-data";
import { pageReadStatus, resolveSsrMailboxId, resolveSsrMailboxResourceId } from "../../../ssr-public-boundary";

/** A draft opens in its mailbox; a writer without a review link opens its editor. */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const mailboxShortId = c.req.param("mailboxId") ?? "";
  const mailboxId = await resolveSsrMailboxId(mailboxShortId);
  if (!mailboxId) return ssr.error(c, 404);
  const draftId = await resolveSsrMailboxResourceId("drafts", mailboxId, c.req.param("draftId") ?? "");
  if (!draftId) return ssr.error(c, 404);
  const context = { actor: c.get("actor"), accessSubject: c.get("accessSubject"), requestId: c.req.header("x-request-id") ?? null, locale };
  // The way back names the mailbox it leads to; both reads refuse a caller without access to it.
  const [mailbox, result] = await Promise.all([mailboxes.getMailbox(context, mailboxId), drafts.getDraft(context, mailboxId, draftId)]);
  // Without access the page answers as for an unknown address, so it never tells that the mailbox or draft exists.
  if (!mailbox.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, mailbox.error.status));
  if (!result.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, result.error.status));
  const review = new URL(c.req.url).searchParams;
  const reviewing = review.has("revision") || review.has("sendContent");
  if (!reviewing && (await requireMailboxAccess(context, mailboxId, "write")).ok)
    return c.redirect(`/app/mail/${encodeURIComponent(mailboxShortId)}/compose/${encodeURIComponent(c.req.param("draftId") ?? "")}`, 302);
  const folder = await draftsFolderShortId(context, mailboxId);
  return c.redirect(mailDraftViewHref(mailboxShortId, folder, c.req.param("draftId") ?? "", review), 302);
});
