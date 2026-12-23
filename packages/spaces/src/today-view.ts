import type { CapabilityResult, DashboardWidgetSize } from "@k2b/cloud/contracts";
import { type DateContext, dates } from "@k2b/stdlib";
import { deadlineDayKey, formatDeadline } from "@/presentation/deadline";
import { buildSpaceItemHref } from "./routes";
import { spacesMessages } from "./service/messages";

/** Rows the answer lists, events before tasks: two fit the medium tile, six the large one and every other caller. */
export const TODAY_ROWS: Readonly<Record<DashboardWidgetSize, number>> = { small: 2, medium: 2, large: 6 };

type Entry = { id: string; spaceId: string; spaceName: string; spaceColor: string | null; title: string };
export type SpacesToday = {
  openTodoCount: number;
  urgentCount: number;
  events: readonly (Entry & { startsAt: string | null; endsAt: string | null; allDay?: boolean })[];
  todos: readonly (Entry & { deadline: string | null; priority: "low" | "medium" | "high" | "urgent" | null })[];
};
type Answer = Pick<CapabilityResult<unknown>, "summary" | "view" | "widget">;
type Block = NonNullable<Answer["view"]>["blocks"][number];

const PRIORITY_SIGN = { urgent: "ti ti-flame", high: "ti ti-flag-3", medium: "ti ti-flag-3", low: "ti ti-flag-3" } as const;
/** A colour a block takes (`#rrggbb`); a Space's other colour forms leave the entry in the app's colour. */
const colorOf = (color: string | null) => (color && /^#[0-9a-fA-F]{6}$/.test(color) ? { color } : {});

/** Hours of the day with a fraction (09:30 is 9.5) in the person's time zone, for the day bar. */
const hourOf = (iso: string, timeZone: string | undefined) => {
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(
    new Date(iso),
  );
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return value("hour") + value("minute") / 60;
};

/** The day bar's hours: 07 to 20, wider when an appointment starts earlier or ends later. */
const DAY_FROM = 7;
const DAY_TO = 20;

/** Today's events and the next deadlines of a person's Spaces; a large answer draws the day above them. */
export const spacesTodayAnswer = (
  day: SpacesToday,
  options: { locale: string | undefined; size: DashboardWidgetSize | undefined; dateConfig: DateContext; now: Date },
): Answer => {
  const t = spacesMessages(options.locale);
  const { dateConfig } = options;
  const size = options.size ?? "large";
  const widget = { icon: "ti ti-checklist" };
  const list = (items: Record<string, unknown>[], row: Partial<Extract<Block, { kind: "List" }>["row"]>): Block => ({
    kind: "List",
    items,
    row: { id: ["id"], title: ["title"], subtitle: ["space"], href: ["href"], ...row },
    empty: `${t.widgetEmptyTitle}. ${t.widgetEmptySubtitle}.`,
  });
  if (day.openTodoCount === 0 && day.events.length === 0) return { view: { version: 1, blocks: [list([], {})] }, widget };

  const nowIso = options.now.toISOString();
  const today = dates.formatDateKey(options.now, dateConfig);
  /** The event's hours of today, cut at midnight on either side, and its words in the agenda; none when it fills the day. */
  const hoursToday = ({ startsAt, endsAt, allDay }: SpacesToday["events"][number]) => {
    if (!startsAt || allDay) return undefined;
    const began = dates.formatDateKey(startsAt, dateConfig) < today;
    const goesOn = endsAt !== null && dates.formatDateKey(endsAt, dateConfig) > today;
    if (began && (goesOn || !endsAt)) return undefined;
    const start = began ? 0 : hourOf(startsAt, dateConfig.timeZone);
    const end = goesOn ? 24 : endsAt ? hourOf(endsAt, dateConfig.timeZone) : 0;
    return {
      start,
      end: end > start ? end : Math.min(24, start + 0.5),
      time: began && endsAt ? t.widgetUntil({ time: dates.formatTime(endsAt, dateConfig) }) : dates.formatTime(startsAt, dateConfig),
    };
  };
  const events = day.events.map((event) => ({ event, hours: hoursToday(event) }));
  const stateOf = (startsAt: string | null, endsAt: string | null) =>
    endsAt && new Date(endsAt) <= options.now
      ? { state: "past" }
      : startsAt && new Date(startsAt) <= options.now && (!endsAt || new Date(endsAt) > options.now)
        ? { state: "current" }
        : {};
  const base = (kind: string, entry: Entry) => ({
    id: `${kind}:${entry.id}`,
    title: entry.title.slice(0, 200),
    space: entry.spaceName.slice(0, 200),
    href: buildSpaceItemHref(entry.spaceId, entry.id),
  });
  const deadline = (value: string | null): string | undefined => {
    if (!value) return undefined;
    if (deadlineDayKey(value, dateConfig) < dates.formatDateKey(options.now, dateConfig)) return t.widgetOverdue;
    return formatDeadline(value, dateConfig, { now: options.now });
  };
  const rows = [
    ...events.map(({ event, hours }) => ({
      ...base("event", event),
      sign: "ti ti-calendar-event",
      ...(hours ? { time: hours.time } : {}),
      meta: t.widgetToday,
      ...colorOf(event.spaceColor),
      ...stateOf(event.startsAt, event.endsAt),
    })),
    ...day.todos.map((todo) => ({
      ...base("task", todo),
      sign: todo.priority ? PRIORITY_SIGN[todo.priority] : "ti ti-circle",
      meta: deadline(todo.deadline),
    })),
  ].slice(0, TODAY_ROWS[size]);
  // With a clock the rows read as an agenda; a day without one lists its entries with their signs.
  const entries = rows.some((row) => "time" in row)
    ? list(
        rows.map(({ sign: _sign, meta: _meta, ...row }) => row),
        { time: ["time"], color: ["color"], state: ["state"] },
      )
    : list(
        rows.map(({ id, title, space, href, sign, meta }) => ({ id, title, space, href, sign, ...(meta ? { meta } : {}) })),
        { meta: ["meta"], icon: ["sign"] },
      );
  const spans = events.flatMap(({ event, hours }) =>
    hours ? [{ start: hours.start, end: hours.end, label: event.title.slice(0, 200), ...colorOf(event.spaceColor) }] : [],
  );
  const from = Math.min(DAY_FROM, ...spans.map((span) => Math.floor(span.start)));
  const to = Math.max(DAY_TO, ...spans.map((span) => Math.ceil(span.end)));
  const bar: Block[] =
    size === "large" && spans.length > 0
      ? [
          {
            kind: "Timeline",
            label: t.widgetDayLabel({ count: spans.length, from, to }),
            from,
            to,
            now: hourOf(nowIso, dateConfig.timeZone),
            spans: spans.slice(0, 48),
          },
        ]
      : [];
  const note = [
    day.events.length > 0 ? t.widgetTodayCount({ count: day.events.length }) : null,
    day.openTodoCount > 0 ? t.widgetOpenCount({ count: day.openTodoCount }) : null,
    day.urgentCount > 0 ? t.widgetUrgentCount({ count: day.urgentCount }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    ...(day.events.length > 0 ? { summary: t.widgetTodayHeadline({ count: day.events.length }) } : {}),
    view: { version: 1, blocks: [...bar, entries] },
    widget: { ...widget, ...(note ? { note } : {}) },
  };
};
