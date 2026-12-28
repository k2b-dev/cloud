import { type CloudCliText, cliAmbiguityText, localizeCloudCliText } from "@k2b/cloud/cli";
import { AccessMemberSchema, PaginationQuerySchema, parsePagination, toAccessMember } from "@k2b/cloud/contracts";
import {
  type AccessSubject,
  type AuthContext,
  auth,
  expectUserBackedActor,
  getDateConfig,
  getLocale,
  getTimeZone,
  hasPermission,
  jsonResponse,
  middleware,
  rateLimit,
  requiresAuth,
  respond,
  userFromActor,
  v,
} from "@k2b/cloud/server";
import { serviceAccountUsesOwnGrants } from "@k2b/cloud/services";
import { ImageMetadataError } from "@k2b/cloud/services/image-metadata";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import type { MutationResult, PermissionLevel, Space, User } from "@/contracts";
import {
  AccessEntrySchema,
  CalendarItemSchema,
  CalendarQuerySchema,
  CreateColumnSchema,
  CreateCommentSchema,
  CreateItemSchema,
  CreateItemTemplateSchema,
  CreateSpaceSchema,
  CreateTagSchema,
  CreateTaskChecklistEntrySchema,
  CreateWormholeSchema,
  ErrorResponseSchema,
  GrantAccessSchema,
  ItemFilterResponseSchema,
  ItemFilterSchema,
  ItemTemplateDraftQuerySchema,
  ItemTemplateDraftSchema,
  ItemTemplateKindSchema,
  isPlayableVideoType,
  MAX_ITEM_TEMPLATES_PER_KIND,
  MAX_TASK_ATTACHMENT_SIZE_BYTES,
  MessageResponseSchema,
  MoveItemSchema,
  OverlapItemSchema,
  OverlapQuerySchema,
  ReactionEmojiSchema,
  ReorderColumnsSchema,
  ReorderWormholesSchema,
  ResourceShortIdSchema,
  SetCompletedSchema,
  SpaceActivityRowSchema,
  SpaceAssignableUserSchema,
  SpaceColumnSchema,
  SpaceCommentSchema,
  SpaceDetailSchema,
  SpaceGitHubTokenInputSchema,
  SpaceItemAttachmentSchema,
  SpaceItemLinkInputSchema,
  SpaceItemLinkSchema,
  SpaceItemReactionsResponseSchema,
  SpaceItemResourceReferenceInputSchema,
  SpaceItemResourceReferenceSchema,
  SpaceItemSchema,
  SpaceItemTemplateSchema,
  SpaceSchema,
  SpaceTagSchema,
  SpaceTaskChecklistEntrySchema,
  SpaceTaskDependencyInputSchema,
  SpaceTaskDependencySchema,
  SpaceTaskDependentSchema,
  type SpaceVirtualColumnKind,
  SpaceVirtualColumnKindSchema,
  SpaceVirtualColumnSchema,
  SpaceWormholeDestinationSchema,
  SpaceWormholeSchema,
  SplitRecurringItemSchema,
  TransferItemSchema,
  UpdateAccessSchema,
  UpdateColumnSchema,
  UpdateCommentSchema,
  UpdateItemSchema,
  UpdateItemTemplateSchema,
  UpdateSpaceSchema,
  UpdateTagSchema,
  UpdateTaskChecklistEntrySchema,
  UpdateWormholeSchema,
  WormholeTransferResultSchema,
} from "@/contracts";
import { SpaceApiKeySchema, SpaceSettingsContextSchema } from "@/settings-context";
import { readAdminActivity } from "../admin-activity";
import {
  CalendarEventsResponseSchema,
  CalendarRangeSchema,
  CalendarSourcesResponseSchema,
  CalendarViewQuerySchema,
  parseCalendarSelections,
} from "../calendar-contracts";
import { app as spacesApp } from "../config";
import { parseCalendarView } from "../frontend/[id]/_components/calendar/filter";
import { CALENDAR_MAX_DAYS, isBlockLoadingCalendarView } from "../frontend/[id]/_components/calendar/range";
import { loadSpaceSettingsContext } from "../frontend/[id]/_components/edit/settings-state";
import { parseSpaceSettings } from "../frontend/[id]/_components/settings/SpaceSettingsStore";
import { SIDEBAR_SPACES } from "../frontend/[id]/_components/sidebar/spaces-navigation";
import { loadSpaceItemDetail, loadSpacesViewSnapshot } from "../frontend/[id]/_components/workspace/workspace-state";
import {
  parseSpacesWorkspaceHref,
  SpaceCommentPageSchema,
  SpaceItemDetailSchema,
  SpacesViewSnapshotSchema,
} from "../frontend/[id]/_components/workspace/workspace-types";
import { CreateEventInvitationDraftInputSchema, EventInvitationContextSchema, EventInvitationDraftSchema } from "../integration";
import { OverviewSidebarSchema, OverviewViewSchema, OverviewWorkSchema } from "../overview-contracts";
import { openSpace, type SpaceMinimum, spaceMember, spaceRequest } from "../permissions";
import { myTasksMessages } from "../pwa/messages";
import { RecurrenceRemovalSchema, RemoveRecurrenceSchema } from "../recurrence-contracts";
import { spacesService } from "../service";
import { isSpaceResourceId, permissionFromScopes, SPACE_RESOURCE_TYPE, SPACES_APP_ID } from "../service/access";
import { InvalidActivityCursorError } from "../service/activity";
import { authorizedSpace } from "../service/authorized-space";
import { resolveByteRange } from "../service/byte-range";
import { addressOwner, withOwnAddresses } from "../service/calendar-address";
import { loadCalendarEvents, loadCalendarSources } from "../service/calendar-view";
import type { BoardOrderEntry } from "../service/columns";
import type { CommentAuthor } from "../service/comments";
import { spacesLive } from "../service/live";
import { spacesLiveChannels } from "../service/live-channels";
import { isMailInvitationIntegrationAvailable } from "../service/mail-integration";
import { type SpacesMessages, spacesApiErrorMessage, spacesMessages } from "../service/messages";
import { loadOverviewCounts, loadOverviewWork, loadSpacesSidebar } from "../service/overview";
import { publicOrigin } from "../service/public-origin";
import {
  projectCalendarItems,
  projectColumns,
  projectComments,
  projectItemListResult,
  projectItems,
  projectOverlapItems,
  projectSpaceDetail,
  projectSpaces,
  projectTags,
  projectTaskDependencies,
  projectTaskDependents,
  projectTemplates,
  projectWormholeDestinations,
  projectWormholes,
  projectWormholeTargets,
  resolvePublicId,
  resolvePublicIds,
  resolveSpacePublicIds,
} from "../service/public-resources";
import type { ReactionViewer } from "../service/reactions";
import * as taskWork from "../service/task-work";
import { WORMHOLE_DESTINATION_PAGE } from "../service/wormholes";
import { isTaskOverdue } from "../task-overdue";
import { ClaimTaskSchema, ProgressTaskSchema, ReleaseTaskSchema, TaskWorkSchema } from "../work-contracts";
import legacyLiveRoutes from "../ws";

// ==========================
// Spaces API
// ==========================

const SpaceListSchema = z.array(SpaceSchema);
const SpaceItemTemplateListSchema = z.array(SpaceItemTemplateSchema);
const TemplateListQuerySchema = z.object({ kind: ItemTemplateKindSchema.optional() });
/** Candidates listed by an ambiguous title; the item filter's page size bounds them. */
const MAX_RESOLVE_CANDIDATES = 100;
const ResolveQuerySchema = z.object({
  space: z.string().min(1).max(100).describe("Space ID or exact name"),
  title: z.string().min(1).max(200).optional().describe("Exact item title"),
});
const ResolveResultSchema = z.object({ space: SpaceSchema, item: SpaceItemSchema.nullable() });
const SpaceItemListSchema = z.array(SpaceItemSchema);
const SpaceCommentListSchema = z.array(SpaceCommentSchema);
const SpaceItemResourceReferenceListSchema = z.array(SpaceItemResourceReferenceSchema);
const SpaceItemAttachmentListSchema = z.array(SpaceItemAttachmentSchema);
const SpaceTaskDependencyListSchema = z.array(SpaceTaskDependencySchema);
const SpaceTaskChecklistEntryListSchema = z.array(SpaceTaskChecklistEntrySchema);
const ChecklistEntryDeleteResultSchema = z.object({ deleted: z.boolean() }).strict();
const SpaceTaskDependentListSchema = z.array(SpaceTaskDependentSchema);
const ResourceReferenceDeleteSchema = z.object({ ref: SpaceItemResourceReferenceInputSchema.shape.ref }).strict();
const ResourceReferenceDeleteResultSchema = z.object({ deleted: z.boolean() }).strict();
const SpaceItemLinkListSchema = z.array(SpaceItemLinkSchema);
const ItemLinkDeleteSchema = z.object({ url: SpaceItemLinkInputSchema.shape.url }).strict();
const GitHubTokenStateSchema = z.object({ configured: z.boolean() }).strict();
const SpaceAssignableUserListSchema = z.array(SpaceAssignableUserSchema);
const SpaceWormholeListSchema = z.array(SpaceWormholeSchema);
const SpaceVirtualColumnListSchema = z.array(SpaceVirtualColumnSchema);
const VirtualColumnParamSchema = z.object({ id: z.string(), kind: SpaceVirtualColumnKindSchema });
const isVirtualColumnKind = (id: string): id is SpaceVirtualColumnKind => SpaceVirtualColumnKindSchema.safeParse(id).success;
const SpaceWormholeDestinationListSchema = z.array(SpaceWormholeDestinationSchema);
const AssignableUsersQuerySchema = z.object({
  search: z.string().optional(),
  exclude_user_ids: z.string().optional(),
  kind: z.enum(["user", "service_account"]).optional().describe("List only people or only service accounts"),
});
const RecurringOccurrenceQuerySchema = z.object({
  recurrence_id: z.string().datetime().optional(),
});
const CommentPageQuerySchema = RecurringOccurrenceQuerySchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(50),
});
const OverviewActivityQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const WorkspaceViewQuerySchema = z
  .object({
    href: z.string().min(1).max(3000),
    from: z.string().datetime().optional().describe("Every calendar view but the year: start of the days to load (ISO)"),
    to: z.string().datetime().optional().describe("Every calendar view but the year: end of the days to load, exclusive (ISO)"),
    includeTray: z
      .enum(["true", "false"])
      .default("true")
      .describe("Day view only: `false` leaves out the tray, such as for a week loaded while the reader scrolls"),
  })
  .refine((query) => (query.from === undefined) === (query.to === undefined), {
    message: "Pass both from and to, or neither",
    path: ["to"],
  })
  .refine((query) => !query.from || !query.to || Date.parse(query.to) > Date.parse(query.from), {
    message: "End time must be after start time",
    path: ["to"],
  })
  .refine((query) => !query.from || !query.to || Date.parse(query.to) - Date.parse(query.from) <= CALENDAR_MAX_DAYS * 86_400_000, {
    message: `A range spans at most ${CALENDAR_MAX_DAYS} days`,
    path: ["to"],
  });
const OverviewSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(300),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const OverviewSpacesQuerySchema = z.object({
  q: z.string().trim().min(1).max(300).describe("Words in the Space's name or description"),
  write: z.enum(["true", "false"]).default("false").describe("`true` finds only the Spaces you may add tasks to"),
});
const OverviewSpacesSchema = z.object({
  spaces: z
    .array(z.object({ id: z.string(), name: z.string(), color: z.string(), canWrite: z.boolean() }))
    .describe("The first Spaces that match, by name"),
  more: z.number().int().min(0).describe("How many further Spaces match"),
});
const SpaceActivitySchema = z.object({
  id: z.string(),
  space: z.object({ id: z.string(), name: z.string(), color: z.string() }),
  item: z.object({ id: z.string(), title: z.string() }).nullable(),
  actor: z.object({
    kind: z.enum(["user", "service_account", "system"]),
    id: z.string().nullable(),
    displayName: z.string(),
    avatarHash: z.string().nullable(),
  }),
  action: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  occurrenceCount: z.number().int(),
  createdAt: z.string(),
  lastOccurredAt: z.string(),
});

const localizeApiResponse = async (c: Context, next: () => Promise<void>) => {
  await next();
  if (c.res.status < 400) return;
  if (!c.res.headers.get("content-type")?.includes("application/json")) return;
  // Handlers that already rendered their message in the request locale mark it.
  if (c.res.headers.has("content-language")) return;
  const parsed: unknown = await c.res
    .clone()
    .json()
    .catch(() => null);
  if (!parsed || typeof parsed !== "object" || !("message" in parsed) || typeof parsed.message !== "string") return;
  if ("code" in parsed && parsed.code === "LAST_MANAGER") return;
  const message = spacesApiErrorMessage(c.res.status, getLocale(c), parsed.message);
  if (message === parsed.message) return;
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  c.res = new Response(JSON.stringify({ ...parsed, message }), {
    status: c.res.status,
    statusText: c.res.statusText,
    headers,
  });
};

const attachmentTooLarge = (c: Context) =>
  respond(c, {
    ok: false,
    error: spacesMessages(getLocale(c)).fileTooLarge({ megabytes: Math.round(MAX_TASK_ATTACHMENT_SIZE_BYTES / 1024 / 1024) }),
    status: 413,
  });

const CreateSpaceApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  expiresAt: z.string().datetime().nullable().optional(),
  permission: z.enum(["read", "write", "admin"]).default("read"),
});

const CreateSpaceApiKeyResponseSchema = z.object({
  credential: SpaceApiKeySchema,
  token: z.string(),
});

const parseCsv = (value?: string) =>
  value
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean) ?? [];

const parseUuidCsv = (value: string | undefined, label: string): Result<string[]> => {
  const ids = parseCsv(value);
  if (ids.length === 0) return ok([]);
  const parsed = z.array(z.uuid()).safeParse(ids);
  if (!parsed.success) return fail(err.badInput(`Invalid ${label} query parameter.`));
  return ok(parsed.data);
};

const getUserBackedActor = (c: Context<AuthContext>): User | null => {
  const actor = c.get("actor");
  return actor.kind === "user" ? actor.user : actor.delegatedUser;
};

const getSpaceActivityActor = (c: Context<AuthContext>) => {
  const actor = c.get("actor");
  return actor.kind === "user"
    ? ({ kind: "user", id: actor.user.id } as const)
    : ({ kind: "service_account", id: actor.serviceAccount.id } as const);
};

const requireUserBackedActor = (c: Context<AuthContext>): Result<User> => {
  const user = getUserBackedActor(c);
  if (!user) return fail(err.forbidden("This endpoint requires a user-backed actor"));
  return ok(user);
};

/** Comments are written by the user behind the request or by a standalone or agent account under its own name. */
const getCommentAuthor = (c: Context<AuthContext>): Result<CommentAuthor> => {
  const user = getUserBackedActor(c);
  if (user) return ok({ kind: "user", id: user.id });
  const actor = c.get("actor");
  if (actor.kind === "service_account" && serviceAccountUsesOwnGrants(actor.serviceAccount.kind)) {
    return ok({ kind: "service_account", id: actor.serviceAccount.id });
  }
  return fail(err.forbidden("This endpoint requires a user-backed actor"));
};

/** Reads personalize reactions for the account behind the call, also for accounts that cannot react. */
const getReactionViewer = (c: Context<AuthContext>): ReactionViewer => {
  const user = getUserBackedActor(c);
  if (user) return { kind: "user", id: user.id };
  const actor = c.get("actor");
  return actor.kind === "user" ? { kind: "user", id: actor.user.id } : { kind: "service_account", id: actor.serviceAccount.id };
};

