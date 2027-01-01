import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, openDemo, serverMarkup } from "../../test/v2-behavior/harness";

const css =
  (await Bun.file(new URL("v2.css", import.meta.url)).text()) +
  "html,body{margin:0}#root{display:flex;height:100dvh}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-list-filters"), serverMarkup("../v2-list-filters")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// Even if the filter is declared first, the pane's status summary meets the head of the neighbouring
// pane. Search and its conditions follow it, also in server HTML, before the screen becomes interactive.
function stacked() {
  const tabs = document.querySelector(".k2-tabs-nav")!.getBoundingClientRect();
  const summary = document.querySelector(".k2-pane > [data-slot=status] > [data-status-row]")?.getBoundingClientRect();
  const bar = document.querySelector(".k2-fbar")!.getBoundingClientRect();
  return !!summary && tabs.bottom <= summary.top + 1 && Math.abs(summary.bottom - bar.top) < 1;
}

for (const width of [1440, 900, 390])
  test(`list search and six conditions use the pane's width at ${width}`, async () => {
    const page = await openDemo(browser, bundle, css, {
      markup,
      width,
      head: ['document.documentElement.classList.add("k2-ui")'],
      before: `document.body.dataset.stacked = String((${stacked.toString()})())`,
    });
    const errors = pageErrors(page);
    try {
      expect(
        await page.locator('.k2-ws-main > [data-slot="head"] > .k2-bar').evaluate((node) => getComputedStyle(node).borderBottomWidth),
      ).toBe("0px");
      expect(await page.locator("body").getAttribute("data-stacked")).toBe("true");
      expect(await page.evaluate(stacked)).toBe(true);
      const bar = page.locator(".k2-fbar");
      const input = bar.locator("input[type=search]");
      for (const room of width === 1440 ? [1400, 768, 767, 709, 1400] : [width]) {
        await bar.evaluate((root, w) => {
          (root as HTMLElement).style.width = w + "px";
        }, room);
        await settled(page);
        const pos = await bar.evaluate((bar) => {
          const box = (el: Element) => el.getBoundingClientRect();
          const line = box(bar.querySelector(".k2-fbar-line")!);
          const filter = [...bar.querySelectorAll(".k2-fbar-line :is(.k2-fbar-add,.k2-fbar-fold) button")].filter((b) => box(b).width > 0);
          const statements = [...bar.querySelectorAll(".k2-stmt")];
          const search = box(bar.querySelector("input")!);
          return {
            width: box(bar).width,
            overflow: bar.scrollWidth - bar.clientWidth,
            count: filter.length,
            filter: Boolean(filter[0]?.querySelector(".ti-filter")),
            beside:
              filter[0] &&
              Math.abs(box(filter[0]).left - search.right) < 55 &&
              Math.abs(box(filter[0]).top + box(filter[0]).height / 2 - search.top - search.height / 2) < 3,
            below: statements.every((s) => box(s).top >= line.bottom && box(s).width > 0),
            visible: statements.length,
            room:
              box(bar).top >= box(document.querySelector(".k2-tabs-nav")!).bottom - 1 &&
              box(document.querySelector("#rows")!).top >= box(bar).bottom - 1,
            tail: box(bar.querySelector(".k2-fbar-tail")!).width > 0,
            compact: box(bar.querySelector(".k2-fbar-fold")!).width > 0,
          };
        });
        expect(pos).toEqual({
          width: room,
          overflow: 0,
          count: 1,
          filter: true,
          beside: true,
          below: true,
          visible: 6,
          room: true,
          tail: room >= 768,
          compact: room < 768,
        });
        expect(await bar.getByText("623 Artikel").count()).toBe(0);
        expect(await bar.locator(".k2-fbar-n").count()).toBe(0);
        expect(await input.inputValue()).toBe("Glas");
      }
      expect(await bar.locator(".k2-order button").count()).toBe(0);
      if (width === 1440) {
        await bar.locator(".k2-fbar-display button").click();
        await page.getByText("Kacheln", { exact: true }).last().click();
        expect(await page.locator("[data-status-row]").count()).toBe(0);
        expect(await page.locator(".k2-pane > .k2-scroll > .k2-filters > .k2-fbar").count()).toBe(1);
        const sort = bar.locator(".k2-order button");
        expect(await sort.innerText()).toBe("");
        expect(await sort.getAttribute("aria-label")).toContain("Bezeichnung");
        await sort.focus();
        await page.keyboard.press("Enter");
        const choices = page.getByRole("menuitemradio");
        await choices.last().waitFor();
        await choices.last().focus();
        await page.keyboard.press("Enter");
        await page.locator('#rows[data-sort="desc"]').waitFor();
        await bar.locator(".k2-fbar-display button").click();
        await page.getByText("Liste", { exact: true }).last().click();
        await sort.waitFor({ state: "detached" });
        expect(await page.evaluate(stacked)).toBe(true);
        expect(await page.locator("#rows").getAttribute("data-sort")).toBe("desc");
      }
      if (width === 390) {
        await bar.getByRole("button", { name: "Filter", exact: true }).click();
        const sheet = page.getByRole("dialog", { name: "Ansicht" });
        await sheet.waitFor();
        await settled(page);
        await sheet.getByText("Liste", { exact: true }).click();
        await page.getByText("Kacheln", { exact: true }).last().click();
        await page.locator("#rows").getByText("tiles").waitFor({ state: "attached" });
        await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "hidden" });
      }
      await bar.locator(".k2-fbar-reset button").click();
      await bar.locator(".k2-fbar-flow").waitFor({ state: "hidden" });
      expect(await input.inputValue()).toBe("Glas");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
