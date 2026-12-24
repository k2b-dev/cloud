import { useLocale } from "@k2b/ui";
import { Choice, DateInput, Field, Input, Select } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { repeatSentence, weekdayId, weekdayOptions } from "@/presentation/recurrence";
import { useItemFormMessages } from "./messages";
import { chosenDays, REPEAT_CHOICES, REPEAT_ENDS, REPEAT_UNITS, type RepeatDraft, repeatRule, repeatsWeekly } from "./repeat";
import type { FieldErrors } from "./types";

/** How often an event repeats on the left, until when on the right, and both in one sentence below. */
export const RepeatFields = (props: {
  value: RepeatDraft;
  /** The day of the first event, "" while it has none. */
  day: string;
  timeZone: string;
  errors: FieldErrors;
  onChange: (change: Partial<RepeatDraft>) => void;
}) => {
  const t = useItemFormMessages();
  const locale = useLocale();
  const choices = {
    never: t.repeatNever,
    daily: t.repeatDaily,
    weekly: t.repeatWeekly,
    biweekly: t.repeatBiweekly,
    monthly: t.repeatMonthly,
    yearly: t.repeatYearly,
    custom: t.repeatCustom,
  };
  const units = { daily: t.unitDays, weekly: t.unitWeeks, monthly: t.unitMonths, yearly: t.unitYears };
  const ends = { never: t.repeatNever, on: t.endsOn, after: t.endsAfter };
  const weekdays = weekdayOptions({ locale: locale() }).map(({ id, fullLabel }) => ({
    value: id,
    label: fullLabel,
    short: fullLabel.slice(0, 2),
  }));
  const repeats = () => props.value.choice !== "never";
  const sentence = () => repeatSentence(repeatRule(props.value), props.day, locale());
  return (
    <>
      <div classList={{ "sp-if-column": !repeats(), "sp-if-pair": repeats() }} data-port>
        <div class="sp-if-column">
          <Field label={t.repeat} name="repeat">
            <Select
              value={props.value.choice}
              options={REPEAT_CHOICES.map((value) => ({ value, label: choices[value] }))}
              onChange={(value) => props.onChange({ choice: REPEAT_CHOICES.find((entry) => entry === value) ?? "never" })}
            />
          </Field>
          <Show when={props.value.choice === "custom"}>
            <div class="sp-if-every">
              <Field label={t.every} name="every">
                <Input type="number" min={1} value={props.value.every} onInput={(every) => props.onChange({ every })} />
              </Field>
              <Field label={t.unit} name="unit">
                <Select
                  value={props.value.unit}
                  options={REPEAT_UNITS.map((value) => ({ value, label: units[value] }))}
                  onChange={(value) => props.onChange({ unit: REPEAT_UNITS.find((entry) => entry === value) ?? "weekly" })}
                />
              </Field>
            </div>
          </Show>
          <Show when={repeatsWeekly(props.value)}>
            <Field label={t.weekdays} name="days">
              <Choice
                name="days"
                multiple
                inline
                wide
                options={weekdays}
                value={props.value.days.length || !props.day ? props.value.days : [weekdayId(props.day)]}
                onChange={(days) => props.onChange({ days: chosenDays(days, props.day) })}
              />
            </Field>
          </Show>
        </div>
        <Show when={repeats()}>
          <div class="sp-if-column">
            <Field label={t.ends} name="ends">
              <Select
                value={props.value.ends}
                options={REPEAT_ENDS.map((value) => ({ value, label: ends[value] }))}
                onChange={(value) => props.onChange({ ends: REPEAT_ENDS.find((entry) => entry === value) ?? "never" })}
              />
            </Field>
            <Show when={props.value.ends === "on"}>
              <Field label={t.lastEvent} name="until" error={props.errors.until}>
                <DateInput value={props.value.until} timeZone={props.timeZone} onInput={(until) => props.onChange({ until })} />
              </Field>
            </Show>
            <Show when={props.value.ends === "after"}>
              <Field label={t.number} name="count" error={props.errors.count}>
                <Input type="number" min={1} value={props.value.count} end={t.events} onInput={(count) => props.onChange({ count })} />
              </Field>
            </Show>
          </div>
        </Show>
      </div>
      <Show when={sentence()}>
        <p class="sp-if-words" role="status">
          {sentence()}
        </p>
      </Show>
    </>
  );
};
