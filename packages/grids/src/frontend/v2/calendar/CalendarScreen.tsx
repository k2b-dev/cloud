import { Calendar, type CalendarEvent } from "@k2b/ui";
import { Bar, Button, Canvas, Pane, Tabs, useLocale } from "@k2b/ui/v2";
import { For } from "solid-js";
import KindSwitch from "../views/KindSwitch";
import { viewMessages } from "../views/messages";
import type { ViewKind } from "../views/view-kind";
import AgendaList from "./AgendaList";
import { type CalendarEntry, dayOf } from "./calendar-model";

type View = { id: string; name: string; kind: ViewKind; count: number };

export type CalendarScreenProps = {
  table: { name: string; record: string };
  views: readonly View[];
  view: string;
  /** The week shown: its first day as `YYYY-MM-DD`. */
  week: string;
  /** The person's time zone; the server reads the entries' days and times in it too. */
  timeZone: string;
  /** "Now" as the server rendered the page (ISO), so today reads the same on both sides. */
  now: string;
  paths: {
    view: (id: string) => string;
    kind: (kind: ViewKind) => string;
    settings: string;
    newRecord: string;
    newView: string;
    /** The view at the week that holds this day. */
    week: (day: string) => string;
  };
  entries: readonly CalendarEntry[];
  /** "Farbe nach": what each colour stands for. */
  legend: readonly { label: string; color: string }[];
  selected?: string;
  /**
   * A moved or resized entry: the server changes the record, and the table's rules apply. A refused change leaves the
   * entry where it was, and the message names the rule (wired with the records API, slice 6b).
   */
  onMove?: (id: string, next: { start: Date; end: Date }) => void;
};

/**
 * A table's view as a calendar (mockup `cloud-dev/grids-v2-neu` v19, part 3, "Werkstatt › Termine"): the views as tabs,
 * then the week of `@k2b/ui` `Calendar` (approved look v7: tinted entries with a 1 px edge in their colour, opaque and
 * above the hour lines; only the blue now line lies above them) with today, the steps, the week number, the legend of
 * the colours and the kind switch in its toolbar. On the phone the week is a day list. The head comes from @k2b/ui;
 * the legend, the kind switch and the day list are the mockup's markup and CSS (`styles/grids-calendar.port.css`,
 * `styles/grids-views.port.css`).
 */
export default function CalendarScreen(props: CalendarScreenProps) {
  const locale = useLocale();
  const t = () => viewMessages.resolve([locale()]).t;
  const events = (): CalendarEvent[] =>
    props.entries.map((entry) => ({
      id: entry.id,
      title: entry.title,
      meta: entry.meta || undefined,
      start: entry.start,
      end: entry.end,
      colorHex: entry.color,
      href: entry.href,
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
      head={
        <Bar
          start={
            <Tabs
              label={t().views}
              items={[
                ...props.views.map((view) => ({
                  label: view.name,
                  icon: view.kind === "tiles" ? "layout-grid" : view.kind,
                  count: view.count,
                  href: props.paths.view(view.id),
                  current: view.id === props.view,
                })),
                { label: t().newView, icon: "plus", href: props.paths.newView },
              ]}
            />
          }
          end={
            <>
              <Button variant="ghost" icon="settings" label={t().tableSettings} href={props.paths.settings} />
              <Button variant="primary" icon="plus" href={props.paths.newRecord} floats>
                {props.table.record}
              </Button>
            </>
          }
        />
      }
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
              dayHours={[8, 18]}
              selectedEventId={props.selected}
              getEventHref={(event) => event.href}
              getDateHref={(date) => props.paths.week(dayKey(date))}
              onEventDrop={props.onMove ? (event, next) => props.onMove?.(event.id, next) : undefined}
              onEventResize={props.onMove ? (event, next) => props.onMove?.(event.id, next) : undefined}
              toolbarContent={
                <span class="gc-legend" aria-label={t().colours}>
                  <For each={props.legend}>
                    {(entry) => (
                      <span>
                        <i style={{ background: entry.color }} aria-hidden="true" />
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
              words={{ today: t().todayHeading, list: props.table.name, empty: t().noDates }}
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