const getSpaceAccessSubject = (c: Context<AuthContext>) => {
  const user = getUserBackedActor(c);
  const accessSubject = c.get("accessSubject");
  const actor = c.get("actor");
  const serviceAccount = actor.kind === "service_account" ? actor.serviceAccount : null;
  return {
    user,
    subject: accessSubject,
    serviceAccount,
    serviceAccountScopes: actor.kind === "service_account" ? actor.scopes : [],
  };
};

type ScopedSpaceAccess = {
  subject: AccessSubject;
  boundSpaceId: string | null;
};

const getScopedSpaceAccess = (c: Context<AuthContext>): Result<ScopedSpaceAccess> => {
  const subject = getSpaceAccessSubject(c);

  if (subject.serviceAccount?.kind === "resource_bound") {
    if (
      subject.serviceAccount.appId !== SPACES_APP_ID ||
      subject.serviceAccount.resourceType !== SPACE_RESOURCE_TYPE ||
      !isSpaceResourceId(subject.serviceAccount.resourceId)
    ) {
      return fail(err.forbidden("Access denied"));
    }

    if (!hasPermission(permissionFromScopes(subject.serviceAccountScopes), "read")) {
      return fail(err.forbidden("Access denied"));
    }

    return ok({
      subject: subject.subject,
      boundSpaceId: subject.serviceAccount.resourceId,
    });
  }

  // A standalone or agent account acts under its own grants, capped by its credential scopes.
  if (subject.serviceAccount && serviceAccountUsesOwnGrants(subject.serviceAccount.kind)) {
    if (
      subject.subject.type !== "service_account" ||
      subject.subject.serviceAccountId !== subject.serviceAccount.id ||
      !hasPermission(permissionFromScopes(subject.serviceAccountScopes), "read")
    ) {
      return fail(err.forbidden("Access denied"));
    }
    return ok({ subject: subject.subject, boundSpaceId: null });
  }

  if (subject.subject.type !== "user") return fail(err.forbidden("Access denied"));

  return ok({
    subject: subject.subject,
    boundSpaceId: null,
  });
};

const mailIntegrationRequest = (c: Context<AuthContext>) => ({
  cookie: c.req.header("Cookie"),
  authorization: c.req.header("Authorization"),
  requestId: c.req.header("X-Request-Id") ?? null,
  traceparent: c.req.header("traceparent"),
  tracestate: c.req.header("tracestate"),
  signal: c.req.raw.signal,
});

/**
 * Middleware to check space access with permission level.
 * Global roles never imply resource access; recovery operations use adminApp.
 */
const checkSpaceAccess = async <L extends SpaceMinimum>(c: Context<AuthContext>, shortId: string, requiredLevel: L) => {
  const subject = getSpaceAccessSubject(c);
  const spaceId = await resolvePublicId("spaces", shortId);
  if (!spaceId) {
    return {
      space: null,
      internalId: null,
      permission: "none" as PermissionLevel,
      error: await respond(c, fail(err.notFound("Space"))),
    };
  }
  const space = await spacesService.space.get({ id: spaceId });

  if (!space) {
    return {
      space: null,
      internalId: null,
      permission: "none" as PermissionLevel,
      error: await respond(c, fail(err.notFound("Space"))),
    };
  }

  const access = await openSpace(spaceRequest(c).permissions, spaceId, requiredLevel);
  if (!access) {
    return {
      space: null,
      internalId: null,
      permission: "none" as PermissionLevel,
      error: await respond(c, fail(err.forbidden("Access denied"))),
    };
  }

  return { space, proof: access.proof, internalId: access.spaceId, permission: access.permission, user: subject.user };
};

const requireExistingSpace = async (c: Context<AuthContext>, shortId: string) => {
  const spaceId = await resolvePublicId("spaces", shortId);
  if (!spaceId) return { space: null, internalId: null, error: await respond(c, fail(err.notFound("Space"))) };
  const space = await spacesService.space.get({ id: spaceId });
  if (space) return { space, internalId: spaceId, error: null };
  return { space: null, internalId: null, error: await respond(c, fail(err.notFound("Space"))) };
};

/**
 * Wraps mutation results and returns a standardized message payload for API handlers.
 */
const respondMessage = async (c: Context, resultPromise: Promise<Result<void> | MutationResult<void>>, message: keyof SpacesMessages) => {
  return respond(c, async () => {
    const result = await resultPromise;
    if (!result.ok) return result;
    const value = spacesMessages(getLocale(c))[message];
    if (typeof value !== "string") throw new Error(`Spaces response message ${message} must be static`);
    return ok({ message: value });
  });
};

/**
 * Ensures an item exists and belongs to the requested space before mutation handlers run.
 */
const requireItemInSpace = async (spaceId: string, itemShortId: string, viewer?: ReactionViewer) => {
  const itemId = await resolvePublicId("items", itemShortId);
  if (!itemId) return fail(err.notFound("Item"));
  const item = await spacesService.item.get({ id: itemId, viewer });
  if (!item || item.spaceId !== spaceId) {
    return fail(err.notFound("Item"));
  }
  return ok(item);
};

const requireColumnInSpace = async (spaceId: string, columnShortId: string) => {
  const columnId = await resolvePublicId("columns", columnShortId);
  if (!columnId) return fail(err.notFound("Column"));
  const column = await spacesService.column.get({ id: columnId });
  if (!column || column.spaceId !== spaceId) {
    return fail(err.notFound("Column"));
  }
  return ok(column);
};

const requireTagInSpace = async (spaceId: string, tagShortId: string) => {
  const tagId = await resolvePublicId("tags", tagShortId);
  if (!tagId) return fail(err.notFound("Tag"));
  const tag = await spacesService.tag.get({ id: tagId });
  if (!tag || tag.spaceId !== spaceId) {
    return fail(err.notFound("Tag"));
  }
  return ok(tag);
};

const requireTemplateInSpace = async (spaceId: string, templateShortId: string) => {
  const templateId = await resolvePublicId("templates", templateShortId);
  if (!templateId) return fail(err.notFound("Template"));
  const template = await spacesService.template.get({ id: templateId });
  if (!template || template.spaceId !== spaceId) return fail(err.notFound("Template"));
  return ok(template);
};

/** Template input names tags by public ID; the service works on internal ones. */
const resolveTemplateTags = async <T extends { tagIds?: string[] }>(spaceId: string, data: T): Promise<Result<T>> => {
  if (!data.tagIds) return ok(data);
  const tagIds = await resolveSpacePublicIds("tags", spaceId, data.tagIds);
  return tagIds ? ok({ ...data, tagIds }) : fail(err.notFound("Tag"));
};

/** Spaces for an answer to the person who asks, with that person's own calendar addresses. */
const projectOwnSpaces = async <T extends Pick<Space, "id" | "icalToken">>(c: Context<AuthContext>, spaces: T[]): Promise<T[]> =>
  projectSpaces(await withOwnAddresses(spaceRequest(c).authority, spaces));

const projectMutation = async <T extends object>(
  resultPromise: Promise<MutationResult<T>>,
  projector: (items: T[]) => Promise<T[]>,
): Promise<MutationResult<T>> => {
  const result = await resultPromise;
  if (!result.ok) return result;
  const [data] = await projector([result.data]);
  return { ...result, data: data! };
};

const resolveItemData = async <T extends { columnId?: string; recurringEventId?: string | null; tagIds?: string[] }>(
  spaceId: string,
  data: T,
): Promise<Result<T>> => {
  let columnId = data.columnId;
  if (columnId) {
    const column = await requireColumnInSpace(spaceId, columnId);
    if (!column.ok) return column;
    columnId = column.data.id;
  }
  let recurringEventId = data.recurringEventId;
  if (recurringEventId) {
    const recurring = await requireItemInSpace(spaceId, recurringEventId);
    if (!recurring.ok) return recurring;
    recurringEventId = recurring.data.id;
  }
  let tagIds = data.tagIds;
  if (tagIds) {
    const resolved = await resolveSpacePublicIds("tags", spaceId, tagIds);
    if (!resolved) return fail(err.notFound("Tag"));
    tagIds = resolved;
  }
  return ok({ ...data, columnId, recurringEventId, tagIds });
};

const resolveItemFilter = async <T extends { tagIds?: string[]; columnIds?: string[] }>(spaceId: string, filter: T): Promise<Result<T>> => {
  const [tagIds, columnIds] = await Promise.all([
    filter.tagIds ? resolveSpacePublicIds("tags", spaceId, filter.tagIds) : Promise.resolve(undefined),
    filter.columnIds ? resolveSpacePublicIds("columns", spaceId, filter.columnIds) : Promise.resolve(undefined),
  ]);
  if (tagIds === null) return fail(err.notFound("Tag"));
  if (columnIds === null) return fail(err.notFound("Column"));
  return ok({ ...filter, tagIds, columnIds });
};

// Widgets and WebSockets mount before the HTTP auth middleware because both
// own their authentication lifecycle.

