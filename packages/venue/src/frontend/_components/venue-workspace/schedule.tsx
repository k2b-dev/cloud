import { type CalendarEventColor, type IntentTone, useLocale } from "@k2b/ui";
import { Check, Choice, DateInput, Field, Input, Select } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import type {
  DateOverride,
  DateOverrideInput,
  OpeningRule,
  OpeningRuleInput,
  ShiftTemplate,
  ShiftTemplateInput,
  UpcomingSlot,
} from "../../../contracts";
import { type VenueMessages, venueMessages } from "../../../messages";
import { type ClockTimeRead, readClockTime } from "./clock-time";
import { createSave, SaveDialog, type SaveDialogProps } from "./save-dialog";
import { dateKey } from "./utils";

/** The staffing target as people read it: `2`, or `1–3` when more people may join than the shift needs. */
export const slotTarget = (slot: Pick<UpcomingSlot, "minPeople" | "maxPeople">): string =>
  slot.maxPeople && slot.maxPeople > slot.minPeople ? `${slot.minPeople}–${slot.maxPeople}` : String(slot.minPeople);

/** Below target is only urgent this close to the start, and only when the venue does not open without the shift. */
const URGENT_BEFORE_START_MS = 24 * 60 * 60_000;

export type SlotState = {
  tone: IntentTone;
  color: CalendarEventColor;
  icon: string;
  label: string;
  /** Why the state is urgent, for a tooltip or a screen reader. */
  hint?: string;
};

/**
 * A shift's staffing state in the shared tone vocabulary. Each state carries its own icon and text, so no state
 * depends on color alone: ended is neutral, a reached target success, missing people a warning, and danger only
 * for a shift that opens the venue and still lacks people within a day of its start.
 */
export const slotState = (slot: UpcomingSlot, t: VenueMessages, now = new Date()): SlotState => {
  if (new Date(slot.endsAt) < now) return { tone: "neutral", color: "zinc", icon: "ti ti-history", label: t.ended };
  // a covered shift is the normal case: neutral in the calendar (identity B, rule 7), colour only where people miss
  if (slot.missingPeople === 0) return { tone: "success", color: "zinc", icon: "ti ti-check", label: slot.full ? t.full : t.covered };
  const label = t.missing({ count: slot.missingPeople });
  if (slot.template.requireTargetForOpening && new Date(slot.startsAt).getTime() - now.getTime() <= URGENT_BEFORE_START_MS) {
    return { tone: "danger", color: "red", icon: "ti ti-alert-triangle", label, hint: t.opensOnlyWhenStaffed };
  }
  return { tone: "warning", color: "amber", icon: "ti ti-progress", label };
};

/** The state line without the bar: `0 of 1–3 staffed · 1 missing`. */
export const slotStaffingLabel = (slot: UpcomingSlot, t: VenueMessages, now = new Date()): string =>
  `${t.staffed({ assigned: slot.assignedCount, target: slotTarget(slot) })} · ${slotState(slot, t, now).label}`;

/** Weekday names in the reader's locale, Monday first as in the calendar. */
const WEEKDAYS_FROM_MONDAY = [1, 2, 3, 4, 5, 6, 0] as const;
const weekdayName = (weekday: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + weekday)));
const weekdayOptions = (locale: string) =>
  WEEKDAYS_FROM_MONDAY.map((weekday) => ({ value: String(weekday), label: weekdayName(weekday, locale) }));

type TimeErrors = { startTime?: string; endTime?: string };

const timeError = (read: ClockTimeRead, t: VenueMessages): string | undefined =>
  read.kind === "empty"
    ? t.timeRequired
    : read.kind === "unreadable"
      ? t.timeUnreadable
      : read.kind === "dayEnd"
        ? t.timeLatest
        : undefined;

/**
 * A start and an end on the same day as typed, read as `HH:mm`, with an error per field: each is required and a time,
 * only the end may be 24:00 (the midnight that ends the day), and the end comes after the start.
 */
