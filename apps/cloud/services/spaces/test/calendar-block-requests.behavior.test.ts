import { describe, expect, mock, test } from "bun:test";
import type { TimeCalendarProps } from "@k2b/ui/v2";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { CalendarRange } from "../src/frontend/[id]/_components/calendar/range";
import type { SpacesViewSnapshot } from "../src/frontend/[id]/_components/workspace/workspace-types";
import { installV2Globals } from "./v2-dom";

const SPACE_ID = "11111111-1111-4111-8111-111111111111";

describe("Spaces calendar block requests", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  for (const cv of ["", "&cv=timeline"]) {
    test(`the days the calendar asks for name the month view when the page URL has ${cv ? "cv=timeline" : "no cv"}`, async () => {
      const dom = createDomTestHarness();
      installV2Globals(dom);
      const base = `/app/spaces/${SPACE_ID}?view=calendar&cd=2026-08-01${cv}`;
      dom.window.history.replaceState(null, "", base);
      const initialState = {
        view: "month" as const,
        date: "2026-08-01T00:00:00.000Z",
        filter: { type: "all" as const, assignedTo: "all" as const, priorities: [], columnIds: [], tagIds: [], colorBy: "tag" as const },
        range: { from: "2026-06-22T00:00:00.000Z", to: "2026-10-12T00:00:00.000Z" },
        items: [],
        tray: null,
      };
      const requests: Array<{ href: string; range: CalendarRange & { includeTray?: "false" } }> = [];
      mock.module("../src/frontend/[id]/_components/workspace/view-query", () => ({
        SpacesViewUnavailableError: class extends Error {},
        loadSpacesViewSnapshot: async (
          href: string,
          _signal: AbortSignal,
          _locale: string,
          range: CalendarRange & { includeTray?: "false" },
        ): Promise<SpacesViewSnapshot> => {
          requests.push({ href, range });
          return { kind: "calendar", ...initialState, range };
        },
      }));
      // The calendar asks for the days it needs; this stand-in lets the test ask for them.
      let calendar!: TimeCalendarProps;
      const ui = await import("@k2b/ui/v2");
      mock.module("@k2b/ui/v2", () => ({
        ...ui,
        TimeCalendar: (props: TimeCalendarProps) => {
          calendar = props;
          return dom.document.createTextNode("");
        },
      }));
      const { default: SpacesCalendarRoute } = await import("../src/frontend/[id]/_components/workspace/SpacesCalendarRoute");
      const dispose = render(
        () =>
          createComponent(SpacesCalendarRoute, {
            space: { id: SPACE_ID, name: "Website relaunch", color: "#3b82f6" },
            baseUrl: base,
            columns: [],
            tags: [],
            initialState,
            place: { step: "month", date: "2026-08-01" },
            now: "2026-08-01T10:00:00.000Z",
            selectedItemId: "",
            dateConfig: { timeZone: "UTC" },
            canWrite: false,
            currentUserId: "33333333-3333-4333-8333-333333333333",
          }),
        dom.root,
      );
      try {
        const { signal } = new AbortController();
        const ask = async (from: string, to: string) => {
          calendar.onNeed!({ from, to }, signal);
          expect(calendar.load).toContainEqual({ from, to, state: "loading" });
          while (calendar.load!.some(({ state }) => state === "loading")) await Bun.sleep(1);
        };
        await ask("2026-04-27", "2026-06-22");
        await ask("2026-10-12", "2026-12-07");
        expect(requests).toHaveLength(2);
        for (const request of requests) {
          const url = new URL(request.href, "http://localhost");
          expect(url.pathname).toBe(`/app/spaces/${SPACE_ID}`);
          expect(url.searchParams.get("cv")).toBe("month");
          expect(url.searchParams.get("view")).toBe("calendar");
          expect(url.searchParams.get("cd")).toBe("2026-08-01");
        }
        expect(requests.map((request) => request.range)).toEqual([
          { from: "2026-04-27T00:00:00.000Z", to: "2026-06-22T00:00:00.000Z", includeTray: "false" },
          { from: "2026-10-12T00:00:00.000Z", to: "2026-12-07T00:00:00.000Z", includeTray: "false" },
        ]);
        expect(calendar.load).toEqual([{ from: "2026-04-27", to: "2026-12-07", state: "loaded" }]);
        expect(dom.window.location.search).toBe(new URL(base, "http://localhost").search);
      } finally {
        dispose();
        dom.cleanup();
      }
    });
  }
});
