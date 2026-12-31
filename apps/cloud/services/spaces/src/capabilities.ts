import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { BlockView } from "@k2b/cloud/blocks";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  CalendarEventsDataSchema,
  CalendarEventsInputSchema,
  CalendarListDataSchema,
  CalendarListInputSchema,
  type CapabilityActionReview,
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  type CapabilityResult,
  type CloudResourceView,
  capabilityPage,
  cloudResourceHref,
  DiscussionContainersDataSchema,
  DiscussionContainersInputSchema,
  defineCapabilities,
  type ResourceReadableInput,
  UniversalSearchDataSchema,
  type UniversalSearchInput,
  UniversalSearchInputSchema,
} from "@k2b/cloud/contracts";
import { actorWorkload, authorizedId, createPermissionContext, hasPermission, type PermissionLevel } from "@k2b/cloud/server";
import { type AuditActor, audit, serviceAccountUsesOwnGrants } from "@k2b/cloud/services";
import { get as settingsGet } from "@k2b/cloud/services/settings";
import { normalizeTimeZone } from "@k2b/cloud/shared";
import { type DateContext, dates, err, fail, i18n, ok, type Paginated, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { spacesEvents } from "./app-events";
import { spacesActionReview } from "./capability-action-reviews";
import {
  ActivityDataSchema,
  ActivityInputSchema,
  CalendarDestinationListDataSchema,
  CalendarDestinationListInputSchema,
  CalendarInvitationImportCapabilityDataSchema,
  CalendarInvitationImportCapabilityInputSchema,
  CalendarInvitationPreviewCapabilityDataSchema,
  CalendarInvitationPreviewCapabilityInputSchema,
  CalendarInvitationResponseCommitCapabilityDataSchema,
  CalendarInvitationResponseCommitCapabilityInputSchema,
  CalendarInvitationResponsePrepareDataSchema,
  CalendarInvitationResponsePrepareInputSchema,
  CommentCreateInputSchema,
  CommentDataSchema,
  CommentDeleteDataSchema,
  CommentDeleteInputSchema,
  CommentListDataSchema,
  CommentListInputSchema,
  CommentReadInputSchema,
  CommentUpdateInputSchema,
  EventCreateInputSchema,
  EventDataSchema,
  EventInvitationCommitDataSchema,
  EventInvitationCommitInputSchema,
  EventInvitationPrepareDataSchema,
  EventInvitationPrepareInputSchema,
  EventListDataSchema,
  EventListInputSchema,
  EventUpdateInputSchema,
  ItemDataSchema,
  ItemDeleteDataSchema,
  ItemDeleteInputSchema,
  ItemLinkCandidateSearchInputSchema,
  ItemReadDataSchema,
  ItemReadInputSchema,
  ItemResourceReferenceAddInputSchema,
  ItemResourceReferenceDataSchema,
  ItemResourceReferenceFindDataSchema,
  ItemResourceReferenceFindInputSchema,
  ItemResourceReferenceListDataSchema,
  ItemResourceReferenceListInputSchema,
  ItemResourceReferenceRemoveDataSchema,
  ItemResourceReferenceRemoveInputSchema,
  ItemTagsSetInputSchema,
  ReactionDataSchema,
  ReactionInputSchema,
  SpaceAssigneeListDataSchema,
  SpaceAssigneeListInputSchema,
  SpaceBrowseDataSchema,
  SpaceDetailDataSchema,
  SpaceListDataSchema,
  SpaceListInputSchema,
  SpaceReadInputSchema,
  TaskChecklistCreateInputSchema,
  TaskChecklistDataSchema,
  TaskChecklistDeleteDataSchema,
  TaskChecklistDeleteInputSchema,
  TaskChecklistListDataSchema,
  TaskChecklistListInputSchema,
  TaskChecklistUpdateInputSchema,
  TaskCreateInputSchema,
  TaskDataSchema,
  TaskDependencyDataSchema,
  TaskDependencyInputSchema,
  TaskDependencyListDataSchema,
  TaskDependencyListInputSchema,
  TaskDependencyRemoveDataSchema,
  TaskDependentListDataSchema,
  TaskDependentListInputSchema,
  TaskListDataSchema,
  TaskListInputSchema,
  TaskProgressInputSchema,
  TaskSetCompletedInputSchema,
  TaskUpdateInputSchema,
  TemplateCreateInputSchema,
  TemplateDataSchema,
  TemplateDeleteDataSchema,
  TemplateDeleteInputSchema,
  TemplateListDataSchema,
  TemplateListInputSchema,
  TemplateReadInputSchema,
  TemplateUpdateInputSchema,
} from "./capability-contracts";
import { spacesCapabilityPresentation } from "./capability-presentation";
import {
  AgendaCursorError,
  decodeWorkCursor,
  EventAgendaDataSchema,
  EventAgendaInputSchema,
  SpacesTodayDataSchema,
  SpacesTodayInputSchema,
  TaskFocusDataSchema,
  TaskFocusInputSchema,
} from "./capability-work-contracts";
import { boundedWorkPage, runEventAgenda, runTaskFocus } from "./capability-work-queries";
import { SpaceComposeInputSchema, SpaceInvitationInputSchema } from "./commands";
import {
  isPlayableVideoType,
  type MutationResult,
  type SpaceComment,
  type SpaceItem,
  type SpaceItemAttachment,
  type SpaceItemReaction,
  type SpaceItemTemplate,
  type TemplateDateRule,
} from "./contracts";
import { openSpace, type SpaceMinimum, type SpaceRequest, spaceRule } from "./permissions";
import {
  describeTemplateDateRule,
  formatTemplateDate,
  localNow,
  proposeTemplateDates,
  type TemplateItemDraft,
} from "./presentation/item-templates";
import { sameRecurrence, sameSeries, summarizeRecurrence } from "./presentation/recurrence";
import { buildSpaceItemHref } from "./routes";
import type { ItemAcrossKind, SpaceWithPermission } from "./service";
import { spacesService } from "./service";
import {
  isSpaceResourceId,
  readableSpacePrincipals,
  resolveSpaceApiKeyPermission,
  SPACE_RESOURCE_TYPE,
  SPACES_APP_ID,
} from "./service/access";
import * as activity from "./service/activity";
import { spaceActivityRow } from "./service/activity-timeline";
import { authorizedSpace } from "./service/authorized-space";
import { CalendarSourceError, listSourceCalendars, readSourceEvents } from "./service/calendar-source";
import type { CommentAuthor } from "./service/comments";
import { localizeSpacesError, type SpacesMessages, spacesMessages } from "./service/messages";
import { spacesPublicResources } from "./service/public-resources";
import type { ReactionViewer } from "./service/reactions";
import { CalendarReadLimitError } from "./service/recurrence";
import { seriesDeleteMessages } from "./service/series-delete-messages";
import * as taskWork from "./service/task-work";
import { isTaskOverdue } from "./task-overdue";
import { spacesTodayAnswer, TODAY_ROWS } from "./today-view";
import { ClaimTaskSchema, ReleaseTaskSchema, TaskWorkSchema } from "./work-contracts";

const encodeCursor = (page: number): string => Buffer.from(JSON.stringify({ v: 1, page }), "utf8").toString("base64url");

const stableUuid = (value: string): string => {
  const hex = createHash("sha256").update(value).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const capabilityFail = (context: CapabilityExecutionContext, error: ServiceError, messageKey?: keyof SpacesMessages) => {
  if (!messageKey) return fail(localizeSpacesError(error, context.locale));
  const message = spacesMessages(context.locale)[messageKey];
  if (typeof message !== "string") throw new Error(`Spaces capability error message ${messageKey} must be static`);
  return fail({ ...error, message });
};

const truncateText = (value: string, maxBytes: number): { text: string; truncated: boolean } => {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return { text: value, truncated: false };
  const chunks: string[] = [];
  let bytes = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > maxBytes) break;
    chunks.push(character);
    bytes += characterBytes;
  }
  return { text: chunks.join(""), truncated: true };
};

type ReviewDetails = NonNullable<CapabilityActionReview["details"]>;

const spaceApprovalScope = (spaceId: string): string => `space:${spaceId}`;
const itemApprovalScope = (itemId: string): string => `item:${itemId}`;

const capabilityDateConfig = async (context: CapabilityExecutionContext) => ({
  timeZone: normalizeTimeZone(String((await settingsGet<string>("app.timezone")) || "").trim(), "UTC"),
  locale: context.locale,
  firstDayOfWeek: 1 as const,
});

const relationReviewDetails = async (
  input: { assigneeIds?: string[]; addAssigneeIds?: string[]; removeAssigneeIds?: string[]; tagIds?: string[] },
  internalSpaceId: string,
  context: CapabilityExecutionContext,
): Promise<ReviewDetails> => {
  const t = spacesMessages(context.locale);
  const [added, removed] = await Promise.all([
    input.addAssigneeIds !== undefined ? relationReviewDetails({ assigneeIds: input.addAssigneeIds }, internalSpaceId, context) : [],
    input.removeAssigneeIds !== undefined ? relationReviewDetails({ assigneeIds: input.removeAssigneeIds }, internalSpaceId, context) : [],
  ]);
  const [users, detail] = await Promise.all([
    input.assigneeIds
      ? spacesService.item.listAssignableUsers({ spaceId: internalSpaceId, ids: input.assigneeIds, limit: 100 })
      : Promise.resolve([]),
    input.tagIds ? spacesService.space.getDetail({ id: internalSpaceId }) : Promise.resolve(null),
  ]);
  const userNames = new Map(users.map((user) => [user.id, user.displayName]));
  const publicTags = detail ? await spacesPublicResources.projectTags(detail.tags) : [];
  const tagNames = new Map(publicTags.map((tag) => [tag.id, tag.name]));
  return [
    ...added.map((detail) => ({ ...detail, label: t.addAssignees })),
    ...removed.map((detail) => ({ ...detail, label: t.removeAssignees })),
    ...(input.assigneeIds
      ? [
          {
            label: t.assignees,
            value:
              i18n.formatList(
                input.assigneeIds.map((id) => userNames.get(id) ?? t.unavailableAssignee),
                context.locale,
              ) || t.none,
          },
        ]
      : []),
    ...(input.tagIds
      ? [
          {
            label: t.tags,
            value:
              i18n.formatList(
                input.tagIds.map((id) => tagNames.get(id) ?? id),
                context.locale,
              ) || t.none,
          },
        ]
      : []),
  ];
};

const boundedText = (value: string | null, maxBytes: number): { text: string | null; truncated: boolean } =>
  value === null ? { text: null, truncated: false } : truncateText(value, maxBytes);

const eventInvitationIdempotencyId = (context: CapabilityExecutionContext, key: string): string => {
  const subject =
    context.accessSubject.type === "user"
      ? `user:${context.accessSubject.userId}:${context.accessSubject.delegatedByServiceAccountId ?? "direct"}`
      : `service_account:${context.accessSubject.serviceAccountId}`;
  return stableUuid(`spaces:event.invitation.prepare:${subject}:${key}`);
};

export const decodeSpacesCapabilityCursor = (cursor: string | undefined, locale?: string): Result<number> => {
  if (!cursor) return ok(1);
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { v?: unknown; page?: unknown };
    return value.v === 1 && Number.isInteger(value.page) && Number(value.page) >= 1
      ? ok(Number(value.page))
      : fail(localizeSpacesError(err.badInput("Invalid cursor"), locale));
  } catch {
    return fail(localizeSpacesError(err.badInput("Invalid cursor"), locale));
  }
};

const pageResult = <T>(
  page: Paginated<unknown>,
  data: T,
  refs?: CapabilityResult<T>["refs"],
  links?: CapabilityResult<T>["links"],
): CapabilityInvocationResult<T> =>
  ok({
    data,
    ...(refs ? { refs } : {}),
    ...(links ? { links } : {}),
    page: capabilityPage(page.hasNext ? encodeCursor(page.page + 1) : undefined),
  });

const permissionFromScopes = (scopes: string[]): PermissionLevel => resolveSpaceApiKeyPermission("admin", scopes);

const scopedSpaceId = (context: CapabilityExecutionContext, required: PermissionLevel): Result<string | null> => {
  if (context.actor.kind === "user") {
    return context.accessSubject.type === "user" ? ok(null) : capabilityFail(context, err.forbidden("Access denied"), "accessDenied");
  }
  const account = context.actor.serviceAccount;
  if (account.kind === "user_delegated") {
    return context.accessSubject.type === "user" && context.user
      ? ok(null)
      : capabilityFail(context, err.forbidden("Access denied"), "accessDenied");
  }
  // A standalone or agent account acts under its own grants, capped by its credential scopes.
  if (serviceAccountUsesOwnGrants(account.kind)) {
    return context.accessSubject.type === "service_account" &&
      context.accessSubject.serviceAccountId === account.id &&
      hasPermission(permissionFromScopes(context.actor.scopes), required)
      ? ok(null)
      : capabilityFail(context, err.forbidden("Access denied"), "accessDenied");
  }
  if (
    account.appId !== SPACES_APP_ID ||
    account.resourceType !== SPACE_RESOURCE_TYPE ||
    !isSpaceResourceId(account.resourceId) ||
    context.accessSubject.type !== "service_account" ||
    !hasPermission(permissionFromScopes(context.actor.scopes), required)
  ) {
    return capabilityFail(context, err.forbidden("Access denied"), "accessDenied");
  }
  return ok(account.resourceId);
};

// Only a user-delegated credential acts as its user; every other service account is capped by its scopes.
const effectivePermission = (permission: Exclude<PermissionLevel, "none">, context: CapabilityExecutionContext) =>
  context.actor.kind === "service_account" && context.actor.serviceAccount.kind !== "user_delegated"
    ? resolveSpaceApiKeyPermission(permission, context.actor.scopes)
    : permission;

type SpaceCapability = CapabilityExecutionContext & SpaceRequest;

function withSpaceContext<I, O>(run: (input: I, context: SpaceCapability) => O) {
  return (input: I, context: CapabilityExecutionContext) => {
    const { authority, signal } = context;
    if (!authority) throw new Error("Spaces capability authority is missing");
    return run(input, { ...context, authority, permissions: createPermissionContext(authority, { signal }) });
  };
}

const requireSpaceUuid = async <L extends SpaceMinimum>(spaceId: string, context: SpaceCapability, required: L) => {
  const scope = scopedSpaceId(context, required);
  if (!scope.ok) return scope;
  if (scope.data && scope.data !== spaceId) return capabilityFail(context, err.notFound("Space"), "spaceNotFound");
  const space = await spacesService.space.get({ id: spaceId });
  if (!space) return capabilityFail(context, err.notFound("Space"), "spaceNotFound");
  const access = await openSpace(context.permissions, spaceId, required);
  if (!access) return capabilityFail(context, err.notFound("Space"), "spaceNotFound");
  const [publicSpace] = await spacesPublicResources.projectSpaces([space]);
  return publicSpace
    ? ok({ space: publicSpace, internalId: access.spaceId, proof: access.proof, permission: access.permission })
    : capabilityFail(context, err.notFound("Space"), "spaceNotFound");
};

const requireSpace = async <L extends SpaceMinimum>(shortId: string, context: SpaceCapability, required: L) => {
  const spaceId = await spacesPublicResources.resolvePublicId("spaces", shortId);
  return spaceId ? requireSpaceUuid(spaceId, context, required) : capabilityFail(context, err.notFound("Space"), "spaceNotFound");
};

const requireItemUuid = async <L extends SpaceMinimum>(
  internalId: string,
  context: SpaceCapability,
  required: L,
  options: { in?: string; viewer?: ReactionViewer } = { in: context.target?.id },
) => {
  const item = await spacesService.item.get({ id: internalId, viewer: options.viewer });
  if (!item) return capabilityFail(context, err.notFound("Item"), "itemNotFound");
  const access = await requireSpaceUuid(item.spaceId, context, required);
  const inSpace = options.in ?? context.target?.id;
  if (!access.ok || (inSpace !== undefined && access.data.space.id !== inSpace))
    return capabilityFail(context, err.notFound("Item"), "itemNotFound");
  const [publicItem] = await spacesPublicResources.projectItems([item]);
  return publicItem
    ? ok({
        item: publicItem,
        internalId,
        internalSpaceId: access.data.internalId,
        proof: access.data.proof,
        internalColumnId: item.columnId,
        space: access.data.space,
        permission: access.data.permission,
      })
    : capabilityFail(context, err.notFound("Item"), "itemNotFound");
};

const requireItem = async <L extends SpaceMinimum>(
  itemId: string,
  context: SpaceCapability,
  required: L,
  options: { in?: string; viewer?: ReactionViewer } = { in: context.target?.id },
) => {
  const internalId = await spacesPublicResources.resolvePublicId("items", itemId);
  return internalId
    ? requireItemUuid(internalId, context, required, options)
    : capabilityFail(context, err.notFound("Item"), "itemNotFound");
};

const readSpaceActivity = async (input: z.output<typeof ActivityInputSchema>, context: SpaceCapability) => {
  const container = input.container ?? input.space;
  if (!container) return fail(err.badInput("A container is required"));
  const access = await requireSpace(container, context, "read");
  if (!access.ok) return access;
  const item = input.item ? await requireItem(input.item, context, "read") : null;
  if (item && (!item.ok || item.data.internalSpaceId !== access.data.internalId))
    return capabilityFail(context, err.notFound("Item"), "itemNotFound");
  try {
    context.signal.throwIfAborted();
    const page = await activity.list({
      subject: context.accessSubject,
      spaceId: access.data.internalId,
      itemId: item?.ok ? item.data.internalId : undefined,
      timeline: true,
      before: input.before,
      after: input.after,
      cursor: input.cursor,
      limit: input.limit,
      changes: true,
    });
    const [dateConfig, names] = await Promise.all([capabilityDateConfig(context), activity.assigneeNames(page.items)]);
    const data = page.items.map((event) =>
      spaceActivityRow(event, {
        names,
        viewer: spaceActivityActor(context),
        assigneeId: context.accessSubject.type === "user" ? context.accessSubject.userId : context.accessSubject.serviceAccountId,
        locale: context.locale,
        timeZone: input.timeZone ?? dateConfig.timeZone,
      }),
    );
    const result = (count: number) => ({
      data: data.slice(0, count),
      page: capabilityPage(count < data.length ? page.items[count - 1]!.cursor : page.nextCursor),
    });
    let count = data.length;
    while (count > 1 && Buffer.byteLength(JSON.stringify(result(count)), "utf8") > CAPABILITY_MAX_RESULT_BYTES) count--;
    return ok(result(count));
  } catch (error) {
    if (error instanceof activity.InvalidActivityCursorError)
      return capabilityFail(context, err.badInput("Invalid cursor"), "invalidCursor");
    throw error;
  }
};

const isEvent = (item: SpaceItem): item is SpaceItem & { startsAt: string; endsAt: string } => Boolean(item.startsAt && item.endsAt);

/**
 * Review of a new task or event. A chat may remember it for the Space only when the card shows everything it does:
 * without a template, which can add more, and without assignees, whom it would notify.
 */
