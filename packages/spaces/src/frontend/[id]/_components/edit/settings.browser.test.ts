import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs } from "../../../../../../ui/test/browser";
import { createScreenBrowser, layoutProblems, phone, type View, wide } from "../../../../../test/v2-screen-browser";

// A Space's settings on v2 in a real browser: one head row with its four tabs, on the phone too.
const screen = createScreenBrowser(resolve(import.meta.dir, "settings.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

const TABS = ["General", "Workflow", "Integrations", "Access"];
const open = (view: View, state = "", address = "/app/spaces/Space1/settings") =>
  screen.open(view, address, {
    pages: ["/app/spaces/Space1/settings"],
    state,
    api: (url) => (url.pathname.endsWith("/wormholes") ? [] : undefined),
  });

describe("a Space's settings on v2", () => {
  for (const view of [wide, phone])
    for (const state of ["", "worst"])
      test(`${view.name}${state ? " worst case" : ""}: the four tabs stand whole in the one head row and the v2 rules hold`, async () => {
        const { context, tab } = await open(view, state);
        try {
          const head = tab.locator('[data-slot="head"] > [data-k2-part="Bar"]').first();
          const links = head.locator('[data-k2-part="Tabs"] a');
          expect(await links.evaluateAll((all) => all.map((link) => link.textContent?.trim()))).toEqual(TABS);
          // Every tab stands whole on the screen, in the head's one row.
          const box = await head.boundingBox();
          for (const name of TABS) {
            const link = await head.getByRole("link", { name }).boundingBox();
            expect(link && box && link.width > 0 && link.x >= 0 && link.x + link.width <= view.width && link.y >= box.y).toBe(true);
          }
          // The pane carries no head of its own: the tabs are not a second row.
          expect(await tab.locator('[data-k2-part="Pane"] [data-k2-part="Tabs"]').count()).toBe(0);
          // The tabs lead the head, on its text edge, as a Space's views do.
          const first = await links.first().boundingBox();
          expect(first && box && first.x - box.x <= 24).toBe(true);
          expect(await layoutProblems(tab)).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
});
