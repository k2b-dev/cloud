import {
  type AuthContext,
  auth,
  getLocale,
  jsonResponse,
  requiresAdmin,
  resolveDisplayNames,
  respond,
  userFromActor,
  v,
} from "@k2b/cloud/server";
import { accountsAppService, audit } from "@k2b/cloud/services";
import { historyActorLabel } from "@k2b/cloud/shared";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { createPagination, ErrorResponseSchema, PaginationQuerySchema, PaginationResponseSchema, parsePagination } from "@/contracts";
import { auditActors, nameAccountTargets } from "@/frontend/audit/actors";
import { DELETED_PAGE_MAX, DELETED_REASONS, DELETED_SEARCH_MAX } from "@/frontend/deleted-accounts/query";
import { REMINDER_STATUSES, REMINDERS_PAGE_MAX, REMINDERS_SEARCH_MAX } from "@/frontend/reminders/query";

const AuditOutcomeSchema = z.enum(["allowed", "denied", "failed"]);
const AuditActionGroupSchema = z.enum(["service_accounts"]);
const FilterTextSchema = z.string().trim().max(200);

const AuditQuerySchema = z.object({
  ...PaginationQuerySchema.shape,
  search: FilterTextSchema.optional(),
  actor: FilterTextSchema.optional(),
  target: FilterTextSchema.optional(),
  action: FilterTextSchema.optional(),
  actionGroup: AuditActionGroupSchema.optional(),
  serviceAccountId: z.uuid().optional(),
  outcome: AuditOutcomeSchema.optional(),
  provider: z.enum(["local", "ipa"]).optional(),
  days: z.coerce.number().int().positive().max(3650).optional(),
});

const AuditEventSchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  action: z.string(),
  outcome: AuditOutcomeSchema,
  actor: z.object({
    userId: z.string().nullable(),
    uid: z.string().nullable(),
    displayName: z
      .string()
      .optional()
      .describe("Current name of a user actor recorded without `uid`; absent when the account no longer exists."),
    provider: z.string().nullable(),
    roles: z.array(z.string()),
    account: z
      .object({ kind: z.enum(["person", "service_account"]), id: z.string() })
      .optional()
      .describe("The account that acted. Absent in entries written for somebody else, outside a request, or before Cloud recorded it."),
    label: z
      .string()
      .optional()
      .describe("Who acted, as one sentence, such as `anna via Backup script`. Present when a service account acted."),
  }),
  target: z.object({
    type: z.string().nullable(),
    id: z.string().nullable(),
    label: z
      .string()
      .nullable()
      .describe(
        "The name from the entry. For a service account of which the entry holds only the ID, the name it has now, if Cloud knows it.",
      ),
    provider: z.string().nullable(),
  }),
  reason: z.string().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  requestId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});

const AuditListResponseSchema = z.object({
  events: z.array(AuditEventSchema),
  pagination: PaginationResponseSchema,
});

// Project the service result through the response schema. A list needs neither deletion
// metadata nor a reminder's mail address, even when the administrator searches by that address.
const RemindersSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      uid: z.string().nullable(),
      displayName: z.string().nullable(),
      userId: z.string().nullable(),
      avatarHash: z.string().nullable(),
      status: z.string(),
      thresholdDays: z.number(),
      targetExpiryAt: z.string(),
      attemptCount: z.number(),
      lastAttemptAt: z.string().nullable(),
      lastError: z.string().nullable(),
    }),
  ),
  pagination: PaginationResponseSchema,
});

const DeletedAccountsSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      uid: z.string(),
      displayName: z.string().nullable(),
      mail: z.string().nullable(),
      previousProvider: z.string().nullable(),
      previousProfile: z.string().nullable(),
      reason: z.string(),
      deletedAt: z.string(),
    }),
  ),
  pagination: PaginationResponseSchema,
});

const LogAccountsSchema = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string() })),
  pagination: PaginationResponseSchema,
});

export type ReminderEntry = z.infer<typeof RemindersSchema>["items"][number];
export type DeletedAccountEntry = z.infer<typeof DeletedAccountsSchema>["items"][number];

const historyErrors = {
  400: jsonResponse(ErrorResponseSchema, "Invalid filter or page"),
  401: jsonResponse(ErrorResponseSchema, "Authentication required"),
  403: jsonResponse(ErrorResponseSchema, "Admin access required"),
};

