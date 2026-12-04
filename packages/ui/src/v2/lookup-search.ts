import { createSignal, onCleanup } from "solid-js";
import type { LookupItem } from "./list-query";

/**
 * Loads the values for a search. `signal` aborts when a newer search replaces this one or the lookup closes; pass it
 * to `fetch`. `counts` may say how many entries each value would leave with the other filters.
 */
export type LookupLoad = (
  query: string,
  context: { signal: AbortSignal; limit: number },
) => Promise<{ items: readonly LookupItem[]; counts?: Readonly<Record<string, number>> }>;

/** How long typing must pause before a search loads, and how long a load may run before its placeholders show. */
export const lookupTiming = { debounce: 200, placeholder: 150 } as const;

export type LookupPhase = "idle" | "waiting" | "loading" | "done" | "error";

/**
 * The search of a `Lookup` and a `Combobox`: typing waits 200 ms, then loads; a newer search and the end of its owner
 * abort the one that runs (`AbortSignal`). A load that takes longer than 150 ms is `slow`, so placeholders show. Text
 * shorter than `minChars` loads nothing and leaves the matches empty.
 */
export const useLookupSearch = (options: {
  load: () => LookupLoad;
  limit: () => number;
  minChars: () => number;
  /** Every list a search brings, before it shows. */
  onItems?: (items: readonly LookupItem[]) => void;
}) => {
  const [query, setQuery] = createSignal("");
  const [phase, setPhase] = createSignal<LookupPhase>("idle");
  const [slow, setSlow] = createSignal(false);
  const [items, setItems] = createSignal<readonly LookupItem[]>([]);
  const [counts, setCounts] = createSignal<Readonly<Record<string, number>>>({});
  const [loadedFor, setLoadedFor] = createSignal("");
  const [answered, setAnswered] = createSignal(false);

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
          setSlow(false);
          const list = result.items.slice(0, options.limit());
          options.onItems?.(list);
          setItems(list);
          setCounts(result.counts ?? {});
          setLoadedFor(text);
          setAnswered(true);
          setPhase("done");
        },
        () => {
          if (controller.signal.aborted) return;
          clearTimeout(slowTimer);
          setSlow(false);
          setLoadedFor(text);
          setPhase("error");
        },
      );
  };
  const search = (text: string) => {
    setQuery(text);
    stop();
    setSlow(false);
    if (text.trim().length < options.minChars()) {
      setItems([]);
      setPhase("idle");
      return;
    }
    setPhase("waiting");
    timer = setTimeout(() => run(text.trim()), lookupTiming.debounce);
  };
  /** Ends what waits or loads and forgets the matches, such as when the field is emptied. */
  const reset = () => {
    stop();
    setSlow(false);
    setQuery("");
    setItems([]);
    setPhase("idle");
  };
  return { query, phase, slow, items, counts, loadedFor, answered, run, search, stop, reset };
};
