import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-field-disabled.demo";

// Every field that cannot be changed now looks the same, as the browser paints it (#5240): a Select is a button by its
// element, and the rule a page has for disabled buttons (Cloud's `input.css`, written here as a host's) dimmed it again.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const host = "button[disabled], [role=button][disabled] { cursor: not-allowed; opacity: 0.5; }";
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([
    demoBundle("../v2-field-disabled"),
    serverMarkup("../v2-field-disabled"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** What is painted of each field: its ground, its edge, and the colour of its words with all that dims them. */
const painted = async (page: Page) => {
  const fields: Record<string, { ground: string; edge: string; words: string }> = {};
  for (const field of await page.locator(".k2-ui .k2-input").all()) {
    const { x, y, name, words } = await field.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const word = element.querySelector("input, textarea") ?? element;
      let dim = 1;
      for (let at: Element | null = word; at; at = at.parentElement) dim *= Number(getComputedStyle(at).opacity);
      const style = getComputedStyle(word);
      return {
        x: Math.ceil(box.left),
        y: Math.ceil(box.top),
        name: element.closest("[data-k2-part]")!.getAttribute("data-k2-part")!,
        words: `${style.webkitTextFillColor} ${dim}`,
      };
    });
    const pixels = async (clip: { x: number; y: number; width: number; height: number }) =>
      (await page.screenshot({ clip })).toString("base64");
    fields[name] = {
      // above the words and the chips
      ground: await pixels({ x: x + 20, y: y + 3, width: 4, height: 2 }),
      edge: await pixels({ x: x + 40, y, width: 4, height: 1 }),
      words,
    };
  }
  return fields;
};

for (const theme of ["light", "dark"])
  test(`in ${theme} every disabled field is painted alike, a Select too, before and after its list has loaded`, async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss} ${host}</style></head><body class="k2-ui"${theme === "dark" ? ' data-theme="dark"' : ""}><div id="root">${markup}</div></body></html>`,
      );
      await page.addScriptTag({ content: bundle });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      const alike = async () => {
        const { Input: plain, ...others } = await painted(page);
        expect(Object.keys(others).sort()).toEqual(["ColorInput", "DateInput", "Select", "TagsInput", "TimeInput"]);
        for (const [name, field] of Object.entries(others)) expect({ name, ...field }).toEqual({ name, ...plain! });
      };
      await alike();
      // free them, open the list once, lock them again: now the trigger is the list's own
      const lock = page.getByRole("button", { name: "Sperren", exact: true });
      await lock.click();
      await page.getByRole("combobox", { name: "Vorlage", exact: true }).click();
      await page.getByRole("option", { name: "Kunden", exact: true }).click();
      await lock.click();
      await page.mouse.move(0, 0);
      await settled(page);
      await alike();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("a disabled date and a disabled time send nothing with their form", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"></head><body><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    const sent = () => page.locator("form").evaluate((form: HTMLFormElement) => Object.fromEntries(new FormData(form)));
    expect(await sent()).toEqual({});
    await page.getByRole("button", { name: "Sperren", exact: true }).click();
    expect(await sent()).toEqual({ uhrzeit: "09:30", tag: "2026-12-15" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
