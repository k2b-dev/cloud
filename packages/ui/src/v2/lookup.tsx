import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { useCoreBehaviorMessages } from "./behavior/core-messages";
import { useListbox } from "./behavior/lists";
import { useBehaviorMessages } from "./behavior/messages";
import { Button } from "./button";
import { useFilterMessages } from "./filter-messages";
import type { LookupItem } from "./list-query";
import { type LookupLoad, useLookupSearch } from "./lookup-search";
import type { MarkProps } from "./marks";
import { Avatar, custom, Icon, Mark } from "./marks";
import { noMemo } from "./no-memo";
import { safeProps } from "./safe-props";
import { Failed, QuietState } from "./states";
import { tipText } from "./tips";
import type { Person } from "./types";

export { type LookupLoad, lookupTiming } from "./lookup-search";

/** Names the given codes, such as those a link carries; a code it does not name stays a code with a warning. */
export type LookupResolve = (values: readonly string[], context: { signal: AbortSignal }) => Promise<readonly LookupItem[]>;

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
 * Selected values appear first. In a touch workspace, use Selected to review them separately.
 * The list uses the UI SDK listbox (arrows, Home, End,
 * Space, typeahead); Arrow down in the field moves into it, Arrow up from its first entry back.
 */
export const Lookup = (incoming: LookupProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useFilterMessages();
  const said = useBehaviorMessages();
  const shared = useCoreBehaviorMessages();
  const limit = () => Math.min(Math.max(props.limit ?? 8, 1), 50);
  const [names, setNames] = createSignal<ReadonlyMap<string, LookupItem>>(new Map((props.known ?? []).map((item) => [item.value, item])));
  const [missing, setMissing] = createSignal<ReadonlySet<string>>(new Set());
  const remember = (list: readonly LookupItem[]) => {
    if (list.length === 0) return;
    setNames((before) => {
      const next = new Map(before);
      for (const item of list) next.set(item.value, item);
      return next;
    });
  };

  const { query, phase, slow, items, counts, loadedFor, answered, run, search } = useLookupSearch({
    load: () => props.load,
    limit,
    minChars: () => props.minChars ?? 0,
    onItems: remember,
  });
  onMount(() => {
    if ((props.minChars ?? 0) === 0) run("");
  });

  // Codes without a name (from a link) are named once; a code the app cannot name stays a code with a warning and is
  // not asked for again while this lookup is open.
  const asked = new Set<string>();
  createEffect(
    on(
      () => props.value.filter((value) => !untrack(names).has(value) && !asked.has(value)),
      (unknown) => {
        for (const value of unknown) asked.add(value);
        const resolve = props.resolve;
        if (unknown.length === 0 || !resolve) return;
        const controller = new AbortController();
        onCleanup(() => controller.abort());
        resolve(unknown, { signal: controller.signal }).then(
          (found) => {
            if (controller.signal.aborted) return;
            remember(found);
            const named = new Set(found.map((item) => item.value));
            setMissing(new Set(unknown.filter((value) => !named.has(value))));
          },
          () => undefined,
        );
      },
    ),
  );

  const chosen = createMemo(() => props.value.map((value) => names().get(value) ?? { value, label: value }));
  const [touch, setTouch] = createSignal(false);
  const [review, setReview] = createSignal(false);
  // On touch, keep matches where they are while the person checks several.
  // A separate view makes the whole selection available even during a search.
  const multiple = () => touch() && !props.single;
  const reviewing = () => multiple() && review() && chosen().length > 0;
  const offered = createMemo(() => (multiple() ? items() : items().filter((item) => !props.value.includes(item.value))));
  // the last matches stay while the next search waits and loads, until its placeholders show (150 ms into the load)
  const showList = () => phase() === "done" || ((phase() === "loading" || phase() === "waiting") && !slow() && answered());

  const list = useListbox(() => ({
    multiple: !props.single,
    // a single choice is chosen by Enter, Space or a press, never by moving the highlight
    ...(props.single ? { activation: "manual" as const } : {}),
    value: props.single ? (props.value[0] ?? null) : [...props.value],
    loop: false,
    onValueChange: (value) => {
      const next = Array.isArray(value) ? value : value ? [value] : [];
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
  const hasChosen = () => chosen().length > 0 && (!multiple() || reviewing());
  const hasOptions = () => hasChosen() || offeredShown();
  const allChosen = () => phase() === "done" && items().length > 0 && offered().length === 0;
  const pending = () => phase() === "loading" || phase() === "waiting" || phase() === "idle";
  const heading = () => (loadedFor() && showList() ? t().resultsFor({ query: loadedFor() }) : t().results);
  // core names a group by its label through the group's id, which a label is handed here (no renderer context does it)
  const chosenGroup = createUniqueId();
  const offeredGroup = createUniqueId();
  let field: HTMLInputElement | undefined;
  let box: HTMLDivElement | undefined;
  const focusList = () => {
    const target = box?.querySelector<HTMLElement>('[role="option"][tabindex="0"]') ?? box?.querySelector<HTMLElement>('[role="option"]');
    target?.focus();
  };
  // the limit is reached, so more may match than the list shows
  const full = () => phase() !== "error" && items().length >= limit();
  // the tallest the lookup has been: typing narrows the list inside that room, so nothing around it moves
  let root: HTMLDivElement | undefined;
  const [floor, setFloor] = createSignal(0);
  onMount(() => {
    setTouch(!!root?.closest(".k2-ws[data-k2-touch]"));
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const height = root?.getBoundingClientRect().height ?? 0;
      if (height > floor()) setFloor(height);
    });
    observer.observe(root);
    onCleanup(() => observer.disconnect());
  });
  const announcement = () => {
    if (reviewing() || allChosen()) return t().selected({ count: chosen().length });
    if (phase() === "loading" && slow()) return shared().loading;
    if (phase() !== "done") return "";
    return offered().length ? said().listResults({ count: offered().length }) : said().listEmpty;
  };

  const Option = (item: LookupItem) => (
    <list.Item
      class="k2-opt"
      value={item.value}
      label={item.label}
      disabled={noMemo(() => props.disabled || (item.unavailable !== undefined && !props.value.includes(item.value)))}
      data-face={item.face ? "" : undefined}
    >
      <Show when={!props.single}>
        <span class="k2-check" data-checked={props.value.includes(item.value) ? "" : undefined} aria-hidden="true">
          <Show when={props.value.includes(item.value)}>
            <Icon name="check" />
          </Show>
        </span>
      </Show>
      <Show when={item.face}>
        {(face) =>
          "avatar" in face() ? (
            <Avatar {...(face() as { avatar: Person }).avatar} decorative />
          ) : (
            <Mark {...(face() as { mark: MarkProps }).mark} />
          )
        }
      </Show>
      <span class="k2-opt-label">
        {item.label}
        <Show when={item.unavailable ?? item.meta}>{(meta) => <span class="k2-opt-meta">{meta()}</span>}</Show>
      </span>
      <Show when={missing().has(item.value)}>
        <span class="k2-opt-warn" data-k2-tip={tipText(t().unknownValue)}>
          <Icon name="alert-triangle" label={t().unknownValue} />
        </span>
      </Show>
      <Show when={counts()[item.value] !== undefined}>
        <span class="k2-opt-count">{counts()[item.value]}</span>
      </Show>
      {/* a single choice's tick stands at the end of its row, as in a menu's choice */}
      <Show when={props.single}>
        <span class="k2-opt-tick" aria-hidden="true">
          <Show when={props.value.includes(item.value)}>
            <Icon name="check" />
          </Show>
        </span>
      </Show>
    </list.Item>
  );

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
            search(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              focusList();
            }
          }}
        />
      </div>
      <Show when={multiple() && chosen().length > 0}>
        <Button pressed={reviewing()} disabled={props.disabled} onClick={() => setReview(!reviewing())}>
          {t().selected({ count: chosen().length })}
        </Button>
      </Show>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys come up from the listbox's options; the box takes no focus. */}
      <div
        ref={box}
        class="k2-lookup-body"
        onKeyDown={(event) => {
          // Arrow up from the first entry goes back to the search, where typing goes on
          if (event.key !== "ArrowUp") return;
          // the listbox moves the focus before the key reaches this box, so the option the key was pressed on is
          // the event's target, not the focused element
          const options = [...(box?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
          if (options[0] && event.target === options[0]) {
            event.preventDefault();
            field?.focus();
          }
        }}
      >
        {/* A list holds options: while they load its head stands alone, in the same place. Without a match and after a
            failure there is no head, only the state's line under the field. */}
        <Show
          when={hasOptions()}
          fallback={
            <div class="k2-lookup-list">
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
            aria-busy={phase() === "loading" ? "true" : undefined}
          >
            <Show when={hasChosen()}>
              <list.Group class="k2-opt-group" id={chosenGroup}>
                <list.GroupLabel class="k2-opt-head" id={chosenGroup} group={chosenGroup}>
                  {t().chosen}
                </list.GroupLabel>
                <For each={chosen()}>{Option}</For>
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
        <Show when={!offeredShown() && !reviewing() && !allChosen()}>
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
