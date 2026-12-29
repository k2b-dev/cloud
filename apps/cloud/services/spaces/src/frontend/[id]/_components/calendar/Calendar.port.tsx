import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { navigate } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { dates as calendar } from "@k2b/stdlib";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import {
  Button,
  type CalendarCommand,
  type CalendarController,
  type CalendarEvent,
  type CalendarEventRenderContext,
  type CalendarEventTimeChange,
  type CalendarSelectionControls,
  Calendar as CoreCalendar,
  type CalendarView as CoreCalendarView,
  calendarReachesBeforeDay,
  type DropdownItem,
  dialogCore,
  PanelDialog,
  panelDialogOptions,
  useLocale,
} from "@k2b/ui";
import { usePhone, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import type { CalendarItem, SpaceColumn, SpaceItem, SpaceItemTemplate } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { openDialog } from "../../../lib/open-dialog";
import { ChangedMeanwhileError, readResponseError, readSaveError } from "../../../lib/response";
import { spaceMessages, useSpaceMessages } from "../../messages";
import { openTemplateDialog } from "../edit/TemplateDialog";
import { resolveCompletionClaim } from "../shared/claim/claim";
import { confirmCompletion, setItemCompleted } from "../shared/completion";
import { type CreateMenuChoice, calendarTemplateSections } from "../shared/create-menu";
import { createSpaceItem } from "../shared/editItem";
import ItemForm, { type ItemFormData } from "../shared/ItemForm";
import { allDayEnd, allDayStart, instantFromLocalDateTime } from "../shared/item-form/date";
import {
  coverSpacesWrite,
  invalidateSpacesData,
  ownSeriesChangesUnread,
  publishOwnSeriesChange,
  requestSpacesDetailNavigation,
  requestSpacesRouteNavigation,
  type SeriesState,
  subscribeToOwnSeriesChanges,
} from "../workspace/workspace-events";
import { calendarItemColors, isCalendarFlagged, isCalendarTask } from "./colors";
import { countCalendarEvents } from "./count";
import type { CalendarColorBy, CalendarFilter } from "./filter";
import { calendarEventTimes } from "./first-picture";
import { CalendarItemContent } from "./ItemContent";
import { buildCalendarHref, calendarCheckable } from "./links";
import QuickCreate, {
  type CalendarDays,
  type CalendarSlot,
  type QuickCreateDefaults,
  type QuickCreateKind,
  quickCreateDefaults,
  quickCreateKind,
} from "./QuickCreate.port";
import { CALENDAR_DAY_HOURS, countCalendarDays, isScrollingCalendarView } from "./range";
import ScheduleTask from "./ScheduleTask";
import {
  type KnownSeries,
  leftSeries,
  movedSeries,
  seriesAtDrop,
  seriesChanged,
  seriesEntry,
  seriesOf,
  withOwnChange,
} from "./series-move";
import TaskTray from "./TaskTray.port";
import { taskTrayFiltered, taskTrayFilters, taskTrayListHref, taskTrayPlanBlock } from "./tray";
import type { CalendarProps, DrawnCalendarView } from "./types";

/** Spaces never shows the compact mobile month, so its links name the month view. */
const asView = (view: CoreCalendarView): DrawnCalendarView => (view === "mobile-month" ? "month" : view);

const toCalendarEvent = (
  item: CalendarItem,
  columns: SpaceColumn[],
  baseUrl: string,
  view: DrawnCalendarView,
  date: Date,
  filter: CalendarFilter,
  dateConfig?: DateContext,
): CalendarEvent => {
  const { t } = spaceMessages.resolve(dateConfig?.locale ? [dateConfig.locale] : []);
  const isDeadline = isCalendarTask(item);
  const detailItemId = item.isRecurringInstance ? (item.recurringEventId ?? item.id) : item.id;
  const occurrenceId = item.recurrenceId ?? undefined;
  return {
    id: item.id,
    title: item.title,
    description: item.descriptionPreview ?? undefined,
    ...calendarEventTimes(item, dateConfig),
    colorHex: calendarItemColors(item, filter.colorBy, columns).color,
    // a task done in the range stays on its day, struck through (the month and the week load them, mockup v7)
    checked: isDeadline && item.completedAt ? true : calendarCheckable(item) ? false : undefined,
    // The checkbox marker and the flag are visual only, so the accessible name says what they show.
    accessibleDetail:
      [isDeadline ? t.deadline : null, isCalendarFlagged(item) ? `${t.priority}: ${item.priority === "urgent" ? t.urgent : t.high}` : null]
        .filter(Boolean)
        .join(", ") || undefined,
    href: buildCalendarHref(baseUrl, view, date, filter, detailItemId, occurrenceId, dateConfig),
    data: { spaceItemId: detailItemId },
    calendarName: item.spaceName,
    location: item.location ?? undefined,
    meta: isDeadline ? t.deadline : item.spaceName,
    recurrence: item.recurrence
      ? {
          rrule: item.recurrence.rrule,
          exdate: item.recurrence.exdate,
          recurrenceId: item.recurrenceId ?? undefined,
        }
      : item.recurrenceId
        ? { rrule: "", recurrenceId: item.recurrenceId }
        : undefined,
  };
};

type RecurringEditScope = "occurrence" | "future" | "series";

/** What Undo of a single entry's move or length change writes back, and where the entry stood before and after. */
type TimeUndo = {
  eventId: string;
  itemId: string;
  title: string;
  change: "move" | "resize";
  previous:
    | { startsAt: string | null; endsAt: string | null; allDay: boolean; expectedRecurrence: SeriesState }
    | { deadline: string; startsAt: null; endsAt: null; allDay: boolean };
  /** The reason a refused Undo shows when the server gives none. */
  failure: string;
  shown: CalendarEventTimeChange;
  moved: CalendarEventTimeChange;
};

type TimeChange = { event: CalendarEvent; next: CalendarEventTimeChange; change: TimeUndo["change"] };
/** A change of an entry of a series: what the calendar showed when the person took it, their answer, and the series as read then. */
type SeriesChange = {
  entry: CalendarItem;
  items: readonly CalendarItem[];
  known: KnownSeries;
  scope: RecurringEditScope;
  parent: SpaceItem;
};

const sameTimes = (read: { start: string; end: string; allDay: boolean }, times: CalendarEventTimeChange) =>
  new Date(read.start).getTime() === times.start.getTime() &&
  new Date(read.end).getTime() === times.end.getTime() &&
  read.allDay === Boolean(times.allDay);

const isRecurringCalendarEvent = (event: CalendarEvent) => Boolean(event.recurrence?.recurrenceId);

const recurrenceIdFromEvent = (event: CalendarEvent): string | null => {
  const value = event.recurrence?.recurrenceId;
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const normalizeCreatePayload = <T extends ItemFormData>(data: T) => ({
  ...data,
  location: data.location ?? undefined,
  url: data.url ?? undefined,
  priority: data.priority ?? undefined,
  recurrence: data.recurrence ?? undefined,
  estimatedDurationMinutes: data.estimatedDurationMinutes ?? undefined,
});

const createPayloadFromItem = (item: SpaceItem, overrides: Partial<ItemFormData> = {}): ItemFormData => ({
  columnId: overrides.columnId ?? item.columnId,
  title: overrides.title ?? item.title,
  description: overrides.description ?? item.description ?? undefined,
  location: overrides.location ?? item.location ?? undefined,
  url: overrides.url ?? item.url ?? undefined,
  startsAt: overrides.startsAt ?? item.startsAt ?? undefined,
  endsAt: overrides.endsAt ?? item.endsAt ?? undefined,
  allDay: overrides.allDay ?? item.allDay,
  deadline: overrides.deadline ?? item.deadline ?? undefined,
  priority: overrides.priority ?? item.priority ?? undefined,
  // An explicit null turns one generated occurrence into a non-recurring override.
  recurrence: "recurrence" in overrides ? overrides.recurrence : item.recurrence,
  assigneeIds: overrides.assigneeIds ?? item.assignees?.map((assignee) => assignee.id),
  tagIds: overrides.tagIds ?? item.tags?.map((tag) => tag.id),
});

const chooseRecurringEditScope = async (t: ReturnType<typeof useSpaceMessages>): Promise<RecurringEditScope | null> =>
  (await dialogCore.open<RecurringEditScope | null>(
    (close) => (
      <PanelDialog>
        <PanelDialog.Header title={t.editRecurringEvent} subtitle={t.recurrenceChangeHelp} icon="ti ti-repeat" close={() => close(null)} />
        <PanelDialog.Body>
          <div class="flex flex-col gap-2 py-1">
            {[
              ["occurrence", t.thisOccurrence, t.thisOccurrenceHelp, "ti ti-calendar-event"],
              ["future", t.thisAndFuture, t.thisAndFutureHelp, "ti ti-arrow-forward-up"],
              ["series", t.entireSeries, t.entireSeriesHelp, "ti ti-repeat"],
            ].map(([scope, label, description, icon]) => (
              <button
                type="button"
                class="group flex min-h-16 items-center gap-3 rounded-[var(--ui-radius-control)] px-2 py-2 text-left outline-none transition-colors focus-visible:shadow-[var(--ui-focus)]"
                onClick={() => close(scope as RecurringEditScope)}
              >
                <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--ui-radius-control)] bg-[var(--ui-surface-muted)] text-dimmed transition-colors group-hover:text-blue-500 group-focus-visible:text-blue-500">
                  <i class={`${icon} text-base`} />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block text-sm font-medium text-primary">{label}</span>
                  <span class="block text-xs text-dimmed">{description}</span>
                </span>
                <i class="ti ti-chevron-right shrink-0 text-sm text-dimmed opacity-50 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
              </button>
            ))}
          </div>
        </PanelDialog.Body>
        <PanelDialog.Footer>
          <span />
          <Button type="button" variant="secondary" size="sm" onClick={() => close(null)}>
            {t.cancel}
          </Button>
        </PanelDialog.Footer>
      </PanelDialog>
    ),
    panelDialogOptions,
  )) ?? null;

