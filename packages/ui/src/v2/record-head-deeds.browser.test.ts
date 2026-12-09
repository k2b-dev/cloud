import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-deeds.client";
import { measureV2Layout } from "./testing";

// A record's deeds under its facts (`RecordHead deeds`, test/v2-record-head-deeds.client.tsx): a labelled row at the
// name's edge, 16 px under the facts (14 px on the phone), shown once at every width, also beside a name long enough to
// fold the head's own deeds; it never folds. A head in its one line (`condense`) leaves the row out, and its deed is
// then the last entry of the "…", after the folded deeds, and does what its button does. At 1440 px and on the phone.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
/** A name that needs more than two lines beside the head's own deeds even at 1440 px, so they fold. */
const LONG = Array(3)
  .fill("Unterlagen für den Jahresabschluss der Werkstatt Lindqvist-Hohenberg mit Bilanz, Belegen, Kassenbuch und Inventur")
  .join(" · ");

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-deeds.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, options: { name?: string; condense?: boolean } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.evaluate(({ name, condense }) => {
    if (name !== undefined) window.__deedsName = name;
    if (condense !== undefined) window.__deedsCondense = condense;
  }, options);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  return { page, errors };
};

/** The shown "Widerrufen" buttons of the head, where they stand, and whether their words show. */
const deeds = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>(".k2-ohead")!;
    const name = head.querySelector(".k2-ohead-name")!.getBoundingClientRect();
    const facts = head.querySelector(".k2-ohead-facts")!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(".k2-btn")]
      .filter((button) => button.textContent?.includes("Widerrufen") && button.getClientRects().length > 0)
      .map((button) => {
        const box = button.getBoundingClientRect();
        const words = button.querySelector(".k2-btn-label");
        return {
          inHead: head.contains(button),
          // from the name's edge (on the phone, from the sign's: v2.css puts what follows the name under the sign)
          edge: Math.round(box.left - (window.innerWidth < 1024 ? head.querySelector(".k2-mk")!.getBoundingClientRect().left : name.left)),
          gap: Math.round(box.top - facts.bottom),
          words: !!words && words.getClientRects().length > 0 && words.getBoundingClientRect().width > 20,
        };
      });
  });

/** The entries of the head's "…", opened and closed again. */
const menu = async (page: Page) => {
  await page.locator(".k2-ohead-top .k2-btn[aria-label='Weitere Aktionen']:visible").click();
  await page.getByRole("menuitem").first().waitFor({ state: "visible" });
  const entries = (await page.getByRole("menuitem").allTextContents()).map((entry) => entry.trim());
  await page.keyboard.press("Escape");
  return entries;
};

/** Scrolls the column of accesses as a person does (an input first, then the scroll), as the condense test does. */
const scroll = (page: Page, top: number) =>
  page.evaluate(async (top) => {
    const column = [...document.querySelectorAll<HTMLElement>(".k2-pane > .k2-scroll")].find(
      (scroller) => scroller.scrollHeight > scroller.clientHeight && scroller.querySelector('[aria-label="Aufrufe"]'),
    )!;
    column.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: top - column.scrollTop }));
    column.scrollTop = top;
    await new Promise<void>((done) => column.addEventListener("scroll", () => done(), { once: true }));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    return document.querySelector(".k2-ohead")!.hasAttribute("data-condensed");
  }, top);

for (const width of [1440, 390]) {
  const gap = width < 1024 ? 14 : 16;

  test(`${width} px: the deed stands once with its words under the facts, at the name's edge`, async () => {
    const { page, errors } = await open(width);
    try {
      expect(await deeds(page)).toEqual([{ inHead: true, edge: 0, gap, words: true }]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`${width} px: beside a long name the deed under the facts stays with its words and is in no "…"`, async () => {
    const { page, errors } = await open(width, { name: LONG });
    try {
      expect(await deeds(page)).toEqual([{ inHead: true, edge: 0, gap, words: true }]);
      if (width < 1024) {
        // the phone shows the head's own deeds as symbols, so two fit beside the wrapped name and none fold
        expect(await page.locator(".k2-ohead-top .k2-btn[aria-label='Weitere Aktionen']:visible").count()).toBe(0);
        return;
      }
      // "Kopieren" folds beside the long name; the deed under the facts does not
      const entries = await menu(page);
      expect(entries).toContain("Kopieren");
      expect(entries).not.toContain("Widerrufen");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`${width} px: a head in its one line leaves the row out, and its deed is the last entry of its "…"`, async () => {
    const { page, errors } = await open(width, { condense: true });
    try {
      expect(await scroll(page, 400)).toBe(true);
      expect(await deeds(page)).toEqual([]);
      const entries = await menu(page);
      expect(entries.at(-1)).toBe("Widerrufen");
      expect(entries).toContain("Kopieren");
      expect(entries.filter((entry) => entry === "Widerrufen")).toHaveLength(1);
      // the entry does what the button does
      await page.locator(".k2-ohead-top .k2-btn[aria-label='Weitere Aktionen']:visible").click();
      await page.getByRole("menuitem", { name: "Widerrufen" }).click();
      expect(await page.evaluate(() => window.__deedsRevoked)).toBe(1);
      // back at the top the head is full and the deed stands under its facts again, once
      expect(await scroll(page, 0)).toBe(false);
      await settled(page);
      expect(await deeds(page)).toEqual([{ inHead: true, edge: 0, gap, words: true }]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}
