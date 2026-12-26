import { expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { SpacesViewSnapshot } from "../src/frontend/[id]/_components/workspace/workspace-types";

test.skipIf(isServer)("a late filter change cannot take history back from a tab chosen after it", async () => {
  const dom = createDomTestHarness();
  const here = "/app/spaces/Space1?view=list";
  dom.window.history.replaceState(null, "", here);
  const started = Promise.withResolvers<AbortSignal>();
  const reads: string[] = [];
  const first = Promise.withResolvers<SpacesViewSnapshot>();
  const next = Promise.withResolvers<SpacesViewSnapshot>();
  mock.module("../src/frontend/[id]/_components/workspace/view-query", () => ({
    SpacesViewUnavailableError: class extends Error {},
    loadSpacesViewSnapshot: (href: string, signal: AbortSignal) => {
      reads.push(href);
      if (href.includes("view=table")) return next.promise;
      started.resolve(signal);
      return first.promise;
    },
  }));
  const { spaceScreenProps } = await import("../src/frontend/[id]/_components/workspace/space-screen.fixture");
  const { useViewNavigation, ActiveView } = await import("../src/frontend/[id]/_components/workspace/view-navigation");
  const { useSpacesRouteQuery } = await import("../src/frontend/[id]/_components/workspace/route-query");
  const initial = spaceScreenProps(here).state;
  const itemsResult = initial.itemsResult;
  let views!: ReturnType<typeof useViewNavigation>;
  let open!: (href: string) => void;
  const dispose = render(() => {
    views = useViewNavigation(initial);
    return createComponent(ActiveView.Provider, {
      value: views.active,
      get children() {
        if (views.view() !== "list") return null;
        const list = useSpacesRouteQuery({
          currentView: "list",
          initialSource: here,
          initialData: { itemsResult },
          read: (snapshot) => (snapshot.kind === "list" ? { itemsResult: snapshot.itemsResult } : null),
          domains: ["view"],
        });
        open = list.open;
        return dom.document.createTextNode("");
      },
    });
  }, dom.root);
  try {
    open(here + "&priority=high");
    const signal = await started.promise;
    const table = new URL("/app/spaces/Space1?view=table", dom.window.location.origin);
    const switching = views.open(table);
    expect(signal.aborted).toBe(true);
    first.resolve({ kind: "list", currentView: "list", itemsResult });
    await Bun.sleep(0);
    expect(dom.window.location.search).toBe("?view=list");
    next.resolve({ kind: "list", currentView: "table", itemsResult });
    await switching;
    await Bun.sleep(0);
    expect(reads).toHaveLength(2);
    expect(views.view()).toBe("table");
    expect(dom.window.location.href).toBe(table.href);
    expect(dom.document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
  } finally {
    dispose();
    await dom.cleanup();
    mock.restore();
  }
});

test.skipIf(isServer)("Back from the list to a step the calendar cannot draw reads the month", async () => {
  const dom = createDomTestHarness();
  const here = "/app/spaces/Space1?view=list";
  dom.window.history.replaceState(null, "", here);
  const reads: string[] = [];
  const { spaceScreenProps } = await import("../src/frontend/[id]/_components/workspace/space-screen.fixture");
  mock.module("../src/frontend/[id]/_components/workspace/view-query", () => ({
    SpacesViewUnavailableError: class extends Error {},
    loadSpacesViewSnapshot: async (href: string): Promise<SpacesViewSnapshot> => {
      reads.push(href);
      const state = spaceScreenProps(href).state;
      return {
        kind: "calendar",
        view: state.calendarView,
        date: state.calendarDate,
        filter: state.calendarFilter,
        range: state.calendarRange,
        items: [],
        tray: null,
      };
    },
  }));
  const { useViewNavigation } = await import("../src/frontend/[id]/_components/workspace/view-navigation");
  let views!: ReturnType<typeof useViewNavigation>;
  const dispose = render(() => {
    views = useViewNavigation(spaceScreenProps(here).state);
    return dom.document.createTextNode("");
  }, dom.root);
  try {
    const link = new URL("/app/spaces/Space1?view=calendar&cv=3weeks&cd=2026-10-15", dom.window.location.origin);
    await views.open(link);
    expect(reads).toEqual(["/app/spaces/Space1?view=calendar&cv=month&cd=2026-10-15"]);
    expect(views.shown().calendarView).toBe("month");
    // the address keeps the step, so the link still means it once the calendar draws it
    expect(dom.window.location.href).toBe(link.href);
  } finally {
    dispose();
    await dom.cleanup();
    mock.restore();
  }
});
