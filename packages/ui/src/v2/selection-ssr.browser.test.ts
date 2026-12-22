import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-selection-ssr.client";
import { measureV2Layout } from "./testing";

// A pane that is dirty and has entries chosen as the page loads: the server's picture already shows the one floating
// bar (the UnsavedBar) and what is chosen in the status row, whichever of the two bars comes first, and the page that
// comes alive shows the same.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
type Render = () => { html: string; script: string };
let render: Render;
let renderChosen: Render;
let renderJoined: Render;
let renderTouch: Render;
beforeAll(async () => {
  const server = resolve(mkdtempSync(resolve(tmpdir(), "k2-selection-ssr-")), "_ssr/server.js");
  await Bun.write(server, await bundleV2Entry("v2-selection-ssr.server.tsx", "ssr"));
  ({ render, renderChosen, renderJoined, renderTouch } = await import(server));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-selection-ssr.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("a touch workspace hydrates its selected row, dock and signature field in place", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = pageErrors(page);
  try {
    const sent = renderTouch();
    await page.setContent(
      `<!doctype html><html lang="en"><head>${sent.script}<style>${css}</style><style>body{margin:0}#root{position:fixed;inset:0}</style></head><body class="k2-ui"><div id="root" data-touch>${sent.html}</div></body></html>`,
    );
    const controls = page.locator("#root button, #root input");
    const box = page.getByRole("checkbox", { name: "Amira Lane" });
    const sign = page.getByRole("button", { name: "Sign", exact: true });
    const dimensions = () =>
      controls.evaluateAll((elements) =>
        elements.map((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return [el.textContent, el.getAttribute("aria-label"), x, y, width, height];
        }),
      );
    await settled(page);
    const before = await dimensions();
    const original = await sign.elementHandle();
    expect(await box.isChecked()).toBe(true);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    expect(await dimensions()).toEqual(before);
    expect(await original.evaluate((el) => el.isConnected)).toBe(true);
    await page.getByRole("button", { name: "Menu" }).tap();
    expect(await box.isChecked()).toBe(false);
    await sign.tap();
    await page.getByRole("dialog", { name: "Signature" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 40000);

const picture = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".k2-selbar")!;
    const row = document.querySelector('[data-k2-part="StatusRow"]')!;
    return {
      bar: getComputedStyle(bar).visibility,
      saveBar: document.querySelectorAll(".k2-unsaved").length,
      row: row.hasAttribute("data-selecting"),
      words: row.querySelector(".k2-status-lead")?.textContent,
    };
  });

test("dirty with entries chosen: the server's picture is the live one", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const sent = render();
    await page.setContent(
      `<!doctype html><html lang="de"><head>${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
    );
    // settled: the server's picture before the page is alive is the subject here
    const server = await picture(page);
    expect(server).toEqual({ bar: "hidden", saveBar: 1, row: true, words: "3 selected" });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    expect(await picture(page)).toEqual(server);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

/** Whether the deeds in `selector` can take the focus: before the first fit none can, after it they can. */
const reachable = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const deeds = [...document.querySelectorAll<HTMLElement>(`${selector} .k2-btn`)];
    return deeds.map((deed) => {
      deed.focus();
      const took = document.activeElement === deed;
      deed.blur();
      return took;
    });
  }, selector);

/** Where the bar's parts lie on each other or out of it: the actions that wrapped out of sight do not count. */
const overlaps = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".k2-selbar")!;
    const acts = bar.querySelector(".k2-selbar-acts")!.getBoundingClientRect();
    const pane = document.querySelector(".k2-pane")!.getBoundingClientRect();
    const own = bar.getBoundingClientRect();
    const found: string[] = [];
    if (own.left < pane.left - 0.5 || own.right > pane.right + 0.5) found.push("the bar reaches out of its pane");
    const parts = [...bar.querySelectorAll<HTMLElement>(".k2-btn, .k2-selbar-count")]
      .filter((part) => part.getClientRects().length > 0)
      .filter((part) => !part.closest(".k2-selbar-acts") || part.getBoundingClientRect().top < acts.bottom - 0.5);
    const name = (part: HTMLElement) => part.getAttribute("aria-label") || part.textContent?.trim() || part.className;
    for (const [index, part] of parts.entries()) {
      const box = part.getBoundingClientRect();
      if (box.left < own.left - 0.5 || box.right > own.right + 0.5) found.push(`${name(part)} reaches out of the bar`);
      if (part.closest(".k2-selbar-acts") && (box.left < acts.left - 0.5 || box.right > acts.right + 0.5))
        found.push(`${name(part)} is cut`);
      for (const other of parts.slice(index + 1)) {
        const near = other.getBoundingClientRect();
        if (box.right > near.left + 0.5 && box.left < near.right - 0.5 && box.bottom > near.top && box.top < near.bottom)
          found.push(`${name(part)} lies on ${name(other)}`);
      }
    }
    return { found, shown: parts.length };
  });

for (const width of [1440, 390])
  test(`${width}: entries chosen with long deeds: before the page is alive the bar shows whole deeds only, none over another`, async () => {
    const phone = width < 1024;
    const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      const sent = renderChosen();
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
      );
      // the count, at least the first deed, "…" and the way out
      // settled: the server's picture before the page is alive is the subject here
      const server = await overlaps(page);
      // settled: the server's picture before the page is alive is the subject here
      expect((await reachable(page, ".k2-selbar-acts")).every((took) => !took)).toBe(true);
      expect(server.found).toEqual([]);
      expect(server.shown).toBeGreaterThanOrEqual(4);
      await page.evaluate(() => Object.assign(window, { __k2SelChosen: true }));
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
      await settled(page);
      expect((await overlaps(page)).found).toEqual([]);
      expect((await reachable(page, ".k2-selbar-acts")).some((took) => took)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

/** Where a part of the status row of a selection reaches out of the row, lies on another, or on a deed of the head. */
const inRow = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('[data-k2-part="StatusRow"][data-selecting]');
    if (!row) return ["no status row of a selection"];
    const edge = row.getBoundingClientRect();
    const acts = row.querySelector(".k2-status-acts");
    const lineEnd = acts && getComputedStyle(acts).display !== "contents" ? acts.getBoundingClientRect().bottom : Number.POSITIVE_INFINITY;
    const name = (part: HTMLElement) => part.getAttribute("aria-label") || part.textContent?.trim() || part.className;
    // the actions that wrapped out of sight before the first fit do not count
    const parts = [...row.querySelectorAll<HTMLElement>(".k2-btn, .k2-status-lead")]
      .filter((part) => part.getClientRects().length > 0)
      .filter((part) => !part.closest(".k2-status-acts") || part.getBoundingClientRect().top < lineEnd - 0.5);
    const head = [...document.querySelectorAll<HTMLElement>('[data-slot="head"] .k2-btn')].filter(
      (part) => !row.contains(part) && part.getClientRects().length > 0,
    );
    const found: string[] = [];
    for (const [index, part] of parts.entries()) {
      const box = part.getBoundingClientRect();
      if (box.left < edge.left - 0.5 || box.right > edge.right + 0.5) found.push(`${name(part)} reaches out of the row`);
      for (const other of [...parts.slice(index + 1), ...head]) {
        const near = other.getBoundingClientRect();
        if (box.right > near.left + 0.5 && box.left < near.right - 0.5 && box.bottom > near.top && box.top < near.bottom)
          found.push(`${name(part)} lies on ${name(other)}`);
      }
    }
    return found;
  });

for (const width of [1440, 1280])
  test(`${width}: dirty with entries chosen in the head's one row: before the page is alive the status row shows whole deeds only, none over the way out or the head's deed`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      const sent = renderJoined();
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8">${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
      );
      // settled: the server's picture before the page is alive is the subject here
      expect(await inRow(page)).toEqual([]);
      // settled: the server's picture before the page is alive is the subject here
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      // before the first fit no deed takes the focus: one that wrapped out of sight would be reached
      const before = await reachable(page, ".k2-status-acts");
      expect(before.length).toBeGreaterThan(0);
      expect(before.every((took) => !took)).toBe(true);
      await page.evaluate(() => Object.assign(window, { __k2SelJoined: true }));
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
      await settled(page);
      expect(await inRow(page)).toEqual([]);
      // measured: the deeds in sight take the focus
      expect((await reachable(page, ".k2-status-acts")).some((took) => took)).toBe(true);
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
