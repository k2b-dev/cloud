import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { type ChoiceItem, useCombobox } from "./behavior/select";
import { Button } from "./button";
import { useControlMessages } from "./control-messages";
import { useField } from "./controls";
import { useFilterMessages } from "./filter-messages";
import type { LookupItem } from "./list-query";
import { type LookupLoad, useLookupSearch } from "./lookup-search";
import type { MarkProps } from "./marks";
import { Avatar, Mark } from "./marks";
import { safeProps } from "./safe-props";
import { Empty, Failed } from "./states";
import type { Person } from "./types";

export type ComboboxProps = {
  /**
   * The text in the field. With `allowCustom` it is any text a person typed; otherwise a suggestion's `label`. While a
   * person edits (from the first key until a choice, a closing list, "Leeren" or the focus leaving the field) a value
   * the app sets only changes the text, also one it normalised, at once or later; set outside of editing it is the value
   * the field holds, which a text no one chose goes back to.
   */
  value: string;
  /**
   * Called with the text on every change: on typing (no `item`), on a chosen suggestion (its `label`, and the `item`),
   * on "Leeren" (`""`), and, without `allowCustom`, when a typed text that was not chosen goes back to the last one.
   */
  onChange: (text: string, item?: LookupItem) => void;
  /** Loads the suggestions for the typed text, as `Lookup` does; the app filters, also on a server. */
  load: LookupLoad;
  /**
   * Any typed text is a value (the default), such as a brand that is not in the list yet; the suggestions only help.
   * `false`: only a suggestion is taken; a text no one chose goes back to the last chosen one when the field closes.
   */
  allowCustom?: boolean;
  /** Characters the text needs before suggestions load; 1 by default. */
  minChars?: number;
  /** How many suggestions show: 8 by default, at most 50. */
  limit?: number;
  /** Words in the empty field, such as "Marke"; the field keeps its name from its `Field` or `label`. */
  placeholder?: string;
  /** The name the text is sent under in a form; the field's name by default. */
  name?: string;
  /** A name when the field stands without a `Field`. */
  label?: string;
  disabled?: boolean;
};

/**
 * A text field that suggests while a person types, such as a brand with the usual spellings of a marketplace: the
 * text is the value, a suggestion fills it in. The suggestions load as in `Lookup` (200 ms after typing pauses, the
 * older load aborted, placeholders after 150 ms, the same empty and failed states). The keys are the combobox's:
 * ↓ and ↑ move through the suggestions while the focus stays in the field (`aria-activedescendant`), Enter or a press
 * takes the marked one, Escape closes the list, Tab leaves with the typed text and never takes a marked suggestion.
 * "Leeren" at the field's end empties it and gives the focus back to the field; it keeps its place when the field is
 * empty. Keys of an input method's composition stay with the text being composed. The list stands over the page, so
 * nothing moves when it opens.
 */
