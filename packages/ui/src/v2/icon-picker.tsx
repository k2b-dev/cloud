import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, For, Index, type JSX, on, onCleanup, onMount, Show, type Signal } from "solid-js";
import { ICON_GROUPS } from "../icons/icon-list";
import { searchIconNames, searchIcons } from "../icons/icon-search";
import { iconSuggestion, iconSuggestions, iconWords } from "../icons/icon-suggestions";
import { useIconLocale, useIconMessages } from "../inputs/icon-messages";
import { revealInScroller } from "../internal/reveal-in-scroller";
import { segmentedGlide } from "../internal/segmented-glide";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { replaced } from "./behavior/presses";
import { useSegmented } from "./behavior/segmented";
import { FieldContext, Input } from "./controls";
import { Failed } from "./failed";
import { Icon } from "./icon";
import { useIconPickerMessages } from "./icon-picker-messages";
import { usePhone } from "./phone";
import { PickerStep } from "./picker-panel";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";

export type IconPickerProps = {
  /** The chosen class, such as "ti ti-book". */
  value?: string | null;
  /** The class of the icon a person chose. */
  onPick: (value: string) => void;
  /** The classes this person chose last, the newest first. One line of them stands above the suggestions; the application stores them. */
  recent?: readonly string[];
};

export type IconChoice = { value: string; label: string; icon?: string; keywords?: readonly string[] };

/** The least width of a cell, in px: the longest name of one word, "Presentation", is 72 px wide and stays whole. */
const CELL = 76;
/** The height of a row, as `.k2-icons-cell` has it. */
const ROW = 64;
/** How many of the other icons a search shows below the suggestions. */
const MORE = 100;

/** The bare name in a class or a name; undefined for anything else. */
const bareName = (value: string) => /^(?:ti ti-)?([a-z0-9-]+)$/.exec(value)?.[1];
/** Only the glyph needs a bare name. A value that names no icon shows the general sign. */
export const iconName = (value: string) => bareName(value) ?? "icons";
/** The icon a value means, with its name in the language of the page; also one outside the suggestions or unknown to the font. */
export const iconOf = (value: string, locale: string): IconChoice => {
  const name = bareName(value);
  if (!name) return { value, label: value };
  const own = `ti ti-${name}`;
  return iconSuggestion(own, locale) ?? { value: own, label: iconWords(own) };
};

type All = typeof import("./icon-all");
let loading: Promise<All> | undefined;
/** The names of all icons and the rows that draw them, a chunk of its own. A failed load can be tried again. */
const loadAll = () => {
  loading ??= import("./icon-all").catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
};

/** A row of the grid: the place of its first icon, and how many it has. Every section starts a row, so rows may be short. */
type Line = { start: number; size: number };
const linesOf = (count: number, columns: number, start = 0): Line[] =>
  columns
    ? Array.from({ length: Math.ceil(count / columns) }, (_, row) => ({
        start: start + row * columns,
        size: Math.min(columns, count - row * columns),
      }))
    : [];