const app = new Hono<AuthContext>()
  // Assignee, claimant and reaction names remain live after their authors lose Space access.
  .use("/:id/items", middleware.noTransform())
  .use("/:id/items/*", middleware.noTransform())
  .use("/items/:itemId", middleware.noTransform())
  .use("/items/:itemId/*", middleware.noTransform())
  .use("/resolve", middleware.noTransform())
  .use("/resolve/*", middleware.noTransform())
  .use("/workspace/view", middleware.noTransform())
  .use("/workspace/view/*", middleware.noTransform())
  .use("/:id/settings-context", middleware.noTransform())
  .use("/:id/settings-context/*", middleware.noTransform())
  .use("/", middleware.noTransform())
  .use("/overview/search", middleware.noTransform())
  .use("/overview/search/*", middleware.noTransform())
  .route("/live", spacesLive.routes(spacesLiveChannels))
  .route("/ws", legacyLiveRoutes)
  .use(auth.requireRole("authenticated"))

  // ==========================
  // Addressing (CLI and scripts)
  // ==========================
  .get(
    "/items/:itemId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Get item by ID",
      description: "Get an item by its ID alone. Item IDs are unique across spaces; the item's space must be readable.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemSchema, "Item details"),
        404: jsonResponse(ErrorResponseSchema, "Item not found or not readable"),
      },
    }),
    async (c) => {
      const internalId = await resolvePublicId("items", c.req.param("itemId") ?? "");
      const item = internalId ? await spacesService.item.get({ id: internalId, viewer: getReactionViewer(c) }) : null;
      const [projected] = item ? await projectItems([item]) : [];
      // An unreadable item is reported as missing so its ID does not reveal that it exists.
      if (!projected || (await checkSpaceAccess(c, projected.spaceId, "read")).error) return respond(c, fail(err.notFound("Item")));
      return respond(c, ok(projected));
    },
  )
  .get(
    "/resolve",
    describeRoute({
      tags: ["Spaces"],
      summary: "Resolve a space and item title",
      description:
        "Resolve a space by ID or exact name and, with `title`, one of its items by exact title. " +
        "Several matches fail with 409 and list every candidate as `path (id)`; nothing is guessed.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(ResolveResultSchema, "Resolved space and item"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space or item not found"),
        409: jsonResponse(ErrorResponseSchema, "Several spaces or items match"),
      },
    }),
    v("query", ResolveQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const locale = getLocale(c);
      const text = (value: CloudCliText) => localizeCloudCliText(locale, value);
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      // These messages are already in the request locale; mark them so they are not replaced.
      const localized = (result: Parameters<typeof respond>[1]) => {
        c.header("Content-Language", locale);
        return respond(c, result);
      };

      let spaceShortId = ResourceShortIdSchema.safeParse(query.space).success ? query.space : null;
      if (!spaceShortId || !(await resolvePublicId("spaces", spaceShortId))) {
        const spaces = await spacesService.space.list({ subject: access.data.subject, boundSpaceId: access.data.boundSpaceId });
        const matches = spaces.items.filter((space) => space.name === query.space);
        if (matches.length === 0)
          return localized(
            fail(
              err.notFound(
                text({
                  en: `No space has the ID or exact name "${query.space}"`,
                  de: `Kein Space hat die ID oder den exakten Namen „${query.space}“`,
                }),
              ),
            ),
          );
        const projected = await projectSpaces(matches);
        if (projected.length > 1)
          return localized(
            fail({
              code: "CONFLICT" as const,
              status: 409 as const,
              message: text(
                cliAmbiguityText({
                  value: query.space,
                  resources: { en: "spaces", de: "Spaces" },
                  candidates: projected.map((space) => ({ path: space.name, id: space.id })),
                }),
              ),
            }),
          );
        spaceShortId = projected[0]!.id;
      }

      const { space, internalId, error } = await checkSpaceAccess(c, spaceShortId, "read");
      if (error) return error;
      const [projectedSpace] = await projectOwnSpaces(c, [space!]);
      if (query.title === undefined) return respond(c, ok({ space: projectedSpace!, item: null }));

      const matches = await spacesService.item.findByTitle({ spaceId: internalId!, title: query.title, limit: MAX_RESOLVE_CANDIDATES });
      if (matches.length === 0)
        return localized(
          fail(
            err.notFound(
              text({
                en: `No item in "${space!.name}" has the exact title "${query.title}"`,
                de: `Kein Eintrag in „${space!.name}“ hat den exakten Titel „${query.title}“`,
              }),
            ),
          ),
        );
      if (matches.length > 1)
        return localized(
          fail({
            code: "CONFLICT" as const,
            status: 409 as const,
            message: text(
              cliAmbiguityText({
                value: query.title,
                resources: { en: "items", de: "Einträgen" },
                candidates: matches.map((item) => ({ path: `${space!.name}:${item.title}`, id: item.shortId })),
              }),
            ),
          }),
        );
      const item = await spacesService.item.get({ id: matches[0]!.id, viewer: getReactionViewer(c) });
      if (!item) return respond(c, fail(err.notFound("Item")));
      return respond(c, ok({ space: projectedSpace!, item: (await projectItems([item]))[0]! }));
    },
  )

  .get(
    "/overview/work",
    describeRoute({
      tags: ["Spaces"],
      summary: "Load the selected overview work view",
      description: "Load selected work and counters for an unbound user-backed actor, using the same permission checks as SSR.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(OverviewWorkSchema, "Selected overview work"),
        400: jsonResponse(ErrorResponseSchema, "Invalid view"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v(
      "query",
      z.object({
        view: OverviewViewSchema,
        day: z.enum(["true", "false"]).default("false").describe("`true` also returns the day: its moment and the reader's overdue count"),
        kinds: z
          .enum(["tasks", "work"])
          .default("tasks")
          .describe("For me lists `tasks` (open tasks assigned to you) or your `work` (also your events that have not ended)"),
        offset: z.coerce.number().int().min(0).optional().describe("The `nextOffset` of the previous page; a later page carries no day"),
      }),
    ),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      if (access.data.boundSpaceId) return respond(c, fail(err.forbidden("This overview requires an unbound user-backed actor")));
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const query = c.req.valid("query");
      return respond(
        c,
        ok(
          await loadOverviewWork({
            userId: user.data.id,
            view: query.view,
            kinds: query.kinds,
            dateConfig: getDateConfig(c),
            offset: query.offset,
            ...(query.day === "true" ? { day: { now: new Date() } } : {}),
          }),
        ),
      );
    },
  )

  .get(
    "/overview/summary",
    describeRoute({
      tags: ["Spaces"],
      summary: "Summarize your work for the Cloud app",
      description: "Count the tasks for you, with a line in your language for the Cloud app's Start.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ count: z.number().int().min(0), text: z.string() }), "Tasks for you"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      if (access.data.boundSpaceId) return respond(c, fail(err.forbidden("This overview requires an unbound user-backed actor")));
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const counts = await loadOverviewCounts({ userId: user.data.id, dateConfig: getDateConfig(c) });
      c.header("Cache-Control", "private, no-store");
      const { t } = myTasksMessages.resolve([getLocale(c)]);
      return respond(c, ok({ count: counts.mine, text: t.summary(counts) }));
    },
  )

  .get(
    "/overview/sidebar",
    describeRoute({
      tags: ["Spaces"],
      summary: "Read the Spaces sidebar",
      description:
        "Read the Spaces the sidebar lists with their open tasks and your My work count, with the same permission checks as SSR. The pinned and recent Spaces come from the settings cookie.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(OverviewSidebarSchema, "The sidebar's Spaces and counts"),
        400: jsonResponse(ErrorResponseSchema, "Invalid open Space"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("query", z.object({ open: ResourceShortIdSchema.optional().describe("The Space the page shows, listed wherever it stands") })),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      if (access.data.boundSpaceId) return respond(c, fail(err.forbidden("This overview requires an unbound user-backed actor")));
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const sidebar = await loadSpacesSidebar({
        userId: user.data.id,
        cookieHeader: c.req.header("Cookie"),
        dateConfig: getDateConfig(c),
        openSpaceId: c.req.valid("query").open,
      });
      c.header("Cache-Control", "private, no-store");
      return respond(c, ok({ spaces: sidebar.spaces, unlistedSpaceCount: sidebar.unlistedSpaceCount, myWorkCount: sidebar.myWorkCount }));
    },
  )

  .get(
    "/overview/spaces",
    describeRoute({
      tags: ["Spaces"],
      summary: "Find Spaces by name",
      description: `Find the Spaces you reach whose name or description holds the words, the first ${SIDEBAR_SPACES} by name, with the same permission checks as the other overview reads. The Cloud app's switcher finds a Space with it.`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(OverviewSpacesSchema, "The first matching Spaces"),
        400: jsonResponse(ErrorResponseSchema, "Invalid query"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("query", OverviewSpacesQuerySchema),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      if (access.data.boundSpaceId) return respond(c, fail(err.forbidden("This overview requires an unbound user-backed actor")));
      const query = c.req.valid("query");
      const page = await spacesService.space.listWithPermission({
        subject: access.data.subject,
        requiredLevel: query.write === "true" ? "write" : "read",
        query: query.q,
        pagination: { page: 1, perPage: SIDEBAR_SPACES },
      });
      const spaces = await projectSpaces(page.items);
      c.header("Cache-Control", "private, no-store");
      return respond(
        c,
        ok({
          spaces: spaces.map((space) => ({ id: space.id, name: space.name, color: space.color, canWrite: space.permission !== "read" })),
          more: Math.max(0, page.total - spaces.length),
        }),
      );
    },
  )

  .get(
    "/overview/activity",
    describeRoute({
      tags: ["Spaces"],
      summary: "List Spaces activity",
      description: "List durable activity across every Space the current actor can access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ data: z.array(SpaceActivitySchema), nextCursor: z.string().nullable() }), "Spaces activity"),
        400: jsonResponse(ErrorResponseSchema, "Invalid cursor"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("query", OverviewActivityQuerySchema),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      try {
        const page = await spacesService.activity.list({
          subject: access.data.subject,
          boundSpaceId: access.data.boundSpaceId,
          cursor: c.req.valid("query").cursor,
          limit: c.req.valid("query").limit,
        });
        return respond(
          c,
          ok({
            data: page.items.map((item) => ({
              ...item,
              space: { id: item.space.shortId, name: item.space.name, color: item.space.color },
              item: item.item ? { id: item.item.shortId, title: item.item.title } : null,
            })),
            nextCursor: page.nextCursor,
          }),
        );
      } catch (error) {
        if (error instanceof InvalidActivityCursorError) return respond(c, fail(err.badInput(error.message)));
        throw error;
      }
    },
  )

  .get(
    "/overview/search",
    describeRoute({
      tags: ["Spaces"],
      summary: "Search Spaces and items",
      description: "Search accessible Space items for the overview Spotlight.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.array(z.object({ space: z.object({ id: z.string(), name: z.string() }), item: SpaceItemSchema })),
          "Spaces search results",
        ),
      },
    }),
    v("query", OverviewSearchQuerySchema),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      const hits = await spacesService.item.searchAcross({
        subject: access.data.subject,
        boundSpaceId: access.data.boundSpaceId,
        query: c.req.valid("query").q,
        kinds: "all",
        limit: c.req.valid("query").limit,
      });
      const [items, spaces] = await Promise.all([projectItems(hits.map((hit) => hit.item)), projectSpaces(hits.map((hit) => hit.space))]);
      return respond(c, ok(hits.map((_, index) => ({ item: items[index]!, space: spaces[index]! }))));
    },
  )

  .get(
    "/workspace/view",
    describeRoute({
      tags: ["Spaces"],
      summary: "Refresh the active workspace view",
      description:
        "Load only the permission-checked list, table, kanban, or calendar snapshot selected by a Spaces URL. The URL's `cv` names the calendar's view: `day`, `week`, `2weeks`, `3weeks`, `4weeks`, `month`, `year`, or `list`; any other opens the month. A calendar snapshot names the `range` of days it loaded. Every view but the year may pass `from` and `to` to load other days, at most 366 of them, such as the next block while the reader scrolls. A day view snapshot also carries its tray: the first overdue tasks of the Space and the first undated tasks assigned to the reader, with their totals. Pass `includeTray=false` to load only the items of a range.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpacesViewSnapshotSchema, "Active workspace view snapshot"),
        400: jsonResponse(ErrorResponseSchema, "Unsupported route"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("query", WorkspaceViewQuerySchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const { href, from, to, includeTray } = c.req.valid("query");
      const target = parseSpacesWorkspaceHref(href);
      if (!target) return respond(c, fail(err.badInput("Unsupported workspace view route")));
      // Every view but the year loads a chosen range, also the month that a URL without a view opens. An old timeline link
      // ignores it, so it opens its month as a whole.
      const asked = new URL(href, "http://spaces.local").searchParams.get("cv") ?? "month";
      const calendarView = parseCalendarView(asked);
      const scrolling = calendarView === asked && isBlockLoadingCalendarView(calendarView);
      const spaceId = await resolvePublicId("spaces", target.spaceId);
      if (!spaceId) return respond(c, fail(err.notFound("Space")));
      const snapshot = await loadSpacesViewSnapshot({
        request: spaceRequest(c),
        user: userResult.data,
        spaceId,
        spaceShortId: target.spaceId,
        href,
        cookieHeader: c.req.header("Cookie"),
        authorizationHeader: c.req.header("Authorization"),
        authority: auth.getAuthority(c),
        dateConfig: getDateConfig(c),
        calendarRange: scrolling && from && to ? { from, to } : undefined,
        includeTray: includeTray === "true",
      });
      if (snapshot.kind === "accessDenied") return respond(c, fail(err.forbidden(snapshot.message)));
      if (snapshot.kind === "notFound") return respond(c, fail(err.notFound("Space")));
      return respond(c, ok(snapshot));
    },
  )

  .get(
    "/:id/settings-context",
    describeRoute({
      tags: ["Spaces"],
      summary: "Get Space settings context",
      description: "Load the current permission-filtered context required by the lazy Space settings dialog.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceSettingsContextSchema, "Space settings context"),
        400: jsonResponse(ErrorResponseSchema, "Invalid identifier"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);

      const spaceShortId = c.req.param("id") ?? "";
      const spaceId = await resolvePublicId("spaces", spaceShortId);
      if (!spaceId) return respond(c, fail(err.notFound("Space")));

      return respond(
        c,
        loadSpaceSettingsContext({
          request: spaceRequest(c),
          locale: getLocale(c),
          user: userResult.data,
          spaceId,
          settings: parseSpaceSettings(c.req.header("Cookie"), spaceShortId),
        }),
      );
    },
  )

  .get(
    "/:id/items/:itemId/detail",
    describeRoute({
      tags: ["Spaces"],
      summary: "Get item detail snapshot",
      description: "Load one permission-checked item and its bounded initial comments page for enhanced detail navigation.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemDetailSchema, "Item detail snapshot"),
        400: jsonResponse(ErrorResponseSchema, "Invalid identifier"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item not found"),
      },
    }),
    v("query", RecurringOccurrenceQuerySchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const spaceId = await resolvePublicId("spaces", c.req.param("id") ?? "");
      const itemId = await resolvePublicId("items", c.req.param("itemId") ?? "");
      if (!spaceId || !itemId) return respond(c, fail(err.notFound("Item")));
      const result = await loadSpaceItemDetail({
        request: spaceRequest(c),
        mailIntegrationAvailable: isMailInvitationIntegrationAvailable(auth.getAuthority(c)),
        mailRequest: mailIntegrationRequest(c),
        user: userResult.data,
        spaceId,
        itemId,
        occurrenceId: c.req.valid("query").recurrence_id,
        dateConfig: getDateConfig(c),
        cookieHeader: c.req.header("Cookie"),
        authorizationHeader: c.req.header("Authorization"),
        authority: auth.getAuthority(c),
      });
      if (result.kind === "accessDenied") return respond(c, fail(err.forbidden(result.message)));
      if (result.kind === "notFound") return respond(c, fail(err.notFound("Item")));
      return respond(c, ok(result.detail));
    },
  )
  .get(
    "/:id/items/:itemId/blockers",
    describeRoute({
      tags: ["Spaces"],
      summary: "List task blockers",
      description: "List the bounded tasks that block one task.",
      ...requiresAuth,
      responses: { 200: jsonResponse(SpaceTaskDependencyListSchema, "Task blockers") },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      if (item.data.startsAt || item.data.endsAt) return respond(c, fail(err.badInput("Item is not a task")));
      return respond(c, ok(await projectTaskDependencies(await spacesService.item.dependencies.list({ itemId: item.data.id }))));
    },
  )
  .get(
    "/:id/items/:itemId/checklist",
    describeRoute({
      tags: ["Spaces"],
      summary: "List task checklist entries",
      description: "List the bounded, ordered checklist attached to one task.",
      ...requiresAuth,
      responses: { 200: jsonResponse(SpaceTaskChecklistEntryListSchema, "Task checklist") },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      if (item.data.startsAt || item.data.endsAt) return respond(c, fail(err.badInput("Item is not a task")));
      return respond(c, ok(await spacesService.item.checklist.list({ itemId: item.data.id })));
    },
  )
  .post(
    "/:id/items/:itemId/checklist",
    describeRoute({
      tags: ["Spaces"],
      summary: "Add task checklist entry",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceTaskChecklistEntrySchema, "Created checklist entry"),
        409: jsonResponse(ErrorResponseSchema, "Checklist limit reached"),
      },
    }),
    v("json", CreateTaskChecklistEntrySchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      if (item.data.startsAt || item.data.endsAt) return respond(c, fail(err.badInput("Item is not a task")));
      return respond(
        c,
        spacesService.item.checklist.create({
          itemId: item.data.id,
          data: c.req.valid("json"),
          actor: getSpaceActivityActor(c),
        }),
      );
    },
  )
  .patch(
    "/:id/items/:itemId/checklist/:entryId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Update task checklist entry",
      ...requiresAuth,
      responses: { 200: jsonResponse(SpaceTaskChecklistEntrySchema, "Updated checklist entry") },
    }),
    v("json", UpdateTaskChecklistEntrySchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      if (item.data.startsAt || item.data.endsAt) return respond(c, fail(err.badInput("Item is not a task")));
      const entryId = await resolvePublicId("checklist", c.req.param("entryId") ?? "");
      if (!entryId) return respond(c, fail(err.notFound("Checklist entry")));
      return respond(
        c,
        spacesService.item.checklist.update({
          itemId: item.data.id,
          id: entryId,
          data: c.req.valid("json"),
          actor: getSpaceActivityActor(c),
        }),
      );
    },
  )
  .delete(
    "/:id/items/:itemId/checklist/:entryId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete task checklist entry",
      ...requiresAuth,
      responses: { 200: jsonResponse(ChecklistEntryDeleteResultSchema, "Checklist entry deleted") },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      if (item.data.startsAt || item.data.endsAt) return respond(c, fail(err.badInput("Item is not a task")));
      const entryId = await resolvePublicId("checklist", c.req.param("entryId") ?? "");
      if (!entryId) return respond(c, fail(err.notFound("Checklist entry")));
      const result = await spacesService.item.checklist.remove({
        itemId: item.data.id,
        id: entryId,
        actor: getSpaceActivityActor(c),
      });
      return respond(c, result.ok ? ok({ deleted: true }) : result);
    },
  )
  .get(
    "/:id/items/:itemId/blocks",
    describeRoute({
      tags: ["Spaces"],
      summary: "List tasks blocked by a task",
      description: "List the bounded tasks for which this task is a blocker.",
      ...requiresAuth,
      responses: { 200: jsonResponse(SpaceTaskDependentListSchema, "Blocked tasks") },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      if (item.data.startsAt || item.data.endsAt) return respond(c, fail(err.badInput("Item is not a task")));
      return respond(c, ok(await projectTaskDependents(await spacesService.item.dependencies.listBlocks({ blockerItemId: item.data.id }))));
    },
  )
  .get(
    "/:id/items/:itemId/attachments",
    describeRoute({
      tags: ["Spaces"],
      summary: "List task attachments",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemAttachmentListSchema, "Task attachments"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Task not found"),
      },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      if (item.data.startsAt || item.data.endsAt) return respond(c, fail(err.badInput("Attachments are only available for tasks")));
      return respond(c, ok(await spacesService.item.attachments.list({ itemId: item.data.id })));
    },
  )
  .post(
    "/:id/items/:itemId/attachments",
    describeRoute({
      tags: ["Spaces"],
      summary: "Upload task attachment",
      description: "Upload one bounded file as multipart form data using the `file` field.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemAttachmentSchema, "Uploaded attachment metadata"),
        400: jsonResponse(ErrorResponseSchema, "Invalid file or item"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Task not found"),
        409: jsonResponse(ErrorResponseSchema, "Attachment limit reached"),
        413: jsonResponse(ErrorResponseSchema, "File too large"),
        422: jsonResponse(ErrorResponseSchema, "Malformed image container or EXIF"),
      },
    }),
    bodyLimit({
      maxSize: MAX_TASK_ATTACHMENT_SIZE_BYTES + 64 * 1024,
      onError: attachmentTooLarge,
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      if (item.data.startsAt || item.data.endsAt) return respond(c, fail(err.badInput("Attachments are only available for tasks")));

      const contentLength = Number(c.req.header("content-length") ?? 0);
      if (Number.isFinite(contentLength) && contentLength > MAX_TASK_ATTACHMENT_SIZE_BYTES + 64 * 1024) return attachmentTooLarge(c);
      const form = await c.req.formData().catch(() => null);
      const file = form?.get("file");
      if (!(file instanceof File)) return respond(c, fail(err.badInput("Missing 'file' field")));
      if (file.size > MAX_TASK_ATTACHMENT_SIZE_BYTES) return attachmentTooLarge(c);

      try {
        return await respond(
          c,
          spacesService.item.attachments.upload({
            itemId: item.data.id,
            spaceId: access.internalId!,
            filename: file.name || "untitled",
            mimeType: file.type || "application/octet-stream",
            content: new Uint8Array(await file.arrayBuffer()),
            userId: access.user?.id ?? null,
            actor: getSpaceActivityActor(c),
          }),
        );
      } catch (error) {
        if (error instanceof ImageMetadataError) {
          c.header("Content-Language", getLocale(c));
          return respond(c, { ok: false, error: spacesMessages(getLocale(c)).malformedImage, status: 422, code: error.code });
        }
        throw error;
      }
    },
  )
  .get(
    "/:id/items/:itemId/attachments/:attachmentId/content",
    describeRoute({
      tags: ["Spaces"],
      summary: "Download task attachment",
      ...requiresAuth,
      responses: {
        200: { description: "Attachment content" },
        206: { description: "The requested byte range of the attachment content" },
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Attachment not found"),
        416: { description: "The requested byte range lies outside the attachment" },
      },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      const shortId = c.req.param("attachmentId") ?? "";
      const attachment = await spacesService.item.attachments.getByShortId({ shortId });
      if (!attachment || attachment.itemId !== item.data.id) return respond(c, fail(err.notFound("Attachment")));

      // Images and playable videos answer inline with their own type; everything else is a download.
      const inline = (attachment.kind === "image" || isPlayableVideoType(attachment.mimeType)) && c.req.query("download") !== "true";
      const contentType = inline ? attachment.mimeType : "application/octet-stream";
      const headers = new Headers({
        "Content-Type": contentType,
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(attachment.filename)}"`,
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });
      // Browsers fetch and seek video by range; Safari plays nothing without 206 answers.
      const range = resolveByteRange(c.req.header("range"), attachment.sizeBytes);
      if (range === "unsatisfiable") {
        headers.set("Content-Range", `bytes */${attachment.sizeBytes}`);
        return new Response(null, { status: 416, headers });
      }
      // A player opens with an open range, `bytes=0-`, and stops reading once it has what it needs, so the content
      // streams in slices instead of loading the whole rest first.
      const selected = range ?? { start: 0, endExclusive: attachment.sizeBytes };
      const content = await spacesService.item.attachments.streamContent({
        proof: access.proof!,
        authority: spaceRequest(c).authority,
        itemId: item.data.id,
        shortId,
        ...selected,
      });
      if (!content) return respond(c, fail(err.notFound("Attachment")));
      headers.set("Content-Length", String(selected.endExclusive - selected.start));
      if (range) headers.set("Content-Range", `bytes ${range.start}-${range.endExclusive - 1}/${attachment.sizeBytes}`);
      return new Response(content, { status: range ? 206 : 200, headers });
    },
  )
  .delete(
    "/:id/items/:itemId/attachments/:attachmentId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete task attachment",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Attachment deleted"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Attachment not found"),
      },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respondMessage(
        c,
        spacesService.item.attachments.remove({
          shortId: c.req.param("attachmentId") ?? "",
          itemId: item.data.id,
          spaceId: access.internalId!,
          actor: getSpaceActivityActor(c),
        }),
        "attachmentDeleted",
      );
    },
  )
  .post(
    "/:id/items/:itemId/blockers",
    describeRoute({
      tags: ["Spaces"],
      summary: "Add task blocker",
      description: "Add one same-Space task as an informational blocker.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceTaskDependencySchema, "Task blocker"),
        400: jsonResponse(ErrorResponseSchema, "Invalid dependency"),
        409: jsonResponse(ErrorResponseSchema, "Duplicate, cycle, or dependency limit"),
      },
    }),
    v("json", SpaceTaskDependencyInputSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      const blocker = await requireItemInSpace(access.internalId!, c.req.valid("json").blockerItemId);
      if (!blocker.ok) return respond(c, blocker);
      return respond(
        c,
        projectMutation(
          spacesService.item.dependencies.add({
            itemId: item.data.id,
            blockerItemId: blocker.data.id,
            spaceId: access.internalId!,
          }),
          projectTaskDependencies,
        ),
      );
    },
  )
  .delete(
    "/:id/items/:itemId/blockers",
    describeRoute({
      tags: ["Spaces"],
      summary: "Remove task blocker",
      ...requiresAuth,
      responses: { 200: jsonResponse(MessageResponseSchema, "Task blocker removed") },
    }),
    v("json", SpaceTaskDependencyInputSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      const blocker = await requireItemInSpace(access.internalId!, c.req.valid("json").blockerItemId);
      if (!blocker.ok) return respond(c, blocker);
      return respondMessage(
        c,
        spacesService.item.dependencies.remove({
          itemId: item.data.id,
          blockerItemId: blocker.data.id,
          spaceId: access.internalId!,
        }),
        "taskBlockerRemoved",
      );
    },
  )
  .get(
    "/:id/items/:itemId/references",
    describeRoute({
      tags: ["Spaces"],
      summary: "List item resource references",
      ...requiresAuth,
      responses: { 200: jsonResponse(SpaceItemResourceReferenceListSchema, "Resource references") },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(c, ok(await spacesService.item.references.list({ itemId: item.data.id })));
    },
  )
  .post(
    "/:id/items/:itemId/references",
    describeRoute({
      tags: ["Spaces"],
      summary: "Link a Cloud resource to an item",
      ...requiresAuth,
      responses: { 200: jsonResponse(SpaceItemResourceReferenceSchema, "Resource reference") },
    }),
    v("json", SpaceItemResourceReferenceInputSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      const reference = await spacesService.item.references.add({
        itemId: item.data.id,
        spaceId: access.internalId!,
        reference: c.req.valid("json"),
      });
      return respond(c, reference ? ok(reference) : fail(err.conflict("Space item already has the maximum number of linked resources")));
    },
  )
  .delete(
    "/:id/items/:itemId/references",
    describeRoute({
      tags: ["Spaces"],
      summary: "Unlink a Cloud resource from an item",
      ...requiresAuth,
      responses: { 200: jsonResponse(ResourceReferenceDeleteResultSchema, "Delete result") },
    }),
    v("json", ResourceReferenceDeleteSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(
        c,
        ok({
          deleted: await spacesService.item.references.remove({
            itemId: item.data.id,
            spaceId: access.internalId!,
            ref: c.req.valid("json").ref,
          }),
        }),
      );
    },
  )
  .get(
    "/:id/items/:itemId/links",
    describeRoute({
      tags: ["Spaces"],
      summary: "List item links",
      description:
        "External URLs on one item with display previews; a GitHub preview missing from the cache is fetched within the Space's budget.",
      ...requiresAuth,
      responses: { 200: jsonResponse(SpaceItemLinkListSchema, "Item links") },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(
        c,
        ok(await spacesService.item.links.listWithPreviews({ itemId: item.data.id, spaceId: access.internalId!, mode: "fill" })),
      );
    },
  )
  .post(
    "/:id/items/:itemId/links",
    describeRoute({
      tags: ["Spaces"],
      summary: "Add an external link to an item",
      ...requiresAuth,
      responses: { 200: jsonResponse(SpaceItemLinkSchema, "Item link") },
    }),
    v("json", SpaceItemLinkInputSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      const link = await spacesService.item.links.add({ itemId: item.data.id, spaceId: access.internalId!, link: c.req.valid("json") });
      if (!link) return respond(c, fail(err.conflict("Space item already has the maximum number of links")));
      return respond(c, ok({ ...link, preview: null }));
    },
  )
  .delete(
    "/:id/items/:itemId/links",
    describeRoute({
      tags: ["Spaces"],
      summary: "Remove an external link from an item",
      ...requiresAuth,
      responses: { 200: jsonResponse(ResourceReferenceDeleteResultSchema, "Delete result") },
    }),
    v("json", ItemLinkDeleteSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      const deleted = await spacesService.item.links.remove({
        itemId: item.data.id,
        spaceId: access.internalId!,
        url: c.req.valid("json").url,
      });
      return respond(c, ok({ deleted }));
    },
  )

  .get(
    "/:id/items/:itemId/invitation-context",
    describeRoute({
      tags: ["Spaces:Invitations"],
      summary: "Get event invitation context",
      description: "Lists authorized Mail senders and the event's current invitation recipients.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(EventInvitationContextSchema, "Event invitation context"),
        400: jsonResponse(ErrorResponseSchema, "Item is not an event"),
        403: jsonResponse(ErrorResponseSchema, "Write access required"),
        404: jsonResponse(ErrorResponseSchema, "Event not found"),
      },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const spaceId = access.internalId!;
      const item = await requireItemInSpace(spaceId, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(
        c,
        spacesService.calendarInvitations.getEventInvitationContext({
          spaceId,
          itemId: item.data.id,
          requestAccess: spaceRequest(c),
          request: mailIntegrationRequest(c),
        }),
      );
    },
  )

  .post(
    "/:id/items/:itemId/invitation-draft",
    describeRoute({
      tags: ["Spaces:Invitations"],
      summary: "Create an event invitation draft",
      description: "Builds iTIP from the canonical Space event and asks Mail for one idempotent editable draft.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(EventInvitationDraftSchema, "Event invitation draft"),
        400: jsonResponse(ErrorResponseSchema, "Invalid invitation"),
        403: jsonResponse(ErrorResponseSchema, "Write or Mail send access required"),
        404: jsonResponse(ErrorResponseSchema, "Event not found"),
      },
    }),
    v("json", CreateEventInvitationDraftInputSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const spaceId = access.internalId!;
      const item = await requireItemInSpace(spaceId, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(
        c,
        spacesService.calendarInvitations.createEventInvitationDraft({
          spaceId,
          itemId: item.data.id,
          requestAccess: spaceRequest(c),
          input: c.req.valid("json"),
          request: mailIntegrationRequest(c),
        }),
      );
    },
  )

  // ==========================
  // List Spaces
  // ==========================
  .get(
    "/",
    describeRoute({
      tags: ["Spaces"],
      summary: "List spaces",
      description: "List all spaces accessible to the current actor.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceListSchema, "List of spaces"),
      },
    }),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      const result = await spacesService.space.list({
        subject: access.data.subject,
        boundSpaceId: access.data.boundSpaceId,
      });
      return respond(c, ok(await projectOwnSpaces(c, result.items)));
    },
  )

  // ==========================
  // Create Space
  // ==========================
  .post(
    "/",
    describeRoute({
      tags: ["Spaces"],
      summary: "Create space",
      description: "Create a new space. Creator automatically gets admin access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceSchema, "Created space"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        404: jsonResponse(ErrorResponseSchema, "Group not found"),
      },
    }),
    v("json", CreateSpaceSchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      const data = c.req.valid("json");
      return respond(
        c,
        projectMutation(
          spacesService.space.create({ data, creatorId: user.id, actor: getSpaceActivityActor(c), locale: getLocale(c) }),
          projectSpaces,
        ),
      );
    },
  )

  // ==========================
  // Get Space Detail
  // ==========================
  .get(
    "/:id",
    describeRoute({
      tags: ["Spaces"],
      summary: "Get space details",
      description: "Get space with columns, enabled automatic Kanban columns, and tags.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceDetailSchema, "Space details"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const id = c.req.param("id") ?? "";
      const { proof, error } = await checkSpaceAccess(c, id, "read");
      if (error) return error;

      const space = await authorizedSpace.detail(proof!, spaceRequest(c).authority);
      if (!space) return respond(c, fail(err.notFound("Space")));
      return respond(c, ok(await projectSpaceDetail(space)));
    },
  )

  // ==========================
  // Update Space
  // ==========================
  .patch(
    "/:id",
    describeRoute({
      tags: ["Spaces"],
      summary: "Update space",
      description: "Update a space's name, description, or color. Requires write permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceSchema, "Updated space"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", UpdateSpaceSchema),
    async (c) => {
      const id = c.req.param("id") ?? "";
      const data = c.req.valid("json");

      const { proof, error } = await checkSpaceAccess(c, id, "write");
      if (error) return error;
      return respond(
        c,
        projectMutation(authorizedSpace.update(proof!, { data, actor: getSpaceActivityActor(c) }), (spaces) => projectOwnSpaces(c, spaces)),
      );
    },
  )

  // ==========================
  // Delete Space
  // ==========================
  .delete(
    "/:id",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete space",
      description: "Delete a space and all its items. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Space deleted"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const id = c.req.param("id") ?? "";

      const { proof, error } = await checkSpaceAccess(c, id, "admin");
      if (error) return error;
      return respondMessage(c, authorizedSpace.remove(proof!), "spaceDeleted");
    },
  )

  // The person's own calendar address of the Space
  .route("/", calendarAddressRoutes())

  // ==========================
  // GitHub token (link previews)
  // ==========================
  .put(
    "/:id/github-token",
    describeRoute({
      tags: ["Spaces"],
      summary: "Store the Space's GitHub token",
      description:
        "Encrypted at rest and used only to preview GitHub links on items of this Space. Admin only; the token is never returned.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(GitHubTokenStateSchema, "Token state"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", SpaceGitHubTokenInputSchema),
    async (c) => {
      const { proof, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      return respond(c, authorizedSpace.setGitHubToken(proof!, c.req.valid("json").token));
    },
  )
  .delete(
    "/:id/github-token",
    describeRoute({
      tags: ["Spaces"],
      summary: "Remove the Space's GitHub token",
      ...requiresAuth,
      responses: {
        200: jsonResponse(GitHubTokenStateSchema, "Token state"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const { proof, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      return respond(c, authorizedSpace.setGitHubToken(proof!, null));
    },
  )

  // ==========================
  // COLUMNS
  // ==========================

  // Create Column
  .post(
    "/:id/columns",
    describeRoute({
      tags: ["Spaces"],
      summary: "Create column",
      description: "Add a new column to a space.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceColumnSchema, "Created column"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", CreateColumnSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const data = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      return respond(c, projectMutation(spacesService.column.create({ spaceId: spaceId!, data }), projectColumns));
    },
  )

  // Update Column
  .patch(
    "/:id/columns/:columnId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Update column",
      description: "Update a column's name, color, or done status.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceColumnSchema, "Updated column"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Column not found"),
      },
    }),
    v("json", UpdateColumnSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const columnId = c.req.param("columnId") ?? "";
      const data = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const columnCheck = await requireColumnInSpace(spaceId!, columnId);
      if (!columnCheck.ok) return respond(c, columnCheck);
      return respond(c, projectMutation(spacesService.column.update({ id: columnCheck.data.id, data }), projectColumns));
    },
  )

  // Delete Column
  .delete(
    "/:id/columns/:columnId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete column",
      description: "Delete an empty column.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Column deleted"),
        400: jsonResponse(ErrorResponseSchema, "Column has items"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Column not found"),
      },
    }),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const columnId = c.req.param("columnId") ?? "";

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const columnCheck = await requireColumnInSpace(spaceId!, columnId);
      if (!columnCheck.ok) return respond(c, columnCheck);
      return respondMessage(c, spacesService.column.remove({ id: columnCheck.data.id }), "columnDeleted");
    },
  )

  // Reorder Columns
  .put(
    "/:id/columns/order",
    describeRoute({
      tags: ["Spaces"],
      summary: "Reorder columns",
      description:
        "Set the board order of a space. List every column ID; name enabled automatic columns by kind (blocked, overdue). An automatic column left out keeps its place. Requires write permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Columns reordered"),
        400: jsonResponse(ErrorResponseSchema, "Invalid column list"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", ReorderColumnsSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const { columnIds } = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const publicColumnIds = columnIds.filter((id) => !isVirtualColumnKind(id));
      const resolvedColumnIds = await resolveSpacePublicIds("columns", spaceId!, publicColumnIds);
      if (!resolvedColumnIds) return respond(c, fail(err.notFound("Column")));
      const internalIds = new Map(publicColumnIds.map((id, index) => [id, resolvedColumnIds[index]!]));
      const order = columnIds.map(
        (id): BoardOrderEntry => (isVirtualColumnKind(id) ? { kind: id } : { kind: "column", id: internalIds.get(id)! }),
      );
      return respondMessage(c, spacesService.column.reorder({ spaceId: spaceId!, order }), "columnsReordered");
    },
  )

  // ==========================
  // AUTOMATIC COLUMNS
  // ==========================

  .put(
    "/:id/virtual-columns/:kind",
    describeRoute({
      tags: ["Spaces"],
      summary: "Enable an automatic Kanban column",
      description:
        "Show open tasks with unfinished blockers (blocked) or with a deadline before today (overdue) in their own Kanban column. It starts in front of the first done column; enabling it again keeps its place. Items are never stored in it. Requires write permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceVirtualColumnListSchema, "Enabled automatic columns"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("param", VirtualColumnParamSchema),
    async (c) => {
      const { id, kind } = c.req.valid("param");
      const { internalId: spaceId, error } = await checkSpaceAccess(c, id, "write");
      if (error) return error;
      return respond(c, async () => ok(await spacesService.column.virtual.enable({ spaceId: spaceId!, kind })));
    },
  )
  .delete(
    "/:id/virtual-columns/:kind",
    describeRoute({
      tags: ["Spaces"],
      summary: "Disable an automatic Kanban column",
      description: "Remove an automatic Kanban column; its tasks show in their status columns again. Requires write permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceVirtualColumnListSchema, "Enabled automatic columns"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("param", VirtualColumnParamSchema),
    async (c) => {
      const { id, kind } = c.req.valid("param");
      const { internalId: spaceId, error } = await checkSpaceAccess(c, id, "write");
      if (error) return error;
      return respond(c, async () => ok(await spacesService.column.virtual.disable({ spaceId: spaceId!, kind })));
    },
  )

  // ==========================
  // WORMHOLES
  // ==========================

  .get(
    "/:id/wormholes",
    describeRoute({
      tags: ["Spaces"],
      summary: "List usable wormholes",
      description: "List wormholes whose source and destination the current actor may write.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceWormholeListSchema, "Usable wormholes"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const { internalId: sourceSpaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (error) return error;
      return respond(c, async () =>
        ok(await projectWormholes(await spacesService.wormhole.listUsable({ sourceSpaceId: sourceSpaceId!, actor: spaceRequest(c) }))),
      );
    },
  )

  .get(
    "/:id/wormholes/configured",
    describeRoute({
      tags: ["Spaces"],
      summary: "List configured wormholes",
      description: "List configured wormholes for source-space administrators. Inaccessible destinations are redacted.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceWormholeListSchema, "Configured wormholes"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const { internalId: sourceSpaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      return respond(c, async () => {
        const result = await spacesService.wormhole.listConfigured({ sourceSpaceId: sourceSpaceId!, actor: spaceRequest(c) });
        if (!result.ok) return result;
        return ok(await projectWormholes(result.data));
      });
    },
  )

  .get(
    "/:id/wormhole-destinations",
    describeRoute({
      tags: ["Spaces"],
      summary: "List wormhole destinations",
      description:
        "List other spaces where the current actor is also an administrator, with their columns: the first `limit` by name (20 unless asked), those whose name or description holds `q`, or the one `space` names.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceWormholeDestinationListSchema, "Available destinations"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v(
      "query",
      z.object({
        q: z.string().trim().max(300).optional().describe("Words in the destination space's name or description"),
        space: ResourceShortIdSchema.optional().describe("One destination space, such as the one an edited wormhole leads to"),
        limit: z.coerce.number().int().min(1).max(50).default(WORMHOLE_DESTINATION_PAGE).describe("How many destinations to return"),
      }),
    ),
    async (c) => {
      const { internalId: sourceSpaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      const query = c.req.valid("query");
      return respond(c, async () => {
        const result = await spacesService.wormhole.listDestinations({
          sourceSpaceId: sourceSpaceId!,
          actor: spaceRequest(c),
          query: query.q || undefined,
          spaceShortIds: query.space ? [query.space] : undefined,
          limit: query.limit,
        });
        if (!result.ok) return result;
        return ok(await projectWormholeDestinations(result.data));
      });
    },
  )

  .post(
    "/:id/wormholes",
    describeRoute({
      tags: ["Spaces"],
      summary: "Create wormhole",
      description: "Create a reusable route to a column in another administered space.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceWormholeSchema, "Created wormhole"),
        400: jsonResponse(ErrorResponseSchema, "Invalid destination"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space or destination not found"),
        409: jsonResponse(ErrorResponseSchema, "Wormhole already exists"),
      },
    }),
    v("json", CreateWormholeSchema),
    async (c) => {
      const { internalId: sourceSpaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      const data = c.req.valid("json");
      const targetColumnId = await resolvePublicId("columns", data.targetColumnId);
      if (!targetColumnId) return respond(c, fail(err.notFound("Destination column")));
      return respond(
        c,
        projectMutation(
          spacesService.wormhole.create({
            sourceSpaceId: sourceSpaceId!,
            data: { ...data, targetColumnId },
            actor: spaceRequest(c),
          }),
          projectWormholes,
        ),
      );
    },
  )

  .patch(
    "/:id/wormholes/:wormholeId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Update wormhole",
      description: "Update a wormhole destination or color.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceWormholeSchema, "Updated wormhole"),
        400: jsonResponse(ErrorResponseSchema, "Invalid destination"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Wormhole or destination not found"),
        409: jsonResponse(ErrorResponseSchema, "Wormhole already exists"),
      },
    }),
    v("json", UpdateWormholeSchema),
    async (c) => {
      const { internalId: sourceSpaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      const wormholeId = await resolvePublicId("wormholes", c.req.param("wormholeId") ?? "");
      if (!wormholeId) return respond(c, fail(err.notFound("Wormhole")));
      const data = c.req.valid("json");
      const targetColumnId = data.targetColumnId ? ((await resolvePublicId("columns", data.targetColumnId)) ?? undefined) : undefined;
      if (data.targetColumnId && !targetColumnId) return respond(c, fail(err.notFound("Destination column")));
      return respond(
        c,
        projectMutation(
          spacesService.wormhole.update({
            sourceSpaceId: sourceSpaceId!,
            id: wormholeId,
            data: { ...data, targetColumnId },
            actor: spaceRequest(c),
          }),
          projectWormholes,
        ),
      );
    },
  )

  .put(
    "/:id/wormholes/order",
    describeRoute({
      tags: ["Spaces"],
      summary: "Reorder wormholes",
      description: "Set the display order of every wormhole in a source space.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Wormholes reordered"),
        400: jsonResponse(ErrorResponseSchema, "Invalid wormhole list"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", ReorderWormholesSchema),
    async (c) => {
      const { internalId: sourceSpaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      const wormholeIds = await resolvePublicIds("wormholes", c.req.valid("json").wormholeIds);
      if (!wormholeIds) return respond(c, fail(err.notFound("Wormhole")));
      return respondMessage(
        c,
        spacesService.wormhole.reorder({
          sourceSpaceId: sourceSpaceId!,
          wormholeIds,
          actor: spaceRequest(c),
        }),
        "wormholesReordered",
      );
    },
  )

  .delete(
    "/:id/wormholes/:wormholeId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete wormhole",
      description: "Delete a wormhole. Destination access is not required so stale links remain removable.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Wormhole deleted"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Wormhole not found"),
      },
    }),
    async (c) => {
      const { internalId: sourceSpaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      const wormholeId = await resolvePublicId("wormholes", c.req.param("wormholeId") ?? "");
      if (!wormholeId) return respond(c, fail(err.notFound("Wormhole")));
      return respondMessage(
        c,
        spacesService.wormhole.remove({
          sourceSpaceId: sourceSpaceId!,
          id: wormholeId,
          actor: spaceRequest(c),
        }),
        "wormholeDeleted",
      );
    },
  )

  // ==========================
  // TAGS
  // ==========================

  // Create Tag
  .post(
    "/:id/tags",
    describeRoute({
      tags: ["Spaces"],
      summary: "Create tag",
      description: "Add a new tag to a space.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceTagSchema, "Created tag"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request or duplicate name"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", CreateTagSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const data = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      return respond(c, projectMutation(spacesService.tag.create({ spaceId: spaceId!, data }), projectTags));
    },
  )

  // Update Tag
  .patch(
    "/:id/tags/:tagId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Update tag",
      description: "Update a tag's name or color.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceTagSchema, "Updated tag"),
        400: jsonResponse(ErrorResponseSchema, "Duplicate name"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Tag not found"),
      },
    }),
    v("json", UpdateTagSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const tagId = c.req.param("tagId") ?? "";
      const data = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const tagCheck = await requireTagInSpace(spaceId!, tagId);
      if (!tagCheck.ok) return respond(c, tagCheck);
      return respond(c, projectMutation(spacesService.tag.update({ id: tagCheck.data.id, data }), projectTags));
    },
  )

  // Delete Tag
  .delete(
    "/:id/tags/:tagId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete tag",
      description: "Delete a tag (removes from all items).",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Tag deleted"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Tag not found"),
      },
    }),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const tagId = c.req.param("tagId") ?? "";

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const tagCheck = await requireTagInSpace(spaceId!, tagId);
      if (!tagCheck.ok) return respond(c, tagCheck);
      return respondMessage(c, spacesService.tag.remove({ id: tagCheck.data.id }), "tagDeleted");
    },
  )

  // ==========================
  // TEMPLATES
  // ==========================

  .get(
    "/:id/templates",
    describeRoute({
      tags: ["Spaces"],
      summary: "List templates",
      description: "List the task and event templates of a space, ordered by kind and name. Requires read access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemTemplateListSchema, "Templates"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("query", TemplateListQuerySchema),
    async (c) => {
      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (error) return error;
      const templates = await spacesService.template.list({ spaceId: spaceId!, kind: c.req.valid("query").kind });
      return respond(c, ok(await projectTemplates(templates)));
    },
  )

  .post(
    "/:id/templates",
    describeRoute({
      tags: ["Spaces"],
      summary: "Create template",
      description: `Create a task or event template. Requires write access; names are unique per space and kind, and a space keeps at most ${MAX_ITEM_TEMPLATES_PER_KIND} templates per kind.`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemTemplateSchema, "Created template"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Write access required"),
        404: jsonResponse(ErrorResponseSchema, "Space or tag not found"),
        409: jsonResponse(ErrorResponseSchema, "Name taken or template limit reached"),
      },
    }),
    v("json", CreateItemTemplateSchema),
    async (c) => {
      const { internalId: spaceId, user, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (error) return error;
      const data = await resolveTemplateTags(spaceId!, c.req.valid("json"));
      if (!data.ok) return respond(c, data);
      return respond(
        c,
        projectMutation(
          spacesService.template.create({ spaceId: spaceId!, data: data.data, createdBy: user?.id ?? null }),
          projectTemplates,
        ),
      );
    },
  )

  .get(
    "/:id/templates/:templateId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Get template",
      description: "Get one template of a space. Requires read access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemTemplateSchema, "Template"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Template not found"),
      },
    }),
    async (c) => {
      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (error) return error;
      const template = await requireTemplateInSpace(spaceId!, c.req.param("templateId") ?? "");
      if (!template.ok) return respond(c, template);
      const [projected] = await projectTemplates([template.data]);
      return respond(c, ok(projected!));
    },
  )

  .patch(
    "/:id/templates/:templateId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Update template",
      description:
        "Change template fields; tag and assignee lists are replaced. Requires write access. Items already created stay as they are.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemTemplateSchema, "Updated template"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Write access required"),
        404: jsonResponse(ErrorResponseSchema, "Template or tag not found"),
        409: jsonResponse(ErrorResponseSchema, "Name taken"),
      },
    }),
    v("json", UpdateItemTemplateSchema),
    async (c) => {
      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (error) return error;
      const template = await requireTemplateInSpace(spaceId!, c.req.param("templateId") ?? "");
      if (!template.ok) return respond(c, template);
      const data = await resolveTemplateTags(spaceId!, c.req.valid("json"));
      if (!data.ok) return respond(c, data);
      return respond(c, projectMutation(spacesService.template.update({ id: template.data.id, data: data.data }), projectTemplates));
    },
  )

  .delete(
    "/:id/templates/:templateId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete template",
      description: "Delete a template. Requires write access. Items created from it stay.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Template deleted"),
        403: jsonResponse(ErrorResponseSchema, "Write access required"),
        404: jsonResponse(ErrorResponseSchema, "Template not found"),
      },
    }),
    async (c) => {
      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (error) return error;
      const template = await requireTemplateInSpace(spaceId!, c.req.param("templateId") ?? "");
      if (!template.ok) return respond(c, template);
      return respondMessage(c, spacesService.template.remove({ id: template.data.id }), "templateDeleted");
    },
  )

  .get(
    "/:id/templates/:templateId/draft",
    describeRoute({
      tags: ["Spaces"],
      summary: "Draft an item from a template",
      description:
        "Fill a new task or event from a template: the proposed dates and the create request for one of them, with placeholders resolved. Nothing is saved; post the item to create it. Requires write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(ItemTemplateDraftSchema, "Proposed dates and the filled item"),
        400: jsonResponse(ErrorResponseSchema, "Invalid date or time zone"),
        403: jsonResponse(ErrorResponseSchema, "Write access required"),
        404: jsonResponse(ErrorResponseSchema, "Template not found"),
      },
    }),
    v("query", ItemTemplateDraftQuerySchema),
    async (c) => {
      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (error) return error;
      const template = await requireTemplateInSpace(spaceId!, c.req.param("templateId") ?? "");
      if (!template.ok) return respond(c, template);
      const [projected] = await projectTemplates([template.data]);
      const query = c.req.valid("query");
      const draft = await spacesService.template.draft({
        template: projected!,
        date: query.date,
        noDate: query.noDate === "true",
        timeZone: query.timeZone ?? getTimeZone(c),
        locale: getLocale(c),
      });
      if (!draft.ok) return respond(c, draft);
      return respond(c, ok({ templateId: projected!.id, kind: projected!.kind, ...draft.data }));
    },
  )

  // ==========================
  // ITEMS
  // ==========================

  // List Items (plain board snapshot)
  .get(
    "/:id/items",
    describeRoute({
      tags: ["Spaces"],
      summary: "List items",
      description: "List all items in a space (board view).",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemListSchema, "List of items"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const includeCompleted = c.req.query("includeCompleted") === "true";

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "read");
      if (error) return error;

      const result = await spacesService.item.list({ spaceId: spaceId!, includeCompleted, viewer: getReactionViewer(c) });
      return respond(c, ok(await projectItems(result.items)));
    },
  )

  // List Items with filtering, sorting, and pagination
  .post(
    "/:id/items/filter",
    auth.readOnly,
    describeRoute({
      tags: ["Spaces"],
      summary: "List items with filters",
      description:
        "List items with filtering, sorting, and pagination support. itemIds restricts results to up to 100 public item IDs; unknown or deleted IDs do not match.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(ItemFilterResponseSchema, "Filtered items with pagination"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", ItemFilterSchema),
    async (c) => {
      const user = getUserBackedActor(c);
      const spaceShortId = c.req.param("id") ?? "";
      const filter = c.req.valid("json");
      if (filter.assignedTo === "me" && !user) return respond(c, fail(err.forbidden("The me filter requires a user-backed actor")));

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "read");
      if (error) return error;
      const resolvedFilter = await resolveItemFilter(spaceId!, filter);
      if (!resolvedFilter.ok) return respond(c, resolvedFilter);
      const dateConfig = getDateConfig(c);
      const result = await spacesService.item.listFiltered({
        spaceId: spaceId!,
        filter: resolvedFilter.data,
        currentUserId: user?.id,
        viewer: getReactionViewer(c),
        dateConfig,
      });
      const publicResult = await projectItemListResult(result, filter.groupBy);
      return respond(
        c,
        ok({ ...publicResult, items: publicResult.items.map((item) => ({ ...item, overdue: isTaskOverdue(item, dateConfig) })) }),
      );
    },
  )

  // List assignable principals for assignee pickers
  .get(
    "/:id/assignable-users",
    describeRoute({
      tags: ["Spaces"],
      summary: "List assignable people and service accounts",
      description:
        "List people with effective access and active service accounts with their own direct access to this space that can be assigned to items: up to 20, sorted by name, with exact name matches first. Requires write access, since this is the assignee picker's directory.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceAssignableUserListSchema, "Assignable people and service accounts"),
        400: jsonResponse(ErrorResponseSchema, "Invalid query"),
        403: jsonResponse(ErrorResponseSchema, "Write access required"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("query", AssignableUsersQuerySchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const query = c.req.valid("query");

      // This is the assignee picker's data source, so it needs the permission
      // that assigning needs. Read access to a space's items is not a reason to
      // be handed a searchable directory of everyone who can see it.
      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const excludeUserIds = parseUuidCsv(query.exclude_user_ids, "exclude_user_ids");
      if (!excludeUserIds.ok) return respond(c, excludeUserIds);

      const users = await spacesService.item.listAssignableUsers({
        spaceId: spaceId!,
        search: query.search,
        excludeUserIds: excludeUserIds.data,
        kind: query.kind,
      });
      return respond(c, ok(users));
    },
  )

  // Create Item
  .post(
    "/:id/items",
    describeRoute({
      tags: ["Spaces"],
      summary: "Create item",
      description:
        "Create a new item (event, todo, or ticket). requestKey deduplicates identical retries by the same actor for 24 hours. A task deadline is YYYY-MM-DD (all-day, default) or an ISO date-time (timed); deadlineAllDay identifies date-only responses.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemSchema, "Created item"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        409: jsonResponse(ErrorResponseSchema, "Occurrence or request-key conflict (IDEMPOTENCY_CONFLICT / CREATE_RESULT_GONE)"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", CreateItemSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const data = c.req.valid("json");

      const { proof, internalId: spaceId, user, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      if (data.requestKey) {
        const replay = await authorizedSpace.replayCreate(proof!, {
          data,
          actor: getSpaceActivityActor(c),
          access: auth.getAuthority(c),
        });
        if (!replay.ok) return respond(c, replay);
        if (replay.data) return respond(c, ok(replay.data));
      }
      const resolvedData = await resolveItemData(spaceId!, data);
      if (!resolvedData.ok) return respond(c, resolvedData);
      return respond(
        c,
        authorizedSpace.createItem(proof!, {
          data: resolvedData.data,
          publicRequest: data,
          createdBy: user?.id ?? null,
          dateConfig: getDateConfig(c),
          actor: getSpaceActivityActor(c),
          access: auth.getAuthority(c),
        }),
      );
    },
  )

  // Get Item
  .get(
    "/:id/items/:itemId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Get item",
      description: "Get item details with assignees and tags.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemSchema, "Item details"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item not found"),
      },
    }),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const itemId = c.req.param("itemId") ?? "";

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "read");
      if (error) return error;
      const item = await requireItemInSpace(spaceId!, itemId, getReactionViewer(c));
      if (!item.ok) return respond(c, item);
      return respond(c, ok((await projectItems([item.data]))[0]!));
    },
  )

  // Update Item
  .patch(
    "/:id/items/:itemId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Update item",
      description:
        "Update item properties. Use addAssigneeIds/removeAssigneeIds for concurrent assignment edits. A stale expectedTitle or expectedDescription returns TITLE_CONFLICT or DESCRIPTION_CONFLICT (409). A task deadline is YYYY-MM-DD (all-day) or an ISO date-time (timed); null clears it. Responses include deadlineAllDay.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemSchema, "Updated item"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item not found"),
        409: jsonResponse(
          ErrorResponseSchema,
          "Dropping a claim holder from assigneeIds requires their claimId, or claimId with force for another actor; release a claim before converting a task to an event",
        ),
      },
    }),
    v("json", UpdateItemSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const itemId = c.req.param("itemId") ?? "";
      const data = c.req.valid("json");

      const { proof, internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const itemCheck = await requireItemInSpace(spaceId!, itemId);
      if (!itemCheck.ok) return respond(c, itemCheck);
      const resolvedData = await resolveItemData(spaceId!, data);
      if (!resolvedData.ok) return respond(c, resolvedData);
      return respond(
        c,
        projectMutation(
          authorizedSpace.updateItem(proof!, {
            id: itemCheck.data.id,
            data: resolvedData.data,
            dateConfig: getDateConfig(c),
            actor: getSpaceActivityActor(c),
            access: auth.getAuthority(c),
          }),
          projectItems,
        ),
      );
    },
  )

  // Split Recurring Item
  .post(
    "/:id/items/:itemId/recurrence/split",
    describeRoute({
      tags: ["Spaces"],
      summary: "Split recurring item",
      description: "Atomically split a recurring series and move future occurrence data to the new series.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemSchema, "Created recurring series"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item or occurrence not found"),
      },
    }),
    v("json", SplitRecurringItemSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const itemId = c.req.param("itemId") ?? "";
      const data = c.req.valid("json");

      const { internalId: spaceId, user, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const itemCheck = await requireItemInSpace(spaceId!, itemId);
      if (!itemCheck.ok) return respond(c, itemCheck);
      return respond(
        c,
        projectMutation(
          spacesService.item.splitRecurring({
            id: itemCheck.data.id,
            data,
            createdBy: user?.id ?? null,
            dateConfig: getDateConfig(c),
          }),
          projectItems,
        ),
      );
    },
  )

  // Remove events of a series
  .post(
    "/:id/items/:itemId/recurrence/remove",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete events of a recurring item",
      description:
        "Delete one event of a recurring series, or that event and all following ones, in one step. itemId is the series; recurrenceId is the original time of the event. Events changed on their own go with their date. A series with no event left is deleted. Deleting an event again changes nothing and answers removed false.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(RecurrenceRemovalSchema, "What was deleted"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item or occurrence not found"),
      },
    }),
    v("json", RemoveRecurrenceSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const itemId = c.req.param("itemId") ?? "";
      const data = c.req.valid("json");

      const { proof, internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const itemCheck = await requireItemInSpace(spaceId!, itemId);
      if (!itemCheck.ok) return respond(c, itemCheck);
      return respond(
        c,
        authorizedSpace.removeRecurrence(proof!, {
          id: itemCheck.data.id,
          data,
          access: spaceRequest(c).authority,
          actor: getSpaceActivityActor(c),
          dateConfig: getDateConfig(c),
        }),
      );
    },
  )

  // Delete Item
  .delete(
    "/:id/items/:itemId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Delete item",
      description:
        "Delete an item. A series is deleted with all its events; an event of a series with a row of its own only deletes that event.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Item deleted"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item not found"),
      },
    }),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const itemId = c.req.param("itemId") ?? "";

      const { proof, internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const itemCheck = await requireItemInSpace(spaceId!, itemId);
      if (!itemCheck.ok) return respond(c, itemCheck);
      return respondMessage(
        c,
        authorizedSpace.removeItem(proof!, {
          id: itemCheck.data.id,
          access: spaceRequest(c).authority,
          actor: getSpaceActivityActor(c),
          dateConfig: getDateConfig(c),
        }),
        "itemDeleted",
      );
    },
  )

  // Move Item
  .post(
    "/:id/items/:itemId/move",
    describeRoute({
      tags: ["Spaces"],
      summary: "Move item",
      description:
        "Move an item to a column (Kanban drag and drop). Pass afterItemId or beforeItemId to place it directly next to that item of the target column; the server reads the column, including items a paged client has not loaded, and renumbers ranks when no gap is left. An explicit rank is stored as given and is ignored when an anchor is set. Without an anchor or rank, the item goes to the top of the column.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemSchema, "Moved item"),
        400: jsonResponse(ErrorResponseSchema, "Invalid column or position"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item, column, or neighboring item not found"),
        409: jsonResponse(ErrorResponseSchema, "Neighboring item left the target column, or a completion change meets a claim or blocker"),
      },
    }),
    v("json", MoveItemSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const itemId = c.req.param("itemId") ?? "";
      const { columnId, afterItemId, beforeItemId, rank, completed, claimId, force } = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const itemCheck = await requireItemInSpace(spaceId!, itemId);
      if (!itemCheck.ok) return respond(c, itemCheck);
      const column = await requireColumnInSpace(spaceId!, columnId);
      if (!column.ok) return respond(c, column);
      const anchorShortId = afterItemId ?? beforeItemId;
      const anchor = anchorShortId ? await resolveSpacePublicIds("items", spaceId!, [anchorShortId]) : [];
      if (!anchor) return respond(c, fail(err.notFound("Neighboring item")));
      const [anchorId] = anchor;
      return respond(
        c,
        projectMutation(
          spacesService.item.move({
            id: itemCheck.data.id,
            columnId: column.data.id,
            afterItemId: afterItemId ? anchorId : undefined,
            beforeItemId: beforeItemId ? anchorId : undefined,
            rank,
            completed,
            claimId,
            force,
            actor: getSpaceActivityActor(c),
          }),
          projectItems,
        ),
      );
    },
  )

  .post(
    "/:id/items/:itemId/wormholes/:wormholeId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Move item through wormhole",
      description:
        "Atomically transfer an item to the configured destination after rechecking write access to both spaces. A transfer ends the task's claim: the holder sends its claimId, anyone else takes it over with force.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(WormholeTransferResultSchema, "Transferred item"),
        400: jsonResponse(ErrorResponseSchema, "Item cannot be transferred"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item or wormhole not found"),
        409: jsonResponse(ErrorResponseSchema, "Wormhole destination changed, or the transfer meets a claim"),
      },
    }),
    v("json", TransferItemSchema),
    async (c) => {
      const { internalId: sourceSpaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (error) return error;
      const item = await requireItemInSpace(sourceSpaceId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      const wormholeId = await resolvePublicId("wormholes", c.req.param("wormholeId") ?? "");
      if (!wormholeId) return respond(c, fail(err.notFound("Wormhole")));
      const { claimId, force } = c.req.valid("json");
      return respond(c, async () => {
        const result = await spacesService.wormhole.transfer({
          sourceSpaceId: sourceSpaceId!,
          itemId: item.data.id,
          wormholeId,
          actor: spaceRequest(c),
          workActor: getSpaceActivityActor(c),
          claimId,
          force,
        });
        if (!result.ok) return result;
        const [projectedItem, projectedDestination] = await Promise.all([
          projectItems([result.data.item]),
          projectWormholeTargets([result.data.destination]),
        ]);
        return ok({
          ...result.data,
          item: projectedItem[0]!,
          destination: projectedDestination[0]!,
        });
      });
    },
  )

  .get(
    "/:id/items/:itemId/blocks/page",
    describeRoute({
      tags: ["Spaces"],
      summary: "List a page of dependent tasks",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            items: z.array(SpaceTaskDependentSchema),
            page: z.number(),
            perPage: z.number(),
            total: z.number(),
            hasNext: z.boolean(),
          }),
          "Dependent tasks page",
        ),
      },
    }),
    v("query", CommentPageQuerySchema.pick({ page: true, per_page: true })),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      const query = c.req.valid("query");
      const page = await spacesService.item.dependencies.listBlocksPage({
        blockerItemId: item.data.id,
        page: query.page,
        perPage: query.per_page,
      });
      return respond(c, ok({ ...page, items: await projectTaskDependents(page.items) }));
    },
  )
  .get(
    "/:id/items/:itemId/work",
    describeRoute({
      tags: ["Spaces"],
      summary: "Read task work state",
      ...requiresAuth,
      responses: { 200: jsonResponse(TaskWorkSchema, "Current claim, progress and last completion result") },
    }),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(c, ok(await taskWork.read(item.data.id)));
    },
  )
  .post(
    "/:id/items/:itemId/claim",
    describeRoute({
      tags: ["Spaces"],
      summary: "Claim task work",
      description:
        "Claim an open task. Claiming as a person or a service account other than a personal automation key also assigns you to the task.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(TaskWorkSchema, "Updated task work"),
        409: jsonResponse(ErrorResponseSchema, "Claim or task conflict"),
      },
    }),
    v("json", ClaimTaskSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(
        c,
        taskWork.change({
          itemId: item.data.id,
          spaceId: access.internalId!,
          actor: getSpaceActivityActor(c),
          authority: auth.getAuthority(c),
          operation: "claim",
          ...c.req.valid("json"),
        }),
      );
    },
  )
  .post(
    "/:id/items/:itemId/release",
    describeRoute({
      tags: ["Spaces"],
      summary: "Release task work",
      description:
        "Releasing your own claim keeps you assigned. A forced release of another account's claim also removes it from the assignees.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(TaskWorkSchema, "Updated task work"),
        409: jsonResponse(ErrorResponseSchema, "Claim or task conflict"),
      },
    }),
    v("json", ReleaseTaskSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(
        c,
        taskWork.change({
          itemId: item.data.id,
          spaceId: access.internalId!,
          actor: getSpaceActivityActor(c),
          authority: auth.getAuthority(c),
          operation: "release",
          ...c.req.valid("json"),
        }),
      );
    },
  )
  .post(
    "/:id/items/:itemId/progress",
    describeRoute({
      tags: ["Spaces"],
      summary: "Progress task work",
      ...requiresAuth,
      responses: {
        200: jsonResponse(TaskWorkSchema, "Updated task work"),
        409: jsonResponse(ErrorResponseSchema, "Claim or task conflict"),
      },
    }),
    v("json", ProgressTaskSchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "write");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      return respond(
        c,
        taskWork.change({
          itemId: item.data.id,
          spaceId: access.internalId!,
          actor: getSpaceActivityActor(c),
          authority: auth.getAuthority(c),
          operation: "progress",
          ...c.req.valid("json"),
        }),
      );
    },
  )
  .get(
    "/:id/items/:itemId/activity",
    describeRoute({
      tags: ["Spaces"],
      summary: "Read task activity",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({ data: z.array(SpaceActivitySchema.extend({ row: SpaceActivityRowSchema })), nextCursor: z.string().nullable() }),
          "Activity page",
        ),
      },
    }),
    v("query", OverviewActivityQuerySchema),
    async (c) => {
      const access = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (access.error) return access.error;
      const item = await requireItemInSpace(access.internalId!, c.req.param("itemId") ?? "");
      if (!item.ok) return respond(c, item);
      try {
        const history = await spacesService.item.history({
          subject: c.get("accessSubject"),
          spaceId: access.internalId!,
          itemId: item.data.id,
          ...c.req.valid("query"),
          authority: auth.getAuthority(c),
          caller: {
            cookie: c.req.header("Cookie"),
            authorization: c.req.header("Authorization"),
            requestId: c.req.header("X-Request-Id"),
            traceparent: c.req.header("traceparent"),
            tracestate: c.req.header("tracestate"),
            signal: c.req.raw.signal,
          },
          locale: getLocale(c),
          timeZone: getTimeZone(c),
        });
        return respond(
          c,
          ok({
            data: history.entries.map(({ event, row }) => ({
              ...event,
              space: { id: event.space.shortId, name: event.space.name, color: event.space.color },
              item: event.item ? { id: event.item.shortId, title: event.item.title } : null,
              row,
            })),
            nextCursor: history.nextCursor,
          }),
        );
      } catch (error) {
        if (error instanceof InvalidActivityCursorError) return respond(c, fail(err.badInput(error.message)));
        throw error;
      }
    },
  )

  // Set Completed
  .post(
    "/:id/items/:itemId/completed",
    describeRoute({
      tags: ["Spaces"],
      summary: "Set completed status",
      description: "Mark an unblocked item as completed or reopen it and move it to the first matching workflow status when needed.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(SpaceItemSchema, "Updated item"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Item not found"),
        409: jsonResponse(ErrorResponseSchema, "Task has active blockers, or the completion change meets another claim"),
      },
    }),
    v("json", SetCompletedSchema),
    async (c) => {
      const spaceShortId = c.req.param("id") ?? "";
      const itemId = c.req.param("itemId") ?? "";
      const { completed, result, commit, claimId, force } = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
      if (error) return error;
      const itemCheck = await requireItemInSpace(spaceId!, itemId);
      if (!itemCheck.ok) return respond(c, itemCheck);
      return respond(
        c,
        projectMutation(
          spacesService.item.setCompleted({
            id: itemCheck.data.id,
            expectedSpaceId: spaceId!,
            completed,
            result,
            commit,
            claimId,
            force,
            actor: getSpaceActivityActor(c),
          }),
          projectItems,
        ),
      );
    },
  )

  // ==========================
  // COMMENTS
  // ==========================

  .route("/", discussionRoutes())

  // RESOURCE API KEYS
  // ==========================

  .get(
    "/:id/api-keys",
    describeRoute({
      tags: ["Spaces"],
      summary: "List space API keys",
      description: "List active resource-bound API keys for this space. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ items: z.array(SpaceApiKeySchema) }), "Space API keys"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);

      const { proof, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;

      return respond(c, async () => ok({ items: await authorizedSpace.keys(proof!) }));
    },
  )

  .post(
    "/:id/api-keys",
    // A resource API key outlives the phone: the mobile app cannot create one.
    auth.rejectAppSession,
    describeRoute({
      tags: ["Spaces"],
      summary: "Create space API key",
      description: "Create a resource-bound API key for this space. The raw token is returned once. Requires admin permission.",
      ...requiresAuth,
      responses: {
        201: jsonResponse(CreateSpaceApiKeyResponseSchema, "Space API key created"),
        400: jsonResponse(ErrorResponseSchema, "Failed to create API key"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    v("json", CreateSpaceApiKeySchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      const data = c.req.valid("json");
      const { space, proof, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;

      return respond(
        c,
        authorizedSpace.createKey(proof!, {
          actor: user,
          spaceName: space?.name ?? "Space",
          data: {
            name: data.name,
            expiresAt: data.expiresAt,
            permission: data.permission,
          },
        }),
        201,
      );
    },
  )

  .delete(
    "/:id/api-keys/:credentialId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Revoke space API key",
      description: "Revoke a resource-bound API key for this space. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Space API key revoked"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "API key not found"),
      },
    }),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      const credentialId = c.req.param("credentialId") ?? "";
      const { proof, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;

      return respond(c, async () => {
        const result = await authorizedSpace.revokeKey(proof!, { credentialId, actor: user });
        return result.ok ? ok({ message: spacesMessages(getLocale(c)).apiKeyRevoked }) : result;
      });
    },
  )

  // ==========================
  // ACCESS CONTROL
  // ==========================

  // List Access Entries
  .get(
    "/:id/access",
    describeRoute({
      tags: ["Spaces"],
      summary: "List access entries",
      description: "List all access entries for a space. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(AccessEntrySchema), "Access entries"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const { proof, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;

      const entries = await authorizedSpace.grants(proof!, {
        canManageTarget: true,
        cloudAdmin: userFromActor(c.get("actor"))?.roles.includes("admin"),
        locale: getLocale(c),
      });
      return respond(c, ok(entries.items));
    },
  )

  // List who has access, read-only
  .get(
    "/:id/access/members",
    describeRoute({
      tags: ["Spaces"],
      summary: "List who has access",
      description:
        "Names and roles of everyone with access to a space, read-only. Requires read permission of one's own: public access alone does not show who else has access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(AccessMemberSchema), "Who has access"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
      if (error) return error;
      const member = await spaceRequest(c).permissions.require(spaceMember, spaceId!, "read");
      if (!member.ok) return respond(c, fail(err.forbidden("Access denied")));
      const entries = await authorizedSpace.members(member.data);
      return respond(c, ok(entries.items.map(toAccessMember)));
    },
  )

  // Grant Access
  .post(
    "/:id/access",
    describeRoute({
      tags: ["Spaces"],
      summary: "Grant access",
      description: "Grant access to a user, group, service account, all signed-in users, or public. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(AccessEntrySchema, "Created access entry"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Space, user, or group not found"),
        409: jsonResponse(ErrorResponseSchema, "Principal already has access"),
      },
    }),
    v("json", GrantAccessSchema),
    async (c) => {
      const { principal, permission } = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;
      return respond(
        c,
        spacesService.access.grant({
          spaceId: spaceId!,
          principal,
          permission,
          caller: { ...auth.getAuthority(c), locale: getLocale(c) },
        }),
      );
    },
  )

  // Update Access
  .patch(
    "/:id/access/:accessId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Update access permission",
      description: "Update the permission level for an access entry. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Access updated"),
        409: jsonResponse(ErrorResponseSchema, "Cannot remove the last manager"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Access entry not found"),
      },
    }),
    v("json", UpdateAccessSchema),
    async (c) => {
      const accessId = c.req.param("accessId") ?? "";
      const { permission } = c.req.valid("json");

      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;

      return respondMessage(
        c,
        spacesService.access.update({
          spaceId: spaceId!,
          accessId,
          permission,
          caller: { ...auth.getAuthority(c), locale: getLocale(c) },
        }),
        "accessUpdated",
      );
    },
  )

  // Revoke Access
  .delete(
    "/:id/access/:accessId",
    describeRoute({
      tags: ["Spaces"],
      summary: "Revoke access",
      description: "Remove an access entry. Cannot remove the last access entry. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Access revoked"),
        409: jsonResponse(ErrorResponseSchema, "Cannot remove the last manager"),
        400: jsonResponse(ErrorResponseSchema, "Cannot remove last access entry"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Access entry not found"),
      },
    }),
    async (c) => {
      const accessId = c.req.param("accessId") ?? "";

      const { internalId: spaceId, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "admin");
      if (error) return error;

      return respondMessage(
        c,
        spacesService.access.remove({
          spaceId: spaceId!,
          accessId,
          caller: { ...auth.getAuthority(c), locale: getLocale(c) },
        }),
        "accessRevoked",
      );
    },
  );

