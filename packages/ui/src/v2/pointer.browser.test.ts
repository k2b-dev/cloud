import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { hoverInPlace, launchBrowser, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

test("the pointer follows the action including its label and count, never a disabled or static neighbour", async () => {
  const client = await bundleV2Entry("v2-pointer.client.tsx", "dom");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const css =
      ["tabler.css", "styles.css"].map((file) => readFileSync(resolve(import.meta.dir, "../../dist", file), "utf8")).join("\n") +
      "\n" +
      shippedV2Sheet(resolve(import.meta.dir, "../.."));
    await page.setContent("<!doctype html><style>" + css + '</style><div id="root"></div>');
    await page.addScriptTag({ content: client });
    await settled(page);
    const failures: string[] = [];
    const check = async (selector: string, expected: boolean, count: number) => {
      const targets = page.locator(selector);
      expect(await targets.count(), selector).toBe(count);
      for (const element of await targets.all()) {
        await hoverInPlace(element);
        await settled(page);
        const cursor = await element.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          const hit = document.elementFromPoint(x + width / 2, y + height / 2);
          if (!hit) throw new Error("Missing hit target");
          return getComputedStyle(hit).cursor;
        });
        if ((cursor === "pointer") !== expected) failures.push(selector + " → " + cursor);
      }
    };
    await check(".k2b-button", true, 1);
    await check(".k2-ni:visible", true, 4);
    await check(".k2-ni-name:visible", true, 4);
    await check(".k2-ni-count", true, 1);
    await check(".k2-ni[aria-current] .k2-icon", true, 1);
    await check(".k2-ni-hint", true, 1);
    await check(".k2-nav-label", false, 1);
    await check(".k2-btn:has-text('Count cash')", true, 1);
    await check(".k2-btn:has-text('Upload receipt')", true, 1);
    await check(".k2-btn:has-text('Upload receipt') .k2-icon", true, 1);
    await check(".k2-btn:has-text('Closed')", false, 1);
    await check(".k2-btn:has-text('Working')", false, 1);
    await check(".host-action", false, 1);
    await check(".k2b-tabs__list button:enabled", true, 4);
    await check(".k2b-tabs__list button:disabled", false, 2);
    await check(".k2b-segmented-control__option:enabled", true, 2);
    await check(".k2b-segmented-control__option:disabled", false, 1);
    await check(".k2-tab:visible", true, 4);
    await check(".k2-tab-count:visible", true, 2);
    await check(".k2-seg-item:not([aria-disabled=true])", true, 2);
    await check(".k2-seg-item[aria-disabled=true]", false, 2);
    await check(".k2-choice:not([data-disabled]) .k2-choice-text", true, 2);
    await check(".k2-choice:not([data-disabled]) .k2-mark", true, 2);
    await check(".k2-choice[data-disabled] .k2-mark", false, 2);
    await check(".k2-choice[data-disabled] .k2-choice-text", false, 2);
    await check(".k2-row[data-open]", true, 2);
    await check(".k2-row:not([data-open])", false, 1);
    await check(".k2-table tbody tr[data-open]", true, 1);
    await check(".k2-tile[data-open]", true, 2);
    await check(".k2-tile:not([data-open])", false, 1);
    await check("button.k2-btn:disabled:has-text('Disabled')", false, 1);
    await check("button.k2-btn:has-text('Save')", true, 1);
    await check(".k2-btn[aria-label=Options]", true, 1);
    await page.getByRole("button", { name: "Options", exact: true }).click({ timeout: 2000 });
    await settled(page);
    await check(".k2-mi:not([aria-disabled=true])", true, 1);
    await check(".k2-mi[aria-disabled=true]", false, 1);
    expect(failures).toEqual([]);
    const pending = page.locator(".k2-row[data-open]").first();
    await pending.evaluate((node) => node.setAttribute("data-pending", ""));
    await settled(page);
    expect(await pending.locator(".k2-row-open").evaluate((node) => getComputedStyle(node).cursor)).toBe("progress");
  } finally {
    await browser.close();
  }
}, 30000);
