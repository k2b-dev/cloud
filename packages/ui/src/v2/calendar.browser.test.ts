import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import { describeV2Page, measureV2Layout } from "./testing";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const root = mkdtempSync(resolve(tmpdir(), "k2-calendar-"));
let browser: Browser;
let client: string;
let server: { html: string; script: string };
beforeAll(async () => {
  const file = resolve(root, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-calendar.server.tsx", "ssr"));
  server = await import(file);
  [client, browser] = await Promise.all([bundleV2Entry("v2-calendar.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const withPage = async (run: (page: Page) => Promise<void>, width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "America/New_York" });
  page.setDefaultTimeout(2500);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head>${server.script}<style>${css}
       body { margin: 0 } .ti { display: inline-block; width: 1em; height: 1em }
       </style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await page.evaluate(() => Reflect.set(window, "__k2Sent", document.getElementById("root")!.cloneNode(true)));
    await page.addScriptTag({ content: client });
    await waitInPage(
      page,
      "calendar hydration",
      () => document.body.hasAttribute("data-hydrated"),
      () => errors,
    );
    await settled(page);
    expect(await page.evaluate(sentVsLive)).toEqual([]);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("roving day keys follow the inherited week and cross the year, Enter picks a day and Tab reaches its events", async () => {
  await withPage(async (page) => {
    expect(await describeV2Page(page, "#root")).toContain('Calendar "Dezember 2026" month');
    const grid = page.getByRole("grid");
    expect(await grid.getByRole("columnheader").first().getAttribute("aria-label")).toBe("Montag");
    const day = grid.locator('[aria-current="date"]');
    expect(await day.getAttribute("tabindex")).toBe("0");
    await day.focus();
    for (const [key, date] of [
      ["Home", "2026-12-14"],
      ["End", "2026-12-20"],
      ["ArrowDown", "2026-12-27"],
      ["ArrowUp", "2026-12-20"],
      ["PageDown", "2027-01-20"],
      ["PageUp", "2026-12-20"],
      ["ArrowLeft", "2026-12-19"],
    ] as const) {
      await page.keyboard.press(key);
      expect(await grid.locator('[data-day][tabindex="0"]').getAttribute("data-day")).toBe(date);
      expect(await grid.locator(":focus").getAttribute("data-day")).toBe(date);
    }
    await grid.locator('[data-day="2026-12-16"]').focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    expect(await page.locator("output").textContent()).toBe("2026-12-17");
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await grid.locator(":focus").getAttribute("data-event")).toBe("all");
    expect(await grid.locator(":focus .k2-calendar-title").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
    await page.keyboard.press("Enter");
    expect(await grid.locator('[aria-current="true"]').getAttribute("data-event")).toBe("all");
    expect(await grid.locator(":focus").textContent()).toContain("Geöffnet");
  });
});

test("three events fit, a link and free day space act independently, Escape returns from all seven events", async () => {
  await withPage(async (page) => {
    const grid = page.getByRole("grid");
    const cell = grid.getByRole("gridcell").filter({ hasText: "Werkstatt" });
    expect(await cell.locator("[data-event]").count()).toBe(3);
    expect(await cell.textContent()).toContain("Ganztägig");
    const link = cell.getByRole("link");
    expect(await link.textContent()).toContain("08:15");
    await link.hover();
    await settled(page);
    expect(await link.locator(".k2-calendar-title").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
    await link.click();
    expect(await page.evaluate(() => location.hash)).toBe("#order");
    expect(await grid.locator('[aria-current="true"]').count()).toBe(0);
    const more = cell.getByRole("button", { name: /\+4 weitere/ });
    await more.focus();
    await page.keyboard.press("Enter");
    const popup = page.getByRole("dialog");
    await popup.waitFor();
    expect(await popup.locator("[data-event]").count()).toBe(7);
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    expect(await more.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await page.locator("output").textContent()).toBe("");
    await cell.click({ position: { x: 45, y: 12 } });
    expect(await page.locator("output").textContent()).toBe("2026-12-17");
    await more.click();
    await popup.getByRole("button", { name: /Termin 13/ }).click();
    expect(await page.locator('.k2-calendar-agenda [aria-current="true"]').getAttribute("data-event")).toBe("13");
    await popup.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Nächster Monat" }).click();
    expect(await grid.getAttribute("aria-label")).toBe("Januar 2027");
    await grid.locator('[data-day="2027-01-15"]').click();
    expect(await page.locator("output").textContent()).toBe("2027-01-15");
    await page.getByRole("button", { name: "Heute" }).click();
    expect(await grid.getAttribute("aria-label")).toBe("Dezember 2026");
  });
});

const checkSeparators = async (page: Page, selector: string) => {
  const edges = await page.locator(selector).evaluateAll((rows) =>
    rows.map((row) => {
      const style = getComputedStyle(row);
      return { top: parseFloat(style.borderTopWidth), bottom: parseFloat(style.borderBottomWidth) };
    }),
  );
  expect(edges.length).toBeGreaterThan(1);
  expect(edges.at(-1)?.bottom).toBe(0);
  for (const [i, edge] of edges.entries()) {
    if (i > 0) expect(edge.top + edges[i - 1]!.bottom).toBe(1);
  }
};

test("equal weeks at 800 px, agenda in a narrower container on the same wide page in both themes", async () => {
  await withPage(async (page) => {
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.body.dataset.theme = value;
      }, theme);
      const root = page.locator("#root");
      await root.evaluate((el) => {
        el.style.width = "800px";
      });
      await checkSeparators(page, ".k2-calendar-grid > [role=row]");
      const heights = await page.locator(".k2-calendar-week").evaluateAll((weeks) => weeks.map((week) => week.clientHeight));
      expect(Math.min(...heights)).toBeGreaterThan(140);
      expect(new Set(heights).size).toBe(1);
      expect(await root.evaluate((el) => el.scrollWidth)).toBe(800);
      const title = page.getByRole("grid").getByRole("link").locator(".k2-calendar-title");
      expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis")).toBe(true);
      await root.evaluate((el) => {
        el.style.width = "799px";
      });
      expect(await page.getByRole("grid").count()).toBe(0);
      await checkSeparators(page, ".k2-calendar-agenda > section");
      expect(await page.locator(".k2-calendar-agenda [data-event]:visible").count()).toBe(7);
      expect(await page.locator(".k2-calendar-empty:visible").textContent()).toBe("Nichts geplant");
    }
  });
});

test("on the phone today remains available without events and an empty month has its own message", async () => {
  await withPage(async (page) => {
    expect(await describeV2Page(page, "#root")).toContain('Calendar "Dezember 2026" agenda');
    const agenda = page.locator(".k2-calendar-agenda");
    await agenda.locator('[aria-current="date"]').click();
    expect(await page.locator("output").textContent()).toBe("2026-12-15");
    expect(await page.locator("body").evaluate((el) => el.scrollWidth)).toBe(390);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    await page.getByRole("button", { name: "Vorheriger Monat" }).click();
    expect(await agenda.innerText()).toBe("Nichts geplant");
    await page.getByRole("button", { name: "Alle Transporte" }).click();
    expect(await page.locator("output").textContent()).toBe("list");
  }, 390);
});