// Global Cloud admins can repair Space ownership and remove abandoned Spaces,
// but this route intentionally exposes no Space content or resource settings.
const adminApp = new Hono<AuthContext>()
  .use(auth.requireRole("admin"))
  .get(
    "/",
    auth.requireOAuthScope("read", "admin"),
    describeRoute({
      tags: ["Spaces Admin"],
      summary: "List Spaces for access recovery",
      description: "Lists Space metadata and access counts without calendar export tokens. Requires Cloud admin.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            items: z.array(SpaceSchema.omit({ icalToken: true }).extend({ permissionCount: z.number() })),
            page: z.number(),
            perPage: z.number(),
            total: z.number(),
            hasNext: z.boolean(),
            summary: z.object({ total: z.number(), orphaned: z.number(), totalPermissions: z.number() }),
          }),
          "Space metadata and access counts",
        ),
        403: jsonResponse(ErrorResponseSchema, "Cloud admin required"),
      },
    }),
    v("query", PaginationQuerySchema.extend({ search: z.string().max(200).optional() })),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const query = c.req.valid("query");
      const filter = { query: query.search };
      const [spaces, summary] = await Promise.all([
        spacesService.space.admin.list({ pagination: parsePagination(query), filter }),
        spacesService.space.admin.summary({ filter }),
      ]);
      return respond(
        c,
        ok({
          ...spaces,
          items: await projectSpaces(spaces.items.map(({ icalToken: _icalToken, ...item }) => item)),
          summary: { total: summary.total, orphaned: summary.orphaned, totalPermissions: summary.totalPermissions },
        }),
      );
    },
  )
  .get(
    "/activity",
    auth.requireOAuthScope("read", "admin"),
    describeRoute({
      tags: ["Spaces Admin"],
      summary: "Read spaces administration activity",
      description: "Returns up to 100 space records with access previews and activity counts, without content. Requires Cloud admin.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            page: z.number(),
            total: z.number(),
            hasMore: z.boolean(),
            items: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                description: z.string().nullable(),
                color: z.string().optional(),
                openItems: z.number(),
                lastChangeAt: z.string().nullable(),
                permissionCount: z.number(),
                changes: z.number(),
                access: z.array(
                  z.object({
                    kind: z.enum(["user", "group", "service_account", "authenticated"]),
                    id: z.string().nullable(),
                    name: z.string(),
                    avatarHash: z.string().nullable(),
                  }),
                ),
              }),
            ),
          }),
          "Administration rows",
        ),
        400: jsonResponse(ErrorResponseSchema, "Invalid query"),
        403: jsonResponse(ErrorResponseSchema, "Cloud admin required"),
      },
    }),
    v(
      "query",
      z.object({
        page: PaginationQuerySchema.shape.page,
        search: z.string().trim().optional(),
        view: z.enum(["noaccess", "quiet"]).optional(),
      }),
    ),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      return respond(c, ok(await readAdminActivity({ ...c.req.valid("query"), now: new Date() })));
    },
  )
  .get(
    "/:id/access",
    describeRoute({
      tags: ["Spaces Admin"],
      summary: "List Space access for recovery",
      description: "List access entries without granting access to Space content. Requires Cloud admin.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(AccessEntrySchema), "Access entries"),
        403: jsonResponse(ErrorResponseSchema, "Cloud admin required"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const { internalId: spaceId, error } = await requireExistingSpace(c, c.req.param("id") ?? "");
      if (error) return error;
      const entries = await spacesService.access.list({ spaceId: spaceId!, cloudAdmin: true, locale: getLocale(c) });
      return respond(c, ok(entries.items));
    },
  )
  .post(
    "/:id/access",
    describeRoute({
      tags: ["Spaces Admin"],
      summary: "Grant Space access for recovery",
      description: "Grant access without granting the Cloud admin access to Space content. Requires Cloud admin.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(AccessEntrySchema, "Created access entry"),
        403: jsonResponse(ErrorResponseSchema, "Cloud admin required"),
        404: jsonResponse(ErrorResponseSchema, "Space or principal not found"),
        409: jsonResponse(ErrorResponseSchema, "Principal already has access"),
      },
    }),
    v("json", GrantAccessSchema),
    async (c) => {
      const { internalId: spaceId, error } = await requireExistingSpace(c, c.req.param("id") ?? "");
      if (error) return error;
      const { principal, permission } = c.req.valid("json");
      return respond(
        c,
        spacesService.access.grant({
          spaceId: spaceId!,
          principal,
          permission,
          caller: { ...auth.getAuthority(c), locale: getLocale(c), authority: "administration" },
        }),
      );
    },
  )
  .patch(
    "/:id/access/:accessId",
    describeRoute({
      tags: ["Spaces Admin"],
      summary: "Update Space access for recovery",
      description: "Update an access entry while preserving at least one manager. Requires Cloud admin.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Access updated"),
        409: jsonResponse(ErrorResponseSchema, "Cannot remove the last manager"),
        403: jsonResponse(ErrorResponseSchema, "Cloud admin required"),
        404: jsonResponse(ErrorResponseSchema, "Space or access entry not found"),
      },
    }),
    v("json", UpdateAccessSchema),
    async (c) => {
      const { internalId: spaceId, error } = await requireExistingSpace(c, c.req.param("id") ?? "");
      if (error) return error;
      const accessId = c.req.param("accessId") ?? "";
      const { permission } = c.req.valid("json");
      return respondMessage(
        c,
        spacesService.access.update({
          spaceId: spaceId!,
          accessId,
          permission,
          caller: { ...auth.getAuthority(c), locale: getLocale(c), authority: "administration" },
        }),
        "accessUpdated",
      );
    },
  )
  .delete(
    "/:id/access/:accessId",
    describeRoute({
      tags: ["Spaces Admin"],
      summary: "Revoke Space access for recovery",
      description: "Revoke access while preserving at least one access entry and manager. Requires Cloud admin.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Access revoked"),
        400: jsonResponse(ErrorResponseSchema, "Cannot remove the last access entry"),
        409: jsonResponse(ErrorResponseSchema, "Cannot remove the last manager"),
        403: jsonResponse(ErrorResponseSchema, "Cloud admin required"),
        404: jsonResponse(ErrorResponseSchema, "Space or access entry not found"),
      },
    }),
    async (c) => {
      const { internalId: spaceId, error } = await requireExistingSpace(c, c.req.param("id") ?? "");
      if (error) return error;
      const accessId = c.req.param("accessId") ?? "";
      return respondMessage(
        c,
        spacesService.access.remove({
          spaceId: spaceId!,
          accessId,
          caller: { ...auth.getAuthority(c), locale: getLocale(c), authority: "administration" },
        }),
        "accessRevoked",
      );
    },
  )
  .delete(
    "/:id",
    describeRoute({
      tags: ["Spaces Admin"],
      summary: "Delete an abandoned Space",
      description: "Delete a Space without granting access to its content. Requires Cloud admin.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Space deleted"),
        403: jsonResponse(ErrorResponseSchema, "Cloud admin required"),
        404: jsonResponse(ErrorResponseSchema, "Space not found"),
      },
    }),
    async (c) => {
      const { internalId: spaceId, error } = await requireExistingSpace(c, c.req.param("id") ?? "");
      if (error) return error;
      return respondMessage(c, spacesService.space.remove({ id: spaceId!, actorId: expectUserBackedActor(c).id }), "spaceDeleted");
    },
  );

