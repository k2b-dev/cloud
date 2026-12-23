import { isComposingKey } from "@k2b/stdlib/browser";
import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  createUniqueId,
  For,
  mergeProps,
  onCleanup,
  onMount,
  Show,
  splitProps,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { announce } from "./announce";
import type { PartProps, Props, SlotComponent } from "./behavior/adapter";
import { Button } from "./button";
import { useControlMessages } from "./control-messages";
import type { FieldIds, SelectOption, SelectSearchProps } from "./controls";
import type { LookupItem } from "./list-query";
import { useLookupNames } from "./lookup-search";
import { custom, Icon } from "./marks";
import { formInputStyle, hasFace, OptionFace, optionOf, SelectEntries, whenIdle } from "./select-values";

// A searching `Select`: its choice, its form entries and its field. The field is drawn here, on the server and in the
// first picture, and by the same `SearchField` again once the behaviour (`select-search-live.tsx`) has loaded, so
// nothing moves when the page wakes.

/** A loaded match as an option; what cannot be chosen says why in place of its supporting words. */
export const choiceOf = (item: LookupItem): SelectOption => ({
  value: item.value,
  label: item.label,
  face: item.face,
  meta: item.unavailable ?? item.meta,
  disabled: item.unavailable !== undefined,
});

/** What the field and its behaviour share: the choice, the names of its values, and the text input that stands now. */
export type SearchModel = {
  select: SelectSearchProps;
  field?: FieldIds;
  /** The chosen values, in the order they were chosen. */
  values: () => readonly string[];
  choose: (next: readonly string[]) => void;
  remove: (value: string) => void;
  clear: () => void;
  entry: (value: string) => SelectOption;
  /** The name of this value is still on its way. */
  waiting: (value: string) => boolean;
  /** The words of the one chosen value; empty with none, and with several. */
  label: () => string;
  remember: (items: readonly LookupItem[]) => void;
  input: () => HTMLInputElement | undefined;
  hold: (input: HTMLInputElement) => void;
  /** What else a form's reset ends: the text a person was typing. */
  onReset: (run: () => void) => void;
};

/** What a person did in the field before its behaviour was there, which it goes on with. */
export type SearchCarry = { focused: boolean; open: boolean; text?: string; from?: number; to?: number };

type FieldParts = { Chips: SlotComponent; Chip: SlotComponent; Input: SlotComponent; Trigger: SlotComponent };

