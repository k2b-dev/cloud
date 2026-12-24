import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, For, type JSX, on, onMount, Show } from "solid-js";
import { cssColor } from "../internal/color";
import { createFieldMeta, Field, fieldControlAria, fieldDescribedBy } from "../internal/field";
import { noteTouch, touchedLast } from "../internal/last-touch";
import { optionDescription } from "../internal/option-description";
import { opensWithSearch } from "../internal/option-search";
import { useUiMessages } from "../intl/messages";
import { ChoiceGroups } from "./ChoiceGroups";
import { type ChoiceOption, createChoiceLoader, createChoicePopover, filterChoiceOptions, nextEnabledChoiceIndex } from "./choice";
import type { FieldSuggestionProps, ValueFieldProps } from "./field-contract";
import { commitFieldValue, resolveMaybeAccessor } from "./field-contract";
import { useFieldSuggestion } from "./field-suggestion-slot";
import { useSelectMessages } from "./select-messages";

export type SelectOption = ChoiceOption<string>;
export type SelectGroup = {
  value: string;
  label: string;
};
export type SelectView = "list" | "grid";
export type SelectGridSize = "sm" | "md" | "lg";
/**
 * `field` draws the boxed form control. `plain` shows the value as text for
 * property rows: no box, no chevron, and a quiet surface on hover or while
 * open. Its surface and hit area cover the nearest positioned ancestor, such as
 * a `DescriptionList` row, so the whole row opens the picker.
 */
export type ChoiceAppearance = "field" | "plain";
export type SelectSourceOption =
  | string
  | {
      id: string;
      label?: string;
      description?: string;
      descriptionVisual?: () => JSX.Element;
      icon?: string;
      color?: string;
      groups?: readonly string[];
    }
  | SelectOption;

export type SelectProps = ValueFieldProps<string | null> &
  FieldSuggestionProps<string> & {
    placeholder?: string;
    icon?: string;
    activeIcon?: string;
    options?: SelectSourceOption[];
    fetchData?: (query: string, signal: AbortSignal, group: string | null) => Promise<SelectSourceOption[]>;
    loadOptions?: (query: string, signal: AbortSignal, group: string | null) => Promise<readonly ChoiceOption<string>[]>;
    selectedOption?: ChoiceOption<string>;
    selectedLabel?: () => string | undefined;
    fetchDebounceMs?: number;
    debounceMs?: number;
    /**
     * A search at the top of the open list. Left out, the list has one from 8 options on, which matches labels and
     * descriptions; an entry that clears the choice does not count. It is decided when the list opens. `true` matches
     * values too. A loader always searches.
     */
    searchable?: boolean;
    /** Optional synchronous filter for static options. */
    filterOptions?: (options: readonly SelectOption[], query: string) => readonly SelectOption[];
    /** Optional filters. An option may belong to more than one group. */
    groups?: readonly SelectGroup[];
    /** Group selected when the component is created. Omit to start with all options. */
    defaultGroup?: string;
    groupsAriaLabel?: string;
    allGroupLabel?: string;
    /** Show a local list/grid layout toggle in the dropdown. */
    viewToggle?: boolean;
    /** Initial dropdown layout when `viewToggle` is enabled. */
    defaultView?: SelectView;
    /** Tile density for the grid layout. */
    gridSize?: SelectGridSize;
    searchPlaceholder?: string;
    clearable?: boolean;
    name?: string;
    appearance?: ChoiceAppearance;
    /** Icon class shown before the placeholder while nothing is selected. */
    placeholderIcon?: string;
  };

type NormalizedOption = ChoiceOption<string>;
/** The list entry that clears a plain select. It cannot collide with a real option value. */
const CLEAR_VALUE = "\u0000k2b-select-clear";

const normalize = (option: SelectSourceOption): NormalizedOption =>
  typeof option === "string"
    ? { value: option, label: option }
    : "value" in option
      ? option
      : { ...option, value: option.id, label: option.label || option.id };