const reviewItemCreate = async (
  kind: "task" | "event",
  input: z.output<typeof TaskCreateInputSchema> | z.output<typeof EventCreateInputSchema>,
  context: SpaceCapability,
) => {
  const t = spacesMessages(context.locale);
  const access = await requireSpace(context.target?.id ?? "", context, "write");
  if (!access.ok) return access;
  // A task without a column lands in the first open one; the person sees which before approving.
  const defaultColumn =
    kind === "task" && input.columnId === undefined ? await spacesService.column.firstOpen({ spaceId: access.data.internalId }) : null;
  if (kind === "task" && input.columnId === undefined && !defaultColumn)
    return capabilityFail(context, err.badInput("This Space has no open column for new tasks"), "noOpenSpaceColumn");
  const title = input.title ?? t.template;
  const rememberable = input.templateId === undefined && !input.assigneeIds?.length;
  const relations = await relationReviewDetails(input, access.data.internalId, context);
  return ok(
    spacesActionReview(`${kind}.create`, context.locale, {
      title,
      message:
        kind === "task"
          ? t.reviewCreateTask({ title, space: access.data.space.name })
          : t.reviewCreateEvent({ title, space: access.data.space.name }),
      details: [
        { label: t.space, value: access.data.space.name },
        ...(defaultColumn
          ? [{ label: t.column, value: defaultColumn.name }]
          : input.columnId
            ? [{ label: t.column, value: input.columnId }]
            : []),
        ...(input.title !== undefined ? [{ label: t.title, value: input.title }] : []),
        ...(input.templateId !== undefined ? [{ label: t.fromTemplate, value: input.templateId }] : []),
        ...("startsAt" in input && input.startsAt ? [{ label: t.starts, value: input.startsAt, format: "date-time" as const }] : []),
        ...("endsAt" in input && input.endsAt ? [{ label: t.ends, value: input.endsAt, format: "date-time" as const }] : []),
        ...("deadline" in input && input.deadline
          ? [
              {
                label: t.deadline,
                value: input.deadline,
                format: isDateOnlyDeadline(input.deadline) ? ("date" as const) : ("date-time" as const),
              },
            ]
          : []),
        ...(input.description ? [{ label: t.description, value: input.description, display: "block" as const }] : []),
        ...relations,
        ...("priority" in input && input.priority !== undefined ? [{ label: t.priority, value: input.priority ?? t.noPriority }] : []),
        ...("estimatedDurationMinutes" in input && input.estimatedDurationMinutes !== undefined
          ? [
              {
                label: t.estimatedDuration,
                value: input.estimatedDurationMinutes === null ? t.clearEstimate : t.minutes({ count: input.estimatedDurationMinutes }),
              },
            ]
          : []),
        ...("location" in input && input.location !== undefined ? [{ label: t.location, value: input.location || t.clearLocation }] : []),
        ...("url" in input && input.url !== undefined ? [{ label: t.link, value: input.url || t.clearLink }] : []),
        ...("allDay" in input && input.allDay !== undefined ? [{ label: t.allDay, value: input.allDay ? t.yes : t.no }] : []),
        ...("recurrence" in input && input.recurrence ? [{ label: t.recurrence, value: JSON.stringify(input.recurrence) }] : []),
        ...(input.references
          ? input.references.map((reference) => ({
              label: t.reference,
              value: `${reference.label}: ${reference.ref.type}:${reference.ref.id}`,
            }))
          : []),
        ...(input.date ? [{ label: context.locale?.startsWith("de") ? "Datum" : "Date", value: input.date }] : []),
        ...(input.timeZone ? [{ label: context.locale?.startsWith("de") ? "Zeitzone" : "Time zone", value: input.timeZone }] : []),
        ...("noDate" in input && input.noDate ? [{ label: t.deadline, value: t.clearDeadline }] : []),
      ],
      scope: spaceApprovalScope(context.target?.id ?? ""),
      ...(!rememberable ? { ask: input.assigneeIds?.length ? ("involves_people" as const) : ("app_asks" as const) } : {}),
    }),
  );
};

/** Review of claiming, releasing, or noting progress on a task; a chat may remember it for the task's Space. */
const reviewTaskWork = async (
  operation: "claim" | "release" | "progress",
  input: { itemId: string; force?: boolean; content?: string },
  context: SpaceCapability,
) => {
  const t = spacesMessages(context.locale);
  const resolved = await requireItem(input.itemId, context, input.force ? "admin" : "write");
  if (!resolved.ok) return resolved;
  const title = resolved.data.item.title;
  return ok({
    message:
      operation === "claim"
        ? t.reviewClaimTask({ title })
        : operation === "release"
          ? t.reviewReleaseTask({ title })
          : t.reviewProgressTask({ title }),
    details: [
      { label: t.task, value: title },
      ...(input.content !== undefined ? [{ label: t.progressNote, value: input.content, display: "block" as const }] : []),
    ],
    // Releasing someone else's claim by force asks every time.
    ...(input.force ? {} : { approvalScope: spaceApprovalScope(resolved.data.item.spaceId) }),
  });
};

/** Reactor names are bounded like assignee names, so 20 emoji with three named people stay within the result budget. */
const boundReactionNames = (reactions: SpaceItemReaction[]) =>
  reactions.map((reaction) => ({
    ...reaction,
    people: reaction.people.map((person) => ({ ...person, displayName: truncateText(person.displayName, 200).text })),
  }));

const mapRelations = (item: SpaceItem) => ({
  ...(item.reactions ? { reactions: boundReactionNames(item.reactions) } : {}),
  assignees: (item.assignees ?? []).slice(0, 100).map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    ...(entry.serviceAccountKind ? { serviceAccountKind: entry.serviceAccountKind } : {}),
    displayName: truncateText(entry.displayName, 200).text,
  })),
  tags: (item.tags ?? [])
    .slice(0, 100)
    .map((entry) => ({ id: entry.id, name: truncateText(entry.name, 100).text, color: truncateText(entry.color, 100).text })),
  relationsTruncated:
    (item.assignees?.length ?? 0) > 100 ||
    (item.tags?.length ?? 0) > 100 ||
    (item.assignees ?? []).some((entry) => truncateText(entry.displayName, 200).truncated) ||
    (item.tags ?? []).some((entry) => truncateText(entry.name, 100).truncated || truncateText(entry.color, 100).truncated) ||
    (item.reactions ?? []).some((reaction) => reaction.people.some((person) => truncateText(person.displayName, 200).truncated)),
});

const mapListRelations = (item: SpaceItem) => ({
  // Lists carry counts only; item.read names the people.
  reactions: item.reactions?.map(({ emoji, count, own }) => ({ emoji, count, own })),
  assignees: (item.assignees ?? []).slice(0, 3).map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    serviceAccountKind: entry.serviceAccountKind,
    displayName: truncateText(entry.displayName, 100).text,
  })),
  assigneeCount: item.assignees?.length ?? 0,
  tags: (item.tags ?? [])
    .slice(0, 3)
    .map((entry) => ({ id: entry.id, name: truncateText(entry.name, 50).text, color: truncateText(entry.color, 20).text })),
  relationsTruncated:
    (item.assignees?.length ?? 0) > 3 ||
    (item.tags?.length ?? 0) > 3 ||
    (item.assignees ?? []).some((entry) => truncateText(entry.displayName, 100).truncated) ||
    (item.tags ?? []).some((entry) => truncateText(entry.name, 50).truncated || truncateText(entry.color, 20).truncated),
});

