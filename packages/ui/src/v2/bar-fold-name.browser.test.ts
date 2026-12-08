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
// hidden only from the eye, an image's `alt` and a drawing's `title`, else by `title`. The oracle is Chromium's
// accessibility tree: the name it gives each entry equals the one it gives the unfolded button. WebKit, which has no
// such tree to read here, checks the same names as words.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 auto 0 0; width: 1400px; display: flex; } .unseen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }";

// one row per case, in the head's order after "Zuerst"
const cases = [
  ["aria-labelledby: the button itself, then a node hidden by aria-hidden", "Öffnen Rechnung 42"],
  ["aria-labelledby: a hidden node and another in their order, the button's own words not before them", "Lackfabrik Rechnung 42"],
  ["aria-label over the words", "Rechnung öffnen"],
  ["words without hidden, display: none, aria-hidden and the symbol, with words hidden only from the eye", "Archivieren alle"],
  ["an image's alt, not one shown for the look", "PDF öffnen"],
  ["a drawing's title, not its desc, not a hidden drawing", "PDF laden"],
  ["a drawing for the look whose own label overrules that role", "PDF drucken"],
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

/** The names Chromium's accessibility tree gives the elements a selector finds, after the first ("Zuerst"). */
const heard = async (page: Page, selector: string): Promise<string[]> => {
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector });
  const names: string[] = [];
  for (const nodeId of nodeIds.slice(1)) {
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
    names.push(String(nodes[0]?.name?.value ?? ""));
  }
  await cdp.detach();
  return names;
};

test("a folded button's entry has the name the button has where it stands", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 700 } });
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
    const chromium = browserName === "chromium";
    const oracle = chromium ? await heard(page, '[data-slot="head"] .k2-bar-end .k2-btn:not([hidden] *)') : undefined;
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
    // what the tree says for each entry, not only the words it shows
    if (oracle) expect(await heard(page, '[role="menuitem"]')).toEqual(oracle);
    const names: string[] = cases.map(([, name]) => name);
    const entries = async () =>
      (await page.locator('[role="menuitem"] .k2-mi-label').allTextContents()).filter((label) => label !== "Zuerst");
    // a drawn word that is heard once its aria-hidden goes, while the menu is open: the entry says it at once
    await page.evaluate(() => window.__k2Uncover?.());
    await page.getByRole("menuitem", { name: "Archivieren gezeichnet alle", exact: true }).waitFor({ state: "visible" });
    expect(await entries()).toEqual(names.with(3, "Archivieren gezeichnet alle"));
    // a title and hidden words that change while the menu is open: the entries say the new names at once
    await page.evaluate(() => {
      window.__k2Rename?.("Entwurf speichern");
      window.__k2Reveal?.();
    });
    await page.getByRole("menuitem", { name: "Entwurf speichern", exact: true }).waitFor({ state: "visible" });
    const renamed = names.with(3, "Archivieren verborgen gezeichnet alle").with(7, "Entwurf speichern");
    expect(await entries()).toEqual(renamed);
    // an image's alt that changes while the menu is open: the entry says the new words at once
    await page.evaluate(() => window.__k2Retitle?.("Beleg"));
    await page.getByRole("menuitem", { name: "Beleg öffnen", exact: true }).waitFor({ state: "visible" });
    expect(await entries()).toEqual(renamed.with(4, "Beleg öffnen"));
    // and a drawing's title (its words, a change of the text inside it)
    await page.evaluate(() => window.__k2Redraw?.("Beleg"));
    await page.getByRole("menuitem", { name: "Beleg laden", exact: true }).waitFor({ state: "visible" });
    expect(await entries()).toEqual(renamed.with(4, "Beleg öffnen").with(5, "Beleg laden"));
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
