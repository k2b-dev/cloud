import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { LookupItem } from "./list-query";

/**
 * Loads the values for a search. `signal` aborts when a newer search replaces this one or the lookup closes; pass it
 * to `fetch`. `counts` may say how many entries each value would leave with the other filters.
 */
export type LookupLoad = (
  query: string,
  context: { signal: AbortSignal; limit: number },
) => Promise<{ items: readonly LookupItem[]; counts?: Readonly<Record<string, number>> }>;

/** Names the given codes, such as those a link carries; a code it does not name stays a code with a warning. */
export type LookupResolve = (values: readonly string[], context: { signal: AbortSignal }) => Promise<readonly LookupItem[]>;

/** How long typing must pause before a search loads, and how long a load may run before its placeholders show. */
export const lookupTiming = { debounce: 200, placeholder: 150 } as const;

export type LookupPhase = "idle" | "waiting" | "loading" | "done" | "error";

const underWay = (phase: LookupPhase) => phase === "waiting" || phase === "loading";

/**
 * The search of a `Lookup`, a `Combobox` and a searching `Select`: typing waits 200 ms, then loads; a newer search and the
 * end of its owner abort the one that runs (`AbortSignal`). A load that takes longer than 150 ms is `slow`, so placeholders
 * show. Text shorter than `minChars` loads nothing and leaves the matches empty. From the first key until the answer the
 * list is `behind`: it still shows the matches of an earlier text, and `enter` keeps Enter from choosing one of them.
 */
export const useLookupSearch = (options: {
  load: () => LookupLoad;
  limit: () => number;
  minChars: () => number;
  /** Every list a search brings, before it shows. */
  onItems?: (items: readonly LookupItem[]) => void;
  /** A press is on a row (`watchRows`): what the list shows waits until it is over. */
  held: () => boolean;
}) => {
  const [query, setQuery] = createSignal("");
  const [phase, setPhase] = createSignal<LookupPhase>("idle");
  const [slow, setSlow] = createSignal(false);
  const [items, setItems] = createSignal<readonly LookupItem[]>([]);
  const [counts, setCounts] = createSignal<Readonly<Record<string, number>>>({});
  const [loadedFor, setLoadedFor] = createSignal("");
  const [answered, setAnswered] = createSignal(false);

  /** The text that the matches, the failure or the search under way belong to; without one the list is empty. */
  let wanted: string | undefined;
  let running: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    running?.abort();
    running = undefined;
    clearTimeout(timer);
    clearTimeout(slowTimer);
  };
  onCleanup(stop);

  const run = (text: string) => {
    stop();
    wanted = text;
    const controller = new AbortController();
    running = controller;
    setPhase("loading");
    slowTimer = setTimeout(() => setSlow(true), lookupTiming.placeholder);
    options
      .load()(text, { signal: controller.signal, limit: options.limit() })
      .then(
        (result) => {
          if (controller.signal.aborted) return;
          clearTimeout(slowTimer);
          const list = result.items.slice(0, options.limit());
          options.onItems?.(list);
          batch(() => {
            setSlow(false);
            setItems(list);
            setCounts(result.counts ?? {});
            setLoadedFor(text);
            setAnswered(true);
            setPhase("done");
          });
        },
        () => {
          if (controller.signal.aborted) return;
          clearTimeout(slowTimer);
          batch(() => {
            setSlow(false);
            setLoadedFor(text);
            setPhase("error");
          });
        },
      );
  };
  const search = (text: string) => {
    setQuery(text);
    stop();
    setSlow(false);
    const next = text.trim();
    if (next.length < options.minChars()) {
      wanted = undefined;
      setItems([]);
      setPhase("idle");
      return;
    }
    wanted = next;
    setPhase("waiting");
    timer = setTimeout(() => run(next), lookupTiming.debounce);
  };
  /** Ends what waits or loads and forgets the matches, such as when the field is emptied. */
  const reset = () => {
    stop();
    wanted = undefined;
    setSlow(false);
    setQuery("");
    setItems([]);
    setPhase("idle");
  };
  /**
   * The field holds this text now. Matches belong to the text they were searched for, so with another one they end, however it
   * came there: a choice, a text that goes back, a value from the application. While a person types (`typing`), the search goes
   * on for the new text, such as one that the application wrote in capitals. A failure shows no matches: it stays, with a
   * focus on "Try again", and the next try is for the new text.
   */
  const follow = (text: string, typing: boolean) => {
    const next = text.trim();
    if (wanted === undefined || next === wanted) return;
    if (!typing) reset();
    else if (phase() === "error" && next.length >= options.minChars()) wanted = next;
    else search(text);
  };
  const now = () => ({ phase: phase(), slow: slow(), items: items(), counts: counts(), loadedFor: loadedFor(), answered: answered() });
  const seen = createMemo((before: ReturnType<typeof now>) => (options.held() ? before : now()), untrack(now));
  /** The list does not answer the typed text yet: its search waits or loads, or the answer waits for the end of a press. */
  const behind = createMemo(() => underWay(phase()) || underWay(seen().phase) || seen().items !== items());
  /**
   * Ends a search that the list does not answer yet, also one whose answer came during a press and that nobody saw. An
   * answer or a failure that the list shows stays.
   */
  const cancel = () => {
    if (behind()) reset();
  };
  /** Asks for the text in the field at once, without the rest of the pause and also after a failure. */
  const ask = () => {
    if (wanted !== undefined && (phase() === "waiting" || phase() === "error")) run(wanted);
  };
  /**
   * Enter in the search field, the same in every field: it never chooses from a list that is `behind`. It asks for the typed
   * text and chooses nothing, now or later, because the person has not seen that list yet; the next Enter chooses. After a
   * failure it asks again. With `typed`, a field that takes any text takes the typed one instead. Held down, one Enter does
   * no more than its first press. `true` means that the key is used up.
   */
  const enter = (event: KeyboardEvent, typed?: () => void): boolean => {
    if (!event.repeat && !behind() && phase() !== "error") return false;
    // no form around the field is sent
    event.preventDefault();
    if (typed && !event.repeat) typed();
    else {
      event.stopPropagation();
      if (!event.repeat) ask();
    }
    return true;
  };
  return {
    query,
    /** What the list shows. */
    phase: () => seen().phase,
    slow: () => seen().slow,
    items: () => seen().items,
    counts: () => seen().counts,
    loadedFor: () => seen().loadedFor,
    answered: () => seen().answered,
    behind,
    ask,
    enter,
    run,
    search,
    follow,
    cancel,
    reset,
  };
};