const readTimeRange = (startText: string, endText: string, t: VenueMessages) => {
  const start = readClockTime(startText);
  const end = readClockTime(endText, { end: true });
  const errors: TimeErrors = { startTime: timeError(start, t), endTime: timeError(end, t) };
  const startTime = start.kind === "time" ? start.value : "";
  const endTime = end.kind === "time" ? end.value : "";
  if (startTime && endTime && endTime <= startTime) errors.endTime = t.endAfterStart;
  return { startTime, endTime, errors };
};

/**
 * A start or end time of a venue range. k2b-ui gap: v2 has no time field yet, so a time is an `Input` with a
 * placeholder such as "09:00"; `readClockTime` reads what was typed when the dialog saves.
 */
function RangeTime(props: { name: string; label: string; value: string; onInput: (value: string) => void; error?: string }) {
  return (
    <Field name={props.name} label={props.label} error={props.error} required>
      <Input value={props.value} onInput={props.onInput} placeholder="09:00" inputMode="numeric" autocomplete="off" />
    </Field>
  );
}

/** Start and end side by side; what reads as a time shows as `HH:mm` once the dialog tried to save. */
function RangeTimes(props: {
  start: string;
  end: string;
  setStart: (value: string) => void;
  setEnd: (value: string) => void;
  errors: TimeErrors;
  t: VenueMessages;
}) {
  return (
    <Field.Row>
      <RangeTime name="startTime" label={props.t.startTime} value={props.start} onInput={props.setStart} error={props.errors.startTime} />
      <RangeTime name="endTime" label={props.t.endTime} value={props.end} onInput={props.setEnd} error={props.errors.endTime} />
    </Field.Row>
  );
}

/** Shows each typed time that reads as one in its `HH:mm` form, such as `930` as `09:30`. */
const tidyTimes = (range: { startTime: string; endTime: string }, setStart: (value: string) => void, setEnd: (value: string) => void) => {
  if (range.startTime) setStart(range.startTime);
  if (range.endTime) setEnd(range.endTime);
};

const hasErrors = (errors: Record<string, string | undefined>) => Object.values(errors).some(Boolean);

export function OpeningRuleDialog(props: SaveDialogProps<OpeningRuleInput> & { initial?: OpeningRule }) {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  const dialog = createSave(props);
  const [weekday, setWeekday] = createSignal(String(props.initial?.weekday ?? 1));
  const [startTime, setStartTime] = createSignal(props.initial?.startTime ?? "09:00");
  const [endTime, setEndTime] = createSignal(props.initial?.endTime ?? "17:00");
  const [note, setNote] = createSignal(props.initial?.note ?? "");
  // Fields say what is wrong only after the first attempt to save, not while someone is still typing.
  const [attempted, setAttempted] = createSignal(false);
  const range = () => readTimeRange(startTime(), endTime(), t());
  const errors = () => (attempted() ? range().errors : {});

  const submit = () => {
    setAttempted(true);
    const read = range();
    tidyTimes(read, setStartTime, setEndTime);
    if (hasErrors(read.errors)) return;
    void dialog.save({ weekday: Number(weekday()), startTime: read.startTime, endTime: read.endTime, note: note().trim() || null });
  };

  return (
    <SaveDialog
      title={props.initial ? t().editOpening : t().addOpening}
      icon="clock"
      submitLabel={props.initial ? t().save : t().add}
      open={props.open}
      onCancel={() => props.close(false)}
      onSubmit={submit}
      pending={dialog.pending()}
      error={dialog.error()}
    >
      <Field name="weekday" label={t().weekday}>
        <Select options={weekdayOptions(locale())} value={weekday()} onChange={setWeekday} />
      </Field>
      <RangeTimes start={startTime()} end={endTime()} setStart={setStartTime} setEnd={setEndTime} errors={errors()} t={t()} />
      <Field name="note" label={t().note} hint={t().publicNoteDescription} optional={t().optional}>
        <Input value={note()} onInput={setNote} />
      </Field>
    </SaveDialog>
  );
}

