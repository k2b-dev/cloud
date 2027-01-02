import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createRenderEffect, createSignal, createUniqueId, on, Show, untrack, useContext } from "solid-js";
import { dateInputWeekday, formatDateInput, parseDateInput } from "../inputs/date-input";
import { dateKey, isCalendarDay, isDateKey } from "../inputs/date-picker";
import { createHandover, reportValidity } from "../internal/typed-validity";
import { useLocale } from "../intl/locale";
import { usePopover } from "./behavior/popover";
import { hourCycleOf, readTime, timeExample } from "./behavior/time-text";
import { FieldContext, type FieldIds, PickedContext, type Refusal, useField } from "./controls";
import { useDateMessages } from "./date-messages";
import { DatePicker } from "./date-picker";
import { Icon } from "./marks";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";

/** What a `ref` of a `DateInput`, `TimeInput` or `DateTimeInput` can do. */
export type TypedFieldHandle = {
  /**
   * Shows `value` again, in place of text the field did not take. Call it where a button of your own sets the value:
   * the field cannot see that the page set the one it already had. A button of `Presets` does this by itself.
   */
  reset: () => void;
};

type TypedFieldRef = TypedFieldHandle | ((handle: TypedFieldHandle) => void);

/**
 * What keeps a typed control from being saved, in `words`. Once the page asked, a control in a `Field` says it there;
 * without one, the browser says it at the focused control. Words that no longer apply leave and only hold their room,
 * and nothing is said again before the page asks again.
 */
const createRefusal = (field: FieldIds | undefined, words: () => string | undefined, input: () => HTMLInputElement | undefined) => {
  const [said, setSaid] = createSignal<Refusal>();
  field?.refusal?.(said);
  createRenderEffect(() => {
    const now = words();
    setSaid((last) => (last && last.words !== now ? { ...last, settled: true } : last));
  });
  return {
    /** The words stand at the field now, so the control is marked with them. */
    stands: () => said()?.settled === false,
    say: (refused: boolean) => {
      const now = refused ? words() : undefined;
      setSaid(now === undefined ? undefined : { words: now, settled: false });
      if (now && !field?.refusal && input() === document.activeElement) input()?.reportValidity();
    },
  };
};

/** The two ways a page says that its `value` counts although it is the one from before: a quick value, and the `ref`. */
const hearReset = (ref: TypedFieldRef | undefined, reset: () => void) => {
  if (typeof ref === "function") ref({ reset });
  const picked = useContext(PickedContext);
  if (picked) createEffect(on(picked, reset, { defer: true }));
};

export type DateInputProps = {
  /** The id of the visible text input, for links and validation targets. */
  id?: string;
  /** The date as a date key ("2026-12-15") or as the locale writes it ("15/12/2026" in en-GB); the field shows the second. */
  value?: string;
  /**
   * A picked or typed date as a date key ("2026-12-15"), or "" when the field was emptied. Typed text applies on Enter
   * or when the field is left; text that is no date marks the field and applies nothing.
   */
  onInput?: (value: string) => void;
  /**
   * `false` when typed text is no date and is therefore not applied, `true` once it is right again: a date was typed or
   * picked, the field was emptied, another `value` or `reset` of the `ref` replaced the text, or the field went away. It
   * comes with Enter or when the field is left, before the click on a button acts. An empty field is right, also a
   * required one.
   */
  onValidityChange?: (valid: boolean) => void;
  /** The field's `reset`, for a button that sets the value the field already has. */
  ref?: TypedFieldRef;
  /** Show the short weekday beside a valid date. Editing and form submission stay numeric. */
  weekday?: boolean;
  /** A quiet example date while the field is empty. */
  placeholder?: string;
  /** The name a form sends the date key under; the field's name by default. */
  name?: string;
  /** A name when the date stands without a Field. */
  label?: string;
  /**
   * The zone that says which day today is, for words such as "today" or "+3" and the calendar's today; "UTC" by
   * default. Give the person's zone, the same on the server and in the island, as for `FilterBar`.
   */
  timeZone?: string;
  disabled?: boolean;
};

/**
 * A date field: the date typed in the order of the locale ("24/11/2026" in en-GB, also "today", "+3", "Wed"), and the calendar
 * symbol at its end opens `DatePicker` below it. Picking a day fills the field and gives the focus back to it.
 */
