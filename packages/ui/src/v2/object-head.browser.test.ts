import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-object-head.client";
import { measureV2Layout } from "./testing";

// A record's own head (test/v2-object-head.client.tsx), as accounts-v2-mockup v4 measures it: on the app's tint, the
// sign of 40 px and the name in 18/600 with one quiet line, the deeds at the end; the facts label over value, 36 px
// apart, starting where the name starts (two by two on the phone); the problem; the tabs as the head's last line, the
// open tab's mark on the head's bottom line. In the start of a head bar, RecordHead stays the identity in the line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-object-head.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const measure = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>('.k2-ohead[data-k2-part="RecordHead"]')!;
    const box = (element: Element) => element.getBoundingClientRect();
    const sign = box(head.querySelector(".k2-ohead-top > .k2-av")!);
    const name = head.querySelector(".k2-record-title")!;
    const facts = [...head.querySelectorAll(".k2-ohead-fact")].map((fact) => ({
      label: box(fact.querySelector("dt")!),
      value: box(fact.querySelector("dd")!),
    }));
    const open = head.querySelector('.k2-tab[aria-current="page"]')!;
    const style = getComputedStyle(name);
    return {
      tinted: getComputedStyle(head).backgroundColor !== getComputedStyle(document.body).backgroundColor,
      sign: [Math.round(sign.width), Math.round(sign.height)],
      name: [style.fontSize, style.fontWeight, Math.round(box(name).left - sign.right)],
      factsStart: Math.round(facts[0]!.label.left - box(name).left),
      gaps: facts.slice(1).map((fact, index) => Math.round(fact.label.left - facts[index]!.value.right)),
      tops: facts.map((fact) => Math.round(fact.label.top)),
      labelOverValue: facts.every((fact) => fact.value.top >= fact.label.bottom),
      problem: Math.round(box(head.querySelector(".k2-ohead-problem")!).left - box(name).left),
      tabsStart: Math.round(box(head.querySelector(".k2-ohead-tabs")!).left - box(name).left),
      // the open tab's mark lies on the head's bottom line
      mark: Math.round(box(open).bottom - box(head).bottom),
      // the identity in a bar's start keeps its line: no block head there
      inBar: document.querySelectorAll('[data-k2-part="Bar"] .k2-ohead').length,
      barName: document.querySelector('[data-k2-part="Bar"] .k2-bar-start .k2-record-name') !== null,
    };
  });

test("1440 px: a record's own head keeps the mockup's numbers", async () => {
  await withPage(1440, async (page) => {
    const head = await measure(page);
    expect(head).toMatchObject({
      tinted: true,
      sign: [40, 40],
      name: ["18px", "600", 14],
      factsStart: 0,
      labelOverValue: true,
      problem: 0,
      tabsStart: 0,
      inBar: 0,
      barName: true,
    });
    expect(head.gaps.every((gap) => gap === 36)).toBe(true);
    expect(new Set(head.tops).size).toBe(1);
    expect(Math.abs(head.mark)).toBeLessThanOrEqual(1);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
});

test("390 px: the facts stand two by two from the head's edge, the deeds under them, the tabs still on its bottom line", async () => {
  await withPage(390, async (page) => {
    const head = await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>(".k2-ohead")!;
      const edge = element.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(element).paddingLeft);
      const facts = [...element.querySelectorAll(".k2-ohead-fact")].map((fact) => fact.getBoundingClientRect());
      const open = element.querySelector('.k2-tab[aria-current="page"]')!.getBoundingClientRect();
      const end = element.querySelector(".k2-ohead-end")!.getBoundingClientRect();
      const name = element.querySelector<HTMLElement>(".k2-record-title")!;
      const floats = element.querySelector("[data-floats]")!;
      return {
        rows: new Set(facts.map((fact) => Math.round(fact.top))).size,
        firstAtEdge: Math.round(facts[0]!.left - edge),
        mark: Math.round(open.bottom - element.getBoundingClientRect().bottom),
        // the deeds stand under the facts and over the tabs, the name keeps its whole line
        deedsUnder: end.top >= Math.max(...facts.map((fact) => fact.bottom)) && end.bottom <= open.top,
        nameWhole: name.scrollWidth <= name.clientWidth,
        // the main action the floating button repeats leaves the head
        floats: getComputedStyle(floats).display,
      };
    });
    expect(head.rows).toBe(2);
    expect(head.firstAtEdge).toBe(0);
    expect(head).toMatchObject({ deedsUnder: true, nameWhole: true, floats: "none" });
    expect(Math.abs(head.mark)).toBeLessThanOrEqual(1);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
});
