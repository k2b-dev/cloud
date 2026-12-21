import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-filter-toolbar-compact.server").render;
beforeAll(async () => {
  const server = await bundleV2Entry("v2-filter-toolbar-compact.server.tsx", "ssr");
  ({ render } = await import(`data:text/javascript;base64,${Buffer.from(server).toString("base64")}`));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-filter-toolbar-compact.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const focused = (control: Locator) => control.evaluate((element) => document.activeElement === element);
const active = (page: Page) => page.locator(".k2-fbar-active");
// Simulate a host layout change without taking keyboard focus from the bar or the open dialog.
const toggleSplit = (page: Page) => page.locator("#split").dispatchEvent("click");

async function fixture(search: string, width: number, run: (page: Page) => Promise<void>, theme = "light") {
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  page.setDefaultTimeout(3000);
  try {
    const { html, script } = render(search);
    await page.route("https://toolbar.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8">${script}
          <style>${css} .ti { display: inline-block; width: 1em; height: 1em; }</style></head>
          <body class="k2-ui" data-theme="${theme}"><div id="root">${html}</div></body></html>`,
      }),
    );
    await page.goto(`https://toolbar.test/${search}`);
    const filter = button(page, "Filter");
    await page.evaluate(() => Reflect.set(window, "__k2Sent", document.getElementById("root")!.cloneNode(true)));
    const trigger = await filter.elementHandle();
    await settled(page);
    const before = await filter.boundingBox();
    await page.addScriptTag({ content: client });
    await page.locator("body[data-hydrated]").waitFor();
    await settled(page);
    expect(await page.evaluate(sentVsLive)).toEqual([]);
    expect(await trigger.evaluate((element) => element.isConnected)).toBe(true);
    expect(await filter.boundingBox()).toEqual(before);
    await run(page);
    expect(new URL(page.url()).search).toBe(search);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

test(
  "the split toolbar keeps quick, end and one named funnel in order on a wide screen",
  () =>
    fixture("?split", 1440, async (page) => {
      const quick = button(page, "Overdue");
      const end = button(page, "Month");
      const filter = button(page, "Filter");
      expect(await filter.getAttribute("data-icon-only")).toBe("");
      await active(page).waitFor({ state: "hidden" });
      const left = (await quick.boundingBox())!;
      const middle = (await end.boundingBox())!;
      const right = (await filter.boundingBox())!;
      const host = (await page.locator("#host").boundingBox())!;
      expect(left.x + left.width).toBeLessThanOrEqual(middle.x);
      expect(middle.x + middle.width).toBeLessThanOrEqual(right.x);
      expect(right.x + right.width).toBeLessThanOrEqual(host.x + host.width);
      await page.locator(".k2-fbar-results").waitFor({ state: "hidden" });
      await quick.focus();
      await page.keyboard.press("Tab");
      expect(await focused(end)).toBe(true);
      await page.keyboard.press("Tab");
      expect(await focused(filter)).toBe(true);
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog", { name: "Filters" });
      await sheet.waitFor();
      expect(await focused(sheet.getByRole("button", { name: /Priority/ }))).toBe(true);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      expect(await focused(page.getByRole("option", { name: "High" }))).toBe(true);
      await page.keyboard.press("Space");
      expect(await page.locator("output").textContent()).toBe("priority=high");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      expect(await focused(filter)).toBe(true);
      await active(page).waitFor({ state: "visible" });
      await page.locator(".k2-stmt").waitFor({ state: "hidden" });
      await settled(page);
      await end.click();
      await page.getByRole("menuitem", { name: "Week" }).click();
      await button(page, "Week").waitFor();
      await quick.click();
      expect(await page.locator("output").textContent()).toBe("overdue=yes");
    }),
  20_000,
);

test(
  "the filter sheet shows preselected values after hydration and supports changing and resetting them",
  () =>
    fixture(
      "?split&priority=low&overdue=yes&assigned=no",
      1440,
      async (page) => {
        const filter = button(page, "Filter");
        const dialog = page.getByRole("dialog");
        await active(page).waitFor({ state: "visible" });
        await page.locator(".k2-fbar-flow").waitFor({ state: "hidden" });
        await filter.click();
        await dialog.getByRole("button", { name: /Priority.*Low/ }).click();
        expect(await page.getByRole("option", { name: "Low" }).getAttribute("aria-selected")).toBe("true");
        await page.getByRole("option", { name: "High" }).click();
        await button(page, "Show 7 events").click();
        await dialog.waitFor({ state: "hidden" });
        expect(await focused(filter)).toBe(true);
        await active(page).waitFor({ state: "visible" });
        expect(await page.locator("output").textContent()).toBe("priority=high&overdue=yes&assigned=no");
        await filter.click();
        await button(page, "Reset").click();
        await button(page, "Show 7 events").click();
        await dialog.waitFor({ state: "hidden" });
        expect(await page.locator("output").textContent()).toBe("");
        expect(await focused(filter)).toBe(true);
        await active(page).waitFor({ state: "hidden" });
      },
      "dark",
    ),
  20_000,
);

test(
  "a period in a narrow desktop toolbar keeps two months and returns to the visible trigger after widening",
  () =>
    fixture("?split", 1440, async (page) => {
      const filter = button(page, "Filter");
      await filter.press("Enter");
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /Posted/ })
        .click();
      const period = page.locator(".k2-period");
      await period.waitFor();
      expect(await period.getByRole("grid").count()).toBe(2);
      await period.getByRole("option", { name: "Today" }).click();
      expect(await page.locator("output").textContent()).toBe("");
      await toggleSplit(page);
      await settled(page);
      await period.getByRole("button", { name: "Apply" }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await settled(page);
      expect(await page.locator("output").textContent()).toBe("posted=today");
      await page.locator(".k2-stmt-b").waitFor({ state: "visible" });
      expect(await focused(filter)).toBe(true);
    }),
  20_000,
);

test(
  "changing the split or crossing the phone breakpoint returns focus to the visible filter control",
  () =>
    fixture("?priority=high", 1440, async (page) => {
      const filter = button(page, "Filter");
      const statement = page.locator(".k2-stmt-b");
      const dialog = page.getByRole("dialog");
      expect(await filter.getAttribute("data-icon-only")).toBeNull();
      await statement.press("Enter");
      await page.getByRole("listbox").waitFor();
      await toggleSplit(page);
      await settled(page);
      expect(await page.getByRole("listbox").count()).toBe(0);
      await active(page).waitFor({ state: "visible" });
      expect(await focused(filter)).toBe(true);
      await page.setViewportSize({ width: 1023, height: 800 });
      await toggleSplit(page);
      await settled(page);
      expect(await focused(filter)).toBe(true);
      await filter.press("Space");
      await dialog.waitFor();
      await page.setViewportSize({ width: 1024, height: 800 });
      await settled(page);
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await focused(filter)).toBe(true);
      expect(await filter.getAttribute("data-icon-only")).toBeNull();
      await statement.waitFor({ state: "visible" });
      expect(await statement.textContent()).toContain("High");
      await toggleSplit(page);
      expect(await focused(filter)).toBe(true);
      await filter.click();
      await dialog.waitFor();
      await toggleSplit(page);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await focused(filter)).toBe(true);
    }),
  20_000,
);

test(
  "crossing the breakpoint follows the focus of a hidden filter, leaving unrelated focus alone",
  () =>
    fixture("", 1440, async (page) => {
      const filter = button(page, "Filter");
      const outside = button(page, "Toggle split");
      await filter.focus();
      for (const width of [390, 1440, 390, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await settled(page);
        expect(await focused(filter)).toBe(true);
      }
      await outside.focus();
      await page.setViewportSize({ width: 390, height: 800 });
      await settled(page);
      expect(await focused(outside)).toBe(true);
    }),
  20_000,
);

test(
  "the phone toolbar widens to the add menu and folding by either route closes it",
  () =>
    fixture("", 390, async (page) => {
      const filter = button(page, "Filter");
      expect(await filter.getAttribute("data-icon-only")).toBe("");
      await filter.focus();
      await page.setViewportSize({ width: 1440, height: 800 });
      await settled(page);
      expect(await filter.getAttribute("data-icon-only")).toBeNull();
      expect(await focused(filter)).toBe(true);
      for (const bySplit of [true, false]) {
        await page.keyboard.press("Enter");
        await page.getByRole("menu").waitFor();
        if (bySplit) await toggleSplit(page);
        else await page.setViewportSize({ width: 390, height: 800 });
        await settled(page);
        expect(await focused(filter)).toBe(true);
        if (bySplit) await toggleSplit(page);
        else await page.setViewportSize({ width: 1440, height: 800 });
        await settled(page);
        expect(await page.getByRole("menu").count()).toBe(0);
        expect(await focused(filter)).toBe(true);
      }
    }),
  20_000,
);
