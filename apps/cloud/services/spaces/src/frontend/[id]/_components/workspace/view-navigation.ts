import { reloadOnce } from "@k2b/cloud/browser/reload";
import { beginNavigation, listenPopState, type NavigationIntent, navigate } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { useToast } from "@k2b/ui/v2";
import { batch, createContext, createSignal, onCleanup, onMount } from "solid-js";
import { useSpaceMessages } from "../../messages";
import { nameDrawnCalendarView } from "../calendar/filter";
import { isValidView } from "../settings/SpaceSettingsStore";
import { loadSpacesViewSnapshot, SpacesViewUnavailableError } from "./view-query";
import { reconcileSpacesDetailRoute, SPACES_DETAIL_STATE_EVENT } from "./workspace-events";
import type { SpacesViewSnapshot, SpacesWorkspaceState } from "./workspace-types";

type WorkspaceState = Extract<SpacesWorkspaceState, { kind: "ok" }>;

// During Back the address already names the next pane. A pending tab change also pauses the old
// pane's query, so its response cannot overwrite the address or cancel the newer change.
export const ActiveView = createContext<ReturnType<typeof useViewNavigation>["active"]>({
  owns: () => true,
  enabled: () => true,
  cancel: () => {},
});

function applySnapshot(state: WorkspaceState, target: URL, snapshot: SpacesViewSnapshot): WorkspaceState {
  const common = { ...state, query: target.search.slice(1), hasOverride: true, selectedItemDetail: null };
  switch (snapshot.kind) {
    case "list":
      return { ...common, currentView: snapshot.currentView, itemsResult: snapshot.itemsResult };
    case "kanban":
      return { ...common, currentView: "kanban", kanbanBuckets: snapshot.buckets, wormholes: snapshot.wormholes };
    case "calendar":
      return {
        ...common,
        currentView: "calendar",
        calendarView: snapshot.view,
        calendarDate: snapshot.date,
        calendarFilter: snapshot.filter,
        calendarRange: snapshot.range,
        calendarItems: snapshot.items,
        calendarTray: snapshot.tray,
        calendarOverdue: snapshot.overdue,
        calendarFirstPicture: undefined,
      };
  }
}

/** Only the visible pane owns a query. Keep the last confirmed pane until its replacement has arrived. */
export function useViewNavigation(initial: WorkspaceState) {
  const locale = useLocale();
  const t = useSpaceMessages();
  const toast = useToast();
  const [shown, setShown] = createSignal(initial);
  const path = "/app/spaces/" + initial.space.id;
  const view = () => shown().currentView;
  const targetView = (url: URL) => {
    const name = url.searchParams.get("view") ?? undefined;
    // An older history entry may have used the original default, before RememberSpace changed it.
    return isValidView(name) ? name : initial.currentView;
  };
  const owns = (url: URL) => url.pathname === path && targetView(url) === view();
  let committed = path + (initial.query ? "?" + initial.query : "");
  // Only the mounted pane can supply rows, and only while its confirmed query is current.
  type Rows = (target: URL) => WorkspaceState["itemsResult"] | undefined;
  let rows: Rows | undefined;
  const registerRows = (read: Rows) => {
    rows = read;
    onCleanup(() => {
      if (rows === read) rows = undefined;
    });
  };
  const [request, setRequest] = createSignal<NavigationIntent>();
  let notice: string | undefined;
  function cancel() {
    request()?.cancel();
    setRequest(undefined);
    if (notice) toast.dismiss(notice);
    notice = undefined;
  }
  onCleanup(cancel);
  async function open(url: URL, history: "push" | "pop" | "replace" = "push", start = beginNavigation) {
    cancel();
    const target = targetView(url);
    if (target === view()) return;
    const controller = start();
    const departure = location.href;
    const href = url.pathname + url.search;
    const source = new URL(url);
    source.searchParams.set("view", target);
    nameDrawnCalendarView(source);
    source.searchParams.delete("item");
    source.searchParams.delete("occurrence");
    let next: WorkspaceState;
    try {
      const current = target === "list" || target === "table" ? rows?.(source) : undefined;
      setRequest(controller);
      const snapshot: SpacesViewSnapshot =
        current && (target === "list" || target === "table")
          ? { kind: "list", currentView: target, itemsResult: current }
          : await loadSpacesViewSnapshot(path + source.search, controller.signal, locale());
      if (controller.signal.aborted || location.href !== departure) return;
      next = applySnapshot(initial, url, snapshot);
      if (next.currentView !== target) throw new SpacesViewUnavailableError(t.workspaceViewChanged);
    } catch (error) {
      if (controller.signal.aborted || location.href !== departure) return;
      if (history === "pop") navigate(committed, { replace: true, scroll: "manual", viewTransition: false });
      if (error instanceof SpacesViewUnavailableError && reloadOnce("spaces:view:" + path)) return;
      notice = toast(t.workspaceRefreshFailed, { status: "bad", retry: () => open(url, history === "pop" ? "replace" : history) });
      return;
    } finally {
      controller.finish();
      if (request() === controller) setRequest(undefined);
    }
    batch(() => {
      setShown(next);
      if (history !== "pop") navigate(href, { replace: history === "replace", scroll: "manual", viewTransition: false });
      committed = href;
      reconcileSpacesDetailRoute(href);
    });
    if (history !== "pop")
      queueMicrotask(() => {
        if (view() === target && location.pathname === path && document.activeElement === document.body)
          document
            .querySelector<HTMLElement>('[data-k2-part="Tabs"] a[aria-current="page"][href*="view=' + target + '"]')
            ?.focus({ preventScroll: true });
      });
  }
  onMount(() => {
    const remember = () => {
      if (owns(new URL(location.href))) committed = location.pathname + location.search;
    };
    remember();
    window.addEventListener(SPACES_DETAIL_STATE_EVENT, remember);
    onCleanup(() => window.removeEventListener(SPACES_DETAIL_STATE_EVENT, remember));
    onCleanup(
      listenPopState(({ url, deferScrollRestore, beginNavigation }) => {
        cancel();
        if (url.pathname !== path || owns(url)) return;
        const restore = deferScrollRestore();
        void open(url, "pop", beginNavigation).finally(restore);
      }),
    );
  });
  return { shown, view, open, registerRows, active: { owns, enabled: () => !request(), cancel } };
}
