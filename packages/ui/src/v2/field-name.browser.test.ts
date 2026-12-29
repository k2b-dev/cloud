import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-field-name-hydrate.client";

// A control is named by its Field's label when the Field has one, and by its own `label` otherwise: a Field that only
// gives an error or a hint takes no name away. The same as the server sent it, once hydrated, and once a Select's
// behaviour took its trigger's place (the live trigger lost its own name inside any Field). A labelled Field names its
// control alone: the control's own label does not stand beside it.
const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
let browser: Browser;
let client: string;
let server: { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-field-name-hydrate-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-field-name-hydrate.server.tsx", "ssr"));
  const [{ render }, bundled, launched] = await Promise.all([
    import(file) as Promise<{ render: () => { html: string; script: string } }>,
    bundleV2Entry("v2-field-name-hydrate.client.tsx", "dom"),
    launchBrowser(),
  ]);
  server = render();
  [client, browser] = [bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Each named control: what names it (the words it is labelled by, or its own label) and what describes it. */
const names = (page: Page) =>
  page.evaluate(() => {
    const words = (ids: string | null) =>
      (ids ?? "")
        .split(" ")
        .filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent?.trim())
        .join(" ");
    return Array.from(document.querySelectorAll('[data-k2-part="Select"], [data-k2-part="SegmentedControl"]')).map((control) => ({
      part: control.getAttribute("data-k2-part"),
      labelledBy: words(control.getAttribute("aria-labelledby")) || null,
      label: control.getAttribute("aria-label"),
      described: words(control.getAttribute("aria-describedby")) || null,
    }));
  });

const expected = [
  { part: "Select", labelledBy: null, label: "Stufe", described: "Wähle eine andere Stufe." },
  { part: "SegmentedControl", labelledBy: null, label: "Ansicht", described: "Wähle eine andere Ansicht." },
  // links name their row of choices; a nav carries no description
  { part: "SegmentedControl", labelledBy: null, label: "Bereich", described: null },
  { part: "Select", labelledBy: "Farbe", label: null, described: null },
  { part: "SegmentedControl", labelledBy: "Sicht", label: null, described: null },
  { part: "SegmentedControl", labelledBy: "Teil", label: null, described: null },
  { part: "Select", labelledBy: "Rückmeldung", label: null, described: null },
];

test("controls keep their own name in a field without a label, and take a labelled field's name alone, through hydration and the live select", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<style>${css}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    // as the server sent it
    expect(await names(page)).toEqual(expected);
    await page.addScriptTag({ content: client });
    // a hydration that throws never sets the flag: its error is the finding, not the timeout
    await page.waitForFunction(() => window.__k2Hydrated === true).catch(() => undefined);
    await settled(page);
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => window.__k2Hydrated)).toBe(true);
    // hydrated
    expect(await names(page)).toEqual(expected);
    // each Select opened once and a value chosen: its behaviour took the trigger's place, the names stay
    for (const name of ["Stufe", "Farbe"]) {
      await page.getByRole("combobox", { name, exact: true }).click();
      // only the open list's options count: a closed list keeps its own in the page, hidden
      const option = page.getByRole("option", { name: "Zwei", exact: true });
      await option.click();
      await option.waitFor({ state: "hidden" });
      expect(await page.getByRole("combobox", { name, exact: true }).evaluate((element) => element.id !== "")).toBe(true);
    }
    expect(await names(page)).toEqual(expected);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("a press on a field's label focuses its control, on the label of a group of choices it moves and chooses nothing", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<style>${css}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    const label = (words: string) => page.locator(".k2-field-label").filter({ hasText: words });
    await label("Rückmeldung").click();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    const chosen = ["Anruf", "E-Mail"].map((name) => page.getByRole("radio", { name, exact: true }).isChecked());
    expect(await Promise.all(chosen)).toEqual([false, false]);
    await label("Farbe").click();
    const farbe = page.getByRole("combobox", { name: "Farbe", exact: true });
    expect(await farbe.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