// ==========================
// Calendar API (mounted as sub-routes)
// ==========================

const CalendarItemListSchema = z.array(CalendarItemSchema);
const OverlapItemListSchema = z.array(OverlapItemSchema);

const calendarApp = new Hono<AuthContext>()
  .use("*", middleware.noTransform())
  .use(auth.requireRole("authenticated"))

  .get(
    "/sources",
    describeRoute({
      tags: ["Calendar"],
      summary: "List Cloud calendar sources",
      description: "List calendars offered to an unbound user-backed actor by their discoverable apps.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(CalendarSourcesResponseSchema, "Calendar sources"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        503: jsonResponse(ErrorResponseSchema, "Calendar discovery is unavailable for now; try again later"),
      },
    }),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      if (access.data.boundSpaceId) return respond(c, fail(err.forbidden("The calendar view requires an unbound user-backed actor")));
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      try {
        return respond(c, ok({ sources: await loadCalendarSources(c, { deadlineMs: 10_000 }) }));
      } catch {
        // A temporary outage: callers, such as a later subscription feed, retry instead of treating it as a fault.
        return respond(c, { ok: false, status: 503, code: "CALENDAR_DISCOVERY_FAILED", error: "Calendar discovery is unavailable" });
      }
    },
  )
  .get(
    "/events",
    describeRoute({
      tags: ["Calendar"],
      summary: "Read Cloud calendar items",
      description:
        "Read a half-open range of at most 42 elapsed days. Repeat cal=appId:calendarId to select calendars. Empty selection returns no items.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(CalendarEventsResponseSchema, "Calendar items and source states"),
        400: jsonResponse(ErrorResponseSchema, "Invalid calendar range or selection"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("query", CalendarViewQuerySchema, () => ({
      code: "CALENDAR_INVALID_RANGE",
      message: "Provide from and to with explicit offsets and at most 42 elapsed days",
    })),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      if (access.data.boundSpaceId) return respond(c, fail(err.forbidden("The calendar view requires an unbound user-backed actor")));
      const user = requireUserBackedActor(c);
      if (!user.ok) return respond(c, user);
      const { from, to } = c.req.valid("query");
      const range = CalendarRangeSchema.safeParse({ from, to });
      if (!range.success)
        return respond(
          c,
          fail({
            ...err.badInput("Use an ordered range of at most 42 elapsed days with explicit offsets"),
            code: "CALENDAR_INVALID_RANGE",
          }),
        );
      let calendars: ReturnType<typeof parseCalendarSelections>;
      try {
        calendars = parseCalendarSelections(c.req.queries("cal") ?? []);
      } catch {
        return respond(
          c,
          fail({ ...err.badInput("Select at most 100 calendars as appId:calendarId"), code: "CALENDAR_INVALID_SELECTION" }),
        );
      }
      return respond(c, ok(await loadCalendarEvents(c, { ...range.data, calendars, deadlineMs: 10_000 })));
    },
  )

  .get(
    "/",
    describeRoute({
      tags: ["Calendar"],
      summary: "List calendar items",
      description: "List all calendar items across all accessible spaces in a date range.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(CalendarItemListSchema, "List of calendar items"),
        400: jsonResponse(z.object({ message: z.string() }), "Invalid date range"),
      },
    }),
    v("query", CalendarQuerySchema),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      const { from, to } = c.req.valid("query");

      const result = await spacesService.item.calendar.list({
        ...access.data,
        from,
        to,
        // An all-day deadline is a day in the reader's timezone, not the server's.
        dateConfig: getDateConfig(c),
      });
      return respond(c, ok(await projectCalendarItems(result)));
    },
  )

  .get(
    "/overlap",
    describeRoute({
      tags: ["Calendar"],
      summary: "Check time overlap",
      description: "Check if a time range overlaps with existing events.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(OverlapItemListSchema, "List of overlapping items"),
        400: jsonResponse(z.object({ message: z.string() }), "Invalid time range"),
      },
    }),
    v("query", OverlapQuerySchema),
    async (c) => {
      const access = getScopedSpaceAccess(c);
      if (!access.ok) return respond(c, access);
      const { from, to, excludeItemId } = c.req.valid("query");
      const internalExcludeItemId = excludeItemId ? ((await resolvePublicId("items", excludeItemId)) ?? undefined) : undefined;
      if (excludeItemId && !internalExcludeItemId) return respond(c, fail(err.notFound("Item")));

      const result = await spacesService.item.calendar.checkOverlap({
        ...access.data,
        from,
        to,
        excludeItemId: internalExcludeItemId,
      });
      return respond(c, ok(await projectOverlapItems(result)));
    },
  );

