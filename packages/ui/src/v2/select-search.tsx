import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createRenderEffect, createSignal, mergeProps, onCleanup, onMount, Show, splitProps } from "solid-js";
import { Dynamic } from "solid-js/web";
import { announce } from "./announce";
import type { Props, SlotComponent } from "./behavior/adapter";
import { useControlMessages } from "./control-messages";
import type { FieldIds, SelectOption, SelectSearchProps } from "./controls";
import { useLookupNames } from "./lookup-search";
import { type FieldParts, isSearched, type SearchCarry, SearchField, type SearchModel } from "./select-search-field";
import { choiceOf, formInputStyle, optionOf, SelectEntries, whenIdle } from "./select-values";

// A searching `Select`: its choice, its form entries and its field (`select-search-field.tsx`), which takes text, a press
// and the keys before the behaviour (`select-search-live.tsx`) has loaded.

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
export const loadSearchLive = () =>
  (searchLive ??= import("./select-search-live").catch((error: unknown) => {
    // the next press asks again
    searchLive = undefined;
    throw error;
  }));

/** A `Select` with `search` or `load` (see `Select` in controls.tsx). */
export const SelectSearch = (props: {
  select: SelectSearchProps;
  field?: FieldIds;
  picker?: typeof import("./select-search-live").SelectSearchLive;
}) => {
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
    named: (value) => options().has(value) || names().has(value),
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

  if (props.picker) return <props.picker model={model} carry={{ focused: true, open: true }} picker />;

  // Before the behaviour is there the field already takes text, a press and the keys, and hands them on.
  const [Live, setLive] = createSignal<typeof import("./select-search-live").SelectSearchLive>();
  const [typed, setTyped] = createSignal<string>();
  const [wanted, setWanted] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let carry: SearchCarry = { focused: false, open: false };
  let gone = false;
  let composing = false;
  /** A press on the field that is still going on; aborting it stops waiting for its end. */
  let pressed: AbortController | undefined;
  let afterwards: (() => void) | undefined;
  /** The takeover that waited, after the event that ends what it waited for and what still follows it. */
  const resume = () => {
    const run = afterwards;
    afterwards = undefined;
    if (run) setTimeout(run);
  };
  // The field stays until the press's `click` is over: a dialog takes a pressed element that left the page for a press
  // beside itself. A mouse's `click` comes with `pointerup`, a finger's later, so the timer after it outlasts both. A
  // press that sends none ends with that timer (a finger that rested or moved a little), or at once with `pointercancel`
  // (a scroll, a drag), a menu or another window.
  const hold = (event: PointerEvent) => {
    pressed?.abort();
    const press = new AbortController();
    pressed = press;
    const end = () => {
      if (pressed !== press) return;
      press.abort();
      pressed = undefined;
      resume();
    };
    const lifted = (last: Event) => setTimeout(end, last.type === "pointerup" && event.pointerType !== "mouse" ? 500 : 0);
    // the window's own `blur` alone: not captured
    for (const type of ["pointerup", "click", "pointercancel", "contextmenu", "blur"])
      window.addEventListener(type, lifted, { capture: type !== "blur", signal: press.signal });
  };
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
    // an input method keeps the input it composes in, and a press keeps the field its `click` is for
    if (composing || pressed) {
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
    // a field that searches asks for nothing and opens nothing before the first letter
    if (select.disabled || Live() || (isSearched(select) && !typed())) return;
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
    } else if (select.openOnFocus && input && document.activeElement === input) reach();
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
    const enter = (event: FocusEvent) => {
      if (select.openOnFocus && event.target === input && !Live()) reach();
    };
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
      } else if (event.key === "Backspace" && select.multiple && !select.oneLine && last !== undefined && !input.value) {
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
      resume();
    };
    // on the window, so the press is known before anything else hears of it; only the main button's ends in a `click`
    const down = (event: PointerEvent) => {
      if (event.button === 0 && event.target instanceof Node && box.contains(event.target)) hold(event);
    };
    const wired = new AbortController();
    const { signal } = wired;
    box.addEventListener("focusin", enter, { signal });
    box.addEventListener("keydown", press, { signal });
    box.addEventListener("focusout", leave, { signal });
    box.addEventListener("compositionstart", start, { signal });
    box.addEventListener("compositionend", stop, { signal });
    window.addEventListener("pointerdown", down, { capture: true, signal });
    onCleanup(() => {
      wired.abort();
      pressed?.abort();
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