const app = new Hono<AuthContext>()
  .use(auth.requireRole("admin"))
  .get(
    "/",
    describeRoute({
      tags: ["Audit"],
      summary: "List account audit events",
      description: "List Accounts audit events with search and server-side filters.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(AuditListResponseSchema, "Paginated audit events"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("query", AuditQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const pagination = parsePagination(query);
      const eventsPage = await audit.list({
        pagination: { page: pagination.page, perPage: pagination.perPage },
        filter: {
          search: query.search,
          actor: query.actor,
          target: query.target,
          action: query.action,
          actionGroup: query.actionGroup,
          serviceAccountId: query.serviceAccountId,
          outcome: query.outcome,
          provider: query.provider,
          days: query.days,
        },
      });
      // Some writers record only the actor's user ID; name those actors in one batch.
      const unnamed = [
        ...new Set(eventsPage.items.flatMap((event) => (event.actor.userId && !event.actor.uid ? [event.actor.userId] : []))),
      ];
      const locale = getLocale(c);
      const [actors, events] = await Promise.all([auditActors(eventsPage.items, locale), nameAccountTargets(eventsPage.items, locale)]);
      const names = new Map(
        (await resolveDisplayNames(unnamed.map((userId) => ({ principal: { type: "user" as const, userId } })))).flatMap((entry) =>
          entry.principal.type === "user" && entry.displayName !== undefined ? [[entry.principal.userId, entry.displayName] as const] : [],
        ),
      );
      return respond(
        c,
        ok({
          events: events.map((event) => {
            const displayName = event.actor.userId && !event.actor.uid ? names.get(event.actor.userId) : undefined;
            const via = actors.get(event.id);
            if (displayName === undefined && !via) return event;
            return {
              ...event,
              actor: {
                ...event.actor,
                ...(displayName === undefined ? {} : { displayName }),
                ...(via ? { label: historyActorLabel(via, locale) } : {}),
              },
            };
          }),
          pagination: createPagination(pagination, eventsPage.total),
        }),
      );
    },
  )
  .get(
    "/service-accounts",
    describeRoute({
      tags: ["Audit"],
      summary: "Find the service account whose events to list",
      description:
        "Search service accounts by name, or name them by ID, for the filter `serviceAccountId`. Includes the accounts of personal API keys and of every shared agent, because their names stand in the log. Accounts of Code and of personal agents are left out.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(LogAccountsSchema, "Service accounts by name"),
        ...historyErrors,
      },
    }),
    v(
      "query",
      PaginationQuerySchema.extend({
        search: FilterTextSchema.optional(),
        ids: z
          .string()
          .transform((ids) => ids.split(","))
          .pipe(z.array(z.uuid()).max(100))
          .optional()
          .describe("Comma-separated IDs"),
      }),
    ),
    async (c) => {
      const user = userFromActor(c.get("actor"));
      if (!user) return respond(c, fail(err.forbidden("Admin access required")));
      const query = c.req.valid("query");
      const pagination = parsePagination(query);
      const result = await accountsAppService.entity.list({
        actor: { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider },
        pagination: { page: pagination.page, perPage: pagination.perPage },
        kinds: ["service_account"],
        serviceAccountKinds: ["user_delegated", "resource_bound", "standalone", "agent"],
        serviceAccountIds: query.ids,
        search: query.search,
        everySharedAgent: true,
      });
      const items = result.items.flatMap((item) => (item.kind === "service_account" ? [item.serviceAccount] : []));
      return respond(c, ok(LogAccountsSchema.parse({ items, pagination: createPagination(pagination, result.total) })));
    },
  )
  .get(
    "/reminders",
    describeRoute({
      tags: ["Audit"],
      summary: "List account expiry reminders",
      description: "Search the reminder history by name, login or email and filter by delivery status.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(RemindersSchema, "Reminder history, newest first"),
        ...historyErrors,
      },
    }),
    v(
      "query",
      PaginationQuerySchema.extend({
        page: z.coerce.number().int().min(1).max(REMINDERS_PAGE_MAX).default(1),
        search: z.string().trim().max(REMINDERS_SEARCH_MAX).optional(),
        status: z.enum(REMINDER_STATUSES).optional(),
      }),
    ),
    async (c) => {
      const query = c.req.valid("query");
      const pagination = parsePagination(query);
      const result = await accountsAppService.lifecycle.reminders.list({
        page: pagination.page,
        perPage: pagination.perPage,
        status: query.status,
        search: query.search,
      });
      return respond(c, ok(RemindersSchema.parse({ items: result.items, pagination: createPagination(pagination, result.total) })));
    },
  )
  .get(
    "/deleted-accounts",
    describeRoute({
      tags: ["Audit"],
      summary: "List account deletions and demotions",
      description: "Search the history by name, login or email and filter by reason. Details of the change stay on the record.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(DeletedAccountsSchema, "Deletions and demotions, newest first"),
        ...historyErrors,
      },
    }),
    v(
      "query",
      PaginationQuerySchema.extend({
        page: z.coerce.number().int().min(1).max(DELETED_PAGE_MAX).default(1),
        search: z.string().trim().max(DELETED_SEARCH_MAX).optional(),
        reason: z.enum(DELETED_REASONS).optional(),
      }),
    ),
    async (c) => {
      const query = c.req.valid("query");
      const pagination = parsePagination(query);
      const result = await accountsAppService.lifecycle.deletedAccounts.list({
        page: pagination.page,
        perPage: pagination.perPage,
        reason: query.reason,
        search: query.search,
      });
      return respond(c, ok(DeletedAccountsSchema.parse({ items: result.items, pagination: createPagination(pagination, result.total) })));
    },
  );

export default app;
