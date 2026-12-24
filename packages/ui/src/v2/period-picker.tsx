import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, createUniqueId, For, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { dateInputPattern, formatDateInput, parseDateInput } from "../inputs/date-input";
import { isPeriodDay, periodKind } from "../inputs/period";
import { useLocale } from "../intl/locale";
import { addMonths, formatDate, formatDateRange, isISODate } from "./behavior/dates";
import { type PopoverParts, usePopover } from "./behavior/overlays";
import { Button } from "./button";
import { useDateMessages } from "./date-messages";
import { type FilterMessages, useFilterMessages } from "./filter-messages";
import { Icon } from "./icon";
import type { PeriodPreset, PeriodValue } from "./list-query";
import { alignTo } from "./menu";
import {
  allowedDays,
  checkPeriodOptions,
  completeUnit,
  countDays,
  type PeriodDays,
  type PeriodOptions,
  periodCalendar,
  presetDays,
} from "./period";
import { type CalendarTarget, PeriodCalendar } from "./period-calendar";
import { periodWords, usePeriodMessages } from "./period-messages";
import { usePhone } from "./phone";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";

type PeriodProps<P extends string> = PeriodOptions & {
  /** The field's name, also shown on the statement. */
  label: string;
  /** Named choices in display order. Omit these for a calendar alone. */
  presets?: readonly PeriodPreset<P>[];
  /** The applied value. Editing the panel leaves it alone until Apply. */
  value?: PeriodValue<NoInfer<P>>;
  onChange: (value: PeriodValue<P>) => void;
  /** Offers to remove an applied period. */
  onRemove?: () => void;
};

export type PeriodPickerProps<P extends string = string> = PeriodProps<P> & {
  disabled?: boolean;
  /** Control opening and closing as with Popover, together with onOpenChange. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export type PeriodPanelProps<P extends string = string> = PeriodPickerProps<P> & {
  /** Render the popover's own trigger button with the content and appearance of your choice. */
  trigger: (Trigger: PopoverParts["Trigger"]) => JSX.Element;
  /** Disable Apply if the receiving query cannot hold the proposed period. */
  possible?: (value: PeriodValue<P>) => boolean;
};

type ContentProps<P extends string> = PeriodProps<P> & {
  phone?: boolean;
  possible?: (value: PeriodValue<P>) => boolean;
  onCancel: () => void;
};

type Bound = "from" | "to";
const bounds = ["from", "to"] as const;
const range = (from?: string, to?: string) => ({ kind: "range" as const, ...(from ? { from } : {}), ...(to ? { to } : {}) });
const nextBound = (days: PeriodDays): Bound => (days.from && !days.to ? "to" : "from");

/** Date keys never cross a local midnight while formatting. Include the year outside the current year. */
const dayText = (days: PeriodDays, locale: string, today: string, words: FilterMessages, long = false) => {
  const { from, to } = days;
  const withYear = long || [from, to].some((day) => day && day.slice(0, 4) !== today.slice(0, 4));
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: long ? "long" : "short", year: withYear ? "numeric" : undefined };
  // The URL also understands year 0000, one year before the calendar's first year.
  const day = (key: string) => (isISODate(key) ? formatDate(key, locale, options) : key);
  if (!from) return to ? `${words.upTo} ${day(to)}` : "";
  if (!to) return `${words.from} ${day(from)}`;
  if (from === to) return day(from);
  if (long || !isISODate(from) || !isISODate(to) || from > to) return words.between({ min: day(from), max: day(to) });
  return formatDateRange(from, to, locale, options);
};

