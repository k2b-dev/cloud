import { useLocale } from "@k2b/ui";
import { Button, FilterBar, Menu } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { SpaceColumn, SpaceTag } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import type { CalendarOverdue } from "../workspace/workspace-types";
import { type CalendarColorBy, type CalendarFilter, defaultCalendarFilter } from "./filter";
import { calendarFilterOf, calendarStateOf, type SpaceCalendarState, spaceCalendarQuery } from "./query";

const COLORS = ["tag", "status", "priority", "person"] as const;
/** Below this width the line shows its controls as signs. */
const COMPACT_WIDTH = 780;

/**
 * The line above the calendar: what is overdue, the filter, how many entries the picture holds, and what colors them.
 * The calendar's own head stands below it and never moves with it.
 */
export default function CalendarToolbar(props: {
  filter: CalendarFilter;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  /** Entries in the picture; nothing while some of its days are not there. */
  count: number | undefined;
  /** The filter can hide entries. */
  narrowed: boolean;
  overdue?: CalendarOverdue | null;
  overdueHref?: string;
  onFilter: (filter: CalendarFilter) => void;
}) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const query = createMemo(() => spaceCalendarQuery(locale(), { columns: props.columns, tags: props.tags }));
  const base = (): SpaceCalendarState => ({ ...query().reset(), view: "calendar" });
  const colorLabel = (color: CalendarColorBy) => ({ tag: t.tags, status: t.status, priority: t.priority, person: t.person })[color];
  let line!: HTMLDivElement;
  const [compact, setCompact] = createSignal(false);
  onMount(() => {
    const watch = new ResizeObserver(([entry]) => entry && setCompact(entry.contentRect.width < COMPACT_WIDTH));
    watch.observe(line);
    onCleanup(() => watch.disconnect());
  });

  return (
    <div ref={line} class="sp-cal-line" data-port>
      <FilterBar
        history="manual"
        variant="toolbar"
        compact={compact()}
        query={query()}
        state={calendarStateOf(props.filter, "calendar")}
        base={base()}
        onChange={(next) => props.onFilter(calendarFilterOf(next, props.filter.colorBy))}
        icons={{ ctype: "category", cassigned: "user", cpriority: "flag", ccolumns: "layout-kanban", ctags: "tag" }}
        quick={
          <Show when={props.overdue && props.overdue.total > 0 && props.overdueHref ? props.overdue : null}>
            {(overdue) => (
              <a class="sp-cal-late" href={props.overdueHref} title={t.calendarOverdueOpen}>
                <span class="sp-cal-late-dot" />
                {t.calendarOverdue({ count: overdue().total })}
                <i class="ti ti-chevron-right" aria-hidden="true" />
              </a>
            )}
          </Show>
        }
        results={props.count ? `${props.count} ${t.calendarEntries({ count: props.count })}` : undefined}
      />
      <Show when={props.count === 0}>
        <span class="sp-cal-status" role="status">
          {props.narrowed ? t.calendarNothingFiltered : t.emptyCalendarHint}
        </span>
        <Show when={props.narrowed}>
          <Button variant="text" onClick={() => props.onFilter({ ...defaultCalendarFilter, colorBy: props.filter.colorBy })}>
            {t.calendarClearFilter}
          </Button>
        </Show>
      </Show>
      <div class="sp-cal-line-end">
        <Menu
          variant={compact() ? "ghost" : "text"}
          label={`${colorLabel(props.filter.colorBy)} (${t.colorBy})`}
          icon="palette"
          items={[
            {
              title: t.colorBy,
              choice: props.filter.colorBy,
              onChoose: (value) => {
                const colorBy = COLORS.find((entry) => entry === value);
                if (colorBy) props.onFilter({ ...props.filter, colorBy });
              },
              items: COLORS.map((color) => ({ label: colorLabel(color), value: color })),
            },
          ]}
        >
          {compact() ? undefined : colorLabel(props.filter.colorBy)}
        </Menu>
      </div>
    </div>
  );
}
