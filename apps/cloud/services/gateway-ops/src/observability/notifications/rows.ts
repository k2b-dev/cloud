import { listApps } from "@k2b/cloud";
import { formatDateTime } from "@k2b/cloud/shared";
import type { DateContext } from "@k2b/stdlib";
import { type LegacyState, NOTIFICATIONS_PER_PAGE, type RegistryState } from "./query";
import { notificationsService } from "./service";

export const notificationApps = async () =>
  (await listApps().catch(() => [])).map((app) => ({
    id: app.id,
    label: app.name || app.id,
    icon: app.icon?.replace(/^ti\s+(ti-)?/, "") || "apps",
  }));

export const definitionRows = async (
  page: number,
  state: Pick<RegistryState, "search" | "filters">,
  apps: Awaited<ReturnType<typeof notificationApps>>,
  dateConfig: DateContext,
) => {
  const byId = new Map(apps.map((app) => [app.id, app]));
  const appOf = (id: string) => byId.get(id) ?? { id, label: id, icon: "apps" };
  const number = (value: number) => value.toLocaleString(dateConfig.locale);
  const result = await notificationsService.registry.list({
    page,
    perPage: NOTIFICATIONS_PER_PAGE,
    filter: {
      search: state.search,
      appIds: state.filters.app ?? [],
      active: state.filters.status ? state.filters.status === "active" : undefined,
    },
  });
  return {
    page,
    total: result.total,
    items: result.items.map((item) => ({
      id: item.id,
      label: item.label,
      description: item.description,
      kind: item.kind,
      app: appOf(item.appId),
      recipientKind: item.recipientKind,
      recommended: item.recommendedChannels,
      required: item.requiredChannels,
      events: number(item.eventCount7d),
      failures: item.failedDeliveryCount7d,
      lastSeen: item.lastSeenAt ? formatDateTime(item.lastSeenAt, dateConfig) : "—",
      active: item.active,
    })),
  };
};

/** Only a separate, authorized detail read supplies the message body. */
export const legacyRows = async (
  page: number,
  state: Pick<LegacyState, "search" | "filters">,
  access: { isAdmin: boolean; sentBy: string },
  dateConfig: DateContext,
) => {
  const paging = { page, perPage: NOTIFICATIONS_PER_PAGE, offset: (page - 1) * NOTIFICATIONS_PER_PAGE };
  const result = await notificationsService.notification.list({
    pagination: paging,
    access: { ...access, search: state.search, status: state.filters.status },
  });
  return {
    page,
    total: result.total,
    items: result.items.map((item) => ({
      id: item.id,
      status: item.status,
      recipient: item.recipient,
      subject: item.subject,
      sentBy: item.sentByName ?? null,
      created: formatDateTime(item.createdAt, dateConfig),
      error: item.error ?? null,
    })),
  };
};
