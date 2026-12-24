import { type AuthContext, auth, getDateConfig, getLocale } from "@k2b/cloud/server";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { dates } from "@k2b/stdlib";
import { ssr } from "../config";
import { requestContactDirectoryConfig } from "../contact-directory-settings";
import { contactDirectory, operations, storageObservability } from "../service";
import { localizeMailError } from "../service/error-messages";
import MailAdminMailboxes from "./_components/v2/MailAdminMailboxes.island";
import { ADMIN_PAGE_SIZE, formatBytes, mailboxRows } from "./admin-rows";
import { mailAdminSections } from "./admin-sections";
import { mailPageMessages } from "./pages-messages";

/** Cloud administration › Mail › Mailboxes on v2: health, access and storage of every mailbox, without message content. */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const { t } = mailPageMessages.resolve([locale]);
  const dateConfig = getDateConfig(c);
  const authority = auth.getAuthority(c);
  const context = {
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    authority,
    requestId: c.req.header("x-request-id") ?? null,
  };
  const query = (c.req.query("q") ?? "").trim().slice(0, 200);
  const cursor = c.req.query("cursor") || undefined;
  const [storageResult, operationsResult, contactDirectoryResult] = await Promise.all([
    storageObservability.getMailStorageSummary(context),
    operations.getPlatformMailOperations(context, { q: query || undefined, cursor, limit: ADMIN_PAGE_SIZE }),
    contactDirectory.loadContactDirectoryAdmin(context, requestContactDirectoryConfig(c), locale),
  ]);
  const loadErrors = [
    !operationsResult.ok ? operationsResult.error : null,
    !storageResult.ok ? storageResult.error : null,
    !contactDirectoryResult.ok ? contactDirectoryResult.error : null,
  ].filter((error): error is NonNullable<typeof error> => error !== null);
  if (loadErrors.some((error) => error.code === "FORBIDDEN")) return ssr.error(c, 403);

  const storage = storageResult.ok ? storageResult.data : null;
  const logicalStorage = storage?.mailboxes.reduce((total, mailbox) => total + mailbox.logicalTotalBytes, 0) ?? null;
  const operationsData = operationsResult.ok ? operationsResult.data : null;
  const rows = mailboxRows(operationsData?.mailboxes ?? [], locale, dateConfig);

  return () => (
    <AdminLayout c={c} title={t.adminMailboxes} ui="v2">
      <MailAdminMailboxes
        nav={adminNavigation(c, mailAdminSections(locale, "mailboxes"))}
        rows={rows}
        dateConfig={dateConfig}
        cursor={cursor ?? null}
        figures={{
          mailboxes: operationsData?.mailboxCount ?? null,
          withoutAdministrator: operationsData?.withoutAdministratorCount ?? null,
          attention: operationsData?.attentionCount ?? null,
          storage:
            logicalStorage === null
              ? null
              : {
                  value: formatBytes(logicalStorage, locale),
                  meta: storage?.calculatedAt
                    ? t.updated({ value: dates.formatDateTimeRelative(storage.calculatedAt, dateConfig) })
                    : t.notReconciled,
                },
        }}
        contactDirectory={contactDirectoryResult.ok ? contactDirectoryResult.data : null}
        failure={loadErrors.length ? [...new Set(loadErrors.map((error) => localizeMailError(error, locale).message))].join(" ") : null}
        query={query}
        nextCursor={operationsData?.nextCursor ?? null}
      />
    </AdminLayout>
  );
});
