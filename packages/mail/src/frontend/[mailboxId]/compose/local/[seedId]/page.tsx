import { getLiveDictationStatus } from "@k2b/cloud/ai";
import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { appAccessAuthority } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../../../config";
import {
  calendarInvitations,
  composeTemplates,
  type MailRequestContext,
  mailboxAccess,
  mailboxes,
  senderIdentities,
} from "../../../../../service";
import { requestContactDirectory } from "../../../../../service/contact-directory";
import MailDraftSeedComposerPage from "../../../../_components/MailDraftSeedComposerPage.island";
import { mailDraftReturnHref } from "../../../../_components/mail-compose-route";
import { readMailComposerPanesFromCookieHeader } from "../../../../_components/mail-composer-panes";
import MailSeedComposePageV2 from "../../../../_components/v2/MailSeedComposePageV2.island";
import { readMailV2Pilot, showsMailV2 } from "../../../../mail-v2-pilot";
import { mailPageMessages } from "../../../../pages-messages";
import { pageReadStatus, projectComposeData, resolveSsrMailboxId } from "../../../../ssr-public-boundary";

export default ssr<AuthContext>(async (c) => {
  const { t } = mailPageMessages.resolve([getLocale(c)]);
  const mailboxShortId = c.req.param("mailboxId") ?? "";
  const seedId = c.req.param("seedId") ?? "";
  const mailboxId = await resolveSsrMailboxId(mailboxShortId);
  if (!mailboxId) return ssr.error(c, 404);
  const context: MailRequestContext = {
    actor: c.get("actor"),
    accessSubject: c.get("accessSubject"),
    requestId: c.req.header("x-request-id") ?? null,
  };
  const currentUserEmail = (context.actor.kind === "user" ? context.actor.user : context.actor.delegatedUser)?.mail ?? null;
  const currentActor =
    context.actor.kind === "user"
      ? { kind: "user" as const, id: context.actor.user.id }
      : { kind: "service_account" as const, id: context.actor.serviceAccount.id };
  const [mailbox, access, identities, calendarIntegrationAvailable, signatures, signatureDefaults, liveDictation] = await Promise.all([
    mailboxes.getMailbox(context, mailboxId),
    // Assigned-only writers reply here too; the draft and seed services refuse anything they cannot see.
    mailboxAccess.requireMailboxAccess(context, mailboxId, "write"),
    senderIdentities.listSenderIdentities(context, mailboxId),
    calendarInvitations.composerIntegrationAvailable(appAccessAuthority(c)),
    composeTemplates.listComposeTemplates(context, mailboxId),
    composeTemplates.listComposeSignatureDefaults(context, mailboxId),
    getLiveDictationStatus(c.get("accessSubject")),
  ]);
  if (!mailbox.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, mailbox.error.status));
  if (!access.ok) return ssr.error(c, 403);
  const publicData = await projectComposeData({
    mailbox: mailbox.data,
    identities: identities.ok ? identities.data : [],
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
  const popout = c.req.query("window") === "1";
  const initialPanes = readMailComposerPanesFromCookieHeader(c.req.header("cookie"));
  const directory = await requestContactDirectory(c);
  const page = {
    mailboxId: mailboxShortId,
    mailboxRecipientSuggestions: access.data.scope === "mailbox",
    currentActor,
    seedId,
    identities: publicData.identities,
    signatures: { templates: publicData.signatures, personalDefaults: publicData.personalSignatureDefaults },
    initialPanes,
    returnHref,
    popout,
    dateConfig: getDateConfig(c),
    canShareAttachments: access.data.permission === "admin",
    canManageMailbox: access.data.permission === "admin",
    currentUserEmail,
    calendarIntegrationAvailable,
    liveDictation: liveDictation.available,
    contactDirectory: directory,
  };
  // the same pilot as the mailbox page: who writes in Mail on v2 also gets this window on v2
  const ui = showsMailV2(readMailV2Pilot(c), currentUserEmail) ? "v2" : undefined;
  return () => (
    <Layout
      c={c}
      printHint={t.printHint}
      fullPage
      focusMode
      flushCanvas={popout}
      ui={ui}
      title={[{ title: t.breadcrumbMail, href: returnHref }, { title: t.newMessage }]}
    >
      {ui === "v2" ? <MailSeedComposePageV2 {...page} /> : <MailDraftSeedComposerPage {...page} />}
    </Layout>
  );
});
