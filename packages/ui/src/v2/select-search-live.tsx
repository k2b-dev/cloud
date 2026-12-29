/**
 * The behaviour of a searching `Select`: its list, the search behind it, the keys and the position, on the ui-sdk core.
 * `SelectSearch` draws the same field until this is loaded, so a page with fields carries none of it in its first
 * bundle.
 */
import { isComposingKey } from "@k2b/stdlib/browser";
import { batch, createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { useUiMessages } from "../intl/messages";
import { announce } from "./announce";
import { type ChoiceItem, useCombobox } from "./behavior/select";
import { useControlMessages } from "./control-messages";
import type { SelectOption } from "./controls";
import { type LookupLoad, useLookupSearch } from "./lookup-search";
import { Icon } from "./marks";
import { optionMatches } from "./option-match";
import { watchPresses } from "./second-press";
import { isSearched, type SearchCarry, SearchField, type SearchModel } from "./select-search-field";
import { choiceOf, describedBy, hasFace, OptionBody, optionOf } from "./select-values";

/** What the open list shows. */
type View =
  | { kind: "list"; options: readonly SelectOption[]; more: boolean }
  | { kind: "none" }
  | { kind: "failed" }
  | { kind: "loading" }
  | { kind: "short" };

/**
 * Where the list opens. Core knows the window only, and a dialog's or a pane's own bar stands over the place its fields
 * scroll in: a list below the last field would cover it. So the room counts inside the scrolling place, once per
 * opening, and the list never changes its side under a person's hand. A place too small for a list on both sides leaves
 * the choice to core.
 */
const sideOf = (box: HTMLElement | undefined, wanted: number): "top" | undefined => {
  let place = box?.parentElement;
  while (place && !/auto|scroll/.test(getComputedStyle(place).overflowY)) place = place.parentElement;
  if (!box || !place || place === document.body || place === document.documentElement) return undefined;
  const [field, room] = [box.getBoundingClientRect(), place.getBoundingClientRect()];
  // what an on-screen keyboard leaves of the window
  const screen = window.visualViewport;
  const top = screen?.offsetTop ?? 0;
  const above = field.top - Math.max(room.top, top);
  const below = Math.min(room.bottom, top + (screen?.height ?? window.innerHeight)) - field.bottom;
  return below < wanted && above > below && above >= 120 ? "top" : undefined;
};

const nothing: LookupLoad = async () => ({ items: [] });

export const SelectSearchLive = (props: { model: SearchModel; carry: SearchCarry; picker?: boolean }) => {
  const { model, carry, picker } = props;
  const { select, field, values } = model;
  const t = useControlMessages();
  const words = useUiMessages();
  const many = select.multiple === true;
  const remote = select.load !== undefined;
  /** What `load` brings is there from the first page on, without a letter: a Picker, or a list that opens with the focus. */
  const paged = remote && !isSearched(select);
  const listed = picker || paged;
  // a list the page has is there to look through; a search shows its best matches
  const limit = () => Math.min(Math.max(select.limit ?? (remote ? 8 : 50), 1), 50);
  const least = () => (!listed && select.load ? Math.max(select.minChars ?? 1, 1) : 0);
  const found = useLookupSearch({
    load: () => select.load ?? nothing,
    // one more than the list shows, so it knows whether more match
    limit: () => Math.min(limit() + 1, 50),
    minChars: least,
    onItems: model.remember,
  });
  const [open, setOpen] = createSignal(false);
  const [side, setSide] = createSignal<"top">();
  let frame: HTMLElement | undefined;
  // the text a person types; while there is none the field shows what is chosen
  const [draft, setDraft] = createSignal<string>();
  const text = () => (draft() ?? "").trim();
  const [begins, setBegins] = createSignal<readonly string[]>([]);
  /** The list begins with these, the newest first as in the field; they keep their places until it starts over. */
  const begin = (chosen: readonly string[]) => select.oneLine && setBegins(chosen.toReversed());
  const searching = () => remote && (found.phase() === "waiting" || found.phase() === "loading");

  const settled = (options: readonly SelectOption[], more: boolean): View => {
    // a field of one line has no chips: its list begins with what was chosen when it opened, as far as it has a name
    const first = text() ? [] : begins().filter(model.named).map(model.entry);
    const rest = options.filter((option) => !first.some(({ value }) => value === option.value)).slice(0, limit());
    return first.length || rest.length ? { kind: "list", options: [...first, ...rest], more } : { kind: "none" };
  };
  const matches = createMemo(() => (select.options ?? []).map(optionOf).filter((option) => optionMatches(option, text())));
  // The last answer stays while the next search waits and loads, until its placeholders show. A list that opens starts
  // with nothing: what an earlier search found is no answer to this one.
  let fresh = true;
  // A field of one line chooses who gets into a chat. Its rows stay while a press is on one, and after a choice the
  // second press of a double click takes nobody. Enter takes only what typing or the keys marked (`pointerMarks`).
  const presses = select.oneLine ? watchPresses() : undefined;
  const view = createMemo<View | undefined>((before) => {
    if (!open() || presses?.held()) return before;
    if (!remote) return settled(matches(), matches().length > limit());
    if (text().length < least()) {
      // the line that asks for more letters stays until the first answer
      fresh = false;
      return { kind: "short" };
    }
    const phase = found.phase();
    if (phase === "error" || phase === "done") {
      fresh = false;
      if (phase === "error") return { kind: "failed" };
      const items = found.items();
      return settled(items.map(choiceOf), items.length > limit() || items.length >= 50);
    }
    if (found.slow() || (listed && fresh)) return { kind: "loading" };
    return fresh ? undefined : before;
  });
  const shown = () => {
    const now = view();
    return now?.kind === "list" ? now : undefined;
  };
  const options = createMemo(() => shown()?.options ?? []);
  createEffect(on(options, () => presses?.changed()));
  // An option that stays keeps its item, and with it its row: a press is not lost when an answer comes before it ends.
  const items = createMemo(
    (before: ChoiceItem[]) =>
      options().map(
        ({ value, label, disabled }) =>
          before.find((item) => item.value === value && item.label === label && item.disabled === disabled) ?? { value, label, disabled },
      ),
    [],
  );
  // one option with an icon gives every option its place, so the words of the list stand on one edge
  const room = () => options().some((option) => hasFace(option) && !option.face);

  /** As high as the list can get (its rows and its edge, at most 320 px): what a search finds is not known yet. */
  const height = () => Math.min((remote ? limit() : Math.min(Math.max(matches().length, 1), limit())) * 36 + 12, 320);
  /** Where the arrows go on after Enter took a row of a field of one line, and nothing is marked any more. */
  let goOn: string | null = null;
  const start = () => {
    // a field that searches opens with the first letter: focus, a press and the arrows open nothing
    if (open() || select.disabled || (!listed && remote && !text())) return;
    fresh = true;
    goOn = null;
    if (listed && remote && !text()) found.run("");
    if (!picker) setSide(sideOf(frame, height()));
    begin(values());
    setOpen(true);
    // typing takes the place of the chosen value
    const input = model.input();
    if (!many && draft() === undefined && input && document.activeElement === input) input.select();
  };
  // closes the list and forgets what was typed: the field shows what is chosen
  const end = () =>
    batch(() => {
      setOpen(false);
      setDraft(undefined);
      presses?.forget();
      presses?.free();
      if (remote) found.reset();
    });
  model.onReset(end);
  // An on-screen keyboard comes after the focus that opened the list, and takes room the list counted on.
  createEffect(() => {
    const screen = window.visualViewport;
    if (picker || !select.openOnFocus || !open() || !screen) return;
    const again = () => setSide(sideOf(frame, height()));
    screen.addEventListener("resize", again);
    onCleanup(() => screen.removeEventListener("resize", again));
  });
  createEffect(() => {
    if (select.disabled) end();
  });

  const labelOf = (value: string) => untrack(() => model.entry(value).label);
  const taken = (next: readonly string[], reason: string | undefined) => {
    const before = values();
    // Announce a toggle even when the list stays open.
    const tell = (now: readonly string[]) => {
      if (!(remote || picker) || !many || reason !== "item-press") return;
      const added = now.find((value) => !before.includes(value));
      const gone = before.find((value) => !now.includes(value));
      if (added !== undefined) announce(t().valueAdded({ label: labelOf(added) }));
      else if (gone !== undefined) announce(t().valueRemoved({ label: labelOf(gone) }));
    };
    if (!select.oneLine) tell(next);
    // only a press or Enter on an option takes it, and only Backspace takes a chip; emptied text chooses nothing
    if (reason === "item-press" || (reason === "remove-press" && !select.oneLine)) model.choose(next);
    // a field of a form says what it holds now: nothing where the page took no more
    if (select.oneLine) tell(values());
    // A list that stays open returns to the first page. Other remote searches close with their answer.
    if ((picker || (paged && many)) && reason === "item-press") {
      if (text()) presses?.changes();
      const over = text() !== "" && remote;
      goOn = over ? null : combo.marked();
      if (over) {
        begin(next);
        found.run("");
      }
      // Nothing is marked once the list starts over, and in a field of one line after any choice: a second Enter changes nothing.
      if (!picker && (over || select.oneLine)) combo.highlight(null);
      setDraft(undefined);
      model.input()?.focus({ preventScroll: true });
    } else if (remote && reason === "item-press") end();
  };
  /** The quiet line of the list. */
  const note = () => {
    const now = view();
    if (now?.kind === "none") return select.noResults ?? t().nothingFound;
    if (now?.kind === "short") return t().typeMore({ count: least() });
    if (now?.kind === "list" && now.more) return t().firstOnly({ count: now.options.length });
    return undefined;
  };
  /** The keys Home and End move the mark themselves, and the arrows bring it back to where they go on. */
  let walking = false;
  const walk = (to: Parameters<typeof combo.highlight>[0]) => {
    walking = true;
    combo.highlight(to);
    walking = false;
  };
  // Core marks the first match, so Enter takes it. For a chosen one that Enter would take it out again, unasked: the next
  // one is marked instead, or none. The arrows still reach it, and so does the pointer where it marks.
  const marked = (value: string | null) =>
    untrack(() => {
      if (picker || !many || !remote || walking || value === null || !values().includes(value)) return;
      // where the list begins with the chosen ones, a jump past them would hide them
      const next =
        begins().length && !text() ? undefined : options().find((option) => !option.disabled && !values().includes(option.value));
      combo.highlight(next ? { value: next.value } : null);
    });
  const combo = useCombobox(() => {
    const kind = view()?.kind;
    const common = {
      items: items(),
      itemToLabel: labelOf,
      query: draft() ?? model.label(),
      filter: false as const,
      status: kind === "loading" ? ("loading" as const) : kind === "failed" ? ("error" as const) : ("idle" as const),
      open: open() && kind !== undefined,
      onOpenChange: (next: boolean) => {
        if (!picker) next ? start() : end();
      },
      onQueryChange: (next: string, { reason }: { reason: string }) => {
        if (reason === "input-change") {
          presses?.forget();
          goOn = null;
          setDraft(next);
          if (!remote) return;
          if (listed && !next.trim()) {
            if (open()) found.run("");
            else start();
            return;
          }
          found.search(next);
          if (text()) start();
          else setOpen(false);
        } else if (!picker && reason === "item-press" && many && !remote && draft() !== undefined) {
          // a choice empties the text and the list starts over, with nothing marked: a second Enter changes nothing
          setDraft(undefined);
          combo.highlight(null);
        }
      },
      // a failure is said by itself (below), and too few letters found nothing
      empty: kind === "failed" ? "" : note(),
      onHighlight: (value: string | null, { event }: { event?: Event }) => {
        if (!event) marked(value);
      },
      pointerMarks: select.oneLine ? (false as const) : undefined,
      disabled: select.disabled,
      required: field?.required,
    };
    return many
      ? {
          ...common,
          autoHighlight: true,
          multiple: true as const,
          value: [...values()],
          onValueChange: (next: string[], details?: { reason: string }) => taken(next, details?.reason),
        }
      : {
          ...common,
          autoHighlight: "selected" as const,
          value: values()[0] ?? null,
          onValueChange: (next: string | null, details?: { reason: string }) => taken(next === null ? [] : [next], details?.reason),
        };
  });

  const retry = () => {
    model.input()?.focus();
    found.run(text());
  };
  let list: HTMLElement | undefined;
  const wire = (box: HTMLElement) => {
    frame = box;
    // chips that take a new line make the field higher: while a person is in it, it stays in view as a whole
    // the text keeps the room of its invitation, and the last line of chips stays in sight
    const fit = () => {
      const width = box.querySelector(".k2-picker-measure")?.getBoundingClientRect().width;
      if (width) box.style.setProperty("--k2-hint", `${Math.ceil(width) + 8}px`);
      box.scrollTop = box.scrollHeight;
    };
    let next = 0;
    const grown = new ResizeObserver(() => {
      if (picker) {
        // the room of the text can move it to a line of its own; inside this delivery that would resize the box again
        cancelAnimationFrame(next);
        next = requestAnimationFrame(fit);
      } else if (box.contains(document.activeElement)) box.scrollIntoView({ block: "nearest" });
    });
    grown.observe(box);
    if (picker) {
      const measure = box.querySelector(".k2-picker-measure");
      if (measure) grown.observe(measure);
      createEffect(() => {
        values();
        queueMicrotask(fit);
      });
    }
    onCleanup(() => {
      cancelAnimationFrame(next);
      grown.disconnect();
    });
    const keys = (event: KeyboardEvent) => {
      if (event.target !== model.input()) return;
      // keys of an input method's composition (Enter, the arrows, Escape) stay with the text being composed
      if (isComposingKey(event)) {
        event.stopPropagation();
        return;
      }
      if (picker && event.key === "Escape") return;
      if (!open()) {
        if (event.key !== "Escape" || draft() === undefined || !model.label()) return;
        // a person emptied the text of the chosen name: Escape puts it back, and ends only this
        event.preventDefault();
        event.stopPropagation();
        end();
        return;
      }
      const kind = view()?.kind;
      if (event.key === "Enter" && (searching() || kind === "failed")) {
        // the list still answers an earlier text: Enter asks for this one instead of choosing from it
        event.preventDefault();
        event.stopPropagation();
        if (found.phase() !== "loading") found.run(text());
      } else if (event.key === "Enter" && select.oneLine && (event.repeat || combo.marked() === null)) {
        // Core would take the row whose name is the typed text, also a chosen one that nothing marks. A key held down
        // took its row, or asked for one that came only now.
        event.preventDefault();
        event.stopPropagation();
      } else if (event.key === "Escape" && kind === undefined) {
        // nothing shows yet, and Escape still ends only this
        event.preventDefault();
        event.stopPropagation();
        end();
      } else if ((event.key === "Home" || event.key === "End") && kind === "list" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        walk(event.key === "Home" ? "first" : "last");
      } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && select.oneLine && goOn !== null && combo.marked() === null) {
        // core moves on from here
        walk({ value: goOn });
      }
    };
    // the focus comes back, from another window or from the field before its behaviour was there: that opens nothing
    let back = carry.focused;
    const enter = (event: FocusEvent) => {
      if (!select.openOnFocus || event.target !== model.input()) return;
      const from = event.relatedTarget;
      if (!back && !(from instanceof Node && (box.contains(from) || list?.contains(from)))) start();
      back = false;
    };
    // The arrow puts the focus into the field and then opens the list itself; one that is open by then it would close.
    const arrow = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".k2-select-open")) return;
      back = document.activeElement !== model.input();
    };
    const leave = (event: FocusEvent) => {
      const to = event.relatedTarget;
      if (to instanceof Node && (box.contains(to) || list?.contains(to))) return;
      // another window took the focus: this field has it again when the person comes back
      if (!to && !document.hasFocus()) {
        back = true;
        return;
      }
      if (picker) return;
      if (open() || draft() !== undefined) end();
    };
    box.addEventListener("keydown", keys, true);
    box.addEventListener("click", arrow, true);
    box.addEventListener("focusin", enter);
    box.addEventListener("focusout", leave);
    onCleanup(() => {
      box.removeEventListener("keydown", keys, true);
      box.removeEventListener("click", arrow, true);
      box.removeEventListener("focusin", enter);
      box.removeEventListener("focusout", leave);
    });
  };
  onMount(() => {
    const input = model.input();
    if (!carry.focused || !input) return;
    input.focus({ preventScroll: true });
    if (carry.text === undefined) {
      if (carry.open) start();
      return;
    }
    // goes on with the typed text as if it were typed here
    input.value = carry.text;
    input.setSelectionRange(carry.from ?? carry.text.length, carry.to ?? carry.text.length);
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });

  // A Picker also opens without a keystroke. Mark the first result of that initial page.
  if (picker)
    createEffect(
      on(options, (rows) => {
        if (rows.length && !text()) combo.highlight("first");
      }),
    );

  const noteId = createUniqueId();
  // core says how many match a typed text; what else the list says is heard as well
  createEffect(
    on(
      () => (open() ? view()?.kind : undefined),
      (kind) => {
        if (kind === "failed") announce(picker ? t().pickerFailed : t().optionsFailed);
        else if (kind === "none" && !text()) announce(select.noResults ?? t().nothingFound);
      },
    ),
  );

  const Row = (choice: ChoiceItem) => {
    const option = createMemo((): SelectOption => options().find(({ value }) => value === choice.value) ?? choice);
    const ids = { description: createUniqueId(), meta: createUniqueId() };
    return (
      <combo.Item
        class="k2-mi"
        value={choice.value}
        label={choice.label}
        disabled={choice.disabled}
        aria-label={choice.label}
        aria-describedby={describedBy(option(), ids)}
      >
        <OptionBody option={option()} room={room()} ids={ids} />
        <span class="k2-mi-tick" aria-hidden="true">
          <Show when={values().includes(choice.value)}>
            <Icon name="check" />
          </Show>
        </span>
      </combo.Item>
    );
  };
  const Field = () => (
    <SearchField
      picker={picker}
      model={model}
      parts={combo}
      typed={draft()}
      described={open() && note() ? noteId : undefined}
      onPress={start}
      ref={wire}
    />
  );
  const Choices = () => (
    <>
      <combo.List option={Row} />
      <Show when={view()?.kind === "loading"}>
        <Show
          when={!listed}
          fallback={
            <div aria-hidden="true">
              <For each={[96, 112, 88, 104, 120]}>
                {(width) => (
                  <div class="k2-mi">
                    <span class="k2-skel k2-av" />
                    <span class="k2-skel" style={{ width: width + "px" }} />
                  </div>
                )}
              </For>
            </div>
          }
        >
          <div class="k2-lookup-skel" data-shown="" aria-hidden="true">
            <span class="k2-skel" />
            <span class="k2-skel" />
            <span class="k2-skel" />
          </div>
        </Show>
      </Show>
      <Show when={note()}>
        {(line) => (
          <p class="k2-select-note" id={noteId} data-more={shown() ? "" : undefined}>
            {line()}
          </p>
        )}
      </Show>
      <Show when={view()?.kind === "failed"}>
        <p class="k2-select-note">
          {picker ? t().pickerFailed : t().optionsFailed}{" "}
          <button type="button" class="k2-select-retry" onClick={retry}>
            {words().retry}
          </button>
        </p>
      </Show>
    </>
  );
  if (picker)
    return (
      <>
        <div class="k2-picker-frame">
          <Field />
        </div>
        <div
          class="k2-picker-list"
          ref={(element) => {
            list = element;
          }}
        >
          <Choices />
        </div>
      </>
    );
  return (
    <>
      <Field />
      <combo.Surface
        ref={(element: HTMLElement) => {
          list = element;
          presses?.watch(element);
        }}
        class="k2-menu"
        data-listbox=""
        data-search-select=""
        data-one-line={select.oneLine ? "" : undefined}
        data-k2-part="Select.list"
        side={side()}
        sideOffset={4}
        collisionPadding={8}
      >
        <Choices />
      </combo.Surface>
    </>
  );
};