const mapTask = (item: SpaceItem) => {
  const title = truncateText(item.title, 200);
  const description = boundedText(item.description, 5000);
  return {
    kind: "task" as const,
    id: item.id,
    spaceId: item.spaceId,
    columnId: item.columnId,
    title: title.text,
    titleTruncated: title.truncated,
    description: description.text,
    descriptionTruncated: description.truncated,
    deadline: item.deadline,
    deadlineAllDay: item.deadlineAllDay,
    estimatedDurationMinutes: item.estimatedDurationMinutes,
    activeBlockerCount: item.activeBlockerCount,
    priority: item.priority,
    completedAt: item.completedAt,
    ...mapRelations(item),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
};

const mapEvent = (item: SpaceItem & { startsAt: string; endsAt: string }) => {
  const title = truncateText(item.title, 200);
  const description = boundedText(item.description, 5000);
  const location = boundedText(item.location, 500);
  const url = boundedText(item.url, 2000);
  const recurrenceRule = item.recurrence ? truncateText(item.recurrence.rrule, 2000) : null;
  return {
    kind: "event" as const,
    id: item.id,
    spaceId: item.spaceId,
    columnId: item.columnId,
    title: title.text,
    titleTruncated: title.truncated,
    description: description.text,
    descriptionTruncated: description.truncated,
    location: location.text,
    locationTruncated: location.truncated,
    url: url.text,
    urlTruncated: url.truncated,
    startsAt: item.startsAt,
    endsAt: item.endsAt,
    allDay: item.allDay,
    recurrence: item.recurrence ? { ...item.recurrence, rrule: recurrenceRule!.text, exdate: item.recurrence.exdate.slice(0, 1000) } : null,
    recurrenceTruncated: recurrenceRule?.truncated ?? false,
    recurrenceExceptionsTruncated: (item.recurrence?.exdate.length ?? 0) > 1000,
    completedAt: item.completedAt,
    ...mapRelations(item),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
};

const mapItem = (item: SpaceItem) => (isEvent(item) ? mapEvent(item) : mapTask(item));

const mapAttachment = (item: SpaceItem, attachment: SpaceItemAttachment) => {
  const contentHref = `/api/spaces/${encodeURIComponent(item.spaceId)}/items/${encodeURIComponent(item.id)}/attachments/${encodeURIComponent(attachment.id)}/content`;
  return {
    ...attachment,
    links: [
      ...(attachment.kind === "image" || isPlayableVideoType(attachment.mimeType) ? [{ rel: "preview" as const, href: contentHref }] : []),
      { rel: "download" as const, href: `${contentHref}?download=true` },
    ],
  };
};

const mapTaskSummary = (item: SpaceItem, dateConfig?: DateContext) => {
  const description = boundedText(item.description, 1000);
  return {
    kind: "task" as const,
    id: item.id,
    spaceId: item.spaceId,
    columnId: item.columnId,
    title: truncateText(item.title, 200).text,
    descriptionPreview: description.text,
    descriptionTruncated: description.truncated,
    deadline: item.deadline,
    deadlineAllDay: item.deadlineAllDay,
    overdue: isTaskOverdue(item, dateConfig),
    estimatedDurationMinutes: item.estimatedDurationMinutes,
    activeBlockerCount: item.activeBlockerCount,
    priority: item.priority,
    completedAt: item.completedAt,
    ...mapListRelations(item),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
};

const mapEventSummary = (item: SpaceItem & { startsAt: string; endsAt: string }) => {
  const description = boundedText(item.description, 1000);
  const location = boundedText(item.location, 200);
  const url = boundedText(item.url, 500);
  return {
    kind: "event" as const,
    id: item.id,
    spaceId: item.spaceId,
    columnId: item.columnId,
    title: truncateText(item.title, 200).text,
    descriptionPreview: description.text,
    descriptionTruncated: description.truncated,
    location: location.text,
    locationTruncated: location.truncated,
    url: url.text,
    urlTruncated: url.truncated,
    startsAt: item.startsAt,
    endsAt: item.endsAt,
    allDay: item.allDay,
    hasRecurrence: item.recurrence !== null,
    completedAt: item.completedAt,
    ...mapListRelations(item),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
};

const mapComment = (comment: SpaceComment) => ({
  id: comment.id,
  itemId: comment.itemId,
  recurrenceId: comment.recurrenceId,
  userId: comment.userId,
  userName: comment.userName,
  content: comment.content,
  createdAt: comment.createdAt,
  updatedAt: comment.updatedAt,
  canEdit: comment.canEdit,
  canDelete: comment.canDelete,
});

const mapCommentSummary = (comment: SpaceComment) => {
  const content = truncateText(comment.content, 1000);
  return { ...mapComment(comment), content: content.text, contentTruncated: content.truncated };
};

const mapSpace = (space: SpaceWithPermission, context: CapabilityExecutionContext) => ({
  id: space.id,
  name: space.name,
  description: space.description,
  color: space.color,
  permission: effectivePermission(space.permission, context) as "read" | "write" | "admin",
  createdAt: space.createdAt,
  updatedAt: space.updatedAt,
});

const spaceRef = (space: { id: string; name: string; description?: string | null }) => ({
  type: "spaces.space" as const,
  id: space.id,
  title: space.name,
  ...(space.description ? { preview: space.description } : {}),
  icon: "ti ti-layout-kanban",
});
const itemRef = (item: { id: string; title: string; description?: string | null }, kind: "task" | "event") => ({
  type: "spaces.item" as const,
  id: item.id,
  title: item.title,
  ...(item.description ? { preview: truncateText(item.description, 2000).text } : {}),
  icon: kind === "event" ? "ti ti-calendar-event" : "ti ti-checkbox",
});
const commentRef = (
  comment: Pick<SpaceComment, "id" | "userName">,
  item: Pick<SpaceItem, "title">,
  context: CapabilityExecutionContext,
) => ({
  type: "spaces.comment" as const,
  id: comment.id,
  title: spacesMessages(context.locale).commentOn({ title: item.title }),
  ...(comment.userName ? { preview: comment.userName } : {}),
  icon: "ti ti-message",
});

const runSpaceSearch = async (input: UniversalSearchInput, context: SpaceCapability) => {
  const t = spacesMessages(context.locale);
  const scope = scopedSpaceId(context, "read");
  if (!scope.ok) return ok({ data: [] });
  const page = await spacesService.space.listWithPermission({
    subject: context.accessSubject,
    boundSpaceId: scope.data,
    query: input.query,
    ...(input.refs ? { shortIds: input.refs.filter((ref) => ref.type === "spaces.space").map((ref) => ref.id) } : {}),
    pagination: { page: 1, perPage: input.limit },
  });
  const publicSpaces = await spacesPublicResources.projectSpaces(page.items);
  // Cloud's search ranks by priority alone (tasks and events come with 8): a Space whose name is the query comes first.
  // Priorities are whole numbers from 0 to 9, so a name that only starts with the query keeps 7.
  const words = input.query.trim().toLocaleLowerCase();
  const data: CloudResourceView[] = publicSpaces.map((entry) => ({
    ref: { type: "spaces.space", id: entry.id },
    tag: "space",
    title: entry.name,
    location: "Spaces",
    preview: entry.description ?? undefined,
    icon: "ti ti-layout-kanban",
    priority: words && entry.name.trim().toLocaleLowerCase() === words ? 9 : 7,
    metadata: [{ label: t.type, value: t.space }],
    links: [{ rel: "open", href: `/app/spaces/${entry.id}` }],
  }));
  return ok({ data });
};

const runItemSearch = async (input: UniversalSearchInput, context: SpaceCapability, requiredLevel: "read" | "write" = "read") => {
  const t = spacesMessages(context.locale);
  const scope = scopedSpaceId(context, requiredLevel);
  if (!scope.ok) return ok({ data: [] });

  const tags = new Set(input.tags);
  const wantsTasks = tags.has("task") || tags.has("tasks") || tags.has("todo") || tags.has("kanban");
  const wantsEvents = tags.has("event") || tags.has("events") || tags.has("calendar");
  let kinds: ItemAcrossKind = "all";
  if (wantsTasks && !wantsEvents) kinds = "task";
  else if (wantsEvents && !wantsTasks) kinds = "event";

  const target = input.scope ? await requireSpace(input.scope.id, context, requiredLevel) : null;
  if (target && !target.ok) return target;
  const hits = await spacesService.item.searchAcross({
    subject: context.accessSubject,
    boundSpaceId: target?.data.internalId ?? scope.data,
    query: input.query,
    ...(input.refs ? { shortIds: input.refs.filter((ref) => ref.type === "spaces.item").map((ref) => ref.id) } : {}),
    kinds,
    status: tags.has("todo") ? "open" : undefined,
    priority: tags.has("urgent") ? ["urgent"] : undefined,
    requiredLevel,
    limit: input.limit,
  });
  const [publicItems, publicSpaces] = await Promise.all([
    spacesPublicResources.projectItems(hits.map((hit) => hit.item)),
    spacesPublicResources.projectSpaces(hits.map((hit) => hit.space)),
  ]);
  const data: CloudResourceView[] = hits.map((_, index) => {
    const item = publicItems[index]!;
    const space = publicSpaces[index]!;
    return {
      ref: { type: "spaces.item", id: item.id },
      tag: isEvent(item) ? "event" : "task",
      title: item.title,
      location:
        space.name
          .replace(/[\r\n]+/g, " ")
          .trim()
          .slice(0, 200) || undefined,
      preview: item.description === null ? undefined : truncateText(item.description, 2000).text,
      icon: isEvent(item) ? "ti ti-calendar-event" : "ti ti-checkbox",
      priority: 8,
      metadata: [
        { label: t.type, value: t.spaceItem },
        { label: t.space, value: space.name },
        { label: t.itemKind, value: isEvent(item) ? t.event : t.task },
      ],
      links: [{ rel: "open", href: buildSpaceItemHref(space.id, item.id) }],
    };
  });
  return ok({ data });
};

const runItemReferenceFind = async (input: z.infer<typeof ItemResourceReferenceFindInputSchema>, context: SpaceCapability) => {
  const t = spacesMessages(context.locale);
  const scope = scopedSpaceId(context, "read");
  if (!scope.ok) return scope;
  const spaces = await spacesService.space.list({
    subject: context.accessSubject,
    boundSpaceId: scope.data,
    requiredLevel: "read",
  });
  const itemIds = await spacesService.item.references.findItemIds({
    ref: input.ref,
    spaceIds: spaces.items.map((space) => space.id),
    limit: input.limit + 1,
  });
  const truncated = itemIds.length > input.limit;
  const items = (await Promise.all(itemIds.slice(0, input.limit).map((id) => spacesService.item.get({ id })))).filter(
    (item): item is SpaceItem => item !== null,
  );
  const [publicItems, publicSpaces] = await Promise.all([
    spacesPublicResources.projectItems(items),
    spacesPublicResources.projectSpaces(spaces.items),
  ]);
  const spaceByInternalId = new Map(spaces.items.map((space, index) => [space.id, publicSpaces[index]]));
  const data: CloudResourceView[] = publicItems.map((item, index) => {
    const internalItem = items[index]!;
    const space = spaceByInternalId.get(internalItem.spaceId)!;
    return {
      ref: { type: "spaces.item", id: item.id },
      title: item.title,
      preview: item.description === null ? undefined : truncateText(item.description, 2000).text,
      icon: isEvent(item) ? "ti ti-calendar-event" : "ti ti-checkbox",
      metadata: [
        { label: t.space, value: space.name },
        { label: t.itemKind, value: isEvent(item) ? t.event : t.task },
      ],
      links: [{ rel: "open", href: buildSpaceItemHref(space.id, item.id) }],
    };
  });
  return ok({ data: { items: data, truncated } });
};

const runSpaceList = async (input: z.infer<typeof SpaceListInputSchema>, context: SpaceCapability) => {
  const cursor = decodeSpacesCapabilityCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  const scope = scopedSpaceId(context, input.minimumPermission);
  if (!scope.ok) return scope;
  const page = await spacesService.space.listWithPermission({
    subject: context.accessSubject,
    boundSpaceId: scope.data,
    requiredLevel: input.minimumPermission,
    query: input.query,
    pagination: { page: cursor.data, perPage: input.limit },
  });
  const publicSpaces = await spacesPublicResources.projectSpaces(page.items);
  const data = publicSpaces.map((space) => ({
    ...mapSpace(space, context),
    descriptionTruncated: false,
    ref: { type: "spaces.space" as const, id: space.id },
    links: [{ rel: "open" as const, href: `/app/spaces/${space.id}` }],
  }));
  const result = pageResult(page, data, publicSpaces.map(spaceRef));
  if (result.ok && Buffer.byteLength(JSON.stringify(result.data), "utf8") > CAPABILITY_MAX_RESULT_BYTES) {
    result.data.refs = publicSpaces.map((space) => ({ type: "spaces.space", id: space.id }));
    while (Buffer.byteLength(JSON.stringify(result.data), "utf8") > CAPABILITY_MAX_RESULT_BYTES) {
      let shortened = false;
      for (const space of data) {
        if (!space.description) continue;
        space.description = truncateText(space.description, Math.floor(Buffer.byteLength(space.description) / 2)).text;
        space.descriptionTruncated = true;
        shortened = true;
      }
      if (!shortened) return fail(err.badInput(spacesMessages(context.locale).smallerPageRequired));
    }
  }
  return result;
};

const runSpaceRead = async (input: z.infer<typeof SpaceReadInputSchema>, context: SpaceCapability) => {
  const access = await requireSpace(input.id, context, "read");
  if (!access.ok) return access;
  const detail = await authorizedSpace.detail(access.data.proof);
  if (!detail) return capabilityFail(context, err.notFound("Space"), "spaceNotFound");
  const [publicDetail] = await spacesPublicResources.projectSpaces([detail]);
  const [columns, tags] = await Promise.all([
    spacesPublicResources.projectColumns(detail.columns),
    spacesPublicResources.projectTags(detail.tags),
  ]);
  if (!publicDetail) return capabilityFail(context, err.notFound("Space"), "spaceNotFound");
  return ok({
    data: {
      id: publicDetail.id,
      name: publicDetail.name,
      view: { title: publicDetail.name, permission: access.data.permission, context: spacesMessages(context.locale).space },
      description: publicDetail.description,
      color: publicDetail.color,
      permission: access.data.permission as "read" | "write" | "admin",
      columns: columns.slice(0, 100).map((column) => ({
        id: column.id,
        name: column.name,
        color: column.color,
        isDone: column.isDone,
      })),
      columnsTruncated: columns.length > 100,
      tags: tags.slice(0, 100).map((tag) => ({ id: tag.id, name: tag.name, color: tag.color })),
      tagsTruncated: tags.length > 100,
      createdAt: publicDetail.createdAt,
      updatedAt: publicDetail.updatedAt,
    },
    summary: boundedCapabilitySummary(spacesMessages(context.locale).readSpace({ name: publicDetail.name })),
    refs: [spaceRef(publicDetail)],
    links: [{ rel: "open" as const, href: `/app/spaces/${publicDetail.id}` }],
  });
};

const runSpaceBrowse = async (input: z.infer<typeof SpaceListInputSchema>, context: SpaceCapability) => {
  const result = await runSpaceList(input, context);
  return result.ok
    ? ok({
        ...result.data,
        data: result.data.data.map(({ id, ref, name, description, descriptionTruncated, permission, links }) => ({
          id,
          ref,
          name,
          description,
          descriptionTruncated,
          permission,
          links,
        })),
      })
    : result;
};

/** A snapshot's times come as Postgres text (`2026-12-02 08:30:00+00`). */
const isoTime = (value: string | null): string | null =>
  value && new Date(value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00")).toISOString();

/** Today's events and next deadlines of a person, across their Spaces or in one; the dashboard draws them as a tile. */
const runSpacesToday = async (input: z.infer<typeof SpacesTodayInputSchema>, context: SpaceCapability) => {
  const scope = scopedSpaceId(context, "read");
  if (!scope.ok) return scope;
  // The day is a person's: an account acting under its own grants has none.
  if (!context.user || context.accessSubject.type !== "user")
    return capabilityFail(context, err.forbidden("Access denied"), "accessDenied");
  const spaceId = input.space ? await spacesPublicResources.resolvePublicId("spaces", input.space) : undefined;
  // An unknown Space and one the person may not read answer alike.
  const access = spaceId ? await context.permissions.require(spaceRule, spaceId, "read") : null;
  if (input.space && !access?.ok) return capabilityFail(context, err.forbidden("Access denied"), "accessDenied");
  const size = context.widget?.size;
  const dateConfig = await capabilityDateConfig(context);
  const snapshot = await spacesService.item.dashboardSnapshot({
    userId: context.user.id,
    ...(access?.ok ? { spaceId: authorizedId(access.data, spaceRule, "read") } : {}),
    todoLimit: TODAY_ROWS[size ?? "large"],
    dateConfig,
  });
  const entry = (item: (typeof snapshot.events)[number]) => ({
    ref: { type: "spaces.item" as const, id: item.shortId },
    title: item.title.slice(0, 500),
    spaceId: item.spaceShortId,
    spaceName: item.spaceName.slice(0, 200),
    href: buildSpaceItemHref(item.spaceShortId, item.shortId),
  });
  const shown = (item: (typeof snapshot.events)[number]) => ({
    ...item,
    id: item.shortId,
    spaceId: item.spaceShortId,
    startsAt: isoTime(item.startsAt),
    endsAt: isoTime(item.endsAt),
  });
  const events = snapshot.events.map(shown);
  return ok({
    data: {
      openTasks: snapshot.openTodoCount,
      urgentTasks: snapshot.urgentCount,
      events: snapshot.events.map((item, index) => ({
        ...entry(item),
        startsAt: events[index]!.startsAt,
        endsAt: events[index]!.endsAt,
      })),
      tasks: snapshot.todos.map((item) => ({ ...entry(item), deadline: item.deadline, priority: item.priority })),
    },
    links: [{ rel: "open" as const, href: input.space ? `/app/spaces/${input.space}` : "/app/spaces" }],
    ...spacesTodayAnswer(
      { openTodoCount: snapshot.openTodoCount, urgentCount: snapshot.urgentCount, events, todos: snapshot.todos.map(shown) },
      { locale: context.locale, size, dateConfig, now: new Date() },
    ),
  });
};

const workQueryContext = async (
  input: { spaceId?: string; cursor?: string; assignedTo: string },
  context: SpaceCapability,
  agenda = false,
) => {
  if (!agenda) {
    try {
      decodeWorkCursor(input.cursor);
    } catch {
      return fail(localizeSpacesError(err.badInput("Invalid cursor"), context.locale));
    }
  }
  if (input.assignedTo === "me" && !context.user)
    return capabilityFail(context, err.forbidden("The me filter requires a user-backed actor"), "meFilterNeedsUser");
  const scope = scopedSpaceId(context, "read");
  if (!scope.ok) return scope;
  const space = input.spaceId ? await requireSpace(input.spaceId, context, "read") : null;
  if (space && !space.ok) return space;
  return ok({
    subject: context.accessSubject,
    boundSpaceId: scope.data,
    ...(space?.ok ? { spaceId: space.data.internalId } : {}),
    dateConfig: await capabilityDateConfig(context),
  });
};

const runSpaceAssigneeList = async (input: z.infer<typeof SpaceAssigneeListInputSchema>, context: SpaceCapability) => {
  const access = await requireSpace(input.spaceId, context, "write");
  if (!access.ok) return access;
  const users = await spacesService.item.listAssignableUsers({
    spaceId: access.data.internalId,
    search: input.query,
    limit: input.limit,
  });
  return ok({
    data: users.map((user) => ({
      id: user.id,
      kind: user.kind,
      serviceAccountKind: user.serviceAccountKind,
      displayName: truncateText(user.displayName, 200).text,
      description: truncateText(user.description ?? "", 300).text,
    })),
  });
};

type ItemListInput = z.infer<typeof TaskListInputSchema> | z.infer<typeof EventListInputSchema>;

const runItemList = async (input: ItemListInput, context: SpaceCapability, kind: "task" | "event") => {
  const cursor = decodeSpacesCapabilityCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  if (input.assignedTo === "me" && !context.user)
    return capabilityFail(context, err.forbidden("The me filter requires a user-backed actor"), "meFilterNeedsUser");
  const access = await requireSpace(input.spaceId, context, "read");
  if (!access.ok) return access;
  const [columnIds, tagIds] = await Promise.all([
    spacesPublicResources.resolveSpacePublicIds("columns", access.data.internalId, input.columnIds ?? []),
    spacesPublicResources.resolveSpacePublicIds("tags", access.data.internalId, input.tagIds ?? []),
  ]);
  if (!columnIds)
    return capabilityFail(context, err.badInput("Unknown columnIds value; use a column ID returned by Read space"), "unknownColumnIds");
  if (!tagIds) return capabilityFail(context, err.badInput("Unknown tagIds value; use a tag ID returned by Read space"), "unknownTagIds");
  const dateConfig = kind === "task" || input.deadlineFilter !== "all" ? await capabilityDateConfig(context) : undefined;
  const page = await spacesService.item.listFiltered({
    spaceId: access.data.internalId,
    currentUserId: context.user?.id,
    viewer: reactionViewer(context),
    ...(dateConfig ? { dateConfig } : {}),
    filter: {
      type: kind,
      status: input.status,
      activity: "claimed" in input && input.claimed ? "claimed" : input.activity,
      priority: input.priority,
      columnIds,
      tagIds,
      assigneeIds: input.assigneeIds,
      assignedTo: input.assignedTo,
      deadlineFilter: input.deadlineFilter,
      search: input.query,
      sort: input.sort,
      sortDesc: input.sortDesc,
      groupBy: "none",
      page: cursor.data,
      pageSize: input.limit,
    },
  });
  const [publicItems, columns] = await Promise.all([
    spacesPublicResources.projectItems(page.items),
    spacesService.column.list({ spaceId: access.data.internalId, pagination: { page: 1, perPage: 100 } }),
  ]);
  const columnNames = new Map(columns.items.map((column) => [column.id, column.name]));
  const itemColumnNames = new Map(publicItems.map((item, index) => [item.id, columnNames.get(page.items[index]!.columnId) ?? null]));
  const items = (
    kind === "event"
      ? publicItems.filter(isEvent).map(mapEventSummary)
      : publicItems.filter((item) => !isEvent(item)).map((item) => mapTaskSummary(item, dateConfig))
  ).map((item) => ({
    ...item,
    columnName: itemColumnNames.get(item.id) ?? null,
    ref: { type: "spaces.item" as const, id: item.id },
    links: [{ rel: "open" as const, href: buildSpaceItemHref(item.spaceId, item.id) }],
  }));
  const result = pageResult(
    { items: page.items, page: page.page, perPage: page.pageSize, total: page.total, hasNext: page.page < page.totalPages },
    items,
    items.map((item) => ({ type: "spaces.item" as const, id: item.id })),
  );
  // Keep the existing page cursor and every row. Optional previews and relation
  // snapshots may shrink further under JSON escaping; item.read remains canonical.
  if (result.ok) {
    while (Buffer.byteLength(JSON.stringify(result.data), "utf8") > CAPABILITY_MAX_RESULT_BYTES) {
      let shortened = false;
      for (const item of items) {
        if (item.descriptionPreview) {
          item.descriptionPreview = truncateText(item.descriptionPreview, Math.floor(Buffer.byteLength(item.descriptionPreview) / 2)).text;
          item.descriptionTruncated = true;
          shortened = true;
        }
        if (item.assignees.length || item.tags.length || item.reactions?.length) {
          item.assignees = item.assignees.slice(0, -1);
          item.tags = item.tags.slice(0, -1);
          item.reactions = item.reactions?.slice(0, -1);
          item.relationsTruncated = true;
          shortened = true;
        }
        if (item.kind === "event") {
          if (item.location) {
            item.location = truncateText(item.location, Math.floor(Buffer.byteLength(item.location) / 2)).text;
            item.locationTruncated = true;
            shortened = true;
          }
          if (item.url) {
            item.url = truncateText(item.url, Math.floor(Buffer.byteLength(item.url) / 2)).text;
            item.urlTruncated = true;
            shortened = true;
          }
        }
      }
      if (!shortened) return fail(err.badInput(spacesMessages(context.locale).smallerPageRequired));
    }
  }
  return result;
};

const runItemRead = async (input: z.infer<typeof ItemReadInputSchema>, context: SpaceCapability) => {
  const resolved = await requireItem(input.id, context, "read", { viewer: reactionViewer(context), in: context.target?.id });
  if (!resolved.ok) return resolved;
  const data = isEvent(resolved.data.item)
    ? mapEvent(resolved.data.item)
    : {
        ...mapTask(resolved.data.item),
        attachments: (await spacesService.item.attachments.list({ itemId: resolved.data.internalId })).map((attachment) =>
          mapAttachment(resolved.data.item, attachment),
        ),
      };
  const t = spacesMessages(context.locale);
  const dateConfig = await capabilityDateConfig(context);
  const place = (
    data.kind === "event" ? t.eventInSpace({ space: resolved.data.space.name }) : t.taskInSpace({ space: resolved.data.space.name })
  )
    .replace(/\s+/g, " ")
    .trim();
  const fact =
    data.kind === "event"
      ? data.allDay
        ? dates.formatDate(data.startsAt, dateConfig)
        : dates.formatDateTime(data.startsAt, dateConfig)
      : data.deadline && !data.completedAt
        ? t.dueDate({
            date: dates.formatDate(data.deadline, { ...dateConfig, ...(isDateOnlyDeadline(data.deadline) ? { timeZone: "UTC" } : {}) }),
          })
        : null;
  const column = data.kind === "task" && !data.completedAt ? await spacesService.column.get({ id: resolved.data.internalColumnId }) : null;
  const status = data.kind === "task" ? (data.completedAt ? t.done : column?.name)?.replace(/\s+/g, " ").trim() : undefined;
  const resourceContext = `${place.slice(0, 200 - (fact ? fact.length + 3 : 0))}${fact ? ` · ${fact}` : ""}`;
  const view: BlockView | undefined =
    data.kind === "task"
      ? {
          version: 1,
          blocks: [
            {
              // The task's own name heads the block; a fact the task does not have is left out instead of reading "None".
              kind: "Detail",
              title: [...(data.title.replace(/\s+/g, " ").trim() || t.task)].slice(0, 160).join(""),
              items: [
                {
                  label: t.previewStatus,
                  value: data.completedAt ? "done" : "open",
                  type: "status",
                  states: {
                    open: { label: column?.name.replace(/\s+/g, " ").trim().slice(0, 80) || t.previewOpen, tone: "info" },
                    done: { label: t.done, tone: "ok" },
                  },
                },
                ...(data.deadline
                  ? [
                      {
                        label: t.deadline,
                        value: isDateOnlyDeadline(data.deadline)
                          ? dates.formatDate(data.deadline, { ...dateConfig, timeZone: "UTC" })
                          : dates.formatDateTime(data.deadline, dateConfig),
                      },
                    ]
                  : []),
                // Use the same three-name preview as task summaries; all relations remain in data.
                ...(data.assignees.length
                  ? [
                      {
                        label: t.assignees,
                        value:
                          i18n.formatList(
                            data.assignees.slice(0, 3).map((entry) => entry.displayName),
                            context.locale,
                          ) + (data.assignees.length > 3 ? t.previewMoreAssignees({ count: data.assignees.length - 3 }) : ""),
                      },
                    ]
                  : []),
                { label: t.space, value: resolved.data.space.name },
              ],
            },
          ],
        }
      : undefined;
  const result = {
    ...(view ? { view } : {}),
    data: {
      ...data,
      view: {
        title: data.title,
        context: resourceContext,
        ...(status ? { status: status.slice(0, 60) } : {}),
        done: Boolean(data.completedAt),
        permission: resolved.data.permission,
        container: { ref: { type: "spaces.space", id: data.spaceId }, title: resolved.data.space.name },
      },
      container: {
        ref: { type: "spaces.space" as const, id: data.spaceId },
        name: resolved.data.space.name.slice(0, 200),
        permission: resolved.data.permission,
      },
    },
    summary: boundedCapabilitySummary(
      spacesMessages(context.locale).readItem({
        kind: data.kind === "event" ? spacesMessages(context.locale).eventSummaryKind : spacesMessages(context.locale).taskSummaryKind,
        title: data.title,
      }),
    ),
    refs: [
      {
        ...itemRef(data, data.kind),
        context: resourceContext,
        ...(status ? { status: status.slice(0, 60) } : {}),
      },
    ],
    links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
  };
  // Reactor names are the one relation added after the other bounds were sized; a full item drops them, keeping the counts.
  if (data.reactions && Buffer.byteLength(JSON.stringify(result), "utf8") > CAPABILITY_MAX_RESULT_BYTES) {
    result.data.reactions = data.reactions.map((reaction) => ({ ...reaction, people: [] }));
    result.data.relationsTruncated = true;
  }
  return ok(result);
};

const runCommentList = async (input: z.infer<typeof CommentListInputSchema>, context: SpaceCapability) => {
  const cursor = decodeSpacesCapabilityCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  const resolved = await requireItem(input.itemId, context, "read");
  if (!resolved.ok) return resolved;
  const page = await spacesService.comment.list({
    itemId: resolved.data.internalId,
    recurrenceId: input.recurrenceId,
    viewerUserId: context.user?.id ?? null,
    pagination: { page: cursor.data, perPage: input.limit },
    filter: { query: input.query },
  });
  const data = (await spacesPublicResources.projectComments(page.items)).map((comment) => ({
    ...mapCommentSummary(comment),
    ref: { type: "spaces.comment" as const, id: comment.id },
  }));
  return pageResult(
    page,
    data,
    data.map((comment) => commentRef(comment, resolved.data.item, context)),
    [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
  );
};

const resolveComment = async (commentId: string, context: SpaceCapability, required: SpaceMinimum = "read") => {
  const internalId = await spacesPublicResources.resolvePublicId("comments", commentId);
  if (!internalId) return capabilityFail(context, err.notFound("Comment"), "commentNotFound");
  const comment = await spacesService.comment.get({ id: internalId, viewerUserId: context.user?.id ?? null });
  if (!comment) return capabilityFail(context, err.notFound("Comment"), "commentNotFound");
  const item = await requireItemUuid(comment.itemId, context, required);
  const [publicComment] = await spacesPublicResources.projectComments([comment]);
  return item.ok && publicComment
    ? ok({ comment: publicComment, internalId, item: item.data.item, internalItemId: comment.itemId })
    : capabilityFail(context, err.notFound("Comment"), "commentNotFound");
};

const runCommentRead = async (input: z.infer<typeof CommentReadInputSchema>, context: SpaceCapability) => {
  const resolved = await resolveComment(input.id, context);
  if (!resolved.ok) return resolved;
  return ok({
    data: mapComment(resolved.data.comment),
    summary: boundedCapabilitySummary(spacesMessages(context.locale).readComment({ title: resolved.data.item.title })),
    refs: [
      commentRef(resolved.data.comment, resolved.data.item, context),
      itemRef(resolved.data.item, isEvent(resolved.data.item) ? "event" : "task"),
    ],
    links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
  });
};

const capabilityAuditActor = (context: CapabilityExecutionContext): AuditActor =>
  context.actor.kind === "user"
    ? {
        userId: context.actor.user.id,
        uid: context.actor.user.uid,
        provider: context.actor.user.provider,
        roles: context.actor.user.roles,
      }
    : {
        uid: `service-account:${context.actor.serviceAccount.id}`,
        provider: "service_account",
        roles: context.actor.scopes,
      };

const spaceActivityActor = (context: CapabilityExecutionContext) => {
  const origin = actorWorkload(context.actor);
  return {
    ...(context.actor.kind === "user"
      ? ({ kind: "user", id: context.actor.user.id } as const)
      : ({ kind: "service_account", id: context.actor.serviceAccount.id } as const)),
    ...(origin ? { origin } : {}),
  };
};

const actionAudit = (context: SpaceCapability, actionId: string, targetType: string, targetId: string) => ({
  action: `spaces.capability.${actionId}`,
  actor: capabilityAuditActor(context),
  target: { type: targetType, id: targetId },
  requestId: context.requestId,
  metadata: { capability: `spaces.${actionId}` },
});

const audited = async <T>(
  params: ReturnType<typeof actionAudit>,
  operation: () => Promise<CapabilityInvocationResult<T>>,
  replayed: boolean | (() => boolean) = false,
): Promise<CapabilityInvocationResult<T>> => {
  const result = await operation();
  if (!result.ok) return audit.recordResult({ ...params, result });
  const wasReplayed = typeof replayed === "function" ? replayed() : replayed;
  return wasReplayed
    ? audit.recordResult({ ...params, metadata: { ...params.metadata, replayed: true }, result })
    : audit.recordResultAfterSideEffect({ ...params, result });
};

const boundedCapabilitySummary = (value: string): string => {
  let summary = "";
  for (const character of value.trim()) {
    if (`${summary}${character}`.length > 500) break;
    summary += character;
  }
  return summary;
};

const participationStatusLabel = (t: SpacesMessages, status: "accepted" | "declined" | "tentative") => t[status];
const participationResponseLabel = (t: SpacesMessages, status: "accepted" | "declined" | "tentative") =>
  status === "accepted" ? t.acceptanceResponse : status === "declined" ? t.declinedResponse : t.tentativeResponse;
const formatSummaryList = (values: string[], locale?: string): string => i18n.formatList(values, locale);

const tagSetSummary = (before: SpaceItem, after: SpaceItem, context: CapabilityExecutionContext): string => {
  const t = spacesMessages(context.locale);
  const beforeIds = new Set((before.tags ?? []).map((tag) => tag.id));
  const afterIds = new Set((after.tags ?? []).map((tag) => tag.id));
  const added = (after.tags ?? []).filter((tag) => !beforeIds.has(tag.id)).map((tag) => `#${tag.name}`);
  const removed = (before.tags ?? []).filter((tag) => !afterIds.has(tag.id)).map((tag) => `#${tag.name}`);
  if (added.length > 0 && removed.length > 0) {
    return t.tagsAddedAndRemoved({
      added: formatSummaryList(added, context.locale),
      removed: formatSummaryList(removed, context.locale),
      title: after.title,
    });
  }
  if (added.length > 0) return t.tagsAdded({ tags: formatSummaryList(added, context.locale), title: after.title });
  if (removed.length > 0) return t.tagsRemoved({ tags: formatSummaryList(removed, context.locale), title: after.title });
  return t.tagsUnchanged({ title: after.title });
};

const ITEM_SUMMARY_FIELDS: Record<string, string> = {
  title: "title",
  description: "description",
  deadline: "deadline",
  estimatedDurationMinutes: "estimate",
  priority: "priority",
  assigneeIds: "assignees",
  addAssigneeIds: "assignees",
  removeAssigneeIds: "assignees",
  tagIds: "tags",
  location: "location",
  url: "link",
  startsAt: "time",
  endsAt: "time",
  allDay: "all-day setting",
  recurrence: "recurrence",
};

const itemUpdateSummary = (before: SpaceItem, after: SpaceItem, input: Record<string, unknown>, context: SpaceCapability): string => {
  const t = spacesMessages(context.locale);
  const fieldNames: Record<string, string> = {
    title: t.title,
    description: t.description,
    deadline: t.deadline,
    estimate: t.fieldEstimate,
    priority: t.priority,
    assignees: t.fieldAssignees,
    tags: t.tags,
    location: t.location,
    link: t.link,
    time: t.starts,
    "all-day setting": t.fieldAllDay,
    recurrence: t.recurrence,
  };
  const fields = [
    ...new Set(
      Object.keys(input)
        .filter((field) => field !== "itemId" && field !== "expectedTitle" && field !== "expectedRecurrence")
        .map((field) => ITEM_SUMMARY_FIELDS[field] ?? field),
    ),
  ];
  if (fields.length === 1 && fields[0] === "title" && before.title !== after.title) {
    return t.renamedItem({ before: before.title, after: after.title });
  }
  if (fields.length === 1 && fields[0] === "time") return t.movedItemTime({ title: after.title });
  const localizedFields = fields.map((field) => fieldNames[field] ?? field);
  return fields.length === 1
    ? t.changedItemField({ field: localizedFields[0]!, title: after.title })
    : t.changedItemFields({ fields: formatSummaryList(localizedFields, context.locale), title: after.title });
};

const mutationError = <T>(result: Exclude<MutationResult<T>, { ok: true }>, context: SpaceCapability) => {
  const error = result.code
    ? { code: result.code, message: result.error, status: result.status }
    : result.status === 403
      ? err.forbidden(result.error)
      : result.status === 404
        ? { code: "NOT_FOUND" as const, message: result.error, status: 404 as const }
        : result.status === 409
          ? err.conflict(result.error)
          : result.status === 500
            ? err.internal(result.error)
            : err.badInput(result.error);
  return fail(localizeSpacesError(error, context.locale));
};

const REPETITION_CHANGED = {
  ok: false,
  status: 409,
  code: "RECURRENCE_CONFLICT",
  error: "Repetition changed; reload and review the current repetition",
} as const;

const itemMutationResult = async (result: MutationResult<SpaceItem>, summary: (item: SpaceItem) => string, context: SpaceCapability) => {
  if (!result.ok) return mutationError(result, context);
  const [item] = await spacesPublicResources.projectItems([result.data]);
  if (!item) return capabilityFail(context, err.internal("Failed to project Space item"), "operationFailed");
  return ok({
    data: mapItem(item),
    summary: boundedCapabilitySummary(summary(item)),
    refs: [{ type: "spaces.space" as const, id: item.spaceId }, itemRef(item, isEvent(item) ? "event" : "task")],
    links: [{ rel: "open" as const, href: buildSpaceItemHref(item.spaceId, item.id) }],
  });
};

const runItemReferenceList = async (input: z.infer<typeof ItemResourceReferenceListInputSchema>, context: SpaceCapability) => {
  const resolved = await requireItem(input.itemId, context, "read");
  if (!resolved.ok) return resolved;
  const data = await spacesService.item.references.list({ itemId: resolved.data.internalId });
  return ok({
    data,
    refs: [
      itemRef(resolved.data.item, isEvent(resolved.data.item) ? "event" : "task"),
      ...data.map((reference) => ({ ...reference.ref, title: reference.label })),
    ].slice(0, 100),
    links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
  });
};

const runItemReferenceAdd = async (input: z.infer<typeof ItemResourceReferenceAddInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "item.reference.add", "space_item", input.itemId), async () => {
    const resolved = await requireItem(input.itemId, context, "write");
    if (!resolved.ok) return resolved;
    const data = await spacesService.item.references.add({
      itemId: resolved.data.internalId,
      spaceId: resolved.data.internalSpaceId,
      reference: input.reference,
    });
    if (!data)
      return capabilityFail(context, err.conflict("Space item already has the maximum number of linked resources"), "maxLinkedResources");
    return ok({
      data,
      summary: boundedCapabilitySummary(
        spacesMessages(context.locale).linkedResource({ resource: input.reference.label, item: resolved.data.item.title }),
      ),
      refs: [
        itemRef(resolved.data.item, isEvent(resolved.data.item) ? "event" : "task"),
        { ...input.reference.ref, title: input.reference.label },
      ],
      links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
    });
  });

const runItemReferenceRemove = async (input: z.infer<typeof ItemResourceReferenceRemoveInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "item.reference.remove", "space_item", input.itemId), async () => {
    const resolved = await requireItem(input.itemId, context, "write");
    if (!resolved.ok) return resolved;
    const deleted = await spacesService.item.references.remove({
      itemId: resolved.data.internalId,
      spaceId: resolved.data.internalSpaceId,
      ref: input.ref,
    });
    return ok({
      data: { itemId: input.itemId, ref: input.ref, deleted },
      summary: boundedCapabilitySummary(
        deleted
          ? spacesMessages(context.locale).removedResource({ item: resolved.data.item.title })
          : spacesMessages(context.locale).noMatchingResource({ item: resolved.data.item.title }),
      ),
      refs: [itemRef(resolved.data.item, isEvent(resolved.data.item) ? "event" : "task"), input.ref],
      links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
    });
  });

const runItemTagsSet = async (input: z.infer<typeof ItemTagsSetInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "item.tags.set", "space_item", input.itemId), async () => {
    const resolved = await requireItem(input.itemId, context, "write");
    if (!resolved.ok) return resolved;
    const tagIds = await spacesPublicResources.resolveSpacePublicIds("tags", resolved.data.internalSpaceId, input.tagIds);
    if (!tagIds) return capabilityFail(context, err.badInput("Unknown Space tag"), "unknownSpaceTag");
    return itemMutationResult(
      await authorizedSpace.updateItem(resolved.data.proof, {
        id: resolved.data.internalId,
        data: { tagIds },
        actor: spaceActivityActor(context),
        access: context.authority,
      }),
      (item) => tagSetSummary(resolved.data.item, item, context),
      context,
    );
  });

const requireChecklistTask = async (itemId: string, context: SpaceCapability, permission: "read" | "write") => {
  const result = await requireItem(itemId, context, permission);
  if (!result.ok) return result;
  return isEvent(result.data.item) ? capabilityFail(context, err.badInput("Item is not a task"), "itemNotTask") : result;
};

const reviewChecklist = async (
  input: { itemId: string; entryId?: string; label?: string; completed?: boolean },
  context: SpaceCapability,
) => {
  const task = await requireChecklistTask(input.itemId, context, "write");
  if (!task.ok) return task;
  const t = spacesMessages(context.locale);
  const entry = input.entryId
    ? (await spacesService.item.checklist.list({ itemId: task.data.internalId })).find((entry) => entry.id === input.entryId)
    : null;
  if (input.entryId && !entry) return fail(localizeSpacesError(err.notFound("Checklist entry"), context.locale));
  return ok({
    message: t.reviewChecklistChange({ title: task.data.item.title }),
    details: [
      ...(input.entryId ? [{ label: t.reference, value: input.entryId }] : []),
      ...(entry
        ? [
            { label: t.checklistEntry, value: entry.label },
            { label: t.checklistCompleted, value: entry.completed ? t.yes : t.no },
          ]
        : []),
      ...(input.label ? [{ label: t.checklistEntry, value: input.label }] : []),
      ...(input.completed !== undefined ? [{ label: t.checklistCompleted, value: input.completed ? t.yes : t.no }] : []),
    ],
    approvalScope: spaceApprovalScope(task.data.item.spaceId),
    links: [{ rel: "open" as const, href: buildSpaceItemHref(task.data.item.spaceId, input.itemId) }],
  });
};

const runChecklistList = async (input: z.infer<typeof TaskChecklistListInputSchema>, context: SpaceCapability) => {
  let offset: number;
  try {
    offset = decodeWorkCursor(input.cursor);
  } catch {
    return fail(localizeSpacesError(err.badInput("Invalid cursor"), context.locale));
  }
  const task = await requireChecklistTask(input.itemId, context, "read");
  if (!task.ok) return task;
  const entries = await spacesService.item.checklist.list({ itemId: task.data.internalId });
  return ok(
    boundedWorkPage(
      entries.slice(offset, offset + input.limit).map(({ id, label, completed }) => ({ id, label, completed })),
      offset,
      entries.length - offset,
    ),
  );
};

const runChecklistCreate = async (input: z.infer<typeof TaskChecklistCreateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "task.checklist.create", "space_item", input.itemId), async () => {
    const task = await requireChecklistTask(input.itemId, context, "write");
    if (!task.ok) return task;
    const result = await spacesService.item.checklist.create({
      itemId: task.data.internalId,
      data: { label: input.label, completed: input.completed },
      actor: spaceActivityActor(context),
    });
    return result.ok
      ? ok({
          data: { id: result.data.id, label: result.data.label, completed: result.data.completed },
          refs: [itemRef(task.data.item, "task")],
          links: [{ rel: "open", href: buildSpaceItemHref(task.data.item.spaceId, task.data.item.id) }],
        })
      : mutationError(result, context);
  });

const runChecklistUpdate = async (input: z.infer<typeof TaskChecklistUpdateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "task.checklist.update", "space_item", input.itemId), async () => {
    const task = await requireChecklistTask(input.itemId, context, "write");
    if (!task.ok) return task;
    const id = await spacesPublicResources.resolvePublicId("checklist", input.entryId);
    if (!id) return fail(localizeSpacesError(err.notFound("Checklist entry"), context.locale));
    const result = await spacesService.item.checklist.update({
      itemId: task.data.internalId,
      id,
      data: { label: input.label, completed: input.completed },
      actor: spaceActivityActor(context),
    });
    return result.ok
      ? ok({
          data: { id: result.data.id, label: result.data.label, completed: result.data.completed },
          refs: [itemRef(task.data.item, "task")],
          links: [{ rel: "open", href: buildSpaceItemHref(task.data.item.spaceId, task.data.item.id) }],
        })
      : mutationError(result, context);
  });

const runChecklistDelete = async (input: z.infer<typeof TaskChecklistDeleteInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "task.checklist.delete", "space_item", input.itemId), async () => {
    const task = await requireChecklistTask(input.itemId, context, "write");
    if (!task.ok) return task;
    const id = await spacesPublicResources.resolvePublicId("checklist", input.entryId);
    if (!id) return fail(localizeSpacesError(err.notFound("Checklist entry"), context.locale));
    const result = await spacesService.item.checklist.remove({ itemId: task.data.internalId, id, actor: spaceActivityActor(context) });
    return result.ok
      ? ok({
          data: { id: input.entryId, deleted: true as const },
          refs: [itemRef(task.data.item, "task")],
          links: [{ rel: "open", href: buildSpaceItemHref(task.data.item.spaceId, task.data.item.id) }],
        })
      : mutationError(result, context);
  });