type RouteCount = Pick<CalendarProps, "items" | "columns" | "baseUrl" | "view" | "date" | "filter" | "dateConfig" | "omittedByDay">;

/** The entries a first picture left out on the days from `first` to `last`, both `YYYY-MM-DD` (#4487). */
const omittedOn = (omittedByDay: Record<string, number> | undefined, first: string, last: string) =>
  Object.entries(omittedByDay ?? {}).reduce((sum, [day, count]) => (day >= first && day <= last ? sum + count : sum), 0);

/** The days a day or week view opens on, both `YYYY-MM-DD`. */
const daysOfRoute = (props: Pick<RouteCount, "view" | "date" | "dateConfig">) => {
  const day = calendar.formatDateKey(props.date, props.dateConfig);
  if (props.view === "day") return { first: day, last: day };
  // The calendar's weeks start on Monday unless the date context says otherwise.
  const context = { weekStartsOn: 1 as const, ...props.dateConfig };
  const start = calendar.startOfWeek(props.date, context);
  return { first: calendar.formatDateKey(start, context), last: calendar.formatDateKey(calendar.addDays(start, 6, context), context) };
};

/**
 * Whether an event still takes hours of the first day before it starts, by the rule of the day view's own empty line:
 * with nothing counted, the toolbar then says from when nothing is planned. `first` is the day in view, else the route's.
 */
export const startsBusy = (props: RouteCount, first: string = daysOfRoute(props).first) =>
  isScrollingCalendarView(props.view) &&
  calendarReachesBeforeDay(
    props.items.map((item) => toCalendarEvent(item, props.columns, props.baseUrl, props.view, props.date, props.filter, props.dateConfig)),
    first,
    CALENDAR_DAY_HOURS,
    props.dateConfig,
  );

/**
 * What the calendar counts before its view reports the days it shows, the same on the server and in the browser: the
 * route's day or week, else the month's own days. The page's status row starts from it.
 */
export const countOfRoute = (props: RouteCount, events?: readonly CalendarEvent[]) => {
  if (isScrollingCalendarView(props.view)) {
    const { first, last } = daysOfRoute(props);
    return countCalendarDays(props.items, first, last, props.dateConfig) + omittedOn(props.omittedByDay, first, last);
  }
  if (props.view !== "month") return props.items.length;
  const monthStart = calendar.startOfMonth(props.date, props.dateConfig);
  const firstKey = calendar.formatDateKey(monthStart, props.dateConfig);
  const endKey = calendar.formatDateKey(calendar.addMonths(monthStart, 1, props.dateConfig), props.dateConfig);
  const painted =
    events ??
    props.items.map((item) => toCalendarEvent(item, props.columns, props.baseUrl, props.view, props.date, props.filter, props.dateConfig));
  const lastKey = calendar.formatDateKey(
    calendar.addDays(calendar.addMonths(monthStart, 1, props.dateConfig), -1, props.dateConfig),
    props.dateConfig,
  );
  return countCalendarEvents(painted, firstKey, endKey, props.dateConfig) + omittedOn(props.omittedByDay, firstKey, lastKey);
};