export const Combobox = (incoming: ComboboxProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const t = useControlMessages();
  const words = useFilterMessages();
  const custom = () => props.allowCustom !== false;
  const limit = () => Math.min(Math.max(props.limit ?? 8, 1), 50);
  const found = useLookupSearch({ load: () => props.load, limit, minChars: () => props.minChars ?? 1 });
  // the suggestion the text came from, until it is typed on; and the last text taken, which a text no one chose
  // goes back to without `allowCustom`
  const [chosen, setChosen] = createSignal<LookupItem>();
  let taken: { text: string; item?: LookupItem } = { text: props.value };
  // A person edits from the first key they type until the text is taken: a chosen suggestion, the way back without
  // `allowCustom`, a closing list, "Leeren", or the focus leaving the field. While they edit, a value the app sets (its
  // answer to the typing, also one it normalised, such as "HAAS" for "haas", at once or later) only changes the text.
  // Outside of editing a value the app sets is one it holds, such as one it loaded (also one a person once typed), and
  // a text no one chose goes back to it. No timing decides this, so an effect that runs late (under Suspense) counts
  // the same.
  let editing = false;
  // the edit ends with the text as it stands: with `allowCustom` that text is taken
  const commit = () => {
    editing = false;
    if (custom()) taken = { text: props.value, item: chosen() };
  };
  createEffect(
    on(
      () => props.value,
      (value) => {
        if (editing || value === taken.text) return;
        taken = { text: value };
        setChosen(undefined);
      },
      // not deferred: under Suspense the effect first runs only once the data is there, and that first value (a record
      // loaded while the field was created) must count as well
    ),
  );
  const [open, setOpen] = createSignal(false);
  let input: HTMLInputElement | undefined;
  field?.named(() => input?.focus());

  const slow = () => found.phase() === "loading" && found.slow();
  // the last matches stay while the next search waits, until its placeholders show
  const choices = (): ChoiceItem[] =>
    slow() || found.phase() === "error" || found.phase() === "idle"
      ? []
      : found.items().map((item) => ({ value: item.value, label: item.label, disabled: item.unavailable !== undefined }));
  const take = (text: string, item?: LookupItem) => {
    editing = false;
    taken = { text, item };
    setChosen(item);
    props.onChange(text, item);
  };
  const clear = () => {
    found.reset();
    setOpen(false);
    take("");
    input?.focus();
  };

  const combo = useCombobox(() => ({
    items: choices(),
    value: chosen()?.value ?? null,
    query: props.value,
    filter: false as const,
    status: slow() ? ("loading" as const) : found.phase() === "error" ? ("error" as const) : ("idle" as const),
    allowCustomValue: custom(),
    // the list opens while there is something to show: matches, their placeholders, or why there are none
    open: open() && found.phase() !== "idle",
    onOpenChange: (next: boolean) => {
      // a closing list (Escape, Tab, a press outside) ends the search that waits or loads, its signal aborted, and
      // forgets what it had not found yet
      if (!next && (found.phase() === "waiting" || found.phase() === "loading")) found.reset();
      // a list opened again (the arrows) after such an end loads for the text at once, so it opens
      const text = props.value.trim();
      if (next && found.phase() === "idle" && text.length >= (props.minChars ?? 1)) found.run(text);
      setOpen(next);
    },
    onQueryChange: (next: string, details: { reason: string }) => {
      if (details.reason === "input-change") {
        if (next !== chosen()?.label) setChosen(undefined);
        editing = true;
        props.onChange(next);
        found.search(next);
        return;
      }
      // a choice says itself through the value
      if (details.reason === "item-press") return;
      // a closing list keeps the typed text, unless only a suggestion counts
      if (custom()) {
        commit();
        return;
      }
      found.stop();
      editing = false;
      if (props.value !== taken.text || chosen() !== taken.item) {
        setChosen(taken.item);
        props.onChange(taken.text, taken.item);
      }
    },
    onValueChange: (value: string | null, details?: { reason: string }) => {
      // only a press or Enter on a suggestion takes it; a closing list, Tab or Escape never does
      if (details?.reason !== "item-press") return;
      const item = found.items().find((each) => each.value === value);
      if (!item) return;
      found.stop();
      take(item.label, item);
    },
    disabled: props.disabled,
  }));

  return (
    <>
      <span
        ref={(box) => {
          // keys of an input method's composition (Enter, the arrows, Escape) stay with the text being composed
          const composing = (event: KeyboardEvent) => {
            if (isComposingKey(event) && event.target === input) event.stopPropagation();
          };
          box.addEventListener("keydown", composing, true);
          // the focus leaving the field ends an edit ("Leeren" is part of the field)
          const left = (event: FocusEvent) => {
            if (editing && !(event.relatedTarget instanceof Node && box.contains(event.relatedTarget))) commit();
          };
          box.addEventListener("focusout", left);
          onCleanup(() => {
            box.removeEventListener("keydown", composing, true);
            box.removeEventListener("focusout", left);
          });
        }}
        class="k2-input"
        data-k2-part="Combobox"
        data-combobox=""
        data-invalid={field?.invalid ? "" : undefined}
        data-disabled={props.disabled ? "" : undefined}
      >
        <combo.Input
          ref={(element: HTMLElement) => {
            input = element as HTMLInputElement;
          }}
          placeholder={props.placeholder}
          aria-labelledby={field?.label}
          aria-label={field?.label ? undefined : props.label}
          aria-describedby={field?.described}
          aria-invalid={field?.invalid ? "true" : undefined}
          aria-required={field?.required ? "true" : undefined}
          autocomplete="off"
          spellcheck={false}
        />
        {/* "Leeren" keeps its place while the field is empty, so the text never moves when it comes or goes */}
        <span class="k2-input-end" data-empty={props.value ? undefined : ""}>
          <Button variant="ghost" icon="x" label={t().clearText} disabled={props.disabled} onClick={clear} />
        </span>
      </span>
      <Show when={props.name ?? field?.name}>
        {(name) => <input type="hidden" name={name()} value={props.value} disabled={props.disabled} />}
      </Show>
      <combo.Popup
        class="k2-menu"
        data-listbox=""
        data-k2-part="Combobox.list"
        sideOffset={4}
        collisionPadding={8}
        option={(choice: ChoiceItem) => {
          const item = found.items().find((each) => each.value === choice.value);
          return (
            <combo.Item class="k2-mi" value={choice.value} label={choice.label} disabled={choice.disabled}>
              <Show when={item?.face}>
                {(face) =>
                  "avatar" in face() ? (
                    <Avatar {...(face() as { avatar: Person }).avatar} decorative />
                  ) : (
                    <Mark {...(face() as { mark: MarkProps }).mark} />
                  )
                }
              </Show>
              <span class="k2-mi-label">{choice.label}</span>
              <Show when={item?.unavailable ?? item?.meta}>{(meta) => <span class="k2-mi-meta">{meta()}</span>}</Show>
            </combo.Item>
          );
        }}
      >
        <Show when={slow()}>
          <div class="k2-lookup-skel" data-shown="" aria-hidden="true">
            <span class="k2-skel" />
            <span class="k2-skel" />
            <span class="k2-skel" />
          </div>
        </Show>
        <Show when={found.phase() === "error"}>
          <div class="k2-lookup-state">
            <Failed text={words().loadFailed} onRetry={() => found.run(props.value.trim())} />
          </div>
        </Show>
        <Show when={found.phase() === "done" && found.items().length === 0}>
          <div class="k2-lookup-state">
            <Empty icon="search-off" text={words().noMatch({ query: found.loadedFor() })} />
          </div>
        </Show>
      </combo.Popup>
    </>
  );
};
