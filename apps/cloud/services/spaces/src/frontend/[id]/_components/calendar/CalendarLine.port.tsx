import { FilterBar } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { useSpaceMessages } from "../../messages";
import type { CalendarOverdue } from "../workspace/workspace-types";
import type { CalendarFilter } from "./filter";
import { CALENDAR_FILTER_ICONS, calendarFilterOf, calendarStateOf, type SpaceCalendarQuery } from "./query";

/**
 * The line above the calendar, there only while it has something to say: how many tasks are overdue, and what the filter
 * is and leaves. The filter is chosen in the head of the calendar (`CalendarChoices`).
 */
export default function CalendarLine(props: {
  filter: CalendarFilter;
  query: SpaceCalendarQuery;
  /** The line tells of the filter: one is set, or its last statement is still being changed. */
  filtered: boolean;
  /** Entries in the picture; nothing while some of its days are not there. */
  count: number | undefined;
  overdue: CalendarOverdue | null;
  overdueHref?: string;
  onFilter: (filter: CalendarFilter) => void;
  /** A statement of the filter opens or closes to be changed. */
  onEditing: (editing: boolean) => void;
  ref: (line: HTMLElement) => void;
}) {
  const t = useSpaceMessages();
  return (
    <div ref={props.ref} class="sp-cal-line" data-port>
      <Show when={props.overdue}>
        {(overdue) => (
          <a class="sp-cal-late" href={props.overdueHref} title={t.calendarOverdueOpen}>
            <span class="sp-cal-late-dot" />
            {t.calendarOverdue({ count: overdue().total })}
            <i class="ti ti-chevron-right" aria-hidden="true" />
          </a>
        )}
      </Show>
      <Show when={props.filtered}>
        <FilterBar
          history="manual"
          statements="only"
          query={props.query}
          state={calendarStateOf(props.filter, "calendar")}
          base={{ ...props.query.reset(), view: "calendar" }}
          onChange={(next) => props.onFilter(calendarFilterOf(next, props.filter.colorBy))}
          onOpenChange={props.onEditing}
          icons={CALENDAR_FILTER_ICONS}
          results={
            props.count === undefined ? "" : props.count > 0 ? `${props.count} ${t.calendarEntries({ count: props.count })}` : undefined
          }
        />
        <Show when={props.count === 0}>
          <span class="sp-cal-status">{t.calendarNothingFiltered}</span>
        </Show>
      </Show>
    </div>
  );
}