/**
 * The subscribed calendar of a Space: the only route here that opens without a sign-in. The address names a person, and
 * `calendarAddress.open` checks on every request what that person may read now. The limit counts by network address and
 * comes first, so that guessing costs no query; a cookie or a token sent along is never read.
 */
const calendarFeed = new Hono().use(rateLimit({ keyBy: "ip" })).get(
  "/:filename",
  describeRoute({
    tags: ["Calendar"],
    summary: "Subscribed calendar",
    description:
      "The calendar of one Space for a calendar program, at the personal address of someone who can read the Space. Needs no sign-in; an address that opens nothing answers 404 whatever the reason.",
    responses: {
      200: {
        description: "iCal content",
        content: {
          "text/calendar": {
            schema: { type: "string" },
          },
        },
      },
      404: jsonResponse(ErrorResponseSchema, "The address opens no calendar"),
      429: jsonResponse(z.object({ message: z.string() }), "Too many requests from this network"),
    },
  }),
  async (c) => {
    c.header("Cache-Control", "private, no-store");
    const calendar = await spacesService.calendarAddress.open({
      app: spacesApp.meta,
      filename: c.req.param("filename"),
      baseUrl: publicOrigin,
      signal: c.req.raw.signal,
    });
    if (!calendar) return respond(c, fail(err.notFound("Calendar")));
    return c.text(calendar.content, 200, {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": calendar.disposition,
    });
  },
);

