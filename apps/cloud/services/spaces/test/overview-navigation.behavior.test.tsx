import { describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { toWorkPage } from "../src/frontend/overview-rows";
import { installV2Globals } from "./v2-dom";

describe("Spaces overview navigation", () => {
  if (isServer) {
    test.skip("runs with browser conditions", () => {});
    return;
  }

  test("keeps the selected work view in the URL and restores it from history", async () => {
    const dom = createDomTestHarness();
    // v2 controls (the head's tabs, the sidebar) check their elements against the DOM classes.
    installV2Globals(dom);
    const previousCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
    Object.defineProperty(globalThis, "CSS", { configurable: true, value: dom.window.CSS });
    dom.window.history.replaceState(null, "", "/app/spaces");
    const { default: SpacesOverview } = await import("../src/frontend/SpacesOverview.island");
    const dispose = render(
      () =>
        createComponent(SpacesOverview, {
          spaces: [],
          initialView: "mine",
          initialPinnedSpaceIds: [],
          recentSpaceIds: [],
          unlistedSpaceCount: 0,
          initialWork: toWorkPage({ view: "mine", items: [], counts: { mine: 0, today: 0, upcoming: 0 }, nextOffset: null }),
          initialActivity: { items: [], nextCursor: null },
          initialActivityError: null,
          dateConfig: { locale: "en", timeZone: "Europe/Berlin", firstDayOfWeek: 1 },
          now: "2026-08-20T12:00:00.000Z",
        }),
      dom.root,
    );
    try {
      const option = (label: string) =>
        Array.from(dom.root.querySelectorAll<HTMLAnchorElement>('[data-k2-part="Tabs"] a')).find((button) =>
          button.textContent?.startsWith(label),
        )!;
      const today = option("Today");
      const upcoming = option("Upcoming");
      expect(today).toBeDefined();
      expect(upcoming).toBeDefined();
      expect(option("For me").getAttribute("aria-current")).toBe("page");
      today.focus();
      today.click();
      expect(window.location.search).toBe("?view=today");
      expect(today.getAttribute("aria-current")).toBe("page");
      expect(document.activeElement).toBe(today);
      const length = window.history.length;
      today.click();
      expect(window.history.length).toBe(length);
      dom.window.history.replaceState(null, "", "/app/spaces?view=upcoming");
      dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
      expect(upcoming.getAttribute("aria-current")).toBe("page");
      expect(today.getAttribute("aria-current")).toBeNull();
    } finally {
      dispose();
      dom.cleanup();
      if (previousCss) Object.defineProperty(globalThis, "CSS", previousCss);
      else Reflect.deleteProperty(globalThis, "CSS");
    }
  });
});
