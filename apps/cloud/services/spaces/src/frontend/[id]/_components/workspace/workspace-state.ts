import { REQUEST_IDLE_TIMEOUT_SECONDS, type RequestAuthority } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import { dates as calendar, type DateContext } from "@k2b/stdlib";
import { orderBoardColumns } from "@/board-columns";
import {
  type CalendarItem,
  type ItemFilter,
  type ItemListResult,
  ResourceShortIdSchema,
  type SpaceDetail,
  type SpaceItem,
  type SpaceWormhole,
  type User,
} from "@/contracts";
import { openSpace, type SpaceRequest } from "@/permissions";
import { spacesService } from "@/service";
import { authorizedSpace } from "@/service/authorized-space";
import { spacesLive } from "@/service/live";
import type { MailIntegrationRequest } from "@/service/mail-integration";
import { readerOf, type SpaceReader } from "@/service/people";
import { spacesPublicResources } from "@/service/public-resources";
import type { ReactionViewer } from "@/service/reactions";
import { resolveRecurringOccurrence } from "@/service/recurrence";
import { resolveReferenceViews } from "@/service/resource-reference-views";
import { spaceMessages } from "../../messages";
import { type CalendarFilter, parseCalendarFilter, parseCalendarView } from "../calendar/filter";
import { planFirstPicture } from "../calendar/first-picture";
import { readCalendarFirst } from "../calendar/place";
import { type CalendarRange, calendarItemsEnd, calendarWindow, calendarWindowFrom, isBlockLoadingCalendarView } from "../calendar/range";
import { TASK_TRAY_SIZE, taskTrayFilters } from "../calendar/tray";
import type { CalendarView } from "../calendar/types";
import { boardFilter, defaultFilter, type FilterState, hasActiveFilters, parseFilterFromUrl } from "../filter/types";
import { KANBAN_PAGE_SIZE, kanbanBucketFilter } from "../kanban/bucket-filter";
import type { KanbanBucketInitial } from "../kanban/types";
import {
  isValidView,
  parseCalendarHourHeight,
  parseSpaceSettings,
  type SpaceUserSettings,
  type ViewType,
} from "../settings/SpaceSettingsStore";
import type { CalendarFirstPicture, CalendarOverdue, CalendarTray, SpacesViewSnapshot, SpacesWorkspaceState } from "./workspace-types";
import { FIRST_HISTORY_ROWS, type SpaceItemDetail } from "./workspace-types";

type AuthUser = Pick<User, "id" | "roles">;

const log = logger("spaces:workspace-state");

type HistoryReadRequest = {
  dateConfig?: DateContext;
  cookieHeader?: string;
  authorizationHeader?: string;
  authority: RequestAuthority | null;
};

/** The person who opened the page, with the language of the names they read. */
const readerIn = (params: { dateConfig?: DateContext }, userId: string): SpaceReader =>
  readerOf({ type: "user", userId }, params.dateConfig?.locale ?? "en");

/** The newest changes of the item, or of its series, so the history stands in the first picture. */
const loadHistory = async (params: HistoryReadRequest & { spaceId: string; userId: string; itemId: string }) => {
  const { entries, nextCursor } = await spacesService.item.history({
    subject: { type: "user", userId: params.userId },
    spaceId: params.spaceId,
    itemId: params.itemId,
    limit: FIRST_HISTORY_ROWS,
    authority: params.authority,
    caller: { cookie: params.cookieHeader, authorization: params.authorizationHeader },
    locale: params.dateConfig?.locale ?? "en",
    timeZone: params.dateConfig?.timeZone ?? "UTC",
  });
  return { rows: entries.map(({ row }) => row), nextCursor };
};

type InvitationReadRequest = {
  request: SpaceRequest;
  mailIntegrationAvailable?: boolean | Promise<boolean>;
  mailRequest?: MailIntegrationRequest;
};

type WorkspaceRequest = InvitationReadRequest & {
  user: AuthUser;
  /** Internal UUID resolved once by the route or API boundary. */
  spaceId: string;
  /** Canonical public ID used by URLs, cookies, and serialized state. */
  spaceShortId: string;
  href: string;
  cookieHeader?: string;
  authorizationHeader?: string;
  authority: RequestAuthority | null;
  dateConfig?: DateContext;
  /** The days a day, week, or month view loads instead of its first window, such as the days it already shows. */
  calendarRange?: CalendarRange;
  /** False for a block the day, week, or month view adds while the reader scrolls: it keeps the tray it has. */
  includeTray?: boolean;
};

type RouteState = {
  url: URL;
  settings: SpaceUserSettings;
  currentView: ViewType;
  hasOverride: boolean;
  filter: FilterState;
  selectedItemId: string;
  selectedOccurrenceId: string | null;
  calendarView: CalendarView;
  calendarDateParam?: string;
  /** The first day in the picture, when the address names another than the one its date belongs to. */
  calendarFirst?: string;
  calendarFilter: CalendarFilter;
};

const LIST_PAGE_SIZE = 50;
const COMMENT_PAGE_SIZE = 50;

const resolveView = (url: URL, settings: SpaceUserSettings) => {
  const viewParam = url.searchParams.get("view") ?? undefined;
  const hasViewOverride = isValidView(viewParam);
  return { currentView: hasViewOverride ? viewParam : settings.view, hasViewOverride };
};

