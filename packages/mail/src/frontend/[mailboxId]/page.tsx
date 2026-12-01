import { getLiveDictationStatus } from "@k2b/cloud/ai";
import { type AuthContext, getDateConfig, getLocale, REQUEST_IDLE_TIMEOUT_SECONDS, setRequestTimeout } from "@k2b/cloud/server";
import { appAccessAuthority, coreSettings } from "@k2b/cloud/services";
import { publicCloudOrigin, readThemePreferenceFromCookieHeader } from "@k2b/cloud/shared";
import { Layout, requestPath } from "@k2b/cloud/ssr";
import { ssr } from "../../config";
import { mailPageHelp } from "../../help";
import { type MailRequestContext, mailboxAccess } from "../../service";
import { getSpacesMailIntegrationAvailability } from "../../service/app-integrations";
import { startMailboxCodeAttention } from "../../service/code-attention";
import { requestContactDirectory } from "../../service/contact-directory";
import { CountRefreshBusy } from "../../service/view-count-cache";
import { loadMailboxPageData, resolveWorkspaceRequest } from "../../service/workspace";
import { readMailUserPreferencesFromCookieHeader } from "../_components/mail-user-preferences";
import { readMailWorkspacePreferences } from "../_components/mail-workspace-preferences";
import { loadMailComposeIntent } from "../compose-intent-data";
import MailWorkspace from "../MailWorkspace.island";
import MailWorkspacePilot from "../MailWorkspaceV2.island";
import { loadMailDraftReader } from "../mail-draft-reader-data";
import { loadMailSidebarData } from "../mail-sidebar-data";
import { readMailV2Pilot, showsMailV2 } from "../mail-v2-pilot";
import { mailPageMessages } from "../pages-messages";
import { pageReadStatus, projectMailboxPageData, resolveSsrMailboxId } from "../ssr-public-boundary";

export default ssr<AuthContext>(async (c) => {
  // Cold workspace counts may wait up to 30 seconds for their shared fill.
  setRequestTimeout(c, 40);
  try {
    const locale = getLocale(c);
    const { t } = mailPageMessages.resolve([locale]);
    const mailboxShortId = c.req.param("mailboxId") ?? "";
    const mailboxId = await resolveSsrMailboxId(mailboxShortId);
    if (!mailboxId) return ssr.error(c, 404);
    const actor = c.get("actor");
    const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
    if (!user) return ssr.error(c, 403);
    const context: MailRequestContext = {
      actor,
      accessSubject: c.get("accessSubject"),
      requestId: c.req.header("x-request-id") ?? null,
      locale,
    };
    const readable = await mailboxAccess.requireMailboxAccess(context, mailboxId, "read");
    if (!readable.ok) return ssr.error(c, 404);
    const request = await resolveWorkspaceRequest(new URL(c.req.raw.url), mailboxId);
    if (!request) return c.redirect(`/app/mail/${mailboxShortId}`);
    const cookieHeader = c.req.header("cookie");
    const workspacePreferences = readMailWorkspacePreferences(cookieHeader);
    const userPreferences = readMailUserPreferencesFromCookieHeader(cookieHeader, mailboxShortId);
    const themePreference = readThemePreferenceFromCookieHeader(cookieHeader);
    // The sidebar's mailboxes load beside the mailbox, so the page waits for neither one after the other.
    // Started first and never awaited longer than the page's own data: a slow Core only loses the dot.
    const codeAttention = startMailboxCodeAttention(c, mailboxShortId);
    // Provisional: the pilot of @k2b/ui v2 shows the same mailbox, data and permissions in the new interface.
    const ui = showsMailV2(readMailV2Pilot(c), user.mail) ? "v2" : undefined;
    const dateConfig = getDateConfig(c);
    const opened = new URL(c.req.raw.url).searchParams;
    const opensMail = opened.has("conversation") || opened.has("message") || opened.has("draftView");
    // New message's dialog over this mailbox (UI v2): what it starts from is read only when the URL asks for it
    const composing = ui === "v2" && opened.has("compose");
    // A draft read in its mailbox (UI v2, `draftView`): the Drafts list with the draft in the reader place, read on the
    // server like the list; a review link's `revision` and `sendContent` show the version under review.
    const draftView = ui === "v2" ? opened.get("draftView") : null;
    const listUrl = new URL(requestPath(c), "http://mail.invalid");
    for (const name of ["draftView", "revision", "sendContent"]) listUrl.searchParams.delete(name);
    const [internalData, spacesIntegration, sidebar, appUrl, liveDictation, compose, openDraft] = await Promise.all([
      loadMailboxPageData({
        context,
        mailboxId,
        ...request,
        listMode: workspacePreferences.listMode,
        locale,
        // only the v2 reader shows the year of mail, and only while none is open: a deep link to a mail loads it later
        ...(ui === "v2" && !opensMail ? { receivedPerDay: "load" as const, timeZone: dateConfig.timeZone } : {}),
      }),
      getSpacesMailIntegrationAvailability(appAccessAuthority(c)),
      loadMailSidebarData(context),
      coreSettings.get<string>("app.url"),
      getLiveDictationStatus(c.get("accessSubject")),
      composing ? loadMailComposeIntent(c, context, user, mailboxShortId) : undefined,
      draftView
        ? loadMailDraftReader(c, {
            context,
            mailboxId,
            mailboxShortId,
            draftShortId: draftView,
            review: opened,
            list: { label: "", href: `${listUrl.pathname}${listUrl.search}` },
          })
        : null,
    ]);
    if (!internalData.ok) return ssr.error(c, await pageReadStatus(context, mailboxId, internalData.error.status));
    const data = { ...(await projectMailboxPageData(internalData.data)), codeAttention: await codeAttention.settle() };

    const directory = await requestContactDirectory(c);
    const now = new Date().toISOString();
    const workspace = {
      data,
      requestPath: requestPath(c),
      cloudUrl: publicCloudOrigin(appUrl),
      currentUserId: user.id,
      currentUserEmail: user.mail,
      contactDirectory: directory,
      dateConfig,
      now,
      initialPreferences: workspacePreferences,
      initialUserPreferences: userPreferences,
      initialTheme: themePreference === "system" ? null : themePreference,
      calendarIntegrationAvailable: spacesIntegration.invitations,
      liveDictation: liveDictation.available,
      loadsReceivedPerDay: ui === "v2",
      sidebar,
      compose,
      // the way back names the list it leads to, as the reader's does
      ...(openDraft ? { openDraft: { ...openDraft, list: { ...openDraft.list, label: data.listTitle } } } : {}),
    };
    return () => (
      <Layout
        c={c}
        context={{ scope: { type: "mail.mailbox", id: data.mailbox.id } }}
        help={mailPageHelp.mailbox}
        printHint={t.printHint}
        fullPage
        ui={ui}
        workspaceSidebarCollapsible={false}
        title={[{ title: t.breadcrumbStart, href: "/" }, { title: t.breadcrumbMail, href: "/app/mail" }, { title: data.mailbox.name }]}
      >
        {ui === "v2" ? <MailWorkspacePilot {...workspace} /> : <MailWorkspace {...workspace} />}
      </Layout>
    );
  } catch (error) {
    // Use the existing localized error page with its Home link, never zero badges.
    if (error instanceof CountRefreshBusy) return ssr.error(c, 503);
    throw error;
  } finally {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
});
