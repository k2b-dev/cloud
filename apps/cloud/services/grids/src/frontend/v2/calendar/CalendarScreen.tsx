import type { CapabilityResourceColor } from "@k2b/cloud/contracts";
import { Calendar, type CalendarEvent } from "@k2b/ui";
import { Canvas, Empty, Illustration, Notice, Pane, useLocale } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import KindSwitch from "../views/KindSwitch";
import { viewMessages } from "../views/messages";
import type { ViewKind } from "../views/view-kind";
import AgendaList from "./AgendaList";
import { type CalendarEntry, dayOf, dotColor, drawnEnd } from "./calendar-model";

export type CalendarScreenProps = {
  table: { name: string };
  view: string;
  /** The week shown: its first day as `YYYY-MM-DD`. */
  week: string;
  /** The person's time zone; the server reads the entries' days and times in it too. */
  timeZone: string;
  /** "Now" as the server rendered the page (ISO), so today reads the same on both sides. */
  now: string;
  paths: {
    /** The open view shown as another kind, for the kind switch in the calendar's toolbar. */
    kind: (kind: ViewKind) => string;
    /** The view at the week that holds this day. */
    week: (day: string) => string;
  };
  entries: readonly CalendarEntry[];
  /** The filters that narrow the entries (`FilterBar`), so a week that looks empty says why; none without a filter. */
  filters?: JSX.Element;
  /** Whether a filter leaves out records: an empty week then says that none matches. */
  filtered?: boolean;
  /** "Farbe nach": what each colour stands for. */
  legend: readonly { label: string; color: string; tone?: CapabilityResourceColor }[];
  selected?: string;
  /**
   * A moved or resized entry: the server changes the record, and the table's rules apply. A refused change leaves the
   * entry where it was, and the message names the rule (wired with the records API, slice 6b).
   */
  onMove?: (id: string, next: { start: Date; end: Date }, revision: number | undefined) => void;
  /** A week with more entries than one request holds: how many show, and the way to the next ones while allowed. */
  more?: { text: string; load?: { label: string; onClick: () => void } };
};

/**
 * A table's view as a calendar (mockup `cloud-dev/grids-v2-neu` v19, part 3, "Werkstatt › Termine"): under `ViewBar`
 * in the frame's head, the week of `@k2b/ui` `Calendar` (approved look v7: tinted entries opaque above the hour
 * lines; only the blue now line lies above them) with today, the steps, the week number, the legend of the colours
 * and the kind switch in its toolbar. On the phone the week is a day list. The legend, the kind switch and the day list
 * are the mockup's markup and CSS (`styles/grids-calendar.port.css`, `styles/grids-views.port.css`).
 */
/** The revision an entry carried when the calendar handed it over. */
const revisionOf = (event: CalendarEvent) => (event.data?.revision === undefined ? undefined : Number(event.data.revision));

export default function CalendarScreen(props: CalendarScreenProps) {
  const locale = useLocale();
  const t = () => viewMessages.resolve([locale()]).t;
  const events = (): CalendarEvent[] =>
    props.entries.map((entry) => ({
      id: entry.id,
      title: entry.title,
      meta: entry.meta || undefined,
      start: entry.start,
      end: entry.allDay ? entry.end : drawnEnd(entry),
      allDay: entry.allDay,
      colorHex: entry.color,
      href: entry.href,
      // the record's revision as the entry showed it when it was taken: a move names it, so a change by someone else
      // meanwhile is refused instead of overwritten
      ...(entry.revision === undefined ? {} : { data: { revision: String(entry.revision) } }),
    }));
  const dayKey = (date: Date) => dayOf(date.toISOString(), props.timeZone);
  /** A day some days after the week's first, as `YYYY-MM-DD` (calendar days, no time zone involved). */
  const shift = (days: number) => {
    const date = new Date(`${props.week}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const short = (day: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: "UTC", day: "2-digit", month: "2-digit" }).format(new Date(`${day}T12:00:00Z`));
  // the ISO week: the week of its Thursday, counted from the first Thursday of that Thursday's year
  const weekNumber = () => {
    const thursday = Date.parse(`${shift(3)}T12:00:00Z`);
    const yearStart = Date.UTC(new Date(thursday).getUTCFullYear(), 0, 1);
    return 1 + Math.floor((thursday - yearStart) / 86_400_000 / 7);
  };

  return (
    <Pane
      label={props.table.name}
      scrollKey={`grids-calendar-${props.view}`}
      above={
        <Show when={props.more}>
          {(more) => (
            <Notice tone="warn" actions={more().load ? [{ label: more().load!.label, onClick: more().load!.onClick }] : undefined}>
              {more().text}
            </Notice>
          )}
        </Show>
      }
      controls={props.filters}
    >
      <Canvas label={props.table.name} height="fill">
        <div class="gc">
          <div class="gc-week">
            <Calendar
              view="week"
              views={["week"]}
              viewSwitcher={false}
              date={props.week}
              events={events()}
              timeZone={props.timeZone}
              firstDayOfWeek={1}
              withWeekNumbers
              startHour={8}
              endHour={20}
              dayHours={[0, 24]}
              selectedEventId={props.selected}
              getEventHref={(event) => event.href}
              // title, then who and for whom (the further fields), then the time, as the mockup's entries read
              renderEvent={(event, context) => (
                <>
                  <span class="k2b-calendar-event__title">{event.title}</span>
                  <Show when={event.meta}>{(meta) => <span class="k2b-calendar-event__meta">{meta()}</span>}</Show>
                  {/* the time only where a third line has room (from 1.5 h), as the mockup's hour-long entries show none */}
                  <Show when={context.durationHours >= 1.5}>
                    <span class="k2b-calendar-event__meta">{context.timeLabel}</span>
                  </Show>
                </>
              )}
              getDateHref={(date) => props.paths.week(dayKey(date))}
              onEventDrop={props.onMove ? (event, next) => props.onMove?.(event.id, next, revisionOf(event)) : undefined}
              onEventResize={props.onMove ? (event, next) => props.onMove?.(event.id, next, revisionOf(event)) : undefined}
              toolbarContent={
                <span class="gc-legend" role="group" aria-label={t().colours}>
                  <For each={props.legend}>
                    {(entry) => (
                      <span>
                        <i style={{ background: dotColor(entry) }} aria-hidden="true" />
                        {entry.label}
                      </span>
                    )}
                  </For>
                </span>
              }
              toolbarActions={
                <KindSwitch
                  kind="calendar"
                  href={props.paths.kind}
                  labels={{ group: t().kindGroup, table: t().kindTable, tiles: t().kindTiles, calendar: t().kindCalendar }}
                />
              }
            />
          </div>
          <div class="gc-list">
            <AgendaList
              entries={props.entries}
              timeZone={props.timeZone}
              locale={locale()}
              today={dayOf(props.now, props.timeZone)}
              words={{ today: t().todayHeading, list: props.table.name, allDay: t().allDay }}
              empty={
                <div class="gc-room">
                  <Empty illustration={<Illustration name="calendar" />} text={props.filtered ? t().noDatesMatch : t().noDates} />
                </div>
              }
              week={{
                number: t().weekNumber({ week: weekNumber() }),
                range: `${short(props.week)} – ${short(shift(6))}`,
                previous: { href: props.paths.week(shift(-7)), label: t().previousWeek },
                next: { href: props.paths.week(shift(7)), label: t().nextWeek },
              }}
            />
          </div>
        </div>
      </Canvas>
    </Pane>
  );
}
