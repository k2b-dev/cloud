import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createRenderEffect, createSignal, type JSX, on, onCleanup, onMount } from "solid-js";
import type { ColorEdit } from "./color-edit";

/**
 * One value of a colour to type, such as its code. Enter or leaving the field takes the text. Text it refuses stays, with
 * its reason, until somebody changes it, or until the colour changes elsewhere while nobody is in the field. Escape takes an
 * edit back and goes no further, so a panel or a dialog around the field stays open.
 */
export const ColorField = (props: {
  /** Hears when somebody begins to type, and when the field is done. */
  edit: Pick<ColorEdit, "open" | "shut">;
  /** What the field shows while nobody types. */
  value: string;
  /** Takes the text, or says why it cannot. */
  take: (text: string) => string | undefined;
  /** Hears the reason while refused text stands in the field. */
  onRefused: (reason: string | undefined) => void;
  /** No place on the page says the reason: the browser does, at the focused field, as for a typed date. */
  native?: boolean;
  /** The arrows up and down change the value at once by 1, with Shift by 10. */
  step?: (by: number) => void;
  label: string;
  /** What stands before and after the text in the same frame. */
  start?: JSX.Element;
  end?: JSX.Element;
  id?: string;
  class?: string;
  described?: string;
  placeholder?: string;
  disabled?: boolean;
}) => {
  const [draft, setDraft] = createSignal<string>();
  const [refused, setRefused] = createSignal<string>();
  let input: HTMLInputElement | undefined;
  const refuse = (reason: string | undefined) => {
    if (reason === refused()) return;
    setRefused(reason);
    // a form is not sent while the field shows a colour it does not have
    input?.setCustomValidity(reason ?? "");
    props.onRefused(reason);
  };
  const drop = () => {
    setDraft(undefined);
    refuse(undefined);
  };
  // a colour from elsewhere leaves alone what somebody is typing
  createRenderEffect(
    on(
      () => props.value,
      () => input !== document.activeElement && drop(),
      { defer: true },
    ),
  );
  // a lock ends what somebody typed: the field shows the colour again
  createEffect(
    on(
      () => props.disabled,
      (disabled) => disabled && drop(),
    ),
  );
  onCleanup(() => {
    if (refused()) props.onRefused(undefined);
    props.edit.shut();
  });
  // a form's reset takes the edit back, and the browser then sets the field to its first value
  createEffect(() => {
    if (input) input.defaultValue = props.value;
  });
  onMount(() => {
    const onReset = (event: Event) => {
      if (event.defaultPrevented || event.target !== input?.form) return;
      drop();
      props.edit.shut();
    };
    document.addEventListener("reset", onReset);
    onCleanup(() => document.removeEventListener("reset", onReset));
  });
  /** Whether the text became the colour. */
  const take = () => {
    const text = draft()?.trim();
    // a disabled <fieldset> around the field disables it too
    if (text === undefined || props.disabled || input?.matches(":disabled")) return false;
    const reason = text ? props.take(text) : undefined;
    if (reason) {
      refuse(reason);
      if (props.native && input === document.activeElement) input?.reportValidity();
    } else drop();
    return !!text && !reason;
  };
  /** Enter took nothing: the browser's `change` after it would make a form around the field save the same colour again. */
  let unheard = false;
  return (
    <span class={`k2-input ${props.class ?? ""}`} data-disabled={props.disabled ? "" : undefined} data-invalid={refused() ? "" : undefined}>
      {props.start}
      <input
        ref={(element) => {
          input = element;
        }}
        id={props.id}
        type="text"
        inputmode={props.step ? "numeric" : undefined}
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        value={draft() ?? props.value}
        placeholder={props.placeholder}
        aria-label={props.label}
        aria-describedby={props.described}
        aria-invalid={refused() ? "true" : undefined}
        disabled={props.disabled}
        onInput={(event) => {
          props.edit.open();
          setDraft(event.currentTarget.value);
          refuse(undefined);
          unheard = false;
        }}
        on:change={(event: Event) => unheard && event.stopPropagation()}
        // on the field itself, not delegated: an overlay hears Escape on its own element, before the document
        on:keydown={(event: KeyboardEvent) => {
          // the keys that end a composition (an IME's Enter) belong to the composition
          if (isComposingKey(event)) return;
          if (event.key === "Enter") {
            unheard = !take();
            // refused text stays open
            if (draft() === undefined) props.edit.shut();
          } else if (event.key === "Escape" && draft() !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            drop();
            props.edit.shut();
          } else if (props.step && !props.disabled && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            take();
            if (!refused()) props.step((event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1));
          }
        }}
        onFocusOut={() => {
          take();
          props.edit.shut();
        }}
      />
      {props.end}
    </span>
  );
};