const runTaskDependencyList = async (input: z.infer<typeof TaskDependencyListInputSchema>, context: SpaceCapability) => {
  const resolved = await requireItem(input.itemId, context, "read");
  if (!resolved.ok) return resolved;
  if (isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not a task"), "itemNotTask");
  const dependencies = await spacesPublicResources.projectTaskDependencies(
    await spacesService.item.dependencies.list({ itemId: resolved.data.internalId }),
  );
  return ok({
    data: dependencies.map((dependency) => ({
      ...dependency,
      blocker: { ...dependency.blocker, ref: { type: "spaces.item" as const, id: dependency.blocker.id } },
    })),
    refs: [itemRef(resolved.data.item, "task")],
    links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
  });
};

const runTaskDependentList = async (input: z.infer<typeof TaskDependentListInputSchema>, context: SpaceCapability) => {
  const cursor = decodeSpacesCapabilityCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  const resolved = await requireItem(input.itemId, context, "read");
  if (!resolved.ok) return resolved;
  if (isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not a task"), "itemNotTask");
  const page = await spacesService.item.dependencies.listBlocksPage({
    blockerItemId: resolved.data.internalId,
    page: cursor.data,
    perPage: input.limit,
  });
  const dependents = await spacesPublicResources.projectTaskDependents(page.items);
  return pageResult(
    page,
    dependents.map((dependency) => ({
      ...dependency,
      dependent: { ...dependency.dependent, ref: { type: "spaces.item" as const, id: dependency.dependent.id } },
    })),
    [itemRef(resolved.data.item, "task")],
    [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
  );
};

const runTaskDependencyAdd = async (input: z.infer<typeof TaskDependencyInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "task.blocker.add", "space_item", input.itemId), async () => {
    const [resolved, blocker] = await Promise.all([
      requireItem(input.itemId, context, "write"),
      requireItem(input.blockerItemId, context, "read"),
    ]);
    if (!resolved.ok) return resolved;
    if (!blocker.ok) return blocker;
    if (isEvent(resolved.data.item) || isEvent(blocker.data.item))
      return capabilityFail(context, err.badInput("Task dependencies can only connect tasks"), "taskDependenciesOnly");
    const result = await spacesService.item.dependencies.add({
      itemId: resolved.data.internalId,
      blockerItemId: blocker.data.internalId,
      spaceId: resolved.data.internalSpaceId,
    });
    if (!result.ok) return mutationError(result, context);
    const [data] = await spacesPublicResources.projectTaskDependencies([result.data]);
    if (!data) return capabilityFail(context, err.internal("Failed to project task dependency"), "operationFailed");
    return ok({
      data: { ...data, blocker: { ...data.blocker, ref: { type: "spaces.item" as const, id: data.blocker.id } } },
      summary: boundedCapabilitySummary(
        spacesMessages(context.locale).taskWaitsFor({ task: resolved.data.item.title, blocker: blocker.data.item.title }),
      ),
      refs: [itemRef(resolved.data.item, "task"), itemRef(blocker.data.item, "task")],
      links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
    });
  });

const runTaskDependencyRemove = async (input: z.infer<typeof TaskDependencyInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "task.blocker.remove", "space_item", input.itemId), async () => {
    const [resolved, blocker] = await Promise.all([
      requireItem(input.itemId, context, "write"),
      requireItem(input.blockerItemId, context, "read"),
    ]);
    if (!resolved.ok) return resolved;
    if (!blocker.ok) return blocker;
    const result = await spacesService.item.dependencies.remove({
      itemId: resolved.data.internalId,
      blockerItemId: blocker.data.internalId,
      spaceId: resolved.data.internalSpaceId,
    });
    if (!result.ok) return mutationError(result, context);
    return ok({
      data: { itemId: input.itemId, blockerItemId: input.blockerItemId, removed: true as const },
      summary: boundedCapabilitySummary(
        spacesMessages(context.locale).taskNoLongerWaitsFor({ task: resolved.data.item.title, blocker: blocker.data.item.title }),
      ),
      refs: [itemRef(resolved.data.item, "task"), itemRef(blocker.data.item, "task")],
      links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
    });
  });

const commentMutationResult = async (result: MutationResult<SpaceComment>, item: SpaceItem, summary: string, context: SpaceCapability) => {
  if (!result.ok) return mutationError(result, context);
  const [comment] = await spacesPublicResources.projectComments([result.data]);
  if (!comment) return capabilityFail(context, err.internal("Failed to project Space comment"), "operationFailed");
  return ok({
    data: mapComment(comment),
    summary: boundedCapabilitySummary(summary),
    refs: [commentRef(comment, item, context), itemRef(item, isEvent(item) ? "event" : "task")],
    links: [{ rel: "open" as const, href: buildSpaceItemHref(item.spaceId, item.id) }],
  });
};

/** `at` is an explicit deadline or start; its local day then fills the placeholders and names the date. */
type TemplateUse = { templateId?: string; date?: string; timeZone?: string; noDate?: boolean; at?: string };
type TemplateFilled = {
  item: TemplateItemDraft;
  template: SpaceItemTemplate;
  date: string | null;
  timeZone: string;
};

/** Resolves a template and the person's zone; the template must belong to `internalSpaceId` and make items of `kind`. */
const requireTemplate = async (templateId: string, context: SpaceCapability, required: SpaceMinimum) => {
  const internalId = await spacesPublicResources.resolvePublicId("templates", templateId);
  const template = internalId ? await spacesService.template.get({ id: internalId }) : null;
  if (!template) return capabilityFail(context, err.notFound("Template"), "templateNotFound");
  const access = await requireSpaceUuid(template.spaceId, context, required);
  if (!access.ok || (context.target !== undefined && access.data.space.id !== context.target.id))
    return capabilityFail(context, err.notFound("Template"), "templateNotFound");
  const [publicTemplate] = await spacesPublicResources.projectTemplates([template]);
  if (!publicTemplate) return capabilityFail(context, err.notFound("Template"), "templateNotFound");
  return ok({ template: publicTemplate, internal: template, space: access.data.space, internalSpaceId: access.data.internalId });
};

const templateTimeZone = async (timeZone: string | undefined, context: SpaceCapability): Promise<Result<string>> => {
  if (timeZone === undefined) return ok((await capabilityDateConfig(context)).timeZone);
  return dates.isValidTimeZone(timeZone) ? ok(timeZone) : capabilityFail(context, err.badInput("Unknown time zone"), "unknownTimeZone");
};

/** The template's draft for the input's date, or null when the input names no template. Tag IDs stay internal. */
const fillFromTemplate = async (
  input: TemplateUse,
  kind: "task" | "event",
  internalSpaceId: string,
  context: SpaceCapability,
): Promise<Result<TemplateFilled | null>> => {
  if (!input.templateId) return ok(null);
  const resolved = await requireTemplate(input.templateId, context, "write");
  if (!resolved.ok) return resolved;
  if (resolved.data.internalSpaceId !== internalSpaceId) return capabilityFail(context, err.notFound("Template"), "templateNotFound");
  if (resolved.data.template.kind !== kind) return capabilityFail(context, err.badInput("Wrong template kind"), "templateWrongKind");
  const timeZone = await templateTimeZone(input.timeZone, context);
  if (!timeZone.ok) return timeZone;
  const draft = await spacesService.template.draft({
    template: resolved.data.internal,
    date:
      input.date ?? (input.at ? (isDateOnlyDeadline(input.at) ? input.at : localNow(new Date(input.at), timeZone.data).date) : undefined),
    noDate: input.noDate,
    timeZone: timeZone.data,
    locale: context.locale,
  });
  if (!draft.ok) return mutationError(draft, context);
  return ok({ item: draft.data.item, template: resolved.data.template, date: draft.data.date, timeZone: timeZone.data });
};

/** Explicit input wins over template defaults; a given tag or assignee list replaces the template's. */
const withoutUndefined = <T extends Record<string, unknown>>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as Partial<T>;

const createdSummary = (context: SpaceCapability, space: string, filled: TemplateFilled | null): ((item: SpaceItem) => string) => {
  const t = spacesMessages(context.locale);
  return (item) =>
    filled
      ? t.createdFromTemplate({
          title: item.title,
          space,
          template: filled.template.name,
          date: filled.date ? formatTemplateDate(filled.date, context.locale) : "",
        })
      : t.createdInSpace({ title: item.title, space });
};

const runTaskCreate = async (input: z.infer<typeof TaskCreateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "task.create", "space", context.target?.id ?? ""), async () => {
    const access = await requireSpace(context.target?.id ?? "", context, "write");
    if (!access.ok) return access;
    const { templateId, date, timeZone, noDate, columnId: requestedColumnId, ...explicit } = input;
    const filled = await fillFromTemplate(
      { templateId, date, timeZone, noDate, at: explicit.deadline },
      "task",
      access.data.internalId,
      context,
    );
    if (!filled.ok) return filled;
    const [columnIds, tagIds] = await Promise.all([
      requestedColumnId === undefined
        ? spacesService.column.firstOpen({ spaceId: access.data.internalId }).then((column) => (column ? [column.id] : []))
        : spacesPublicResources.resolveSpacePublicIds("columns", access.data.internalId, [requestedColumnId]),
      spacesPublicResources.resolveSpacePublicIds("tags", access.data.internalId, explicit.tagIds ?? []),
    ]);
    const columnId = columnIds?.[0];
    if (requestedColumnId === undefined && !columnId)
      return capabilityFail(context, err.badInput("This Space has no open column for new tasks"), "noOpenSpaceColumn");
    if (!columnId || !tagIds) return capabilityFail(context, err.badInput("Unknown Space column or tag"), "unknownSpaceColumnOrTag");
    const draft: Partial<TemplateItemDraft> = filled.data?.item ?? {};
    const { location: _location, url: _url, startsAt: _startsAt, endsAt: _endsAt, allDay: _allDay, ...defaults } = draft;
    const title = explicit.title ?? defaults.title;
    if (!title) return capabilityFail(context, err.badInput("Title required"), "templateTitleRequired");
    return itemMutationResult(
      await authorizedSpace.createItem(access.data.proof, {
        data: {
          ...defaults,
          ...withoutUndefined(explicit),
          tagIds: explicit.tagIds ? tagIds : (defaults.tagIds ?? tagIds),
          columnId,
          title,
          ...(context.idempotencyKey ? { requestKey: stableUuid(`spaces:task.create:${context.idempotencyKey}`) } : {}),
        },
        createdBy: context.user?.id ?? null,
        access: context.authority,
        actor: spaceActivityActor(context),
      }),
      createdSummary(context, access.data.space.name, filled.data),
      context,
    );
  });

