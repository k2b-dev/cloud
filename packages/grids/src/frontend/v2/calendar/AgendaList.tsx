import { For, Show } from "solid-js";
import { agendaDays, type CalendarEntry, clockOf, dotColor } from "./calendar-model";

export type AgendaListProps = {
  entries: readonly CalendarEntry[];
  timeZone: string;
  locale: string;
  /** Today as `YYYY-MM-DD` in the person's time zone, so its day reads "Heute". */
  today: string;
  words: { today: string; list: string; empty: string; allDay: string };
  /** The week shown and the steps to the weeks around it ("KW 49  30.11. – 06.12.  ‹ ›"). */
  week: { number: string; range: string; previous: { href: string; label: string }; next: { href: string; label: string } };
};

/**
 * The week of a calendar view as a day list for the phone (mockup `cloud-dev/grids-v2-neu` v19, part 3, phone,
 * `.agenda`): each day with entries under its date, each entry with its time, a dot in its colour, its title and its
 * further fields; every row links to its record. A drawing for a `Canvas` (`styles/grids-calendar.port.css`).
 * k2b-ui gap: the Calendar has no day-list layout of a week for the phone; this list stands in until it does.
 */
export default function AgendaList(props: AgendaListProps) {
  const dayName = (day: string) =>
    new Intl.DateTimeFormat(props.locale, { timeZone: "UTC", weekday: "short", day: "2-digit", month: "2-digit" }).format(
      new Date(`${day}T12:00:00Z`),
    );
  return (
    <div class="gc-agenda">
      <div class="gc-weeknav">
        <b>{props.week.number}</b>
        <span class="gc-range">{props.week.range}</span>
        <a class="gc-step" href={props.week.previous.href} title={props.week.previous.label}>
          <i class="ti ti-chevron-left" aria-hidden="true" />
          <span class="gc-sr">{props.week.previous.label}</span>
        </a>
        <a class="gc-step" href={props.week.next.href} title={props.week.next.label}>
          <i class="ti ti-chevron-right" aria-hidden="true" />
          <span class="gc-sr">{props.week.next.label}</span>
        </a>
      </div>
      <Show when={props.entries.length > 0} fallback={<p class="gc-agenda-empty">{props.words.empty}</p>}>
        <For each={agendaDays(props.entries, props.timeZone)}>
          {(day) => (
            <section aria-label={dayName(day.day)}>
              <h3 class="gc-day">
                <Show when={day.day === props.today} fallback={dayName(day.day)}>
                  <b>{props.words.today}</b> · {dayName(day.day)}
                </Show>
              </h3>
              <ul aria-label={dayName(day.day)}>
                <For each={day.entries}>
                  {(entry) => (
                    <li>
                      <a class="gc-row" href={entry.href}>
                        <span class="gc-time">
                          <Show when={!entry.allDay} fallback={props.words.allDay}>
                            {clockOf(entry.start, props.timeZone, props.locale)}
                            <Show when={entry.end}>
                              {(end) => (
                                <>
                                  <br />
                                  {clockOf(end(), props.timeZone, props.locale)}
                                </>
                              )}
                            </Show>
                          </Show>
                        </span>
                        <span class="gc-dot" style={{ "--c": dotColor(entry) }} aria-hidden="true" />
                        <span class="gc-main">
                          <span class="gc-name">{entry.title}</span>
                          <Show
                            when={[entry.category, ...entry.meta.split(" · ")]
                              .filter((part, index, parts) => part && part !== entry.title && parts.indexOf(part) === index)
                              .join(" · ")}
                          >
                            {(meta) => <span class="gc-meta">{meta()}</span>}
                          </Show>
                        </span>
                      </a>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          )}
        </For>
      </Show>
    </div>
  );
}
