import type { Recurrence } from "@/contracts";
import {
  type RecurrenceEndMode,
  type RecurrenceFormState,
  type RecurrenceFrequency,
  recurrenceFromFormState,
  recurrenceToFormState,
} from "@/presentation/recurrence";
import type { FormDateContext } from "./event-time";

export const REPEAT_CHOICES = ["never", "daily", "weekly", "biweekly", "monthly", "yearly", "custom"] as const;
export const REPEAT_UNITS = ["daily", "weekly", "monthly", "yearly"] as const satisfies readonly RecurrenceFrequency[];
export const REPEAT_ENDS = ["never", "on", "after"] as const satisfies readonly RecurrenceEndMode[];

/** How often an event repeats, as the form asks it; numbers stay as typed until the event is saved. */
export type RepeatDraft = {
  choice: (typeof REPEAT_CHOICES)[number];
  every: string;
  unit: RecurrenceFrequency;
  /** The chosen weekdays; none means the weekday of the start. */
  days: string[];
  ends: RecurrenceEndMode;
  until: string;
  count: string;
};

const whole = (value: string) => Math.max(Number.parseInt(value, 10) || 0, 0);

export const repeatDraft = (recurrence: Recurrence | null | undefined, dateConfig: FormDateContext): RepeatDraft => {
  const { preset, frequency, interval, byDay, endMode, until, count } = recurrenceToFormState(recurrence, dateConfig);
  const choice =
    preset === "never" ? "never" : interval === 1 ? frequency : interval === 2 && frequency === "weekly" ? "biweekly" : "custom";
  return {
    choice,
    every: interval > 1 ? `${interval}` : "3",
    unit: frequency,
    days: byDay,
    ends: endMode,
    until,
    count: count === null ? "" : `${count}`,
  };
};

export const repeatsWeekly = (draft: RepeatDraft) =>
  draft.choice === "weekly" || draft.choice === "biweekly" || (draft.choice === "custom" && draft.unit === "weekly");

/** The rule the draft stands for; an empty interval counts as one. */
export const repeatRule = (draft: RepeatDraft): RecurrenceFormState => ({
  preset: draft.choice === "never" ? "never" : "custom",
  frequency: draft.choice === "custom" ? draft.unit : draft.choice === "biweekly" || draft.choice === "never" ? "weekly" : draft.choice,
  interval: draft.choice === "custom" ? whole(draft.every) || 1 : draft.choice === "biweekly" ? 2 : 1,
  byDay: repeatsWeekly(draft) ? draft.days : [],
  endMode: draft.ends,
  until: draft.until,
  count: whole(draft.count) || null,
});

/**
 * The repetition as it is saved. A series that already exists keeps the days taken out of it, moved along with its start,
 * and a rule the person left alone keeps its own text, because it may say more than the form can ask.
 */
export const savedRepeat = (
  draft: RepeatDraft,
  startsAt: string,
  dateConfig: FormDateContext,
  series?: { recurrence?: Recurrence | null; startsAt?: string | null },
): Recurrence | null => {
  const saved = (from: RepeatDraft) => recurrenceFromFormState(repeatRule(from), startsAt, dateConfig);
  const next = saved(draft);
  const before = series?.recurrence;
  if (!next || !before || !series.startsAt) return next;
  const moved = Date.parse(startsAt) - Date.parse(series.startsAt);
  return {
    ...next,
    rrule: saved(repeatDraft(before, dateConfig))?.rrule === next.rrule ? before.rrule : next.rrule,
    exdate: before.exdate.map((day) => new Date(Date.parse(day) + moved).toISOString()),
  };
};
