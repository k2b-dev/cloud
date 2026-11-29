import { toast } from "@k2b/ui";
import { createSignal } from "solid-js";
import { writeSearchListWidthCookie } from "../_internal/app-workspace-state";
import type { NavigationSearchItem } from "../browser/navigation-search";
import { importOnDemand } from "../browser/reload";
import { resourceSearchMessages } from "../browser/resource-search-messages";
import type { GlobalSearchOptions } from "../browser/search-bridge";

/** A drag writes its width once it rests, not on every move. */
const SAVE_DELAY_MS = 300;

/**
 * Owned by the layout island; neither dialog state nor callbacks cross SSR props. The dialog with search, commands
 * and their schemas loads on first open, so no page pays for it before someone searches. `listWidth` is the width of
 * the result list the server read from `k2b-search-layout`; a drag keeps its new width here and in the cookie, so the
 * next opening and the next page show it from the first frame.
 */
export const createGlobalSearchHost = (searchLinks: () => NavigationSearchItem[], searchResources = true, listWidth?: number) => {
  const [request, setRequest] = createSignal<GlobalSearchOptions>({});
  let width = listWidth;
  let saving: ReturnType<typeof setTimeout> | undefined;
  const keepWidth = (px: number | undefined) => {
    width = px;
    clearTimeout(saving);
    saving = setTimeout(() => writeSearchListWidthCookie(px), SAVE_DELAY_MS);
  };
  let controller: AbortController | undefined;
  return {
    open: (options: GlobalSearchOptions) => {
      setRequest({ ...options });
      if (controller) {
        document.querySelector<HTMLInputElement>('[data-port="global-search"] input[role=combobox]')?.focus();
        return;
      }
      const current = new AbortController();
      controller = current;
      const locale = document.documentElement.lang || "en";
      const closed = () => {
        if (controller === current) controller = undefined;
      };
      void importOnDemand(() => import("./GlobalSearchDialog"))
        .then((loaded) => {
          if (!loaded || current.signal.aborted) return closed();
          loaded.mountGlobalSearch({
            request,
            searchLinks: searchLinks(),
            searchResources,
            listWidth: width,
            onListWidth: keepWidth,
            signal: current.signal,
            onClosed: closed,
          });
        })
        .catch(() => {
          closed();
          toast.error(resourceSearchMessages.resolve([locale]).t.searchFailed);
        });
    },
    dispose: () => {
      controller?.abort();
      controller = undefined;
    },
  };
};
