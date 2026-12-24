import { mutation } from "@k2b/stdlib/solid";
import { useToast } from "@k2b/ui/v2";
import { createMemo, createSignal } from "solid-js";
import { apiClient } from "../../api/client";
import type { QuickPlace } from "../../contracts";
import { useStartMessages } from "../start/start-messages";

type Place = Pick<QuickPlace, "baseId" | "path">;
const keyOf = (place: Place) => `${place.baseId}\u0000${place.path}`;

export type QuickAccess = {
  /** The folders the person marked, as they are now. */
  places: () => readonly QuickPlace[];
  /** Whether the mark of this file or folder was taken away since the page loaded. */
  gone: (place: Place) => boolean;
  /** The star of a folder was set or taken away elsewhere on the page. */
  note: (place: QuickPlace, favorite: boolean) => void;
  /** These paths were renamed, moved or deleted: they and everything below lost their marks, as on the server. */
  leave: (baseId: string, paths: readonly string[]) => void;
  /** Takes a mark away: it leaves at once and comes back when the server refuses. */
  remove: (place: Place) => Promise<void>;
};

/**
 * The favorites the sidebar shows as quick access. The page's own frame owns this one state for as long as it stands, so
 * a removal in the sidebar, a star in the details and a change of the folder itself never tell different stories.
 */
export function createQuickAccess(loaded: () => readonly QuickPlace[]): QuickAccess {
  const t = useStartMessages();
  const toast = useToast();
  // what happened to a mark since the page loaded: the folder that was marked, or null for a mark that is gone
  const [changes, setChanges] = createSignal<ReadonlyMap<string, QuickPlace | null>>(new Map());
  const change = (key: string, place: QuickPlace | null | undefined) =>
    setChanges((current) => {
      const next = new Map(current);
      if (place === undefined) next.delete(key);
      else next.set(key, place);
      return next;
    });
  const places = createMemo(() => {
    const marked = new Map(loaded().map((place) => [keyOf(place), place]));
    for (const [key, place] of changes()) {
      if (place) marked.set(key, place);
      else marked.delete(key);
    }
    return [...marked.values()];
  });
  // one call per mark: two folders taken away right after each other both reach the server
  const removals = mutation.keyed((_key: string) => ({
    mutation: async (place: Place, { abortSignal }: { abortSignal: AbortSignal }) => {
      const response = await apiClient.bases[":baseId"].favorite.$post(
        { param: { baseId: place.baseId }, json: { path: place.path, favorite: false } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().favoriteFailed);
      return response.json();
    },
  }));
  return {
    places,
    gone: (place) => changes().get(keyOf(place)) === null,
    note: (place, favorite) => change(keyOf(place), favorite ? place : null),
    leave: (baseId, paths) => {
      for (const place of places())
        if (place.baseId === baseId && paths.some((path) => place.path === path || place.path.startsWith(`${path}/`)))
          change(keyOf(place), null);
    },
    remove: async (place) => {
      const key = keyOf(place);
      const before = changes().get(key);
      change(key, null);
      if ((await removals(key).mutate(place)) === "success") return void toast(t().favoriteRemoved);
      change(key, before);
      toast(t().favoriteFailed);
    },
  };
}
