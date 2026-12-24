import { listApps } from "@k2b/cloud";
import type { CapabilityExecution } from "@k2b/cloud/capabilities/store";
import { resolveDisplayNames } from "@k2b/cloud/server";
import { formatDateTime, formatDurationMs, principalLabel } from "@k2b/cloud/shared";
import type { DateContext } from "@k2b/stdlib";
import { statusLabel } from "./labels";
import { capabilityOpsMessages } from "./ops-messages";
import { ORIGIN_ICON, SLOW_DURATION_MS } from "./presentation";

export async function executionApps() {
  const apps = new Map((await listApps().catch(() => [])).map((app) => [app.id, app]));
  return (id: string) => {
    const app = apps.get(id);
    return { id, label: app?.name || id, icon: app?.icon?.replace(/^ti\s+(ti-)?/, "") || "apps" };
  };
}

/** Resolve people once per page. Only the detail view needs input, output and correlation metadata. */
export async function executionRows(
  rows: CapabilityExecution[],
  appOf: Awaited<ReturnType<typeof executionApps>>,
  locale: string,
  dateConfig: DateContext,
  filterUser?: string,
) {
  const { t } = capabilityOpsMessages.resolve([locale]);
  const userIds = new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])));
  if (filterUser) userIds.add(filterUser);
  const names = new Map<string, string | undefined>();
  if (userIds.size) {
    const users = await resolveDisplayNames(Array.from(userIds, (userId) => ({ principal: { type: "user" as const, userId } })));
    for (const entry of users) names.set(entry.principal.userId, entry.displayName);
  }
  const userLabel = (userId: string) => principalLabel({ principal: { type: "user", userId }, displayName: names.get(userId) }, locale);
  const originLabel = { assistant: t.originAssistant, mcp: t.originMcp, http: t.originHttp, app: t.originApp, choice: t.originChoice };
  return {
    filterLabel: filterUser ? userLabel(filterUser) : null,
    items: rows.map((row) => ({
      id: row.id,
      requestId: row.requestId,
      app: appOf(row.appId),
      capability: row.capability,
      origin: { label: originLabel[row.origin], icon: ORIGIN_ICON[row.origin].replace(/^ti\s+(ti-)?/, "") },
      status: row.status,
      statusLabel: statusLabel(row.status, t),
      destructive: row.destructive,
      kind: row.kind === "action" ? t.kindAction : t.kindQuery,
      duration: formatDurationMs(row.durationMs, { locale }),
      slow: row.durationMs > SLOW_DURATION_MS,
      started: formatDateTime(row.startedAt, dateConfig),
      user: row.userId ? { id: row.userId, label: userLabel(row.userId) } : null,
    })),
  };
}
