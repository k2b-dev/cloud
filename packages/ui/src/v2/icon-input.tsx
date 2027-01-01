import { isComposingKey } from "@k2b/stdlib/browser";
import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { useIconLocale, useIconMessages } from "../inputs/icon-messages";
import { DEFAULT_ICON_GROUPS } from "../inputs/icon-options";
import { searchIconOptions } from "../inputs/icon-search";
import { localizedIconOptions } from "../inputs/icon-texts";
import { revealInScroller } from "../internal/reveal-in-scroller";
import { segmentedGlide } from "../internal/segmented-glide";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { useSegmented } from "./behavior/segmented";
import { Button } from "./button";
import { FieldContext, Input, useField } from "./controls";
import { Icon } from "./icon";
import { usePhone } from "./phone";
import { labelWords, usePickerPanel } from "./picker-panel";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";

export type IconInputProps = {
  /** The chosen class, such as "ti ti-book", or the exact value of a custom option. */
  value?: string | null;
  /** Called with the chosen value or null on clearing. Without this callback the field keeps the choice itself. */
  onChange?: (value: string | null) => void;
  /** An accessible name when the picker stands without a Field or Setting. */
  label?: string;
  /** The form entry, by default the name of the Field or Setting. */
  name?: string;
  /** Keep the value visible, prevent changes and omit it from the form. */
  disabled?: boolean;
  /** Offer to clear the selection. Defaults to true. */
  clearable?: boolean;
  /** Words to show while nothing is chosen. */
  placeholder?: string;
  /** An ungrouped list in place of the catalogue. Give the Tabler name or class in icon, or use the value itself. */
  options?: readonly { value: string; label: string; icon?: string; keywords?: readonly string[] }[];
};

/** The least width of a cell in a panel, in px: the longest name of one word, "Presentation", is 72 px wide and stays whole. */
const CELL = 76;

// Only the glyph needs a bare name. The form and the caller always get the original value.
const iconName = (value: string) => /^(?:ti ti-)?([a-z0-9-]+)$/.exec(value)?.[1] ?? "icons";