/** The same compact value on a standalone statement and in a list. */
export const formatPeriodLabel = (
  value: PeriodValue | undefined,
  presets: readonly PeriodPreset[],
  locale: string,
  today: string,
  words = useFilterMessages()(),
  max?: string,
): string => {
  if (!value) return "";
  if (value.kind === "preset") return presets.find((p) => p.value === value.preset)?.label ?? value.preset;
  const { from, to } = value;
  if (from && to && from <= to && isISODate(from) && isISODate(to)) {
    const end = completeUnit(from, to, max);
    switch (periodKind({ start: from, end }, 1)) {
      case "day":
        return formatDate(from, locale, { weekday: "long" });
      case "week":
        return periodWords(locale).week;
      case "month":
        return formatDate(from, locale, { month: "long", year: "numeric" });
      case "quarter":
        return periodWords(locale).quarter({ number: Math.ceil(Number(from.slice(5, 7)) / 3), year: from.slice(0, 4) });
      case "year":
        return from.slice(0, 4);
    }
  }
  return dayText(value, locale, today, words);
};

/** The calendar and the two text fields edit a single draft, owned by this opening of the panel. */
export const PeriodPanelContent = <P extends string>(incoming: ContentProps<P>) => {
  const props = safeProps(incoming);
  const t = usePeriodMessages();
  const date = useDateMessages();
  const words = useFilterMessages();
  const locale = useLocale();
  const id = createUniqueId();
  const calendar = createMemo(() => {
    checkPeriodOptions(props);
    return periodCalendar(props);
  });
  const today = () => calendar().today;
  const max = () => calendar().max;
  const options = createMemo(() => (props.presets ?? []).map((preset) => ({ ...preset, days: presetDays(preset, calendar()) })));
  const [draft, setDraft] = createSignal<PeriodValue<P> | undefined>(props.value);
  const selected = createMemo(() => {
    const value = draft();
    return value?.kind === "preset" ? options().find((p) => p.value === value.preset) : undefined;
  });
  const current = createMemo<PeriodDays>(() => {
    const value = draft();
    return value?.kind === "range" ? value : (selected()?.days ?? {});
  });
  const [pick, setPick] = createSignal<Bound>(nextBound(current()));
  const [hover, setHover] = createSignal<string>();
  const [swapped, setSwapped] = createSignal(false);
  const [edits, setEdits] = createSignal<Partial<Record<Bound, string>>>({});
  const initialTarget = (): CalendarTarget => {
    const { from, to } = current();
    if (from && !to) return { day: from, align: "start" };
    if (props.phone && to) return { day: to, align: "end" };
    // When the whole range does not fit, open on its first day, where keyboard focus goes.
    if (draft()?.kind === "range" && from && to && isISODate(from)) {
      if (addMonths(from, 1).slice(0, 7) < to.slice(0, 7)) return { day: from, align: "start" };
      return { day: to, focus: from, align: "end" };
    }
    return { day: to ?? max() ?? today(), align: "end" };
  };
  const [target, setTarget] = createSignal(initialTarget());
  const choose = (value: PeriodValue<P> | undefined) => {
    setDraft(value);
    setEdits({});
    setHover(undefined);
    setSwapped(false);
    setPick(nextBound(current()));
  };
  const reset = (value: PeriodValue<P> | undefined) => {
    choose(value);
    setTarget(initialTarget());
  };
  createEffect(on(() => props.value, reset, { defer: true }));

  // Typed text stays in the field until blur or Enter. Validate it for Apply immediately, including a press
  // on a browser that does not move focus to buttons. A bad field survives a visit to the other field.
  // Keep the four-digit years accepted by list-query. Date.UTC would turn 0099 into 1999, and a
  // localized three-digit year would no longer be valid input on the next edit.
  const numeric = (day: string) => (day >= "1000-01-01" && isISODate(day) ? formatDateInput(day, locale()) : day);
  const proposal = createMemo(() => {
    const days = { ...current() };
    let changed = false;
    for (const bound of bounds) {
      const text = edits()[bound];
      if (text === undefined) continue;
      changed = true;
      const input = text.trim();
      const parsed = isPeriodDay(input)
        ? { kind: "date" as const, date: input }
        : parseDateInput(input, { locale: locale(), today: today() });
      const day = parsed.kind === "date" ? parsed.date.padStart(10, "0") : undefined;
      const latest = max();
      const error =
        parsed.kind === "error" || (day !== undefined && !isPeriodDay(day))
          ? t().invalid({ example: numeric("2026-10-01") })
          : day && latest && day > latest
            ? t().latest({ date: numeric(latest) })
            : undefined;
      if (error) return { days: current(), error: { bound, message: error } };
      days[bound] = day;
    }
    if (!changed) return { days: current(), value: draft() };
    const reversed = !!(days.from && days.to && days.from > days.to);
    const value = reversed ? range(days.to, days.from) : range(days.from, days.to);
    return { days: value, value, reversed };
  });
  const days = () => proposal().days;
  const selectedIndex = createMemo(() => {
    const value = proposal().value;
    if (value?.kind === "range") return options().length;
    return value ? options().findIndex((p) => p.value === value.preset) : -1;
  });
  const activeIndex = () =>
    selectedIndex() < 0
      ? Math.max(
          0,
          options().findIndex((p) => p.value === "this-month"),
        )
      : selectedIndex();
  const disabled = (day: string) => {
    const latest = max();
    const from = days().from;
    return !!(latest && day > latest) || !!(props.maxDays && pick() === "to" && from && day > from && countDays(from, day) > props.maxDays);
  };
  const preview = createMemo(() => {
    const day = hover();
    const { from, to } = days();
    if (!day || disabled(day)) return;
    if (pick() === "to" && from && day >= from) return { from, to: day };
    if (pick() === "from" && !from && to && day <= to) return { from: day, to };
  });
  const valid = createMemo(() => {
    const value = proposal().value;
    if (!value) return false;
    if (value.kind === "preset" && !selected()) return false;
    return allowedDays(value.kind === "preset" ? selected()?.days : value, props, max());
  });
  const ready = createMemo(() => {
    const value = proposal().value;
    return value && valid() && (props.possible?.(value) ?? true) ? value : undefined;
  });
  const apply = () => {
    const value = ready();
    if (value) props.onChange(value);
  };
  const pickDay = (day: string) => {
    const { from, to } = days();
    if (pick() === "from" && !from && to && day <= to) choose(range(day, to));
    else if (pick() === "to" && from && day >= from) choose(range(from, day));
    else choose(range(day));
  };
  let root: HTMLDivElement | undefined;
  const focusInput = (bound: Bound) => root?.querySelector<HTMLInputElement>(`[data-bound="${bound}"] input`)?.focus();
  const commit = (bound: Bound) => {
    if (edits()[bound] === undefined) return true;
    const { value, error, reversed } = proposal();
    if (error) return false;
    choose(value);
    setSwapped(!!reversed);
    const day = days()[reversed ? (bound === "from" ? "to" : "from") : bound];
    if (day) setTarget({ day });
    return true;
  };
  const edit = (bound: Bound, text: string) => {
    setEdits((before) => ({ ...before, [bound]: text }));
    setSwapped(false);
    setHover(undefined);
    const day = days()[bound];
    if (day && !proposal().error && !proposal().reversed && /(?:\d{4}$|^\d{4}-\d{2}-\d{2}$)/.test(text.trim())) setTarget({ day });
  };
  const clear = (bound: Bound) => {
    edit(bound, "");
    commit(bound);
    setPick(bound);
    focusInput(bound);
  };
  const input = (bound: Bound) => {
    const key = `${id}-${bound}`;
    const from = bound === "from";
    const text = () => {
      const day = current()[bound];
      return edits()[bound] ?? (day ? numeric(day) : "");
    };
    const open = () => props.openEnded && !text() && days()[from ? "to" : "from"];
    const placeholder = createMemo(() =>
      dateInputPattern(locale(), { day: t().dayPattern, month: t().monthPattern, year: t().yearPattern }),
    );
    const clearLabel = () => (from ? t().clearFrom : t().clearTo);
    return (
      <div
        class="k2-period-bound"
        data-bound={bound}
        data-active={pick() === bound && !days()[bound] && (!props.openEnded || (!days().from && !days().to)) ? "" : undefined}
        data-open-end={open() ? "" : undefined}
      >
        <label for={key}>{from ? words().from_ : words().to}</label>
        <span class="k2-input" data-invalid={proposal().error?.bound === bound ? "" : undefined}>
          <input
            id={key}
            type="text"
            inputmode="numeric"
            autocomplete="off"
            spellcheck={false}
            aria-describedby={id}
            aria-invalid={proposal().error?.bound === bound}
            value={text()}
            placeholder={open() ? (from ? t().noStart : t().noEnd) : placeholder()}
            onFocus={() => setPick(bound)}
            onInput={(event) => edit(bound, event.currentTarget.value)}
            onBlur={() => commit(bound)}
            on:keydown={(event) => {
              if (event.key !== "Enter" || isComposingKey(event)) return;
              event.preventDefault();
              if (event.ctrlKey || event.metaKey || event.altKey || !commit(bound)) return;
              if (from && !days().to) focusInput("to");
              else apply();
            }}
          />
          <Show when={props.openEnded && !!text()}>
            <button type="button" aria-label={clearLabel()} data-k2-tip={tipText()} onClick={() => clear(bound)}>
              <Icon name="x" />
            </button>
          </Show>
        </span>
      </div>
    );
  };
  const selectOption = (index: number, focusField = false) => {
    const option = options()[index];
    if (option) reset({ kind: "preset", preset: option.value });
    else {
      if (!proposal().error) choose(range(days().from, days().to));
      if (focusField) focusInput("from");
    }
  };
  const optionKeys = (event: KeyboardEvent, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event)) return;
    const end = options().length;
    if (event.key === "Enter") {
      event.preventDefault();
      if (index !== selectedIndex()) selectOption(index);
      if (ready()) apply();
      else if (index === end) focusInput("from");
      return;
    }
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? end
          : event.key === (props.phone ? "ArrowRight" : "ArrowDown")
            ? (index + 1) % (end + 1)
            : event.key === (props.phone ? "ArrowLeft" : "ArrowUp")
              ? (index + end) % (end + 1)
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    selectOption(next);
    root?.querySelectorAll<HTMLElement>('[role="option"]')[next]?.focus();
  };
  const status = createMemo(() => {
    const { error, value } = proposal();
    const { from, to } = days();
    const limit = props.maxDays;
    const length = from && to ? countDays(from, to) : undefined;
    const failure =
      error?.message ??
      (limit && length && length > limit
        ? t().tooLong({ max: limit, count: length })
        : !valid() && (value?.kind === "preset" || (from && to) || (props.openEnded && (from || to)))
          ? t().invalidRange
          : valid() && !ready()
            ? words().addressFull
            : undefined);
    if (failure)
      return (
        <span class="k2-period-error">
          <Icon name="alert-circle" />
          {failure}
        </span>
      );
    const band = preview();
    if (band?.from && band.to)
      return (
        <>
          {pick() === "to" ? t().pickTo : t().pickFrom} <b>{t().days({ count: countDays(band.from, band.to) })}</b>
          {limit && `, ${t().limit({ count: limit })}`}
        </>
      );
    if (length)
      return (
        <>
          <b>{t().days({ count: length })}</b>
          {swapped() && `. ${t().swapped}.`}
        </>
      );
    if (from || to) {
      if (!props.openEnded)
        return (
          <>
            {from ? t().pickTo : t().pickFrom}
            {limit && `: ${t().limit({ count: limit })}`}
          </>
        );
      const text = dayText({ from, to }, locale(), today(), words(), true);
      return (
        <>
          <b>{text.charAt(0).toLocaleUpperCase(locale()) + text.slice(1)}</b>
          {`, ${from ? t().endOpen : t().startOpen}`}
        </>
      );
    }
    return selected()?.label ?? (options().length ? t().select : t().selectDay);
  });
  const remove = () => (
    <Show when={props.value && props.onRemove}>
      {(action) => (
        <Button danger={false /* the period of a filter goes, nothing is lost */} variant="ghost" onClick={() => action()()}>
          {words().remove}
        </Button>
      )}
    </Show>
  );
  const items = createMemo(() => [...options(), undefined]);
  createEffect(() => {
    const index = selectedIndex();
    if (props.phone && index >= 0) {
      const current = root?.querySelectorAll<HTMLElement>('[role="option"]')[index];
      if (current?.parentElement) current.parentElement.scrollLeft = current.offsetLeft - current.parentElement.offsetLeft - 56;
    }
  });

  return (
    <div
      ref={root}
      class="k2-period"
      data-k2-part="PeriodPanel"
      data-phone={props.phone ? "" : undefined}
      data-presets={options().length ? "" : undefined}
    >
      <Show when={props.phone}>
        <div class="k2-period-head">
          <h2>{props.label}</h2>
          {remove()}
        </div>
      </Show>
      <div class="k2-period-body">
        <Show when={options().length > 0}>
          <div class="k2-period-side">
            <div class="k2-period-caption" aria-hidden="true">
              {props.label}
            </div>
            <div role="listbox" aria-label={t().presets} aria-orientation={props.phone ? "horizontal" : "vertical"}>
              <For each={items()}>
                {(option, index) => {
                  const description = (long: boolean) => option?.days && dayText(option.days, locale(), today(), words(), long);
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-selected={selectedIndex() === index()}
                      aria-description={description(true)}
                      data-preset={option?.value}
                      data-custom={option ? undefined : ""}
                      tabIndex={activeIndex() === index() ? 0 : -1}
                      onKeyDown={(event) => optionKeys(event, index())}
                      onClick={(event) => {
                        selectOption(index(), true);
                        if (option) event.currentTarget.focus({ preventScroll: true });
                      }}
                      onDblClick={() => {
                        if (option && selectedIndex() === index()) apply();
                      }}
                    >
                      <span>{option?.label ?? words().customRange}</span>
                      <Show when={option?.days}>
                        <span aria-hidden="true">{description(false)}</span>
                      </Show>
                    </button>
                  );
                }}
              </For>
            </div>
          </div>
        </Show>
        <div class="k2-period-main">
          <div class="k2-period-bounds" role="group" aria-label={words().customRange}>
            {input("from")}
            <Icon name="arrow-right" />
            {input("to")}
          </div>
          <PeriodCalendar
            days={days()}
            today={today()}
            max={max()}
            phone={props.phone}
            openEnded={props.openEnded}
            target={target()}
            disabled={disabled}
            onPick={pickDay}
            onHover={setHover}
            preview={preview()}
          />
        </div>
      </div>
      <div class="k2-period-foot">
        <Show when={!props.phone}>
          <div class="k2-period-remove">{remove()}</div>
        </Show>
        <div class="k2-period-confirm">
          <p role="status" aria-atomic="true" id={id}>
            {status()}
          </p>
          <div>
            <Button onClick={props.onCancel}>{words().cancel}</Button>
            <Button variant="primary" disabled={!ready()} onClick={apply}>
              {date().apply}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

