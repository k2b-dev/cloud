import { registerSearchNavigation } from "@k2b/cloud/browser/search";
import type { AccessMember } from "@k2b/cloud/contracts";
import { query } from "@k2b/stdlib/solid";
import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceWormhole } from "@/contracts";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import {
  publishSpacesDetailState,
  requestSpacesDetailPosition,
  requestSpacesDetailStep,
  requestSpacesRouteNavigation,
  SPACES_DETAIL_NAVIGATION_EVENT,
  type SpacesDetailNavigation,
  shouldInvalidateSpacesDetail,
  subscribeToSpacesDataInvalidation,
} from "../workspace/workspace-events";
import type { SpaceItemDetail } from "../workspace/workspace-types";

export type ItemDetailRouteProps = {
  spaceId: string;
  initialSource: string;
  wormholes: SpaceWormhole[];
  initialDetail: SpaceItemDetail | null;
  canWrite: boolean;
  /** Whether the person may read who has access to the space; decided on the server. */
  accessVisible: boolean;
  /** Who has access, when the server opened an item: the list then needs no load after the first picture. */
  initialAccess?: AccessMember[] | null;
};

type DetailHistory = "push" | "replace" | "none";
type DetailSnapshot = { source: string; detail: SpaceItemDetail | null; notFound: boolean };
type PendingNavigation = { id: number; source: string; history: DetailHistory; started: boolean; settled?: (error?: Error) => void };

class DetailAccessChangedError extends Error {}

const detailRequest = (href: string) => {
  const url = new URL(href, "http://spaces.local");
  return {
    itemId: url.searchParams.get("item"),
    occurrenceId: url.searchParams.get("occurrence"),
  };
};

// List filters and calendar position are navigation state, not editor identity.
const detailSource = (href: string) => {
  const url = new URL(href, "http://spaces.local");
  const request = detailRequest(href);
  url.search = "";
  if (request.itemId) {
    url.searchParams.set("item", request.itemId);
    if (request.occurrenceId) url.searchParams.set("occurrence", request.occurrenceId);
  }
  return `${url.pathname}${url.search}`;
};

const canonicalDetailHref = (source: string, detail: SpaceItemDetail) => {
  const request = detailRequest(source);
  if (!detail.recurringContext?.isOverride || detail.item.id === request.itemId) return source;
  const url = new URL(source, "http://spaces.local");
  url.searchParams.set("item", detail.item.id);
  return `${url.pathname}${url.search}`;
};

const detailBaseHref = (source: string) => {
  const url = new URL(source, "http://spaces.local");
  url.searchParams.delete("item");
  url.searchParams.delete("occurrence");
  return `${url.pathname}${url.search}`;
};

const detailState = (detail: SpaceItemDetail | null) => {
  if (!detail) return { itemId: null, occurrenceId: null, selectionId: null };
  const recurring = detail.recurringContext;
  return {
    itemId: detail.item.id,
    occurrenceId: recurring?.recurrenceId ?? null,
    selectionId: recurring
      ? recurring.isOverride
        ? detail.item.id
        : `${recurring.seriesItemId}:${recurring.recurrenceId}`
      : detail.item.id,
  };
};

const writeHistory = (href: string, history: DetailHistory) => {
  if (history === "replace") window.history.replaceState(null, "", href);
  else if (history === "push") window.history.pushState(null, "", href);
  else if (`${window.location.pathname}${window.location.search}` !== href) window.history.replaceState(null, "", href);
};

/**
 * The open item of a Space page: the address names it (`item`, `occurrence`), the detail loads before the address
 * commits, Back and forward follow, live changes refresh it. The screen renders what it returns.
 */
