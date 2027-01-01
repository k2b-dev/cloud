import { dates } from "@k2b/stdlib";
import { DateInput, DateTimeInput, Field, type TypedFieldHandle } from "@k2b/ui/v2";
import { batch, createEffect, createSignal, onMount, Show } from "solid-js";
import { formTimeStyle } from "./form-dates";
import { formWords } from "./form-messages";
import type { ViewFormField } from "./schema";

/** The minute a moment shows in a zone, `YYYY-MM-DDTHH:mm`. */
const wallOf = (moment: string, timeZone: string) => dates.instantToZonedInput(moment, timeZone);
/** The moment of a minute in a zone. As everywhere in Cloud, a minute that comes twice is its first one, and one that the clocks skip moves on. */
const momentOf = (wall: string, timeZone: string, disambiguation: "compatible" | "later" = "compatible") =>
  dates.zonedDateTimeToInstant(wall, timeZone, { disambiguation });

/**
 * A day, or a day with a time, of a view's form: the shared date fields. It loads only with a form that has such a field
 * (`form-lazy.tsx`). A day stays a day; a time is typed and shown in the reader's zone and kept as its moment.
 */
export function FormDateField(props: {
  field: Extract<ViewFormField, { kind: "date" | "datetime" }>;
  /** The day or the moment; "" while there is none. */
  value: string;
  onValueChange: (value: string) => void;
  error?: string;
  locale: string;
  timeZone: string;
  disabled: boolean;
  /** While the form sends or asks for approval: nothing changes, and the focus stays where it is. */
  readOnly: boolean;
  /** Hands over what puts the value back in place of text the field did not take. */
  ref: (field: { reset: () => void }) => void;
  /** Texts that were not what the value says when the place took the form off the page. */
  typed?: readonly string[];
  /** The texts of the inputs after each change; `kept` while they say something else than the value, a time the clocks skip. */
  onTyped?: (texts: readonly string[], kept: boolean) => void;
}) {
  let root: HTMLFieldSetElement | undefined;
  let control: TypedFieldHandle | undefined;
  /** The last minute a person entered that the clocks skip. */
  const [entered, setEntered] = createSignal<string>();
  /** That minute while its replacement is the value: the field keeps what was typed, so another day or an arrow key goes on from there. */
  const skipped = () => {
    const wall = entered();
    return wall && momentOf(wall, props.timeZone) === props.value ? wall : undefined;
  };
  const inputs = () => [
    ...(root?.querySelectorAll<HTMLInputElement>("[data-k2-part='DateInput'] > input, [data-k2-part='TimeInput'] > input") ?? []),
  ];
  // after the field has taken the change
  const typed = () =>
    queueMicrotask(
      () =>
        root?.isConnected &&
        props.onTyped?.(
          inputs().map((input) => input.value),
          skipped() !== undefined,
        ),
    );

  props.ref({
    reset: () => {
      setEntered(undefined);
      control?.reset();
    },
  });
  onMount(() =>
    inputs().forEach((input, index) => {
      const text = props.typed?.[index];
      if (text === undefined || text === input.value) return;
      input.value = text;
      for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }));
    }),
  );

  createEffect(() => {
    const readOnly = props.readOnly;
    for (const input of inputs()) input.readOnly = readOnly;
  });
  // The shared fields know only "disabled", which would take the focus; so the calendar and the arrow keys wait here.
  const hold = {
    capture: true,
    handleEvent: (event: Event) => {
      if (!props.readOnly || (event instanceof KeyboardEvent && !["ArrowUp", "ArrowDown", "Enter", " "].includes(event.key))) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };

  /**
   * The words of a corrected value keep their room until the form is sent again: the press that left the field may be on
   * its button. The room is taken before the words go: WebKit scrolls a chat that is at its end as soon as it measures
   * the shorter page, and does not scroll back.
   */
  const take = (value: string, wall?: string) => {
    if (root) root.style.minHeight = `${root.getBoundingClientRect().height}px`;
    batch(() => {
      setEntered(wall);
      props.onValueChange(value);
    });
    const content = root?.lastElementChild?.getBoundingClientRect().bottom ?? 0;
    if (root && content > root.getBoundingClientRect().bottom - 0.5) root.style.minHeight = "";
  };
  createEffect(() => {
    if ((props.error || props.readOnly) && root) root.style.minHeight = "";
  });

  const setMinute = (wall: string) => {
    if (!wall) return take("");
    // The same minute stays the exact moment it was, also the second one of an hour that comes twice.
    for (const known of [props.value, props.field.value]) if (known && wallOf(known, props.timeZone) === wall) return take(known);
    const moment = momentOf(wall, props.timeZone);
    take(moment, wallOf(moment, props.timeZone) === wall ? undefined : wall);
  };
  const time = (wall: string) =>
    new Intl.DateTimeFormat(props.locale, { ...formTimeStyle(props.locale), timeZone: "UTC" }).format(new Date(`${wall}:00Z`));
  /** What the change of the clocks did to the time, so the person sees which one is sent. */
  const clocks = (): string | undefined => {
    if (props.field.kind !== "datetime" || !props.value) return undefined;
    const wall = wallOf(props.value, props.timeZone);
    const from = skipped();
    if (from) return formWords(props.locale).formTimeSkipped({ time: time(from), used: time(wall) });
    const later = momentOf(wall, props.timeZone, "later");
    if (later === momentOf(wall, props.timeZone)) return undefined;
    const words = { time: time(wall) };
    return Date.parse(props.value) < Date.parse(later)
      ? formWords(props.locale).formTimeFirst(words)
      : formWords(props.locale).formTimeSecond(words);
  };

  return (
    <fieldset
      ref={root}
      role="none"
      class="k2-ui cloud-blocks__v2 cloud-blocks__form-date"
      disabled={props.disabled}
      on:click={hold}
      on:keydown={hold}
      onInput={typed}
      on:change={typed}
    >
      <Field label={props.field.label} hint={props.field.hint} error={props.error} required={props.field.required}>
        <Show
          when={props.field.kind === "datetime"}
          fallback={
            // refused-dates: allow FormBlock draws this field in its typed.Fields and asks typed.check() before it sends
            <DateInput
              ref={(handle) => {
                control = handle;
              }}
              value={props.value}
              timeZone={props.timeZone}
              onInput={(day) => {
                take(day);
                typed();
              }}
            />
          }
        >
          {/* refused-dates: allow FormBlock draws this field in its typed.Fields and asks typed.check() before it sends */}
          <DateTimeInput
            ref={(handle) => {
              control = handle;
            }}
            value={skipped() ?? (props.value ? wallOf(props.value, props.timeZone) : "")}
            timeZone={props.timeZone}
            onInput={(wall) => {
              setMinute(wall);
              typed();
            }}
          />
        </Show>
      </Field>
      {/* Always there, so a screen reader hears what the clocks did as soon as it is said. */}
      <p class="cloud-blocks__form-clocks" role="status">
        {clocks()}
      </p>
    </fieldset>
  );
}