const resolveRouteState = (params: WorkspaceRequest): RouteState => {
  const url = new URL(params.href, "http://spaces.local");
  const settings = parseSpaceSettings(params.cookieHeader, params.spaceShortId);
  const { currentView, hasViewOverride } = resolveView(url, settings);
  const calendarView = url.searchParams.get("cv");

  return {
    url,
    settings,
    currentView,
    hasOverride: hasViewOverride,
    filter:
      currentView === "list" || currentView === "table"
        ? parseFilterFromUrl(url)
        : currentView === "kanban"
          ? boardFilter(parseFilterFromUrl(url))
          : defaultFilter,
    selectedItemId: url.searchParams.get("item") ?? "",
    selectedOccurrenceId: url.searchParams.get("occurrence"),
    // The address names the calendar's view; without one the calendar opens in the view the Space was left in (#1177).
    calendarView: calendarView === null ? (settings.calendarView ?? "month") : parseCalendarView(calendarView),
    calendarDateParam: url.searchParams.get("cd") ?? undefined,
    calendarFirst: readCalendarFirst(url, params.dateConfig),
    calendarFilter: parseCalendarFilter(url),
  };
};

const resolvePermissions = async ({ spaceId, request }: { spaceId: string; request: SpaceRequest }) => {
  const access = await openSpace(request.permissions, spaceId, "read");
  if (!access) return null;
  return {
    spaceId: access.spaceId,
    proof: access.proof,
    isAdmin: access.permission === "admin",
    canWrite: access.permission === "write" || access.permission === "admin",
  };
};

const nonEmpty = <T>(values: T[]) => (values.length > 0 ? values : undefined);

const projectItemDetail = async (
  detail: Omit<SpaceItemDetail, "references" | "links" | "attachments" | "checklist" | "blockedBy" | "blocks"> & {
    references?: SpaceItemDetail["references"];
    links?: SpaceItemDetail["links"];
    attachments?: SpaceItemDetail["attachments"];
    checklist?: SpaceItemDetail["checklist"];
    blockedBy?: SpaceItemDetail["blockedBy"];
    blocks?: SpaceItemDetail["blocks"];
  },
): Promise<SpaceItemDetail> => {
  const { id, recurringEventId, recurrenceId } = detail.item;
  const [seriesRecurrence, [item], comments, blockedBy, blocks] = await Promise.all([
    recurringEventId && recurrenceId ? spacesService.item.seriesOfOverride({ id, recurrenceId }) : undefined,
    spacesPublicResources.projectItems([detail.item]),
    spacesPublicResources.projectComments(detail.comments.items),
    spacesPublicResources.projectTaskDependencies(detail.blockedBy ?? []),
    spacesPublicResources.projectTaskDependents(detail.blocks ?? []),
  ]);
  if (!item) throw new Error("Missing public ID for Space item");
  const seriesItemId = item.recurringEventId ?? item.id;
  return {
    item,
    work: detail.work,
    invitationContext: detail.invitationContext,
    comments: { ...detail.comments, items: comments },
    history: detail.history,
    commentTarget: { ...detail.commentTarget, itemId: seriesItemId },
    recurringContext: detail.recurringContext ? { ...detail.recurringContext, seriesItemId } : null,
    ...(seriesRecurrence !== undefined && { seriesRecurrence }),
    references: detail.references ?? [],
    links: detail.links ?? [],
    attachments: detail.attachments ?? [],
    checklist: detail.checklist ?? [],
    blockedBy,
    blocks,
  };
};

const projectKanbanBuckets = async (buckets: KanbanBucketInitial[], columnIds: Map<string, string>): Promise<KanbanBucketInitial[]> => {
  const internalItems = buckets.flatMap((bucket) => bucket.items);
  const items = await spacesPublicResources.projectItems(internalItems);
  let offset = 0;
  return buckets.map((bucket) => {
    const projectedItems = items.slice(offset, offset + bucket.items.length);
    offset += bucket.items.length;
    const columnId = bucket.columnId ? columnIds.get(bucket.columnId) : null;
    if (bucket.columnId && !columnId) throw new Error(`Missing public ID for Space column ${bucket.columnId}`);
    return {
      ...bucket,
      key: columnId ? `column:${columnId}` : bucket.key,
      columnId: columnId ?? null,
      items: projectedItems,
    };
  });
};

const toListFilter = (filter: FilterState): ItemFilter => ({
  type: filter.type,
  status: filter.status,
  activity: filter.activity,
  priority: nonEmpty(filter.priority),
  tagIds: nonEmpty(filter.tagIds),
  columnIds: nonEmpty(filter.columnIds),
  assignedTo: filter.assignedTo,
  deadlineFilter: filter.deadlineFilter,
  search: filter.search || undefined,
  sort: filter.sort,
  sortDesc: filter.sortDesc,
  groupBy: "none",
  page: filter.page,
  pageSize: LIST_PAGE_SIZE,
});

const loadListItems = async (params: {
  currentView: ViewType;
  spaceId: string;
  filter: FilterState;
  userId: string;
  dateConfig?: DateContext;
}): Promise<ItemListResult> => {
  if (params.currentView !== "list" && params.currentView !== "table") {
    return { items: [], total: 0, page: params.filter.page, pageSize: LIST_PAGE_SIZE, totalPages: 0 };
  }

  return spacesService.item.listFiltered({
    spaceId: params.spaceId,
    // The table shows flat rows, so only the list orders and counts by group.
    filter: { ...toListFilter(params.filter), groupBy: params.currentView === "list" ? params.filter.groupBy : "none" },
    viewer: readerIn(params, params.userId),
    dateConfig: params.dateConfig,
  });
};

