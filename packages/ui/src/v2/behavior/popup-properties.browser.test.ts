// Contract test for `popupPropertiesScript` on @ui-sdk/core: the head registers every custom property core registers
// for popups and drawers, the same way, so core's own registration after the islands mount changes nothing. A
// registration after the first paint makes WebKit restyle the whole page (#5633). Runs on every @ui-sdk/core update,
// in Chromium and in WebKit (TEST_BROWSER=webkit).
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../test/browser";
import { contractCss, demoBundle, openDemo, serverMarkup } from "../../../test/v2-behavior/harness";
import { popupPropertiesScript } from "./popup-properties";

type Registration = { phase: "head" | "core"; definition: PropertyDefinition; took: boolean };

// Each registration of the page, the head's and core's, and whether it took effect.
const recorder = `window.__registered=[];window.__phase="head";var register=CSS.registerProperty.bind(CSS);CSS.registerProperty=function(definition){var entry={phase:window.__phase,definition:definition,took:true};window.__registered.push(entry);try{return register(definition)}catch(error){entry.took=false;throw error}};`;

let browser: Browser;
let bundle: string;
let css: string;
let markup: string;
beforeAll(async () => {
  [bundle, css, markup] = await Promise.all([demoBundle("popup-properties"), contractCss(), serverMarkup("popup-properties")]);
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Core registers on a page that has painted once the browser is idle: requestIdleCallback, or a timer without it. */
const idle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        "requestIdleCallback" in window ? requestIdleCallback(() => setTimeout(done, 50)) : setTimeout(done, 300),
      ),
  );

test("the head registers each property core registers for popups and drawers, the same way, before core does", async () => {
  const page = await openDemo(browser, bundle, css, {
    markup,
    head: [recorder, popupPropertiesScript],
    // the islands mount after the page has painted, as on a server-rendered page
    before: 'window.__phase="core";',
  });
  const errors = pageErrors(page);
  try {
    await idle(page);
    // a menu and a drawer, each opened once: a drawer registers its own properties when it first opens
    await page.getByTestId("menu-trigger").click();
    await page.locator('[data-slot="menu-content"]').waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("drawer-trigger").click();
    await page.locator('[data-slot="drawer-content"]').waitFor();
    await page.getByTestId("drawer-close").click();
    await settled(page);
    await idle(page);
    const registered = await page.evaluate(() => (window as unknown as { __registered: Registration[] }).__registered);
    const head = registered.filter((entry) => entry.phase === "head");
    const core = registered.filter((entry) => entry.phase === "core");
    expect(head.length).toBeGreaterThan(0);
    expect(head.filter((entry) => !entry.took)).toEqual([]);
    // core still registers them: the test sees what it uses
    expect(core.map((entry) => entry.definition.name)).toEqual(
      expect.arrayContaining(["--available-height", "--available-width", "--drawer-progress"]),
    );
    // each one the head's, the same way: none takes effect once the page is drawn
    for (const entry of core)
      expect(head.find((own) => own.definition.name === entry.definition.name)?.definition).toEqual(entry.definition);
    expect(core.filter((entry) => entry.took)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