export const DateInput = (incoming: DateInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const locale = useLocale();
  const t = useDateMessages();
  // today in one zone on the server and in the browser, so "heute" names the same day on both sides
  const today = () => dateKey(new Date(), { timeZone: props.timeZone ?? "UTC" });
  /** A date key for a value, or `undefined` when it is no readable date (also a key of a day that does not exist). */
  const keyOf = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    if (isDateKey(value)) return isCalendarDay(value) ? value : undefined;
    const read = parseDateInput(value, { today: today(), locale: locale() });
    return read.kind === "date" ? read.date : undefined;
  };
  const shown = (value: string | undefined) => (value && isCalendarDay(value) ? formatDateInput(value, locale()) : (value ?? ""));
  // Without `onInput` the field keeps what was picked or typed itself, so it always shows the date it holds.
  const [own, setOwn] = createSignal(props.value);
  createRenderEffect(() => setOwn(props.value));
  const [text, setText] = createSignal(shown(props.value));
  const [unreadable, setUnreadable] = createSignal(false);
  /** Someone changed the text and has not left the field yet. */
  const [typing, setTyping] = createSignal(false);
  // Another date takes the place of the text, also of one that was no date.
  createRenderEffect(() => {
    setText(shown(own()));
    setUnreadable(false);
    setTyping(false);
  });
  hearReset(props.ref, () => {
    setOwn(props.value);
    setText(shown(props.value));
    setUnreadable(false);
    setTyping(false);
  });
  // Keep the weekday outside the editable value so focus and selection never rewrite the input.
  const weekdayId = createUniqueId();
  const weekday = createMemo(() => {
    if (!props.weekday || !text().trim() || text() !== shown(own())) return;
    const key = keyOf(own());
    return key ? dateInputWeekday(key, locale()) : undefined;
  });
  const [open, setOpen] = createSignal(false);
  let input: HTMLInputElement | undefined;
  // Keep native label activation for both authored and generated ids, even without browser code.
  field?.labelFor?.(() => props.id ?? field.control);
  const take = (key: string) =>
    handover.now(() => {
      setTyping(false);
      setUnreadable(false);
      setOwn(key);
      setText(shown(key));
      props.onInput?.(key);
    });
  const commit = (typed: string) => handover.now(() => read(typed));
  const read = (typed: string) => {
    setTyping(false);
    if (!typed.trim()) {
      // emptied, also from text that was no date
      if (own() || unreadable()) take("");
      return;
    }
    const key = keyOf(typed);
    if (key === undefined) {
      setUnreadable(true);
      return;
    }
    if (key !== keyOf(own())) take(key);
    else {
      setUnreadable(false);
      setText(shown(key));
    }
  };
  /** What keeps a save from taking the field; the example is a date as this field shows it. */
  const problem = () => (unreadable() ? t().unreadable({ example: formatDateInput("2026-11-24", locale()) }) : field?.missing?.());
  const handover = createHandover(() => !props.disabled && (typing() || problem() !== undefined));
  const refusal = createRefusal(field, problem, () => input);
  reportValidity(
    () => Boolean(props.disabled) || !unreadable(),
    () => props.onValidityChange,
    {
      input: () => input,
      settle: () => {
        // a refused text may since say again what the field holds
        if (unreadable() || text() !== shown(own())) commit(text());
      },
      accepts: () => Boolean(props.disabled) || !problem(),
      say: refusal.say,
      pending: handover.pending,
    },
  );
  const popover = usePopover(() => ({ open: open(), onOpenChange: setOpen }));
  // A field that becomes disabled takes nothing more, so a calendar that is open goes away.
  createEffect(() => {
    if (props.disabled) setOpen(false);
  });
  const invalid = () => field?.invalid || unreadable() || refusal.stands();
  // it makes the form invalid too, so it never sends the date the field held before, or none for half a moment
  createEffect(() => input?.setCustomValidity(problem() ?? ""));
  return (
    <span
      class="k2-input"
      data-k2-part="DateInput"
      data-invalid={invalid() ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
    >
      <Show when={weekday()}>{(day) => <span id={weekdayId}>{day()},</span>}</Show>
      <input
        ref={input}
        id={props.id ?? field?.control}
        type="text"
        inputmode="numeric"
        autocomplete="off"
        value={text()}
        placeholder={props.placeholder}
        disabled={props.disabled}
        aria-label={field?.label ? undefined : props.label}
        aria-labelledby={field?.label}
        aria-invalid={invalid() ? "true" : undefined}
        aria-describedby={weekday() ? [field?.described, weekdayId].filter(Boolean).join(" ") : field?.described}
        title={invalid() ? problem() : undefined}
        required={field?.required || undefined}
        onInput={(event) => {
          setText(event.currentTarget.value);
          setTyping(text() !== shown(own()));
        }}
        onChange={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isComposingKey(event)) commit(event.currentTarget.value);
          if (event.key === "ArrowDown" && event.altKey) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      />
      <Show when={props.name ?? field?.name}>
        {(name) => <input type="hidden" name={name()} value={keyOf(own()) ?? own() ?? ""} disabled={props.disabled} />}
      </Show>
      <span class="k2-input-end">
        <popover.Trigger
          class="k2-btn"
          data-k2-part="Button"
          data-variant="ghost"
          data-icon-only=""
          disabled={props.disabled}
          aria-label={t().openCalendar}
          data-k2-tip={tipText()}
        >
          <Icon name="calendar" />
        </popover.Trigger>
      </span>
      <popover.Popup class="k2-pop k2-dpop" data-k2-part="Popover" side="bottom" align="end" sideOffset={4} collisionPadding={8}>
        <DatePicker
          value={keyOf(own())}
          timeZone={props.timeZone ?? "UTC"}
          label={props.label}
          autoFocus
          onPick={(key) => {
            // it can still hold the focus while it closes
            if (props.disabled) return;
            take(key);
            setOpen(false);
            input?.focus({ preventScroll: true });
          }}
        />
      </popover.Popup>
    </span>
  );
};

