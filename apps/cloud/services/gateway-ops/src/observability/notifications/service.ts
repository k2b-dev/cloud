import {
  authorizedId,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  type RequestAuthority,
  requestCaller,
} from "@k2b/cloud/server";
import { notifications } from "@k2b/cloud/services";
import { err, fail, ok, type PageParams, type Paginated, paginate, tryCatch } from "@k2b/stdlib";

type NotificationItem = Awaited<ReturnType<typeof notifications.list>>["notifications"][number];
type NotificationStatus = NotificationItem["status"];

/**
 * Translates notification mutation errors into stable API error variants.
 */
const mapNotificationMutationError = (failure: { code: string; error: string }) =>
  failure.code === "not_found" ? err.notFound("Notification") : err.badInput(failure.error);

type NotificationRequest = { id: string; authority: RequestAuthority; signal?: AbortSignal };

// IDs and senders are immutable. Reuse the message loaded for detail and preserve 404 versus 403.
const senders = defineFactLoader<string, string | null, NotificationItem>({
  name: "gateway-ops.notification",
  load: async (_scope, ids, _db, message) => new Map(ids.filter((id) => id === message.id).map((id) => [id, message.sentBy])),
});
const messageRule = defineRule({
  name: "gateway-ops.notification",
  loader: senders,
  decide: (sender, authority) => {
    const { person } = requestCaller(authority);
    if (!person || authority.accessSubject.type !== "user" || authority.accessSubject.userId !== person.id) return "none";
    if (person.roles.includes("admin")) return "admin";
    return sender === person.id ? "write" : "none";
  },
});

async function authorizeMessage({ id, authority, signal }: NotificationRequest, minimum: "read" | "write") {
  const message = await notifications.getById(id);
  if (!message || message.id !== id.toLowerCase()) return fail(err.notFound("Notification"));
  const permissions = createPermissionContext(authority, { entry: message, signal, app: "gateway-ops" });
  const proof = await permissions.require(messageRule, message.id, minimum, err.forbidden("Access denied"));
  if (!proof.ok) return proof;
  return ok({ message, id: authorizedId(proof.data, messageRule, minimum), permissions });
}

export const notificationsService = {
  delivery: notifications.observability.deliveries,
  registry: notifications.observability.registry,
  facets: notifications.observability.facets,
  notification: {
    list: async (config: {
      pagination?: PageParams;
      access: { sentBy: string; isAdmin: boolean; search?: string; status?: NotificationStatus };
    }): Promise<Paginated<NotificationItem>> => {
      const { page, perPage, offset } = paginate(config.pagination);
      const result = await notifications.list(
        { page, perPage, offset },
        {
          sentBy: config.access.sentBy,
          isAdmin: config.access.isAdmin,
          search: config.access.search,
          status: config.access.status,
        },
      );
      return {
        items: result.notifications,
        page,
        perPage,
        total: result.total,
        hasNext: page * perPage < result.total,
      };
    },
    get: async (config: NotificationRequest) => {
      const result = await authorizeMessage(config, "read");
      return result.ok ? ok(result.data.message) : result;
    },
    summary: async (config: { access: { sentBy: string; isAdmin: boolean }; days?: number }) =>
      notifications.getStatusSummary({
        sentBy: config.access.sentBy,
        isAdmin: config.access.isAdmin,
        days: config.days,
      }),
    searchSummary: async (config: { access: { sentBy: string; isAdmin: boolean }; search: string }) =>
      notifications.getSearchSummary({
        sentBy: config.access.sentBy,
        isAdmin: config.access.isAdmin,
        search: config.search,
      }),
    resend: async (config: NotificationRequest) => {
      const access = await authorizeMessage(config, "write");
      if (!access.ok) return access;
      const result = await notifications.resend(access.data.id);
      if (!result.ok) return fail(mapNotificationMutationError(result));
      return ok();
    },
    update: async (
      config: NotificationRequest & {
        data: { subject?: string; content?: string; recipient?: string };
      },
    ) => {
      const access = await authorizeMessage(config, "write");
      if (!access.ok) return access;
      const result = await notifications.update(access.data.id, config.data, {
        isAdmin: (await access.data.permissions.require(messageRule, access.data.id, "admin")).ok,
      });
      if (!result.ok) return fail(mapNotificationMutationError(result));
      return ok();
    },
  },
  system: {
    pendingCount: async () => notifications.getPendingSystemCount(),
    sendAllPending: async () =>
      tryCatch(
        () => notifications.sendAllPendingSystem(),
        (error) => err.internal(error instanceof Error ? error.message : String(error)),
      ),
  },
};

export type NotificationsService = typeof notificationsService;