/** A controlled period behind an author's button, with the same focus, placement and sheet as Popover. */
export const PeriodPanel = <P extends string = string>(incoming: PeriodPanelProps<P>) => {
  const props = safeProps(incoming);
  checkPeriodOptions(props);
  const t = usePeriodMessages();
  const phone = usePhone();
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  const [own, setOwn] = createSignal(false);
  const [align, setAlign] = createSignal<"start" | "end">("start");
  let trigger: HTMLElement | undefined;
  let panel: HTMLElement | undefined;
  let lastFocus: HTMLElement | undefined;
  const changeOpen = (next: boolean) => {
    if (next) setAlign(alignTo(trigger));
    setOwn(next);
    props.onOpenChange?.(next);
  };
  // Core chooses the presentation when opening. On a turn across the phone boundary, let it reopen
  // the same panel in its new presentation without resetting the draft or closing it for the caller.
  const opened = createMemo(() => mounted() && !props.disabled && (props.open ?? own()));
  const [presentedPhone, setPresentedPhone] = createSignal(phone());
  createEffect(() => setPresentedPhone(phone()));
  const popover = usePopover(() => ({
    open: opened() && phone() === presentedPhone(),
    onOpenChange: changeOpen,
    presentation: phone() ? "sheet" : "popover",
    modal: true,
  }));
  const Trigger: PopoverParts["Trigger"] = (button) => (
    <popover.Trigger
      {...button}
      class={button.class ?? "k2-btn"}
      data-k2-part={button["data-k2-part"] ?? (button.class === undefined ? "Button" : undefined)}
      ref={(element) => {
        trigger = element;
        button.ref?.(element);
      }}
      disabled={!mounted() || props.disabled || button.disabled}
    />
  );
  const initialFocus = () =>
    lastFocus && panel?.contains(lastFocus)
      ? lastFocus
      : panel?.querySelector<HTMLElement>(
          props.value?.kind === "range" || !props.presets?.length ? '[data-day][tabindex="0"]' : '[role="option"][tabindex="0"]',
        );
  const content = createMemo(() => {
    if (!opened()) return;
    onCleanup(() => {
      panel = undefined;
      lastFocus = undefined;
    });
    return (
      <PeriodPanelContent
        {...props}
        phone={phone()}
        onChange={(value) => {
          changeOpen(false);
          props.onChange(value);
        }}
        onCancel={() => changeOpen(false)}
        onRemove={
          props.onRemove
            ? () => {
                changeOpen(false);
                props.onRemove?.();
              }
            : undefined
        }
      />
    );
  });
  return (
    <>
      {props.trigger(Trigger)}
      <popover.Popup
        ref={(element) => {
          panel = element;
        }}
        onFocusIn={(event: FocusEvent) => {
          if (event.target instanceof HTMLElement) lastFocus = event.target;
        }}
        class="k2-pop k2-period-pop"
        data-k2-part="Popover"
        side="bottom"
        align={align()}
        sideOffset={6}
        collisionPadding={8}
        initialFocus={initialFocus}
      >
        <popover.Title class="k2-pop-title k2-hidden-text">{t().choose({ label: props.label })}</popover.Title>
        {content()}
      </popover.Popup>
    </>
  );
};

