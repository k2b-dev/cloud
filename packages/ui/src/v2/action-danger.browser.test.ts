import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";

// An `Action` with `danger` (test/v2-action-danger.demo.tsx) is red at every place that draws it as a button: at rest,
// under the pointer, with the focus, busy and disabled, in light and dark. Turning red moves nothing. In a narrow
// column, where the bar folds it into its "…", it is a red entry there.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), demoBundle("../v2-action-danger")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, theme: "light" | "dark", run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 1100 }, colorScheme: theme, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  page.setDefaultTimeout(2000);
  try {
    await page.route("http://action-danger.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return path === "/"
        ? route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
          })
        : route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) });
    });
    await page.goto("http://action-danger.test/");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const places = [
  "Delete selected",
  "Remove key",
  "Revoke access",
  "Discard my copy",
  "Remove header",
  "Delete key",
  "Delete by symbol",
  "Delete the list",
];
const red = { light: "rgb(184, 8, 32)", dark: "rgb(255, 170, 169)" };

const action = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}`) });
const inks = async (page: Page) =>
  Object.fromEntries(
    await Promise.all(places.map(async (name) => [name, await action(page, name).evaluate((el) => getComputedStyle(el).color)] as const)),
  );
const boxes = (page: Page) =>
  page.locator("#root").evaluate((root) =>
    [...root.querySelectorAll(".k2-btn, .k2-row, .k2-notice, .k2-sh, .k2-bar")].map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y, width, height];
    }),
  );
const all = (ink: string) => Object.fromEntries(places.map((name) => [name, ink]));
const toggle = async (page: Page, state: "red" | "busy" | "disabled") => {
  await page.getByRole("button", { name: `Toggle ${state}` }).click();
  await settled(page);
};

for (const theme of ["light", "dark"] as const)
  test(`${theme}: an action that takes something away is red at every place and in every state, and nothing moves`, async () => {
    await withPage(1440, theme, async (page) => {
      for (const ink of Object.values(await inks(page))) expect(ink).not.toBe(red[theme]);
      const before = await boxes(page);
      await toggle(page, "red");
      expect(await inks(page)).toEqual(all(red[theme]));
      expect(await boxes(page)).toEqual(before);

      for (const name of places) {
        const button = action(page, name);
        await hoverInPlace(button);
        await settled(page);
        const hovered = await button.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
        expect([name, hovered[0]]).toEqual([name, red[theme]]);
        // the pointer shows on a tint of the same red, not on nothing
        expect([name, hovered[1]]).not.toEqual([name, "rgba(0, 0, 0, 0)"]);
        await button.focus();
        await settled(page);
        expect([name, await button.evaluate((el) => getComputedStyle(el).color)]).toEqual([name, red[theme]]);
      }
      await page.mouse.move(0, 0);

      for (const state of ["busy", "disabled"] as const) {
        await toggle(page, state);
        expect(await inks(page)).toEqual(all(red[theme]));
        expect(await boxes(page)).toEqual(before);
        await toggle(page, state);
      }
    });
  }, 30_000);

test("390: the bar's … lists the folded action as a red entry, also when it turns red while it is folded", async () => {
  await withPage(390, "light", async (page) => {
    const bar = page.locator(".k2-bar[data-selecting]");
    await action(page, "Delete selected").waitFor({ state: "hidden" });
    const entry = async () => {
      await bar.locator(".k2-bar-fold > .k2-btn").click();
      const found = page.getByRole("menuitem", { name: "Delete selected" });
      await found.waitFor();
      const danger = await found.getAttribute("data-danger");
      await page.keyboard.press("Escape");
      await found.waitFor({ state: "detached" });
      return danger;
    };
    expect(await entry()).toBeNull();
    await toggle(page, "red");
    expect(await entry()).toBe("");
  });
}, 20_000);
