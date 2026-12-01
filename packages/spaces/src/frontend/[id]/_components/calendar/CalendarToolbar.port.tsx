import { type DateContext, dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { FilterBar, Menu } from "@k2b/ui/v2";
import { createMemo, For, Show } from "solid-js";
import type { SpaceColumn, SpaceTag } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import type { CalendarOverdue } from "../workspace/workspace-types";
import type { CalendarColorBy, CalendarFilter } from "./filter";
import { PhoneNav } from "./PhoneAgenda.port";
import { calendarFilterOf, calendarStateOf, type SpaceCalendarState, spaceCalendarQuery } from "./query";
import type { CalendarProps, CalendarView } from "./types";

const COLORS = ["tag", "status", "priority", "person"] as const;
const VIEWS = ["day", "week", "month", "year"] as const;

/** The approved v7 calendar toolbar. The Calendar owns dates; these controls use its existing route operations. */
export default function CalendarToolbar(props: {
  view: CalendarView;
  date: Date;
  filter: CalendarFilter;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  dateConfig?: DateContext;
  count: number;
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
  const viewLabel = (view: CalendarView) =>
    ({ day: t.calendarDayView, week: t.calendarWeekView, month: t.calendarMonthView, year: t.calendarYearView })[view];
  const viewIcon = (view: CalendarView) => (view === "day" ? "calendar-event" : view === "week" ? "calendar-week" : "calendar-month");
  const phoneView = () => (props.view === "week" || props.view === "month" ? props.view : null);
  const weekLabel = () => {
    // The grid numbers the ISO week of its first visible day, including a Sunday-first week.
    const key = dates.formatDateKey(dates.startOfWeek(props.date, props.dateConfig), props.dateConfig);
    const thursday = new Date(`${key}T00:00:00Z`);
    thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
    const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
    return t.calendarWeekNumber({ week: Math.ceil(((thursday.getTime() - yearStart) / 86_400_000 + 1) / 7) });
  };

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
      <Show when={props.view === "week"}>
        <span class="sp-cal-week-label">{weekLabel()}</span>
      </Show>
      <div class="sp-cal-group">
        <Show when={props.overdue && props.overdue.total > 0 && props.overdueHref ? props.overdue : null}>
          {(overdue) => (
            <a class="sp-cal-exc" href={props.overdueHref} title={t.calendarOverdueOpen}>
              <span class="sp-cal-bad-dot" />
              {t.calendarOverdue({ count: overdue().total })}
              <i class="ti ti-chevron-right" aria-hidden="true" />
            </a>
          )}
        </Show>
        <div class="sp-cal-tools">
          <FilterBar
            query={query()}
            state={calendarStateOf(props.filter, "calendar")}
            base={base()}
            onChange={(next) => props.controls?.setFilter(calendarFilterOf(next, props.filter.colorBy))}
            icons={{ ctype: "category", cassigned: "user", cpriority: "flag", ccolumns: "layout-kanban", ctags: "tag" }}
          />
        </div>
        <span class="sp-cal-count">
          <span class="sp-cal-count-probe" aria-hidden="true">
            {t.emptyCalendarHint}
          </span>
          <span class="sp-cal-count-value">
            {props.count > 0 ? `${props.count} ${t.calendarEntries({ count: props.count })}` : t.emptyCalendarHint}
          </span>
        </span>
        <span class="sp-cal-view">
          <Menu
            variant="text"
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
            <span class="sp-cal-view-purpose sr-only">{`${t.calendarView}: `}</span>
            <span class="sp-cal-view-word sp-cal-menu-word">
              <span>{viewLabel(props.view)}</span>
              <For each={VIEWS}>
                {(view) => (
                  <span class="sp-cal-size" aria-hidden="true">
                    {viewLabel(view)}
                  </span>
                )}
              </For>
            </span>
          </Menu>
        </span>
        <span class="sp-cal-color">
          <Menu
            variant="text"
            icon="palette"
            items={[
              {
                title: t.calendarColorPurpose,
                choice: props.filter.colorBy,
                onChoose: (value) => {
                  const color = COLORS.find((entry) => entry === value);
                  if (color) props.controls?.setColorBy(color);
                },
                items: COLORS.map((color) => ({ label: colorLabel(color), value: color })),
              },
            ]}
          >
            <span class="sp-cal-color-word">
              <span class="sr-only">{`${t.calendarColorPurpose}: `}</span>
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
            </span>
          </Menu>
        </span>
      </div>
    </div>
  );
}
