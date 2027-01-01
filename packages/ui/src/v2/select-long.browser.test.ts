import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Scene } from "../../test/v2-long-select.client";
import { measureV2Layout, visibleCount } from "./testing";

// A long Select opens with a search at the top of its list (select-live.tsx, test/v2-long-select.client.tsx): from
// eight options on, decided when the list opens. The closed field, the keys and the form value stay a Select's own.
// Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const onest = readFileSync(resolve(import.meta.dir, "../../dist/onest.css"), "utf8").replace(
  /url\((["']?)(\.\/[^"')]+)\1\)/g,
  (_, _quote: string, file: string) =>
    `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
);
const fonts = `${onest}\n${inlineIconSheet()}`;
const shots = process.env.UI_FEATURE_SHOTS;
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-long-select.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Options = { scene?: Scene; width?: number; touch?: boolean };
const withPage = async ({ scene = "fields", width = 1440, touch }: Options, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: touch, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root" data-scene="${scene}"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await settled(page);
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};

/** The closed field: the search in its list is a combobox too, but it has no popup of its own. */
const field = (page: Page, name: string) =>
  page.locator("[data-slot='select-trigger']").and(page.getByRole("combobox", { name, exact: true }));
const list = (page: Page) => page.locator("[data-slot='select-content']").locator("visible=true");
const search = (page: Page) => list(page).getByRole("combobox", { name: "Suchen", exact: true });
const options = (page: Page) => list(page).getByRole("option");
const names = (page: Page) => options(page).locator(".k2-mi-label").allTextContents();
const marked = (page: Page) => list(page).locator("[data-highlighted] .k2-mi-label").textContent();
const chosen = (page: Page) => page.evaluate(() => window.__k2Chosen);
const focused = (locator: ReturnType<Page["locator"]>) => locator.evaluate((element) => element === document.activeElement);
const open = async (page: Page, name: string, how: "click" | "tap" = "click") => {
  await field(page, name)[how]();
  await list(page).waitFor();
  await settled(page);
};
// a closed list can stay in the page, hidden; on the phone the sheet slides out first
const closed = (page: Page) =>
  page.waitForFunction(() => ![...document.querySelectorAll("[data-slot='select-content']")].some((panel) => panel.checkVisibility()));

test("eight options open with a search, seven do not; an entry that clears does not count, and `search: false` wins", async () => {
  await withPage({}, async (page) => {
    const height = async (name: string) => (await field(page, name).boundingBox())!.height;
    const before = await Promise.all(["Sieben", "Acht", "Ort"].map(height));
    expect(new Set(before).size).toBe(1);
    await shot(page, "closed-1440");

    // seven sites and "Kein Standort" are eight entries, and still a list to look over
    await open(page, "Sieben");
    expect(await options(page).count()).toBe(8);
    expect(await search(page).count()).toBe(0);
    await shot(page, "open-7-1440");
    await page.keyboard.press("Escape");
    await closed(page);

    await open(page, "Acht");
    expect(await options(page).count()).toBe(9);
    expect(await search(page).count()).toBe(1);
    // the search has the focus, the chosen option the mark and the check
    expect(await focused(search(page))).toBe(true);
    expect(await marked(page)).toBe("Berlin");
    expect(await list(page).locator("[aria-selected='true'] .ti-check").count()).toBe(1);
    await shot(page, "open-8-1440");
    await page.keyboard.press("Escape");
    await closed(page);
    expect(await focused(field(page, "Acht"))).toBe(true);

    await open(page, "Ohne Suche");
    expect(await options(page).count()).toBe(8);
    expect(await search(page).count()).toBe(0);
    await page.keyboard.press("Escape");
    await closed(page);
    // opening and closing left every closed field as it was
    expect(await Promise.all(["Sieben", "Acht", "Ort"].map(height))).toEqual(before);
    expect(await chosen(page)).toEqual([]);
  });
}, 30_000);

test("the search finds words without case and accents, also in the quiet words; Enter takes the marked one", async () => {
  await withPage({}, async (page) => {
    await open(page, "Ort");
    // all 250 are there to scroll through, and the chosen one is in view
    expect(await options(page).count()).toBe(250);
    expect(
      await options(page)
        .filter({ hasText: "Lager München" })
        .evaluate((row) => {
          const box = row.getBoundingClientRect();
          const frame = row.closest(".k2-picker-list")!.getBoundingClientRect();
          return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1;
        }),
    ).toBe(true);
    await shot(page, "open-250-1440");
    await page.keyboard.type("koln WERK");
    expect(await names(page)).toEqual(["Werkstatt Köln"]);
    expect(await marked(page)).toBe("Werkstatt Köln");
    await shot(page, "found-1440");
    await search(page).fill("zentrale");
    expect(await names(page)).toEqual(["Lager Köln"]);
    await page.keyboard.press("Enter");
    await closed(page);
    expect(await chosen(page)).toEqual(["place|p0-16"]);
    expect(await field(page, "Ort").textContent()).toContain("Lager Köln");
    expect(await focused(field(page, "Ort"))).toBe(true);
    // the next opening starts with an empty search and the whole list
    await open(page, "Ort");
    expect(await search(page).inputValue()).toBe("");
    expect(await options(page).count()).toBe(250);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await closed(page);
    expect(await chosen(page)).toEqual(["place|p0-16", "place|p0-17"]);
  });
}, 30_000);

test("nothing found is one line; Enter chooses nothing, and the list keeps its size and place while someone types", async () => {
  for (const scene of ["fields", "low"] as const)
    await withPage({ scene }, async (page) => {
      await open(page, "Ort");
      const [frame, input] = [(await list(page).boundingBox())!, (await search(page).boundingBox())!];
      const trigger = (await field(page, "Ort").boundingBox())!;
      if (scene === "low") {
        expect(frame.y + frame.height).toBeLessThanOrEqual(trigger.y);
        // a narrow field opens a list that still has room for its names
        expect(frame.width).toBe(240);
      } else {
        expect(frame.y).toBeGreaterThanOrEqual(trigger.y + trigger.height);
        expect(Math.abs(frame.width - trigger.width)).toBeLessThanOrEqual(1);
      }
      for (const text of ["werk", "werkstatt k", "xyz"]) {
        await search(page).fill(text);
        await settled(page);
        expect(await list(page).boundingBox()).toEqual(frame);
        expect(await search(page).boundingBox()).toEqual(input);
      }
      expect(await options(page).count()).toBe(0);
      await list(page).getByText("Nichts gefunden").waitFor();
      await shot(page, `nothing-${scene}-1440`);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      await page.keyboard.press("Enter");
      expect(await list(page).count()).toBe(1);
      expect(await chosen(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await closed(page);
    });
}, 60_000);

test("the length counts when the list opens: options that arrive later bring the search with the next opening", async () => {
  await withPage({}, async (page) => {
    await open(page, "Wachsend");
    expect(await options(page).count()).toBe(7);
    await page.evaluate(() => window.__k2Grow!());
    await options(page).nth(8).waitFor();
    expect(await options(page).count()).toBe(9);
    expect(await search(page).count()).toBe(0);
    await page.keyboard.press("Escape");
    await closed(page);
    await open(page, "Wachsend");
    expect(await search(page).count()).toBe(1);
    expect(await focused(search(page))).toBe(true);
  });
}, 30_000);

test("several values: the list stays open, a choice empties the search and stays marked, and it is announced", async () => {
  await withPage({}, async (page) => {
    await open(page, "Einsatzorte");
    await page.keyboard.type("messe ulm");
    expect(await names(page)).toEqual(["Messe Ulm"]);
    await page.keyboard.press("Enter");
    expect(await chosen(page)).toEqual(["areas|p5-24"]);
    expect(await search(page).inputValue()).toBe("");
    expect(await options(page).count()).toBe(250);
    expect(await marked(page)).toBe("Messe Ulm");
    await page.getByText("Messe Ulm hinzugefügt").waitFor({ state: "attached" });
    // a second Enter takes back what the first one chose
    await page.keyboard.press("Enter");
    expect(await chosen(page)).toEqual(["areas|p5-24", "areas|"]);
    await page.getByText("Messe Ulm entfernt").waitFor({ state: "attached" });
    await options(page).filter({ hasText: "Messe Rostock" }).click();
    // The test scrolls without a wheel or a finger, so the next row can stand in the place of this one, where a second
    // press belongs to it for half a second.
    await page.waitForFunction((from) => performance.now() - from > 500, await page.evaluate(() => performance.now()));
    await options(page).filter({ hasText: "Messe Nürnberg" }).click();
    expect(await focused(search(page))).toBe(true);
    expect(await list(page).locator("[aria-selected='true']").count()).toBe(2);
    await shot(page, "several-1440");
    await page.keyboard.press("Escape");
    await closed(page);
    expect(await field(page, "Einsatzorte").textContent()).toContain("Messe Nürnberg, Messe Rostock");
  });
}, 30_000);

test("the keys: typing on the closed field chooses as before, arrows open it, Tab closes it", async () => {
  await withPage({}, async (page) => {
    await open(page, "Acht");
    await page.keyboard.press("Escape");
    await closed(page);
    await page.keyboard.press("k");
    expect(await chosen(page)).toEqual(["eight|köln"]);
    await page.keyboard.press("ArrowDown");
    await list(page).waitFor();
    expect(await focused(search(page))).toBe(true);
    // the search is a combobox over the list below it
    expect(await search(page).getAttribute("aria-controls")).toBe(await list(page).getByRole("listbox").getAttribute("id"));
    expect(await search(page).getAttribute("aria-activedescendant")).toBe(
      await list(page).locator("[data-highlighted]").getAttribute("id"),
    );
    await page.keyboard.press("Tab");
    await closed(page);
    expect(await list(page).count()).toBe(0);
  });
}, 30_000);

test("a finger opens a sheet and no keyboard: the search takes the focus when someone taps it", async () => {
  await withPage({ width: 390, touch: true }, async (page) => {
    await shot(page, "closed-390");
    // the first opening, before the list's behaviour ever ran, and every later one
    for (const name of ["Ort", "Acht", "Ort"]) {
      await open(page, name, "tap");
      expect(await focused(search(page))).toBe(false);
      expect(await list(page).evaluate((panel) => panel.contains(document.activeElement))).toBe(true);
      const box = (await list(page).boundingBox())!;
      expect([box.x, box.width, Math.round(box.y + box.height)]).toEqual([0, 390, 900]);
      expect((await options(page).first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
      if (name === "Acht") await shot(page, "open-8-390");
      await page.keyboard.press("Escape");
      await closed(page);
    }
    await open(page, "Ort", "tap");
    await shot(page, "open-250-390");
    const height = (await list(page).boundingBox())!.height;
    await search(page).tap();
    expect(await focused(search(page))).toBe(true);
    await search(page).fill("archiv j");
    expect(await names(page)).toEqual(["Archiv Jena"]);
    await search(page).fill("xyz");
    await settled(page);
    expect((await list(page).boundingBox())!.height).toBe(height);
    await shot(page, "nothing-390");
    await search(page).fill("archiv j");
    expect(await visibleCount(options(page))).toBe(1);
    await options(page).first().tap();
    await closed(page);
    expect(await chosen(page)).toEqual(["place|p4-13"]);
    // a short list stays the menu at its field
    await open(page, "Sieben", "tap");
    expect(await search(page).count()).toBe(0);
    await shot(page, "open-7-390");
  });
}, 60_000);

test("a narrow window worked with the keyboard or a mouse shows the marked option; a finger sees none", async () => {
  const fill = (page: Page) =>
    list(page)
      .locator("[data-highlighted]")
      .evaluate((row) => getComputedStyle(row).backgroundColor);
  await withPage({ width: 800 }, async (page) => {
    await field(page, "Ort").focus();
    await page.keyboard.press("Enter");
    await list(page).waitFor();
    await page.keyboard.type("messe");
    await page.keyboard.press("ArrowDown");
    await settled(page);
    expect(await marked(page)).toBe("Messe Augsburg");
    expect(await fill(page)).not.toBe("rgba(0, 0, 0, 0)");
    await shot(page, "keyboard-800");
  });
  await withPage({ width: 800 }, async (page) => {
    await open(page, "Ort");
    const row = options(page).filter({ hasText: "Lager München" });
    await row.hover();
    await settled(page);
    expect(await marked(page)).toBe("Lager München");
    expect(await fill(page)).not.toBe("rgba(0, 0, 0, 0)");
  });
  await withPage({ width: 390, touch: true }, async (page) => {
    await open(page, "Ort", "tap");
    await search(page).tap();
    await search(page).pressSequentially("messe");
    await settled(page);
    expect(await fill(page)).toBe("rgba(0, 0, 0, 0)");
  });
}, 30_000);

for (const [width, touch] of [
  [1440, false],
  [390, true],
] as const)
  test(`${width} px: a Select in a dialog opens with its search; Escape closes the list and leaves the dialog`, async () => {
    await withPage({ scene: "dialog", width, touch }, async (page) => {
      const press = touch ? "tap" : "click";
      await page.getByRole("button", { name: "Neuer Auftrag" })[press]();
      await page.getByRole("dialog", { name: "Neuer Auftrag" }).waitFor();
      await settled(page);
      await open(page, "Standort", press);
      expect(await search(page).count()).toBe(1);
      expect(await focused(search(page))).toBe(!touch);
      await shot(page, `dialog-${width}`);
      await page.keyboard.press("Escape");
      await closed(page);
      await page.getByRole("dialog", { name: "Neuer Auftrag" }).waitFor();
      await open(page, "Standort", press);
      await search(page).fill("mai");
      await options(page).first()[press]();
      await closed(page);
      expect(await chosen(page)).toEqual(["dialog|mainz"]);
      await page.getByRole("dialog", { name: "Neuer Auftrag" }).waitFor();
    });
  }, 30_000);

test("the select cell of an editable table opens with its search; Tab saves and goes on to the short list", async () => {
  await withPage({ scene: "table" }, async (page) => {
    const cell = (id: string, column: string) =>
      page.getByRole("row").filter({ hasText: id }).locator(`td[data-edit-column="${column}"] .k2-cell-edit`);
    await cell("A-101", "site").press("F2");
    await list(page).waitFor();
    await settled(page);
    expect(await focused(search(page))).toBe(true);
    await shot(page, "cell-1440");
    await page.keyboard.type("frei");
    expect(await names(page)).toEqual(["Freiburg"]);
    await page.keyboard.press("Enter");
    await closed(page);
    expect(await chosen(page)).toEqual([]);
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => window.__k2Chosen!.length === 1);
    expect(await chosen(page)).toEqual(["A-101|freiburg"]);
    // the next cell has two kinds: no search
    await list(page).waitFor();
    expect(await options(page).count()).toBe(2);
    expect(await search(page).count()).toBe(0);
  });
}, 30_000);

test("the select cell on the phone opens its sheet without the on-screen keyboard", async () => {
  await withPage({ scene: "table", width: 390, touch: true }, async (page) => {
    await page.locator(".k2-row-edit button").first().tap();
    await list(page).waitFor();
    await settled(page);
    expect(await search(page).count()).toBe(1);
    expect(await focused(search(page))).toBe(false);
    await shot(page, "cell-390");
    await options(page).filter({ hasText: "Hamburg" }).tap();
    await closed(page);
    await page.getByRole("button", { name: "Speichern" }).tap();
    await page.waitForFunction(() => window.__k2Chosen!.length === 1);
    expect(await chosen(page)).toEqual(["A-101|hamburg"]);
  });
}, 30_000);

for (const width of [1440, 390])
  test(`${width} px: a Combobox says when more entries match than it shows`, async () => {
    await withPage({ scene: "combobox", width }, async (page) => {
      const place = page.getByRole("combobox", { name: "Ort", exact: true });
      const rows = page.getByRole("option").locator("visible=true");
      const line = page.getByText("Nur die ersten 8. Genauer suchen zeigt andere.");
      await place.click();
      await page.keyboard.type("Lager");
      await line.waitFor();
      expect(await rows.count()).toBe(8);
      expect(await page.evaluate(() => window.__k2Limits!.at(-1))).toBe(9);
      // the field reads the line after its own hint
      const described = (await place.getAttribute("aria-describedby"))!.split(" ");
      expect(described).toHaveLength(2);
      expect(await page.locator(`[id="${described[1]}"]`).textContent()).toContain("Nur die ersten 8");
      await shot(page, `combobox-${width}`);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      // exactly as many as it shows: no line
      await place.fill("Lager B");
      await rows.nth(3).waitFor({ state: "detached" });
      await line.waitFor({ state: "detached" });
      expect(await rows.count()).toBe(3);
      expect((await place.getAttribute("aria-describedby"))!.split(" ")).toHaveLength(1);
    });
  }, 30_000);
