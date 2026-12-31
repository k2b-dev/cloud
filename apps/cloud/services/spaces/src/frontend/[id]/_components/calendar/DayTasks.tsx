import { type DateContext, dates } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { type TimeCalendarController, useToast } from "@k2b/ui/v2";
import { untrack } from "solid-js";
import type { CalendarItem, SpaceColumn, SpaceItem } from "@/contracts";
import { openDialog } from "../../../lib/open-dialog";
import { useSpaceMessages } from "../../messages";
import type { SpaceSign } from "../shared/item-form/types";
import { addDaysToKey } from "../workspace/calendar-days";
import { loadSpacesViewSnapshot } from "../workspace/view-query";
import { subscribeToSpacesDataInvalidation } from "../workspace/workspace-events";
import type { CalendarTray } from "../workspace/workspace-types";
import { calendarItemColors } from "./colors";
import { type CalendarFilter, writeCalendarFilter } from "./filter";
import { instantOfDay } from "./range";
import ScheduleTask from "./ScheduleTask";
import TaskTray from "./TaskTray.port";
import { taskTrayFiltered, taskTrayFilters, taskTrayListHref, taskTrayPlanBlock } from "./tray";
import type { createCalendarWrites } from "./writes";

type Slot = { start: Date; end: Date };

/** The task has left the row and took the focus along: it goes on to the task where it stands in the calendar now. */
const followIntoDay = (itemId: string) => {
  if (document.activeElement && document.activeElement !== document.body) return;
  const places = document.querySelectorAll<HTMLElement>(`.sp-cal-time [data-entry="${CSS.escape(itemId)}"]`);
  [...places].find((place) => !place.closest("[aria-hidden]"))?.focus({ preventScroll: true });
};

/**
 * Tasks the day has no place for, in a row below it: what is overdue, and what is the reader's own without a date. One
 * dragged into free time, or given a time in its window, is planned there and keeps its deadline.
 */
export default function DayTasks(props: {
  space: SpaceSign;
  spaceHref: string;
  /** The calendar's address with the filter that the entries above were read with. */
  source: string;
  /** The day above, `YYYY-MM-DD`. */
  day: string;
  /** What the page brought along; without it the tasks are read. */
  first: CalendarTray | null;
  filter: CalendarFilter;
  columns: SpaceColumn[];
  items: CalendarItem[];
  canWrite: boolean;
  currentUserId: string;
  dateConfig?: DateContext;
  writes: Pick<ReturnType<typeof createCalendarWrites>, "patchItem" | "readItem">;
  refresh: () => Promise<void>;
  dragIn: TimeCalendarController["dragIn"];
}) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  const { source, first } = untrack(() => ({ source: props.source, first: props.first }));
  const tasks = query.create<string, { source: string; tray: CalendarTray | null }, { cursor: string | null }>({
    source: () => props.source,
    initial: first ? { source, data: { source, tray: first } } : undefined,
    load: async (href, { abortSignal }) => {
      const url = new URL(href, "http://spaces.local");
      url.searchParams.set("cv", "day");
      // The tasks are the same for every day, so the shortest range will do.
      const from = untrack(() => props.day);
      const snapshot = await loadSpacesViewSnapshot(`${url.pathname}${url.search}`, abortSignal, locale(), {
        from: instantOfDay(from, props.dateConfig),
        to: instantOfDay(addDaysToKey(from, 1), props.dateConfig),
      });
      return { source: href, tray: snapshot.kind === "calendar" ? snapshot.tray : null };
    },
    subscribe: ({ invalidate }) => subscribeToSpacesDataInvalidation(["view"], (event) => invalidate(event)),
  });
  /** Tasks of another filter may not answer this one, so the row waits empty for its own. */
  const tray = () => {
    const read = tasks.data();
    return read && read.source === props.source ? read.tray : null;
  };

  /** Why the task cannot be planned as the server has it now, or null when it can or the read fails. */
  const readPlanBlock = (itemId: string) => props.writes.readItem(itemId, "").then(taskTrayPlanBlock, () => null);
  let failure: string | undefined;
  const plan = async (item: SpaceItem, slot: Slot) => {
    // A new try answers the last one: its error never stands beside this one's outcome.
    if (failure) toast.dismiss(failure);
    failure = undefined;
    try {
      const span = { startsAt: slot.start.toISOString(), endsAt: slot.end.toISOString(), allDay: false, expectedRecurrence: null };
      await props.writes.patchItem(item.id, span, t.eventUpdateFailed);
    } catch (error) {
      // A claim or an estimate set since the row was read refuses the plan: the task as it is now says which, and the
      // toast says what to do first; the row then shows the same reason (#1701).
      const block = await readPlanBlock(item.id);
      const refusal = block === "claimed" ? t.taskPlanClaimed : block === "estimated" ? t.taskPlanEstimated : undefined;
      failure = toast(refusal?.({ title: item.title }) ?? (error instanceof Error ? error.message : t.eventTimeUpdateFailed), {
        status: "bad",
      });
      // It can be planned although the answer was lost.
      void props.refresh();
      return false;
    }
    const day = new Intl.DateTimeFormat(props.dateConfig?.locale ?? "en", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: props.dateConfig?.timeZone,
    }).format(slot.start);
    const time = (date: Date) => dates.formatTime(date, props.dateConfig);
    toast(t.taskScheduled({ title: item.title, when: `${day}, ${time(slot.start)}–${time(slot.end)}` }), { status: "ok" });
    void props.refresh().then(() => followIntoDay(item.id));
    return true;
  };
  const itemHref = (item: SpaceItem) => {
    const url = new URL(props.spaceHref, "http://spaces.local");
    url.searchParams.set("view", "calendar");
    url.searchParams.set("cd", props.day);
    writeCalendarFilter(url, props.filter);
    url.searchParams.set("item", item.id);
    return `${url.pathname}${url.search}`;
  };

  return (
    <TaskTray
      spaceId={props.space.id}
      tray={tray()}
      filtered={taskTrayFiltered(props.filter)}
      canCheck={props.canWrite}
      currentUserId={props.currentUserId}
      itemHref={itemHref}
      listHref={(section) => {
        const query = taskTrayFilters(props.filter)?.[section];
        return query ? taskTrayListHref(props.spaceHref, query) : undefined;
      }}
      dateConfig={props.dateConfig}
      onSchedule={
        props.canWrite
          ? (item) =>
              void openDialog<void>(locale(), (close) => (
                <ScheduleTask
                  item={item}
                  date={dates.parseCalendarDate(props.day, props.dateConfig)}
                  items={props.items}
                  dateConfig={props.dateConfig}
                  save={(slot) => plan(item, slot)}
                  close={() => close()}
                />
              ))
          : undefined
      }
      onSchedulePointerDown={
        props.canWrite
          ? (event, item) =>
              props.dragIn(
                event,
                {
                  title: item.title,
                  color: calendarItemColors({ ...item, assignees: item.assignees ?? [] }, props.filter.colorBy, props.columns).color,
                  minutes: item.estimatedDurationMinutes ?? 60,
                },
                (times) => {
                  // The row plans a time, as its window does; a day alone is none.
                  if (!times.allDay) void plan(item, times);
                },
              )
          : undefined
      }
    />
  );
}