const runTaskUpdate = async (input: z.infer<typeof TaskUpdateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "task.update", "space_item", input.itemId), async () => {
    const resolved = await requireItem(input.itemId, context, "write", { in: context.target?.id });
    if (!resolved.ok) return resolved;
    if (isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not a task"), "itemNotTask");
    const { itemId, ...data } = input;
    const tagIds = await spacesPublicResources.resolveSpacePublicIds("tags", resolved.data.internalSpaceId, data.tagIds ?? []);
    if (!tagIds) return capabilityFail(context, err.badInput("Unknown Space tag"), "unknownSpaceTag");
    return itemMutationResult(
      await authorizedSpace.updateItem(resolved.data.proof, {
        id: resolved.data.internalId,
        access: context.authority,
        data: { ...data, ...(data.tagIds ? { tagIds } : {}) },
        actor: spaceActivityActor(context),
      }),
      (item) => itemUpdateSummary(resolved.data.item, item, input, context),
      context,
    );
  });

const runTaskSetCompleted = async (input: z.infer<typeof TaskSetCompletedInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "task.set-completed", "space_item", input.itemId), async () => {
    const resolved = await requireItem(input.itemId, context, "write");
    if (!resolved.ok) return resolved;
    if (isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not a task"), "itemNotTask");
    return itemMutationResult(
      await spacesService.item.setCompleted({
        id: resolved.data.internalId,
        expectedSpaceId: resolved.data.internalSpaceId,
        completed: input.completed,
        result: input.result,
        commit: input.commit,
        claimId: input.claimId,
        force: input.force,
        actor: spaceActivityActor(context),
      }),
      (item) =>
        input.completed
          ? spacesMessages(context.locale).completedTask({ title: item.title })
          : spacesMessages(context.locale).reopenedTask({ title: item.title }),
      context,
    );
  });

const runEventCreate = async (input: z.infer<typeof EventCreateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "event.create", "space", context.target?.id ?? ""), async () => {
    const access = await requireSpace(context.target?.id ?? "", context, "write");
    if (!access.ok) return access;
    const { templateId, date, timeZone, ...explicit } = input;
    const filled = await fillFromTemplate({ templateId, date, timeZone, at: explicit.startsAt }, "event", access.data.internalId, context);
    if (!filled.ok) return filled;
    const [columnIds, tagIds] = await Promise.all([
      spacesPublicResources.resolveSpacePublicIds("columns", access.data.internalId, [explicit.columnId]),
      spacesPublicResources.resolveSpacePublicIds("tags", access.data.internalId, explicit.tagIds ?? []),
    ]);
    const columnId = columnIds?.[0];
    if (!columnId || !tagIds) return capabilityFail(context, err.badInput("Unknown Space column or tag"), "unknownSpaceColumnOrTag");
    const draft: Partial<TemplateItemDraft> = filled.data?.item ?? {};
    const { checklist: _checklist, deadline: _deadline, estimatedDurationMinutes: _estimate, ...defaults } = draft;
    const title = explicit.title ?? defaults.title;
    if (!title) return capabilityFail(context, err.badInput("Title required"), "templateTitleRequired");
    // Explicit times replace the template's together, so a given range never mixes with the template's all-day flag.
    const schedule = explicit.startsAt
      ? { startsAt: explicit.startsAt, endsAt: explicit.endsAt, allDay: explicit.allDay ?? false }
      : { startsAt: defaults.startsAt, endsAt: defaults.endsAt, allDay: explicit.allDay ?? defaults.allDay };
    return itemMutationResult(
      await authorizedSpace.createItem(access.data.proof, {
        data: {
          ...defaults,
          ...withoutUndefined(explicit),
          tagIds: explicit.tagIds ? tagIds : (defaults.tagIds ?? tagIds),
          ...schedule,
          columnId,
          title,
          ...(context.idempotencyKey ? { requestKey: stableUuid(`spaces:event.create:${context.idempotencyKey}`) } : {}),
        },
        createdBy: context.user?.id ?? null,
        access: context.authority,
        actor: spaceActivityActor(context),
      }),
      createdSummary(context, access.data.space.name, filled.data),
      context,
    );
  });

const mapTemplateSummary = (template: SpaceItemTemplate, timeZone: string, context: CapabilityExecutionContext, now = new Date()) => ({
  id: template.id,
  spaceId: template.spaceId,
  kind: template.kind,
  name: template.name,
  icon: template.icon,
  dateRule: template.dateRule,
  timeOfDay: template.timeOfDay,
  rule: describeTemplateDateRule(template, context.locale),
  proposals: proposeTemplateDates(template, { now, timeZone }),
  timeZone,
});

const mapTemplate = (template: SpaceItemTemplate, timeZone: string, context: CapabilityExecutionContext) => ({
  ...mapTemplateSummary(template, timeZone, context),
  title: template.title,
  description: template.description,
  priority: template.priority,
  tags: template.tags.map((tag) => ({ id: tag.id, name: tag.name, color: tag.color })),
  assignees: template.assignees.map((assignee) => ({
    id: assignee.id,
    kind: assignee.kind,
    serviceAccountKind: assignee.serviceAccountKind,
    displayName: assignee.displayName,
  })),
  assignCreator: template.assignCreator,
  checklist: template.checklist,
  estimatedDurationMinutes: template.estimatedDurationMinutes,
  location: template.location,
  url: template.url,
  allDay: template.allDay,
  durationMinutes: template.durationMinutes,
});

const templateLinks = (spaceId: string) => [{ rel: "open" as const, href: `/app/spaces/${spaceId}` }];

const runTemplateList = async (input: z.infer<typeof TemplateListInputSchema>, context: SpaceCapability) => {
  const access = await requireSpace(input.spaceId, context, "read");
  if (!access.ok) return access;
  const timeZone = await templateTimeZone(input.timeZone, context);
  if (!timeZone.ok) return timeZone;
  const templates = await spacesPublicResources.projectTemplates(
    await spacesService.template.list({ spaceId: access.data.internalId, kind: input.kind }),
  );
  const now = new Date();
  return ok({
    data: templates.map((template) => mapTemplateSummary(template, timeZone.data, context, now)),
    summary: boundedCapabilitySummary(
      spacesMessages(context.locale).listedTemplates({ count: templates.length, space: access.data.space.name }),
    ),
    refs: [spaceRef(access.data.space)],
    links: templateLinks(access.data.space.id),
  });
};

const runTemplateRead = async (input: z.infer<typeof TemplateReadInputSchema>, context: SpaceCapability) => {
  const resolved = await requireTemplate(input.templateId, context, "read");
  if (!resolved.ok) return resolved;
  const timeZone = await templateTimeZone(input.timeZone, context);
  if (!timeZone.ok) return timeZone;
  return ok({
    data: mapTemplate(resolved.data.template, timeZone.data, context),
    summary: boundedCapabilitySummary(spacesMessages(context.locale).readTemplate({ name: resolved.data.template.name })),
    refs: [spaceRef(resolved.data.space)],
    links: templateLinks(resolved.data.space.id),
  });
};

const templateMutationResult = async (
  result: MutationResult<SpaceItemTemplate>,
  summary: (template: SpaceItemTemplate) => string,
  context: SpaceCapability,
) => {
  if (!result.ok) return mutationError(result, context);
  const [template] = await spacesPublicResources.projectTemplates([result.data]);
  if (!template) return capabilityFail(context, err.internal("Failed to project Space template"), "operationFailed");
  const timeZone = (await capabilityDateConfig(context)).timeZone;
  return ok({
    data: mapTemplate(template, timeZone, context),
    summary: boundedCapabilitySummary(summary(template)),
    refs: [{ type: "spaces.space" as const, id: template.spaceId }],
    links: templateLinks(template.spaceId),
  });
};

const templateInputTags = async (internalSpaceId: string, tagIds: string[] | undefined, context: SpaceCapability) => {
  if (!tagIds) return ok(undefined);
  const resolved = await spacesPublicResources.resolveSpacePublicIds("tags", internalSpaceId, tagIds);
  return resolved ? ok(resolved) : capabilityFail(context, err.badInput("Unknown Space tag"), "unknownSpaceTag");
};

const runTemplateCreate = async (input: z.infer<typeof TemplateCreateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "template.create", "space", context.target?.id ?? ""), async () => {
    const access = await requireSpace(context.target?.id ?? "", context, "write");
    if (!access.ok) return access;
    const data = input;
    const tagIds = await templateInputTags(access.data.internalId, data.tagIds, context);
    if (!tagIds.ok) return tagIds;
    return templateMutationResult(
      await spacesService.template.create({
        spaceId: access.data.internalId,
        data: { ...data, tagIds: tagIds.data },
        createdBy: context.user?.id ?? null,
      }),
      (template) => spacesMessages(context.locale).createdTemplate({ name: template.name, space: access.data.space.name }),
      context,
    );
  });

const runTemplateUpdate = async (input: z.infer<typeof TemplateUpdateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "template.update", "space_template", input.templateId), async () => {
    const resolved = await requireTemplate(input.templateId, context, "write");
    if (!resolved.ok) return resolved;
    const { templateId, ...data } = input;
    const tagIds = await templateInputTags(resolved.data.internalSpaceId, data.tagIds, context);
    if (!tagIds.ok) return tagIds;
    return templateMutationResult(
      await spacesService.template.update({ id: resolved.data.internal.id, data: { ...data, tagIds: tagIds.data } }),
      (template) => spacesMessages(context.locale).updatedTemplate({ name: template.name }),
      context,
    );
  });

const runTemplateDelete = async (input: z.infer<typeof TemplateDeleteInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "template.delete", "space_template", input.templateId), async () => {
    const resolved = await requireTemplate(input.templateId, context, "write");
    if (!resolved.ok) return resolved;
    const result = await spacesService.template.remove({ id: resolved.data.internal.id });
    if (!result.ok) return mutationError(result, context);
    return ok({
      data: { templateId: input.templateId, deleted: true as const },
      summary: boundedCapabilitySummary(spacesMessages(context.locale).deletedTemplate({ name: resolved.data.template.name })),
      refs: [spaceRef(resolved.data.space)],
      links: templateLinks(resolved.data.space.id),
    });
  });

const reviewTemplate = async (
  input: { templateId?: string; name?: string; dateRule?: TemplateDateRule; timeOfDay?: string | null },
  context: SpaceCapability,
  operation: "create" | "update" | "delete",
) => {
  const t = spacesMessages(context.locale);
  const target = input.templateId
    ? await requireTemplate(input.templateId, context, "write")
    : await requireSpace(context.target?.id ?? "", context, "write");
  if (!target.ok) return target;
  const space = target.data.space;
  const existing = "template" in target.data ? target.data.template : null;
  const name = input.name ?? existing?.name ?? "";
  const rule = input.dateRule && (existing ?? operation === "create") ? input.dateRule : undefined;
  return ok({
    message:
      operation === "create"
        ? t.reviewCreateTemplate({ name, space: space.name })
        : operation === "update"
          ? t.reviewUpdateTemplate({ name: existing?.name ?? name })
          : t.reviewDeleteTemplate({ name }),
    details: [
      { label: t.template, value: name },
      ...(existing && input.name && input.name !== existing.name ? [{ label: t.title, value: input.name }] : []),
      ...(rule
        ? [
            {
              label: t.templateDates,
              value: describeTemplateDateRule(
                {
                  kind: existing?.kind ?? "task",
                  allDay: existing?.allDay ?? false,
                  timeOfDay: input.timeOfDay ?? existing?.timeOfDay ?? null,
                  dateRule: rule,
                },
                context.locale,
              ),
            },
          ]
        : []),
    ],
    links: templateLinks(space.id),
    approvalScope: spaceApprovalScope(space.id),
  });
};

const runEventUpdate = async (input: z.infer<typeof EventUpdateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "event.update", "space_item", input.itemId), async () => {
    const resolved = await requireItem(input.itemId, context, "write");
    if (!resolved.ok) return resolved;
    if (!isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not an event"), "itemNotEvent");
    const { itemId, ...data } = input;
    const tagIds = await spacesPublicResources.resolveSpacePublicIds("tags", resolved.data.internalSpaceId, data.tagIds ?? []);
    if (!tagIds) return capabilityFail(context, err.badInput("Unknown Space tag"), "unknownSpaceTag");
    return itemMutationResult(
      await authorizedSpace.updateItem(resolved.data.proof, {
        id: resolved.data.internalId,
        access: context.authority,
        data: { ...data, ...(data.tagIds ? { tagIds } : {}) },
        actor: spaceActivityActor(context),
      }),
      (item) => itemUpdateSummary(resolved.data.item, item, input, context),
      context,
    );
  });

type NamedOccurrence = NonNullable<z.infer<typeof ItemDeleteInputSchema>["occurrence"]>;
/** The series an item delete with `occurrence` changes, named by itself or by a changed event of it. */
const seriesOfOccurrence = async (
  item: SpaceItem,
  internalId: string,
  occurrence: NamedOccurrence,
  context: SpaceCapability,
): Promise<Result<string>> => {
  if (item.recurrence) return ok(internalId);
  const own = item.recurrenceId && Date.parse(item.recurrenceId) === Date.parse(occurrence.recurrenceId);
  const seriesId = own && item.recurringEventId ? await spacesPublicResources.resolvePublicId("items", item.recurringEventId) : null;
  if (seriesId) return ok(seriesId);
  // It was part of a series when somebody read it.
  if (occurrence.expectedRecurrence) return mutationError(REPETITION_CHANGED, context);
  return capabilityFail(context, err.badInput("Item has no such series event"), "itemNotSeries");
};

const runItemDelete = async (input: z.infer<typeof ItemDeleteInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "item.delete", "space_item", input.itemId), async () => {
    const resolved = await requireItem(input.itemId, context, "write");
    if (!resolved.ok) return resolved;
    const { item, proof, internalId } = resolved.data;
    const t = spacesMessages(context.locale);
    const words = seriesDeleteMessages(context.locale);
    const change = { access: context.authority, actor: spaceActivityActor(context) };
    const deleted = (summary: string) =>
      ok({ data: { itemId: input.itemId, deleted: true as const }, summary: boundedCapabilitySummary(summary) });

    if (input.occurrence) {
      const series = await seriesOfOccurrence(item, internalId, input.occurrence, context);
      if (!series.ok) return series;
      // One event goes by its own title, which a changed one may have; read it before it is gone.
      const ownTitle =
        item.recurrence && input.occurrence.scope === "this"
          ? (await spacesService.item.getRecurringOverride({ recurringEventId: internalId, recurrenceId: input.occurrence.recurrenceId }))
              ?.title
          : undefined;
      const result = await authorizedSpace.removeRecurrence(proof, { id: series.data, data: input.occurrence, ...change });
      if (!result.ok) return mutationError(result, context);
      const message = !result.data.removed
        ? words.occurrenceAlreadyDeleted
        : result.data.seriesDeleted && item.recurrence
          ? words.deletedSeries
          : input.occurrence.scope === "this"
            ? words.deletedOccurrence
            : words.deletedFollowing;
      return deleted(message({ title: ownTitle ?? item.title }));
    }

    const result = await authorizedSpace.removeItem(proof, { id: internalId, ...change });
    if (!result.ok) return mutationError(result, context);
    return deleted(
      item.recurrence
        ? words.deletedSeries({ title: item.title })
        : item.recurringEventId
          ? words.deletedOccurrence({ title: item.title })
          : t.deletedItem({ kind: isEvent(item) ? t.event : t.task, title: item.title }),
    );
  });

/** What an item delete removes, in words; a series names all its events, or the date the request picks. */
const reviewItemDelete = async (
  item: SpaceItem,
  internalId: string,
  occurrence: z.infer<typeof ItemDeleteInputSchema>["occurrence"],
  context: SpaceCapability,
) => {
  const t = spacesMessages(context.locale);
  const series = seriesDeleteMessages(context.locale);
  const { title } = item;
  const scope = occurrence?.scope ?? (item.recurringEventId ? "this" : null);
  if (!scope)
    return item.recurrence ? series.reviewDeleteSeries({ title }) : t.reviewDeleteItem({ kind: isEvent(item) ? t.event : t.task, title });
  // The date a person sees: a changed event shows its own time, not the one it had in the series.
  const own =
    item.recurrence && occurrence
      ? await spacesService.item.getRecurringOverride({ recurringEventId: internalId, recurrenceId: occurrence.recurrenceId })
      : item;
  const startsAt = own?.startsAt ?? occurrence?.recurrenceId ?? item.startsAt!;
  const dateConfig = await capabilityDateConfig(context);
  const date = (own ?? item).allDay ? dates.formatDate(startsAt, dateConfig) : dates.formatDateTime(startsAt, dateConfig);
  return scope === "this"
    ? series.reviewDeleteOccurrence({ title: own?.title ?? title, date })
    : series.reviewDeleteFollowing({ title, date });
};

/** Comments are written by the user behind the call or by a standalone or agent account under its own name. */
const commentAuthor = (context: SpaceCapability): CommentAuthor | null => {
  if (context.user) return { kind: "user", id: context.user.id };
  return context.actor.kind === "service_account" && serviceAccountUsesOwnGrants(context.actor.serviceAccount.kind)
    ? { kind: "service_account", id: context.actor.serviceAccount.id }
    : null;
};