const loadKanbanBuckets = async (params: {
  currentView: ViewType;
  space: SpaceDetail;
  spaceId: string;
  filter: FilterState;
  userId: string;
  dateConfig?: DateContext;
}): Promise<KanbanBucketInitial[]> => {
  if (params.currentView !== "kanban") return [];
  const filtered = hasActiveFilters(params.filter);
  const { t } = spaceMessages.resolve(params.dateConfig?.locale ? [params.dateConfig.locale] : []);
  const board = orderBoardColumns(params.space.columns, params.space.virtualColumns);
  const virtualKinds = new Set(params.space.virtualColumns.map((virtual) => virtual.kind));

  const buckets: Omit<KanbanBucketInitial, "items" | "page" | "totalPages" | "total">[] = board.map((entry) =>
    entry.kind === "column"
      ? {
          key: `column:${entry.column.id}`,
          label: entry.column.name,
          color: entry.column.color,
          kind: "column",
          columnId: entry.column.id,
          isDone: entry.column.isDone,
        }
      : {
          key: `virtual:${entry.kind}`,
          label: entry.kind === "blocked" ? t.blockedColumn : t.overdueColumn,
          color: null,
          kind: entry.kind,
          columnId: null,
          isDone: false,
        },
  );
  // Every column's first page in one batch, so the board costs the same few statements however many columns it has.
  // A filtered column also reports its unfiltered size, so the count says what the filter hides.
  const pages = await spacesService.item.listFilteredBatch({
    spaceId: params.spaceId,
    lists: buckets.map((bucket) => ({
      filter: kanbanBucketFilter({ bucket, virtualKinds, filter: params.filter, page: 1, pageSize: KANBAN_PAGE_SIZE }),
      ...(filtered ? { unfiltered: kanbanBucketFilter({ bucket, virtualKinds, filter: defaultFilter, page: 1, pageSize: 1 }) } : {}),
    })),
    viewer: readerIn(params, params.userId),
    dateConfig: params.dateConfig,
  });
  return buckets.map((bucket, index) => {
    const { result, unfilteredTotal } = pages[index]!;
    return {
      ...bucket,
      items: result.items,
      page: result.page,
      totalPages: result.totalPages,
      total: result.total,
      ...(unfilteredTotal === undefined ? {} : { unfilteredTotal }),
    };
  });
};

const resolveCalendarRange = (params: {
  calendarView: CalendarView;
  calendarDate: Date;
  calendarFirst?: string;
  dateConfig?: DateContext;
  calendarRange?: CalendarRange;
}): { from: Date; to: Date } => {
  if (isBlockLoadingCalendarView(params.calendarView)) {
    const range =
      params.calendarRange ??
      (params.calendarFirst
        ? calendarWindowFrom(params.calendarView, params.calendarFirst, params.dateConfig)
        : calendarWindow(params.calendarView, params.calendarDate, params.dateConfig));
    return { from: new Date(range.from), to: new Date(range.to) };
  }
  if (params.calendarView !== "year") return calendar.getDateRange(params.calendarView, params.calendarDate, params.dateConfig);

  const calendarYear = Number((params.calendarFirst ?? calendar.formatDateKey(params.calendarDate, params.dateConfig)).slice(0, 4));
  if (!params.dateConfig?.timeZone) return { from: new Date(calendarYear, 0, 1), to: new Date(calendarYear + 1, 0, 1) };
  return {
    from: new Date(
      calendar.zonedDateTimeToInstant(`${calendarYear}-01-01T00:00`, params.dateConfig.timeZone, { disambiguation: "compatible" }),
    ),
    to: new Date(
      calendar.zonedDateTimeToInstant(`${calendarYear + 1}-01-01T00:00`, params.dateConfig.timeZone, { disambiguation: "compatible" }),
    ),
  };
};

const serializeRange = (range: { from: Date; to: Date }): CalendarRange => ({ from: range.from.toISOString(), to: range.to.toISOString() });

/** The tray below the day view: the first overdue tasks and the first undated tasks of the reader, with their totals. */
const loadCalendarTray = async (params: {
  spaceId: string;
  filter: CalendarFilter;
  userId: string;
  dateConfig?: DateContext;
}): Promise<CalendarTray | null> => {
  const queries = taskTrayFilters(params.filter);
  if (!queries) return null;
  // Both lists in one batch: one count, one page read and one hydration for the tray's rows together.
  const chosen = [queries.overdue, queries.undated].flatMap((query) => (query ? [query] : []));
  const pages = await spacesService.item.listFilteredBatch({
    spaceId: params.spaceId,
    lists: chosen.map((query) => ({ filter: { ...toListFilter(query), pageSize: TASK_TRAY_SIZE } })),
    viewer: readerIn(params, params.userId),
    dateConfig: params.dateConfig,
  });
  const read = (query: FilterState | null) => {
    const page = query ? pages[chosen.indexOf(query)]?.result : undefined;
    return page ? { items: page.items, total: page.total } : { items: [], total: 0 };
  };
  return { overdue: read(queries.overdue), undated: read(queries.undated) };
};

const projectCalendarTray = async (tray: CalendarTray | null): Promise<CalendarTray | null> => {
  if (!tray) return null;
  // Both lists in one projection, as they were read in one batch.
  const items = await spacesPublicResources.projectItems([...tray.overdue.items, ...tray.undated.items]);
  const split = tray.overdue.items.length;
  return {
    overdue: { ...tray.overdue, items: items.slice(0, split) },
    undated: { ...tray.undated, items: items.slice(split) },
  };
};

