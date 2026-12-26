import type { JSX } from "solid-js";
import { useUiMessages } from "../intl/messages";
import { Icon } from "./marks";
import { safeProps } from "./safe-props";

export type SearchHeadProps = {
  /** The name of the field for assistive technology, such as "Search tools". */
  label: string;
  /** Words in the empty field. */
  placeholder?: string;
  /** What the field holds; the screen keeps it. */
  value: string;
  /** Every change of the words, also while a person still composes a character (`event.isComposing`). */
  onInput: (value: string, event: InputEvent & { currentTarget: HTMLInputElement }) => void;
  /**
   * The keys of the field, before the dialog sees them: the arrows that move the marked result, Enter, and an Escape the
   * search takes for a step back (`event.preventDefault()`). Leave a key alone while a person composes a character with
   * it (`isComposingKey` of `@k2b/stdlib/browser`).
   */
  onKeyDown?: (event: KeyboardEvent) => void;
  /** The caret may have moved: a key, a press or a new selection in the field. */
  onCaret?: () => void;
  /**
   * The results the field drives. The focus stays in the field, so assistive technology follows these: `controls` is the
   * id of the list (several with spaces between them), `expanded` whether it shows results, and `active` the id of the
   * marked one. A `List` with `results` gives its rows such ids.
   */
  results: { controls?: string; expanded: boolean; active?: string };
  /** The search ends: the button "Cancel", which stands in place of the "Esc" hint below 1024 px. */
  onCancel: () => void;
  /** Before the field: what narrows the search, such as the area it stays in. */
  start?: JSX.Element;
  /** After the field, such as a sign that the search runs. It keeps its room, so the field does not move. */
  end?: JSX.Element;
  /** The most characters the field takes. */
  maxLength?: number;
  /** The field, to focus it or to read its caret. */
  ref?: (field: HTMLInputElement) => void;
};

/**
 * The head of a search window (`SearchDialog`): the whole line is one text field, with the search symbol before it and
 * "Esc" at its end. 56 px high; below 1024 px a button "Cancel" takes the place of "Esc". A press anywhere in the line
 * outside a button puts the cursor into the field. The results stand below it, in a `Pane` or a layout of the search's own.
 */
export const SearchHead = (incoming: SearchHeadProps) => {
  // read anywhere: a handler reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useUiMessages();
  let field: HTMLInputElement | undefined;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the line only hands a press on to its field, which the keyboard reaches by itself
    <div
      class="k2-search-head"
      data-k2-part="SearchHead"
      onMouseDown={(event) => {
        if (event.button !== 0 || event.target === field || (event.target instanceof Element && event.target.closest("button, a"))) return;
        // the press would take the focus from the field and, on a phone, the keyboard with it
        event.preventDefault();
        field?.focus({ preventScroll: true });
      }}
    >
      <Icon name="search" />
      {props.start}
      <input
        ref={(element) => {
          field = element;
          props.ref?.(element);
        }}
        class="k2-search-field"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-label={props.label}
        aria-controls={props.results.controls}
        aria-expanded={props.results.expanded}
        aria-activedescendant={props.results.active}
        value={props.value}
        placeholder={props.placeholder}
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        maxLength={props.maxLength}
        onInput={(event) => props.onInput(event.currentTarget.value, event)}
        onClick={() => props.onCaret?.()}
        onSelect={() => props.onCaret?.()}
        onKeyUp={() => props.onCaret?.()}
        // a native listener: the dialog takes Escape at its own element, before a delegated handler would see it
        on:keydown={(event: KeyboardEvent) => props.onKeyDown?.(event)}
      />
      {props.end}
      <kbd class="k2-search-esc" data-k2-glyph="">
        Esc
      </kbd>
      <button type="button" class="k2-search-cancel" onClick={() => props.onCancel()}>
        {t().cancel}
      </button>
    </div>
  );
};
