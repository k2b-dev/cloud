import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-split-scroll.client";
import { measureV2Layout } from "./testing";

// A split that is all its column holds, under a record's head (a consuming app's voucher: the document beside its
// facts): on a wide screen each of its columns scrolls on its own, and the head and the other column stay where they
// are. With cells before the split the column scrolls in one piece, as before; on the phone the page scrolls as one.
// The fixture is test/v2-split-scroll.client.tsx.

type Kind = "split" | "cells";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-split-scroll.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (kind: Kind, width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: `window.__k2SplitCase = ${JSON.stringify(kind)};` });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const RECORD = "Rechnung RE-2612-00004";
/** The elements that scroll (content past their height), each named by the pane whose scroller it is. */
const scrollers = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => /(auto|scroll)/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1)
      .map((element) => element.closest("section.k2-pane")?.getAttribute("aria-label") ?? element.className),
  );
/** Where each pane's scroller stands, and the top of the record's head. */
const where = (page: Page) =>
  page.evaluate((record) => {
    const scrollOf = (label: string) =>
      document.querySelector<HTMLElement>(`section.k2-pane[aria-label="${label}"] > .k2-scroll`)?.scrollTop;
    return {
      record: scrollOf(record),
      document: scrollOf("Dokument"),
      facts: scrollOf("Angaben zum Beleg"),
      head: document.querySelector(".k2-ohead")?.getBoundingClientRect().top,
    };
  }, RECORD);
/**
 * Scrolls the one element that scrolls to `to`, and says where it stands and where the facts stand in its content (their
 * place under its top plus its scroll): the same before and after while they ride along with it. A head that condenses
 * over it moves the scroller itself, not the facts in it.
 */
const ride = async (page: Page, to: number) => {
  await page.evaluate((top) => {
    const scroller = [...document.querySelectorAll<HTMLElement>("body *")].find(
      (element) => /(auto|scroll)/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1,
    );
    if (scroller) scroller.scrollTop = top;
  }, to);
  await settled(page);
  return page.evaluate(() => {
    const scroller = [...document.querySelectorAll<HTMLElement>("body *")].find(
      (element) => /(auto|scroll)/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1,
    );
    const facts = document.querySelector('section.k2-pane[aria-label="Angaben zum Beleg"]');
    if (!scroller || !facts) throw new Error("split-scroll: nothing scrolls, or the facts pane is missing");
    return {
      top: Math.round(scroller.scrollTop),
      facts: Math.round(facts.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop),
    };
  });
};
/** Turns the wheel over a pane, as a person scrolls the column under the pointer. */
const wheel = async (page: Page, label: string, by: number) => {
  const box = await page.locator(`section.k2-pane[aria-label="${label}"]`).boundingBox();
  if (!box) throw new Error(`${label} is not drawn`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 100);
  await page.mouse.wheel(0, by);
  // WebKit glides the wheel's scroll over several frames: wait until the column stands still past half of it
  await page.waitForFunction(
    ([name, least]) => {
      const top = document.querySelector<HTMLElement>(`section.k2-pane[aria-label="${name}"] > .k2-scroll`)?.scrollTop ?? 0;
      const last: unknown = Reflect.get(window, "__k2WheelLast");
      Reflect.set(window, "__k2WheelLast", top);
      return top >= least && top === last;
    },
    [label, by / 2] as const,
    { polling: 100 },
  );
  await settled(page);
};

test("1440: the facts beside the document scroll on their own; the document and the record's head stay", async () => {
  await withPage("split", 1440, async (page) => {
    // each column scrolls itself, the record's column does not
    expect((await scrollers(page)).sort()).toEqual(["Angaben zum Beleg", "Dokument"]);
    // measured before any scroll: a row line under the head of a scrolled column is no layout fault
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    const before = await where(page);
    expect(before).toMatchObject({ record: 0, document: 0, facts: 0 });
    await wheel(page, "Angaben zum Beleg", 600);
    const after = await where(page);
    expect(after.facts).toBeGreaterThanOrEqual(300);
    expect(after).toMatchObject({ record: 0, document: 0, head: before.head });
    // the document scrolls on its own too, and the facts keep their place
    await wheel(page, "Dokument", 200);
    expect(await where(page)).toMatchObject({ record: 0, facts: after.facts, head: before.head });
  });
}, 30_000);

test("1440: the record's head condenses on the facts' own scroll, and the document stays at its top", async () => {
  await withPage("split", 1440, async (page) => {
    const condensed = () => page.locator(".k2-ohead").evaluate((head) => head.hasAttribute("data-condensed"));
    expect(await condensed()).toBe(false);
    await wheel(page, "Angaben zum Beleg", 600);
    await page.waitForFunction(() => document.querySelector(".k2-ohead")?.hasAttribute("data-condensed"));
    expect(await where(page)).toMatchObject({ record: 0, document: 0 });
    // back up past 120 px: the head is whole again, and the document never moved
    await page.locator('section.k2-pane[aria-label="Angaben zum Beleg"] > .k2-scroll').evaluate((column) => {
      column.scrollTop = 0;
    });
    await page.waitForFunction(() => !document.querySelector(".k2-ohead")?.hasAttribute("data-condensed"));
    expect(await where(page)).toMatchObject({ record: 0, document: 0, facts: 0 });
  });
}, 30_000);

test("1440: with cells before the split, the record's column scrolls in one piece, as before", async () => {
  await withPage("cells", 1440, async (page) => {
    expect(await scrollers(page)).toEqual([RECORD]);
    // the document and the facts move with the column's content, and neither scrolls itself
    const before = await ride(page, 0);
    expect(await ride(page, 600)).toEqual({ top: 600, facts: before.facts });
    expect(await where(page)).toMatchObject({ record: 600, document: 0, facts: 0 });
  });
}, 30_000);

test("390: the page scrolls as one, the document first and the facts under it", async () => {
  await withPage("split", 390, async (page) => {
    const [one, ...more] = await scrollers(page);
    expect(more).toEqual([]);
    expect(one).not.toBe("Dokument");
    expect(one).not.toBe("Angaben zum Beleg");
    const before = await ride(page, 0);
    expect(await ride(page, 500)).toEqual({ top: 500, facts: before.facts });
    expect(await where(page)).toMatchObject({ document: 0, facts: 0 });
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
}, 30_000);