/** Reads personalize reactions for the account behind the call, also for accounts that cannot react. */
const reactionViewer = (context: SpaceCapability): ReactionViewer =>
  context.user
    ? { kind: "user", id: context.user.id }
    : context.actor.kind === "user"
      ? { kind: "user", id: context.actor.user.id }
      : { kind: "service_account", id: context.actor.serviceAccount.id };

const runCommentCreate = async (input: z.infer<typeof CommentCreateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "comment.create", "space_item", input.itemId), async () => {
    const author = commentAuthor(context);
    if (!author) return capabilityFail(context, err.forbidden("Comments require a user-backed actor"), "commentsNeedUser");
    const resolved = await requireItem(input.itemId, context, "write");
    if (!resolved.ok) return resolved;
    return commentMutationResult(
      await spacesService.comment.create({
        itemId: resolved.data.internalId,
        recurrenceId: input.recurrenceId,
        author,
        content: input.content,
      }),
      resolved.data.item,
      spacesMessages(context.locale).addedComment({ title: resolved.data.item.title }),
      context,
    );
  });

const runCommentUpdate = async (input: z.infer<typeof CommentUpdateInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "comment.update", "space_comment", input.commentId), async () => {
    if (!context.user) return capabilityFail(context, err.forbidden("Comments require a user-backed actor"), "commentsNeedUser");
    const resolved = await resolveComment(input.commentId, context, "write");
    if (!resolved.ok) return resolved;
    return commentMutationResult(
      await spacesService.comment.update({ id: resolved.data.internalId, content: input.content, userId: context.user.id }),
      resolved.data.item,
      spacesMessages(context.locale).updatedComment({ title: resolved.data.item.title }),
      context,
    );
  });

const runCommentDelete = async (input: z.infer<typeof CommentDeleteInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "comment.delete", "space_comment", input.commentId), async () => {
    if (!context.user) return capabilityFail(context, err.forbidden("Comments require a user-backed actor"), "commentsNeedUser");
    const resolved = await resolveComment(input.commentId, context, "write");
    if (!resolved.ok) return resolved;
    const result = await spacesService.comment.remove({ id: resolved.data.internalId, userId: context.user.id });
    return result.ok
      ? ok({
          data: { commentId: input.commentId, deleted: true as const },
          summary: boundedCapabilitySummary(spacesMessages(context.locale).deletedComment({ title: resolved.data.item.title })),
        })
      : mutationError(result, context);
  });

const runCalendarInvitationPreview = async (
  input: z.infer<typeof CalendarInvitationPreviewCapabilityInputSchema>,
  context: SpaceCapability,
) => {
  const result = await spacesService.calendarInvitations.previewCalendarInvitation(input);
  if (!result.ok || !result.data.existing) {
    return result.ok
      ? ok({
          data: result.data,
          summary: boundedCapabilitySummary(spacesMessages(context.locale).previewedInvitation({ title: result.data.invitation.title })),
        })
      : fail(localizeSpacesError(result.error, context.locale));
  }
  const access = await requireSpaceUuid(result.data.existing.spaceId, context, "read");
  const item = access.ok ? await requireItemUuid(result.data.existing.itemId, context, "read") : null;
  return access.ok && item?.ok
    ? ok({
        data: {
          ...result.data,
          existing: {
            ...result.data.existing,
            spaceId: access.data.space.id,
            itemId: item.data.item.id,
            href: buildSpaceItemHref(access.data.space.id, item.data.item.id),
          },
        },
        summary: boundedCapabilitySummary(
          spacesMessages(context.locale).previewedLinkedInvitation({
            invitation: result.data.invitation.title,
            event: item.data.item.title,
          }),
        ),
        refs: [itemRef(item.data.item, "event")],
        links: [{ rel: "open" as const, href: buildSpaceItemHref(access.data.space.id, item.data.item.id) }],
      })
    : ok({
        data: { ...result.data, existing: null, response: null },
        summary: boundedCapabilitySummary(spacesMessages(context.locale).previewedInvitation({ title: result.data.invitation.title })),
      });
};

const runCalendarInvitationResponsePrepare = async (
  input: z.infer<typeof CalendarInvitationResponsePrepareInputSchema>,
  context: SpaceCapability,
) => {
  const result = await spacesService.calendarInvitations.prepareCalendarResponse({ input, requestAccess: context });
  return result.ok
    ? ok({
        data: result.data,
        summary: boundedCapabilitySummary(
          spacesMessages(context.locale).preparedCalendarResponse({
            subject: result.data.subject,
            status: participationStatusLabel(spacesMessages(context.locale), input.participationStatus),
          }),
        ),
      })
    : fail(localizeSpacesError(result.error, context.locale));
};

const calendarDestinationContext = async (input: z.infer<typeof CalendarDestinationListInputSchema>, context: SpaceCapability) => {
  const cursor = decodeSpacesCapabilityCursor(input.cursor, context.locale);
  if (!cursor.ok) return cursor;
  const scope = scopedSpaceId(context, "write");
  if (!scope.ok) return scope;
  const page = await spacesService.space.list({
    subject: context.accessSubject,
    boundSpaceId: scope.data,
    requiredLevel: "write",
    pagination: { page: cursor.data, perPage: input.limit },
  });
  const spaces = await spacesPublicResources.projectSpaces(page.items);
  return ok({
    data: spaces.map((space) => ({
      id: space.id,
      ref: { type: "spaces.space" as const, id: space.id },
      name: space.name,
      color: space.color,
      links: [{ rel: "open" as const, href: `/app/spaces/${space.id}` }],
    })),
    refs: spaces.map(spaceRef),
    page: capabilityPage(page.hasNext ? encodeCursor(page.page + 1) : undefined),
  });
};

const runCalendarInvitationImport = async (
  input: z.infer<typeof CalendarInvitationImportCapabilityInputSchema>,
  context: SpaceCapability,
) =>
  audited(actionAudit(context, "calendar-invitation.import", "space", context.target?.id ?? ""), async () => {
    if (!context.user)
      return capabilityFail(context, err.forbidden("Importing an invitation requires a user-backed actor"), "invitationImportNeedsUser");
    const access = await requireSpace(context.target?.id ?? "", context, "write");
    if (!access.ok) return access;
    const result = await spacesService.calendarInvitations.importCalendarInvitation({
      input: { ...input, spaceId: access.data.internalId },
      user: context.user,
      requestAccess: context,
    });
    if (!result.ok) return fail(localizeSpacesError(result.error, context.locale));
    const item = await requireItemUuid(result.data.itemId, context, "read");
    if (!item.ok) return item;
    const data = {
      ...result.data,
      itemId: item.data.item.id,
      spaceId: item.data.item.spaceId,
      href: buildSpaceItemHref(item.data.item.spaceId, item.data.item.id),
    };
    return ok({
      data,
      summary: boundedCapabilitySummary(
        result.data.outcome === "created"
          ? spacesMessages(context.locale).importedInvitationCreated({ title: item.data.item.title, space: access.data.space.name })
          : result.data.outcome === "updated"
            ? spacesMessages(context.locale).importedInvitationUpdated({ title: item.data.item.title })
            : result.data.outcome === "cancelled"
              ? spacesMessages(context.locale).importedInvitationCancelled({ title: item.data.item.title })
              : spacesMessages(context.locale).importedInvitationUnchanged({ title: item.data.item.title }),
      ),
      refs: [itemRef(item.data.item, "event")],
      links: [{ rel: "open", href: data.href }],
    });
  });

const runCalendarInvitationResponseCommit = async (
  input: z.infer<typeof CalendarInvitationResponseCommitCapabilityInputSchema>,
  context: SpaceCapability,
) =>
  audited(actionAudit(context, "calendar-invitation.response.commit", "mail_draft", input.draftId), async () => {
    const source = await spacesService.calendarInvitations.getCalendarResponseCommitContext({
      input,
      requestAccess: context,
    });
    if (!source.ok) return source;
    const result = await spacesService.calendarInvitations.commitCalendarResponse({ input, requestAccess: context });
    return result.ok
      ? ok({
          data: result.data,
          summary: boundedCapabilitySummary(
            spacesMessages(context.locale).attachedCalendarResponse({
              status: participationResponseLabel(spacesMessages(context.locale), input.participationStatus),
              title: source.data.title,
            }),
          ),
          refs: [{ type: "mail.draft", id: input.draftId }],
          links: [{ rel: "open", href: cloudResourceHref({ type: "mail.draft", id: input.draftId }) }],
        })
      : fail(localizeSpacesError(result.error, context.locale));
  });

const runEventInvitationPrepare = async (input: z.infer<typeof EventInvitationPrepareInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "event.invitation.prepare", "space_item", input.itemId), async () => {
    if (!context.idempotencyKey)
      return capabilityFail(context, err.badInput("An idempotency key is required"), "genericIdempotencyKeyRequired");
    const resolved = await requireItem(input.itemId, context, "write");
    if (!resolved.ok) return resolved;
    if (!isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not an event"), "itemNotEvent");
    const result = await spacesService.calendarInvitations.prepareEventInvitationAttachment({
      ...input,
      spaceId: resolved.data.internalSpaceId,
      itemId: resolved.data.internalId,
      deliveryId: eventInvitationIdempotencyId(context, context.idempotencyKey),
      requestAccess: context,
    });
    return result.ok
      ? ok({
          data: { ...result.data, itemId: resolved.data.item.id },
          summary: boundedCapabilitySummary(spacesMessages(context.locale).preparedInvitation({ title: resolved.data.item.title })),
          refs: [itemRef(resolved.data.item, "event"), { type: "mail.draft", id: result.data.draftId }],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
        })
      : fail(localizeSpacesError(result.error, context.locale));
  });

const runEventInvitationCommit = async (input: z.infer<typeof EventInvitationCommitInputSchema>, context: SpaceCapability) =>
  audited(actionAudit(context, "event.invitation.commit", "calendar_invitation_delivery", input.deliveryId), async () => {
    const delivery = await spacesService.calendarInvitations.getEventInvitationCommitContext({
      deliveryId: input.deliveryId,
      requestAccess: context,
    });
    if (!delivery.ok) return delivery.error.status === 404 ? capabilityFail(context, err.notFound("Item"), "itemNotFound") : delivery;
    const item = await requireItemUuid(delivery.data.itemId, context, "write");
    if (!item.ok) return item;
    const result = await spacesService.calendarInvitations.commitEventInvitationAttachment({
      ...delivery.data,
      requestAccess: context,
    });
    if (!result.ok) return capabilityFail(context, result.error, result.error.status === 404 ? "itemNotFound" : undefined);
    const resolved = await requireItemUuid(result.data.itemId, context, "read");
    if (!resolved.ok) return resolved;
    return ok({
      data: { ...result.data, itemId: resolved.data.item.id },
      summary: boundedCapabilitySummary(spacesMessages(context.locale).attachedInvitation({ title: resolved.data.item.title })),
      refs: [itemRef(resolved.data.item, "event"), { type: "mail.draft", id: result.data.draftId }],
      links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
    });
  });

const readableSpace = async (input: ResourceReadableInput) => {
  const id = await spacesPublicResources.resolvePublicId("spaces", input.id);
  return id ? readableSpacePrincipals(id, input.principals) : [];
};
const readableItem = async (input: ResourceReadableInput) => {
  if (input.container?.type !== "spaces.space") return [];
  const [id, containerId] = await Promise.all([
    spacesPublicResources.resolvePublicId("items", input.id),
    spacesPublicResources.resolvePublicId("spaces", input.container.id),
  ]);
  if (!id || !containerId) return [];
  const [item] = await sql<{ space_id: string }[]>`SELECT space_id FROM spaces.items WHERE id = ${id}::uuid`;
  return item?.space_id === containerId ? readableSpacePrincipals(containerId, input.principals) : [];
};