/**
 * Adds or edits an exception for one date: closed all day, or a special opening with its own times that replace
 * the day's regular hours. The kind is an explicit choice, so saving never changes it by accident. A date in
 * `takenDates` already has another exception; the date field says so instead of replacing that one.
 */
export function ExceptionDialog(
  props: SaveDialogProps<DateOverrideInput> & {
    timeZone: string;
    initial?: DateOverride;
    today?: string;
    takenDates?: readonly string[];
  },
) {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  const dialog = createSave(props);
  const [kind, setKind] = createSignal<DateOverride["kind"]>(props.initial?.kind ?? "closed");
  const [date, setDate] = createSignal(props.initial?.date ?? props.today ?? dateKey(new Date(), props.timeZone));
  const [startTime, setStartTime] = createSignal(props.initial?.startTime ?? "18:00");
  const [endTime, setEndTime] = createSignal(props.initial?.endTime ?? "22:00");
  const [note, setNote] = createSignal(props.initial?.note ?? "");
  const [attempted, setAttempted] = createSignal(false);
  const range = () => readTimeRange(startTime(), endTime(), t());
  const dateError = () => (!date() ? t().pickDate : props.takenDates?.includes(date()) ? t().exceptionDateTaken : undefined);
  const errors = (): TimeErrors & { date?: string } =>
    attempted() ? { date: dateError(), ...(kind() === "open" ? range().errors : {}) } : {};

  const submit = () => {
    setAttempted(true);
    const read = range();
    if (kind() === "open") tidyTimes(read, setStartTime, setEndTime);
    if (dateError() || (kind() === "open" && hasErrors(read.errors))) return;
    const trimmedNote = note().trim() || null;
    void dialog.save(
      kind() === "open"
        ? { date: date(), kind: "open", startTime: read.startTime, endTime: read.endTime, note: trimmedNote }
        : { date: date(), kind: "closed", note: trimmedNote },
    );
  };

  return (
    <SaveDialog
      title={props.initial ? t().editException : t().addException}
      icon={kind() === "open" ? "calendar-plus" : "calendar-off"}
      submitLabel={props.initial ? t().save : t().add}
      open={props.open}
      onCancel={() => props.close(false)}
      onSubmit={submit}
      pending={dialog.pending()}
      error={dialog.error()}
    >
      <Field name="kind" label={t().exceptionKind} hint={kind() === "open" ? t().specialOpeningHint : t().closedDayHint}>
        <Choice
          name="kind"
          options={[
            { value: "closed", label: t().closed },
            { value: "open", label: t().specialOpeningKind },
          ]}
          value={kind()}
          onChange={(value) => setKind(value === "open" ? "open" : "closed")}
        />
      </Field>
      <Field name="date" label={t().date} error={errors().date} required>
        <DateInput value={date()} onInput={setDate} timeZone={props.timeZone} />
      </Field>
      <Show when={kind() === "open"}>
        <RangeTimes start={startTime()} end={endTime()} setStart={setStartTime} setEnd={setEndTime} errors={errors()} t={t()} />
      </Show>
      <Field name="note" label={t().note} hint={t().publicNoteDescription} optional={t().optional}>
        <Input value={note()} onInput={setNote} placeholder={kind() === "open" ? t().specialOpeningNotePlaceholder : t().publicHoliday} />
      </Field>
    </SaveDialog>
  );
}

type ShiftRepeat = "weekly" | "once";

type ShiftTemplateDraft = {
  title: string;
  repeat: ShiftRepeat;
  weekdays: number[];
  date: string;
  startTime: string;
  endTime: string;
  minPeople: string;
  maxPeople: string;
  requireTargetForOpening: boolean;
  active: boolean;
};

type ShiftTemplateErrors = {
  title?: string;
  weekdays?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  minPeople?: string;
  maxPeople?: string;
};