const loadCalendarState = async (params: {
  currentView: ViewType;
  calendarView: CalendarView;
  calendarDateParam?: string;
  calendarFirst?: string;
  calendarFilter: CalendarFilter;
  spaceId: string;
  user: AuthUser;
  dateConfig?: DateContext;
  calendarRange?: CalendarRange;
  includeTray?: boolean;
  /** The page's first HTML: only the days the view shows, and of a crowded day in the month only what it can draw (#4487). */
  firstPicture?: boolean;
}): Promise<{
  calendarView: CalendarView;
  calendarDate: Date;
  calendarRange: { from: Date; to: Date };
  calendarItems: CalendarItem[];
  calendarTray: CalendarTray | null;
  calendarOverdue: CalendarOverdue | null;
  calendarFirstPicture?: CalendarFirstPicture;
}> => {
  const { calendarView } = params;
  const calendarDate = calendar.parseCalendarDate(params.calendarDateParam, params.dateConfig);
  const calendarRange = resolveCalendarRange({
    calendarView,
    calendarDate,
    calendarFirst: params.calendarFirst,
    dateConfig: params.dateConfig,
    calendarRange: params.calendarRange,
  });
  if (params.currentView !== "calendar") {
    return {
      calendarView,
      calendarDate,
      calendarRange,
      calendarItems: [],
      calendarTray: null,
      calendarOverdue: null,
    };
  }

  const { from, to } = calendarRange;
  // The night after the last day belongs to it, so the day and week views also need what lies there until 06:00.
  const itemsTo = isBlockLoadingCalendarView(calendarView) ? new Date(calendarItemsEnd(to.toISOString(), params.dateConfig)) : to;
  const [accessibleItems, calendarTray, calendarOverdue] = await Promise.all([
    spacesService.item.calendar.list({
      subject: { type: "user", userId: params.user.id },
      spaceId: params.spaceId,
      type: params.calendarFilter.type,
      assignedTo: params.calendarFilter.assignedTo,
      priorities: params.calendarFilter.priorities,
      columnIds: params.calendarFilter.columnIds,
      tagIds: params.calendarFilter.tagIds,
      from: from.toISOString(),
      to: itemsTo.toISOString(),
      dateConfig: params.dateConfig,
      // What was done in these days stands there too, struck through.
      includeCompleted: true,
    }),
    calendarView === "day" && params.includeTray !== false
      ? loadCalendarTray({ spaceId: params.spaceId, filter: params.calendarFilter, userId: params.user.id, dateConfig: params.dateConfig })
      : Promise.resolve(null),
    // The line above the calendar names what is overdue; days read while the calendar rolls leave it out, as the tray.
    params.includeTray !== false
      ? spacesService.item.calendar.overdue({
          subject: { type: "user", userId: params.user.id },
          spaceId: params.spaceId,
          type: params.calendarFilter.type,
          assignedTo: params.calendarFilter.assignedTo,
          priorities: params.calendarFilter.priorities,
          columnIds: params.calendarFilter.columnIds,
          tagIds: params.calendarFilter.tagIds,
          dateConfig: params.dateConfig,
        })
      : Promise.resolve(null),
  ]);

  const firstPicture = params.firstPicture
    ? planFirstPicture(accessibleItems, calendarView, calendarDate, {
        loaded: serializeRange(calendarRange),
        first: params.calendarFirst,
        dateConfig: params.dateConfig,
      })
    : null;
  return {
    calendarView,
    calendarDate,
    calendarRange,
    calendarItems: firstPicture ? firstPicture.items : accessibleItems,
    calendarTray,
    calendarOverdue,
    ...(firstPicture ? { calendarFirstPicture: { range: firstPicture.range, omittedByDay: firstPicture.omittedByDay } } : {}),
  };
};

const resolveRecurringDetail = async (params: {
  item: SpaceItem;
  occurrenceId: string;
  viewer: ReactionViewer;
  spaceId: string;
  dateConfig?: DateContext;
}): Promise<{ item: SpaceItem; context: NonNullable<SpaceItemDetail["recurringContext"]> } | null> => {
  const occurrenceDate = new Date(params.occurrenceId);
  if (Number.isNaN(occurrenceDate.getTime())) return null;
  const recurrenceId = occurrenceDate.toISOString();

  if (params.item.recurringEventId) {
    if (params.item.recurrenceId !== recurrenceId || !params.item.startsAt || !params.item.endsAt) return null;
    const series = await spacesService.item.get({ id: params.item.recurringEventId, locale: params.viewer.locale });
    if (!series || series.spaceId !== params.spaceId || !series.recurrence || !series.startsAt || !series.endsAt) return null;
    const occurrence = resolveRecurringOccurrence({
      event: {
        id: series.id,
        title: series.title,
        start: series.startsAt,
        end: series.endsAt,
        allDay: series.allDay,
        recurrence: {
          rrule: series.recurrence.rrule,
          dtstart: series.recurrence.dtstart ?? series.startsAt,
          exdate: series.recurrence.exdate,
        },
      },
      recurrenceId,
      dateConfig: params.dateConfig,
    });
    if (!occurrence) return null;
    return {
      item: params.item,
      context: {
        seriesItemId: series.id,
        recurrenceId,
        startsAt: params.item.startsAt,
        endsAt: params.item.endsAt,
        allDay: params.item.allDay,
        isOverride: true,
      },
    };
  }

  if (!params.item.recurrence || !params.item.startsAt || !params.item.endsAt) return null;
  const occurrence = resolveRecurringOccurrence({
    event: {
      id: params.item.id,
      title: params.item.title,
      start: params.item.startsAt,
      end: params.item.endsAt,
      allDay: params.item.allDay,
      recurrence: {
        rrule: params.item.recurrence.rrule,
        dtstart: params.item.recurrence.dtstart ?? params.item.startsAt,
        exdate: params.item.recurrence.exdate,
      },
    },
    recurrenceId,
    dateConfig: params.dateConfig,
  });
  if (!occurrence) return null;

  const override = await spacesService.item.getRecurringOverride({
    recurringEventId: params.item.id,
    recurrenceId,
    viewer: params.viewer,
  });
  if (override) {
    if (override.spaceId !== params.spaceId || !override.startsAt || !override.endsAt) return null;
    return {
      item: override,
      context: {
        seriesItemId: params.item.id,
        recurrenceId,
        startsAt: override.startsAt,
        endsAt: override.endsAt,
        allDay: override.allDay,
        isOverride: true,
      },
    };
  }

  return {
    item: { ...params.item, reactions: [] },
    context: {
      seriesItemId: params.item.id,
      recurrenceId,
      startsAt: occurrence.start,
      endsAt: occurrence.end,
      allDay: occurrence.allDay,
      isOverride: false,
    },
  };
};

