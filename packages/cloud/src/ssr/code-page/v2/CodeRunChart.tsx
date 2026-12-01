import { For, Show } from "solid-js";
import type { CodePageRunDay } from "../data";
import type { CodeProjectText } from "./CodeProject";

/** The y axis never ends below this, so a few runs do not fill the whole height. */
const MIN_MAX = 4;

/**
 * Runs per day of the last 30 days (mockup cloud-dev/code-projekte v21 `runsChart()`, v18 "fette Balken"): one bar per
 * day that fills its column but for a 3 px gap, failed runs at the baseline in the colour of failure, succeeded runs in
 * neutral grey above them, today marked quietly, 0 and the maximum as the only axis labels. Drawn on the server from
 * Core's `code.run.days`; each day answers hover and keyboard focus with its numbers (CSS only, no script). The list
 * below is the table view of the same runs.
 */
export function CodeRunChart(props: { days: readonly CodePageRunDay[]; text: CodeProjectText }) {
  const v = props.text.v;
  const max = () => Math.max(MIN_MAX, ...props.days.map((day) => day.succeeded + day.failed));
  const total = () => props.days.reduce((sum, day) => sum + day.succeeded + day.failed, 0);
  const failed = () => props.days.reduce((sum, day) => sum + day.failed, 0);
  const label = (day: string) =>
    new Intl.DateTimeFormat(props.text.locale(), { day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(
      new Date(`${day}T12:00:00Z`),
    );
  const height = (count: number) => `${(count / max()) * 100}%`;
  return (
    <section class="cp-chartsec" aria-labelledby="cp-chart-title">
      <div class="cp-chead">
        <h2 id="cp-chart-title" class="cp-ct">
          {v().chartTitle}
        </h2>
        <span class="cp-cm">{v().chartWindow({ days: props.days.length })}</span>
        <span class="cp-legend">
          <span>
            <span class="cp-sw" aria-hidden="true" />
            {v().chartSucceeded({ count: total() - failed() })}
          </span>
          <span>
            <span class="cp-sw" data-tone="bad" aria-hidden="true" />
            {v().chartFailed({ count: failed() })}
          </span>
        </span>
      </div>
      <div class="cp-chartwrap">
        <div class="cp-ylab" aria-hidden="true">
          <span class="cp-axy" data-at="top">
            {max()}
          </span>
          <span class="cp-axy" data-at="bottom">
            0
          </span>
        </div>
        <div class="cp-chart">
          <ul class="cp-bars" aria-label={v().chartLabel({ total: total(), failed: failed() })}>
            <For each={props.days}>
              {(day, index) => {
                const today = () => index() === props.days.length - 1;
                const name = () => (today() ? v().chartToday : label(day.day));
                return (
                  // Each day takes keyboard focus to show its numbers, as the mockup does.
                  <li
                    class="cp-day"
                    tabindex="0"
                    data-today={today() ? "" : undefined}
                    data-side={index() > props.days.length * 0.7 ? "end" : undefined}
                    aria-label={v().chartDay({ day: name(), succeeded: day.succeeded, failed: day.failed })}
                  >
                    <Show when={day.succeeded > 0}>
                      <i style={{ height: day.failed ? `calc(${height(day.succeeded)} - 1px)` : height(day.succeeded) }} />
                    </Show>
                    <Show when={day.failed > 0}>
                      <i data-tone="bad" style={{ height: height(day.failed) }} />
                    </Show>
                    <span class="cp-ctip" aria-hidden="true">
                      <b>{name()}</b>
                      <span>
                        <span class="cp-sw" />
                        {v().runDone} <b>{day.succeeded}</b>
                      </span>
                      <span>
                        <span class="cp-sw" data-tone="bad" />
                        {v().runFailed} <b>{day.failed}</b>
                      </span>
                    </span>
                  </li>
                );
              }}
            </For>
          </ul>
          <div class="cp-xlab" aria-hidden="true">
            <span>{props.days[0] ? label(props.days[0].day) : ""}</span>
            <span>{v().chartToday}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
