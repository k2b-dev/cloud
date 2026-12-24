import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { installV2Globals } from "../../test/v2-dom";

test.skipIf(isServer)("a New task that fails says why and offers Try again, which tries again", async () => {
  const dom = createDomTestHarness();
  // v2 controls (the head search) check their elements against the DOM classes.
  installV2Globals(dom);
  const commands = await import("@k2b/cloud/browser/commands");
  const open = spyOn(commands, "openCommand").mockImplementation(() => Promise.reject(new Error("You cannot add tasks to this Space.")));
  const { default: SpacesOverview } = await import("./SpacesOverview.island");
  const dispose = render(
    () =>
      createComponent(SpacesOverview, {
        spaces: [],
        initialView: "mine",
        initialWork: { view: "mine", counts: { mine: 0, today: 0, upcoming: 0 }, rows: [], spaces: {}, nextOffset: null },
        initialPinnedSpaceIds: [],
        recentSpaceIds: [],
        unlistedSpaceCount: 0,
        initialActivity: { items: [], nextCursor: null },
        initialActivityError: null,
        dateConfig: { locale: "en", timeZone: "UTC" },
        now: "2026-08-20T12:00:00.000Z",
      }),
    dom.root,
  );
  const button = (label: string) =>
    // by its words, or by its name where it shows only its symbol (New task beside the sidebar's name, head rule 29.11.)
    Array.from(dom.document.querySelectorAll<HTMLElement>("button, a")).find(
      (element) => element.textContent?.trim() === label || element.getAttribute("aria-label") === label,
    );
  try {
    button("New task")!.click();
    await Bun.sleep(30);
    expect(open).toHaveBeenCalledTimes(1);
    expect(dom.document.body.textContent).toContain("You cannot add tasks to this Space.");
    button("Try again")!.click();
    await Bun.sleep(30);
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
    open.mockRestore();
    dom.cleanup();
  }
});
