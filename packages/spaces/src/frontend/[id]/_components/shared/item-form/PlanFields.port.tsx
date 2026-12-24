import { useLocale } from "@k2b/ui";
import { DateTimeInput, Field, Input, Presets } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { useSpaceMessages } from "../../../messages";
import { dayPresets } from "./date";
import { Pair, Topic } from "./ItemFormParts.port";
import { useItemFormMessages } from "./messages";
import { NO_DATE } from "./templates";
import type { DateProposals } from "./types";

/** When a task is due and how long it takes. The time of day is free; a quick day keeps the one there is. */
export const PlanFields = (props: {
  /** `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` on the person's clock, "" without a deadline. */
  due: string;
  onDue: (due: string) => void;
  /** The days a template proposes, in the place of today, tomorrow, Friday and Monday. */
  proposals?: DateProposals;
  timeZone: string;
  /** Left out in the short form, which asks for the deadline alone. */
  estimate?: { minutes: number | null; onChange: (minutes: number | null) => void };
}) => {
  const spaces = useSpaceMessages();
  const t = useItemFormMessages();
  const days = dayPresets(useLocale()(), props.timeZone);
  const presets = [days.today, days.tomorrow, days.friday, days.nextMonday].filter((day) => day !== undefined);
  const estimates = [
    { value: "30", label: t.minutes({ count: 30 }) },
    { value: "60", label: t.hours({ count: 1 }) },
    { value: "120", label: t.hours({ count: 2 }) },
  ];
  const options = () => {
    const proposed = props.proposals;
    return proposed ? [...proposed.options, { value: NO_DATE, label: spaces.noDate }] : presets;
  };
  const pick = (day: string) => {
    if (day === NO_DATE) props.onDue("");
    else if (props.proposals) props.proposals.onPick(day);
    else props.onDue(`${day}${props.due.slice(10)}`);
  };
  return (
    <Topic title={t.planning}>
      <Pair>
        <div class="sp-if-cell">
          <Field label={t.due} name="due" hint={props.proposals?.hint}>
            <Presets label={t.day} options={options()} value={props.due.slice(0, 10) || NO_DATE} onPick={pick}>
              <DateTimeInput timeOptional value={props.due} timeZone={props.timeZone} onInput={props.onDue} />
            </Presets>
          </Field>
        </div>
        <Show when={props.estimate}>
          {(estimate) => (
            <div class="sp-if-cell">
              <Field label={t.estimate} name="estimate">
                <Presets
                  label={t.duration}
                  options={estimates}
                  value={`${estimate().minutes ?? ""}`}
                  onPick={(minutes) => estimate().onChange(Number(minutes))}
                >
                  <Input
                    type="number"
                    min={1}
                    value={`${estimate().minutes ?? ""}`}
                    placeholder="0"
                    end={t.estimateUnit}
                    onInput={(value) => estimate().onChange(Math.max(Number.parseInt(value, 10) || 0, 0) || null)}
                  />
                </Presets>
              </Field>
            </div>
          )}
        </Show>
      </Pair>
    </Topic>
  );
};