/** A filter statement with an optional remove button and the shared period panel. */
export const PeriodPicker = <P extends string = string>(incoming: PeriodPickerProps<P>) => {
  const props = safeProps(incoming);
  const words = useFilterMessages();
  const locale = useLocale();
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  const calendar = createMemo(() => periodCalendar(props));
  const label = createMemo(() => formatPeriodLabel(props.value, props.presets ?? [], locale(), calendar().today, words(), calendar().max));
  const title = createMemo(() => {
    const value = props.value;
    const preset = value?.kind === "preset" ? props.presets?.find((p) => p.value === value.preset) : undefined;
    const days = value?.kind === "range" ? value : preset && presetDays(preset, calendar());
    return days ? dayText(days, locale(), calendar().today, words(), true) : label();
  });
  const removable = () => !!props.onRemove && !!props.value;
  const removeLabel = () => words().removeFilter({ field: props.label });
  return (
    <PeriodPanel
      {...props}
      trigger={(Trigger) => (
        <span
          class="k2-stmt"
          data-k2-part="PeriodPicker"
          data-removable={removable() ? "" : undefined}
          data-disabled={props.disabled ? "" : undefined}
        >
          <Trigger
            class="k2-stmt-b"
            title={title()}
            aria-description={title() && title() !== label() ? title() : undefined}
            aria-label={words().edit({ sentence: `${props.label} ${label()}`.trim() })}
          >
            {props.label}
            <Show when={label()}>
              {" "}
              <b>{label()}</b>
            </Show>
          </Trigger>
          <Show when={removable()}>
            <button
              type="button"
              class="k2-stmt-x"
              disabled={props.disabled || !mounted()}
              aria-label={removeLabel()}
              data-k2-tip={tipText()}
              onClick={() => props.onRemove?.()}
            >
              <Icon name="x" />
            </button>
          </Show>
        </span>
      )}
    />
  );
};