export default function Calendar(props: CalendarProps) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  const [optimisticTimes, setOptimisticTimes] = createSignal<Record<string, CalendarEventTimeChange>>({});
  const [createDialogOpen, setCreateDialogOpen] = createSignal(false);
  const [seriesItemSource, setSeriesItemSource] = createSignal<string | null>(null);
  const [controller, setController] = createSignal<CalendarController | null>(null);
  /** The focus date the scrolling view reports; the URL and other views follow it. */
  const [visibleDate, setVisibleDate] = createSignal<Date | null>(null);
  /** The days the scrolling view shows, for the count of what is in view. */
  const [visibleDays, setVisibleDays] = createSignal<{ first: string; last: string } | null>(null);
  createEffect(
    on(
      [() => props.view, () => props.date.getTime()],
      (current, previous) => {
        // A continuous month keeps counting the last reported rows while a host date waits for its weeks.
        if (
          current[0] === previous?.[0] &&
          ((props.view === "month" && props.range) || props.date.getTime() === untrack(visibleDate)?.getTime())
        )
          return;
        setVisibleDate(null);
        setVisibleDays(null);
      },
      { defer: true },
    ),
  );
  /** The date filters and the view switcher keep: the day the reader scrolled to, else the route's. */
  const shownDate = () => visibleDate() ?? props.date;
  /**
   * The toolbar counts the days in view. Month counts the events painted on its visible week rows, including days
   * outside the focus month; before the first report it counts that month's own days.
   */
  const shownCount = () => {
    const days = visibleDays();
    if (!days) return countOfRoute(props, events());
    const omitted = omittedOn(props.omittedByDay, days.first, days.last);
    if (isScrollingCalendarView(props.view)) return countCalendarDays(props.items, days.first, days.last, props.dateConfig) + omitted;
    if (props.view !== "month") return props.items.length;
    return (
      countCalendarEvents(
        events(),
        days.first,
        calendar.formatDateKey(
          calendar.addDays(calendar.parseCalendarDate(days.last, props.dateConfig), 1, props.dateConfig),
          props.dateConfig,
        ),
        props.dateConfig,
      ) + omitted
    );
  };
  /** Reads the calendar after a change; the entry that was changed then shows what was read, and not where it was dropped. */
  const readChanges = async (eventId?: string): Promise<void> => {
    const shown = eventId === undefined ? undefined : optimisticTimes()[eventId];
    try {
      await invalidateSpacesData();
      if (eventId !== undefined && shown && optimisticTimes()[eventId] === shown) clearOptimisticTime(eventId);
    } catch {
      toast(t.calendarRefreshFailed, { status: "bad", retry: () => void readChanges(eventId) });
    }
  };
  const reconcileAfterWrite = (eventId?: string): void => void readChanges(eventId);
  const readItem = (itemId: string, signal?: AbortSignal) =>
    apiClient[":id"].items[":itemId"].$get({ param: { id: props.space.id, itemId } }, { init: { signal } });
  const seriesItemQuery = query.create<string | null, { source: string; item: SpaceItem }, { cursor: string | null }>({
    source: seriesItemSource,
    enabled: () => seriesItemSource() !== null,
    load: async (itemId, { abortSignal }) => {
      if (!itemId) throw new Error(t.recurringSeriesMissing);
      const response = await readItem(itemId, abortSignal);
      if (!response.ok) throw new Error(await readResponseError(response, t.eventLoadFailed));
      return { source: itemId, item: await response.json() };
    },
  });
  /** What each entry was drawn from, by the entry's `data`, which stays the same one while a person drags it. */
  const drawnFrom = new WeakMap<object, { item: CalendarItem; items: readonly CalendarItem[] }>();
  const knownSeries = new WeakMap<CalendarItem, KnownSeries>();
  const knowSeries = (item: CalendarItem): KnownSeries => {
    const known =
      knownSeries.get(item) ??
      ownSeriesChangesUnread().reduce<KnownSeries>((state, change) => withOwnChange(item, state, change, props.dateConfig), {
        drawn: item.recurrence,
        saved: item.recurrence,
      });
    knownSeries.set(item, known);
    return known;
  };
  const toEvent = (item: CalendarItem) => {
    const event = toCalendarEvent(item, props.columns, props.baseUrl, props.view, props.date, props.filter, props.dateConfig);
    if (event.data) drawnFrom.set(event.data, { item, items: props.items });
    knowSeries(item);
    return event;
  };
  /** The whole list of a day the first picture cut, for its "+N" (#4487). */
  const loadDay = createMemo(() => {
    const load = props.loadDay;
    return load ? (day: string, signal: AbortSignal) => load(day, signal).then((items) => items.map(toEvent)) : undefined;
  });
  const events = () =>
    props.items.map((item) => {
      const event = toEvent(item);
      const optimistic = optimisticTimes()[item.id];
      return optimistic ? { ...event, start: optimistic.start, end: optimistic.end, allDay: optimistic.allDay } : event;
    });
  const itemsById = createMemo(() => new Map(props.items.map((item) => [item.id, item])));
  const renderEvent = (event: CalendarEvent, context: CalendarEventRenderContext) => {
    const item = itemsById().get(event.id);
    if (!item) return undefined;
    return (
      <CalendarItemContent
        event={event}
        context={context}
        task={isCalendarTask(item)}
        flag={isCalendarFlagged(item) ? { label: item.priority === "urgent" ? t.urgent : t.high, high: item.priority === "high" } : null}
        extra={calendarItemColors(item, props.filter.colorBy, props.columns).extra}
        month={props.view === "month" && !context.timeline}
      />
    );
  };
  const clearOptimisticTime = (eventId: string) => {
    const current = optimisticTimes();
    if (!(eventId in current)) return;
    const next = { ...current };
    delete next[eventId];
    setOptimisticTimes(next);
  };
  let previousItems = props.items;
  createEffect(() => {
    const items = props.items;
    const itemsChanged = items !== previousItems;
    previousItems = items;
    const current = optimisticTimes();
    if (!itemsChanged) return;
    const settled = Object.entries(current).filter(([eventId, optimistic]) => {
      const item = items.find((candidate) => candidate.id === eventId);
      return (
        !item ||
        (new Date(calendarEventTimes(item, props.dateConfig).start).getTime() === optimistic.start.getTime() &&
          new Date(calendarEventTimes(item, props.dateConfig).end).getTime() === optimistic.end.getTime() &&
          calendarEventTimes(item, props.dateConfig).allDay === Boolean(optimistic.allDay))
      );
    });
    if (settled.length === 0) return;
    const next = { ...current };
    for (const [eventId] of settled) delete next[eventId];
    setOptimisticTimes(next);
  });
  const navigateRoute = (href: string, options: { replace?: boolean } = {}) => {
    if (props.onRouteChange) return props.onRouteChange(href, options);
    requestSpacesRouteNavigation(href, { ...options, scroll: "preserve" });
  };
  const setFilter = (patch: Partial<CalendarFilter>) => {
    void navigateRoute(
      buildCalendarHref(props.baseUrl, props.view, shownDate(), { ...props.filter, ...patch }, undefined, undefined, props.dateConfig),
      { replace: true },
    );
  };
  // Another color re-colors the same items, so an open item stays open; a filter change starts without one.
  const setColorBy = (colorBy: CalendarColorBy) => {
    const selection = new URL(window.location.href).searchParams;
    const item = selection.get("item") ?? undefined;
    const occurrence = selection.get("occurrence") ?? undefined;
    void navigateRoute(
      buildCalendarHref(props.baseUrl, props.view, shownDate(), { ...props.filter, colorBy }, item, occurrence, props.dateConfig),
      { replace: true },
    );
  };
  // The page's filter bar and colour menu change the calendar through its own route, which keeps the scrolled day;
  // the head's create menu creates on the selected days, or on the day the calendar shows, as its toolbar did.
  /** The month's selected days: another view opens at the first of them, as the calendar's own view links did. */
  const [selectedStart, setSelectedStart] = createSignal<Date | null>(null);
  const setView = (view: DrawnCalendarView) =>
    void navigateRoute(
      buildCalendarHref(props.baseUrl, view, selectedStart() ?? shownDate(), props.filter, undefined, undefined, props.dateConfig),
    );
  props.onControls?.({
    setFilter,
    setColorBy,
    setView,
    choose: (choice) => chooseFromToolbar(choice),
    complete: (itemId, completed) => completeItem(itemId, completed),
  });
  createEffect(() => {
    const count = shownCount();
    props.onShownCount?.(count, count === 0 && startsBusy(props, visibleDays()?.first));
  });
  // The day and week views keep the URL on the day the reader scrolled to, so an item opens on the URL as it stands.
  const selectEvent = (event: CalendarEvent) => {
    if (event.href) requestSpacesDetailNavigation(event.href, { scroll: "preserve" });
  };
  const loadSeriesItem = async (itemId: string) => {
    setSeriesItemSource(itemId);
    await seriesItemQuery.refresh();
    const snapshot = seriesItemQuery.data();
    if (snapshot?.source === itemId && !seriesItemQuery.stale()) return snapshot.item;
    throw seriesItemQuery.error() ?? new Error(t.eventLoadFailed);
  };
  const createItem = async (data: ItemFormData & { recurringEventId?: string; recurrenceId?: string }) => {
    const res = await apiClient[":id"].items.$post({
      param: { id: props.space.id },
      json: normalizeCreatePayload(data),
    });
    if (!res.ok) throw new Error(await readResponseError(res, t.eventCreateFailed));
  };
  /** Why a new time was not saved. The entry goes back to its place, and the calendar reads the current repetition. */
  const timeError = (response: Parameters<typeof readSaveError>[0], failed: string) =>
    readSaveError(response, { changed: { RECURRENCE_CONFLICT: t.repetitionChangedNotMoved }, failed });
  const patchItemTime = async (
    itemId: string,
    data: { startsAt?: string; endsAt?: string; allDay?: boolean; expectedRecurrence?: SeriesState },
  ) => {
    const res = await apiClient[":id"].items[":itemId"].$patch({
      param: { id: props.space.id, itemId },
      json: data,
    });
    if (!res.ok) throw await timeError(res, t.eventUpdateFailed);
    return res.json();
  };
  const updateRecurringOccurrence = async (
    event: CalendarEvent,
    parent: SpaceItem,
    recurrenceId: string,
    next: CalendarEventTimeChange,
  ) => {
    const time = {
      startsAt: next.start.toISOString(),
      endsAt: next.end.toISOString(),
      allDay: next.allDay ?? false,
    };
    if (event.id !== `${parent.id}:${recurrenceId}`) {
      await patchItemTime(event.id, time);
      return;
    }
    await createItem({
      ...createPayloadFromItem(parent, { ...time, recurrence: null }),
      recurringEventId: parent.id,
      recurrenceId,
    });
  };
  const splitRecurringSeries = async (parent: SpaceItem, recurrenceId: string, next: CalendarEventTimeChange) => {
    const res = await apiClient[":id"].items[":itemId"].recurrence.split.$post({
      param: { id: props.space.id, itemId: parent.id },
      json: {
        recurrenceId,
        startsAt: next.start.toISOString(),
        endsAt: next.end.toISOString(),
        allDay: next.allDay ?? false,
      },
    });
    if (!res.ok) throw new Error(await readResponseError(res, t.recurringEventUpdateFailed));
  };
  const readChanged = async (itemId: string) => {
    const response = await readItem(itemId);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(await readResponseError(response, t.eventLoadFailed));
    return response.json();
  };
  /** Whether the series still makes the event of this date itself. Somebody may have changed or deleted it on its own. */
  const seriesRepeatsOn = async (itemId: string, recurrenceId: string) => {
    const response = await apiClient[":id"].items[":itemId"].detail.$get({
      param: { id: props.space.id, itemId },
      query: { recurrence_id: recurrenceId },
    });
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(await readResponseError(response, t.eventLoadFailed));
    return (await response.json()).recurringContext?.isOverride === false;
  };
  /** The one way a change of a series is saved, whether an entry was dragged, stretched or moved by keys. */
  const applyRecurringTimeChange = async ({ event, series, next, change }: TimeChange & { series: SeriesChange }): Promise<boolean> => {
    const { entry, items, known, parent, scope } = series;
    const recurrenceId = recurrenceIdFromEvent(event);
    if (!recurrenceId) return false;
    const changedMeanwhile = () => new Error(t.repetitionChangedNotMoved);

    if (scope !== "occurrence" && known.saved) {
      const repeats = (date: string) => seriesRepeatsOn(parent.id, date);
      if (await leftSeries({ entry, items, known, series: parent, read: readChanged, repeats, dateConfig: props.dateConfig }))
        throw changedMeanwhile();
    }
    if (scope === "series") {
      const shown = { start: new Date(event.start), end: new Date(event.end ?? event.start) };
      const moved = movedSeries({ entry, known, series: parent, shown, next, change, dateConfig: props.dateConfig });
      if (!moved) throw changedMeanwhile();
      publishOwnSeriesChange(parent.id, known.saved, seriesOf(await patchItemTime(parent.id, moved)));
      return true;
    }
    try {
      if (scope === "occurrence") await updateRecurringOccurrence(event, parent, recurrenceId, next);
      else await splitRecurringSeries(parent, recurrenceId, next);
    } catch (error) {
      throw seriesChanged(known, parent, props.dateConfig) ? changedMeanwhile() : error;
    }
    return true;
  };
  /**
   * Where a moved deadline lands: an hour of the day or week view gives it that time; the all-day row makes it a
   * date. A month day keeps a date a date and a timed deadline its time of day on the new date.
   */
  const movedDeadline = (deadline: string, next: CalendarEventTimeChange): string => {
    if (!next.allDay) return next.start.toISOString();
    const day = calendar.formatDateKey(next.start, props.dateConfig);
    if (isDateOnlyDeadline(deadline) || isScrollingCalendarView(props.view)) return day;
    return instantFromLocalDateTime(day, calendar.formatTime(deadline, props.dateConfig), props.dateConfig);
  };
  /** Shows an entry at these times until the calendar has read them back. */
  const showTimes = (eventId: string, times: CalendarEventTimeChange) => setOptimisticTimes({ ...optimisticTimes(), [eventId]: times });
  /** The Undo toasts that stand, by entry, with the times the entry has after its change. */
  const undoable = new Map<string, { toast: string; moved: CalendarEventTimeChange }>();
  // A change made elsewhere after a move or a length change makes its Undo stale: its toast goes once the calendar
  // reads other times for the entry than the ones it was given.
  createEffect(() => {
    const items = props.items;
    const showing = optimisticTimes();
    for (const [eventId, offer] of undoable) {
      const item = eventId in showing ? undefined : items.find((candidate) => candidate.id === eventId);
      if (!item || sameTimes(calendarEventTimes(item, props.dateConfig), offer.moved)) continue;
      toast.dismiss(offer.toast);
      undoable.delete(eventId);
    }
  });
  onMount(() =>
    onCleanup(
      subscribeToOwnSeriesChanges((change) => {
        for (const item of props.items) knownSeries.set(item, withOwnChange(item, knowSeries(item), change, props.dateConfig));
        // Undo is for a single entry, which this person has made a series of.
        const offer = change.now && undoable.get(change.itemId);
        if (!offer) return;
        toast.dismiss(offer.toast);
        undoable.delete(change.itemId);
      }),
    ),
  );
  /**
   * Confirms a single entry's new place or length with Undo (#921), which writes the previous times back through the
   * same change of the item and shows the entry where it was at once. A failed Undo puts the entry back where it was
   * moved and says why, with Retry. A change to a recurring series offers no Undo.
   */
  const offerUndo = (undo: TimeUndo) => {
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      undoable.delete(undo.eventId);
      showTimes(undo.eventId, undo.shown);
      try {
        const res = await apiClient[":id"].items[":itemId"].$patch({
          param: { id: props.space.id, itemId: undo.itemId },
          json: undo.previous,
        });
        if (!res.ok) throw await timeError(res, undo.failure);
        reconcileAfterWrite(undo.eventId);
      } catch (error) {
        if (error instanceof ChangedMeanwhileError) {
          // It is a series by now, which Undo of a single entry must not move. Trying again would not change that.
          clearOptimisticTime(undo.eventId);
          toast(error.message, { status: "bad" });
          reconcileAfterWrite();
          return;
        }
        showTimes(undo.eventId, undo.moved);
        toast(error instanceof Error ? error.message : String(error), { status: "bad", retry: () => void run() });
      } finally {
        running = false;
      }
    };
    const message = undo.change === "move" ? t.entryMoved({ item: undo.title }) : t.entryResized({ item: undo.title });
    undoable.set(undo.eventId, { toast: toast(message, { status: "ok", undo: () => void run() }), moved: undo.moved });
  };
  const updateEventTime = mutations.create<
    false | "saved" | "read",
    TimeChange & { sourceItem: CalendarItem | undefined; series?: SeriesChange },
    { eventId: string; undo?: TimeUndo }
  >({
    onBefore: ({ event, sourceItem, next, change }) => {
      const deadline = sourceItem?.deadline && !sourceItem.startsAt ? movedDeadline(sourceItem.deadline, next) : null;
      const optimistic = deadline
        ? isDateOnlyDeadline(deadline)
          ? { start: new Date(allDayStart(deadline, props.dateConfig)), end: new Date(allDayEnd(deadline, props.dateConfig)), allDay: true }
          : { start: new Date(deadline), end: new Date(deadline), allDay: next.allDay ?? false }
        : next;
      showTimes(event.id, optimistic);
      // Undo is for a single entry: a recurring one changes an occurrence, the series, or splits it.
      const undo: TimeUndo | undefined =
        sourceItem && !isRecurringCalendarEvent(event)
          ? {
              eventId: event.id,
              itemId: event.data?.spaceItemId ?? event.id,
              title: sourceItem.title,
              change,
              previous:
                sourceItem.deadline && !sourceItem.startsAt
                  ? { deadline: sourceItem.deadline, startsAt: null, endsAt: null, allDay: sourceItem.allDay }
                  : {
                      startsAt: sourceItem.startsAt,
                      endsAt: sourceItem.endsAt,
                      allDay: sourceItem.allDay,
                      expectedRecurrence: knowSeries(sourceItem).saved,
                    },
              failure: deadline ? t.deadlineUpdateFailed : t.eventTimeUpdateFailed,
              shown: { start: new Date(event.start), end: new Date(event.end ?? event.start), allDay: event.allDay ?? false },
              moved: optimistic,
            }
          : undefined;
      return { eventId: event.id, undo };
    },
    mutation: async ({ event, sourceItem, next, change, series }) => {
      if (sourceItem?.deadline && !sourceItem.startsAt) {
        const itemId = event.data?.spaceItemId ?? event.id;
        const res = await apiClient[":id"].items[":itemId"].$patch({
          param: { id: props.space.id, itemId },
          json: { deadline: movedDeadline(sourceItem.deadline, next), startsAt: null, endsAt: null, allDay: false },
        });
        if (!res.ok) throw new Error(await readResponseError(res, t.deadlineUpdateFailed));
        return "saved";
      }
      if (isRecurringCalendarEvent(event)) {
        if (!series || !(await applyRecurringTimeChange({ event, next, change, series }))) return false;
        // The entries belong to another event or series now, so none can be taken before the calendar has read them.
        if (series.scope === "series") return "saved";
        await readChanges(event.id);
        return "read";
      }
      // A task planned into a time slot keeps its deadline when its slot moves.
      const itemId = event.data?.spaceItemId ?? event.id;
      const res = await apiClient[":id"].items[":itemId"].$patch({
        param: { id: props.space.id, itemId },
        json: {
          startsAt: next.start.toISOString(),
          endsAt: next.end.toISOString(),
          allDay: next.allDay ?? false,
          // Moving a single entry must not move a series that someone made of it meanwhile.
          ...(sourceItem ? { expectedRecurrence: knowSeries(sourceItem).saved } : {}),
        },
      });
      if (!res.ok) throw await timeError(res, t.eventTimeUpdateFailed);
      return "saved";
    },
    onSuccess: (changed, context) => {
      if (!changed) {
        if (context) clearOptimisticTime(context.eventId);
        return;
      }
      // The entry already sits where it was dropped; a single one is confirmed with Undo.
      if (context?.undo) offerUndo(context.undo);
      if (changed === "saved") reconcileAfterWrite(context?.eventId);
    },
    onError: (error, context) => {
      if (context) clearOptimisticTime(context.eventId);
      toast(error.message, { status: "bad" });
      const confirmState = (): void =>
        void invalidateSpacesData().catch(() => toast(t.eventStateUnconfirmed, { status: "bad", retry: confirmState }));
      confirmState();
    },
  });
  let updateSubmitting = false;
  const updateTime = async (event: CalendarEvent, next: CalendarEventTimeChange, change: TimeUndo["change"]) => {
    if (updateSubmitting || updateEventTime.loading()) return;
    updateSubmitting = true;
    try {
      // As the person took the entry: a live update since then, or while the question is open, does not count as seen.
      const taken = event.data && drawnFrom.get(event.data);
      let series: SeriesChange | undefined;
      if (taken && isRecurringCalendarEvent(event)) {
        const seriesId = taken.item.recurringEventId ?? event.data?.spaceItemId ?? event.id;
        let known = knowSeries(seriesEntry(taken.item, taken.items) ?? taken.item);
        // The calendar does not say when the series starts, so the series itself does, before the question opens.
        if (known.saved ? !known.saved.dtstart : !known.drawn) {
          const drawn = seriesAtDrop(known.drawn, await loadSeriesItem(seriesId), props.dateConfig);
          known = { drawn, saved: drawn };
        }
        const scope = await chooseRecurringEditScope(t);
        if (!scope) return;
        series = { entry: taken.item, items: taken.items, known, scope, parent: await loadSeriesItem(seriesId) };
      }
      const saved = updateEventTime.mutate({ event, sourceItem: taken?.item, next, change, series });
      coverSpacesWrite(saved);
      await saved;
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { status: "bad" });
    } finally {
      updateSubmitting = false;
    }
  };
  /**
   * A drag with Alt (Option) copies an entry (#922): the copy is a new item with the entry's fields at the drop, made
   * through the same create as the create dialog. A deadline lands as a move would place it. A copy of a recurring
   * entry is one entry, without the series. The entry itself stays; the copy shows with the refresh.
   */
  let copySubmitting = false;
  const copyEntry = async (event: CalendarEvent, next: CalendarEventTimeChange) => {
    if (copySubmitting) return;
    copySubmitting = true;
    try {
      const item = await loadSeriesItem(event.data?.spaceItemId ?? event.id);
      const data = createPayloadFromItem(
        item,
        item.deadline && !item.startsAt
          ? { deadline: movedDeadline(item.deadline, next), recurrence: null }
          : { startsAt: next.start.toISOString(), endsAt: next.end.toISOString(), allDay: next.allDay ?? false, recurrence: null },
      );
      const res = await apiClient[":id"].items.$post({ param: { id: props.space.id }, json: normalizeCreatePayload(data) });
      if (!res.ok) throw new Error(await readResponseError(res, t.entryCopyFailed));
      toast(t.entryCopied({ item: item.title }), { status: "ok" });
      reconcileAfterWrite();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { status: "bad" });
    } finally {
      copySubmitting = false;
    }
  };
  /** Status and tags a new item takes from the filter, so it shows in the calendar it was created in. */
  const filterDefaults = () => ({
    tagIds: props.filter.tagIds,
    columnId: props.filter.columnIds.length === 1 ? props.filter.columnIds[0] : undefined,
  });
  const announceCreated = (item: SpaceItem) => {
    toast(item.startsAt && item.endsAt ? t.eventCreated : t.taskCreated, { status: "ok" });
    reconcileAfterWrite();
  };
  const openCreateDialog = async (defaults: QuickCreateDefaults, full = false) => {
    if (createDialogOpen()) return;
    setCreateDialogOpen(true);
    const space = props.space;
    try {
      // The dialog stays open until the create answers, so a failure shows in it with the input still there.
      const item = await openDialog<SpaceItem | null>(locale(), (close) => (
        <ItemForm
          space={space}
          columns={props.columns}
          tags={props.tags}
          templates={props.templates}
          quickCreate={!full}
          defaults={{ ...filterDefaults(), ...defaults }}
          onSubmit={async (data, signal) => close(await createSpaceItem(space.id, data, t.createItemFailed, signal))}
          onCancel={() => close(null)}
          dateConfig={props.dateConfig}
        />
      ));
      if (item) announceCreated(item);
    } finally {
      setCreateDialogOpen(false);
    }
  };
  const createEventFromSlot = (slot: CalendarEventTimeChange, title?: string) =>
    openCreateDialog({
      type: "event",
      startsAt: slot.start.toISOString(),
      endsAt: slot.end.toISOString(),
      allDay: slot.allDay ?? false,
      title,
    });
  /** The days of a range: an all-day range ends at the midnight after its last day, a time slot on its own end. */
  const daysOf = (range: CalendarEventTimeChange): CalendarDays => ({
    first: calendar.formatDateKey(range.start, props.dateConfig),
    last: calendar.formatDateKey(
      range.allDay === false
        ? new Date(Math.max(range.start.getTime(), range.end.getTime() - 1))
        : calendar.addDays(range.end, -1, props.dateConfig),
      props.dateConfig,
    ),
  });
  /** One selected day gets an event at nine; several get one all-day event over all of them. */
  const createOnDays = (days: CalendarDays, title?: string) =>
    openCreateDialog({ ...quickCreateDefaults(quickCreateKind(undefined, days), days, props.dateConfig), title });
  /**
   * The day menu creates through the quick create at the days. Without write access it keeps the calendar's own
   * entries, Open day and Open week.
   */
  const selectionMenu = (range: CalendarEventTimeChange, controls: CalendarSelectionControls): DropdownItem[] =>
    props.canWrite ? createMenu(range, controls) : [];
  const createMenu = (range: CalendarEventTimeChange, controls: CalendarSelectionControls): DropdownItem[] => [
    // New event creates as N and the toolbar do: at nine on one day, all day over several.
    { label: t.newEvent, icon: "ti ti-calendar-plus", action: () => controls.quickCreate() },
    { label: t.newAllDayEvent, icon: "ti ti-sun", action: () => controls.quickCreate("allday" satisfies QuickCreateKind) },
    { label: t.newTaskWithDeadline, icon: "ti ti-square-check", action: () => controls.quickCreate("task" satisfies QuickCreateKind) },
    // A template takes the selected days; the template fills in the rest.
    ...calendarTemplateSections(props.templates ?? [], t, locale(), (template) => void createFromTemplate(template, daysOf(range))),
  ];
  /**
   * A template opens the dialog with it chosen. Selected days or a time slot keep their date and time; without one the
   * template proposes its own dates.
   */
  const createFromTemplate = (template: SpaceItemTemplate, days?: CalendarDays, time?: CalendarSlot) => {
    if (!days) return openCreateDialog({ type: template.kind, templateId: template.id });
    const kind: QuickCreateKind = template.kind === "task" ? "task" : template.allDay && !time ? "allday" : "event";
    return openCreateDialog({ ...quickCreateDefaults(kind, days, props.dateConfig, time), templateId: template.id });
  };
  /** On the phone the month and the week show their own days; the calendar's grid behind them is hidden and stands elsewhere. */
  const phone = usePhone();
  const gridHidden = () => phone() && (props.view === "month" || props.view === "week");
  /** The calendar's selection or slot the toolbar's "+" creates at, if the view has one; on the phone the chosen day. */
  const toolbarTarget = () => {
    if (gridHidden()) {
      const day = calendar.formatDateKey(props.date, props.dateConfig);
      return { days: { first: day, last: day }, time: undefined };
    }
    const target = isScrollingCalendarView(props.view) || props.view === "month" ? controller()?.createTarget() : undefined;
    if (!target) return undefined;
    return {
      days: daysOf(target),
      time: target.allDay ? undefined : { start: target.start.toISOString(), end: target.end.toISOString() },
    };
  };
  const createTaskWithDeadline = () => {
    const target = toolbarTarget();
    if (!target) return createTaskInDialog();
    return openCreateDialog(quickCreateDefaults("task", target.days, props.dateConfig, target.time));
  };
  const chooseFromToolbar = (choice: CreateMenuChoice) => {
    if (choice.type === "blank") void (choice.kind === "event" ? createNewEvent(choice.title) : createTaskWithDeadline());
    else if (choice.type === "template") {
      const target = toolbarTarget();
      void createFromTemplate(choice.template, target?.days, target?.time);
    } else
      void openTemplateDialog({
        spaceId: props.space.id,
        kind: choice.kind,
        tags: props.tags,
        templates: props.templates ?? [],
        dateConfig: props.dateConfig,
        locale: locale(),
      }).then((saved) => saved && reconcileAfterWrite());
  };
  const creatingEvent = createDialogOpen;
  /**
   * New event creates on the selected days of the month view, else on today while it shows, else on the 1st of the
   * month in view; in the day and week views at the selected slot or day, else today at the next full hour while today
   * shows, else at nine on the first shown day; otherwise, and on the phone's month and week, at nine on the shown date.
   */
  /** `title` comes from a menu search no template matched. */
  const createNewEvent = (title?: string) => {
    const target =
      !gridHidden() && (isScrollingCalendarView(props.view) || props.view === "month") ? controller()?.createTarget() : undefined;
    if (target && !target.allDay) return createEventFromSlot(target, title);
    const days = target ? daysOf(target) : null;
    const date = calendar.formatDateKey(props.date, props.dateConfig);
    return createOnDays(days ?? { first: date, last: date }, title);
  };

  /**
   * Checks off a task from the calendar; the reader's own claim goes with it, and someone else's is taken over only
   * after a confirmation, as in the task row. A refused or declined change rejects, so the calendar puts the box back.
   */
  const checkItem = (event: CalendarEvent, completed: boolean) => completeItem(event.data?.spaceItemId ?? event.id, completed);
  /** The grid's box and the phone agenda's tick complete and reopen through this one path. */
  const completeItem = async (itemId: string, completed: boolean) => {
    const failed = (error: unknown) => {
      toast(error instanceof Error ? error.message : t.updateFailed, { status: "bad" });
      reconcileAfterWrite();
      return error;
    };
    let previous: SpaceItem;
    try {
      const response = await readItem(itemId);
      if (!response.ok) throw new Error(await readResponseError(response, t.updateFailed));
      previous = await response.json();
    } catch (error) {
      throw failed(error);
    }
    const claim = props.currentUserId ? await resolveCompletionClaim(previous.claim, props.currentUserId, completed, t) : {};
    if (!claim) throw new Error("declined");
    let changed: SpaceItem;
    try {
      changed = await setItemCompleted({ spaceId: props.space.id, itemId, completed, ...claim }, t.updateFailed);
    } catch (error) {
      throw failed(error);
    }
    // The toast confirms it and offers Undo; the month and the week keep the task struck through, the day lets it go.
    confirmCompletion({ spaceId: props.space.id, previous, changed, currentUserId: props.currentUserId }, t, toast);
    reconcileAfterWrite();
  };

  /** Why the task cannot be planned as the server has it now, or null when it can or the read fails. */
  const readPlanBlock = async (itemId: string) => {
    try {
      const response = await readItem(itemId);
      return response.ok ? taskTrayPlanBlock(await response.json()) : null;
    } catch {
      return null;
    }
  };
  /** Plans a task from the row below the day into the free time it was dropped on; its deadline stays. */
  let planFailure: string | undefined;
  const scheduleItem = async (item: SpaceItem, slot: CalendarEventTimeChange) => {
    // A new try answers the last one: its error never stands beside this one's outcome.
    if (planFailure) toast.dismiss(planFailure);
    planFailure = undefined;
    try {
      await patchItemTime(item.id, { startsAt: slot.start.toISOString(), endsAt: slot.end.toISOString(), allDay: false });
    } catch (error) {
      // A claim or an estimate set since the row was read refuses the plan: the task as it is now says which, and the
      // toast says what to do first; the row then shows the same reason (#1701).
      const block = await readPlanBlock(item.id);
      const refusal = block === "claimed" ? t.taskPlanClaimed : block === "estimated" ? t.taskPlanEstimated : undefined;
      planFailure = toast(refusal?.({ title: item.title }) ?? (error instanceof Error ? error.message : t.eventTimeUpdateFailed), {
        status: "bad",
      });
      if (block) reconcileAfterWrite();
      return false;
    }
    const day = new Intl.DateTimeFormat(props.dateConfig?.locale ?? "en", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: props.dateConfig?.timeZone,
    }).format(slot.start);
    const time = (date: Date) => calendar.formatTime(date, props.dateConfig);
    toast(t.taskScheduled({ title: item.title, when: `${day}, ${time(slot.start)}–${time(slot.end)}` }), { status: "ok" });
    reconcileAfterWrite();
    return true;
  };

  /** The year view has no quick create, so a task opens in the full dialog on the shown date, as New event does. */
  const createTaskInDialog = () => {
    const day = calendar.formatDateKey(props.date, props.dateConfig);
    return openCreateDialog(quickCreateDefaults("task", { first: day, last: day }, props.dateConfig));
  };
  // The calendar's shortcuts and the two of Spaces, published as commands of this page for the keys, the command
  // palette, and the help; the calendar's shortcuts dialog lists the same ones.
  const spacesCommands = createMemo((): CalendarCommand[] =>
    props.canWrite
      ? [
          {
            id: "spaces.calendar.new-event",
            label: t.newEvent,
            description: t.newEventShortcutDescription,
            shortcut: "n",
            icon: "ti ti-calendar-plus",
            run: () => (props.view === "year" || gridHidden() ? void createNewEvent() : controller()?.quickCreate()),
          },
          {
            id: "spaces.calendar.new-task",
            label: t.newTaskWithDeadline,
            description: t.newTaskShortcutDescription,
            shortcut: "shift+n",
            icon: "ti ti-square-check",
            run: () =>
              props.view === "year" || gridHidden()
                ? void createTaskInDialog()
                : controller()?.quickCreate("task" satisfies QuickCreateKind),
          },
        ]
      : [],
  );
  const [commands, setCommands] = createSignal<readonly CalendarCommand[]>([]);
  createEffect(() => {
    for (const command of commands())
      onCleanup(
        registerContextAwareCommand({
          id: command.id,
          title: command.label,
          description: command.description ?? command.label,
          icon: command.icon,
          shortcut: command.shortcut,
          action: () => command.run(),
        }),
      );
  });

  // The domain port owns quick create and tray markup inside the existing v1 calendar engine.
  return (
    <div class="sp-cal-main flex min-h-0 flex-1 flex-col" data-port>
      {/* While a drag is saved, an entry is only a link. The browser would drag that, and Safari then loses the next press. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: nothing to operate; it only stops the browser's own drag. */}
      <div class="sp-cal-engine" onDragStart={(event) => updateEventTime.loading() && event.preventDefault()}>
        <CoreCalendar
          view={props.view}
          date={props.date}
          events={events()}
          startHour={8}
          endHour={20}
          dayHours={CALENDAR_DAY_HOURS}
          range={props.range}
          omittedByDay={props.omittedByDay}
          loadDay={loadDay()}
          onLoadEarlier={props.onLoadEarlier}
          onLoadLater={props.onLoadLater}
          onVisibleDateChange={(first, last, focus) => {
            setVisibleDays({
              first: calendar.formatDateKey(first, props.dateConfig),
              last: calendar.formatDateKey(last, props.dateConfig),
            });
            setVisibleDate(focus);
            // Reload and other views open at the scrolling view's focus date.
            const url = new URL(window.location.href);
            const day = calendar.formatDateKey(focus, props.dateConfig);
            if (url.searchParams.get("cd") === day) return;
            url.searchParams.set("cd", day);
            const href = `${url.pathname}${url.search}${url.hash}`;
            if (props.onFollowHref) props.onFollowHref(href);
            else navigate(href, { replace: true, scroll: "manual", viewTransition: false });
          }}
          onEventCheck={props.canWrite ? (event, checked) => checkItem(event, checked) : undefined}
          commands={spacesCommands()}
          onCommandsChange={setCommands}
          controller={(next) => {
            setController(next);
            props.controller?.(next);
          }}
          shortcutsButton={false}
          withWeekNumbers
          // The page names the view in its own menu ("Month ▾") beside the filters, as the approved mockup v7 draws it.
          viewSwitcher={false}
          dateConfig={props.dateConfig}
          getViewHref={(view) =>
            buildCalendarHref(props.baseUrl, asView(view), shownDate(), props.filter, undefined, undefined, props.dateConfig)
          }
          getDateHref={(date, view) =>
            buildCalendarHref(props.baseUrl, asView(view), date, props.filter, undefined, undefined, props.dateConfig)
          }
          getEventHref={(event) => event.href}
          renderEvent={renderEvent}
          selectedEventId={props.selectedItemId}
          onNavigateHref={props.onNavigateHref}
          onPrefetch={props.onPrefetch}
          navigationPending={props.navigationPending}
          onEventActivate={selectEvent}
          onEventDrop={props.canWrite && !updateEventTime.loading() ? (event, next) => void updateTime(event, next, "move") : undefined}
          onEventResize={props.canWrite && !updateEventTime.loading() ? (event, next) => void updateTime(event, next, "resize") : undefined}
          onEventCopy={props.canWrite ? (event, next) => void copyEntry(event, next) : undefined}
          onSlotActivate={
            props.canWrite && !creatingEvent() && (props.view === "day" || props.view === "week")
              ? (slot) => void createEventFromSlot(slot)
              : undefined
          }
          selectionMenu={selectionMenu}
          onSelectionChange={(range) => setSelectedStart(range?.start ?? null)}
          toolbarContent={props.toolbarContent}
          renderQuickCreate={
            props.canWrite
              ? (range, { create, close }) => (
                  <QuickCreate
                    spaceId={props.space.id}
                    days={daysOf(range)}
                    time={range.allDay ? undefined : { start: range.start.toISOString(), end: range.end.toISOString() }}
                    kind={quickCreateKind(create, daysOf(range))}
                    dateConfig={props.dateConfig}
                    defaults={filterDefaults()}
                    columnId={filterDefaults().columnId ?? props.columns[0]?.id ?? ""}
                    templates={props.templates}
                    onCreateTemplate={(kind) => {
                      close();
                      chooseFromToolbar({ type: "create-template", kind });
                    }}
                    onCreated={(item) => {
                      close();
                      announceCreated(item);
                    }}
                    onMoreOptions={(defaults) => {
                      close();
                      void openCreateDialog(defaults, true);
                    }}
                  />
                )
              : undefined
          }
        />
      </div>
      {/* A day has no place for overdue and undated tasks, so they wait in a row below it. */}
      <Show when={props.view === "day" && taskTrayFilters(props.filter)}>
        <TaskTray
          spaceId={props.space.id}
          tray={props.tray ?? null}
          filtered={taskTrayFiltered(props.filter)}
          canCheck={props.canWrite}
          currentUserId={props.currentUserId}
          itemHref={(item) => buildCalendarHref(props.baseUrl, "day", props.date, props.filter, item.id, undefined, props.dateConfig)}
          listHref={(section) => {
            const query = taskTrayFilters(props.filter)?.[section];
            return query ? taskTrayListHref(new URL(props.baseUrl, "http://spaces.local").pathname, query) : undefined;
          }}
          dateConfig={props.dateConfig}
          onSchedule={
            props.canWrite
              ? (item) =>
                  void openDialog<void>(locale(), (close) => (
                    <ScheduleTask
                      item={item}
                      date={props.date}
                      items={props.items}
                      dateConfig={props.dateConfig}
                      save={(slot) => scheduleItem(item, slot)}
                      close={() => close()}
                    />
                  ))
              : undefined
          }
          onSchedulePointerDown={
            props.canWrite
              ? (event, item) =>
                  controller()?.dragIn(
                    event,
                    {
                      title: item.title,
                      colorHex: calendarItemColors({ ...item, assignees: item.assignees ?? [] }, props.filter.colorBy, props.columns).color,
                      minutes: item.estimatedDurationMinutes ?? 60,
                    },
                    (slot) => void scheduleItem(item, slot),
                  )
              : undefined
          }
        />
      </Show>
    </div>
  );
}
