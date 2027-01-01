import { isComposingKey } from "@k2b/stdlib/browser";
import { createComputed, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, Show } from "solid-js";
import { useUiMessages } from "../intl/messages";
import { watchRows } from "./behavior/press-rows";
import { type ChoiceItem, useCombobox } from "./behavior/select";
import { Button } from "./button";
import { useControlMessages } from "./control-messages";
import { useField } from "./controls";
import type { LookupItem } from "./list-query";
import { type LookupLoad, useLookupSearch } from "./lookup-search";
import type { MarkProps } from "./marks";
import { Avatar, Mark } from "./marks";
import { safeProps } from "./safe-props";
import { Failed, QuietState } from "./states";
import type { Person } from "./types";

export type ComboboxProps = {
  /**
   * The text in the field. With `allowCustom` it is any text a person typed; otherwise a suggestion's `label`. While a
   * person edits (from the first key until a choice, Enter with `allowCustom`, Escape on the closed list, "Leeren" or
   * the focus leaving the field and its list) a value the app sets only changes the text, also one it normalised, at
   * once or later; set outside of editing it is the value the field holds, which a text no one took goes back to.
   * Suggestions belong to the text they were loaded for: with another one they end, or load again while a person edits.
   */
  value: string;
  /**
   * Called with the text on every change: on typing (no `item`), on a chosen suggestion (its `label`, and the `item`),
   * on "Leeren" (`""`), and when a typed text goes back to the last one taken: on Escape on the closed list, and,
   * without `allowCustom`, when the edit ends without a choice.
   */
  onChange: (text: string, item?: LookupItem) => void;
  /** The person explicitly cleared a selection. Typing an empty search does not clear it. */
  onClear?: () => void;
  /**
   * Loads the suggestions for the typed text, as `Lookup` does; the app filters, also on a server. `limit` is one more
   * than the list shows, so it knows of more.
   */
  load: LookupLoad;
  /**
   * Any typed text is a value (the default), such as a brand that is not in the list yet; the suggestions only help.
   * `false`: only a suggestion is taken; a text no one chose goes back to the last chosen one when the edit ends.
   */
  allowCustom?: boolean;
  /** Characters the text needs before suggestions load; 1 by default. */
  minChars?: number;
  /** How many suggestions show: 8 by default, at most 50. A line says so when there are more. */
  limit?: number;
  /** Words in the empty field, such as "Marke"; the field keeps its name from its `Field` or `label`. */
  placeholder?: string;
  /** The name the text is sent under in a form; the field's name by default. */
  name?: string;
  /** A name when the field stands without a `Field`. */
  label?: string;
  /** Use `plain` inside a surface that already frames the input. The suggestion popup stays the same. */
  variant?: "plain";
  disabled?: boolean;
};

/**
 * A text field that suggests while a person types, such as a brand with the usual spellings of a marketplace: the
 * text is the value, a suggestion fills it in. The suggestions load as in `Lookup` (200 ms after typing pauses, the
 * older load aborted, placeholders after 150 ms, the same empty and failed states). The keys are the combobox's:
 * ↓ and ↑ move through the suggestions while the focus stays in the field (`aria-activedescendant`), Enter or a press
 * takes the marked one, Tab leaves and never takes a marked suggestion. Escape on the open list only closes it and the
 * text stays; Escape on the closed list puts back the last text taken. With `allowCustom` Enter and leaving the field
 * and its list take the typed text; they are the only ways a typed text is taken. "Leeren" at the field's end empties
 * it and gives the focus back to the field; it keeps its place when the field is empty. While the list still answers an
 * earlier text, Enter takes no suggestion: with `allowCustom` it takes the typed text, otherwise it asks for that text at
 * once (`enter` in `useLookupSearch`). After a choice the old suggestions are gone, and ↓ searches for the chosen name
 * (`follow` there). Keys of an input method's composition stay with the text being composed. The list stands over the
 * page, so nothing moves when it opens.
 */