const WHOLE_NUMBER = /^\d+$/;

/** One-off shifts can be planned from today through a year ahead, as the server accepts them. */
const ONE_OFF_DAYS_AHEAD = 366;
const dateKeyAfter = (date: string, days: number) =>
  new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Checks a shift draft field by field and builds one template per chosen weekday, in calendar order, or one
 * one-off shift for the chosen date, when every field is valid. The server applies the same rules. A one-off
 * date outside today through a year ahead is only an error when it is new: an unchanged past date stays editable.
 */
const buildShiftTemplates = (
  draft: ShiftTemplateDraft,
  t: VenueMessages,
  dateBounds: { today: string; keep?: string | null },
): { inputs: ShiftTemplateInput[]; errors: ShiftTemplateErrors; times: { startTime: string; endTime: string } } => {
  const title = draft.title.trim();
  const min = draft.minPeople.trim();
  const max = draft.maxPeople.trim();
  const times = readTimeRange(draft.startTime, draft.endTime, t);
  const errors: ShiftTemplateErrors = {
    title: title ? undefined : t.titleRequired,
    weekdays: draft.repeat === "weekly" && draft.weekdays.length === 0 ? t.pickWeekday : undefined,
    date: draft.repeat === "once" ? oneOffDateError(draft.date, dateBounds, t) : undefined,
    ...times.errors,
    minPeople: WHOLE_NUMBER.test(min) ? undefined : t.peopleInvalid,
    maxPeople: max && !WHOLE_NUMBER.test(max) ? t.peopleInvalid : undefined,
  };
  if (!errors.minPeople && !errors.maxPeople) {
    if (max && Number(max) < Number(min)) errors.maxPeople = t.shiftValidationMaximum;
    if (draft.requireTargetForOpening && Number(min) < 1) errors.minPeople = t.shiftValidationTarget;
  }
  if (hasErrors(errors)) return { inputs: [], errors, times };
  const shared = {
    title,
    startTime: times.startTime,
    endTime: times.endTime,
    minPeople: Number(min),
    maxPeople: max ? Number(max) : null,
    requireTargetForOpening: draft.requireTargetForOpening,
    active: draft.active,
  };
  if (draft.repeat === "once") return { inputs: [{ ...shared, date: draft.date }], errors, times };
  const weekdays = WEEKDAYS_FROM_MONDAY.filter((weekday) => draft.weekdays.includes(weekday));
  return { inputs: weekdays.map((weekday) => ({ ...shared, weekday })), errors, times };
};

const oneOffDateError = (date: string, bounds: { today: string; keep?: string | null }, t: VenueMessages): string | undefined => {
  if (!date) return t.pickDate;
  if (date === bounds.keep) return undefined;
  return date < bounds.today || date > dateKeyAfter(bounds.today, ONE_OFF_DAYS_AHEAD) ? t.oneOffDateRange : undefined;
};

/**
 * Creates a weekly shift on one or several weekdays at once, as one template per weekday, or a one-off shift on
 * one date; or edits one of them. Editing keeps the kind and a single weekday, because every weekday is a
 * template of its own.
 */
