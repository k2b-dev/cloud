import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { FilterBar, Menu } from "@k2b/ui/v2";
import { createMemo, For, Show } from "solid-js";
import type { SpaceColumn, SpaceTag } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import type { CalendarOverdue } from "../workspace/workspace-types";
import type { CalendarColorBy, CalendarFilter } from "./filter";
import { PhoneNav } from "./PhoneAgenda.port";
import { calendarFilterOf, calendarStateOf, type SpaceCalendarState, spaceCalendarQuery } from "./query";
import { CALENDAR_DAY_HOURS } from "./range";
import type { CalendarProps, DrawnCalendarView } from "./types";

const COLORS = ["tag", "status", "priority", "person"] as const;
const VIEWS = ["day", "week", "month", "year"] as const;

/** The approved v7 calendar toolbar. The Calendar owns dates; these controls use its existing route operations. */
export default function CalendarToolbar(props: {
  compact: boolean;
  view: DrawnCalendarView;
  date: Date;
  filter: CalendarFilter;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  dateConfig?: DateContext;
  count: number;
  /** Nothing is counted, but an event still takes hours before the first day starts. */
  busyBefore: boolean;
  weekLabel: string | null;
  overdue?: CalendarOverdue | null;
  overdueHref?: string;
  controls?: Parameters<NonNullable<CalendarProps["onControls"]>>[0];
  dayHref: (view: "week" | "month", day: Date) => string;
  onOpen: (href: string) => void;
}) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const query = createMemo(() => spaceCalendarQuery(locale(), { columns: props.columns, tags: props.tags }));
  const base = (): SpaceCalendarState => ({ ...query().reset(), view: "calendar" });
  const colorLabel = (color: CalendarColorBy) => ({ tag: t.tags, status: t.status, priority: t.priority, person: t.person })[color];
  const viewLabel = (view: DrawnCalendarView) =>
    ({ day: t.calendarDayView, week: t.calendarWeekView, month: t.calendarMonthView, year: t.calendarYearView })[view];
  const viewIcon = (view: DrawnCalendarView) => (view === "day" ? "calendar-event" : view === "week" ? "calendar-week" : "calendar-month");
  const phoneView = () => (props.view === "week" || props.view === "month" ? props.view : null);
  return (
    <div class="sp-cal-toolbar" data-port>
      <Show when={phoneView()}>
        {(view) => (
          <PhoneNav
            view={view()}
            date={props.date}
            dateConfig={props.dateConfig}
            dayHref={(day) => props.dayHref(view(), day)}
            onOpen={props.onOpen}
          />
        )}
      </Show>
      <Show when={props.weekLabel}>{(label) => <span class="sp-cal-week-label">{label()}</span>}</Show>
      <div class="sp-cal-group">
        <FilterBar
          history="manual"
          variant="toolbar"
          compact={props.compact}
          query={query()}
          state={calendarStateOf(props.filter, "calendar")}
          base={base()}
          onChange={(next) => props.controls?.setFilter(calendarFilterOf(next, props.filter.colorBy))}
          icons={{ ctype: "category", cassigned: "user", cpriority: "flag", ccolumns: "layout-kanban", ctags: "tag" }}
          quick={
            <Show when={props.overdue && props.overdue.total > 0 && props.overdueHref ? props.overdue : null}>
              {(overdue) => (
                <a
                  class="sp-cal-exc"
                  href={props.overdueHref}
                  title={t.calendarOverdueOpen}
                  aria-label={t.calendarOverdue({ count: overdue().total })}
                >
                  <span class="sp-cal-bad-dot" />
                  <span class="sp-cal-overdue-label">{t.calendarOverdue({ count: overdue().total })}</span>
                  <span class="sp-cal-overdue-count" aria-hidden="true">
                    {overdue().total}
                  </span>
                  <i class="ti ti-chevron-right" aria-hidden="true" />
                </a>
              )}
            </Show>
          }
          results={
            props.count > 0
              ? `${props.count} ${t.calendarEntries({ count: props.count })}`
              : props.busyBefore
                ? t.emptyCalendarFrom({ time: `${String(CALENDAR_DAY_HOURS[0]).padStart(2, "0")}:00` })
                : t.emptyCalendarHint
          }
          end={
            <>
              <span class="sp-cal-view">
                <Menu
                  variant={props.compact ? "ghost" : "text"}
                  label={`${t.calendarView}: ${viewLabel(props.view)}`}
                  icon={viewIcon(props.view)}
                  items={[
                    {
                      title: t.calendarView,
                      choice: props.view,
                      onChoose: (value) => {
                        const view = VIEWS.find((entry) => entry === value);
                        if (view) props.controls?.setView(view);
                      },
                      items: VIEWS.map((view) => ({ label: viewLabel(view), value: view, icon: viewIcon(view) })),
                    },
                  ]}
                >
                  {props.compact ? undefined : viewLabel(props.view)}
                </Menu>
              </span>
              <span class="sp-cal-color">
                <Menu
                  variant={props.compact ? "ghost" : "text"}
                  label={`${colorLabel(props.filter.colorBy)} (${t.colorBy})`}
                  icon="palette"
                  items={[
                    {
                      title: t.colorBy,
                      choice: props.filter.colorBy,
                      onChoose: (value) => {
                        const color = COLORS.find((entry) => entry === value);
                        if (color) props.controls?.setColorBy(color);
                      },
                      items: COLORS.map((color) => ({ label: colorLabel(color), value: color })),
                    },
                  ]}
                >
                  {props.compact ? undefined : (
                    <>
                      <span class="sp-cal-menu-word">
                        <span>{colorLabel(props.filter.colorBy)}</span>
                        <For each={COLORS}>
                          {(color) => (
                            <span class="sp-cal-size" aria-hidden="true">
                              {colorLabel(color)}
                            </span>
                          )}
                        </For>
                      </span>
                      <span class="sr-only">{` (${t.colorBy})`}</span>
                    </>
                  )}
                </Menu>
              </span>
            </>
          }
        />
      </div>
    </div>
  );
}