/**
 * The names of the chosen codes of a `Lookup` and a searching `Select`: those the page knows, those a search brought and
 * those `resolve` finds. A code is asked for once; one that `resolve` does not name is `missing`.
 */
export const useLookupNames = (options: {
  values: () => readonly string[];
  known: () => readonly LookupItem[] | undefined;
  resolve: () => LookupResolve | undefined;
}) => {
  const [found, setFound] = createSignal<readonly LookupItem[]>([]);
  // A name once known stays: `known` may hold the chosen ones only, and one taken out still stands in the open list.
  const names = createMemo<ReadonlyMap<string, LookupItem>>(
    (before) => new Map([...before.values(), ...(options.known() ?? []), ...found()].map((item) => [item.value, item])),
    new Map(),
  );
  const [missing, setMissing] = createSignal<ReadonlySet<string>>(new Set());
  const [answered, setAnswered] = createSignal<ReadonlySet<string>>(new Set());
  const remember = (list: readonly LookupItem[]) => {
    if (list.length === 0) return;
    setFound((before) => {
      const fresh = new Set(list.map((item) => item.value));
      return [...before.filter((item) => !fresh.has(item.value)), ...list];
    });
  };
  const asked = new Set<string>();
  const closing = new AbortController();
  onCleanup(() => closing.abort());
  createEffect(
    on(
      () => options.values().filter((value) => !untrack(names).has(value) && !asked.has(value)),
      (unknown) => {
        const resolve = options.resolve();
        if (unknown.length === 0 || !resolve) return;
        for (const value of unknown) asked.add(value);
        const settle = (missed: readonly string[]) => {
          if (closing.signal.aborted) return;
          setMissing((before) => new Set([...before, ...missed]));
          setAnswered((before) => new Set([...before, ...unknown]));
        };
        resolve(unknown, { signal: closing.signal }).then(
          (list) => {
            if (closing.signal.aborted) return;
            remember(list);
            const named = new Set(list.map((item) => item.value));
            settle(unknown.filter((value) => !named.has(value)));
          },
          () => settle([]),
        );
      },
    ),
  );
  /** The name of this code is still on its way. */
  const waiting = (value: string) => options.resolve() !== undefined && !names().has(value) && !answered().has(value);
  return { names, missing, waiting, remember };
};