const loadInvitationContext = async (
  params: InvitationReadRequest & {
    spaceId: string;
    userId: string;
    item: SpaceItem;
    canWrite: boolean;
    authority: RequestAuthority | null;
    cookieHeader?: string;
    authorizationHeader?: string;
  },
) => {
  if (!params.canWrite || !params.item.startsAt || !params.item.endsAt) return undefined;
  // Two seconds: one fifth of the HTTP idle budget, leaving room for the other reads and rendering.
  // Start with the parallel detail reads, including availability and every Mail continuation.
  const deadline = AbortSignal.timeout((REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 5);
  const signal = params.mailRequest?.signal ? AbortSignal.any([params.mailRequest.signal, deadline]) : deadline;
  let onAbort = () => {};
  const expired = new Promise<undefined>((resolve) => {
    onAbort = () => resolve(undefined);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  const read = async () => {
    if (!(await params.mailIntegrationAvailable)) return undefined;
    signal.throwIfAborted();
    const result = await spacesService.calendarInvitations.getEventInvitationContext({
      spaceId: params.spaceId,
      itemId: params.item.id,
      requestAccess: params.request,
      request: {
        cookie: params.cookieHeader,
        authorization: params.authorizationHeader,
        ...params.mailRequest,
        signal,
      },
    });
    return result.ok ? result.data : null;
  };
  try {
    return await Promise.race([read(), expired]);
  } catch {
    return signal.aborted ? undefined : null;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};

const loadSelectedItemState = async (
  params: InvitationReadRequest & {
    selectedItemId: string;
    selectedOccurrenceId: string | null;
    canWrite: boolean;
    itemsResult: ItemListResult;
    spaceId: string;
    userId: string;
    dateConfig?: DateContext;
    cookieHeader?: string;
    authorizationHeader?: string;
    authority: RequestAuthority | null;
  },
): Promise<SpaceItemDetail | null> => {
  if (!ResourceShortIdSchema.safeParse(params.selectedItemId).success) return null;
  const selectedItemId = await spacesPublicResources.resolvePublicId("items", params.selectedItemId);
  if (!selectedItemId) return null;

  let selectedItem = params.itemsResult.items.find((item) => item.id === selectedItemId) ?? null;
  if (!selectedItem) {
    selectedItem = await spacesService.item.get({ id: selectedItemId, viewer: readerIn(params, params.userId) });
    if (selectedItem?.spaceId !== params.spaceId) selectedItem = null;
  }
  if (!selectedItem) return null;

  const recurringDetail = params.selectedOccurrenceId
    ? await resolveRecurringDetail({
        item: selectedItem,
        viewer: readerIn(params, params.userId),
        occurrenceId: params.selectedOccurrenceId,
        spaceId: params.spaceId,
        dateConfig: params.dateConfig,
      })
    : null;
  if (params.selectedOccurrenceId && !recurringDetail) return null;
  const detailItem = recurringDetail?.item ?? selectedItem;
  const recurringContext = recurringDetail?.context ?? null;

  const commentTarget = {
    itemId: recurringContext?.seriesItemId ?? detailItem.id,
    recurrenceId: recurringContext?.recurrenceId ?? null,
  };

  const [comments, history, work, references, links, attachments, checklist, blockedBy, blocks, invitationContext] = await Promise.all([
    spacesService.comment.list({
      itemId: commentTarget.itemId,
      recurrenceId: commentTarget.recurrenceId,
      reader: readerIn(params, params.userId),
      pagination: { page: 1, perPage: COMMENT_PAGE_SIZE },
    }),
    loadHistory({ ...params, itemId: commentTarget.itemId }),
    detailItem.startsAt || detailItem.endsAt ? Promise.resolve(undefined) : spacesService.item.work.read(detailItem.id),
    spacesService.item.references.list({ itemId: detailItem.id }),
    spacesService.item.links.listWithPreviews({ itemId: detailItem.id, spaceId: params.spaceId, mode: "cached" }),
    detailItem.startsAt || detailItem.endsAt ? Promise.resolve([]) : spacesService.item.attachments.list({ itemId: detailItem.id }),
    detailItem.startsAt || detailItem.endsAt ? Promise.resolve([]) : spacesService.item.checklist.list({ itemId: detailItem.id }),
    spacesService.item.dependencies.list({ itemId: detailItem.id }),
    spacesService.item.dependencies.listBlocks({ blockerItemId: detailItem.id }),
    loadInvitationContext({
      ...params,
      userId: params.userId,
      canWrite: params.canWrite && !(recurringContext && !recurringContext.isOverride),
      item: detailItem,
    }),
  ]);
  return projectItemDetail({
    invitationContext,
    item: detailItem,
    work,
    comments,
    history,
    commentTarget,
    recurringContext,
    references: await resolveReferenceViews(
      references,
      {
        cookie: params.cookieHeader,
        authorization: params.authorizationHeader,
      },
      params.authority,
    ),
    links,
    attachments,
    checklist,
    blockedBy,
    blocks,
  });
};

const loadWormholes = async (params: { canWrite: boolean; spaceId: string; request: SpaceRequest }): Promise<SpaceWormhole[]> => {
  if (!params.canWrite) return [];
  const actor = params.request;
  return spacesService.wormhole.listUsable({ sourceSpaceId: params.spaceId, actor });
};

const loadWorkspaceData = async (params: {
  route: RouteState;
  space: SpaceDetail;
  permissions: NonNullable<Awaited<ReturnType<typeof resolvePermissions>>>;
  request: WorkspaceRequest;
  calendarFilter: CalendarFilter;
}) => {
  const [wormholes, itemsResult, kanbanBuckets, calendarState] = await Promise.all([
    loadWormholes({
      canWrite: params.permissions.canWrite,
      spaceId: params.request.spaceId,
      request: params.request.request,
    }),
    loadListItems({
      currentView: params.route.currentView,
      spaceId: params.request.spaceId,
      filter: params.route.filter,
      userId: params.request.user.id,
      dateConfig: params.request.dateConfig,
    }),
    loadKanbanBuckets({
      currentView: params.route.currentView,
      space: params.space,
      spaceId: params.request.spaceId,
      filter: params.route.filter,
      userId: params.request.user.id,
      dateConfig: params.request.dateConfig,
    }),
    loadCalendarState({
      currentView: params.route.currentView,
      calendarView: params.route.calendarView,
      calendarDateParam: params.route.calendarDateParam,
      // The page's list begins with today, whatever day its address remembers.
      calendarFirst:
        params.route.calendarView === "list"
          ? calendar.formatDateKey(calendar.today(params.request.dateConfig), params.request.dateConfig)
          : params.route.calendarFirst,
      calendarFilter: params.calendarFilter,
      spaceId: params.request.spaceId,
      user: params.request.user,
      dateConfig: params.request.dateConfig,
      firstPicture: true,
    }),
  ]);

  return { wormholes, itemsResult, kanbanBuckets, calendarState };
};

const buildWorkspaceTitle = (space: SpaceDetail, locale?: string): Array<{ title: string; href?: string }> => [
  { title: spaceMessages.resolve(locale ? [locale] : []).t.start, href: "/" },
  { title: "Spaces", href: "/app/spaces" },
  { title: space.name, href: `/app/spaces/${space.id}` },
];

const loadEventCursor = async (spaceId: string): Promise<string | null> => {
  try {
    return await spacesLive.cursor();
  } catch (error) {
    log.warn("Could not capture workspace event cursor", {
      spaceId,
      error,
    });
    return null;
  }
};

type WorkspaceError = Extract<SpacesWorkspaceState, { kind: "notFound" | "accessDenied" }>;
type AuthorizedWorkspaceContext = {
  route: RouteState;
  permissions: NonNullable<Awaited<ReturnType<typeof resolvePermissions>>>;
};
type WorkspaceContext = {
  route: RouteState;
  space: SpaceDetail;
  publicSpace: SpaceDetail;
  permissions: NonNullable<Awaited<ReturnType<typeof resolvePermissions>>>;
  calendarFilter: CalendarFilter;
  publicCalendarFilter: CalendarFilter;
  columnIds: Map<string, string>;
};

const authorizeWorkspace = async (
  params: WorkspaceRequest,
): Promise<{ ok: true; value: AuthorizedWorkspaceContext } | { ok: false; error: WorkspaceError }> => {
  const { t } = spaceMessages.resolve(params.dateConfig?.locale ? [params.dateConfig.locale] : []);
  const route = resolveRouteState(params);
  const existingSpace = await spacesService.space.get({ id: params.spaceId });
  if (!existingSpace) return { ok: false, error: { kind: "notFound", title: t.notFound, message: t.spaceNotFound } };
  const permissions = await resolvePermissions({ spaceId: existingSpace.id, request: params.request });
  if (!permissions) {
    return { ok: false, error: { kind: "accessDenied", title: t.accessDenied, message: t.spaceAccessDenied } };
  }
  return { ok: true, value: { route, permissions } };
};

const loadWorkspaceContext = async (
  params: WorkspaceRequest,
  authorized?: AuthorizedWorkspaceContext,
): Promise<{ ok: true; value: WorkspaceContext } | { ok: false; error: WorkspaceError }> => {
  const { t } = spaceMessages.resolve(params.dateConfig?.locale ? [params.dateConfig.locale] : []);
  const access = authorized ? { ok: true as const, value: authorized } : await authorizeWorkspace(params);
  if (!access.ok) return access;

  const space = await authorizedSpace.detail(access.value.permissions.proof);
  if (!space) return { ok: false, error: { kind: "notFound", title: t.notFound, message: t.spaceNotFound } };
  const publicSpace = await spacesPublicResources.projectSpaceDetail(space, params.request.authority);
  const tagIds = new Map(publicSpace.tags.map((tag, index) => [tag.id, space.tags[index]!.id]));
  const columnIdsByPublicId = new Map(publicSpace.columns.map((column, index) => [column.id, space.columns[index]!.id]));
  const columnIds = new Map(space.columns.map((column, index) => [column.id, publicSpace.columns[index]!.id]));
  const publicCalendarFilter = {
    ...access.value.route.calendarFilter,
    tagIds: access.value.route.calendarFilter.tagIds.filter((id) => tagIds.has(id)),
    columnIds: access.value.route.calendarFilter.columnIds.filter((id) => columnIdsByPublicId.has(id)),
  };
  const calendarFilter = {
    ...publicCalendarFilter,
    tagIds: publicCalendarFilter.tagIds.map((id) => tagIds.get(id)!),
    columnIds: publicCalendarFilter.columnIds.map((id) => columnIdsByPublicId.get(id)!),
  };
  const route = {
    ...access.value.route,
    filter: {
      ...access.value.route.filter,
      tagIds: access.value.route.filter.tagIds.flatMap((id) => (tagIds.has(id) ? [tagIds.get(id)!] : [])),
      columnIds: access.value.route.filter.columnIds.flatMap((id) => (columnIdsByPublicId.has(id) ? [columnIdsByPublicId.get(id)!] : [])),
    },
  };
  return {
    ok: true,
    value: { ...access.value, route, space, publicSpace, calendarFilter, publicCalendarFilter, columnIds },
  };
};

const toViewSnapshot = async (params: {
  route: RouteState;
  itemsResult: ItemListResult;
  kanbanBuckets: KanbanBucketInitial[];
  wormholes: SpaceWormhole[];
  calendarState: Awaited<ReturnType<typeof loadCalendarState>>;
  publicCalendarFilter: CalendarFilter;
  columnIds: Map<string, string>;
}): Promise<SpacesViewSnapshot> => {
  if (params.route.currentView === "list" || params.route.currentView === "table") {
    return {
      kind: "list",
      currentView: params.route.currentView,
      itemsResult: await spacesPublicResources.projectItemListResult(params.itemsResult, params.route.filter.groupBy),
    };
  }
  if (params.route.currentView === "kanban") {
    const [buckets, wormholes] = await Promise.all([
      projectKanbanBuckets(params.kanbanBuckets, params.columnIds),
      spacesPublicResources.projectWormholes(params.wormholes),
    ]);
    return { kind: "kanban", buckets, wormholes };
  }
  return {
    kind: "calendar",
    view: params.calendarState.calendarView,
    date: params.calendarState.calendarDate.toISOString(),
    filter: params.publicCalendarFilter,
    range: serializeRange(params.calendarState.calendarRange),
    items: await spacesPublicResources.projectCalendarItems(params.calendarState.calendarItems),
    tray: await projectCalendarTray(params.calendarState.calendarTray),
    ...(params.calendarState.calendarOverdue ? { overdue: params.calendarState.calendarOverdue } : {}),
  };
};

export const loadSpacesViewSnapshot = async (
  params: WorkspaceRequest,
): Promise<SpacesViewSnapshot | Extract<SpacesWorkspaceState, { kind: "notFound" | "accessDenied" }>> => {
  const context = await loadWorkspaceContext(params);
  if (!context.ok) return context.error;
  const { route, space, permissions, calendarFilter, publicCalendarFilter, columnIds } = context.value;

  const [itemsResult, kanbanBuckets, calendarState, wormholes] = await Promise.all([
    loadListItems({
      currentView: route.currentView,
      spaceId: permissions.spaceId,
      filter: route.filter,
      userId: params.user.id,
      dateConfig: params.dateConfig,
    }),
    loadKanbanBuckets({
      currentView: route.currentView,
      space,
      spaceId: permissions.spaceId,
      filter: route.filter,
      userId: params.user.id,
      dateConfig: params.dateConfig,
    }),
    loadCalendarState({
      currentView: route.currentView,
      calendarView: route.calendarView,
      calendarDateParam: route.calendarDateParam,
      calendarFirst: route.calendarFirst,
      calendarFilter,
      spaceId: permissions.spaceId,
      user: params.user,
      dateConfig: params.dateConfig,
      calendarRange: params.calendarRange,
      includeTray: params.includeTray,
    }),
    route.currentView === "kanban"
      ? loadWormholes({
          canWrite: permissions.canWrite,
          spaceId: permissions.spaceId,
          request: params.request,
        })
      : Promise.resolve([]),
  ]);
  return toViewSnapshot({
    route,
    itemsResult,
    kanbanBuckets,
    wormholes,
    calendarState,
    publicCalendarFilter,
    columnIds,
  });
};

export const loadSpaceItemDetail = async (
  params: InvitationReadRequest & {
    user: AuthUser;
    spaceId: string;
    itemId: string;
    occurrenceId?: string | null;
    dateConfig?: DateContext;
    cookieHeader?: string;
    authorizationHeader?: string;
    authority: RequestAuthority | null;
  },
): Promise<{ kind: "ok"; detail: SpaceItemDetail } | Extract<SpacesWorkspaceState, { kind: "notFound" | "accessDenied" }>> => {
  const { t } = spaceMessages.resolve(params.dateConfig?.locale ? [params.dateConfig.locale] : []);
  const space = await spacesService.space.get({ id: params.spaceId });
  if (!space) return { kind: "notFound", title: t.notFound, message: t.spaceNotFound };
  const permissions = await resolvePermissions({ spaceId: space.id, request: params.request });
  if (!permissions) return { kind: "accessDenied", title: t.accessDenied, message: t.spaceAccessDenied };

  const item = await spacesService.item.get({ id: params.itemId, viewer: readerIn(params, params.user.id) });
  if (!item || item.spaceId !== permissions.spaceId) return { kind: "notFound", title: t.notFound, message: t.itemNotFound };
  const recurringDetail = params.occurrenceId
    ? await resolveRecurringDetail({
        item,
        viewer: readerIn(params, params.user.id),
        occurrenceId: params.occurrenceId,
        spaceId: permissions.spaceId,
        dateConfig: params.dateConfig,
      })
    : null;
  if (params.occurrenceId && !recurringDetail) {
    return { kind: "notFound", title: t.notFound, message: t.occurrenceNotFound };
  }
  const detailItem = recurringDetail?.item ?? item;
  const recurringContext = recurringDetail?.context ?? null;
  const commentTarget = {
    itemId: recurringContext?.seriesItemId ?? detailItem.id,
    recurrenceId: recurringContext?.recurrenceId ?? null,
  };

  const [comments, history, work, references, links, attachments, checklist, blockedBy, blocks, invitationContext] = await Promise.all([
    spacesService.comment.list({
      itemId: commentTarget.itemId,
      recurrenceId: commentTarget.recurrenceId,
      reader: readerIn(params, params.user.id),
      pagination: { page: 1, perPage: COMMENT_PAGE_SIZE },
    }),
    loadHistory({ ...params, spaceId: permissions.spaceId, userId: params.user.id, itemId: commentTarget.itemId }),
    detailItem.startsAt || detailItem.endsAt ? Promise.resolve(undefined) : spacesService.item.work.read(detailItem.id),
    spacesService.item.references.list({ itemId: detailItem.id }),
    spacesService.item.links.listWithPreviews({ itemId: detailItem.id, spaceId: permissions.spaceId, mode: "fill" }),
    detailItem.startsAt || detailItem.endsAt ? Promise.resolve([]) : spacesService.item.attachments.list({ itemId: detailItem.id }),
    detailItem.startsAt || detailItem.endsAt ? Promise.resolve([]) : spacesService.item.checklist.list({ itemId: detailItem.id }),
    spacesService.item.dependencies.list({ itemId: detailItem.id }),
    spacesService.item.dependencies.listBlocks({ blockerItemId: detailItem.id }),
    loadInvitationContext({
      ...params,
      spaceId: permissions.spaceId,
      userId: params.user.id,
      canWrite: permissions.canWrite && !(recurringContext && !recurringContext.isOverride),
      item: detailItem,
    }),
  ]);
  return {
    kind: "ok",
    detail: await projectItemDetail({
      invitationContext,
      item: detailItem,
      work,
      comments,
      history,
      commentTarget,
      recurringContext,
      references: await resolveReferenceViews(
        references,
        {
          cookie: params.cookieHeader,
          authorization: params.authorizationHeader,
        },
        params.authority,
      ),
      links,
      attachments,
      checklist,
      blockedBy,
      blocks,
    }),
  };
};

export const loadSpacesWorkspaceState = async (params: WorkspaceRequest): Promise<SpacesWorkspaceState> => {
  const authorized = await authorizeWorkspace(params);
  if (!authorized.ok) return authorized.error;

  // Capture after authorization but before any snapshot reads. Replaying an
  // event already reflected below is harmless; starting after it can miss one.
  const eventCursor = await loadEventCursor(authorized.value.permissions.spaceId);
  const snapshotTime = new Date();
  const snapshotDay = calendar.formatDateKey(snapshotTime, params.dateConfig);
  const context = await loadWorkspaceContext(params, authorized.value);
  if (!context.ok) return context.error;
  const { route, space, publicSpace, permissions, calendarFilter, publicCalendarFilter, columnIds } = context.value;

  const { wormholes, itemsResult, kanbanBuckets, calendarState } = await loadWorkspaceData({
    route,
    space,
    permissions,
    request: { ...params, spaceId: permissions.spaceId },
    calendarFilter,
  });

  const selectedItemDetail = await loadSelectedItemState({
    request: params.request,
    mailIntegrationAvailable: params.mailIntegrationAvailable,
    mailRequest: params.mailRequest,
    selectedItemId: route.selectedItemId,
    canWrite: permissions.canWrite,
    selectedOccurrenceId: route.selectedOccurrenceId,
    itemsResult,
    spaceId: permissions.spaceId,
    userId: params.user.id,
    dateConfig: params.dateConfig,
    cookieHeader: params.cookieHeader,
    authorizationHeader: params.authorizationHeader,
    authority: params.authority,
  });
  const [publicItemsResult, publicKanbanBuckets, publicCalendarItems, publicCalendarTray, publicWormholes] = await Promise.all([
    spacesPublicResources.projectItemListResult(itemsResult, route.filter.groupBy),
    projectKanbanBuckets(kanbanBuckets, columnIds),
    spacesPublicResources.projectCalendarItems(calendarState.calendarItems),
    projectCalendarTray(calendarState.calendarTray),
    spacesPublicResources.projectWormholes(wormholes),
  ]);
  const calendarHourHeight = parseCalendarHourHeight(params.cookieHeader);

  return {
    kind: "ok",
    title: buildWorkspaceTitle(publicSpace, params.dateConfig?.locale),
    currentUserId: params.user.id,
    space: publicSpace,
    settings: route.settings,
    currentView: route.currentView,
    hasOverride: route.hasOverride,
    isAdmin: permissions.isAdmin,
    canWrite: permissions.canWrite,
    query: route.url.searchParams.toString(),
    icalBaseUrl: `${route.url.protocol}//${route.url.host}`,
    eventCursor,
    snapshotDay,
    snapshotAt: snapshotTime.toISOString(),
    itemsResult: publicItemsResult,
    kanbanBuckets: publicKanbanBuckets,
    calendarView: calendarState.calendarView,
    calendarDate: calendarState.calendarDate.toISOString(),
    calendarFilter: publicCalendarFilter,
    calendarRange: serializeRange(calendarState.calendarRange),
    calendarItems: publicCalendarItems,
    ...(calendarState.calendarFirstPicture ? { calendarFirstPicture: calendarState.calendarFirstPicture } : {}),
    ...(calendarHourHeight === undefined ? {} : { calendarHourHeight }),
    calendarTray: publicCalendarTray,
    ...(calendarState.calendarOverdue ? { calendarOverdue: calendarState.calendarOverdue } : {}),
    selectedItemDetail,
    wormholes: publicWormholes,
  };
};