/** The place a person stands at in a grid of icons, and the keys that move it. */
const useIconGrid = (options: {
  lines: () => readonly Line[];
  /** Brings a row into view that may not be drawn yet. */
  showRow?: (row: number) => void;
  /** A letter typed in the grid goes on in the search. */
  type: (letter: string) => void;
}) => {
  const [active, setActive] = createSignal(0);
  let scroller: HTMLElement | undefined;
  const last = () => {
    const line = options.lines().at(-1);
    return line ? line.start + line.size - 1 : 0;
  };
  const rowOf = (at: number) => options.lines().findIndex((line) => at < line.start + line.size);
  /** The cell at this place, brought into view. */
  const show = (at: number) => {
    options.showRow?.(rowOf(at));
    const cell = scroller?.querySelector<HTMLButtonElement>(`[data-at="${at}"]`) ?? undefined;
    revealInScroller(scroller, cell);
    return cell;
  };
  const focus = (at: number) => show(Math.min(Math.max(0, at), last()))?.focus({ preventScroll: true });
  /** The same column some rows further; past the last row its last icon, past the first its first. */
  const across = (at: number, by: number) => {
    const lines = options.lines();
    const row = rowOf(at);
    const target = Math.min(Math.max(0, row + by), lines.length - 1);
    if (target === row) return by > 0 ? last() : 0;
    return lines[target]!.start + Math.min(at - lines[row]!.start, lines[target]!.size - 1);
  };
  const keys: JSX.EventHandler<HTMLElement, KeyboardEvent> = (event) => {
    if (isComposingKey(event) || event.altKey || event.metaKey) return;
    const at = active();
    const line = options.lines()[rowOf(at)];
    if (!line) return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const page = Math.max(1, Math.floor((scroller?.clientHeight ?? 0) / ROW) - 1);
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
        next = at + (rtl ? 1 : -1);
        break;
      case "ArrowRight":
        next = at + (rtl ? -1 : 1);
        break;
      case "ArrowDown":
        next = across(at, 1);
        break;
      case "ArrowUp":
        next = across(at, -1);
        break;
      case "PageDown":
        next = across(at, page);
        break;
      case "PageUp":
        next = across(at, -page);
        break;
      case "Home":
        next = event.ctrlKey ? 0 : line.start;
        break;
      case "End":
        next = event.ctrlKey ? last() : line.start + line.size - 1;
        break;
      default:
        if (event.key.length === 1 && event.key !== " " && !event.ctrlKey) {
          event.preventDefault();
          options.type(event.key);
        }
        return;
    }
    event.preventDefault();
    focus(next);
  };
  return {
    active,
    setActive,
    show,
    focus,
    last,
    keys,
    scroller: () => scroller,
    ref: (element: HTMLElement) => {
      scroller = element;
    },
  };
};
type IconGrid = ReturnType<typeof useIconGrid>;

