import { For, Show } from "solid-js";
import { custom } from "./marks";
import { tipText } from "./tips";

export type DaySpan = {
  /** Where it starts and ends, in hours of the day with a fraction (9.5 is 09:30). */
  start: number;
  end: number;
  /** What it is, such as an appointment's title; the span's name under the pointer. */
  label: string;
  /** Its data colour, such as its calendar's; without it the colour of the app. */
  color?: string;
};

export type DayBarProps = {
  /** What the bar shows, in one sentence for a person who cannot see it, such as "Heute: 5 Termine, 07 bis 20 Uhr". */
  label: string;
  /** The hours the bar spans, whole hours: from 7 to 20. */
  from: number;
  to: number;
  /**
   * Now, in hours with a fraction, as the server knew it when it drew the page: the browser draws the same line, so the
   * first picture is the final one. Outside the hours, no line.
   */
  now?: number;
  spans: readonly DaySpan[];
};

const share = (hour: number, from: number, to: number) => `${((Math.min(Math.max(hour, from), to) - from) / (to - from)) * 100}%`;

/**
 * A day as a bar over its hours: each span (an appointment) in its colour at its time, a red line at now, and the hours
 * under it at the start, every third hour and the end. A picture of the day above the list of its entries; the list
 * says the same in words.
 */
export const DayBar = (props: DayBarProps) => {
  const hours = () => {
    const marks: number[] = [];
    for (let hour = props.from; hour < props.to; hour += 3) marks.push(hour);
    if (props.to - (marks.at(-1) ?? props.from) < 2) marks.pop();
    return [...marks, props.to];
  };
  return (
    <div class="k2-daybar" data-k2-part="DayBar" role="img" aria-label={props.label}>
      <div class="k2-daybar-track">
        <For each={props.spans.filter((span) => span.end > props.from && span.start < props.to)}>
          {(span) => (
            <i
              data-k2-tip={tipText(span.label)}
              style={custom({
                "--k2-from": share(span.start, props.from, props.to),
                "--k2-span": `calc(${share(span.end, props.from, props.to)} - ${share(span.start, props.from, props.to)})`,
                "--k2-c": span.color,
              })}
            />
          )}
        </For>
        <Show when={props.now !== undefined && props.now >= props.from && props.now <= props.to}>
          <b style={custom({ "--k2-from": share(props.now ?? 0, props.from, props.to) })} />
        </Show>
      </div>
      <div class="k2-daybar-hours" aria-hidden="true">
        <For each={hours()}>{(hour) => <span>{String(hour).padStart(2, "0")}</span>}</For>
      </div>
    </div>
  );
};
