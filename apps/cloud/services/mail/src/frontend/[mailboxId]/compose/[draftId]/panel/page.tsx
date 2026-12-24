import { getLiveDictationStatus } from "@k2b/cloud/ai";
import { type AuthContext, getDateConfig, getLocale, loadPendingApprovals } from "@k2b/cloud/server";
import { appAccessAuthority } from "@k2b/cloud/services";
import { PanelLayout } from "@k2b/cloud/ssr";
import { Empty, Illustration } from "@k2b/ui/v2";
import { ssr } from "../../../../../config";
import { requestContext } from "../../../../../request-context";
import {
  calendarInvitations,
  composeTemplates,
  drafts,
  mailboxAccess,
  mailboxes,
  scheduledSends,
  senderIdentities,
} from "../../../../../service";
import { requestContactDirectory } from "../../../../../service/contact-directory";
import MailDraftPanel from "../../../../_components/MailDraftPanel.island";
import { readMailComposerPanesFromCookieHeader } from "../../../../_components/mail-composer-panes";
import { mailPageMessages } from "../../../../pages-messages";
import {
  pageReadStatus,
  projectComposeData,
  projectSsrPaths,
  resolveSsrMailboxId,
  resolveSsrMailboxResourceId,
} from "../../../../ssr-public-boundary";

export default ssr<AuthContext>(async (c) => {
  const { t } = mailPageMessages.resolve([getLocale(c)]);
  const failure = (status: number) => {
    c.status(status === 403 ? 403 : status === 404 ? 404 : 500);
    return () => (
      <PanelLayout c={c} ui="v2" title={t.draft}>
        <Empty
          fill
          illustration={<Illustration name={status === 403 ? "lock" : status === 404 ? "missing" : "error"} />}
          title={t.draftUnavailableTitle}
          text={t.draftUnavailable}
        />
      </PanelLayout>
    );
  };
  const mailboxShortId = c.req.param("mailboxId") ?? "";
  const draftShortId = c.req.param("draftId") ?? "";
  const mailboxId = await resolveSsrMailboxId(mailboxShortId);
  if (!mailboxId) return failure(404);
  const draftId = await resolveSsrMailboxResourceId("drafts", mailboxId, draftShortId);
  if (!draftId) return failure(404);
  const context = requestContext(c);
  const [draft, access, mailbox] = await Promise.all([
    drafts.getDraft(context, mailboxId, draftId),
    mailboxAccess.requireMailboxAccess(context, mailboxId, "write"),
    mailboxes.getMailbox(context, mailboxId),
  ]);
  if (!draft.ok) return failure(await pageReadStatus(context, mailboxId, draft.error.status));
  if (!access.ok) return failure(403);
  if (!mailbox.ok) return failure(await pageReadStatus(context, mailboxId, mailbox.error.status));
  const normalHref = `/app/mail/${encodeURIComponent(mailboxShortId)}/compose/${encodeURIComponent(draftShortId)}`;
  const [identities, signatures, defaults, approvals, calendarIntegrationAvailable, liveDictation, directory, delivery] = await Promise.all(
    [
      senderIdentities.listSenderIdentities(context, mailboxId),
      composeTemplates.listComposeTemplates(context, mailboxId),
      composeTemplates.listComposeSignatureDefaults(context, mailboxId),
      loadPendingApprovals(c, { app: "mail", link: normalHref }),
      calendarInvitations.composerIntegrationAvailable(appAccessAuthority(c)),
      getLiveDictationStatus(c.get("accessSubject")),
      requestContactDirectory(c),
      // A sent draft shows its send again after a reload: the Undo deadline or the planned time, as the server set them.
      draft.data.state === "draft" || draft.data.state === "discarded"
        ? null
        : scheduledSends.getDraftDelivery({ context, mailboxId, draftId }),
    ],
  );
  if (delivery && !delivery.ok) return failure(await pageReadStatus(context, mailboxId, delivery.error.status));
  const sent =
    delivery?.ok && delivery.data ? await projectSsrPaths(delivery.data, [{ table: "deliveries", segments: ["submissionId"] }]) : null;
  const publicData = await projectComposeData({
    mailbox: mailbox.data,
    draft: draft.data,
    identities: identities.ok ? identities.data : [],
    signatures: signatures.ok ? signatures.data.filter((entry) => entry.kind === "signature").map(({ id, name }) => ({ id, name })) : [],
    personalSignatureDefaults: defaults.ok
      ? defaults.data.filter((entry) => entry.userId !== null).map(({ senderIdentityId, templateId }) => ({ senderIdentityId, templateId }))
      : [],
  });
  const actor = context.actor;
  const page = {
    mailboxId: mailboxShortId,
    initialDraft: publicData.draft,
    identities: publicData.identities,
    currentActor:
      actor.kind === "user"
        ? { kind: "user" as const, id: actor.user.id }
        : { kind: "service_account" as const, id: actor.serviceAccount.id },
    currentUserEmail: (actor.kind === "user" ? actor.user : actor.delegatedUser)?.mail ?? null,
    mailboxRecipientSuggestions: access.data.scope === "mailbox",
    signatures: { templates: publicData.signatures, personalDefaults: publicData.personalSignatureDefaults },
    initialPanes: readMailComposerPanesFromCookieHeader(c.req.header("cookie")),
    returnHref: normalHref,
    dateConfig: getDateConfig(c),
    canShareAttachments: access.data.permission === "admin",
    canManageMailbox: access.data.permission === "admin",
    // As the mailbox workspace decides it: saved input opens as a new message only with mailbox-wide write access.
    canCreateMessage: access.data.scope === "mailbox",
    calendarIntegrationAvailable,
    liveDictation: liveDictation.available,
    contactDirectory: directory,
    editable: draft.data.state === "draft" && approvals.count === 0,
    delivery: sent,
    now: Date.now(),
  };
  return () => (
    <PanelLayout c={c} ui="v2" title={t.draft}>
      <MailDraftPanel {...page} />
    </PanelLayout>
  );
});
