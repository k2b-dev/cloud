import { useLocale } from "@k2b/ui";
import { Check, DateInput, DateTimeInput, Field, Presets } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import { useSpaceMessages } from "../../../messages";
import { dayPresets } from "./date";
import type { EventTimeControl } from "./event-time";
import { Pair, Topic } from "./ItemFormParts.port";
import { useItemFormMessages } from "./messages";
import type { DateProposals, FieldErrors } from "./types";

/** When an event takes place: its start and end, or its first and last day, each with its most usual values. */
export const TimeFields = (props: {
  time: EventTimeControl;
  timeZone: string;
  errors: FieldErrors;
  /** The days a template proposes, in the place of today, tomorrow and Monday. */
  proposals?: DateProposals;
  /** A person changed the time; `day` is the event's first day then, "" without one. */
  onChange: (day: string) => void;
  /** What belongs to the time as well, such as how often it repeats. */
  children?: JSX.Element;
}) => {
  const spaces = useSpaceMessages();
  const t = useItemFormMessages();
  const locale = useLocale();
  const time = props.time;
  const days = dayPresets(locale(), props.timeZone);
  const startPresets = [days.today, days.tomorrow, days.nextMonday].filter((day) => day !== undefined);
  const lengths = [
    { value: "30", label: t.minutes({ count: 30 }) },
    { value: "60", label: t.hours({ count: 1 }) },
    { value: "90", label: t.hours({ count: 1.5 }) },
    { value: "120", label: t.hours({ count: 2 }) },
  ];
  const dayCounts = [
    { value: "1", label: t.days({ count: 1 }) },
    { value: "2", label: t.days({ count: 2 }) },
    { value: "7", label: t.oneWeek },
  ];
  const changed = (change: () => void) => {
    change();
    props.onChange(time.firstDay());
  };
  // a function: the field has to be made inside the Presets to hear which day was picked
  const startDays = (control: () => JSX.Element) => (
    <Presets
      label={t.day}
      options={props.proposals?.options ?? startPresets}
      value={time.firstDay()}
      onPick={(day) => (props.proposals ? props.proposals.onPick(day) : changed(() => time.setDay(day)))}
    >
      {control()}
    </Presets>
  );
  return (
    <Topic
      title={t.time}
      end={<Check switch label={spaces.allDay} checked={time.allDay()} onChange={(on) => changed(() => time.setAllDay(on))} />}
    >
      <Pair>
        <div class="sp-if-cell">
          <Show
            when={time.allDay()}
            fallback={
              <Field label={t.start} name="start" error={props.errors.start} hint={props.proposals?.hint}>
                {startDays(() => (
                  <DateTimeInput value={time.start()} timeZone={props.timeZone} onInput={(value) => changed(() => time.setStart(value))} />
                ))}
              </Field>
            }
          >
            <Field label={t.firstDay} name="start" error={props.errors.start} hint={props.proposals?.hint}>
              {startDays(() => (
                <DateInput value={time.firstDay()} timeZone={props.timeZone} onInput={(day) => changed(() => time.setFirstDay(day))} />
              ))}
            </Field>
          </Show>
        </div>
        <div class="sp-if-cell">
          <Show
            when={time.allDay()}
            fallback={
              <Field label={t.end} name="end" error={props.errors.end}>
                <Presets
                  label={t.duration}
                  options={lengths}
                  value={`${time.minutes()}`}
                  onPick={(minutes) => changed(() => time.setMinutes(Number(minutes)))}
                >
                  <DateTimeInput value={time.end()} timeZone={props.timeZone} onInput={(value) => changed(() => time.setEnd(value))} />
                </Presets>
              </Field>
            }
          >
            <Field label={t.lastDay} name="end" error={props.errors.end}>
              <Presets
                label={t.duration}
                options={dayCounts}
                value={time.firstDay() && time.lastDay() ? `${time.days()}` : ""}
                onPick={(count) => changed(() => time.setDays(Number(count)))}
              >
                <DateInput value={time.lastDay()} timeZone={props.timeZone} onInput={(day) => changed(() => time.setLastDay(day))} />
              </Presets>
            </Field>
          </Show>
        </div>
      </Pair>
      {props.children}
    </Topic>
  );
};