export const runSpaceActivity = withSpaceContext(readSpaceActivity);
export const spacesCapabilities = defineCapabilities({
  events: spacesEvents,
  protocolVersion: 2,
  calendarSource: { calendars: "calendar.list", events: "calendar.events" },
  presentation: spacesCapabilityPresentation,
  commands: {
    "event.invite": {
      title: "Prepare event invitation",
      description: "Open sender and recipient selection for an event invitation, update or cancellation. Nothing is sent.",
      icon: "ti ti-calendar-share",
      input: SpaceInvitationInputSchema,
      path: "/app/spaces",
    },
    "task.compose": {
      title: "New task",
      description: "Create a task in Spaces.",
      icon: "ti ti-checkbox",
      keywords: ["todo", "aufgabe"],
      input: SpaceComposeInputSchema,
      path: "/app/spaces",
    },
    "event.compose": {
      title: "New event",
      description: "Create an event in Spaces.",
      icon: "ti ti-calendar-event",
      keywords: ["calendar", "termin"],
      input: SpaceComposeInputSchema,
      path: "/app/spaces",
    },
  },
  types: {
    space: {
      title: "Space",
      description: "A permission-scoped collaboration space.",
      icon: "ti ti-layout-kanban",
      reader: "space.read",
      access: { readable: readableSpace, managers: (input) => listSpaceManagers(input) },
      pages: ["/app/spaces/:id"],
    },
    item: {
      title: "Space item",
      description: "A task or event inside a space.",
      icon: "ti ti-checkbox",
      color: "emerald",
      reader: "item.read",
      container: "space",
      access: { readable: readableItem, managers: (input) => listSpaceManagers(input, true) },
      pages: ["/app/spaces/:space?item=:id"],
    },
    comment: {
      title: "Space comment",
      description: "A user-authored comment attached to a Space item.",
      icon: "ti ti-message",
      reader: "comment.read",
    },
  },
  discussions: { item: "item", containers: "space.containers", activity: "space.activity" },
  queries: {
    "space.containers": {
      title: "List discussion containers",
      description: "List containers the caller can read, with opaque pagination.",
      input: DiscussionContainersInputSchema,
      data: DiscussionContainersDataSchema,
      openWorld: false,
      run: withSpaceContext(async (input, context) => {
        let offset = 0;
        if (input.cursor) {
          try {
            offset = z
              .object({ v: z.literal(1), offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) })
              .parse(JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"))).offset;
          } catch {
            return fail(localizeSpacesError(err.badInput("Invalid cursor"), context.locale));
          }
        }
        const scope = scopedSpaceId(context, "read");
        if (!scope.ok) return scope;
        const page = await spacesService.space.listWithPermission({
          subject: context.accessSubject,
          boundSpaceId: scope.data,
          requiredLevel: "read",
          query: input.query,
          pagination: { perPage: input.limit, offset },
        });
        const containers = await spacesPublicResources.projectSpaces(page.items);
        const nextOffset = offset + containers.length;
        const next =
          nextOffset < page.total ? Buffer.from(JSON.stringify({ v: 1, offset: nextOffset }), "utf8").toString("base64url") : null;
        return ok({
          page: capabilityPage(next),
          data: {
            items: containers.map((container) => ({
              ref: { type: "spaces.space", id: container.id },
              title: container.name.slice(0, 500),
            })),
            next,
          },
        });
      }),
    },
    "space.activity": {
      title: "Read item activity",
      description:
        "Read a newest-first page of authorized item changes in one Space, optionally for one item. Sentences use the caller's locale. Comments and deleted items are omitted. Follow page.nextCursor with cursor; before and after are exclusive time bounds.",
      input: ActivityInputSchema,
      data: ActivityDataSchema,
      openWorld: false,
      run: runSpaceActivity,
    },
    "task.work.read": {
      title: "Read task work state",
      description:
        "Read the current claim, full progress note and last completion result, including verification and commit. Reopening preserves the result. Use item.read and the existing checklist, comment and dependency queries for other context.",
      input: ItemReadInputSchema,
      data: TaskWorkSchema,
      openWorld: false,
      run: withSpaceContext(async (input, context) => {
        const resolved = await requireItem(input.id, context, "read");
        if (!resolved.ok) return resolved;
        return ok({
          data: await taskWork.read(resolved.data.internalId),
          refs: [itemRef(resolved.data.item, "task")],
          links: [{ rel: "open", href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
        });
      }),
    },
    "space.search": {
      title: "Search spaces",
      description:
        "Find an accessible Space by name or description when its ID is unknown. Use returned spaces.space refs with space.read or their IDs with task.list, event.list, and item Actions.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [{ tag: "space", title: "Spaces", description: "Show spaces only.", aliases: ["spaces"] }],
        lookup: true,
      },
      run: withSpaceContext(async (input: UniversalSearchInput, context: SpaceCapability) => {
        if (!input.refs) return runSpaceSearch(input, context);
        const lookup = { ...input, query: "", tags: [], scope: undefined, limit: input.refs.length };
        const [spaces, items] = await Promise.all([
          input.refs.some((ref) => ref.type === "spaces.space") ? runSpaceSearch(lookup, context) : ok({ data: [] }),
          input.refs.some((ref) => ref.type === "spaces.item") ? runItemSearch(lookup, context) : ok({ data: [] }),
        ]);
        if (!spaces.ok) return spaces;
        if (!items.ok) return items;
        return ok({ data: [...spaces.data.data, ...items.data.data] });
      }),
    },
    "item.search": {
      title: "Search Space items",
      description:
        "Direct cross-Space entry for finding readable tasks and events by text or workflow facets. Use returned spaces.item refs with item.read; use task.list or event.list to browse one known Space.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        scopeTypes: ["space"],
        tags: [
          { tag: "task", title: "Tasks", description: "Show task items only.", aliases: ["tasks", "kanban"] },
          { tag: "todo", title: "Open tasks", description: "Show open tasks only." },
          { tag: "event", title: "Events", description: "Show items with a time range.", aliases: ["events", "calendar"] },
          { tag: "urgent", title: "Urgent", description: "Show urgent items only." },
        ],
      },
      run: withSpaceContext(runItemSearch),
    },
    "item.link-candidate.search": {
      title: "Search writable Space items",
      description:
        "Specialized cross-Space search for writable tasks or events before item.reference.add. Use item.search for normal reading; pass a returned spaces.item ref as the Action target.",
      input: ItemLinkCandidateSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      run: withSpaceContext((input, context) => runItemSearch({ ...input, tags: [] }, context, "write")),
    },
    today: {
      title: "Today",
      description: "Today's events and due to-dos from all your spaces.",
      input: SpacesTodayInputSchema,
      inputRefs: { space: "space" },
      data: SpacesTodayDataSchema,
      openWorld: false,
      widget: {
        sizes: ["medium", "large"],
        defaultSize: "large",
        suggest: true,
        settings: { space: { label: "Space" } },
      },
      run: withSpaceContext(runSpacesToday),
    },
    "task.focus": {
      title: "Find actionable tasks",
      description:
        "Compact paginated open-task work queue across readable Spaces. Filter assignment, deadline, priority, blockers or 30-day inactivity. Use item.read only for full content and task.checklist.list for checklist entries.",
      input: TaskFocusInputSchema,
      data: TaskFocusDataSchema,
      openWorld: false,
      run: withSpaceContext(async (input, context) => {
        const access = await workQueryContext(input, context);
        return access.ok ? ok(await runTaskFocus(input, access.data)) : access;
      }),
    },
    "calendar.list": {
      title: "List calendars",
      description: "List readable Space calendars; member calendars are suggested. Read only in this version.",
      input: CalendarListInputSchema,
      data: CalendarListDataSchema,
      openWorld: false,
      run: withSpaceContext(async (input, context) => {
        const access = await workQueryContext({ assignedTo: "all" }, context, true);
        if (!access.ok) return access;
        try {
          const data = await listSourceCalendars(input, access.data);
          return ok({ data, page: capabilityPage(data.next) });
        } catch (error) {
          if (error instanceof CalendarSourceError) return fail({ ...err.badInput("Invalid calendar cursor"), code: error.code });
          throw error;
        }
      }),
    },
    "calendar.events": {
      title: "Read calendar items",
      description:
        "Read open events and deadlines in readable Space calendars. Recurrences are expanded by Spaces; pages are chronological. Range is half-open and at most 31 elapsed days.",
      input: CalendarEventsInputSchema,
      data: CalendarEventsDataSchema,
      openWorld: false,
      run: withSpaceContext(async (input, context) => {
        const access = await workQueryContext({ assignedTo: "all" }, context, true);
        if (!access.ok) return access;
        try {
          const data = await readSourceEvents(input, access.data);
          return ok({ data, page: capabilityPage(data.next) });
        } catch (error) {
          if (error instanceof CalendarSourceError) return fail({ ...err.badInput("Calendar data could not be read"), code: error.code });
          if (error instanceof CalendarReadLimitError)
            return fail({ ...err.badInput("Calendar expansion exceeded its complete-read budget"), code: "CALENDAR_READ_LIMIT" });
          throw error;
        }
      }),
    },
    "event.agenda": {
      title: "Read calendar occurrences",
      description:
        "Read open event occurrences in an inclusive-from, exclusive-to interval of at most 31 days, expanded server-side in the application timezone. Follow page.nextCursor even on empty pages. Each page is chronological; collect all pages and sort startsAt for a complete agenda. Cursors require unchanged interval, Space and assignment filters. Task deadlines are not included.",
      input: EventAgendaInputSchema,
      data: EventAgendaDataSchema,
      openWorld: false,
      run: withSpaceContext(async (input, context) => {
        const access = await workQueryContext(input, context, true);
        if (!access.ok) return access;
        try {
          return ok(await runEventAgenda(input, access.data));
        } catch (error) {
          if (error instanceof AgendaCursorError) return fail(err.badInput(spacesMessages(context.locale).invalidCursor));
          if (error instanceof CalendarReadLimitError) return fail(err.badInput(spacesMessages(context.locale).calendarReadLimit));
          throw error;
        }
      }),
    },
    "space.browse": {
      title: "Browse Spaces",
      description:
        "Compact paginated Space selection with effective permissions. Use minimumPermission write before creating items; read a Space only when column or tag IDs are needed.",
      input: SpaceListInputSchema,
      data: SpaceBrowseDataSchema,
      openWorld: false,
      run: withSpaceContext(runSpaceBrowse),
    },
    "task.checklist.list": {
      title: "List task checklist",
      description:
        "Read paginated checklist entries of one task: entry ID, label, and completed state. Follow page.nextCursor until complete. Entries are simple checkmarks, not independent tasks.",
      input: TaskChecklistListInputSchema,
      data: TaskChecklistListDataSchema,
      openWorld: false,
      run: withSpaceContext(runChecklistList),
    },
    "space.list": {
      title: "List spaces",
      description:
        "Normal entry for Space-scoped work. List accessible Spaces with effective permission; use returned spaces.space refs or IDs with space.read, task.list, event.list, and item creation Actions.",
      input: SpaceListInputSchema,
      data: SpaceListDataSchema,
      openWorld: false,
      run: withSpaceContext(runSpaceList),
    },
    "space.read": {
      codeResourceTitle: async (tx: SQL, id: string) => {
        const [space] = await tx<{ name: string }[]>`SELECT name FROM spaces.spaces WHERE short_id=${id}`;
        return space?.name ?? null;
      },
      title: "Read space",
      description:
        "Read one spaces.space ref returned by space.list or space.search, including column and tag IDs required by filtered lists and item Actions.",
      input: SpaceReadInputSchema,
      data: SpaceDetailDataSchema,
      openWorld: false,
      run: withSpaceContext(runSpaceRead),
    },
    "template.list": {
      title: "List templates",
      description:
        "List the task and event templates of one Space with their date rule and the next proposed local dates in timeZone. Pass the person's IANA zone when known. Use a returned template ID and one of its proposals as date with task.create or event.create.",
      input: TemplateListInputSchema,
      data: TemplateListDataSchema,
      openWorld: false,
      run: withSpaceContext(runTemplateList),
    },
    "template.read": {
      title: "Read template",
      description:
        "Read every default of one template from template.list: title, description, checklist, tags, assignees, times, and the proposed local dates in timeZone.",
      input: TemplateReadInputSchema,
      data: TemplateDataSchema,
      openWorld: false,
      run: withSpaceContext(runTemplateRead),
    },
    "space.assignee.list": {
      title: "List assignable Space members",
      description:
        "List people and service accounts eligible for task or event assignment in one writable Space. Service accounts need their own direct access. Get spaceId from space.list or space.search and pass a returned ID to an item Action.",
      input: SpaceAssigneeListInputSchema,
      data: SpaceAssigneeListDataSchema,
      openWorld: false,
      run: withSpaceContext(runSpaceAssigneeList),
    },
    "task.list": {
      title: "List tasks",
      description:
        "Browse tasks in one known Space. Get spaceId, columnIds, and tagIds from space.read; use returned spaces.item refs with item.read, dependency queries, comments, or task Actions.",
      input: TaskListInputSchema,
      data: TaskListDataSchema,
      openWorld: false,
      run: withSpaceContext((input, context) => runItemList(input, context, "task")),
    },
    "event.list": {
      title: "List events",
      description:
        "Browse calendar events in one known Space. Get spaceId, columnIds, and tagIds from space.read; use returned spaces.item refs with item.read, comments, or event Actions.",
      input: EventListInputSchema,
      data: EventListDataSchema,
      openWorld: false,
      run: withSpaceContext((input, context) => runItemList(input, context, "event")),
    },
    "item.read": {
      title: "Read Space item",
      description:
        "Read one spaces.item ref returned by item.search, task.list, event.list, or a reference query. The kind field distinguishes tasks from events for subsequent Actions.",
      input: ItemReadInputSchema,
      data: ItemReadDataSchema,
      openWorld: false,
      run: withSpaceContext(runItemRead),
    },
    "item.reference.find": {
      title: "Find items linked to a resource",
      description:
        "Find readable Space items linked to one known Cloud resource ref. Use returned spaces.item refs with item.read; use item.search for title or workflow discovery instead.",
      input: ItemResourceReferenceFindInputSchema,
      data: ItemResourceReferenceFindDataSchema,
      openWorld: false,
      run: withSpaceContext(runItemReferenceFind),
    },
    "item.reference.list": {
      title: "List item resource links",
      description:
        "List Cloud resource refs attached to one known spaces.item ref. Returned refs can be passed directly to their owning app readers; use item.reference.find for the reverse lookup.",
      input: ItemResourceReferenceListInputSchema,
      data: ItemResourceReferenceListDataSchema,
      openWorld: false,
      run: withSpaceContext(runItemReferenceList),
    },
    "task.blocker.list": {
      title: "List task blockers",
      description:
        "List tasks that block one known task. Get itemId from task.list, item.search, or item.read; returned spaces.item refs can be opened with item.read.",
      input: TaskDependencyListInputSchema,
      data: TaskDependencyListDataSchema,
      openWorld: false,
      run: withSpaceContext(runTaskDependencyList),
    },
    "task.blocks.list": {
      title: "List tasks blocked by a task",
      description:
        "List tasks currently blocked by one known task, at most 100 per page. Follow page.nextCursor for all dependents. Get itemId from task.list, item.search, or item.read; use task.blocker.list for the opposite direction.",
      input: TaskDependentListInputSchema,
      data: TaskDependentListDataSchema,
      openWorld: false,
      run: withSpaceContext(runTaskDependentList),
    },
    "comment.list": {
      title: "List comments",
      description:
        "List comments on one known item or recurring occurrence after checking Space access. Get itemId from a spaces.item ref; use returned spaces.comment refs with comment.read.",
      input: CommentListInputSchema,
      data: CommentListDataSchema,
      openWorld: false,
      run: withSpaceContext(runCommentList),
    },
    "comment.read": {
      title: "Read comment",
      description: "Read one spaces.comment ref returned by comment.list after checking its parent item and Space.",
      input: CommentReadInputSchema,
      data: CommentDataSchema,
      openWorld: false,
      run: withSpaceContext(runCommentRead),
    },
    "calendar-invitation.preview": {
      title: "Preview calendar invitation",
      description:
        "Start a Mail-to-Spaces invitation flow by parsing bounded iCalendar content with its Mail mailboxId and messageId. Shows a visible linked event; otherwise use calendar-destination.list before calendar-invitation.import.",
      input: CalendarInvitationPreviewCapabilityInputSchema,
      data: CalendarInvitationPreviewCapabilityDataSchema,
      openWorld: false,
      run: withSpaceContext(runCalendarInvitationPreview),
    },
    "calendar-destination.list": {
      title: "List calendar destinations",
      description:
        "List writable destination Spaces after calendar-invitation.preview finds no linked event. Pass a returned ID as the space target to calendar-invitation.import.",
      input: CalendarDestinationListInputSchema,
      data: CalendarDestinationListDataSchema,
      openWorld: false,
      run: withSpaceContext(calendarDestinationContext),
    },
    "calendar-invitation.response.prepare": {
      title: "Prepare calendar response",
      description:
        "Prepare a standards-based response after calendar-invitation.preview finds an imported writable Space event. Create the returned payload with mail.draft.create, then call calendar-invitation.response.commit; Mail IDs are correlation values, not Space authorization.",
      input: CalendarInvitationResponsePrepareInputSchema,
      data: CalendarInvitationResponsePrepareDataSchema,
      openWorld: false,
      run: withSpaceContext(runCalendarInvitationResponsePrepare),
    },
  },
  actions: {
    "task.claim": {
      target: "space",
      title: "Claim task work",
      description:
        "Claim an open unblocked task for one worker. Claiming as a person or a service account other than a personal automation key also assigns you to the task. Generate a UUID claimId and reuse it only for retries; competing claims return a conflict. Claims coordinate work and do not lock it: any writer can take one over, and progress, release or completion with the ended claimId then returns 409 'Task claim is no longer active'.",
      input: ClaimTaskSchema.extend({ itemId: ItemReadInputSchema.shape.id }),
      data: TaskWorkSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext((input, context) => reviewTaskWork("claim", input, context)),
      run: withSpaceContext(async (input, context) =>
        audited(actionAudit(context, "task.claim", "space_item", input.itemId), async () => {
          const resolved = await requireItem(input.itemId, context, "write");
          if (!resolved.ok) return resolved;
          const result = await taskWork.change({
            itemId: resolved.data.internalId,
            spaceId: resolved.data.internalSpaceId,
            actor: spaceActivityActor(context),
            authority: context.authority,
            operation: "claim",
            ...{ claimId: input.claimId },
          });
          return result.ok
            ? ok({
                data: result.data,
                refs: [itemRef(resolved.data.item, "task")],
                links: [{ rel: "open", href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
              })
            : mutationError(result, context);
        }),
      ),
    },
    "task.release": {
      target: "space",
      title: "Release task work",
      description:
        "Release your current claim using its exact claimId; you stay assigned. With force, release another worker's exact claim and remove them from the assignees; any writer may, and task activity records who took it over. Progress and completion results remain available.",
      input: ReleaseTaskSchema.extend({ itemId: ItemReadInputSchema.shape.id }),
      data: TaskWorkSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext((input, context) => reviewTaskWork("release", input, context)),
      run: withSpaceContext(async (input, context) =>
        audited(actionAudit(context, "task.release", "space_item", input.itemId), async () => {
          const resolved = await requireItem(input.itemId, context, "write");
          if (!resolved.ok) return resolved;
          const result = await taskWork.change({
            itemId: resolved.data.internalId,
            spaceId: resolved.data.internalSpaceId,
            actor: spaceActivityActor(context),
            authority: context.authority,
            operation: "release",
            ...{ claimId: input.claimId, force: input.force },
          });
          return result.ok
            ? ok({
                data: result.data,
                refs: [itemRef(resolved.data.item, "task")],
                links: [{ rel: "open", href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
              })
            : mutationError(result, context);
        }),
      ),
    },
    "task.progress": {
      target: "space",
      title: "Progress task work",
      description:
        "Save a full progress and handoff note under the actual user or service account identity. Supply the current claimId when claimed; the previous note remains in task activity.",
      input: TaskProgressInputSchema,
      data: TaskWorkSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext((input, context) => reviewTaskWork("progress", input, context)),
      run: withSpaceContext(async (input, context) =>
        audited(actionAudit(context, "task.progress", "space_item", input.itemId), async () => {
          const resolved = await requireItem(input.itemId, context, "write");
          if (!resolved.ok) return resolved;
          const result = await taskWork.change({
            itemId: resolved.data.internalId,
            spaceId: resolved.data.internalSpaceId,
            actor: spaceActivityActor(context),
            authority: context.authority,
            operation: "progress",
            ...{ claimId: input.claimId, content: input.content },
          });
          return result.ok
            ? ok({
                data: result.data,
                refs: [itemRef(resolved.data.item, "task")],
                links: [{ rel: "open", href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
              })
            : mutationError(result, context);
        }),
      ),
    },
    "task.checklist.create": {
      target: "space",
      title: "Add task checklist entry",
      description: "Append one simple checklist label to a writable task.",
      input: TaskChecklistCreateInputSchema,
      data: TaskChecklistDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(reviewChecklist),
      run: withSpaceContext(runChecklistCreate),
    },
    "task.checklist.update": {
      target: "space",
      title: "Update task checklist entry",
      description: "Change only the supplied label or completed state of an entry returned by task.checklist.list.",
      input: TaskChecklistUpdateInputSchema,
      data: TaskChecklistDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(reviewChecklist),
      run: withSpaceContext(runChecklistUpdate),
    },
    "task.checklist.delete": {
      target: "space",
      title: "Delete task checklist entry",
      description: "Remove one checklist entry from a writable task; the task itself is preserved.",
      input: TaskChecklistDeleteInputSchema,
      data: TaskChecklistDeleteDataSchema,
      destructive: true,
      openWorld: false,
      idempotency: "required",
      review: withSpaceContext(reviewChecklist),
      run: withSpaceContext(runChecklistDelete),
    },
    "item.reference.add": {
      target: "space",
      title: "Link a Cloud resource",
      description: "Link one stable Cloud resource reference to a writable Space item.",
      input: ItemResourceReferenceAddInputSchema,
      data: ItemResourceReferenceDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      policy: { silent: "shared" },
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        return ok(
          spacesActionReview("item.reference.add", context.locale, {
            title: resolved.data.item.title,
            message: t.reviewLinkResource({ resource: input.reference.label, item: resolved.data.item.title }),
            details: [
              { label: t.item, value: resolved.data.item.title },
              { label: t.resource, value: input.reference.label },
              { label: t.reference, value: `${input.reference.ref.type}:${input.reference.ref.id}` },
            ],
            links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
            scope: spaceApprovalScope(resolved.data.item.spaceId),
          }),
        );
      }),
      run: withSpaceContext(runItemReferenceAdd),
    },
    "item.reference.remove": {
      target: "space",
      title: "Unlink a Cloud resource",
      description: "Remove one Cloud resource reference from a writable Space item, including dangling references.",
      input: ItemResourceReferenceRemoveInputSchema,
      data: ItemResourceReferenceRemoveDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        return ok({
          message: t.reviewUnlinkResource({ item: resolved.data.item.title }),
          details: [
            { label: t.item, value: resolved.data.item.title },
            { label: t.reference, value: `${input.ref.type}:${input.ref.id}` },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
          approvalScope: spaceApprovalScope(resolved.data.item.spaceId),
        });
      }),
      run: withSpaceContext(runItemReferenceRemove),
    },
    "item.tags.set": {
      target: "space",
      title: "Set item tags",
      description: "Replace the tags on one writable task or event without changing its other fields.",
      input: ItemTagsSetInputSchema,
      data: ItemDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      policy: { silent: "shared" },
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        const details = await relationReviewDetails({ tagIds: input.tagIds }, resolved.data.internalSpaceId, context);
        return ok(
          spacesActionReview("item.tags.set", context.locale, {
            title: resolved.data.item.title,
            message: t.reviewReplaceTags({ item: resolved.data.item.title }),
            details: [{ label: t.item, value: resolved.data.item.title }, ...details],
            links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
            scope: spaceApprovalScope(resolved.data.item.spaceId),
          }),
        );
      }),
      run: withSpaceContext(runItemTagsSet),
    },
    "task.blocker.add": {
      target: "space",
      title: "Add task blocker",
      description: "Mark one task in the same Space as a blocker of another task.",
      input: TaskDependencyInputSchema,
      data: TaskDependencyDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const [resolved, blocker] = await Promise.all([
          requireItem(input.itemId, context, "write"),
          requireItem(input.blockerItemId, context, "read"),
        ]);
        if (!resolved.ok) return resolved;
        if (!blocker.ok) return blocker;
        if (isEvent(resolved.data.item) || isEvent(blocker.data.item))
          return capabilityFail(context, err.badInput("Task dependencies can only connect tasks"), "taskDependenciesOnly");
        if (resolved.data.item.spaceId !== blocker.data.item.spaceId)
          return capabilityFail(context, err.badInput("Task dependencies must stay in one Space"), "taskDependenciesSameSpace");
        return ok({
          message: t.reviewAddBlocker({ task: resolved.data.item.title, blocker: blocker.data.item.title }),
          details: [
            { label: t.task, value: resolved.data.item.title },
            { label: t.blockedBy, value: blocker.data.item.title },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
          approvalScope: spaceApprovalScope(resolved.data.item.spaceId),
        });
      }),
      run: withSpaceContext(runTaskDependencyAdd),
    },
    "task.blocker.remove": {
      target: "space",
      title: "Remove task blocker",
      description: "Remove one blocker relationship between two tasks.",
      input: TaskDependencyInputSchema,
      data: TaskDependencyRemoveDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const [resolved, blocker] = await Promise.all([
          requireItem(input.itemId, context, "write"),
          requireItem(input.blockerItemId, context, "read"),
        ]);
        if (!resolved.ok) return resolved;
        if (!blocker.ok) return blocker;
        if (isEvent(resolved.data.item) || isEvent(blocker.data.item))
          return capabilityFail(context, err.badInput("Task dependencies can only connect tasks"), "taskDependenciesOnly");
        if (resolved.data.item.spaceId !== blocker.data.item.spaceId)
          return capabilityFail(context, err.badInput("Task dependencies must stay in one Space"), "taskDependenciesSameSpace");
        return ok({
          message: t.reviewRemoveBlocker({ task: resolved.data.item.title, blocker: blocker.data.item.title }),
          details: [
            { label: t.task, value: resolved.data.item.title },
            { label: t.blockedBy, value: blocker.data.item.title },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
          approvalScope: spaceApprovalScope(resolved.data.item.spaceId),
        });
      }),
      run: withSpaceContext(runTaskDependencyRemove),
    },
    "template.create": {
      target: "space",
      title: "Create template",
      description:
        "Create a template for new tasks or events in a Space the actor can write to. Names are unique per Space and kind. A weekdays rule proposes the next matching days, an offset rule today plus days.",
      input: TemplateCreateInputSchema,
      data: TemplateDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext((input, context) => reviewTemplate(input, context, "create")),
      run: withSpaceContext(runTemplateCreate),
    },
    "template.update": {
      target: "space",
      title: "Update template",
      description:
        "Change selected fields of a template returned by template.list; tag and assignee lists are replaced. Items created earlier stay unchanged. Requires Space write access.",
      input: TemplateUpdateInputSchema,
      data: TemplateDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext((input, context) => reviewTemplate(input, context, "update")),
      run: withSpaceContext(runTemplateUpdate),
    },
    "template.delete": {
      target: "space",
      title: "Delete template",
      description: "Delete one template. Items created from it stay. Requires Space write access.",
      input: TemplateDeleteInputSchema,
      data: TemplateDeleteDataSchema,
      destructive: true,
      openWorld: false,
      idempotency: "required",
      review: withSpaceContext((input, context) => reviewTemplate(input, context, "delete")),
      run: withSpaceContext(runTemplateDelete),
    },
    "task.create": {
      target: "space",
      title: "Create task",
      description:
        "Create one task in an explicitly selected writable Space. Without columnId it goes to the Space's first open column, the first one in board order that is not marked done; name a column only when the user asks for one. With templateId the template fills every field left out, including its checklist, and date picks the due day from template.list proposals.",
      input: TaskCreateInputSchema,
      data: TaskDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      policy: { silent: "shared", chat: "automatic" },
      review: withSpaceContext((input, context) => reviewItemCreate("task", input, context)),
      run: withSpaceContext(runTaskCreate),
    },
    "task.update": {
      target: "space",
      title: "Update task",
      description:
        "Update selected fields of an existing task without converting its item kind. Prefer addAssigneeIds/removeAssigneeIds for individual assignments. With title, carry the exact expectedTitle from item.read; TITLE_CONFLICT requires reading and reviewing again.",
      input: TaskUpdateInputSchema,
      data: TaskDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      policy: { silent: "shared" },
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        if (isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not a task"), "itemNotTask");
        if (input.expectedTitle !== undefined && resolved.data.item.title !== input.expectedTitle)
          return mutationError(
            { ok: false, status: 409, code: "TITLE_CONFLICT", error: "Title changed; reload and review the current title" },
            context,
          );
        const relations = await relationReviewDetails(input, resolved.data.internalSpaceId, context);
        return ok(
          spacesActionReview("task.update", context.locale, {
            title: resolved.data.item.title,
            message: t.reviewUpdateTask({ title: resolved.data.item.title }),
            details: [
              { label: t.task, value: resolved.data.item.title },
              ...(input.title !== undefined ? [{ label: t.title, value: input.title }] : []),
              ...(input.description !== undefined
                ? [
                    input.description === null
                      ? { label: t.description, value: t.clearDescription }
                      : { label: t.description, value: input.description, display: "block" as const },
                  ]
                : []),
              ...(input.deadline !== undefined
                ? [
                    input.deadline === null
                      ? { label: t.deadline, value: t.clearDeadline }
                      : {
                          label: t.deadline,
                          value: input.deadline,
                          format: isDateOnlyDeadline(input.deadline) ? ("date" as const) : ("date-time" as const),
                        },
                  ]
                : []),
              ...(input.estimatedDurationMinutes !== undefined
                ? [
                    {
                      label: t.estimatedDuration,
                      value:
                        input.estimatedDurationMinutes === null ? t.clearEstimate : t.minutes({ count: input.estimatedDurationMinutes }),
                    },
                  ]
                : []),
              ...(input.priority !== undefined ? [{ label: t.priority, value: input.priority ?? t.noPriority }] : []),
              ...relations,
            ],
            links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
            scope: spaceApprovalScope(resolved.data.item.spaceId),
            ...(input.assigneeIds !== undefined || input.addAssigneeIds !== undefined || input.removeAssigneeIds !== undefined
              ? { ask: "involves_people" as const }
              : {}),
          }),
        );
      }),
      run: withSpaceContext(runTaskUpdate),
    },
    "task.set-completed": {
      target: "space",
      title: "Set task completion",
      description: "Complete an unblocked task or reopen one task using the Space workflow columns.",
      input: TaskSetCompletedInputSchema,
      data: TaskDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        if (isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not a task"), "itemNotTask");
        if (input.completed && resolved.data.item.activeBlockerCount > 0) {
          return capabilityFail(context, err.conflict("Complete all blocking tasks first"), "completeBlockersFirst");
        }
        return ok({
          message: input.completed
            ? t.reviewCompleteTask({ title: resolved.data.item.title })
            : t.reviewReopenTask({ title: resolved.data.item.title }),
          details: [
            { label: t.task, value: resolved.data.item.title },
            ...(input.result !== undefined ? [{ label: t.workResult, value: input.result, display: "block" as const }] : []),
            ...(input.commit ? [{ label: "Commit", value: input.commit }] : []),
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
          approvalScope: spaceApprovalScope(resolved.data.item.spaceId),
        });
      }),
      run: withSpaceContext(runTaskSetCompleted),
    },
    "event.create": {
      target: "space",
      title: "Create calendar event",
      description:
        "Create one calendar event in a writable Space, with an explicit valid time range or with templateId and a date from template.list proposals; the template fills every field left out.",
      input: EventCreateInputSchema,
      data: EventDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      policy: { silent: "shared", chat: "automatic" },
      review: withSpaceContext((input, context) => reviewItemCreate("event", input, context)),
      run: withSpaceContext(runEventCreate),
    },
    "event.update": {
      target: "space",
      title: "Update event",
      description:
        "Update selected event fields without converting its item kind. With recurrence, or a new time of a recurring event, carry expectedRecurrence as item.read returned it; RECURRENCE_CONFLICT requires reading and reviewing again.",
      input: EventUpdateInputSchema,
      data: EventDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        if (!isEvent(resolved.data.item)) return capabilityFail(context, err.badInput("Item is not an event"), "itemNotEvent");
        const [relations, dateConfig] = await Promise.all([
          relationReviewDetails(input, resolved.data.internalSpaceId, context),
          input.recurrence !== undefined || input.expectedRecurrence !== undefined
            ? capabilityDateConfig(context)
            : Promise.resolve(undefined),
        ]);
        if (input.expectedRecurrence !== undefined && !sameRecurrence(input.expectedRecurrence, resolved.data.item.recurrence, dateConfig))
          return mutationError(REPETITION_CHANGED, context);
        const allDay = input.allDay ?? resolved.data.item.allDay;
        const recurrence =
          input.recurrence === undefined
            ? undefined
            : input.recurrence === null
              ? t.doesNotRepeat
              : `${
                  summarizeRecurrence(input.recurrence, {
                    startsAt: input.startsAt ?? resolved.data.item.startsAt,
                    allDay,
                    dateConfig,
                  }) ?? t.customRecurrence
                }${input.recurrence.exdate.length > 0 ? ` · ${t.excludedDates({ count: input.recurrence.exdate.length })}` : ""}`;
        return ok({
          message: t.reviewUpdateEvent({ title: resolved.data.item.title }),
          details: [
            { label: t.event, value: resolved.data.item.title },
            ...(input.title !== undefined ? [{ label: t.title, value: input.title }] : []),
            ...(input.description !== undefined
              ? [
                  input.description === null
                    ? { label: t.description, value: t.clearDescription }
                    : { label: t.description, value: input.description, display: "block" as const },
                ]
              : []),
            ...(input.location !== undefined ? [{ label: t.location, value: input.location || t.clearLocation }] : []),
            ...(input.url !== undefined ? [{ label: t.link, value: input.url || t.clearLink }] : []),
            ...(input.startsAt !== undefined
              ? [
                  {
                    label: t.starts,
                    value: input.startsAt,
                    format: allDay ? ("date" as const) : ("date-time" as const),
                  },
                ]
              : []),
            ...(input.endsAt !== undefined
              ? [
                  {
                    label: t.ends,
                    value: input.endsAt,
                    format: allDay ? ("date" as const) : ("date-time" as const),
                  },
                ]
              : []),
            ...(input.allDay !== undefined ? [{ label: t.allDay, value: input.allDay ? t.yes : t.no }] : []),
            ...(recurrence !== undefined ? [{ label: t.recurrence, value: recurrence }] : []),
            ...relations,
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
          approvalScope: spaceApprovalScope(resolved.data.item.spaceId),
        });
      }),
      run: withSpaceContext(runEventUpdate),
    },
    "event.invitation.prepare": {
      target: "space",
      code: false,
      title: "Prepare event invitation",
      description:
        "Prepare an idempotent iCalendar invitation for a writable Space event. Mail identifiers are opaque correlation values and grant no Space access.",
      input: EventInvitationPrepareInputSchema,
      data: EventInvitationPrepareDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      run: withSpaceContext(runEventInvitationPrepare),
    },
    "event.invitation.commit": {
      target: "space",
      code: false,
      title: "Commit event invitation",
      description: "Record that a prepared event invitation was attached to its correlated Mail draft after rechecking Space event access.",
      input: EventInvitationCommitInputSchema,
      data: EventInvitationCommitDataSchema,
      // Reversible: the commit only marks the prepared invitation as drafted; nothing leaves Cloud.
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const delivery = await spacesService.calendarInvitations.getEventInvitationCommitContext({
          deliveryId: input.deliveryId,
          requestAccess: context,
        });
        if (!delivery.ok) return delivery.error.status === 404 ? capabilityFail(context, err.notFound("Item"), "itemNotFound") : delivery;
        const item = await requireItemUuid(delivery.data.itemId, context, "write");
        if (!item.ok) return item;
        return ok({
          message: t.reviewAttachInvitation({ title: delivery.data.title }),
          details: [
            { label: t.event, value: delivery.data.title },
            { label: t.draft, value: delivery.data.draftId },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(item.data.item.spaceId, item.data.item.id) }],
          approvalScope: spaceApprovalScope(item.data.item.spaceId),
        });
      }),
      run: withSpaceContext(runEventInvitationCommit),
    },
    "item.delete": {
      target: "space",
      title: "Delete Space item",
      description:
        "Permanently delete one task or event from a writable Space. The itemId of a repeating series without occurrence deletes every event of it. To delete one date or the rest of a series, pass occurrence with the event's recurrenceId from spaces.event.agenda, and that entry's recurrence as expectedRecurrence; RECURRENCE_CONFLICT requires reading the events again. A request about one meeting on one day is scope this. A single event changed on its own deletes only itself.",
      input: ItemDeleteInputSchema,
      data: ItemDeleteDataSchema,
      destructive: true,
      openWorld: false,
      idempotency: "required",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        const { item, internalId } = resolved.data;
        if (input.occurrence) {
          const { expectedRecurrence } = input.occurrence;
          const series = await seriesOfOccurrence(item, internalId, input.occurrence, context);
          if (!series.ok) return series;
          if (expectedRecurrence) {
            const now = series.data === internalId ? item : await spacesService.item.get({ id: series.data });
            if (!now || !sameSeries(expectedRecurrence, now.recurrence, await capabilityDateConfig(context)))
              return mutationError(REPETITION_CHANGED, context);
          }
        }
        return ok({
          message: await reviewItemDelete(item, internalId, input.occurrence, context),
          details: [{ label: isEvent(resolved.data.item) ? t.event : t.task, value: resolved.data.item.title }],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
        });
      }),
      run: withSpaceContext(runItemDelete),
    },
    "reaction.add": {
      target: "space",
      title: "Add reaction",
      description: "Add your own emoji reaction on an item in a writable Space. No notifications or activity.",
      input: ReactionInputSchema,
      data: ReactionDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        if (!commentAuthor(context))
          return capabilityFail(context, err.forbidden("Reactions require a person or a standalone service account"), "reactionsNeedUser");
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        return ok({
          message: t.reviewAddReaction({ title: resolved.data.item.title }),
          details: [
            { label: t.item, value: resolved.data.item.title },
            { label: t.emoji, value: input.emoji },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
          approvalScope: itemApprovalScope(input.itemId),
        });
      }),
      run: withSpaceContext(async (input, context) =>
        audited(actionAudit(context, "reaction.add", "space_item", input.itemId), async () => {
          const actor = commentAuthor(context);
          if (!actor)
            return capabilityFail(
              context,
              err.forbidden("Reactions require a person or a standalone service account"),
              "reactionsNeedUser",
            );
          const resolved = await requireItem(input.itemId, context, "write");
          if (!resolved.ok) return resolved;
          const result = await spacesService.item.reactions.add({
            itemId: resolved.data.internalId,
            spaceId: resolved.data.internalSpaceId,
            emoji: input.emoji,
            actor,
          });
          if (!result.ok) return fail(localizeSpacesError(result.error, context.locale));
          return ok({
            data: { reactions: boundReactionNames(result.data.reactions) },
            summary: spacesMessages(context.locale).addedReaction({ title: resolved.data.item.title }),
          });
        }),
      ),
    },
    "reaction.remove": {
      target: "space",
      title: "Remove reaction",
      description: "Remove your own emoji reaction on an item in a writable Space. No notifications or activity.",
      input: ReactionInputSchema,
      data: ReactionDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        if (!commentAuthor(context))
          return capabilityFail(context, err.forbidden("Reactions require a person or a standalone service account"), "reactionsNeedUser");
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        return ok({
          message: t.reviewRemoveReaction({ title: resolved.data.item.title }),
          details: [
            { label: t.item, value: resolved.data.item.title },
            { label: t.emoji, value: input.emoji },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
          approvalScope: itemApprovalScope(input.itemId),
        });
      }),
      run: withSpaceContext(async (input, context) =>
        audited(actionAudit(context, "reaction.remove", "space_item", input.itemId), async () => {
          const actor = commentAuthor(context);
          if (!actor)
            return capabilityFail(
              context,
              err.forbidden("Reactions require a person or a standalone service account"),
              "reactionsNeedUser",
            );
          const resolved = await requireItem(input.itemId, context, "write");
          if (!resolved.ok) return resolved;
          const result = await spacesService.item.reactions.remove({
            itemId: resolved.data.internalId,
            spaceId: resolved.data.internalSpaceId,
            emoji: input.emoji,
            actor,
          });
          if (!result.ok) return fail(localizeSpacesError(result.error, context.locale));
          return ok({
            data: { reactions: boundReactionNames(result.data.reactions) },
            summary: spacesMessages(context.locale).removedReaction({ title: resolved.data.item.title }),
          });
        }),
      ),
    },
    "comment.create": {
      target: "space",
      title: "Create comment",
      description: "Add a comment to an item or recurring occurrence in a writable Space.",
      input: CommentCreateInputSchema,
      data: CommentDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      policy: { silent: "shared" },
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        if (!commentAuthor(context))
          return capabilityFail(context, err.forbidden("Comments require a user-backed actor"), "commentsNeedUser");
        const resolved = await requireItem(input.itemId, context, "write");
        if (!resolved.ok) return resolved;
        return ok(
          spacesActionReview("comment.create", context.locale, {
            title: resolved.data.item.title,
            message: t.reviewPostComment({ title: resolved.data.item.title }),
            details: [
              { label: t.item, value: resolved.data.item.title },
              { label: t.comment, value: input.content, display: "block" },
            ],
            links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, input.itemId) }],
            scope: itemApprovalScope(input.itemId),
          }),
        );
      }),
      run: withSpaceContext(runCommentCreate),
    },
    "comment.update": {
      target: "space",
      title: "Update comment",
      description: "Update the current user's own comment within 10 minutes in a writable Space.",
      input: CommentUpdateInputSchema,
      data: CommentDataSchema,
      // Spaces keeps no comment history, so an edit overwrites the original without an undo path.
      destructive: true,
      openWorld: false,
      idempotency: "required",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        if (!context.user) return capabilityFail(context, err.forbidden("Comments require a user-backed actor"), "commentsNeedUser");
        const resolved = await resolveComment(input.commentId, context, "write");
        if (!resolved.ok) return resolved;
        if (resolved.data.comment.userId !== context.user.id)
          return capabilityFail(context, err.forbidden("Only the comment author may edit it"), "commentAuthorEditOnly");
        return ok({
          message: t.reviewUpdateComment({ title: resolved.data.item.title }),
          details: [
            { label: t.item, value: resolved.data.item.title },
            { label: t.currentComment, value: resolved.data.comment.content, display: "block" },
            { label: t.replacementComment, value: input.content, display: "block" },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
        });
      }),
      run: withSpaceContext(runCommentUpdate),
    },
    "comment.delete": {
      target: "space",
      title: "Delete comment",
      description: "Delete the current user's own comment within the existing ten-minute window.",
      input: CommentDeleteInputSchema,
      data: CommentDeleteDataSchema,
      destructive: true,
      openWorld: false,
      idempotency: "required",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        if (!context.user) return capabilityFail(context, err.forbidden("Comments require a user-backed actor"), "commentsNeedUser");
        const resolved = await resolveComment(input.commentId, context, "write");
        if (!resolved.ok) return resolved;
        if (resolved.data.comment.userId !== context.user.id)
          return capabilityFail(context, err.forbidden("Only the comment author may delete it"), "commentAuthorDeleteOnly");
        return ok({
          message: t.reviewDeleteComment({ title: resolved.data.item.title }),
          details: [
            { label: t.item, value: resolved.data.item.title },
            { label: t.comment, value: resolved.data.comment.content, display: "block" },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(resolved.data.item.spaceId, resolved.data.item.id) }],
        });
      }),
      run: withSpaceContext(runCommentDelete),
    },
    "calendar-invitation.import": {
      target: "space",
      title: "Import calendar invitation",
      description:
        "Idempotently create, update, or cancel the matching event in an explicitly selected writable Space. Mail identifiers are opaque correlation values and grant no Space access.",
      input: CalendarInvitationImportCapabilityInputSchema,
      data: CalendarInvitationImportCapabilityDataSchema,
      // Reversible: applies the invitation to an in-Cloud event; no external effect.
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        if (!context.user)
          return capabilityFail(
            context,
            err.forbidden("Importing an invitation requires a user-backed actor"),
            "invitationImportNeedsUser",
          );
        const access = await requireSpace(context.target?.id ?? "", context, "write");
        if (!access.ok) return access;
        const preview = await spacesService.calendarInvitations.previewCalendarInvitation(input);
        if (!preview.ok) return preview;
        if (preview.data.existing && preview.data.existing.spaceId !== access.data.internalId) {
          return capabilityFail(context, err.conflict("This calendar event is already linked to another Space"), "calendarAlreadyLinked");
        }
        const decision = spacesService.calendarInvitations.decideCalendarImport({
          existing: preview.data.existing,
          invitation: preview.data.invitation,
        });
        if (decision === "reject_cancellation")
          return capabilityFail(context, err.badInput("Cannot import a cancellation without an existing event"), "cancellationNeedsEvent");
        const consequence = decision === "create" ? t.importCreate : decision === "unchanged" ? t.importKeep : t.importUpdate;
        return ok({
          message: t.reviewImportInvitation({ action: consequence, title: preview.data.invitation.title, space: access.data.space.name }),
          approvalScope: spaceApprovalScope(context.target?.id ?? ""),
          details: [
            { label: t.space, value: access.data.space.name },
            { label: t.event, value: preview.data.invitation.title },
            { label: t.method, value: preview.data.invitation.method },
            { label: t.starts, value: preview.data.invitation.startsAt, format: "date-time" },
            { label: t.ends, value: preview.data.invitation.endsAt, format: "date-time" },
          ],
          ...(preview.data.existing ? { links: [{ rel: "open" as const, href: preview.data.existing.href }] } : {}),
        });
      }),
      run: withSpaceContext(runCalendarInvitationImport),
    },
    "calendar-invitation.response.commit": {
      code: false,
      title: "Commit calendar response draft",
      description: "Record the correlated Mail draft after mail.draft.create succeeds and recheck access to the linked Space event.",
      input: CalendarInvitationResponseCommitCapabilityInputSchema,
      data: CalendarInvitationResponseCommitCapabilityDataSchema,
      // Reversible: only records that a reply draft exists; Mail owns any later send.
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: withSpaceContext(async (input, context) => {
        const t = spacesMessages(context.locale);
        const source = await spacesService.calendarInvitations.getCalendarResponseCommitContext({
          input,
          requestAccess: context,
        });
        if (!source.ok) return source;
        const item = await requireItemUuid(source.data.itemId, context, "write");
        if (!item.ok) return item;
        return ok({
          message: t.reviewRecordResponse({ status: participationStatusLabel(t, input.participationStatus), title: source.data.title }),
          details: [
            { label: t.event, value: source.data.title },
            { label: t.response, value: participationStatusLabel(t, input.participationStatus) },
            { label: t.draft, value: input.draftId },
          ],
          links: [{ rel: "open" as const, href: buildSpaceItemHref(item.data.item.spaceId, item.data.item.id) }],
          approvalScope: spaceApprovalScope(item.data.item.spaceId),
        });
      }),
      run: withSpaceContext(runCalendarInvitationResponseCommit),
    },
  },
});

import { listSpaceManagers } from "./service/manager-recipients";
