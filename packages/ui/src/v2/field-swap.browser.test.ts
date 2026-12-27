import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

// Field.Swap: the versions of what a choice asks share one place of one height, and only the one shown can be reached.
// Field.Row pair: two fields stay side by side on the phone.
const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-field-swap"), serverMarkup("../v2-field-swap")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Where every label, control and button stands, also those of the versions that do not show. */
const places = async (page: Page) => {
  await settled(page);
  return page
    .locator(".k2-field-label, .k2-field > .k2-input, .k2-btn")
    .evaluateAll((parts) => parts.map((part) => JSON.stringify(part.getBoundingClientRect())));
};

for (const width of [1440, 390])
  test(`at ${width} px a choice moves nothing, and only the shown version can be reached`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
      );
      const server = await places(page);
      await page.addScriptTag({ content: bundle });
      await page.waitForFunction(() => window.__mounted === true);
      expect(await places(page)).toEqual(server);
      const top = async (control: Locator) => Math.round((await control.boundingBox())!.y);
      const name = await top(page.locator(".k2-input").filter({ has: page.getByRole("textbox", { name: "Name" }) }));
      // the pair stands on one line at every width, its controls on one height
      expect(await top(page.getByRole("combobox", { name: "When" }))).toBe(name);
      expect(await page.getByRole("textbox", { name: "Address" }).count()).toBe(0);
      await page.getByRole("radio", { name: "Fetch" }).check();
      expect(await places(page)).toEqual(server);
      expect(await top(page.getByRole("combobox", { name: "How often" }))).toBe(name);
      await page.getByText("You get a key.").waitFor({ state: "hidden" });
      const address = page.getByRole("textbox", { name: "Address" });
      await address.fill("wrong");
      await page.getByText("Not an address").waitFor({ state: "visible" });
      expect(await places(page)).toEqual(server);
      const key = (await page.getByRole("textbox", { name: "Key" }).boundingBox())!;
      const beside = Math.round(key.y) === Math.round((await address.boundingBox())!.y);
      expect(beside).toBe(width === 1440);
      // the hidden version is no stop of the Tab key and keeps its text
      await page.getByRole("radio", { name: "Send" }).check();
      await page.getByRole("combobox", { name: "When" }).focus();
      await page.keyboard.press("Tab");
      expect(await page.getByRole("button", { name: "Add" }).evaluate((button) => button === document.activeElement)).toBe(true);
      await page.getByRole("radio", { name: "Fetch" }).check();
      expect(await address.inputValue()).toBe("wrong");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("a version that is not shown neither holds up a plain form nor sends its value, and keeps what was typed", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    const form = page.getByRole("form", { name: "Plain" });
    const sent = page.locator("output");
    const submit = form.getByRole("button", { name: "Send the form" });
    // the hidden version holds an empty required field
    await submit.click();
    expect(await sent.textContent()).toBe('[["group","Hall 2"]]');
    // shown, it is part of the form again: empty it holds the form up, filled it is sent
    await page.getByRole("radio", { name: "Fetch" }).check();
    const target = form.getByRole("textbox", { name: "Target" });
    await submit.click();
    expect(await sent.textContent()).toBe('[["group","Hall 2"]]');
    expect(await target.evaluate((input) => input === document.activeElement)).toBe(true);
    await target.fill("10.0.0.5");
    await submit.click();
    expect(await sent.textContent()).toBe('[["group","Hall 2"]]\n[["target","10.0.0.5"]]');
    // filled and hidden, it is neither sent nor reached, by Tab or by assistive technology
    await page.getByRole("radio", { name: "Send" }).check();
    await submit.click();
    expect((await sent.textContent())!.split("\n").at(-1)).toBe('[["group","Hall 2"]]');
    expect(await target.count()).toBe(0);
    await form.getByRole("textbox", { name: "Group" }).focus();
    await page.keyboard.press("Tab");
    expect(await submit.evaluate((button) => button === document.activeElement)).toBe(true);
    await page.getByRole("radio", { name: "Fetch" }).check();
    expect(await target.inputValue()).toBe("10.0.0.5");
    // the group that does this means nothing by itself
    expect(await form.getByRole("group").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("in a wide pane the place ends where the fields around it end", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await settled(page);
    const widths = await page
      .locator(".k2-sec-body > .k2-frow, .k2-sec-body > .k2-fswap, .k2-sec > .k2-frow, .k2-sec > .k2-fswap")
      .evaluateAll((parts) => parts.map((part) => `${part.getAttribute("data-k2-part")} ${part.getBoundingClientRect().width}`));
    expect(widths).toEqual(["Field.Row 600", "Field.Swap 600"]);
  } finally {
    await page.close();
  }
});
