import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import { requestContext } from "../request-context";

import { localizeMailError } from "../service/error-messages";
import { countKeptPerDay, listKeptConversations } from "../service/kept-conversations";
import { publicIds } from "../service/public-resources";
import MailAdminKeptList, { type MailAdminKeptRow } from "./_components/v2/MailAdminKeptList.island";
import { ADMIN_PAGE_SIZE, keptRow } from "./admin-rows";
import { mailAdminSections } from "./admin-sections";
import { mailKeptAdminMessages } from "./kept-admin-messages";

/** Cloud administration › Mail › Kept on v2: every kept conversation of every mailbox, 50 a page, newest keep first. */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const { t } = mailKeptAdminMessages.resolve([locale]);
  const dateConfig = getDateConfig(c);
  const context = requestContext(c);
  const query = (c.req.query("q") ?? "").trim().slice(0, 500);
  const cursor = c.req.query("cursor") || null;
  const [result, perDay] = await Promise.all([
    listKeptConversations(context, { q: query || undefined, cursor: cursor ?? undefined, limit: ADMIN_PAGE_SIZE }),
    countKeptPerDay(context, { timeZone: dateConfig.timeZone }),
  ]);
  if (!result.ok && result.error.code === "FORBIDDEN") return ssr.error(c, 403);
  const page = result.ok ? result.data : null;
  const [mailboxIds, conversationIds] = page
    ? await Promise.all([
        publicIds(
          "mailboxes",
          page.items.map((item) => item.mailboxId),
        ),
        publicIds(
          "conversations",
          page.items.map((item) => item.conversationId),
        ),
      ])
    : [new Map<string, string>(), new Map<string, string>()];
  const rows: MailAdminKeptRow[] = (page?.items ?? []).flatMap((item) => {
    const mailboxId = mailboxIds.get(item.mailboxId);
    const conversationId = conversationIds.get(item.conversationId);
    if (!mailboxId || !conversationId) return [];
    return [keptRow({ ...item, mailboxId, conversationId }, locale, dateConfig)];
  });

  return () => (
    <AdminLayout c={c} title={t.title} ui="v2">
      <MailAdminKeptList
        nav={adminNavigation(c, mailAdminSections(locale, "kept"))}
        rows={rows}
        dateConfig={dateConfig}
        total={page?.total ?? null}
        // the keeps per day of the last 30 days, oldest first; `null` when the count could not load
        perDay={perDay.ok ? perDay.data.map((day) => day.count) : null}
        failure={result.ok ? null : `${t.loadFailed}: ${localizeMailError(result.error, locale).message}`}
        query={query}
        cursor={cursor}
        nextCursor={page?.nextCursor ?? null}
      />
    </AdminLayout>
  );
});