export type TimeInputProps = {
  /** The time of day as "HH:MM" on the 24-hour clock ("09:30"); "" or left out while there is none. */
  value?: string;
  /**
   * A typed time as "HH:MM", or "" when the field was emptied. Typed text applies on Enter or when the field is left;
   * an arrow key applies at once. Text that is no time marks the field and applies nothing.
   */
  onInput?: (value: string) => void;
  /**
   * `false` when typed text is no time and is therefore not applied, `true` once it is right again, as in `DateInput`.
   * A disabled field is right.
   */
  onValidityChange?: (valid: boolean) => void;
  /** The field's `reset`, for a button that sets the value the field already has. */
  ref?: TypedFieldRef;
  /**
   * The end of a span of a day, such as opening hours until midnight: "24" or "24:00" is the midnight that ends the
   * day and applies as "24:00". Without it a time runs from 00:00 to 23:59.
   */
  dayEnd?: boolean;
  /** The minutes the Up and Down keys move the time, on a grid of them; 15 by default. */
  step?: number;
  /** A quiet example time while the field is empty, such as "09:00". */
  placeholder?: string;
  /** The name a form sends the "HH:MM" value under; the field's name by default. */
  name?: string;
  /** A name when the time stands without a Field. */
  label?: string;
  disabled?: boolean;
};

const DAY_MINUTES = 24 * 60;
const minutesOf = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
/** "24", "24:00", "2400": the midnight that ends a day. */
const dayEndText = /^24(?:\s*[:.h]?\s*0{1,2})?(?:\s*uhr)?$/i;

/**
 * A time of day: typed as people write it ("9", "930", "9:30", "2:30 pm"), shown as the locale writes it
 * ("09:30", "9:30 AM"), sent as "HH:MM". Up and Down move it by `step` minutes. It has the metrics of `Input`, and the
 * phone offers digits where the locale's clock needs none of its words.
 */