/** The field: chips before the text with `multiple`, the chosen value as the text itself otherwise. */
export const SearchField = (props: {
  model: SearchModel;
  parts: FieldParts;
  /** The text a person is typing, if any; it takes the place of the chosen value. */
  typed: string | undefined;
  /** More of the text input: its handlers, and its value where no behaviour holds it. */
  input?: PartProps;
  /** The text input also reads this line, such as why the list is short. */
  described?: string;
  failed?: boolean;
  busy?: boolean;
  /** Someone pressed the field, not one of its buttons. */
  onPress: () => void;
  ref?: (box: HTMLElement) => void;
}) => {
  const { model, parts } = props;
  const { select, field, values } = model;
  const t = useControlMessages();
  const chosenId = createUniqueId();
  const failure = createUniqueId();
  const one = () => (select.multiple ? undefined : values()[0]);
  const waits = () => {
    const value = one();
    return value !== undefined && props.typed === undefined && model.waiting(value);
  };
  const face = createMemo(() => {
    const value = one();
    const option = value === undefined || props.typed !== undefined || waits() ? undefined : model.entry(value);
    return option && hasFace(option) ? option : undefined;
  });
  const clearable = () => one() !== undefined && !field?.required && !select.disabled;
  const wire = (box: HTMLElement) => {
    // a press anywhere in the field belongs to its text; a press on a button of it does its own
    const press = (event: MouseEvent) => {
      if (select.disabled || (event.target instanceof Element && event.target.closest("button"))) return;
      model.input()?.focus();
      props.onPress();
    };
    const keep = (event: MouseEvent) => {
      if (event.target !== model.input()) event.preventDefault();
    };
    box.addEventListener("click", press);
    box.addEventListener("mousedown", keep);
    onCleanup(() => {
      box.removeEventListener("click", press);
      box.removeEventListener("mousedown", keep);
    });
    props.ref?.(box);
  };
  const Text = () => (
    <parts.Input
      {...props.input}
      id={select.id}
      ref={(element: HTMLElement) => {
        if (element instanceof HTMLInputElement) model.hold(element);
      }}
      // beside chips the words would only stand in the way; a chosen name covers them
      placeholder={(select.multiple ? values().length : waits()) ? undefined : select.placeholder}
      aria-labelledby={field?.label}
      aria-label={field?.label ? undefined : select.label}
      aria-describedby={
        [field?.described, select.multiple && values().length ? chosenId : undefined, props.described, props.failed ? failure : undefined]
          .filter(Boolean)
          .join(" ") || undefined
      }
      aria-invalid={field?.invalid ? "true" : undefined}
      aria-required={field?.required ? "true" : undefined}
      aria-busy={props.busy ? "true" : undefined}
      disabled={select.disabled}
      autocomplete="off"
      spellcheck={false}
      style={custom({ "--k2-typed": props.typed ? `${props.typed.length}` : undefined })}
    />
  );
  const End = () => (
    <span class="k2-input-end">
      <Show
        when={clearable()}
        fallback={
          <parts.Trigger class="k2-select-open" aria-hidden="true" tabindex="-1" disabled={select.disabled}>
            <Icon name={props.failed ? "alert-circle" : "chevron-down"} />
          </parts.Trigger>
        }
      >
        <Button variant="ghost" icon="x" label={t().clearText} onClick={model.clear} />
      </Show>
      <Show when={props.failed}>
        <span class="k2-hidden-text" id={failure}>
          {t().listFailed}
        </span>
      </Show>
    </span>
  );
  return (
    <Show
      when={select.multiple}
      fallback={
        <span
          ref={wire}
          class="k2-input"
          data-k2-part="Select"
          data-search-select=""
          data-combobox=""
          data-face={face() ? "" : undefined}
          data-variant={select.variant}
          data-invalid={field?.invalid ? "" : undefined}
          data-disabled={select.disabled ? "" : undefined}
        >
          <Show when={face()}>
            {(option) => (
              <span class="k2-select-face">
                <OptionFace option={option()} />
              </span>
            )}
          </Show>
          <Show when={waits()}>
            <span class="k2-select-face" aria-hidden="true">
              <span class="k2-skel" />
            </span>
          </Show>
          <Text />
          <End />
        </span>
      }
    >
      <parts.Chips
        ref={wire}
        class="k2-input"
        data-k2-part="Select"
        data-search-select=""
        data-tags=""
        data-variant={select.variant}
        data-filled={values().length ? "" : undefined}
        data-invalid={field?.invalid ? "" : undefined}
        data-disabled={select.disabled ? "" : undefined}
        aria-labelledby={field?.label}
        aria-label={field?.label ? undefined : select.label}
      >
        <For each={values()}>
          {(value) => {
            const option = createMemo(() => model.entry(value));
            return (
              <parts.Chip class="k2-chip" data-face={option().face ? "" : undefined} value={value} aria-label={option().label}>
                <Show when={!model.waiting(value)} fallback={<span class="k2-skel" aria-hidden="true" />}>
                  <OptionFace option={option()} />
                  <span class="k2-chip-text" title={option().label}>
                    {option().label}
                  </span>
                </Show>
                <button
                  type="button"
                  class="k2-chip-x"
                  tabindex="-1"
                  aria-label={t().removeChoice({ label: option().label })}
                  disabled={select.disabled}
                  onClick={() => model.remove(value)}
                >
                  <Icon name="x" />
                </button>
              </parts.Chip>
            );
          }}
        </For>
        <Text />
        <End />
        <Show when={values().length}>
          <span class="k2-hidden-text" id={chosenId}>
            {t().chosenCount({ count: values().length })}
          </span>
        </Show>
      </parts.Chips>
    </Show>
  );
};

