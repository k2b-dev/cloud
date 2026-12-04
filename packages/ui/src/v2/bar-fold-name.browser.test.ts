import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-bar-fold-name.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// A folded button's entry in the "…" is named as assistive technology names the button where it stood: by the nodes of
// `aria-labelledby` in their order (a hidden one too, its own words not before them), else by `aria-label`, else by its
// words without what is hidden (`hidden`, an inline `display: none`, `aria-hidden`, a drawn symbol) but with words
// hidden only from the eye, else by `title`. The oracle is the name Chromium's accessibility tree gives the unfolded
// button; WebKit, which has no such tree to read here, checks the same names.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 auto 0 0; width: 1000px; display: flex; } .unseen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }";

// one row per case, in the head's order after "Zuerst"
const cases = [
  ["aria-labelledby: the button itself, then a node hidden by aria-hidden", "Öffnen Rechnung 42"],
  ["aria-labelledby: a hidden node and another in their order, the button's own words not before them", "Lackfabrik Rechnung 42"],
  ["aria-label over the words", "Rechnung öffnen"],
  ["words without hidden, display: none, aria-hidden and the symbol, with words hidden only from the eye", "Archivieren alle"],
  ["title alone", "Speichern"],
] as const;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-bar-fold-name.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The names Chromium's accessibility tree gives the head's buttons after "Zuerst", while none is folded. */
const heard = async (page: Page): Promise<string[]> => {
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: '[data-slot="head"] .k2-bar-end .k2-btn' });
  const names: string[] = [];
  for (const nodeId of nodeIds.slice(1)) {
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
    names.push(String(nodes[0]?.name?.value ?? ""));
  }
  await cdp.detach();
  return names;
};

test("a folded button's entry has the name the button has where it stands", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    expect(await page.getByRole("button", { name: "Weitere Aktionen" }).count()).toBe(0);
    const oracle = browserName === "chromium" ? await heard(page) : undefined;
    if (oracle) expect(oracle).toEqual(cases.map(([, name]) => name));
    // narrow: every case folds into "…"
    await page.evaluate(() => document.getElementById("root")?.style.setProperty("width", "220px"));
    await settled(page);
    await page.getByRole("button", { name: "Weitere Aktionen" }).click();
    await page.getByRole("menuitem").first().waitFor({ state: "visible" });
    const labels = await page.locator('[role="menuitem"] .k2-mi-label').allTextContents();
    const folded = labels.filter((label) => label !== "Zuerst");
    for (const [index, [what, name]] of cases.entries()) expect(folded[index], what).toBe(name);
    expect(folded).toHaveLength(cases.length);
    if (oracle) expect(folded).toEqual(oracle);
    // a title and hidden words that change while the menu is open: the entries say the new names at once
    await page.evaluate(() => {
      window.__k2Rename?.("Entwurf speichern");
      window.__k2Reveal?.();
    });
    await page.getByRole("menuitem", { name: "Entwurf speichern", exact: true }).waitFor({ state: "visible" });
    expect((await page.locator('[role="menuitem"] .k2-mi-label').allTextContents()).filter((label) => label !== "Zuerst")).toEqual([
      ...cases.slice(0, 3).map(([, name]) => name),
      "Archivieren verborgen alle",
      "Entwurf speichern",
    ]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