// Combined export: spaces API + calendar sub-routes.
// Calendar is mounted BEFORE the spaces app — `app` has a `/:id` handler that
// would otherwise match the literal path "calendar" as a Space resource route.
// Hono's router
// honours registration order for overlapping static-vs-dynamic paths.
// The subscribed calendar comes before everything that reads a sign-in or answers in the reader's language.
const combined = new Hono()
  .route("/calendar/ical", calendarFeed)
  .use(rateLimit())
  .use(localizeApiResponse)
  .route("/admin", adminApp)
  .route("/calendar", calendarApp)
  .route("/", app);

export default combined;
export type ApiType = typeof combined;

/** Each person makes and renews their own address, so reading the Space is enough. A sub-app for the same reason as below. */
function calendarAddressRoutes() {
  const answer = async (c: Context<AuthContext>, change: typeof authorizedSpace.createCalendarAddress) => {
    const user = requireUserBackedActor(c);
    if (!user.ok) return respond(c, user);
    const owner = addressOwner(spaceRequest(c).authority);
    if (!owner) return respond(c, fail(err.forbidden("Access denied")));
    const { proof, error } = await checkSpaceAccess(c, c.req.param("id") ?? "", "read");
    if (error) return error;
    return respond(c, ok({ icalToken: await change(proof!, owner) }));
  };
  const responses = {
    200: jsonResponse(z.object({ icalToken: z.string() }), "The person's own calendar address"),
    403: jsonResponse(ErrorResponseSchema, "Access denied"),
    404: jsonResponse(ErrorResponseSchema, "Space not found"),
  };
  return (
    new Hono<AuthContext>()
      // An address keeps working after the phone is removed, so the mobile app cannot make one.
      .post(
        "/:id/ical-token",
        auth.rejectAppSession,
        describeRoute({
          tags: ["Spaces"],
          summary: "Create your calendar address",
          description:
            "Create the personal address under which the person behind the request subscribes to the Space's calendar, or return the one there is. Requires read permission.",
          ...requiresAuth,
          responses,
        }),
        (c) => answer(c, authorizedSpace.createCalendarAddress),
      )
      .post(
        "/:id/regenerate-ical-token",
        auth.rejectAppSession,
        describeRoute({
          tags: ["Spaces"],
          summary: "Renew your calendar address",
          description:
            "Replace the personal calendar address of the person behind the request. Their address before stops; those of other people stay. Requires read permission.",
          ...requiresAuth,
          responses,
        }),
        (c) => answer(c, authorizedSpace.renewCalendarAddress),
      )
  );
}