export const TimeInput = (incoming: TimeInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const locale = useLocale();
  const t = useDateMessages();
  /** The "HH:MM" a text means, or `undefined` when it is no time. */
  const keyOf = (text: string): string | undefined => {
    const typed = text.trim();
    if (!typed) return undefined;
    if (props.dayEnd && dayEndText.test(typed)) return "24:00";
    return readTime(typed, locale());
  };
  const shown = (value: string | undefined) => {
    if (!value || !/^\d{2}:\d{2}$/.test(value)) return value ?? "";
    if (value === "24:00") return value;
    const [hour = 0, minute = 0] = value.split(":").map(Number);
    return new Intl.DateTimeFormat(locale(), {
      hour: hourCycleOf(locale()) === 12 ? "numeric" : "2-digit",
      minute: "2-digit",
      hourCycle: hourCycleOf(locale()) === 12 ? "h12" : "h23",
      numberingSystem: "latn",
      timeZone: "UTC",
    }).format(Date.UTC(2000, 0, 1, hour, minute));
  };
  // Without `onInput` the field keeps what was typed itself, so it always shows the time it holds.
  const [own, setOwn] = createSignal(props.value ?? "");
  createRenderEffect(() => setOwn(props.value ?? ""));
  const [text, setText] = createSignal(shown(props.value));
  const [unreadable, setUnreadable] = createSignal(false);
  /** Someone changed the text and has not left the field yet. */
  const [typing, setTyping] = createSignal(false);
  // Another time takes the place of the text, also of one that was no time.
  createRenderEffect(() => {
    setText(shown(own()));
    setUnreadable(false);
    setTyping(false);
  });
  hearReset(props.ref, () => {
    setOwn(props.value ?? "");
    setText(shown(props.value));
    setUnreadable(false);
    setTyping(false);
  });
  let input: HTMLInputElement | undefined;
  const take = (value: string) =>
    handover.now(() => {
      setTyping(false);
      setUnreadable(false);
      setOwn(value);
      setText(shown(value));
      props.onInput?.(value);
    });
  const commit = (typed: string) => handover.now(() => read(typed));
  const read = (typed: string) => {
    setTyping(false);
    if (!typed.trim()) {
      if (own()) take("");
      setUnreadable(false);
      return;
    }
    const value = keyOf(typed);
    if (value === undefined) return setUnreadable(true);
    if (value !== own()) take(value);
    else {
      setUnreadable(false);
      setText(shown(value));
    }
  };
  /** Up and Down: the next line of the grid of `step` minutes, within the day; the end of the day only with `dayEnd`. */
  const move = (direction: 1 | -1) => {
    const from = keyOf(text()) ?? (own() || undefined);
    if (from === undefined) return;
    const step = Math.max(1, props.step ?? 15);
    const minutes = minutesOf(from);
    const next = direction > 0 ? Math.floor(minutes / step) * step + step : Math.ceil(minutes / step) * step - step;
    if (next < 0 || next > (props.dayEnd ? DAY_MINUTES : DAY_MINUTES - 1)) return;
    take(hhmm(next));
  };
  /** What keeps a save from taking the field. */
  const problem = () => (unreadable() ? t().timeUnreadable({ example: timeExample(locale()) }) : field?.missing?.());
  const handover = createHandover(() => !props.disabled && (typing() || problem() !== undefined));
  const refusal = createRefusal(field, problem, () => input);
  reportValidity(
    () => Boolean(props.disabled) || !unreadable(),
    () => props.onValidityChange,
    {
      input: () => input,
      settle: () => {
        // a refused text may since say again what the field holds
        if (unreadable() || text() !== shown(own())) commit(text());
      },
      accepts: () => Boolean(props.disabled) || !problem(),
      say: refusal.say,
      pending: handover.pending,
    },
  );
  const invalid = () => field?.invalid || unreadable() || refusal.stands();
  // it makes the form invalid too, so it never sends the time the field held before, or none for half a moment
  createEffect(() => input?.setCustomValidity(problem() ?? ""));
  return (
    <span
      class="k2-input"
      data-k2-part="TimeInput"
      data-invalid={invalid() ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
    >
      <input
        ref={input}
        id={field?.control}
        type="text"
        // a 24-hour clock needs only digits; a 12-hour one also its "am" and "pm"
        inputmode={hourCycleOf(locale()) === 12 ? "text" : "numeric"}
        autocomplete="off"
        value={text()}
        placeholder={props.placeholder}
        disabled={props.disabled}
        aria-label={field?.label ? undefined : props.label}
        aria-invalid={invalid() ? "true" : undefined}
        aria-describedby={field?.described}
        title={invalid() ? problem() : undefined}
        required={field?.required || undefined}
        onInput={(event) => {
          setText(event.currentTarget.value);
          setTyping(text() !== shown(own()));
        }}
        onChange={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (isComposingKey(event)) return;
          if (event.key === "Enter") commit(event.currentTarget.value);
          if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.altKey && !props.disabled) {
            event.preventDefault();
            move(event.key === "ArrowUp" ? 1 : -1);
          }
        }}
      />
      <Show when={props.name ?? field?.name}>
        {(name) => <input type="hidden" name={name()} value={own()} disabled={props.disabled} />}
      </Show>
    </span>
  );
};

