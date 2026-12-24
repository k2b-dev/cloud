// Local examples only. The host supplies the request query for the first render.
import { listenPopState, navigate } from "@k2b/ssr/nav";
import type { OnNavigate } from "@k2b/ui/v2";
import type { ListQuery, ListQueryField, ListQueryState } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, onCleanup, onMount } from "solid-js";

export function createAddress(initial: string | undefined, preview = "") {
  const [params, setParams] = createSignal(new URLSearchParams(initial ?? preview));
  // A standalone example can start with an open record. Give its closed view a distinct URL.
  const href = (next: URLSearchParams) => "?" + (next.toString() || (initial === undefined && preview ? "view=all" : ""));
  onMount(() => {
    if (initial === undefined && location.search) setParams(new URLSearchParams(location.search));
    onCleanup(listenPopState(({ url }) => setParams(new URLSearchParams(url.search || (initial === undefined ? preview : "")))));
  });
  const follow: OnNavigate = (event) => {
    event.push(undefined, { scroll: "manual" });
    setParams(event.url.searchParams);
  };
  type Changes = Record<string, string | undefined>;
  const changed = (changes: Changes) => {
    const next = new URLSearchParams(params());
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    return next;
  };
  const replace = (next: URLSearchParams) => {
    setParams(next);
    navigate(href(next), { replace: true, scroll: "manual", viewTransition: false });
  };
  const link = (changes: Changes) => ({ href: href(changed(changes)), onNavigate: follow });
  const update = (changes: Changes) => replace(changed(changes));
  return { params, link, replace, update };
}

// These lists fit in memory. Server-backed lists commit the address after the read succeeds.
export function createLocalSearch<F extends Record<string, ListQueryField>, S extends string, G extends string>(
  query: ListQuery<F, S, G>,
  initial: string | undefined,
  detailKey?: string,
  preview?: string,
) {
  const { params, link, replace } = createAddress(initial, preview);
  const state = createMemo(() => query.parse(params()).state);
  const search = () => state().search ?? "";
  const change = (next: ListQueryState<F, S, G>) => {
    const updated = query.serialize(next, params());
    if (detailKey) updated.delete(detailKey);
    replace(updated);
  };
  const setSearch = (text: string) => {
    const next = query.set(state(), "q", text);
    if (next) change(next);
  };
  const clearFilters = () => change({ ...state(), filters: query.reset().filters });
  return { params, link, state, search, change, setSearch, clearFilters };
}
