import { isComposingKey } from "@k2b/stdlib/browser";
import { createComputed, createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show } from "solid-js";
import { useCoreBehaviorMessages } from "./behavior/core-messages";
import { useListbox } from "./behavior/lists";
import { useBehaviorMessages } from "./behavior/messages";
import { watchRows } from "./behavior/press-rows";
import { Button } from "./button";
import { useFilterMessages } from "./filter-messages";
import type { LookupItem } from "./list-query";
import { type LookupLoad, type LookupResolve, useLookupNames, useLookupSearch } from "./lookup-search";
import type { MarkProps } from "./marks";
import { Avatar, custom, Icon, Mark } from "./marks";
import { noMemo } from "./no-memo";
import { safeProps } from "./safe-props";
import { Failed, QuietState } from "./states";
import { tipText } from "./tips";
import type { Person } from "./types";

export { type LookupLoad, type LookupResolve, lookupTiming } from "./lookup-search";

export type LookupProps = {
  /** The name of what is looked up, such as "Consignor"; the search field is named after it. */
  label: string;
  /** The chosen codes. */
  value: readonly string[];
  /** Every tick applies at once. */
  onChange: (value: string[]) => void;
  load: LookupLoad;
  resolve?: LookupResolve;
  /** Names the page already knows (the server resolved the codes of the address), so the first picture shows names. */
  known?: readonly LookupItem[];
  /** How many matches one search shows: 8 by default, at most 50. */
  limit?: number;
  /** Characters a search needs before it loads; 0 by default, so an empty search shows the first values. */
  minChars?: number;
  /**
   * One value at most, such as the one person a form adds: the list is a single choice (no box before a value, a tick
   * at its end), Enter, Space or a press chooses, and moving or extending the highlight never does. `value` holds at
   * most one code; a choice calls `onChange` with that one.
   */
  single?: boolean;
  /** Words in the empty search field, such as "Name or address"; the field keeps its name from `label`. */
  placeholder?: string;
  /** Nothing can be searched or chosen now, such as while its form sends: the field and every entry are locked. */
  disabled?: boolean;
};

/**
 * Values that are loaded while the person types, for a filter or a form: a search field over a list that can choose
 * several. Typing waits 200 ms, then loads; a newer search and closing abort the one that runs (`AbortSignal`). A load
 * that takes longer than 150 ms shows three placeholder rows; empty and failed take the same height, so nothing jumps.
 * Its height never shrinks while it is open: a narrower search keeps the room the longer list took, so a sheet or a
 * dialog stays where it is while the person types. The hint about the limit shows only when a search filled it.
 * The values selected before a search appear first, above what it found. A choice moves no row: a value selected now
 * gets its tick where it stands, so a person can go on with the next row at once. With several values in a
 * touch workspace, the list holds only the matches, and Selected shows the chosen ones.
 * The list uses the UI SDK listbox (arrows, Home, End,
 * Space, typeahead); Arrow down in the field moves into it, to the row that had the focus last, Arrow up from its first
 * entry back. While the list still answers an earlier text no key chooses from it: Enter and Arrow down ask for the typed
 * text at once, and after Arrow down the focus goes into the list with its answer.
 */