export type DateTimeInputProps = {
  /** The moment as a wall time "YYYY-MM-DDTHH:MM" ("2026-12-01T09:30"); "" or left out while there is none. */
  value?: string;
  /**
   * The day and the time as "YYYY-MM-DDTHH:MM" once both are there, "" while one of them is missing. With only one part
   * a `<form>` is not sent and `createTypedFields().check()` says `false`: the field asks for the other part. With both
   * parts empty "" means that there is no moment.
   */
  onInput?: (value: string) => void;
  /**
   * `false` while the day or the time holds typed text that is none and is therefore not applied, `true` once both are
   * right again, as in `DateInput`. A part that is missing is not wrong: `onInput` says "" for it.
   */
  onValidityChange?: (valid: boolean) => void;
  /** The field's `reset`, for a button that sets the value the field already has, also "" while a part is missing. */
  ref?: TypedFieldRef;
  /**
   * The time may stay open, as in a deadline: a day alone is a value too, "YYYY-MM-DD", and the empty time says "Time".
   * A time typed without a day takes today; without its day a time goes too.
   */
  timeOptional?: boolean;
  /** The zone that says which day "today" is in the day's field; "UTC" by default, as for `DateInput`. */
  timeZone?: string;
  /** The name a form sends the "YYYY-MM-DDTHH:MM" value under; the field's name by default. */
  name?: string;
  /** A name when it stands without a Field. */
  label?: string;
};

/**
 * A moment as a day and a time side by side under one label, such as "From" of a span: a `DateInput` and a `TimeInput`
 * that the field's label names as one group ("Date" and "Time" name each part), also side by side on the phone.
 */
export const DateTimeInput = (incoming: DateTimeInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  field?.group();
  const t = useDateMessages();
  const split = (value: string | undefined) => {
    const [date = "", time = ""] = (value ?? "").split("T");
    return { date, time: time.slice(0, 5) };
  };
  const [parts, setParts] = createSignal(split(props.value));
  const joined = () => {
    const { date, time } = parts();
    if (date && time) return `${date}T${time}`;
    return props.timeOptional ? date : "";
  };
  // a value from outside replaces the parts, but not the "" that only says one part is still missing
  createRenderEffect(() => {
    const value = props.value ?? "";
    if (value !== untrack(joined)) setParts(split(value));
  });
  let dayField: TypedFieldHandle | undefined;
  let timeField: TypedFieldHandle | undefined;
  hearReset(props.ref, () => {
    setParts(split(props.value));
    dayField?.reset();
    timeField?.reset();
  });
  const [dayRight, setDayRight] = createSignal(true);
  const [timeRight, setTimeRight] = createSignal(true);
  const set = (next: { date?: string; time?: string }) => {
    const now = { ...parts(), ...next };
    // a day that is no date is not missing: today would take the place of what was typed
    if (props.timeOptional && !now.date && dayRight())
      setParts(next.time ? { date: dateKey(new Date(), { timeZone: props.timeZone ?? "UTC" }), time: next.time } : { date: "", time: "" });
    else setParts(now);
    props.onInput?.(joined());
  };
  reportValidity(
    () => dayRight() && timeRight(),
    () => props.onValidityChange,
  );
  /** The part that is empty beside a filled one. While a part holds text that is none, that text comes first. */
  const missing = () => {
    const { date, time } = parts();
    if (props.timeOptional || !dayRight() || !timeRight() || !date === !time) return undefined;
    return date ? "time" : "day";
  };
  // Each part is named by its own word, as the field's label names the pair: of the field it takes only the error.
  const part = (words: () => string | undefined): FieldIds => ({
    control: createUniqueId(),
    get invalid() {
      return field?.invalid ?? false;
    },
    required: false,
    group: () => {},
    named: () => {},
    refusal: field?.refusal,
    missing: words,
  });
  const day = part(() => (missing() === "day" ? t().dayMissing : undefined));
  const time = part(() => (missing() === "time" ? t().timeMissing : undefined));
  return (
    <span
      class="k2-dtinput"
      data-k2-part="DateTimeInput"
      role="group"
      aria-labelledby={field?.label}
      aria-label={field?.label ? undefined : props.label}
      aria-describedby={field?.described}
    >
      <FieldContext.Provider value={day}>
        <DateInput
          ref={dayField}
          value={parts().date}
          onInput={(date) => set({ date })}
          onValidityChange={setDayRight}
          timeZone={props.timeZone}
          label={t().day}
        />
      </FieldContext.Provider>
      <FieldContext.Provider value={time}>
        <TimeInput
          ref={timeField}
          value={parts().time}
          onInput={(time) => set({ time })}
          onValidityChange={setTimeRight}
          label={t().time}
          placeholder={props.timeOptional ? t().time : undefined}
        />
      </FieldContext.Provider>
      <Show when={props.name ?? field?.name}>{(name) => <input type="hidden" name={name()} value={joined()} />}</Show>
    </span>
  );
};
