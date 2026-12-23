import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-lookup-states.client";

// A Lookup's list in every state is a list for assistive technology (axe `aria-required-children`): a listbox stands
// only while it holds options. Failed and empty, the matches' head stays where it stands with matches, and the state
// under it says what is the matter (K1's dialogs: a failed search showed a listbox of a lone empty group).

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-lookup-states.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (mode: string, run: (page: import("playwright").Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.route("https://lookup.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(`https://lookup.test/#mode=${mode}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    // the load answers after the lookup's wait
    await page
      .locator(mode === "found" ? '[role="option"]' : '[data-k2-part="Failed"], [data-k2-part="Empty"]')
      .first()
      .waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("in a field the search and checkboxes start at the label edge", async () => {
  await open("found", async (page) => {
    const edges = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const label = box(".k2-field-label");
      const search = box(".k2-lookup-search");
      return [search.left - label.left, search.right - label.right, box(".k2-opt .k2-check").left - label.left];
    });
    expect(edges).toEqual([0, 0, 0]);
  });
});

const head = (page: import("playwright").Page) =>
  page.evaluate(() => {
    const heads = [...document.querySelectorAll(".k2-lookup-list .k2-opt-head")];
    const last = heads.at(-1)!;
    return {
      text: last.textContent,
      top: Math.round(last.getBoundingClientRect().top - document.querySelector(".k2-lookup")!.getBoundingClientRect().top),
    };
  });

let found: { text: string | null; top: number } | undefined;
for (const mode of ["found", "failed", "empty", "chosen"])
  test(`${mode}: the list passes axe, and the matches' head stands in its place`, async () => {
    await open(mode, async (page) => {
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async () => {
        const result = await window.axe!.run(document.querySelector(".k2-lookup")!, {
          runOnly: { type: "rule", values: ["aria-required-children", "aria-required-parent", "aria-valid-attr-value"] },
        });
        return result.violations.map((violation) => violation.id);
      });
      expect(violations).toEqual([]);
      const now = await head(page);
      if (mode === "found") found = now;
      else if (mode !== "chosen") expect(now.top).toBe(found!.top);
      // the field names the list it controls only while that list is there
      const controls = await page.getByRole("searchbox").getAttribute("aria-controls");
      expect(controls === null).toBe(mode === "failed" || mode === "empty");
    });
  });