/**
 * Reactions and comments on one item. A sub-app keeps the main chain below TypeScript's instantiation depth; the
 * declaration is hoisted, so it reads after the middleware that protects it.
 */
function discussionRoutes() {
  return (
    new Hono<AuthContext>()
      .put(
        "/:id/items/:itemId/reactions/:emoji",
        describeRoute({
          tags: ["Spaces"],
          summary: "Add reaction",
          description:
            "Add the caller's own reaction on this item row. Requires write access; does not record activity or send notifications.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(SpaceItemReactionsResponseSchema, "Fresh reactions summary"),
            400: jsonResponse(ErrorResponseSchema, "Invalid emoji"),
            403: jsonResponse(ErrorResponseSchema, "Access denied"),
            404: jsonResponse(ErrorResponseSchema, "Item not found"),
            409: jsonResponse(ErrorResponseSchema, "REACTION_LIMIT_REACHED: at most 20 different emoji"),
          },
        }),
        v("param", z.object({ id: ResourceShortIdSchema, itemId: ResourceShortIdSchema, emoji: ReactionEmojiSchema })),
        v("query", z.object({}).strict()),
        async (c) => {
          const { id, itemId, emoji } = c.req.valid("param");
          const { internalId: spaceId, error } = await checkSpaceAccess(c, id, "write");
          if (error) return error;
          const item = await requireItemInSpace(spaceId!, itemId);
          if (!item.ok) return respond(c, item);
          const actor = getCommentAuthor(c);
          if (!actor.ok) return respond(c, actor);
          return respond(c, spacesService.item.reactions.add({ itemId: item.data.id, spaceId: spaceId!, emoji, actor: actor.data }));
        },
      )

      .delete(
        "/:id/items/:itemId/reactions/:emoji",
        describeRoute({
          tags: ["Spaces"],
          summary: "Remove reaction",
          description:
            "Remove the caller's own reaction on this item row. Requires write access; does not record activity or send notifications.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(SpaceItemReactionsResponseSchema, "Fresh reactions summary"),
            400: jsonResponse(ErrorResponseSchema, "Invalid emoji"),
            403: jsonResponse(ErrorResponseSchema, "Access denied"),
            404: jsonResponse(ErrorResponseSchema, "Item not found"),
          },
        }),
        v("param", z.object({ id: ResourceShortIdSchema, itemId: ResourceShortIdSchema, emoji: ReactionEmojiSchema })),
        v("query", z.object({}).strict()),
        async (c) => {
          const { id, itemId, emoji } = c.req.valid("param");
          const { internalId: spaceId, error } = await checkSpaceAccess(c, id, "write");
          if (error) return error;
          const item = await requireItemInSpace(spaceId!, itemId);
          if (!item.ok) return respond(c, item);
          const actor = getCommentAuthor(c);
          if (!actor.ok) return respond(c, actor);
          return respond(c, spacesService.item.reactions.remove({ itemId: item.data.id, spaceId: spaceId!, emoji, actor: actor.data }));
        },
      )

      // List Comments
      .get(
        "/:id/items/:itemId/comments",
        describeRoute({
          tags: ["Spaces"],
          summary: "List comments",
          description: "List the newest bounded comment page as a legacy array response.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(SpaceCommentListSchema, "List of comments"),
            403: jsonResponse(ErrorResponseSchema, "Access denied"),
            404: jsonResponse(ErrorResponseSchema, "Item not found"),
          },
        }),
        v("query", RecurringOccurrenceQuerySchema),
        async (c) => {
          const spaceShortId = c.req.param("id") ?? "";
          const itemId = c.req.param("itemId") ?? "";

          const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "read");
          if (error) return error;
          const itemCheck = await requireItemInSpace(spaceId!, itemId);
          if (!itemCheck.ok) return respond(c, itemCheck);

          const user = getUserBackedActor(c);
          const result = await spacesService.comment.list({
            itemId: itemCheck.data.id,
            recurrenceId: c.req.valid("query").recurrence_id,
            viewerUserId: user?.id ?? null,
          });
          return respond(c, ok(await projectComments(result.items)));
        },
      )

      .get(
        "/:id/items/:itemId/comments/page",
        describeRoute({
          tags: ["Spaces"],
          summary: "List a comments page",
          description: "List one bounded page of comments, starting with the newest conversation tail.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(SpaceCommentPageSchema, "Paginated comments"),
            403: jsonResponse(ErrorResponseSchema, "Access denied"),
            404: jsonResponse(ErrorResponseSchema, "Item not found"),
          },
        }),
        v("query", CommentPageQuerySchema),
        async (c) => {
          const spaceShortId = c.req.param("id") ?? "";
          const itemId = c.req.param("itemId") ?? "";
          const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "read");
          if (error) return error;
          const itemCheck = await requireItemInSpace(spaceId!, itemId);
          if (!itemCheck.ok) return respond(c, itemCheck);
          const query = c.req.valid("query");
          const user = getUserBackedActor(c);
          const result = await spacesService.comment.list({
            itemId: itemCheck.data.id,
            recurrenceId: query.recurrence_id,
            viewerUserId: user?.id ?? null,
            pagination: { page: query.page, perPage: query.per_page },
          });
          return respond(c, ok({ ...result, items: await projectComments(result.items) }));
        },
      )

      // Create Comment
      .post(
        "/:id/items/:itemId/comments",
        describeRoute({
          tags: ["Spaces"],
          summary: "Add comment",
          description:
            "Add a comment to an item. Reuse requestId for a retry of the same comment; a different payload with that ID conflicts.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(SpaceCommentSchema, "Created comment"),
            409: jsonResponse(ErrorResponseSchema, "Request ID already used for a different comment"),
            400: jsonResponse(ErrorResponseSchema, "Invalid request"),
            403: jsonResponse(ErrorResponseSchema, "Access denied"),
            404: jsonResponse(ErrorResponseSchema, "Item not found"),
          },
        }),
        v("query", RecurringOccurrenceQuerySchema),
        v("json", CreateCommentSchema),
        async (c) => {
          const author = getCommentAuthor(c);
          if (!author.ok) return respond(c, author);
          const spaceShortId = c.req.param("id") ?? "";
          const itemId = c.req.param("itemId") ?? "";
          const { requestId, content } = c.req.valid("json");

          const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
          if (error) return error;
          const itemCheck = await requireItemInSpace(spaceId!, itemId);
          if (!itemCheck.ok) return respond(c, itemCheck);
          return respond(
            c,
            projectMutation(
              spacesService.comment.create({
                requestId,
                itemId: itemCheck.data.id,
                recurrenceId: c.req.valid("query").recurrence_id,
                dateConfig: getDateConfig(c),
                author: author.data,
                content,
              }),
              projectComments,
            ),
          );
        },
      )

      // Update Comment
      .patch(
        "/:id/items/:itemId/comments/:commentId",
        describeRoute({
          tags: ["Spaces"],
          summary: "Edit comment",
          description: "Edit your own comment within 10 minutes.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(SpaceCommentSchema, "Updated comment"),
            403: jsonResponse(ErrorResponseSchema, "Cannot edit another user's comment"),
            404: jsonResponse(ErrorResponseSchema, "Comment not found"),
          },
        }),
        v("json", UpdateCommentSchema),
        async (c) => {
          const userResult = requireUserBackedActor(c);
          if (!userResult.ok) return respond(c, userResult);
          const user = userResult.data;
          const spaceShortId = c.req.param("id") ?? "";
          const itemId = c.req.param("itemId") ?? "";
          const commentId = c.req.param("commentId") ?? "";
          const { content } = c.req.valid("json");

          const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
          if (error) return error;

          // Cross-check the comment is actually in this space's item — owner-check
          // in the service prevents cross-user mutation, but this stops a user
          // from updating their own comment in space B via space A's URL.
          const itemCheck = await requireItemInSpace(spaceId!, itemId);
          if (!itemCheck.ok) return respond(c, itemCheck);
          const internalCommentId = await resolvePublicId("comments", commentId);
          if (!internalCommentId) return respond(c, fail(err.notFound("Comment")));
          const existing = await spacesService.comment.get({ id: internalCommentId, viewerUserId: user.id });
          if (!existing || existing.itemId !== itemCheck.data.id) {
            return respond(c, fail(err.notFound("Comment")));
          }

          return respond(
            c,
            projectMutation(spacesService.comment.update({ id: internalCommentId, content, userId: user.id }), projectComments),
          );
        },
      )

      // Delete Comment
      .delete(
        "/:id/items/:itemId/comments/:commentId",
        describeRoute({
          tags: ["Spaces"],
          summary: "Delete comment",
          description: "Delete your own comment within 10 minutes.",
          ...requiresAuth,
          responses: {
            200: jsonResponse(MessageResponseSchema, "Comment deleted"),
            403: jsonResponse(ErrorResponseSchema, "Cannot delete this comment"),
            404: jsonResponse(ErrorResponseSchema, "Comment not found"),
          },
        }),
        async (c) => {
          const userResult = requireUserBackedActor(c);
          if (!userResult.ok) return respond(c, userResult);
          const user = userResult.data;
          const spaceShortId = c.req.param("id") ?? "";
          const itemId = c.req.param("itemId") ?? "";
          const commentId = c.req.param("commentId") ?? "";

          const { internalId: spaceId, error } = await checkSpaceAccess(c, spaceShortId, "write");
          if (error) return error;

          // Cross-check (see Update Comment above for rationale).
          const itemCheck = await requireItemInSpace(spaceId!, itemId);
          if (!itemCheck.ok) return respond(c, itemCheck);
          const internalCommentId = await resolvePublicId("comments", commentId);
          if (!internalCommentId) return respond(c, fail(err.notFound("Comment")));
          const existing = await spacesService.comment.get({ id: internalCommentId, viewerUserId: user.id });
          if (!existing || existing.itemId !== itemCheck.data.id) {
            return respond(c, fail(err.notFound("Comment")));
          }

          return respondMessage(
            c,
            spacesService.comment.remove({
              id: internalCommentId,
              userId: user.id,
            }),
            "commentDeleted",
          );
        },
      )
  );
}