export const Combobox = (incoming: ComboboxProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const t = useControlMessages();
  const words = useUiMessages();
  const custom = () => props.allowCustom !== false;
  const limit = () => Math.min(Math.max(props.limit ?? 8, 1), 50);
  const rows = watchRows();
  const found = useLookupSearch({
    held: rows.held,
    load: () => props.load,
    // one more than the list shows, so it knows whether more match
    limit: () => Math.min(limit() + 1, 50),
    minChars: () => props.minChars ?? 1,
  });
  // the suggestion the text came from, until it is typed on; and the last text taken, which a text no one chose
  // goes back to without `allowCustom`
  const [chosen, setChosen] = createSignal<LookupItem>();
  let taken: { text: string; item?: LookupItem } = { text: props.value };
  // A person edits from the first key they type until the edit ends: a chosen suggestion, Enter (`allowCustom`),
  // Escape on a closed list, "Leeren", or the focus leaving the field and its list (one boundary: a focus on "Erneut
  // versuchen" or on a suggestion stays in the edit). While they edit, a value the app sets (its answer to the typing, also one it
  // normalised, such as "HAAS" for "haas", at once or later) only changes the text. Outside of editing a value the app
  // sets is one it holds, such as one it loaded (also one a person once typed), and a text no one chose goes back to
  // it. No timing decides this, so an effect that runs late (under Suspense) counts the same.
  let editing = false;
  // the edit ends with the text as it stands: with `allowCustom` that text is taken
  const commit = () => {
    editing = false;
    if (custom()) taken = { text: props.value, item: chosen() };
  };
  // the edit ends without taking the text: it goes back to the last one taken
  const back = () => {
    editing = false;
    const to = taken;
    if (props.value !== to.text || chosen() !== to.item) {
      setChosen(to.item);
      props.onChange(to.text, to.item);
    }
  };
  // the focus left the field and its list: with `allowCustom` the text is taken, otherwise it goes back
  const leave = () => (custom() ? commit() : back());
  // the one place that keeps the matches with their text, before anything shows the new one
  createComputed(
    on(
      () => props.value,
      (value) => found.follow(value, editing),
      { defer: true },
    ),
  );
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
  // the field and its list are one boundary of the focus ("Leeren" is part of the field)
  let edge: HTMLElement | undefined;
  let list: HTMLElement | undefined;
  const within = (node: EventTarget | null) =>
    node instanceof Node && (edge?.contains(node) === true || (list?.isConnected === true && list.contains(node)));
  const left = (event: FocusEvent) => {
    if (editing && !within(event.relatedTarget)) leave();
  };
  field?.named(() => input?.focus());

  const slow = () => found.phase() === "loading" && found.slow();
  // the last matches stay while the next search waits, until its placeholders show
  const choices = (): ChoiceItem[] =>
    slow() || found.phase() === "error" || found.phase() === "idle"
      ? []
      : found
          .items()
          .slice(0, limit())
          .map((item) => ({ value: item.value, label: item.label, disabled: item.unavailable !== undefined }));
  const show = (next: boolean) => {
    // a closing list (Escape, Tab, a press outside) ends the search that waits or loads, its signal aborted, and forgets an
    // answer that nobody saw
    if (!next) found.cancel();
    // a list opened again (the arrows) after such an end, or with another text such as a chosen name, loads for the text at
    // once, so it opens
    const text = props.value.trim();
    if (next && found.phase() === "idle" && text.length >= (props.minChars ?? 1)) found.run(text);
    setOpen(next);
  };
  const noteId = createUniqueId();
  /** The quiet line under the suggestions while more match than they show. */
  const more = () =>
    choices().length > 0 && (found.items().length > limit() || found.items().length >= 50)
      ? t().firstOnly({ count: choices().length })
      : undefined;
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
    props.onClear?.();
    input?.focus();
  };

  const combo = useCombobox(
    () => ({
      items: choices(),
      value: chosen()?.value ?? null,
      query: props.value,
      filter: false as const,
      // from the first key on, before the placeholders show it
      status: found.behind() ? ("loading" as const) : found.phase() === "error" ? ("error" as const) : ("idle" as const),
      allowCustomValue: custom(),
      // the list opens while there is something to show: matches, their placeholders, or why there are none
      open: open() && found.phase() !== "idle",
      onOpenChange: show,
      onQueryChange: (next: string, details: { reason: string }) => {
        if (details.reason === "input-change") {
          if (next !== chosen()?.label) setChosen(undefined);
          editing = true;
          // first the search, so the rows on screen stay until its answer
          found.search(next);
          props.onChange(next);
        }
        // Any other text core gives back is no end of an edit: a choice says itself through the value, Escape on an open
        // list only closes it, and a list that closes on Tab or a press does so before the focus moves, also to "Leeren"
        // inside the field. The edit ends on the keys (Enter, Escape on the closed list, below) and when the focus leaves
        // the field and its list (`left`); the text stays the person's until then.
      },
      onValueChange: (value: string | null, details?: { reason: string }) => {
        // only a press or Enter on a suggestion takes it; a closing list, Tab or Escape never does
        if (details?.reason !== "item-press") return;
        const item = found.items().find((each) => each.value === value);
        if (!item) return;
        take(item.label, item);
      },
      disabled: props.disabled,
    }),
    rows,
  );

  return (
    <>
      <span
        ref={(box) => {
          edge = box;
          /** Takes the typed text and closes the list, as Enter does while no suggestion is marked. */
          const typed = () => {
            if (editing) commit();
            show(false);
          };
          const keys = (event: KeyboardEvent) => {
            if (event.target !== input) return;
            // keys of an input method's composition (Enter, the arrows, Escape) stay with the text being composed
            if (isComposingKey(event)) {
              event.stopPropagation();
              return;
            }
            // a closed list keeps its failure, and there Enter belongs to the form
            if (event.key === "Enter" && (open() || event.repeat) && found.enter(event, custom() ? typed : undefined)) return;
            if (!editing) return;
            // Enter with no suggestion marked takes the typed text with `allowCustom` (a marked one is a choice)
            if (event.key === "Enter" && custom() && !input.getAttribute("aria-activedescendant")) commit();
            // Escape on a closed list (an open one only closes) goes back to the last text taken and ends the edit, and
            // goes no further: a dialog around the field stays open, and so does a popover that the browser closes
            if (event.key === "Escape" && input.getAttribute("aria-expanded") !== "true") {
              event.preventDefault();
              event.stopPropagation();
              back();
            }
          };
          box.addEventListener("keydown", keys, true);
          box.addEventListener("focusout", left);
          onCleanup(() => {
            box.removeEventListener("keydown", keys, true);
            box.removeEventListener("focusout", left);
          });
        }}
        class="k2-input"
        data-k2-part="Combobox"
        data-combobox=""
        data-variant={props.variant}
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
          aria-describedby={[field?.described, open() && more() ? noteId : undefined].filter(Boolean).join(" ") || undefined}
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
        ref={(element: HTMLElement) => {
          list = element;
        }}
        onFocusOut={left}
        class="k2-menu"
        data-listbox=""
        data-k2-part="Combobox.list"
        sideOffset={4}
        collisionPadding={8}
        option={(choice: ChoiceItem) => {
          const item = createMemo(() => found.items().find((each) => each.value === choice.value));
          return (
            <combo.Item class="k2-mi" value={choice.value} label={choice.label} disabled={choice.disabled}>
              <Show when={item()?.face}>
                {(face) =>
                  "avatar" in face() ? (
                    <Avatar {...(face() as { avatar: Person }).avatar} decorative />
                  ) : (
                    <Mark {...(face() as { mark: MarkProps }).mark} />
                  )
                }
              </Show>
              <span class="k2-mi-label">{choice.label}</span>
              <Show when={item()?.unavailable ?? item()?.meta}>{(meta) => <span class="k2-mi-meta">{meta()}</span>}</Show>
            </combo.Item>
          );
        }}
      >
        <Show when={more()}>
          {(line) => (
            <p class="k2-select-note" role="presentation" id={noteId} data-more="">
              {line()}
            </p>
          )}
        </Show>
        <Show when={slow()}>
          <div class="k2-lookup-skel" data-shown="" aria-hidden="true">
            <span class="k2-skel" />
          </div>
        </Show>
        <Show when={found.phase() === "error"}>
          <div class="k2-lookup-state">
            {/* the focus goes back to the field, where the edit goes on, before the button leaves with its state */}
            <Failed
              text={`${words().error}.`}
              onRetry={() => {
                input?.focus();
                found.run(props.value.trim());
              }}
            />
          </div>
        </Show>
        <Show when={found.phase() === "done" && found.items().length === 0}>
          <div class="k2-lookup-state">
            <QuietState text={words().noResults} />
          </div>
        </Show>
      </combo.Popup>
    </>
  );
};
