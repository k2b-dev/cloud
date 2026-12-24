import type { DropdownItem, DropdownSearch } from "@k2b/ui";
import { createSignal, onCleanup } from "solid-js";
import { apiClient } from "@/api/client";

export type FoundSpace = { shortId: string; name: string; color: string; canWrite: boolean };
type Found = { state: "idle" | "loading" | "failed" | "ready"; spaces: FoundSpace[]; more: number };

/** What a search of Spaces says while it waits, when it fails and when it finds nothing. */
export type SpaceSearchWords = {
  label: string;
  loading: string;
  failed: string;
  retry: string;
  none: string;
  more: (count: number) => string;
};

/**
 * The search of a Space list that holds only the first Spaces (#4540): a blank query shows the list, words ask the
 * server for the first matching Spaces by name, 200 ms after the last keystroke, and only the newest query answers,
 * as the people picker does. `write` finds only the Spaces a task may go to.
 */
export function createSpaceSearch(options: {
  write: boolean;
  words: () => SpaceSearchWords;
  /** The entry of one found Space, as the list draws its own. */
  entry: (space: FoundSpace) => DropdownItem;
}) {
  const [found, setFound] = createSignal<Found>({ state: "idle", spaces: [], more: 0 });
  const [query, setQuery] = createSignal("");
  let request = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    request += 1;
    clearTimeout(timer);
  });

  const load = async (words: string) => {
    const asked = ++request;
    setFound((current) => ({ ...current, state: "loading" }));
    const read = await apiClient.overview.spaces
      .$get({ query: { q: words, write: options.write ? "true" : "false" } })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (asked !== request) return;
    if (!read) return void setFound((current) => ({ ...current, state: "failed" }));
    setFound({
      state: "ready",
      spaces: read.spaces.map((space) => ({ shortId: space.id, name: space.name, color: space.color, canWrite: space.canWrite })),
      more: read.more,
    });
  };
  const searchFor = (value: string) => {
    const words = value.trim();
    if (words === query()) return;
    setQuery(words);
    clearTimeout(timer);
    if (words) timer = setTimeout(() => void load(words), 200);
  };

  const items = (): DropdownItem[] => {
    const current = found();
    const t = options.words();
    if (current.state === "failed")
      return [
        { label: t.failed, icon: "ti ti-alert-circle", disabled: true },
        { label: t.retry, icon: "ti ti-reload", closeOnSelect: false, action: () => void load(query()) },
      ];
    // Until the first answer the search says it waits; a later query keeps the last answer until its own arrives.
    if (current.state !== "ready" && current.spaces.length === 0)
      return [{ label: t.loading, icon: "ti ti-loader-2 k2b-spin", disabled: true }];
    if (current.spaces.length === 0) return [{ label: t.none, icon: "ti ti-search", disabled: true }];
    return [
      ...current.spaces.map(options.entry),
      ...(current.more > 0 ? [{ label: t.more(current.more), icon: "ti ti-dots", disabled: true as const }] : []),
    ];
  };

  // The entries follow the server's answer; the field's words start the search.
  const search: DropdownSearch = {
    label: options.words().label,
    filter: (value) => {
      queueMicrotask(() => searchFor(value));
      return items();
    },
  };
  return { search, found };
}
