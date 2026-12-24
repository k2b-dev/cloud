import { describe, expect, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { ViewType } from "../src/frontend/[id]/_components/settings/SpaceSettingsStore";

describe("the space the Spaces entry opens next", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const setup = async () => {
    const dom = createDomTestHarness();
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(dom.document, "visibilityState", { configurable: true, get: () => visibility });
    const { default: RememberSpace } = await import("../src/frontend/[id]/_components/workspace/RememberSpace");
    const { parseLastSpaceId, parseSpaceSettings, setLastSpaceId, writeSpaceSettings } = await import(
      "../src/frontend/[id]/_components/settings/SpaceSettingsStore"
    );
    const pages: Array<() => void> = [];
    return {
      open: (spaceId: string, view: ViewType = "list") =>
        pages.push(render(() => <RememberSpace spaceId={spaceId} view={view} />, dom.root)),
      setVisibility: (next: DocumentVisibilityState, event: "visibilitychange" | "pageshow" | "focus" = "visibilitychange") => {
        visibility = next;
        if (event !== "visibilitychange") dom.window.dispatchEvent(new dom.window.Event(event));
        else dom.document.dispatchEvent(new dom.window.Event("visibilitychange") as unknown as Event);
      },
      otherTabOpens: (spaceId: string) => setLastSpaceId(spaceId),
      last: () => parseLastSpaceId(dom.document.cookie),
      viewOf: (spaceId: string) => parseSpaceSettings(dom.document.cookie, spaceId).view,
      settingsChoose: (spaceId: string, view: ViewType) => writeSpaceSettings(spaceId, { view }),
      cleanup: () => {
        for (const dispose of pages) dispose();
        dom.cleanup();
      },
    };
  };

  test("ignores a space opened in a background tab until it is looked at", async () => {
    const page = await setup();
    try {
      page.otherTabOpens("spaceA");
      page.setVisibility("hidden");
      page.open("spaceB");
      expect(page.last()).toBe("spaceA");
      page.setVisibility("visible");
      expect(page.last()).toBe("spaceB");
    } finally {
      page.cleanup();
    }
  });

  test.each(["visibilitychange", "pageshow", "focus"] as const)(
    "takes over again when its page is shown or focused again (%s)",
    async (event) => {
      const page = await setup();
      try {
        page.open("spaceA");
        expect(page.last()).toBe("spaceA");
        page.setVisibility("hidden");
        page.otherTabOpens("spaceB");
        page.setVisibility("visible", event);
        expect(page.last()).toBe("spaceA");
      } finally {
        page.cleanup();
      }
    },
  );

  // #1177: Spaces reopened the last Space, but in its stored default view instead of the one it was left in.
  test("a Space opens next in the view it was left in", async () => {
    const page = await setup();
    try {
      page.open("spaceA", "kanban");
      expect(page.viewOf("spaceA")).toBe("kanban");
      page.open("spaceA", "calendar");
      expect(page.viewOf("spaceA")).toBe("calendar");
    } finally {
      page.cleanup();
    }
  });

  test("a view seen only in a background tab is not the one the Space was left in", async () => {
    const page = await setup();
    try {
      page.setVisibility("hidden");
      page.open("spaceA", "table");
      expect(page.viewOf("spaceA")).toBe("list");
      page.setVisibility("visible");
      expect(page.viewOf("spaceA")).toBe("table");
    } finally {
      page.cleanup();
    }
  });

  test("a view chosen in the settings stays when the tab is shown again", async () => {
    const page = await setup();
    try {
      page.open("spaceA", "kanban");
      page.settingsChoose("spaceA", "calendar");
      page.setVisibility("hidden");
      page.setVisibility("visible", "focus");
      expect(page.viewOf("spaceA")).toBe("calendar");
    } finally {
      page.cleanup();
    }
  });
});
