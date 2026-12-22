import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import { requestContext } from "../request-context";
import { mailSecurityPageQuerySchema } from "../security-contracts";
import { security } from "../service";
import { localizeMailError } from "../service/error-messages";
import { publicIds, requirePublicId } from "../service/public-resources";
import MailAdminSecurity, { type SecuritySearches, type SecurityView } from "./_components/v2/MailAdminSecurity.island";
import { ADMIN_PAGE_SIZE, reportRows, ruleRows, securityBatch } from "./admin-rows";
import { mailAdminSections } from "./admin-sections";
import { mailPageMessages } from "./pages-messages";

/**
 * Cloud administration › Mail › Security on v2: reports, rules and protected identities, one tab each (`?view=`), each
 * with its own search in the address as before (`reports`, `rules`, `identities`). Message bodies stay out.
 */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const { t } = mailPageMessages.resolve([locale]);
  const view: SecurityView = c.req.query("view") === "rules" ? "rules" : c.req.query("view") === "identities" ? "identities" : "reports";
  const searches: SecuritySearches = {
    reports: (c.req.query("reports") ?? "").trim().slice(0, 500),
    rules: (c.req.query("rules") ?? "").trim().slice(0, 500),
    identities: (c.req.query("identities") ?? "").trim().slice(0, 500),
  };
  const context = requestContext(c);
  const dateConfig = getDateConfig(c);
  const q = searches[view];
  const open = c.req.query("open") || undefined;
  const start = mailSecurityPageQuerySchema.shape.offset.catch(0).parse(c.req.query("offset")) ?? 0;
  const [overview, settingsResult, perDayResult] = await Promise.all([
    security.adminOverview(context, { view, q, open }),
    security.getSettings(context),
    security.countReportsPerDay(context, { timeZone: dateConfig.timeZone }),
  ]);
  if (!overview.ok) return ssr.error(c, overview.error.code === "FORBIDDEN" ? 403 : 500);
  const counts = overview.data;
  const offset = counts.position === null ? start : Math.floor(counts.position / ADMIN_PAGE_SIZE) * ADMIN_PAGE_SIZE;
  const query = { q, offset, limit: ADMIN_PAGE_SIZE + 1 };
  // Only the active tab needs full rows. The extra entry tells the browser whether to continue.
  const reports = view === "reports" ? await security.listReports(context, query) : null;
  const policies = view === "rules" ? await security.listPolicies(context, query) : null;
  const identities = view === "identities" ? await security.listProtectedIdentities(context, query) : null;
  const active = reports ?? policies ?? identities;
  if (active && !active.ok && active.error.code === "FORBIDDEN") return ssr.error(c, 403);
  const initialReports = securityBatch(reports?.ok ? reports.data : [], offset);
  const mailboxIds = await publicIds(
    "mailboxes",
    initialReports.rows.map((row) => row.mailboxId),
  );
  const visibleReports = initialReports.rows.map((row) => ({ ...row, mailboxId: requirePublicId(mailboxIds, row.mailboxId) }));
  const initialRules = securityBatch(policies?.ok ? policies.data : [], offset);
  const initialIdentities = securityBatch(identities?.ok ? identities.data : [], offset);

  return () => (
    <AdminLayout c={c} title={t.securityTitle} ui="v2">
      <MailAdminSecurity
        nav={adminNavigation(c, mailAdminSections(locale, "security"))}
        view={view}
        searches={searches}
        reportsPerDay={perDayResult.ok ? perDayResult.data.map((day) => day.count) : null}
        offset={offset}
        nextCursor={initialReports.nextCursor ?? initialRules.nextCursor ?? initialIdentities.nextCursor}
        figures={{
          open: counts.open,
          blocking: counts.blocking,
          trusted: counts.trusted,
          paused: counts.paused,
          identities: counts.protected,
        }}
        reports={
          reports && !reports.ok
            ? { failed: `${t.couldNotLoadReports}: ${localizeMailError(reports.error, locale).message}` }
            : { rows: reportRows(visibleReports, locale, dateConfig), total: counts.reports }
        }
        rules={
          policies && !policies.ok
            ? { failed: `${t.couldNotLoadRules}: ${localizeMailError(policies.error, locale).message}` }
            : { rows: ruleRows(initialRules.rows, locale), total: counts.rules }
        }
        identities={
          identities && !identities.ok
            ? { failed: `${t.couldNotLoadIdentities}: ${localizeMailError(identities.error, locale).message}` }
            : { rows: initialIdentities.rows, total: counts.identities }
        }
        trustedAuthservIds={settingsResult.ok ? settingsResult.data.trustedAuthservIds : null}
        open={open ?? null}
        dateConfig={dateConfig}
      />
    </AdminLayout>
  );
});