export function useItemDetailRoute(props: ItemDetailRouteProps, onError: (message: string) => void) {
  const t = useSpaceMessages();
  const initialSource = props.initialDetail ? canonicalDetailHref(props.initialSource, props.initialDetail) : props.initialSource;
  const initialRequest = detailRequest(props.initialSource);
  const [source, setSource] = createSignal(initialSource);
  const [pending, setPending] = createSignal<PendingNavigation | null>(null);
  let nextNavigationId = 0;
  let committedSource = initialSource;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    pending()?.settled?.();
  });

  const wormholesQuery = query.create<string, SpaceWormhole[], { cursor: string | null }>({
    source: () => props.spaceId,
    initial: { source: props.spaceId, data: props.wormholes },
    enabled: () => props.canWrite,
    load: async (spaceId, { abortSignal }) => {
      const response = await apiClient[":id"].wormholes.$get({ param: { id: spaceId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readResponseError(response, t.loadWormholesFailed));
      return response.json();
    },
    subscribe: ({ invalidate }) =>
      subscribeToSpacesDataInvalidation(["wormholes"], (invalidation) => (props.canWrite ? invalidate(invalidation) : Promise.resolve())),
  });

  // Who has access belongs to the space, not the item: an item the server opened brings it; otherwise it loads once,
  // when the first item opens after the first paint.
  const [accessWanted, setAccessWanted] = createSignal(false);
  const accessQuery = query.create<string, AccessMember[]>({
    source: () => props.spaceId,
    initial: props.initialAccess ? { source: props.spaceId, data: props.initialAccess } : undefined,
    enabled: () => props.accessVisible && accessWanted(),
    load: async (spaceId, { abortSignal }) => {
      const response = await apiClient[":id"].access.members.$get({ param: { id: spaceId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readResponseError(response, t.loadAccessFailed));
      return response.json();
    },
  });

  const detailQuery = query.create<string, DetailSnapshot, { cursor: string | null }>({
    source: () => detailSource(source()),
    initial:
      props.initialDetail || !initialRequest.itemId
        ? {
            source: detailSource(initialSource),
            data: { source: detailSource(initialSource), detail: props.initialDetail, notFound: false },
          }
        : undefined,
    enabled: () => detailRequest(source()).itemId !== null,
    load: async (href, { abortSignal }) => {
      const request = detailRequest(href);
      if (!request.itemId) return { source: href, detail: null, notFound: false };
      const response = await apiClient[":id"].items[":itemId"].detail.$get(
        {
          param: { id: props.spaceId, itemId: request.itemId },
          query: request.occurrenceId ? { recurrence_id: request.occurrenceId } : {},
        },
        { init: { signal: abortSignal } },
      );
      if (response.status === 401 || response.status === 403) throw new DetailAccessChangedError(t.workspaceAccessChanged);
      if (response.status === 404) return { source: href, detail: null, notFound: true };
      if (!response.ok) throw new Error(await readResponseError(response, t.loadItemFailed));
      return { source: href, detail: await response.json(), notFound: false };
    },
    subscribe: ({ invalidate }) =>
      subscribeToSpacesDataInvalidation(["detail"], async (invalidation) => {
        while (!disposed) {
          const requestedSource = detailSource(source());
          const itemId = detailRequest(requestedSource).itemId;
          // A closed panel has no snapshot to refresh. Never wait on its disabled query.
          if (!itemId || !shouldInvalidateSpacesDetail(itemId, invalidation.itemId)) return;
          try {
            await invalidate(invalidation);
            return;
          } catch (error) {
            // Selection changes supersede coverage; cover the new selection or close.
            if (disposed || requestedSource === detailSource(source())) throw error;
          }
        }
      }),
  });

  const hasDetailSelection = () => detailRequest(source()).itemId !== null;
  const currentDetail = () => {
    const snapshot = detailQuery.data();
    return hasDetailSelection() && snapshot?.source === detailSource(source()) && !snapshot.notFound ? snapshot.detail : null;
  };

  const restoreCommitted = (request: PendingNavigation, error: Error) => {
    if (pending()?.id !== request.id) return;
    setPending(null);
    setSource(committedSource);
    if (request.history === "none") window.history.replaceState(null, "", committedSource);
    if (request.settled) request.settled(error);
    else if (error instanceof DetailAccessChangedError) window.location.reload();
    else onError(error.message);
  };

  createEffect(() => {
    const request = pending();
    if (request && (detailQuery.loading() || detailQuery.refreshing())) request.started = true;
    const snapshot = detailQuery.data();

    if (request && snapshot?.source === detailSource(request.source) && !detailQuery.stale()) {
      if (snapshot.notFound) {
        restoreCommitted(request, new Error(t.itemNotFound));
        return;
      }
      const href = snapshot.detail ? canonicalDetailHref(request.source, snapshot.detail) : request.source;
      if (href !== request.source) {
        setPending({ ...request, source: href, started: false });
        setSource(href);
        return;
      }
      setPending(null);
      committedSource = href;
      writeHistory(href, request.history);
      publishSpacesDetailState(detailState(snapshot.detail));
      request.settled?.();
      return;
    }

    const error = detailQuery.error();
    if (request?.started && error) {
      restoreCommitted(request, error);
      return;
    }

    if (!request && snapshot?.source === detailSource(source())) {
      if (snapshot.notFound) {
        const baseHref = detailBaseHref(source());
        committedSource = baseHref;
        setSource(baseHref);
        window.history.replaceState(null, "", baseHref);
        publishSpacesDetailState(detailState(null));
      } else {
        publishSpacesDetailState(detailState(snapshot.detail));
      }
    }
  });

  const navigateDetail = (href: string, history: DetailHistory, settled?: (error?: Error) => void) => {
    const previous = pending();
    // A step that replaces an open still loading keeps its push, so Back closes the panel.
    const effectiveHistory = history === "replace" && previous?.history === "push" ? "push" : history;
    previous?.settled?.();
    const request = detailRequest(href);
    const current = currentDetail();
    if (!request.itemId || (current && detailSource(href) === detailSource(source()))) {
      setPending(null);
      setSource(href);
      committedSource = href;
      writeHistory(href, effectiveHistory);
      publishSpacesDetailState(detailState(request.itemId ? current : null));
      settled?.();
      return;
    }
    setPending({ id: ++nextNavigationId, source: href, history: effectiveHistory, started: false, settled });
    setSource(href);
  };

  onMount(() => {
    onCleanup(
      registerSearchNavigation(({ href }) => {
        const current = new URL(window.location.href);
        const target = new URL(href, current);
        const item = target.searchParams.get("item");
        if (target.origin !== current.origin || target.pathname !== current.pathname || !item) return false;
        current.searchParams.set("item", item);
        current.searchParams.delete("mode");
        current.searchParams.delete("occurrence");
        if (target.searchParams.has("occurrence")) current.searchParams.set("occurrence", target.searchParams.get("occurrence")!);
        return new Promise<boolean>((resolve, reject) => {
          navigateDetail(`${current.pathname}${current.search}`, "push", (error) => (error ? reject(error) : resolve(true)));
        });
      }),
    );
    const initial = currentDetail();
    if (initial) {
      writeHistory(initialSource, "none");
      publishSpacesDetailState(detailState(initial));
    } else {
      publishSpacesDetailState(detailState(null));
    }

    const onNavigate = (event: Event) => {
      const request = (event as CustomEvent<SpacesDetailNavigation>).detail;
      if (!request) return;
      const selection = pending();
      if (request.reconcile && selection && selection.history !== "none") {
        // A view response can retain or clear its old selection. Rebase, rather
        // than cancel, a newer item click whose detail read has not completed yet.
        // History restoration itself remains authoritative.
        const target = new URL(request.href, window.location.origin);
        const selected = detailRequest(selection.source);
        target.searchParams.set("item", selected.itemId!);
        if (selected.occurrenceId) target.searchParams.set("occurrence", selected.occurrenceId);
        else target.searchParams.delete("occurrence");
        const href = `${target.pathname}${target.search}`;
        committedSource = request.href;
        setPending({ ...selection, source: href });
        setSource(href);
        return;
      }
      navigateDetail(request.href, request.history ?? "push");
    };
    const onPopState = () => navigateDetail(`${window.location.pathname}${window.location.search}`, "none");
    window.addEventListener(SPACES_DETAIL_NAVIGATION_EVENT, onNavigate);
    window.addEventListener("popstate", onPopState);
    onCleanup(() => {
      window.removeEventListener(SPACES_DETAIL_NAVIGATION_EVENT, onNavigate);
      window.removeEventListener("popstate", onPopState);
    });
  });

  const detail = currentDetail;
  createEffect(() => {
    if (detail()) setAccessWanted(true);
  });
  const scrollKey = () =>
    `spaces-detail-${props.spaceId}-${detail()?.item.id ?? "empty"}-${detail()?.recurringContext?.recurrenceId ?? "series"}`;

  return {
    commentDrafts: new Map<string, string>(),
    /** The open item, or null while none is open, it loads, or it failed. */
    detail,
    /** Whether the address names an item. */
    open: hasDetailSelection,
    error: detailQuery.error,
    retry: () => void detailQuery.refresh(),
    /** The address of the view without the open item: where closing and the way back lead. */
    baseHref: () => detailBaseHref(source()),
    close: () => requestSpacesRouteNavigation(detailBaseHref(source()), { scroll: "preserve" }),
    step: (direction: 1 | -1) => requestSpacesDetailStep(direction, detailRequest(source())),
    /** Where the open item stands among the rows the step goes through ("4 of 12"); null where the view does not step. */
    position: () => requestSpacesDetailPosition(detailRequest(source())),
    wormholes: () => wormholesQuery.data() ?? props.wormholes,
    access: () =>
      props.accessVisible
        ? {
            members: accessQuery.data() ?? [],
            state: accessQuery.error() ? ("error" as const) : accessQuery.data() ? ("ready" as const) : ("loading" as const),
            retry: () => void accessQuery.refresh(),
          }
        : null,
    scrollKey,
  };
}
