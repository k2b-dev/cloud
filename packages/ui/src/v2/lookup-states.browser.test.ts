import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { pressTwice } from "../../test/press-twice";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-lookup-states.client";

// A Lookup's list in every state is a list for assistive technology (axe `aria-required-children`): a listbox stands
// only while it holds options. Failed and empty, one quiet line in the middle says what is the matter: no head over
// nothing, no motif and no circle.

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

/** The load for this text ends like this, once it has begun. */
const load = async (page: Page, query: string, end: "answer" | "fail") => {
  await page.waitForFunction((text) => window.__lookupLoads.at(-1)?.query === text, query);
  await page.evaluate((how) => window.__lookupLoads.at(-1)![how](), end);
};
/** The rows from the top: the chosen ones with a tick, and the one that has the focus in brackets. */
const rows = (page: Page) =>
  page.getByRole("option").evaluateAll((options) =>
    options.map((option) => {
      const name = `${option.ariaSelected === "true" ? "✓" : ""}${option.textContent!.trim().split(" ")[0]}`;
      return option === document.activeElement ? `[${name}]` : name;
    }),
  );

const open = async (mode: string, run: (page: Page) => Promise<void>) => {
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
    if (mode === "several" || mode === "one") await load(page, "", "answer");
    // the load answers after the lookup's wait
    await page
      .locator(["found", "several", "one"].includes(mode) ? '[role="option"]' : '[data-k2-part="Failed"], [data-k2-part="Empty"]')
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

for (const mode of ["found", "failed", "empty", "chosen"])
  test(`${mode}: the list passes axe, and a list without matches is one quiet line in the middle`, async () => {
    await open(mode, async (page) => {
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async () => {
        const result = await window.axe!.run(document.querySelector(".k2-lookup")!, {
          runOnly: { type: "rule", values: ["aria-required-children", "aria-required-parent", "aria-valid-attr-value"] },
        });
        return result.violations.map((violation) => violation.id);
      });
      expect(violations).toEqual([]);
      const state = page.locator(".k2-lookup-state > .k2-state");
      if (mode !== "found") {
        // what is chosen keeps its own head
        expect(await page.locator(".k2-lookup .k2-opt-head").count()).toBe(mode === "chosen" ? 1 : 0);
        const line = await state.evaluate((element) => {
          const text = element.querySelector(".k2-state-text")!;
          const [box, words] = [element.getBoundingClientRect(), text.getBoundingClientRect()];
          return {
            lines: Math.round(words.height / Number.parseFloat(getComputedStyle(text).lineHeight)),
            off: Math.abs(words.left + words.width / 2 - box.left - box.width / 2),
            drawn: [...element.querySelectorAll("svg, .k2-icon")].filter((part) => part.getClientRects().length > 0).length,
          };
        });
        expect(line.lines).toBe(1);
        expect(line.off).toBeLessThanOrEqual(1);
        expect(line.drawn).toBe(0);
      } else expect(await state.count()).toBe(0);
      // the field names the list it controls only while that list is there
      const controls = await page.getByRole("searchbox").getAttribute("aria-controls");
      expect(controls === null).toBe(mode === "failed" || mode === "empty");
    });
  });

// The matches leave while a search is slow and after it failed. A row that was chosen among them must not leave with them:
// the line under the field says that the choice stays.
for (const [mode, before, slow, out] of [
  ["several", ["✓Eva", "✓Ada", "Ben", "[✓Cleo]", "Dora"], ["✓Eva", "✓Ada", "✓Cleo"], ["[Eva]", "✓Ada", "✓Cleo"]],
  ["one", ["Eva", "Ada", "Ben", "[✓Cleo]", "Dora"], ["✓Cleo"], ["[✓Cleo]"]],
] as const)
  test(`${mode}: who was just chosen stays in the list while the next search is slow, and after it failed`, async () => {
    await open(mode, async (page) => {
      const skeleton = page.locator(".k2-lookup-skel[data-shown]");
      const failed = page.locator('[data-k2-part="Failed"]');
      if (mode === "several") await page.getByRole("option", { name: "Ada" }).click();
      await page.getByRole("option", { name: "Cleo" }).click();
      await settled(page);
      expect(await rows(page)).toEqual([...before]);
      await page.getByRole("searchbox").fill("be");
      await skeleton.waitFor();
      expect(await rows(page)).toEqual([...slow]);
      await load(page, "be", "fail");
      await failed.waitFor();
      expect(await rows(page)).toEqual([...slow]);
      // the keys reach them, and a double click takes out one: its row stays, so no other comes under the second press
      await page.getByRole("searchbox").press("ArrowDown");
      expect((await rows(page)).filter((row) => row.startsWith("["))).toHaveLength(1);
      await pressTwice(page, () => page.getByRole("option").first().click(), 80);
      expect(await rows(page)).toEqual([...out]);
      // the old matches come back while the person types on, without a second row for anybody
      await page.getByRole("searchbox").fill("ben");
      const names = (await rows(page)).map((row) => row.replace("✓", ""));
      expect(names).toEqual([...new Set(names)]);
      await load(page, "ben", "answer");
      await page.waitForFunction(() => [...document.querySelectorAll('[role="option"]')].at(-1)?.textContent?.includes("Ben"));
      await settled(page);
      expect(await rows(page)).toEqual(mode === "several" ? ["✓Ada", "✓Cleo", "Ben"] : ["✓Cleo", "Ben"]);
    });
  }, 30_000);

for (const end of ["fail", "answer"] as const)
  test(`the focus stays on a chosen row when the matches leave: ${end}`, async () => {
    await open("several", async (page) => {
      await page.getByRole("option", { name: "Cleo" }).click();
      await page.getByRole("searchbox").fill("be");
      await page.getByRole("option", { name: "Cleo" }).focus();
      await page.waitForFunction(() => window.__lookupLoads.at(-1)?.query === "be");
      if (end === "fail") {
        await page.locator(".k2-lookup-skel[data-shown]").waitFor();
        await settled(page);
        expect(await rows(page)).toEqual(["✓Eva", "[✓Cleo]"]);
      }
      await load(page, "be", end);
      if (end === "fail") await page.locator('[data-k2-part="Failed"]').waitFor();
      else await page.getByRole("option", { name: "Dora" }).waitFor({ state: "detached" });
      await settled(page);
      expect(await rows(page)).toEqual(end === "fail" ? ["✓Eva", "[✓Cleo]"] : ["✓Eva", "[✓Cleo]", "Ben"]);
    });
  }, 30_000);
