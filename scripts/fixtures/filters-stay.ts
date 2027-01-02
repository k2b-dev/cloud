/**
 * The filters of a list stay where they are when a filter takes away what stands above them: on the real page, with a
 * quick, a slow and a failed answer of the server, on a desk and on a phone. The pages run in the harness of
 * `page-swap-app.ts`.
 */
import { expect, test } from "bun:test";
import { pageErrors, settled } from "../../packages/ui/test/browser";
import { columnMounted, type PageSwapApp } from "./page-swap-app";

export type ShorterPage = {
  /** Where the page opens with something above its filters that only some results have, or a part that did not apply. */
  address: string;
  /** The filter and the value that take it away, in the words of the page. */
  field: string;
  /** Nothing for a list that has only a search: `field` is then the word that is sent. */
  option?: string;
  /** What goes. */
  goes: string;
  /** Nothing matches the filter, so no row follows. */
  empty?: boolean;
  /** What a page says that draws a failed answer itself. Without it the page is not asked for a failed answer. */
  failure?: string;
};

export const filtersStay = (app: () => PageSwapApp, pages: Record<string, ShorterPage>, setDown: (down: boolean) => void = () => {}) => {
  for (const [name, { address, field, option, goes, empty, failure }] of Object.entries(pages))
    for (const width of [390, 1440])
      for (const comes of failure ? (["quick", "slow", "failed"] as const) : (["quick", "slow"] as const))
        test(`${width}: ${name}, ${comes} answer: a filter that shortens what stands above moves neither the filters nor the first row`, async () => {
          const { browser, origin } = app();
          const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce", locale: "en" });
          page.setDefaultTimeout(10_000);
          const errors = pageErrors(page);
          const filters = page.locator("[data-nav-root] .k2-filters");
          const above = page.locator("[data-nav-root]").locator(goes);
          /** The top of the filters, and of what follows them and the first drawn row without the filters' own height. */
          const places = () =>
            filters.evaluate((bar) => {
              const box = bar.getBoundingClientRect();
              const top = (elements: Iterable<Element>) => {
                const first = [...elements].map((element) => element.getBoundingClientRect()).find((rect) => rect.height > 0);
                return first && Math.round(first.top - box.height);
              };
              const pane = bar.closest(".k2-pane")!;
              const following = [...pane.querySelectorAll("*")].filter(
                (element) => bar.compareDocumentPosition(element) === Node.DOCUMENT_POSITION_FOLLOWING,
              );
              return {
                bar: Math.round(box.top),
                list: top(following),
                row: top(pane.querySelectorAll('[data-virtual-index="0"], tbody tr')),
              };
            });
          const gate = Promise.withResolvers<void>();
          try {
            await page.goto(origin + address);
            await columnMounted(page);
            await settled(page);
            expect(await above.count()).toBeGreaterThan(0);
            // on a long page a person scrolls to the filters first; a press would do it too, after the first look
            await filters.evaluate((bar) => bar.scrollIntoView({ block: "center" }));
            await settled(page);
            const before = await places();
            expect(before.list).toBeGreaterThanOrEqual(before.bar);
            await page.route(`${origin}${new URL(origin + address).pathname}**`, async (route) => {
              if (comes !== "quick") await gate.promise;
              await route.continue();
            });
            setDown(comes === "failed");
            const old = await filters.elementHandle();
            if (option === undefined) {
              await filters.getByRole("searchbox").click();
              await page.keyboard.type(field);
              await page.keyboard.press("Enter");
            } else {
              // a filter that is set is changed at its words, on the phone only one that is always set; the others are in a
              // menu, or in the phone's sheet
              const set = filters.locator(width > 600 ? ".k2-stmt-b" : ".k2-stmt[data-fixed] .k2-stmt-b", { hasText: field });
              if ((await set.count()) > 0) await set.click();
              else {
                await filters
                  .getByRole("button", { name: /Filter/ })
                  .first()
                  .click();
                await settled(page);
                await page
                  .getByRole("menuitem", { name: field, exact: true })
                  .or(page.locator(".k2-fsheet-row", { hasText: field }))
                  .first()
                  .click();
              }
              await settled(page);
              await page
                .getByRole("option", { name: option, exact: true })
                .or(page.getByRole("radio", { name: option, exact: true }))
                .or(page.getByRole("menuitemradio", { name: option, exact: true }))
                .first()
                .click();
            }
            const arrived = async () => {
              gate.resolve();
              await page.waitForFunction((bar) => !bar?.isConnected, old);
              await columnMounted(page);
              await settled(page);
            };
            if (comes === "quick") await arrived();
            await settled(page);
            // closes the menu; in the search it would take the word away
            if (option !== undefined) await page.keyboard.press("Escape");
            await settled(page);
            // a press elsewhere: nobody uses the filters any more
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await settled(page);
            if (comes !== "quick") {
              expect((await places()).bar, "while it loads").toBe(before.bar);
              await arrived();
            }
            if (comes === "failed") expect(await page.getByText(failure!).count()).toBeGreaterThan(0);
            expect(await above.count()).toBe(0);
            const after = await places();
            if (process.env.SEARCH_PLACE_LOG) console.log("SHORTER", width, name, comes, before, after);
            expect(after.bar).toBe(before.bar);
            if (comes !== "failed") expect(after.list).toBe(before.list);
            if (comes !== "failed" && !empty) expect(after.row).toBe(before.row);
            expect(errors).toEqual([]);
          } finally {
            setDown(false);
            gate.resolve();
            await page.close();
          }
        });
};