const element =
  (tag: string, fixed: Props, own: string[] = []): SlotComponent =>
  (props) => {
    const [, rest] = splitProps(props, own);
    return <Dynamic component={tag} {...mergeProps(fixed, rest)} />;
  };

/** The field's parts before the behaviour is there, with the roles it gives them. */
const still: FieldParts = {
  Chips: element("div", { role: "toolbar", "aria-orientation": "horizontal" }),
  // a chip's `value` is its key for the behaviour, not an attribute
  Chip: element("div", { role: "group", tabindex: "-1" }, ["value"]),
  Input: element("input", {
    type: "text",
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": "false",
    autocapitalize: "none",
  }),
  // no button yet: a press on it is a press on the field
  Trigger: element("span", {}, ["tabindex", "disabled"]),
};

/** The behaviour of every searching Select, loaded once: when the page is idle, or when someone reaches for one first. */
let searchLive: Promise<typeof import("./select-search-live")> | undefined;
const loadSearchLive = () =>
  (searchLive ??= import("./select-search-live").catch((error: unknown) => {
    // the next press asks again
    searchLive = undefined;
    throw error;
  }));

/** A `Select` with `search` or `load` (see `Select` in controls.tsx). */
export const SelectSearch = (props: { select: SelectSearchProps; field?: FieldIds }) => {
  const { select, field } = props;
  const t = useControlMessages();
  const given = (): readonly string[] => (select.multiple ? (select.value ?? []) : select.value ? [select.value] : []);
  // without `onChange` the field keeps the choice itself, and a form's reset puts back the one it began with
  const began = [...given()];
  const [kept, setKept] = createSignal<readonly string[]>(began);
  const values = () => (select.onChange ? given() : kept());
  const options = createMemo(() => new Map((select.options ?? []).map((option) => [optionOf(option).value, optionOf(option)])));
  const { names, waiting, remember } = useLookupNames({
    values: () => (select.load ? values() : []),
    known: () => (select.load ? select.known : undefined),
    resolve: () => (select.load ? select.resolve : undefined),
  });
  const entry = (value: string): SelectOption => {
    const named = names().get(value);
    return options().get(value) ?? (named ? choiceOf(named) : { value, label: value });
  };
  const label = () => {
    const value = select.multiple ? undefined : values()[0];
    return value === undefined || waiting(value) ? "" : entry(value).label;
  };

  let input: HTMLInputElement | undefined;
  let form: HTMLInputElement | undefined;
  let atReset = () => {};
  field?.named(() => input?.focus());
  const choose = (next: readonly string[]) => {
    setKept(next);
    if (select.multiple) select.onChange?.([...next]);
    else select.onChange?.(next[0] ?? "");
    // a form hears of the choice as it does of any other control's
    queueMicrotask(() => {
      for (const type of ["input", "change"]) form?.dispatchEvent(new Event(type, { bubbles: true }));
    });
  };
  const model: SearchModel = {
    select,
    field,
    values,
    choose,
    remove: (value) => {
      if (select.disabled) return;
      const { label } = entry(value);
      choose(values().filter((each) => each !== value));
      announce(t().valueRemoved({ label }));
    },
    clear: () => {
      choose([]);
      input?.focus();
    },
    entry,
    waiting,
    label,
    remember,
    input: () => input,
    hold: (element) => {
      input = element;
    },
    onReset: (run) => {
      atReset = run;
    },
  };

  // Before the behaviour is there the field already takes text, a press and the keys, and hands them on.
  const [Live, setLive] = createSignal<typeof import("./select-search-live").SelectSearchLive>();
  const [typed, setTyped] = createSignal<string>();
  const [wanted, setWanted] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let carry: SearchCarry = { focused: false, open: false };
  let gone = false;
  let composing = false;
  let afterwards: (() => void) | undefined;
  onCleanup(() => {
    gone = true;
  });
  const drop = () => {
    if (Live()) return;
    setWanted(false);
    setTyped(undefined);
    if (input) input.value = label();
  };
  model.onReset(drop);
  const takeOver = (module: typeof import("./select-search-live")) => {
    if (gone || Live()) return;
    // an input method keeps the input it composes in
    if (composing) {
      afterwards = () => takeOver(module);
      return;
    }
    const focused = wanted() || (input !== undefined && document.activeElement === input);
    carry = {
      focused,
      open: wanted(),
      text: typed(),
      from: input?.selectionStart ?? undefined,
      to: input?.selectionEnd ?? undefined,
    };
    setLive(() => module.SelectSearchLive);
  };
  const reach = () => {
    if (select.disabled || Live()) return;
    setFailed(false);
    setWanted(true);
    loadSearchLive().then(takeOver, () => {
      if (gone) return;
      if (wanted()) setFailed(true);
      setWanted(false);
    });
  };
  onMount(() => {
    // what a person typed before the page woke stands in the input already
    if (input && document.activeElement === input && input.value !== label()) {
      setTyped(input.value);
      reach();
    }
    whenIdle(() => void loadSearchLive().then(takeOver, () => undefined));
    const reset = (event: Event) => {
      if (event.defaultPrevented || !(event.target instanceof HTMLFormElement) || form?.form !== event.target) return;
      setKept(began);
      atReset();
    };
    document.addEventListener("reset", reset);
    onCleanup(() => document.removeEventListener("reset", reset));
  });
  const keys = (box: HTMLElement) => {
    const press = (event: KeyboardEvent) => {
      if (event.target !== input || isComposingKey(event)) return;
      const last = values().at(-1);
      if (event.key === "Escape" && wanted()) {
        event.stopPropagation();
        drop();
      } else if (event.key === "Enter" && wanted()) event.preventDefault();
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        reach();
      } else if (event.key === "Backspace" && select.multiple && last !== undefined && !input.value) {
        event.preventDefault();
        model.remove(last);
      }
    };
    const leave = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node && box.contains(event.relatedTarget))) drop();
    };
    const start = () => {
      composing = true;
    };
    const stop = () => {
      composing = false;
      // the text of the composition reaches the input after this event
      const run = afterwards;
      afterwards = undefined;
      if (run) setTimeout(run);
    };
    box.addEventListener("keydown", press);
    box.addEventListener("focusout", leave);
    box.addEventListener("compositionstart", start);
    box.addEventListener("compositionend", stop);
    onCleanup(() => {
      box.removeEventListener("keydown", press);
      box.removeEventListener("focusout", leave);
      box.removeEventListener("compositionstart", start);
      box.removeEventListener("compositionend", stop);
    });
  };

  const name = () => select.name ?? field?.name;
  const held = () => values().join(",");
  // A form's reset puts an input back to its default, which is what stands now: the choice itself is put back above.
  createRenderEffect(() => {
    const value = held();
    if (form) form.defaultValue = value;
  });
  createEffect(() => {
    Live();
    const value = label();
    if (input) input.defaultValue = value;
  });
  return (
    <>
      <Show
        when={Live()}
        fallback={
          <SearchField
            model={model}
            parts={still}
            typed={typed()}
            failed={failed()}
            busy={wanted()}
            onPress={reach}
            ref={keys}
            input={{
              get value() {
                return typed() ?? label();
              },
              onInput: (event: InputEvent) => {
                if (event.currentTarget instanceof HTMLInputElement) setTyped(event.currentTarget.value);
                reach();
              },
            }}
          />
        }
      >
        {(Behaviour) => <Dynamic component={Behaviour()} model={model} carry={carry} />}
      </Show>
      <Show when={select.multiple}>
        <SelectEntries name={name()} values={values()} disabled={select.disabled} />
      </Show>
      {/* sent under the name (several values are sent by their entries), checked when the field is required, and what a
          form focuses when it finds it empty */}
      <input
        data-slot="select-form-input"
        ref={(element) => {
          form = element;
          element.defaultValue = held();
        }}
        name={select.multiple ? undefined : name()}
        value={held()}
        required={field?.required}
        disabled={select.disabled}
        aria-hidden="true"
        tabIndex={-1}
        onFocus={() => input?.focus()}
        style={formInputStyle}
      />
    </>
  );
};