/** A single Tabler icon picked from the local catalogue in a popover, or a sheet on the phone. */
export const IconInput = (incoming: IconInputProps) => {
  const props = safeProps(incoming);
  const field = useField();
  const locale = useLocale();
  const iconLocale = useIconLocale();
  const t = useIconMessages();
  const words = useUiMessages();
  const phone = usePhone();
  const initial = props.value ?? null;
  const [own, setOwn] = createSignal(initial);
  const value = () => (props.onChange ? props.value : own()) || "";
  const catalogue = createMemo(() => (props.options ? [] : localizedIconOptions(iconLocale())));
  const selected = createMemo(() => (props.options ?? catalogue()).find((item) => item.value === value()));
  const label = () => selected()?.label ?? (value() || (props.placeholder ?? t().pickIcon));
  const symbol = () => iconName(selected()?.icon ?? (value() || "icons"));
  const valueId = createUniqueId();
  let trigger: HTMLElement | undefined;
  let input: HTMLInputElement | undefined;
  field?.named(() => trigger?.focus());
  const picker = usePickerPanel({
    name: () => labelWords(field?.label) || props.label || t().pickIcon,
    sheet: true,
    class: "k2-icons",
    content: () => (
      <FieldContext.Provider value={undefined}>
        <Picker />
      </FieldContext.Provider>
    ),
  });
  createEffect(() => {
    if (props.disabled) picker.close();
  });
  const choose = (next: string | null) => {
    if (props.disabled || trigger?.matches(":disabled")) return;
    const before = value();
    picker.close();
    setOwn(next);
    props.onChange?.(next);
    // Let the form see only a choice the caller actually kept, as it does with Select.
    queueMicrotask(() => {
      if (!input?.isConnected || input.value === before) return;
      input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  onMount(() => {
    const form = input?.form;
    const reset = (event: Event) => {
      if (!event.defaultPrevented) setOwn(initial);
    };
    form?.addEventListener("reset", reset);
    onCleanup(() => form?.removeEventListener("reset", reset));
  });

  // An explicit filter survives a search and reopening. The initial recommendation is only a starting view.
  const [filter, setFilter] = createSignal<string>();
  const Picker = () => {
    // Chosen once per opening, like the popover's presentation. Leave room for labels on a narrow sheet. In a panel, which
    // has any width, as many as fit: found before the picker is drawn, and until then none.
    const [columns, setColumns] = createSignal(picker.step() ? 0 : phone() ? 4 : 5);
    const rowStyle = () => ({ "grid-template-columns": `repeat(${columns()}, minmax(0, 1fr))` });
    const fit = (head: HTMLElement) => {
      if (!picker.step()) return;
      const width = new ResizeObserver(([entry]) => {
        if (!entry?.contentRect.width) return;
        width.disconnect();
        setColumns(Math.max(1, Math.floor(entry.contentRect.width / CELL)));
      });
      width.observe(head);
      onCleanup(() => width.disconnect());
    };
    const [query, setQuery] = createSignal("");
    const group = () => filter() ?? (query().trim() ? "all" : "recommended");
    const groups = useSegmented(() => ({
      value: group(),
      onValueChange: (next) => next && setFilter(next),
    }));
    const found = createMemo(() => {
      const current = group();
      const entries = props.options ?? (current === "all" ? catalogue() : catalogue().filter((item) => item.groups?.includes(current)));
      if (query().trim()) return searchIconOptions(entries, query(), 50);
      const collator = new Intl.Collator(locale(), { sensitivity: "base" });
      return [...entries].sort((a, b) => collator.compare(a.label, b.label));
    });
    const rows = createMemo(() => {
      const icons = found();
      const across = columns();
      if (!across) return [];
      return Array.from({ length: Math.ceil(icons.length / across) }, (_, index) => icons.slice(index * across, (index + 1) * across));
    });
    let search: HTMLInputElement | HTMLTextAreaElement | undefined;
    let strip: HTMLElement | undefined;
    let grid: HTMLDivElement | undefined;
    const [active, setActive] = createSignal(0);
    const cell = (at: number) => grid?.querySelectorAll<HTMLButtonElement>('[role="gridcell"]')[at];
    const focus = (at: number) => {
      const target = cell(Math.min(Math.max(0, at), found().length - 1));
      target?.focus({ preventScroll: true });
      revealInScroller(grid, target);
    };
    createEffect(() => {
      const entries = found();
      const index = query().trim()
        ? 0
        : Math.max(
            0,
            entries.findIndex((entry) => entry.value === value()),
          );
      setActive(index);
      if (!columns()) return;
      if (grid) grid.scrollTop = 0;
      revealInScroller(grid, cell(index));
    });
    createEffect(() => {
      group();
      revealInScroller(strip, strip?.querySelector<HTMLElement>('[aria-checked="true"]') ?? undefined);
    });

    const gridKeys: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (event) => {
      if (isComposingKey(event) || event.altKey || event.metaKey) return;
      const at = active();
      const across = columns();
      const row = Math.floor(at / across) * across;
      const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
      let next: number;
      switch (event.key) {
        case "ArrowLeft":
          next = at + (rtl ? 1 : -1);
          break;
        case "ArrowRight":
          next = at + (rtl ? -1 : 1);
          break;
        case "ArrowDown":
          next = at + across;
          break;
        case "ArrowUp":
          next = at - across;
          break;
        case "Home":
          next = event.ctrlKey ? 0 : row;
          break;
        case "End":
          next = event.ctrlKey ? found().length - 1 : row + across - 1;
          break;
        default:
          if (event.key.length === 1 && event.key !== " " && !event.ctrlKey) {
            event.preventDefault();
            setQuery(query() + event.key);
            search?.focus({ preventScroll: true });
          }
          return;
      }
      event.preventDefault();
      focus(next);
    };
    return (
      <>
        <Show when={!picker.step()}>
          <picker.Title class="k2-pop-title k2-hidden-text">{t().pickIcon}</picker.Title>
        </Show>
        <div class="k2-icons-head" ref={fit}>
          <Input
            ref={(element) => {
              search = element;
            }}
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
                const option = found()[active()];
                if (option) choose(option.value);
              }
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                focus(event.key === "ArrowDown" ? active() : found().length - 1);
              }
            }}
          />
          {/* in a panel the way back closes it */}
          <Show when={!picker.step()}>
            <picker.Close class="k2-btn" data-variant="ghost" data-icon-only="" aria-label={words().close} data-k2-tip={tipText()}>
              <Icon name="x" />
            </picker.Close>
          </Show>
        </div>
        <Show when={!props.options}>
          <groups.Root
            ref={(element) => {
              strip = element;
              segmentedGlide(element);
            }}
            class="k2-seg k2-icons-groups"
            aria-label={t().filterIcons}
          >
            <For each={["all", ...DEFAULT_ICON_GROUPS.map(({ value }) => value)] as const}>
              {(id) => (
                <groups.Item
                  class="k2-seg-item"
                  value={id}
                  onClick={() => setFilter(id)}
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
        <Show
          when={found().length}
          fallback={
            <div class="k2-icons-grid k2-t-meta" role="status">
              {words().noResults}
            </div>
          }
        >
          <div class="k2-hidden-text" role="status">
            {words().searchMatches({ count: found().length })}
          </div>
          <div ref={grid} class="k2-icons-grid" role="grid" aria-label={words().searchResults} onKeyDown={gridKeys}>
            <For each={rows()}>
              {(row, rowIndex) => (
                <div class="k2-icons-row" role="row" style={rowStyle()}>
                  <For each={row}>
                    {(option, columnIndex) => {
                      const index = () => rowIndex() * columns() + columnIndex();
                      return (
                        <button
                          class="k2-icons-cell"
                          type="button"
                          role="gridcell"
                          aria-selected={value() === option.value}
                          data-k2-tip={tipText(option.label)}
                          tabIndex={active() === index() ? 0 : -1}
                          onFocus={() => setActive(index())}
                          onClick={() => choose(option.value)}
                        >
                          <Icon name={iconName(option.icon ?? option.value)} />
                          <span>{option.label}</span>
                          <Show when={value() === option.value}>
                            <Icon name="check" />
                          </Show>
                        </button>
                      );
                    }}
                  </For>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={value()}>
          <div class="k2-icons-choice">
            <Icon name={symbol()} />
            <span class="k2-input-value">{label()}</span>
            <Show when={props.clearable !== false}>
              <Button variant="ghost" onClick={() => choose(null)}>
                {words().clearSelection}
              </Button>
            </Show>
          </div>
        </Show>
      </>
    );
  };
  return (
    <>
      <picker.Trigger
        ref={(element) => {
          trigger = element;
        }}
        class="k2-input"
        data-k2-part="IconInput"
        data-select=""
        data-disabled={props.disabled ? "" : undefined}
        data-invalid={field?.invalid ? "" : undefined}
        disabled={props.disabled}
        aria-labelledby={field?.label ? `${field.label} ${valueId}` : undefined}
        aria-label={field?.label ? undefined : [props.label ?? (value() && t().pickIcon), label()].filter(Boolean).join(" ")}
        aria-describedby={[field?.required && `${valueId}-required`, field?.described].filter(Boolean).join(" ") || undefined}
        aria-invalid={field?.invalid ? "true" : undefined}
        onKeyDown={(event: KeyboardEvent) => {
          if (isComposingKey(event) || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          trigger?.click();
        }}
      >
        <Icon name={symbol()} />
        <span class="k2-input-value" id={valueId} data-placeholder={value() ? undefined : ""}>
          {label()}
        </span>
        <Icon name="chevron-down" />
      </picker.Trigger>
      <Show when={field?.required}>
        <span class="k2-hidden-text" id={`${valueId}-required`}>
          {words().required}
        </span>
      </Show>
      <input
        ref={(element) => {
          input = element;
          // A native reset must keep the caller's current value, or restore our initial choice.
          createRenderEffect(() => {
            element.defaultValue = props.onChange ? value() : (initial ?? "");
          });
        }}
        type={field?.required ? "text" : "hidden"}
        class="k2-hidden-text"
        tabIndex={-1}
        aria-hidden="true"
        autocomplete="off"
        name={props.name ?? field?.name}
        required={field?.required}
        disabled={props.disabled}
        value={value()}
        onFocus={() => trigger?.focus()}
      />
      <picker.Panel />
    </>
  );
};