export function ShiftTemplateDialog(
  props: SaveDialogProps<ShiftTemplateInput[]> & { initial?: ShiftTemplate; timeZone: string; today: string },
) {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  const dialog = createSave(props);
  const [title, setTitle] = createSignal(props.initial?.title ?? "");
  const [repeat, setRepeat] = createSignal<ShiftRepeat>(props.initial?.date ? "once" : "weekly");
  const [weekdays, setWeekdays] = createSignal<number[]>([props.initial?.weekday ?? 1]);
  const [date, setDate] = createSignal(props.initial?.date ?? props.today);
  const [startTime, setStartTime] = createSignal(props.initial?.startTime ?? "09:00");
  const [endTime, setEndTime] = createSignal(props.initial?.endTime ?? "13:00");
  const [minPeople, setMinPeople] = createSignal(String(props.initial?.minPeople ?? 1));
  const [maxPeople, setMaxPeople] = createSignal(props.initial?.maxPeople == null ? "" : String(props.initial.maxPeople));
  const [requireTargetForOpening, setRequireTargetForOpening] = createSignal(props.initial?.requireTargetForOpening ?? false);
  const [attempted, setAttempted] = createSignal(false);
  const result = () =>
    buildShiftTemplates(
      {
        title: title(),
        repeat: repeat(),
        weekdays: weekdays(),
        date: date(),
        startTime: startTime(),
        endTime: endTime(),
        minPeople: minPeople(),
        maxPeople: maxPeople(),
        requireTargetForOpening: requireTargetForOpening(),
        active: props.initial?.active ?? true,
      },
      t(),
      { today: props.today, keep: props.initial?.date },
    );
  const errors = (): ShiftTemplateErrors => (attempted() ? result().errors : {});
  const count = () => (repeat() === "weekly" ? weekdays().length : 1);

  const submit = () => {
    setAttempted(true);
    const { inputs, times } = result();
    tidyTimes(times, setStartTime, setEndTime);
    if (inputs.length > 0) void dialog.save(inputs);
  };

  return (
    <SaveDialog
      title={props.initial ? t().editShift : t().addShift}
      icon="calendar-plus"
      submitLabel={props.initial ? t().save : count() > 1 ? t().addShifts({ count: count() }) : t().add}
      open={props.open}
      onCancel={() => props.close(false)}
      onSubmit={submit}
      pending={dialog.pending()}
      error={dialog.error()}
    >
      <Field name="title" label={t().title} error={errors().title} required>
        <Input value={title()} onInput={setTitle} placeholder={t().morningShift} />
      </Field>
      <Show when={!props.initial}>
        <Field name="repeat" label={t().shiftRepeat}>
          <Choice
            name="repeat"
            options={[
              { value: "weekly", label: t().shiftWeekly },
              { value: "once", label: t().shiftOnce },
            ]}
            value={repeat()}
            onChange={(value) => setRepeat(value === "once" ? "once" : "weekly")}
          />
        </Field>
      </Show>
      <Show
        when={repeat() === "weekly"}
        fallback={
          <Field name="date" label={t().date} hint={t().oneOffShiftHint} error={errors().date} required>
            <DateInput value={date()} onInput={setDate} timeZone={props.timeZone} />
          </Field>
        }
      >
        <Show
          when={!props.initial}
          fallback={
            <Field name="weekday" label={t().weekday}>
              <Select
                options={weekdayOptions(locale())}
                value={String(weekdays()[0] ?? 1)}
                onChange={(value) => setWeekdays([Number(value)])}
              />
            </Field>
          }
        >
          <Field name="weekdays" label={t().weekdays} hint={t().weekdaysDescription} error={errors().weekdays}>
            <Choice
              name="weekdays"
              multiple
              options={weekdayOptions(locale())}
              value={weekdays().map(String)}
              onChange={(values) => setWeekdays(values.map(Number))}
            />
          </Field>
        </Show>
      </Show>
      <RangeTimes start={startTime()} end={endTime()} setStart={setStartTime} setEnd={setEndTime} errors={errors()} t={t()} />
      <Field.Row>
        <Field name="minPeople" label={t().targetPeople} error={errors().minPeople} required>
          <Input value={minPeople()} onInput={setMinPeople} inputMode="numeric" />
        </Field>
        <Field name="maxPeople" label={t().maxPeople} error={errors().maxPeople} optional={t().optional}>
          <Input value={maxPeople()} onInput={setMaxPeople} inputMode="numeric" />
        </Field>
      </Field.Row>
      <Check
        label={t().requireTarget}
        description={t().requireTargetDescription}
        checked={requireTargetForOpening()}
        onChange={setRequireTargetForOpening}
      />
    </SaveDialog>
  );
}
