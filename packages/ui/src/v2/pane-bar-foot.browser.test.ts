import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { measureV2Layout } from "./testing";
import { textEdge } from "./tokens";

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
let browser: Browser;
let client: string;
let markup: string;
let splitClient: string;
let splitMarkup: string;
beforeAll(async () => {
  [browser, client, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-pane-bar-foot"), serverMarkup("../v2-pane-bar-foot")]);
  [splitClient, splitMarkup] = await Promise.all([demoBundle("../v2-pane-bar-foot-split"), serverMarkup("../v2-pane-bar-foot-split")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const place = (page: Page) =>
  page.locator('[data-slot="foot"]').evaluate((foot) => {
    const pane = foot.closest(".k2-pane")!.getBoundingClientRect();
    const box = foot.getBoundingClientRect();
    const text = foot.querySelector(".k2-text")!;
    const start = text.getBoundingClientRect();
    const trigger = foot.querySelector("button")!.getBoundingClientRect();
    const end = foot.querySelector('[data-k2-part="Bar"] > .k2-bar-end')!.getBoundingClientRect();
    return {
      bottom: pane.bottom - box.bottom,
      left: start.left - pane.left,
      right: pane.right - trigger.right,
      whole:
        text.scrollWidth <= text.clientWidth &&
        start.right < trigger.left &&
        trigger.left >= end.left &&
        trigger.top >= end.top &&
        trigger.bottom <= end.bottom,
      line: getComputedStyle(foot).borderTopWidth,
      extraLine: [...foot.querySelectorAll(".k2-bar")].some((bar) => getComputedStyle(bar).borderBottomWidth !== "0px"),
    };
  });

for (const width of [1440, 390, 320])
  test(`${width} px: a Bar spans the foot at the bottom of a short pane and scrolls after long content`, async () => {
    const phone = width < textEdge.phoneBelow;
    const edge = phone ? textEdge.phone : textEdge.wide;
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: phone });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><style>${css}#root{position:fixed;inset:0;display:flex}solid-island{display:contents}</style><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
      );
      await settled(page);
      const short = await place(page);
      expect(short).toEqual({ bottom: 0, left: edge, right: edge, whole: true, line: "1px", extraLine: false });
      // The server can put just the Bar in an island. Its wrapper must not change the layout.
      await page.locator('[data-slot="foot"] [data-k2-part="Bar"]').evaluate((bar) => {
        const island = document.createElement("solid-island");
        bar.replaceWith(island);
        island.append(bar);
      });
      await settled(page);
      expect(await place(page)).toEqual(short);
      await page.evaluate(() => {
        document.body.dataset.theme = "dark";
      });
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__mounted);
      await settled(page);
      expect(await place(page)).toEqual(short);
      expect((await measureV2Layout(page)).problems).toEqual([]);

      const trigger = page.getByRole("button", { name: "Bis zu 10.000 Zeilen" });
      await trigger.press("Enter");
      const note = page.getByText("Die Ausgabe ist begrenzt.");
      await note.waitFor();
      await page.keyboard.press("Escape");
      await note.waitFor({ state: "hidden" });
      await settled(page);
      expect(await trigger.evaluate((button) => button === document.activeElement)).toBe(true);

      await page.setViewportSize({ width, height: 300 });
      await settled(page);
      const long = await page.locator('[data-slot="foot"]').evaluate((foot) => {
        const top = foot.getBoundingClientRect().top;
        return { below: top >= innerHeight, gap: top - foot.previousElementSibling!.getBoundingClientRect().bottom };
      });
      expect(long).toEqual({ below: true, gap: 0 });
      await page.locator(".k2-scroll").evaluate((scroll) => {
        scroll.scrollTop = scroll.scrollHeight;
      });
      await settled(page);
      expect(await place(page)).toEqual(short);

      await page.setViewportSize({ width, height: 800 });
      await page.getByRole("textbox").fill("SELECT 2");
      await settled(page);
      const form = await page.locator('[data-slot="foot"]').evaluate((foot) => {
        const field = document.querySelector(".k2-field")!.getBoundingClientRect();
        const input = document.querySelector(".k2-input")!.getBoundingClientRect();
        return {
          gap: foot.getBoundingClientRect().top - foot.previousElementSibling!.getBoundingClientRect().bottom,
          width: field.width,
          right: foot.querySelector("button")!.getBoundingClientRect().right - input.right,
        };
      });
      expect(form).toEqual({ gap: 0, width: Math.min(width, 600), right: 0 });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("a split with a side drawer keeps the two-sided foot at the page bottom until the rows need more space", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  page.setDefaultTimeout(3000);
  const bottom = () =>
    page.locator('[data-slot="foot"]').evaluate((foot) => {
      const main = foot.closest(".k2-ws-main")!.getBoundingClientRect();
      return main.bottom - foot.querySelector(".k2-bar")!.getBoundingClientRect().bottom;
    });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><style>${css}#root{position:fixed;inset:0;display:flex}</style><body class="k2-ui"><div id="root">${splitMarkup}</div></body></html>`,
    );
    await settled(page);
    expect(await bottom()).toBe(0);
    await page.addScriptTag({ content: splitClient });
    await page.waitForFunction(() => window.__mounted);
    const trigger = page.getByRole("button", { name: "Schema" });
    const query = page.getByRole("textbox");
    const split = page.locator(".k2-split");
    for (const width of [390, 1080, 1440, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await trigger.waitFor({ state: width < 1340 ? "visible" : "hidden" });
      await query.fill("table short");
      await settled(page);
      expect(await bottom(), `short at ${width}`).toBe(0);
      if (width >= 1340) continue;
      await query.fill("table long");
      await settled(page);
      expect(await bottom()).toBeLessThan(0);
      await split.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await settled(page);
      expect(await bottom(), `long at ${width}`).toBe(0);
      expect(await split.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      await query.fill("table short");
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("only a two-sided, scrolling Bar takes the full width and follows the last table row", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><style>${css}#root{position:fixed;inset:0;display:flex}</style><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__mounted);
    const mode = async (value: string) => {
      await page.getByRole("textbox").fill(value);
      await settled(page);
      return page.locator('[data-slot="foot"]').evaluate((foot) => {
        const bar = foot.firstElementChild!.getBoundingClientRect();
        const previous = foot.previousElementSibling!.getBoundingClientRect();
        const pane = foot.closest(".k2-pane")!.getBoundingClientRect();
        return { width: bar.width, gap: bar.top - previous.bottom, bottom: pane.bottom - bar.bottom, full: pane.width === bar.width };
      });
    };
    for (const shape of ["end only", "start only", "fixed"]) {
      expect(await mode(shape)).toMatchObject({ width: 600, gap: 1 });
    }
    const short = await mode("table short");
    expect(short).toMatchObject({ full: true, bottom: 0 });
    expect(short.gap).toBeGreaterThan(0);
    const long = await mode("table long");
    expect(long).toMatchObject({ full: true, gap: 0 });
    expect(long.bottom).toBeLessThan(0);
    await page.locator(".k2-scroll").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await settled(page);
    expect((await place(page)).bottom).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
