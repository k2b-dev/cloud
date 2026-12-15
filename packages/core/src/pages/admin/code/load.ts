import type { CodeAdminCounts } from "@k2b/cloud/ssr/code-admin-counts";
import { type CodeContext, CodeDataError } from "../../../code/access";
import {
  type CodeAdminApprovalDetail,
  listCodeAdminApprovals,
  listCodeAdminCleanup,
  listCodeAdminCodes,
  listCodeAdminDecided,
  readCodeAdminApproval,
  readCodeAdminCode,
  readCodeAdminEffective,
  readCodeAdminPolicy,
  readCodeAdminPolicyHistoryPage,
  readCodeAdminRecentPolicyChanges,
  readCodeAdminRunners,
  readCodeAdminSummary,
} from "../../../code/admin";
import { listUnusedCodeDatabases } from "../../../code/database-retention";
import { listCodePageReports } from "../../../code/page-reports";
import { createCodeResourceContext } from "../../../code/permissions";
import { CODE_SETTINGS } from "../../../code/settings";
import { buildEntries } from "../settings/entries";
import { automationList, CODE_LIMIT_KEYS, type CodeAreaQuery, codeAreaSection } from "./area";
import { type CodeAreaData, ok } from "./data";

/** Load a part; a failure becomes that part's error state instead of failing the page. */
const attempt = async <T>(load: () => Promise<T>): Promise<T | "failed" | "missing"> => {
  try {
    return await load();
  } catch (error) {
    if (error instanceof CodeDataError && error.code === "NOT_FOUND") return "missing";
    if (error instanceof CodeDataError && error.code === "FORBIDDEN") throw error;
    console.error("[admin/code] load failed", error);
    return "failed";
  }
};

/**
 * The one server load of Administration › Code for the address's section: the area's counts and the parts the open
 * section shows, nothing else. A missing Code policy admin authority throws `CodeDataError("FORBIDDEN")`.
 */
export async function loadCodeArea(input: {
  query: CodeAreaQuery;
  context: CodeContext;
  locale: string;
  /** The admin counts the request already read for the admin bar. */
  counts?: CodeAdminCounts;
}): Promise<CodeAreaData> {
  const { query, context, locale } = input;
  const sec = codeAreaSection(query);
  const summary = await attempt(() => readCodeAdminSummary(context, input.counts));
  const limitKeys = [...CODE_LIMIT_KEYS, ...Object.keys(CODE_SETTINGS).filter((key) => !CODE_LIMIT_KEYS.some((limit) => limit === key))];
  const approval: CodeAreaData["approval"] =
    sec === "approvals" && query.id ? await attempt(() => readCodeAdminApproval(query.id ?? "", context)) : null;
  // Read only the original list, even when the detail switches between an automation and its review.
  const list = automationList(query, ok<CodeAdminApprovalDetail>(approval) && approval.status !== "pending");
  const decidedList = list.tab === "decided";
  const automations = sec === "code" || sec === "approvals";
  return {
    summary,
    approvals:
      list.sec === "approvals" && automations && !decidedList
        ? await attempt(() => listCodeAdminApprovals(context, { cursor: query.after, q: query.q }))
        : null,
    decided:
      list.sec === "approvals" && automations && decidedList
        ? await attempt(() => listCodeAdminDecided(context, { cursor: query.after, q: query.q }))
        : null,
    approval,
    codes:
      automations && list.sec === "code"
        ? await attempt(() =>
            listCodeAdminCodes(
              { reported: query.view === "reports", status: query.status, app: query.app, q: query.q, cursor: query.after },
              context,
            ),
          )
        : null,
    code:
      sec === "code" && query.id ? await attempt(async () => readCodeAdminCode(query.id ?? "", createCodeResourceContext(context))) : null,
    reports: sec === "code" && query.id ? await attempt(() => listCodePageReports({ codeId: query.id ?? "" }, context)) : null,
    policy: sec === "policy" || sec === "groups" ? await attempt(() => readCodeAdminPolicy(context)) : null,
    effective: sec === "effective" && query.id ? await attempt(() => readCodeAdminEffective(query.id ?? "", context)) : null,
    history:
      sec === "history"
        ? await attempt(() => readCodeAdminPolicyHistoryPage(context, { page: Number(query.after ?? 1) }))
        : // the policy names its three most recent changes beside it (mockup "Zuletzt geändert")
          sec === "policy"
          ? await attempt(async () => ({ items: await readCodeAdminRecentPolicyChanges(context), nextPage: null }))
          : null,
    databases: sec === "databases" ? await attempt(() => listUnusedCodeDatabases(context, query.after)) : null,
    cleanup: sec === "cleanup" ? await attempt(() => listCodeAdminCleanup(context, { cursor: query.after })) : null,
    runners: sec === "runners" ? await attempt(() => readCodeAdminRunners(context)) : null,
    limits:
      sec === "limits"
        ? await attempt(async () => {
            // The registry read already resolves every group; select both Core and platform limits from it once.
            const entries = await buildEntries(undefined, locale);
            return limitKeys.flatMap((key) => entries.filter((entry) => entry.key === key));
          })
        : null,
  };
}
