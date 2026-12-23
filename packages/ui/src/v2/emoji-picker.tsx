import { isComposingKey } from "@k2b/stdlib/browser";
import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { type EmojiIndex, emojiName, loadEmojiIndex, searchEmoji } from "../inputs/emoji/emoji-index";
import { useLocale } from "../intl/locale";
import { Field, Input } from "./controls";
import { Failed } from "./failed";
import { useReactionMessages } from "./reaction-messages";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";

export type EmojiPickerProps = {
  /** The chosen emoji; the application owns adding it, limits, and any failure to save. */
  onPick: (emoji: string) => void;
};

/** Columns shared with the CSS grid; arrows move one cell or one whole row. */
const columns = 8;

/**
 * A labelled search and a keyboard grid, for a Popover or Dialog. The same English/German emoji data as v1 loads
 * only when this picker mounts. Reactions mounts it on first open; it never downloads data for a closed picker.
 */
export const EmojiPicker = (incoming: EmojiPickerProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useReactionMessages();
  const locale = useLocale();
  const [index, setIndex] = createSignal<EmojiIndex>();
  const [failed, setFailed] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const load = () => {
    setFailed(false);
    void loadEmojiIndex().then(
      (data) => {
        if (!disposed) setIndex(data);
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
  };
  onMount(load);
  const entries = createMemo(() => {
    const data = index();
    return data ? (query().trim() ? searchEmoji(data, query()) : data.entries) : [];
  });
  const rows = createMemo(() => {
    const all = entries();
    return Array.from({ length: Math.ceil(all.length / columns) }, (_, row) => all.slice(row * columns, (row + 1) * columns));
  });
  let search: HTMLInputElement | HTMLTextAreaElement | undefined;
  let grid: HTMLDivElement | undefined;
  const focus = (at: number) => {
    const next = Math.max(0, Math.min(entries().length - 1, at));
    setActive(next);
    const cell = grid?.querySelectorAll<HTMLButtonElement>('[role="gridcell"]')[next];
    cell?.focus({ preventScroll: true });
    cell?.scrollIntoView({ block: "nearest" });
  };
  const keys: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    let next: number | undefined;
    switch (event.key) {
      case "ArrowRight":
        next = active() + (rtl ? -1 : 1);
        break;
      case "ArrowLeft":
        next = active() + (rtl ? 1 : -1);
        break;
      case "ArrowDown":
        next = active() + columns;
        break;
      case "ArrowUp":
        next = active() - columns;
        break;
      case "Home":
        next = Math.floor(active() / columns) * columns;
        break;
      case "End":
        next = Math.floor(active() / columns) * columns + columns - 1;
        break;
      default:
        // Typing while a cell has focus starts (or continues) the search, without making a typeahead of the grid.
        if (event.key.length === 1 && event.key !== " ") {
          event.preventDefault();
          setQuery(query() + event.key);
          setActive(0);
          search?.focus();
        }
        return;
    }
    event.preventDefault();
    focus(next);
  };
  return (
    <div class="k2-emoji" data-k2-part="EmojiPicker">
      <Field label={t().search}>
        <Input
          ref={(element) => {
            search = element;
          }}
          type="search"
          icon="search"
          value={query()}
          autocomplete="off"
          onInput={(value) => {
            setQuery(value);
            setActive(0);
            grid?.scrollTo(0, 0);
          }}
          onKeyDown={(event) => {
            if (isComposingKey(event) || event.altKey || event.ctrlKey || event.metaKey) return;
            if (event.key === "Enter") {
              event.preventDefault();
              const first = entries()[0];
              if (first) props.onPick(first.emoji);
              return;
            }
            if ((event.key === "ArrowDown" || event.key === "ArrowUp") && entries().length) {
              event.preventDefault();
              focus(event.key === "ArrowDown" ? 0 : entries().length - 1);
            }
          }}
        />
      </Field>
      <Show
        when={!failed()}
        fallback={
          <Failed
            text={t().failed}
            onRetry={() => {
              load();
              search?.focus();
            }}
          />
        }
      >
        <Show
          when={index()}
          fallback={
            <div class="k2-emoji-state" role="status">
              {t().loading}
            </div>
          }
        >
          <Show
            when={entries().length}
            fallback={
              <div class="k2-emoji-state" role="status">
                {t().empty}
              </div>
            }
          >
            <div ref={grid} class="k2-emoji-grid" role="grid" aria-label={t().emoji} onKeyDown={keys}>
              <For each={rows()}>
                {(row, rowIndex) => (
                  <div class="k2-emoji-row" role="row">
                    <For each={row}>
                      {(entry, cellIndex) => (
                        <button
                          type="button"
                          class="k2-emoji-cell"
                          role="gridcell"
                          aria-label={emojiName(entry, locale())}
                          data-k2-tip={tipText()}
                          tabIndex={active() === rowIndex() * columns + cellIndex() ? 0 : -1}
                          onFocus={() => setActive(rowIndex() * columns + cellIndex())}
                          onClick={() => props.onPick(entry.emoji)}
                        >
                          {entry.emoji}
                        </button>
                      )}
                    </For>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
};
