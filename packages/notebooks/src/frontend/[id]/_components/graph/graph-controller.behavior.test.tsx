import { describe, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { createComponent, createRoot } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../ui/test/dom";
import { FIXTURE_NOW, HANDBOOK_IDS, handbookGraph } from "./graph.fixtures";
import { parseGraphViewState } from "./view-state";

describe("Graph history while returning to a note", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  for (const action of ["search", "recenter", "retry", "retry at the same URL", "retry after saving scroll"] as const) {
    test(action, async () => {
      const dom = createDomTestHarness();
      const { installPageSwap } = await import("@k2b/ssr/nav");
      const { useGraphView } = await import("./graph-controller");
      const { default: TimelineDisplay } = await import("./TimelineDisplay");
      dom.root.dataset.navShell = "notebooks";
      dom.root.dataset.navScope = "/app/notebooks";
      const column = dom.root.appendChild(document.createElement("main"));
      column.dataset.navRoot = "";
      const arrive = history.replaceState.bind(history);
      arrive(null, "", `/app/notebooks/hand01/notes/${HANDBOOK_IDS.wein}?mode=graph&display=timeline`);
      const uninstall = installPageSwap();
      const request = Promise.withResolvers<Response>();
      const fetchPage = spyOn(globalThis, "fetch").mockReturnValue(request.promise);
      const replace = spyOn(history, "replaceState");
      jest.useFakeTimers();
      setSystemTime(new Date(FIXTURE_NOW));
      let stop = () => {};
      let hide = () => {};
      try {
        const props = {
          view: parseGraphViewState(new URLSearchParams(location.search)),
          timeZone: "Europe/Berlin",
          now: FIXTURE_NOW,
          notebookName: "Handbook",
        };
        const graph = createRoot((dispose) => {
          stop = dispose;
          return useGraphView(
            { ...props, notebookId: "hand01", graph: handbookGraph(), selectedNoteId: HANDBOOK_IDS.wein! },
            { root: () => column, empty: ".empty" },
          );
        });
        const retry = action.startsWith("retry");
        if (retry)
          replace.mockImplementationOnce(() => {
            throw new DOMException("Too many writes", "SecurityError");
          });
        if (action !== "search") graph.recenter(HANDBOOK_IDS.ret!);
        if (action === "recenter") expect(new URL(location.href).searchParams.get("note")).toBe(HANDBOOK_IDS.ret!);
        hide = render(
          () =>
            createComponent(TimelineDisplay, {
              ...props,
              model: graph.model,
              notes: [],
              edges: [],
              currentId: null,
              query: "",
              onOpen: graph.open,
              onClearQuery: () => graph.update({ q: "" }),
              controls: graph.setControls,
              focusRequest: graph.setFocusNote,
              claimFocus: graph.claimFocus,
              noteHref: graph.noteHref,
            }),
          column,
        );
        const timeline = column.querySelector<HTMLElement>(".notebook-graph__timeline")!;
        timeline.scrollTop = 111;
        timeline.dispatchEvent(new Event("scroll"));
        if (!retry) graph.update({ q: "late search" });
        if (action === "retry after saving scroll") {
          jest.advanceTimersByTime(1100);
          expect(history.state.notebookGraphTimelineScroll).toBe(111);
          expect(new URL(location.href).searchParams.get("note")).toBe(HANDBOOK_IDS.ret!);
          expect(document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
          return;
        }

        // Native Back has already moved history, but the graph stays mounted until the note loads.
        const href =
          action === "retry at the same URL"
            ? location.pathname + location.search
            : "/app/notebooks/hand01/notes/note01?mode=read&q=original";
        const state = { notebookGraphTimelineScroll: 42 };
        arrive(state, "", href);
        dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate", { state }));
        expect(fetchPage).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(1100);
        expect(location.pathname + location.search).toBe(href);
        expect(history.state).toEqual(state);
      } finally {
        hide();
        stop();
        replace.mockRestore();
        uninstall();
        request.resolve(new Response());
        fetchPage.mockRestore();
        jest.useRealTimers();
        setSystemTime();
        await dom.cleanup();
      }
    });
  }
});