export function Select(props: SelectProps): JSX.Element {
  const messages = useUiMessages();
  const selectMessages = useSelectMessages();
  const meta = createFieldMeta(props.id);
  const listboxId = `${meta.controlId}-listbox`;
  const [query, setQuery] = createSignal("");
  const [focusedIndex, setFocusedIndex] = createSignal(-1);
  const [cache, setCache] = createSignal<Record<string, NormalizedOption>>({});
  const [selectedGroup, setSelectedGroup] = createSignal<string | null>(props.defaultGroup ?? null);
  const [selectedView, setSelectedView] = createSignal<SelectView>(props.defaultView ?? "list");
  // Whether the person picked the group, rather than seeing the default one.
  let groupChosen = false;
  let searchRef: HTMLInputElement | undefined;
  const value = () => resolveMaybeAccessor(props.value) ?? null;
  const error = () => resolveMaybeAccessor(props.error);
  const activeGroup = createMemo(() => {
    const current = selectedGroup();
    return current && props.groups?.some((group) => group.value === current) ? current : null;
  });
  const groupChoices = createMemo(() => [{ value: null, label: props.allGroupLabel ?? messages().all }, ...(props.groups ?? [])]);
  const activeView = () => (props.viewToggle ? selectedView() : "list");

  const loader = createChoiceLoader(
    () =>
      props.fetchData
        ? async (value, signal) => (await props.fetchData!(value, signal, activeGroup())).map(normalize)
        : props.loadOptions
          ? (value, signal) => props.loadOptions!(value, signal, activeGroup())
          : undefined,
    () => props.fetchDebounceMs ?? props.debounceMs ?? 200,
  );
  const isAsync = () => Boolean(props.fetchData || props.loadOptions);
  const sourceOptions = createMemo(() => (isAsync() ? loader.options() : (props.options ?? []).map(normalize)));
  const popover = createChoicePopover(
    () => Boolean(props.disabled),
    () => ({ holdHeight: isSearchable() }),
  );
  onMount(noteTouch);
  // Decided when the list opens and kept until it closes, so the search neither comes nor goes while someone uses it.
  const searches = createMemo<boolean>((before) => (popover.open() ? before : opensWithSearch(sourceOptions(), props.searchable)), false);
  const isSearchable = () => isAsync() || searches();
  const groupedOptions = createMemo(() => {
    const group = activeGroup();
    return !isAsync() && group ? sourceOptions().filter((option) => option.groups?.includes(group)) : sourceOptions();
  });
  // Remote loaders filter server-side; a static list has to be filtered here or
  // the search field would render but do nothing.
  const options = createMemo(() =>
    isAsync() || !isSearchable()
      ? groupedOptions()
      : props.filterOptions
        ? [...props.filterOptions(groupedOptions(), query())]
        : filterChoiceOptions(groupedOptions(), query(), props.searchable === true),
  );
  const plain = () => props.appearance === "plain";
  // A plain select has no room for a clear button beside its value, so
  // clearing becomes the last list entry, named by the placeholder.
  const clearOption = createMemo<NormalizedOption | undefined>(() =>
    plain() && props.clearable && !query() ? { value: CLEAR_VALUE, label: props.placeholder ?? messages().clearSelection } : undefined,
  );
  const listOptions = createMemo(() => {
    const clear = clearOption();
    return clear && !loader.error() ? [...options(), clear] : options();
  });
  // Colour dots mark the options, so an empty plain value keeps the column with a hollow dot.
  const emptyDot = () => plain() && !props.placeholderIcon && sourceOptions().some((option) => option.color);
  /** A value taken from a suggestion, also through Accept all, reads as the suggestion named it. */
  const suggestedLabel = (current: string) => {
    const suggestion = resolveMaybeAccessor(props.suggestion);
    return suggestion?.state === "ready" && suggestion.value === current ? suggestion.label : undefined;
  };
  const selected = createMemo(() => {
    const current = value();
    if (current === null) return undefined;
    // Resolve against the unfiltered list so typing in the search field never
    // blanks the trigger label of the current selection.
    return (
      sourceOptions().find((option) => option.value === current) ??
      cache()[current] ??
      (props.selectedOption?.value === current ? props.selectedOption : undefined) ?? {
        value: current,
        label: props.selectedLabel?.() ?? suggestedLabel(current) ?? current,
      }
    );
  });
  const suggestion = useFieldSuggestion({
    props,
    meta,
    value,
    format: (option) => sourceOptions().find((item) => item.value === option)?.label ?? cache()[option]?.label ?? option,
    spokenValue: true,
    apply: (option, named) => {
      // A suggested option from a remote list keeps its name once it is the value.
      if (named) setCache({ ...cache(), [option]: { value: option, label: named } });
      commitFieldValue(props, option);
    },
    acceptable: (option) => !sourceOptions().find((item) => item.value === option)?.disabled,
  });
  const hasClearAction = () => Boolean(props.clearable && selected() && !props.disabled && !plain());
  const accessibleLabel = () =>
    props["aria-label"] ?? (typeof props.label === "string" ? undefined : (props.placeholder ?? selectMessages().selectOption));
  const focusedOption = () => listOptions()[focusedIndex()];
  // By its id, which follows the row: a list that is narrowed or changes keeps the elements of the rows that stay.
  const reveal = () => document.getElementById(`${listboxId}-${focusedIndex()}`)?.scrollIntoView({ block: "nearest" });
  const focus = (index: number) => {
    setFocusedIndex(index);
    reveal();
  };
  // Options that change under the open list move the mark with its option. Enter would take another one otherwise.
  createEffect(
    on(listOptions, (now, before) => {
      const marked = before?.[focusedIndex()];
      if (marked && popover.open() && !isAsync()) setFocusedIndex(now.findIndex((option) => option.value === marked.value));
    }),
  );
  const move = (direction: 1 | -1) => focus(nextEnabledChoiceIndex(listOptions(), focusedIndex(), direction));
  const chooseGroup = (group: string | null) => {
    groupChosen = true;
    if (group === activeGroup()) return;
    setSelectedGroup(group);
    setFocusedIndex(nextEnabledChoiceIndex(listOptions(), -1, 1));
    if (isAsync()) loader.load(query(), true);
  };
  const open = () => {
    if (props.disabled) return;
    setQuery("");
    // A static list that only left its default group for a search starts
    // there again; a group the person picked, or a remote filter, stays.
    if (!isAsync() && !groupChosen) setSelectedGroup(props.defaultGroup ?? null);
    if (isAsync()) loader.load("", true);
    const selectedIndex = listOptions().findIndex((option) => option.value === (value() ?? CLEAR_VALUE));
    focus(selectedIndex >= 0 ? selectedIndex : nextEnabledChoiceIndex(listOptions(), -1, 1));
    popover.show();
    // A closed list has no height to scroll in.
    reveal();
    if (isSearchable() && !touchedLast()) queueMicrotask(() => searchRef?.focus());
  };
  const close = (restoreFocus = false) => {
    // Hide the top-layer surface before any reactive cleanup or consumer
    // callback can rerender its contents. Selection must feel atomic: the old
    // listbox must never remain visible with the next value.
    popover.hide(restoreFocus);
    loader.cancel();
    setQuery("");
    setFocusedIndex(-1);
  };
  const select = (option: NormalizedOption) => {
    if (option.disabled) return;
    close(true);
    if (option.value === CLEAR_VALUE) {
      commitFieldValue(props, null);
      return;
    }
    setCache({ ...cache(), [option.value]: option });
    commitFieldValue(props, option.value);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isComposingKey(event)) return;
    const inToolbar = Boolean((event.target as HTMLElement | null)?.closest?.(".k2b-choice-toolbar"));
    if (inToolbar && event.key !== "Escape" && event.key !== "Tab") return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!popover.open()) open();
      else move(event.key === "ArrowDown" ? 1 : -1);
    } else if ((event.key === "Enter" || event.key === " ") && !popover.open()) {
      event.preventDefault();
      open();
    } else if (event.key === "Enter" && (focusedOption() || event.target === searchRef)) {
      // Enter in the search never sends the form around the field, also when nothing matches.
      event.preventDefault();
      const option = focusedOption();
      if (option) select(option);
    } else if (event.key === "Escape" && popover.open()) {
      // Only swallow Escape while the list is open — a closed select must let
      // the key bubble to an enclosing dialog or drawer.
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab" && popover.open()) close();
  };
  const clear = (event: MouseEvent) => {
    event.stopPropagation();
    commitFieldValue(props, null);
    popover.trigger()?.focus();
  };

  return (
    <Field
      class={suggestion.field(props.class)}
      label={props.label}
      description={props.description}
      error={error()}
      meta={meta}
      required={props.required}
      disabled={props.disabled}
      labelEnd={suggestion.status}
    >
      {suggestion.under(
        <div class="k2b-choice-control" data-appearance={props.appearance ?? "field"} data-invalid={error() ? "true" : undefined}>
          <button
            ref={popover.setTrigger}
            id={meta.controlId}
            type="button"
            class="k2b-choice-trigger"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={popover.open()}
            aria-controls={listboxId}
            aria-activedescendant={focusedOption() ? `${listboxId}-${focusedIndex()}` : undefined}
            data-clearable={hasClearAction() ? "true" : undefined}
            {...fieldControlAria(meta, {
              ...props,
              "aria-label": accessibleLabel(),
            })}
            aria-describedby={suggestion.describe(fieldDescribedBy(meta, props))}
            disabled={props.disabled}
            onClick={() => (popover.open() ? close() : open())}
            onKeyDown={onKeyDown}
          >
            <Show
              when={selected()}
              fallback={
                <Show
                  when={props.placeholderIcon}
                  fallback={<Show when={emptyDot()}>{<span class="k2b-choice-dot" data-empty="true" aria-hidden="true" />}</Show>}
                >
                  {(icon) => <i class={`${icon()} k2b-choice-trigger__placeholder-icon`} aria-hidden="true" />}
                </Show>
              }
            >
              <Show
                when={cssColor(selected()?.color)}
                fallback={<Show when={selected()?.icon}>{(icon) => <i class={icon()} aria-hidden="true" />}</Show>}
              >
                {(color) => <span class="k2b-choice-dot" style={{ "background-color": color() }} aria-hidden="true" />}
              </Show>
            </Show>
            <span class="k2b-choice-trigger__value" data-placeholder={selected() ? undefined : "true"}>
              {selected()?.label ?? suggestion.placeholder() ?? props.placeholder ?? messages().select}
            </span>
            <i
              class={`${popover.open() ? (props.activeIcon ?? "ti ti-chevron-up") : (props.icon ?? "ti ti-chevron-down")} k2b-choice-trigger__chevron`}
              aria-hidden="true"
            />
          </button>
          <Show when={props.name}>{(name) => <input type="hidden" name={name()} value={value() ?? ""} />}</Show>
          <Show when={hasClearAction()}>
            <button
              type="button"
              class="k2b-choice-control__clear k2b-input-clear-action"
              aria-label={messages().clearSelection}
              onClick={clear}
            >
              <i class="ti ti-x" aria-hidden="true" />
            </button>
          </Show>
          <div
            ref={popover.setPopover}
            popover="manual"
            class="k2b-choice-popover"
            data-toolbar={(props.groups?.length ?? 0) > 0 || props.viewToggle ? "true" : undefined}
            role="group"
            onKeyDown={onKeyDown}
            aria-label={typeof props.label === "string" ? props.label : (props["aria-label"] ?? messages().options)}
          >
            <Show when={isSearchable()}>
              <div class="k2b-choice-search">
                <i class="ti ti-search" aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  value={query()}
                  placeholder={props.searchPlaceholder ?? messages().search}
                  aria-label={props.searchPlaceholder ?? selectMessages().searchOptions}
                  aria-controls={listboxId}
                  aria-activedescendant={focusedOption() ? `${listboxId}-${focusedIndex()}` : undefined}
                  onInput={(event) => {
                    // A default group, such as "Recommended", is a starting view,
                    // not a filter: a static search leaves it for "All". A group
                    // the person chose keeps narrowing the results.
                    if (!isAsync() && !groupChosen && event.currentTarget.value) setSelectedGroup(null);
                    setQuery(event.currentTarget.value);
                    if (isAsync()) loader.load(event.currentTarget.value);
                    focus(isAsync() ? -1 : nextEnabledChoiceIndex(options(), -1, 1));
                  }}
                />
              </div>
            </Show>
            <Show when={(props.groups?.length ?? 0) > 0 || props.viewToggle}>
              <div class="k2b-choice-toolbar">
                <Show when={(props.groups?.length ?? 0) > 0}>
                  <ChoiceGroups
                    choices={groupChoices()}
                    value={activeGroup()}
                    onValueChange={chooseGroup}
                    ariaLabel={props.groupsAriaLabel ?? selectMessages().filterOptions}
                    controls={listboxId}
                  />
                </Show>
                <Show when={props.viewToggle}>
                  <button
                    type="button"
                    class="k2b-choice-view-toggle"
                    aria-label={activeView() === "list" ? selectMessages().showGridView : selectMessages().showListView}
                    aria-controls={listboxId}
                    onClick={() => setSelectedView(activeView() === "list" ? "grid" : "list")}
                  >
                    <i class={activeView() === "list" ? "ti ti-category-2" : "ti ti-list-details"} aria-hidden="true" />
                  </button>
                </Show>
              </div>
            </Show>
            <div
              id={listboxId}
              class="k2b-choice-options"
              role="listbox"
              data-view={activeView()}
              data-grid-size={activeView() === "grid" ? (props.gridSize ?? "md") : undefined}
            >
              <Show when={loader.error()}>
                {(message) => (
                  <div class="k2b-choice-status" data-tone="danger">
                    <span>{message()}</span>
                    <button type="button" onClick={loader.retry}>
                      {messages().retry}
                    </button>
                  </div>
                )}
              </Show>
              <Show when={loader.loading() && options().length === 0}>
                <div class="k2b-choice-status">
                  <i class="ti ti-loader-2 k2b-spin" aria-hidden="true" />
                  <span>{messages().loading}</span>
                </div>
              </Show>
              <For
                each={loader.error() ? [] : listOptions()}
                fallback={
                  <Show when={!loader.loading() && !loader.error()}>
                    <div class="k2b-choice-status">{isSearchable() ? messages().noResults : selectMessages().noOptions}</div>
                  </Show>
                }
              >
                {(option, index) => (
                  <button
                    type="button"
                    id={`${listboxId}-${index()}`}
                    class="k2b-choice-option"
                    role="option"
                    aria-label={option.label}
                    aria-selected={option.value === (value() ?? CLEAR_VALUE)}
                    data-focused={index() === focusedIndex() ? "true" : undefined}
                    data-clear={option.value === CLEAR_VALUE ? "true" : undefined}
                    disabled={option.disabled}
                    onPointerMove={() => focus(index())}
                    onClick={() => select(option)}
                  >
                    <Show
                      when={option.value === CLEAR_VALUE}
                      fallback={
                        <Show
                          when={cssColor(option.color)}
                          fallback={<Show when={option.icon}>{(icon) => <i class={icon()} aria-hidden="true" />}</Show>}
                        >
                          {(color) => <span class="k2b-choice-dot" style={{ "background-color": color() }} aria-hidden="true" />}
                        </Show>
                      }
                    >
                      <Show
                        when={props.placeholderIcon}
                        fallback={<Show when={emptyDot()}>{<span class="k2b-choice-dot" data-empty="true" aria-hidden="true" />}</Show>}
                      >
                        {(icon) => <i class={icon()} aria-hidden="true" />}
                      </Show>
                    </Show>
                    <span>
                      <strong>{option.label}</strong>
                      {optionDescription(option)}
                    </span>
                  </button>
                )}
              </For>
            </div>
          </div>
        </div>,
      )}
    </Field>
  );
}

export default Select;