export const Lookup = (incoming: LookupProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useFilterMessages();
  const said = useBehaviorMessages();
  const shared = useCoreBehaviorMessages();
  const limit = () => Math.min(Math.max(props.limit ?? 8, 1), 50);
  const { names, missing, remember } = useLookupNames({
    values: () => props.value,
    known: () => props.known,
    resolve: () => props.resolve,
  });

  const rows = watchRows();
  const { query, phase, slow, items, counts, loadedFor, answered, behind, ask, enter, run, search } = useLookupSearch({
    held: rows.held,
    load: () => props.load,
    limit,
    minChars: () => props.minChars ?? 0,
    onItems: remember,
  });
  onMount(() => {
    if ((props.minChars ?? 0) === 0) run("");
  });

  const [touch, setTouch] = createSignal(false);
  const [review, setReview] = createSignal(false);
  // On touch, keep matches where they are while the person checks several.
  // A separate view makes the whole selection available even during a search.
  const multiple = () => touch() && !props.single;
  const reviewing = () => multiple() && review() && props.value.length > 0;
  // the last matches stay while the next search waits and loads, until its placeholders show (150 ms into the load)
  const showList = () => phase() === "done" || ((phase() === "loading" || phase() === "waiting") && !slow() && answered());
  // Which values stand first: those chosen when the matches last changed or left (a slow search, a failed one), and any
  // chosen since then that have no row among the matches. So whoever is chosen has a row in every state.
  let answer: readonly LookupItem[] | undefined;
  let matches = false;
  const first = createMemo<readonly string[]>((before) => {
    if (rows.held()) return before;
    if (multiple()) return props.value;
    const others = answer !== items() || (matches && !showList());
    answer = items();
    matches = showList();
    if (others) return props.value;
    const more = props.value.filter((value) => !before.includes(value) && !(matches && items().some((item) => item.value === value)));
    return more.length ? [...before, ...more] : before;
  }, []);
  // By their values: a row that stays keeps its element, also when an answer brings it again.
  const offered = createMemo(() => items().flatMap(({ value }) => (multiple() || !first().includes(value) ? [value] : [])));
  createComputed(on([first, offered], () => rows.changing(), { defer: true }));

  const list = useListbox(() => ({
    multiple: !props.single,
    // a single choice is chosen by Enter, Space or a press, never by moving the highlight
    ...(props.single ? { activation: "manual" as const } : {}),
    value: props.single ? (props.value[0] ?? null) : [...props.value],
    loop: false,
    onValueChange: (value, details) => {
      const next = Array.isArray(value) ? value : value ? [value] : [];
      // a press takes the row that a person sees; a key takes none of an earlier text
      if (behind() && details?.event instanceof KeyboardEvent && next.some((code) => !props.value.includes(code))) return follow();
      if (!next.length && reviewing()) {
        setReview(false);
        field?.focus({ preventScroll: true });
      }
      props.onChange(next);
    },
  }));

  const [listId, setListId] = createSignal<string>();
  // a listbox is there only while it holds options; the matches' head stays in sight in every state
  const offeredShown = () => !reviewing() && showList() && offered().length > 0;
  const hasFirst = () => first().length > 0 && (!multiple() || reviewing());
  const hasOptions = () => hasFirst() || offeredShown();
  const allFirst = () => phase() === "done" && items().length > 0 && offered().length === 0;
  const pending = () => phase() === "loading" || phase() === "waiting" || phase() === "idle";
  const heading = () => (loadedFor() && showList() ? t().resultsFor({ query: loadedFor() }) : t().results);
  // core names a group by its label through the group's id, which a label is handed here (no renderer context does it)
  const chosenGroup = createUniqueId();
  const offeredGroup = createUniqueId();
  let field: HTMLInputElement | undefined;
  let box: HTMLDivElement | undefined;
  /** The rows that the keys can reach, from the top. They pass over a row that nobody can choose, so it is never the first, last or next one. */
  const reachable = () => [...(box?.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])') ?? [])];
  const isFree = (row: HTMLElement) => row.ariaSelected === "false";
  const focusList = () => {
    const rows = reachable();
    // the row that had the focus last is the tab stop
    (rows.find((row) => row.tabIndex === 0) ?? rows[0])?.focus();
  };
  // A person wants from the search into a list that still answers an earlier text: the focus goes there with the answer,
  // unless they do something else first: another key, new text, a press in the search, or the focus leaves it.
  let wanted = false;
  const stay = () => {
    wanted = false;
  };
  const follow = () => {
    ask();
    wanted = true;
    field?.focus();
  };
  createEffect(
    on(
      behind,
      (waits) => {
        if (waits || !wanted) return;
        wanted = false;
        if (phase() !== "done") return;
        // the listbox names its tab stop once the new rows are there
        queueMicrotask(() => document.activeElement === field && focusList());
      },
      { defer: true },
    ),
  );
  /**
   * What an arrow does where the list ends, before the listbox hears of the key; everywhere else the listbox moves by one row.
   * - Up goes back to the search, where typing goes on. With Shift it first chooses a free row and stays there.
   * - Down stays on a free row, because the next Enter chooses it. A chosen row keeps its place, so the next Enter would
   *   take that one out again: from there the arrow starts over with the first free one, or with the search when nobody is
   *   free. With Shift it stays, because the range ends with the list. A key held down stays too, and it does not run past
   *   the last free row onto chosen ones.
   */
  const arrow = (event: KeyboardEvent) => {
    const down = event.key === "ArrowDown";
    const from = event.target;
    if (!(down || event.key === "ArrowUp") || !(from instanceof HTMLElement) || !from.matches('[role="option"]')) return;
    // the listbox does nothing with Alt
    if (down && event.altKey) return;
    // a single choice has no range, so there Shift changes nothing
    const extend = event.shiftKey && !event.altKey && !props.single;
    const rows = reachable();
    // the focus can be on a row that nobody can choose: after a press on it, or once it was taken out
    const open = rows.includes(from);
    const free = open && isFree(from);
    const side = down ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
    const ahead = rows.filter((row) => from.compareDocumentPosition(row) & side);
    const heldOnLastFree = down && event.repeat && !extend && free && !ahead.some(isFree);
    if (ahead.length && !heldOnLastFree) return;
    // the listbox extends the range to the row itself
    if (extend && open && (down || free)) return;
    // the listbox passes over a key that is taken
    event.preventDefault();
    if (!down) return field?.focus();
    if (free || extend || event.repeat) return;
    // a range from the last row up to here would hold the whole list
    list.forgetRange();
    (rows.find(isFree) ?? field)?.focus();
  };
  const keys = (event: KeyboardEvent) => {
    // held down, one Enter does no more than its first press
    if (event.key === "Enter" && event.repeat) event.preventDefault();
    else arrow(event);
  };
  // the limit is reached, so more may match than the list shows
  const full = () => phase() !== "error" && items().length >= limit();
  // the tallest the lookup has been: typing narrows the list inside that room, so nothing around it moves
  let root: HTMLDivElement | undefined;
  const [floor, setFloor] = createSignal(0);
  onMount(() => {
    setTouch(!!root?.closest(".k2-ws[data-k2-touch]"));
    if (box) rows.watch(box);
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const height = root?.getBoundingClientRect().height ?? 0;
      if (height > floor()) setFloor(height);
    });
    observer.observe(root);
    onCleanup(() => observer.disconnect());
  });
  const announcement = () => {
    if (reviewing() || allFirst()) return t().selected({ count: props.value.length });
    if (phase() === "loading" && slow()) return shared().loading;
    if (phase() !== "done") return "";
    return offered().length ? said().listResults({ count: offered().length }) : said().listEmpty;
  };

  const Option = (value: string) => {
    const item = createMemo<LookupItem>(() => names().get(value) ?? { value, label: value });
    return (
      <list.Item
        class="k2-opt"
        value={value}
        label={item().label}
        disabled={noMemo(() => props.disabled || (item().unavailable !== undefined && !props.value.includes(value)))}
        data-face={item().face ? "" : undefined}
      >
        <Show when={!props.single}>
          <span class="k2-check" data-checked={props.value.includes(value) ? "" : undefined} aria-hidden="true">
            <Show when={props.value.includes(value)}>
              <Icon name="check" />
            </Show>
          </span>
        </Show>
        <Show when={item().face}>
          {(face) =>
            "avatar" in face() ? (
              <Avatar {...(face() as { avatar: Person }).avatar} decorative />
            ) : (
              <Mark {...(face() as { mark: MarkProps }).mark} />
            )
          }
        </Show>
        <span class="k2-opt-label">
          {item().label}
          <Show when={item().unavailable ?? item().meta}>{(meta) => <span class="k2-opt-meta">{meta()}</span>}</Show>
        </span>
        <Show when={missing().has(value)}>
          <span class="k2-opt-warn" data-k2-tip={tipText(t().unknownValue)}>
            <Icon name="alert-triangle" label={t().unknownValue} />
          </span>
        </Show>
        <Show when={counts()[value] !== undefined}>
          <span class="k2-opt-count">{counts()[value]}</span>
        </Show>
        {/* a single choice's tick stands at the end of its row, as in a menu's choice */}
        <Show when={props.single}>
          <span class="k2-opt-tick" aria-hidden="true">
            <Show when={props.value.includes(value)}>
              <Icon name="check" />
            </Show>
          </span>
        </Show>
      </list.Item>
    );
  };

  return (
    <div ref={root} class="k2-lookup" data-k2-part="Lookup" style={custom({ "--k2-lookup-floor": floor() ? `${floor()}px` : undefined })}>
      <div class="k2-input k2-lookup-search" data-search="">
        <Icon name="search" />
        <input
          ref={field}
          type="search"
          aria-label={t().search({ field: props.label })}
          placeholder={props.placeholder}
          aria-controls={hasOptions() ? listId() : undefined}
          autocomplete="off"
          spellcheck={false}
          disabled={props.disabled}
          value={query()}
          onInput={(event) => {
            setReview(false);
            stay();
            search(event.currentTarget.value);
          }}
          onPointerDown={stay}
          onBlur={stay}
          // on the element itself, so a key that is used up goes no further
          on:keydown={(event) => {
            // keys of an input method's composition stay with the text being composed
            if (isComposingKey(event)) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (behind()) follow();
              // a key held down that left a list with nobody free does not go back into it
              else if (!event.repeat || reachable().some(isFree)) focusList();
            } else if (event.key === "Enter") enter(event);
            // on the way into the list Space is no letter
            else if (event.key === " " && wanted) event.preventDefault();
            else stay();
          }}
        />
      </div>
      <Show when={multiple() && props.value.length > 0}>
        <Button pressed={reviewing()} disabled={props.disabled} onClick={() => setReview(!reviewing())}>
          {t().selected({ count: props.value.length })}
        </Button>
      </Show>
      <div ref={box} class="k2-lookup-body" on:keydown={{ handleEvent: keys, capture: true }}>
        {/* A list holds options: while they load its head stands alone, in the same place. Without a match and after a
            failure there is no head, only the state's line under the field. */}
        <Show
          when={hasOptions()}
          fallback={
            <div class="k2-lookup-list" aria-busy={behind() ? "true" : undefined}>
              <Show when={pending()}>
                <div class="k2-opt-head" aria-hidden="true">
                  {heading()}
                </div>
              </Show>
            </div>
          }
        >
          <list.Root
            ref={(element: HTMLElement) => queueMicrotask(() => setListId(element.id || undefined))}
            class="k2-lookup-list"
            aria-label={props.label}
            aria-busy={behind() ? "true" : undefined}
          >
            <Show when={hasFirst()}>
              <list.Group class="k2-opt-group" id={chosenGroup}>
                <list.GroupLabel class="k2-opt-head" id={chosenGroup} group={chosenGroup}>
                  {t().chosen}
                </list.GroupLabel>
                <For each={first()}>{Option}</For>
              </list.Group>
            </Show>
            <Show
              when={offeredShown()}
              fallback={
                <Show when={!reviewing() && pending()}>
                  <div class="k2-opt-head" aria-hidden="true">
                    {heading()}
                  </div>
                </Show>
              }
            >
              <list.Group class="k2-opt-group" id={offeredGroup}>
                <list.GroupLabel class="k2-opt-head" id={offeredGroup} group={offeredGroup}>
                  {heading()}
                </list.GroupLabel>
                <For each={offered()}>{Option}</For>
              </list.Group>
            </Show>
          </list.Root>
        </Show>
        <Show when={!offeredShown() && !reviewing() && !allFirst()}>
          <div class="k2-lookup-state">
            <Show when={phase() === "error"}>
              <Failed text={t().loadFailed} onRetry={() => run(query().trim())} />
            </Show>
            <Show when={phase() === "done" && offered().length === 0}>
              <QuietState text={loadedFor() ? t().noMatch : t().noValues} />
            </Show>
            <Show when={pending()}>
              <div class="k2-lookup-skel" aria-hidden="true" data-shown={slow() ? "" : undefined}>
                <span class="k2-skel" />
                <span class="k2-skel" />
                <span class="k2-skel" />
              </div>
            </Show>
          </div>
        </Show>
      </div>
      <Show when={full() && !reviewing()}>
        <p class="k2-lookup-hint">{t().limitHint({ limit: limit() })}</p>
      </Show>
      <span class="k2-hidden-text" aria-live="polite">
        {announcement()}
      </span>
    </div>
  );
};