/** The search, the groups and the grid, for the panel of an `IconInput` and for a panel of an application's own. */
export const IconPickerBody = (
  props: IconPickerProps & {
    /** The group a person chose. It outlives the body, so the next opening shows it again. */
    filter: Signal<string | undefined>;
    /** A list in place of the shared one. */
    options?: readonly IconChoice[];
    /** As many icons beside each other as fit: the panel has any width. Otherwise five, and four on the phone. */
    fit?: boolean;
    /** Escape clears the search before the panel of an application hears it. The popover of a field closes at once. */
    clears?: boolean;
    /** What stands after the search, such as the button that closes the panel. */
    end?: () => JSX.Element;
    /** What stands at the bottom, such as the chosen icon. */
    bottom?: () => JSX.Element;
  },
) => {
  const locale = useLocale();
  const language = useIconLocale();
  const t = useIconMessages();
  const own = useIconPickerMessages();
  const words = useUiMessages();
  const phone = usePhone();
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const collator = createMemo(() => new Intl.Collator(locale(), { sensitivity: "base" }));
  const byLabel = (left: string, right: string) => collator().compare(left, right);

  // Chosen once per opening, like the popover's presentation. Where the panel has any width, as many as fit: found before
  // the picker is drawn, and until then none.
  const [columns, setColumns] = createSignal(props.fit ? 0 : phone() ? 4 : 5);
  const measure = (head: HTMLElement) => {
    if (!props.fit) return;
    const width = new ResizeObserver(([entry]) => {
      // out of sight, such as behind all icons, it has no width
      if (entry?.contentRect.width) setColumns(Math.max(1, Math.floor(entry.contentRect.width / CELL)));
    });
    width.observe(head);
    onCleanup(() => width.disconnect());
  };

  const [filter, setFilter] = props.filter;
  const [query, setQuery] = createSignal("");
  const text = createMemo(() => query().trim());
  const group = () => filter() ?? (text() ? "all" : "recommended");
  /** The panel may close or its icons change, so a second press in the same place must not take what comes there. */
  const pick = (value: string) => {
    replaced();
    props.onPick(value);
  };
  const chosen = () => (props.options ? props.value : props.value && iconOf(props.value, language()).value) || undefined;

  // The names of all icons come once the picker is open: the suggestions stand there already, and a page whose picker
  // stays closed never loads them.
  const [all, setAll] = createSignal<All>();
  const [failed, setFailed] = createSignal(false);
  let gone = false;
  onCleanup(() => {
    gone = true;
  });
  const load = () => {
    setFailed(false);
    loadAll().then(
      (loaded) => !gone && setAll(loaded),
      () => !gone && setFailed(true),
    );
  };
  onMount(() => !props.options && load());

  /** The list, or the group of it, that holds the query; all of it in the order of the names without one. */
  const suggestions = createMemo(() => {
    const entries =
      props.options ??
      (group() === "all" ? iconSuggestions(language()) : iconSuggestions(language()).filter((item) => item.groups.includes(group())));
    return text() ? searchIcons<IconChoice>(entries, text(), byLabel) : [...entries].sort((a, b) => byLabel(a.label, b.label));
  });
  /** All other icons whose name holds the query: after the suggestions, whose order does not change when they arrive. */
  const others = createMemo((): IconChoice[] => {
    const names = all()?.iconNames();
    if (!names || !text()) return [];
    const suggested = new Set(iconSuggestions(language()).map((item) => item.value));
    return searchIconNames(names, text())
      .map((name) => `ti ti-${name}`)
      .filter((value) => !suggested.has(value))
      .map((value) => ({ value, label: iconWords(value) }));
  });

  const Search = (view: { grid: IconGrid; found: (at: number) => IconChoice | undefined; ref: (search: HTMLElement) => void }) => (
    <div class="k2-icons-head" ref={measure}>
      <Input
        ref={view.ref}
        type="search"
        icon="search"
        label={words().searchLabel}
        placeholder={words().search}
        autocomplete="off"
        value={query()}
        onInput={setQuery}
        onKeyDown={(event) => {
          if (isComposingKey(event) || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "Enter") {
            event.preventDefault();
            // still held down since it opened the picker
            if (event.repeat) return;
            const option = view.found(view.grid.active());
            if (option) pick(option.value);
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            view.grid.focus(event.key === "ArrowDown" ? view.grid.active() : view.grid.last());
          }
        }}
      />
      {props.end?.()}
    </div>
  );
  /** One row. Its buttons stay while their icons change, so a list that grows or changes never takes the focus away. */
  const Row = (row: { grid: IconGrid; items: readonly IconChoice[]; start: number; index?: number }) => (
    <div
      class="k2-icons-row"
      role="row"
      style={{ "grid-template-columns": `repeat(${columns()}, minmax(0, 1fr))` }}
      data-virtual-index={row.index}
      aria-rowindex={row.index === undefined ? undefined : row.index + 1}
    >
      <Index each={row.items}>
        {(option, column) => {
          const at = () => row.start + column;
          const selected = () => chosen() === option().value;
          return (
            <button
              class="k2-icons-cell"
              type="button"
              role="gridcell"
              data-at={at()}
              aria-selected={selected()}
              data-k2-tip={tipText(option().label)}
              tabIndex={row.grid.active() === at() ? 0 : -1}
              onFocus={() => row.grid.setActive(at())}
              onClick={() => pick(option().value)}
            >
              <Icon name={iconName(option().icon ?? option().value)} />
              <span>{option().label}</span>
              <Show when={selected()}>
                <Icon name="check" />
              </Show>
            </button>
          );
        }}
      </Index>
    </div>
  );
  /** The rows of a section that stands in the page as a whole. */
  const Rows = (section: { grid: IconGrid; items: readonly IconChoice[]; start: number }) => (
    <Index each={linesOf(section.items.length, columns(), section.start)}>
      {(line) => (
        <Row
          grid={section.grid}
          items={section.items.slice(line().start - section.start, line().start - section.start + line().size)}
          start={line().start}
        />
      )}
    </Index>
  );
  /** What stands below the icons while the others are missing. */
  const Missing = (view: { grid: IconGrid }) => (
    <Show
      when={failed()}
      fallback={
        <p class="k2-icons-note" role="status">
          {own().iconsLoading}
        </p>
      }
    >
      <Failed
        quiet
        text={own().iconsFailed}
        onRetry={() => {
          replaced();
          // the pressed button goes, and a popover closes when the focus is lost
          view.grid.scroller()?.focus({ preventScroll: true });
          load();
        }}
      />
    </Show>
  );
  const Empty = (view: { text: string }) => (
    <p class="k2-icons-note" role="status">
      {view.text}
    </p>
  );
  /** Says to a screen reader how many there are, and nothing where a message says that there are none. */
  const Count = (view: { count: number }) => (
    <div class="k2-hidden-text" role="status">
      {view.count ? words().searchMatches({ count: view.count }) : ""}
    </div>
  );

  // the suggestions
  let search: HTMLElement | undefined;
  let strip: HTMLElement | undefined;
  /** Listens on the parts themselves, wherever a person went from the search: a panel hears Escape before the document. */
  const clears = (element: HTMLElement) => {
    if (!props.clears) return;
    const clear = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isComposingKey(event) || !query()) return;
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      search?.focus({ preventScroll: true });
    };
    element.addEventListener("keydown", clear);
    onCleanup(() => element.removeEventListener("keydown", clear));
  };
  const recent = createMemo(() =>
    props.options || text() || group() !== "recommended"
      ? []
      : (props.recent ?? []).slice(0, columns()).map((value) => iconOf(value, language())),
  );
  /** Whether the search goes on in all other icons: not in a list of its own and not in one group. */
  const wide = () => !props.options && !!text() && group() === "all";
  const more = createMemo(() => (wide() ? others().slice(0, MORE) : []));
  const found = (at: number) => [...recent(), ...suggestions(), ...more()][at];
  const grid = useIconGrid({
    lines: createMemo(() => [
      ...linesOf(recent().length, columns()),
      ...linesOf(suggestions().length, columns(), recent().length),
      ...linesOf(more().length, columns(), recent().length + suggestions().length),
    ]),
    type: (letter) => {
      setQuery(query() + letter);
      search?.focus({ preventScroll: true });
    },
  });
  /** Shows the chosen icon, or the first. The other icons join below later, so what a person looks at stays where it is. */
  const begin = () => {
    const at = text()
      ? 0
      : Math.max(
          0,
          [...recent(), ...suggestions()].findIndex((item) => item.value === chosen()),
        );
    grid.setActive(at);
    const scroller = grid.scroller();
    if (scroller) scroller.scrollTop = 0;
    grid.show(at);
  };
  createEffect(on(() => [text(), group(), columns(), language(), props.options], begin));
  createEffect(on(group, () => revealInScroller(strip, strip?.querySelector<HTMLElement>('[aria-checked="true"]') ?? undefined)));
  const groups = useSegmented(() => ({ value: group(), onValueChange: (next) => next && setFilter(next) }));

  // all icons, a step that takes the place of the suggestions
  const [step, setStep] = createSignal<HTMLElement>();
  let allButton: HTMLButtonElement | undefined;
  let leave: (() => void) | undefined;
  /** Where the suggestions stood when all icons took their place. */
  let left = { text: "", top: 0, strip: 0 };
  const open = () => {
    left = { text: text(), top: grid.scroller()?.scrollTop ?? 0, strip: strip?.scrollLeft ?? 0 };
    setStep(allButton);
  };
  const back = () => {
    leave?.();
    leave = undefined;
    setStep(undefined);
    if (strip) strip.scrollLeft = left.strip;
    const scroller = grid.scroller();
    // out of sight a list keeps no place, and a search that changed there begins at its top
    if (text() !== left.text) begin();
    else if (scroller) scroller.scrollTop = left.top;
  };
  /** A panel of an application may close at Escape before the step hears it. */
  const escapes = (element: HTMLElement) => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isComposingKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      back();
    };
    element.addEventListener("keydown", escape);
    onCleanup(() => element.removeEventListener("keydown", escape));
  };
  const AllIcons = () => {
    let search: HTMLElement | undefined;
    let showRow: ((row: number) => void) | undefined;
    const items = createMemo((): readonly IconChoice[] => {
      if (!text()) return (all()?.iconNames() ?? []).map((name) => iconOf(name, language()));
      return [...searchIcons<IconChoice>(iconSuggestions(language()), text(), byLabel), ...others()];
    });
    const lines = createMemo(() => linesOf(items().length, columns()));
    const grid = useIconGrid({
      lines,
      showRow: (row) => showRow?.(row),
      type: (letter) => {
        setQuery(query() + letter);
        search?.focus({ preventScroll: true });
      },
    });
    const begin = () => {
      const at = text()
        ? 0
        : Math.max(
            0,
            items().findIndex((item) => item.value === chosen()),
          );
      grid.setActive(at);
      const scroller = grid.scroller();
      if (scroller) scroller.scrollTop = 0;
      if (items().length) grid.show(at);
    };
    createEffect(on([text, columns], begin));
    // the rows that stood there until the names came go, and with them the focus
    let waited = false;
    const wait = (element: HTMLElement) =>
      onCleanup(() => {
        if (!element.contains(document.activeElement)) return;
        waited = true;
        grid.scroller()?.focus({ preventScroll: true });
      });
    return (
      <>
        <Search
          grid={grid}
          found={(at) => items()[at]}
          ref={(element) => {
            search = element;
          }}
        />
        <Count count={items().length} />
        <div class="k2-icons-grid" ref={grid.ref} tabIndex={-1}>
          <div role="grid" aria-label={own().allIcons} aria-rowcount={lines().length} onKeyDown={grid.keys}>
            <Show
              when={all()}
              fallback={
                <div role="rowgroup" ref={wait}>
                  <Rows grid={grid} items={items()} start={0} />
                </div>
              }
            >
              {(loaded) => {
                const Drawn = loaded().IconRows;
                return (
                  <Drawn
                    count={lines().length}
                    row={(index) => (
                      <Show when={lines()[index]}>
                        {(line) => (
                          <Row
                            grid={grid}
                            items={items().slice(line().start, line().start + line().size)}
                            start={line().start}
                            index={index}
                          />
                        )}
                      </Show>
                    )}
                    show={(show) => {
                      showRow = show;
                      if (!show) return;
                      // without a search the list begins once its rows are there; a search keeps the place a person has in it
                      if (!text()) begin();
                      else if (waited && document.activeElement === grid.scroller()) grid.focus(grid.active());
                    }}
                  />
                );
              }}
            </Show>
          </div>
          <Show when={!all()}>
            <Missing grid={grid} />
          </Show>
          <Show when={all() && !items().length}>
            <Empty text={own().noIcons} />
          </Show>
        </div>
        {props.bottom?.()}
      </>
    );
  };

  return (
    <>
      <Search
        grid={grid}
        found={found}
        ref={(element) => {
          search = element;
          clears(element);
        }}
      />
      <Show when={!props.options}>
        <groups.Root
          ref={(element) => {
            strip = element;
            clears(element);
            segmentedGlide(element);
          }}
          class="k2-seg k2-icons-groups"
          aria-label={t().filterIcons}
        >
          <For each={["all", ...ICON_GROUPS] as const}>
            {(id) => (
              <groups.Item
                class="k2-seg-item"
                value={id}
                onClick={() => {
                  // the bar scrolls the chosen group into sight, and another one comes under the pointer
                  replaced();
                  setFilter(id);
                }}
                onKeyDown={(event: KeyboardEvent) => {
                  // Enter must never send the surrounding form from a filter.
                  if (event.key !== "Home" && event.key !== "End" && event.key !== "Enter") return;
                  event.preventDefault();
                  const items = strip?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
                  const target =
                    event.key === "Enter" ? event.currentTarget : event.key === "Home" ? items?.[0] : items?.[items.length - 1];
                  if (target instanceof HTMLButtonElement) {
                    target.focus();
                    target.click();
                  }
                }}
              >
                {id === "all" ? words().all : t()[id]}
              </groups.Item>
            )}
          </For>
        </groups.Root>
      </Show>
      <Count count={suggestions().length + (wide() ? others().length : 0)} />
      <div
        class="k2-icons-grid"
        ref={(element) => {
          grid.ref(element);
          clears(element);
        }}
        tabIndex={-1}
      >
        <div role="grid" aria-label={words().searchResults} onKeyDown={grid.keys}>
          <Show when={recent().length}>
            <div role="rowgroup" aria-label={own().recentIcons}>
              <div class="k2-icons-title" aria-hidden="true">
                {own().recentIcons}
              </div>
              <Rows grid={grid} items={recent()} start={0} />
            </div>
          </Show>
          <Show when={suggestions().length}>
            <div role="rowgroup" aria-label={recent().length ? t().recommended : undefined}>
              <Show when={recent().length}>
                <div class="k2-icons-title" aria-hidden="true">
                  {t().recommended}
                </div>
              </Show>
              <Rows grid={grid} items={suggestions()} start={recent().length} />
            </div>
          </Show>
          <Show when={more().length}>
            <div role="rowgroup" aria-label={own().moreIcons({ count: number(others().length) })}>
              <div class="k2-icons-title" aria-hidden="true">
                {own().moreIcons({ count: number(others().length) })}
              </div>
              <Rows grid={grid} items={more()} start={recent().length + suggestions().length} />
            </div>
          </Show>
        </div>
        <Show when={more().length < others().length && more().length}>
          <p class="k2-icons-note">{own().iconsCut({ shown: number(more().length), total: number(others().length) })}</p>
        </Show>
        <Show when={wide() && !all()}>
          <Missing grid={grid} />
        </Show>
        <Show when={text() && !suggestions().length && (wide() ? all() && !others().length : true)}>
          <Empty text={wide() ? own().noIcons : words().noResults} />
        </Show>
      </div>
      <Show when={!props.options}>
        <button
          ref={(element) => {
            allButton = element;
            clears(element);
          }}
          type="button"
          class="k2-mi k2-icons-more"
          onClick={open}
        >
          <span class="k2-mi-label">{own().allIcons}</span>
          <Icon name="chevron-right" />
        </button>
      </Show>
      {props.bottom?.()}
      <Show when={step()}>
        {(button) => (
          <PickerStep
            button={button()}
            surface={button().closest<HTMLElement>(".k2-icons, .k2-icons-picker") ?? undefined}
            name={own().allIcons}
            backLabel={own().backToSuggestions}
            class="k2-icons k2-icons-all"
            fill
            ref={escapes}
            back={back}
            shown={(next) => {
              leave = next;
            }}
          >
            <AllIcons />
          </PickerStep>
        )}
      </Show>
    </>
  );
};

/**
 * A choice of one icon for a panel of your own, such as a tab beside an `EmojiPicker`. In a form or a settings row use
 * `IconInput`, which brings its panel. Both show the same icons.
 */
export const IconPicker = (incoming: IconPickerProps) => {
  const props = safeProps(incoming);
  const filter = createSignal<string>();
  return (
    <div class="k2-icons-picker" data-k2-part="IconPicker">
      <FieldContext.Provider value={undefined}>
        <IconPickerBody value={props.value} onPick={props.onPick} recent={props.recent} filter={filter} fit clears />
      </FieldContext.Provider>
    </div>
  );
};
