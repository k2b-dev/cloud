import { afterAll, beforeAll, expect, test } from "bun:test";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { describeV2Page, measureV2Layout } from "./testing";

let browser: Browser;
let script: string;
const css = await Bun.file(import.meta.dir + "/v2.css").text();
beforeAll(async () => {
  [browser, script] = await Promise.all([launchBrowser(), bundleV2Entry("v2-touch.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}
async function withPage(width: number, run: (page: Page) => Promise<void>, scene: "table" | "tiles" | "list" = "list", hasTouch = true) {
  const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch });
  const errors = pageErrors(page);
  page.setDefaultTimeout(8000);
  try {
    await page.setContent(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}
 body{margin:0} #root{position:fixed;inset:0;display:grid;grid-template-rows:minmax(0,1fr) 64px} .ti{display:inline-block;width:1em;height:1em}
 </style><body class="k2-ui" data-${scene}><div id="root"></div></body></html>`);
    await page.addScriptTag({ content: script });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}
test(
  "tile names include their visible words and quantities remain legible on a dark page",
  () =>
    withPage(
      390,
      async (page) => {
        await page.addScriptTag({ path: Bun.resolveSync("axe-core/axe.min.js", import.meta.dir) });
        await page.getByText("2 in order").waitFor();
        for (const theme of ["light", "dark"]) {
          await page.evaluate((value) => {
            document.body.dataset.theme = value;
          }, theme);
          await settled(page);
          const failures = await page.evaluate(async () => {
            const { violations } = await window.axe!.run(document, { runOnly: ["label-content-name-mismatch", "color-contrast"] });
            return violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]);
          });
          expect(failures).toEqual([]);
        }
      },
      "tiles",
    ),
  25000,
);

for (const width of [320, 820, 1180]) {
  test(
    "Touch workspace at " + width + " keeps navigation and selection apart",
    () =>
      withPage(width, async (page) => {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const menu = button("Menu");
        const first = page.getByRole("listitem").first();
        const box = first.getByRole("checkbox");
        expect((await menu.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
        expect((await button("Normal").boundingBox())!.height).toBeLessThan(48);
        const area = await first.boundingBox();
        expect(await describeV2Page(page)).toContain("Workspace");
        expect((await measureV2Layout(page, { root: "[data-k2-touch]" })).problems).toEqual([]);
        await first.tap({ position: { x: area!.width / 2, y: area!.height / 2 } });
        await settled(page);
        expect(await box.isChecked()).toBe(true);
        await button("Continue").waitFor({ state: "hidden" });
        expect(await first.boundingBox()).toEqual(area);
        expect(await first.evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        const dock = await button("Back").boundingBox();
        const selection = await page.getByRole("toolbar").boundingBox();
        expect(dock!.x + dock!.width <= selection!.x || selection!.y + selection!.height <= dock!.y).toBe(true);
        await button("Open Item 1").focus();
        await page.keyboard.press("Enter");
        const field = page.getByRole("textbox");
        await field.waitFor();
        expect(await field.evaluate((e) => getComputedStyle(e).fontSize)).toBe("16px");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await settled(page);
        expect(await button("Open Item 1").evaluate((e) => e === document.activeElement)).toBe(true);
        expect(await box.isChecked()).toBe(true);
        await box.press("Space");
        expect(await box.isChecked()).toBe(false);
        const last = button("Open Item 48");
        await last.evaluate((e) => e.scrollIntoView({ block: "start" }));
        await settled(page);
        const rect = await last.boundingBox();
        expect(rect!.height).toBeGreaterThanOrEqual(48);
        expect(rect!.y + rect!.height).toBeLessThanOrEqual((await button("Continue").boundingBox())!.y);
        await menu.tap();
        await page.getByRole("dialog", { name: "Menu" }).waitFor();
        await page.setViewportSize({ width: 700, height: width });
        await button("Exit").tap();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
      }),
    30000,
  );
}

test(
  "touch selection shows round 44 px controls without fill, concentric, and no keyboard hints, even with a trackpad",
  () =>
    withPage(
      1180,
      async (page) => {
        const box = page.getByRole("checkbox").first();
        await box.press("Space");
        const bar = page.getByRole("toolbar", { name: "Selection" });
        await bar.waitFor();
        for (const width of [1180, 820, 390, 320]) {
          await page.setViewportSize({ width, height: 700 });
          await settled(page);
          const layout = await bar.evaluate((el) => {
            const buttons = Array.from(el.querySelectorAll("button")).filter((node) => node.getClientRects().length);
            const outer = el.getBoundingClientRect();
            const last = buttons[buttons.length - 1]!;
            const inner = last.getBoundingClientRect();
            return {
              hints: Array.from(el.querySelectorAll("kbd")).some((node) => node.getClientRects().length),
              // a radius past half a box draws as half: the bar's and the round control's ends share one centre
              corner:
                Math.min(parseFloat(getComputedStyle(el).borderTopRightRadius), outer.height / 2) -
                Math.min(parseFloat(getComputedStyle(last).borderTopRightRadius), inner.height / 2),
              inset: [inner.top - outer.top, outer.right - inner.right, outer.bottom - inner.bottom],
              fills: buttons.map((node) => getComputedStyle(node).backgroundColor),
              heights: buttons.map((node) => node.getBoundingClientRect().height),
            };
          });
          expect(layout.hints).toBe(false);
          expect(layout.inset).toEqual([layout.corner, layout.corner, layout.corner]);
          expect(layout.heights).toEqual([44, 44, 44]);
          // the bar has no filled button (#7009): only the number is a blue area
          expect(layout.fills).toEqual(["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);
        }
        await bar.getByRole("button", { name: "Review" }).press("Escape");
        await bar.waitFor({ state: "hidden" });
        expect(await box.isChecked()).toBe(false);
      },
      "list",
      false,
    ),
  30000,
);

test(
  "Press feedback clears on a drag or cancellation without selecting a row",
  () =>
    withPage(768, async (page) => {
      const box = page.getByRole("checkbox").nth(1);
      const row = page.getByRole("listitem").nth(1);
      const start = { pointerType: "touch", pointerId: 5, isPrimary: true, clientX: 80, clientY: 100 };
      for (const end of ["pointercancel", "pointermove", "pointerup"]) {
        await box.dispatchEvent("pointerdown", start);
        expect(await row.getAttribute("data-touch-press")).toBe("");
        await box.dispatchEvent(end, { ...start, clientY: 130 });
        if (end === "pointerup") {
          expect(await row.getAttribute("data-touch-press")).toBe("");
          await page.locator("[data-touch-press]").waitFor({ state: "detached" });
        }
        expect(await row.getAttribute("data-touch-press")).toBeNull();
        expect(await box.isChecked()).toBe(false);
      }
    }),
  30000,
);

test(
  "the wrapped rows of a virtual phone table lose both lines on hover, press and selection",
  () =>
    withPage(
      390,
      async (page) => {
        const box = page.getByRole("checkbox", { name: "Item 3", exact: true });
        const row = page.getByRole("listitem").filter({ has: box });
        const borders = async () => {
          await settled(page);
          return box.evaluate((input) => {
            const current = input.closest(".k2-row");
            const previous = current?.closest(".k2-virtual-item")?.previousElementSibling?.querySelector(".k2-row");
            if (!current || !previous) throw new Error("Missing neighbouring virtual rows");
            // in a long list the row covers the line above it in the colour the list stands on
            const cover = getComputedStyle(current, "::before");
            const ground = document.createElement("i");
            ground.style.background = "var(--k2-row-ground)";
            current.append(ground);
            const covered =
              cover.content === '""' &&
              Number.parseFloat(cover.height) >= 1 &&
              cover.top === `-${cover.height}` &&
              cover.backgroundColor === getComputedStyle(ground).backgroundColor;
            ground.remove();
            const edge = (el: Element) => getComputedStyle(el).borderBottomColor;
            return [covered ? "rgba(0, 0, 0, 0)" : edge(previous), edge(current)];
          });
        };
        const clear = ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"];
        const initial = await borders();
        expect(initial).not.toEqual(clear);
        await hoverInPlace(row);
        expect(await borders()).toEqual(clear);
        await page.mouse.move(0, 0);
        expect(await borders()).toEqual(initial);
        const press = { pointerType: "touch", pointerId: 7, isPrimary: true };
        await box.dispatchEvent("pointerdown", press);
        expect(await borders()).toEqual(clear);
        await box.dispatchEvent("pointercancel", press);
        expect(await borders()).toEqual(initial);
        await box.press("Space");
        expect(await borders()).toEqual(clear);
        await box.press("Space");
        expect(await borders()).toEqual(initial);
      },
      "table",
      false,
    ),
  30000,
);

for (const width of [390, 768, 1440]) {
  test(
    "Table selects once, with its own detail action at " + width,
    () =>
      withPage(
        width,
        async (page) => {
          const mobile = width < 480;
          const check = (name: string) => page.getByRole("checkbox", { name, exact: true });
          const first = check("Item 1");
          const button = page.getByRole("button", { name: "Open Item 1", exact: true });
          if (!mobile) {
            const table = page.getByRole("table");
            const edge = await table.getByRole("columnheader").last().boundingBox();
            const area = await table.boundingBox();
            expect(edge!.x + edge!.width).toBeCloseTo(area!.x + area!.width, 0);
          }
          expect(await first.isChecked()).toBe(false);
          await page
            .getByText("Item 1", { exact: true })
            .filter({ visible: true })
            .evaluate((e) => {
              const rect = e.getBoundingClientRect();
              const target = document.elementFromPoint(rect.x + 5, rect.y + 6);
              if (!(target instanceof HTMLElement)) throw Error("No target");
              target.click();
            });
          await settled(page);
          expect(await first.isChecked()).toBe(true);
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          if (!mobile) {
            expect(await check("All items").evaluate((e) => e.matches(":indeterminate"))).toBe(true);
            await check("All items").tap();
            expect(await check("Item 3").isChecked()).toBe(true);
            expect(await check("Item 2").isChecked()).toBe(false);
          }
          await settled(page);
          expect((await button.boundingBox())!.width).toBeGreaterThanOrEqual(48);
          expect(await button.evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
          expect((await measureV2Layout(page, { root: "[data-k2-touch]" })).problems).toEqual([]);
          await button.tap();
          await page.getByRole("dialog", { name: "Item 1" }).waitFor();
          await page.keyboard.press("Escape");
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          await settled(page);
          expect(await first.isChecked()).toBe(true);
          const scroller = page.locator(mobile ? "[data-k2-touch] .k2-scroll" : ".k2-table-scroll").first();
          const header = page.getByRole("columnheader", { name: "Item", exact: true });
          const headY = mobile ? 0 : (await header.boundingBox())!.y;
          await scroller.evaluate((e) => {
            e.scrollTop = e.scrollHeight;
          });
          const last = page.getByRole("button", { name: "Open Item 400", exact: true });
          await last.waitFor();
          await settled(page);
          if (!mobile) expect((await header.boundingBox())!.y).toBeCloseTo(headY, 0);
          await check("Item 230").waitFor({ state: "hidden" });
          const lastBox = await last.boundingBox();
          expect(lastBox!.y + lastBox!.height).toBeLessThanOrEqual((await page.getByRole("toolbar").boundingBox())!.y);
        },
        "table",
      ),
    30000,
  );
}
