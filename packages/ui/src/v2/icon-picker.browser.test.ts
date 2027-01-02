import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { hoverInPlace, launchBrowser, launchHookMs, missedByFinger, pageErrors, settled } from "../../test/browser";
import { iconFontFile, iconSheet } from "../../test/icon-font";
import { pressTwice } from "../../test/press-twice";
import { splitV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-icon-picker.client";

// The icon picker with its late part as a request of its own (test/v2-icon-picker.client.tsx): what a person sees while
// the names of all icons are on their way or do not come, and how they go through all of them.

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
const shots = process.env.ICON_PICKER_SHOTS;
let browser: Browser;
let scripts: Map<string, string>;
let late: string;
beforeAll(async () => {
  const [launched, built] = await Promise.all([launchBrowser(), splitV2Entry("v2-icon-picker.client.tsx")]);
  browser = launched;
  scripts = built.scripts;
  const chunk = [...built.outputs].find(([, output]) =>
    Object.keys(output.inputs).some((path) => path.endsWith("icons/icon-names-data.ts")),
  );
  if (!chunk) throw new Error("the names of all icons are in no chunk");
  late = chunk[0];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Setup = {
  width?: number;
  height?: number;
  locale?: string;
  dark?: boolean;
  query?: string;
  late?: "held" | "failed";
  still?: boolean;
};
type Late = { asked: () => number; release: () => void; works: () => void };
const withPage = async (setup: Setup, run: (page: Page, chunk: Late) => Promise<void>) => {
  const { width = 1440, height = 800, locale = "de", dark, query = "", still = true } = setup;
  const phone = width < 1024;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: still ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  let asked = 0;
  let broken = setup.late === "failed";
  let release = () => {};
  const held = setup.late === "held" ? new Promise<void>((done) => (release = done)) : undefined;
  try {
    await page.route("http://icons.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/icon-font/icons.css"><style>${css}
            body { margin: 0; min-height: 100vh; background: var(--k2-surface); } form { container: k2-pane / inline-size; max-width: 640px; margin: 0 auto; padding: 24px 16px; }
            </style></head><body class="k2-ui" data-theme="${dark ? "dark" : "light"}"><div id="root"></div><script type="module" src="/v2-icon-picker.client.js"></script></body></html>`,
        });
      if (path === "/icon-font/icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
      if (path.startsWith("/icon-font/")) return route.fulfill({ path: iconFontFile(path) });
      const name = path.slice(1);
      if (name === late) {
        asked += 1;
        await held;
        if (broken) return route.abort();
      }
      const body = scripts.get(name);
      return body === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: "text/javascript", body });
    });
    await page.goto(`http://icons.test/?${query}`);
    await page.locator('[data-k2-part="IconInput"], [data-k2-part="IconPicker"]').first().waitFor();
    await settled(page);
    await run(page, {
      asked: () => asked,
      release,
      works: () => {
        broken = false;
      },
    });
    expect(errors).toEqual([]);
  } finally {
    release();
    await context.close();
  }
};

const symbol = (page: Page) => page.getByRole("button", { name: /^Symbol / });
const search = (page: Page) => page.getByRole("searchbox").filter({ visible: true });
const allIcons = (page: Page) => page.getByRole("button", { name: /^(Alle Symbole|All icons)$/ });
const back = (page: Page) => page.getByRole("button", { name: /^(Zurück zu den Vorschlägen|Back to the suggestions)$/ });
const everything = (page: Page) => page.getByRole("grid", { name: /^(Alle Symbole|All icons)$/ });
const panel = (page: Page) => page.locator(".k2-pop.k2-icons");
/** What scrolls: the suggestions, or all icons in their place. */
const scroller = (page: Page) => page.locator(".k2-icons-grid").filter({ visible: true });
const cell = (page: Page, name: string) => page.getByRole("gridcell", { name, exact: true });
const names = (page: Page) => page.getByRole("gridcell").allTextContents();
const focused = (target: Locator) => target.evaluate((element) => element === document.activeElement);
const press = async (page: Page, target: Locator) => ((page.viewportSize()?.width ?? 0) < 1024 ? target.tap() : target.click());
/** A double click, or a double tap of a finger, at the place where the target stands. Whatever comes there gets the second. */
const twice = async (page: Page, target: Locator) => {
  await target.scrollIntoViewIfNeeded();
  // sooner it could be the second press of the one before
  await page.waitForTimeout(560);
  await settled(page);
  const box = (await target.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  if ((page.viewportSize()?.width ?? 0) < 1024) await pressTwice(page, () => page.touchscreen.tap(x, y), 120);
  else await page.mouse.dblclick(x, y);
  await settled(page);
};
/** Enter stays down: the browser sends it again and again. */
const holdEnter = async (page: Page) => {
  for (let times = 0; times < 6; times++) await page.keyboard.down("Enter");
  await settled(page);
  for (let times = 0; times < 3; times++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
};
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await settled(page);
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
/** The icon with the focus: its name, and that all of it shows in the list. */
const current = async (page: Page) => {
  await settled(page);
  return page.evaluate(() => {
    const element = document.activeElement;
    const list = element?.closest(".k2-icons-grid");
    if (!element?.matches('[role="gridcell"]') || !list) return { at: -1, shows: false };
    const [box, frame] = [element.getBoundingClientRect(), list.getBoundingClientRect()];
    return { at: Number(element.getAttribute("data-at")), shows: box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1 };
  });
};

test("the names of all icons load with the first open picker, and a search keeps its order when they come", async () => {
  await withPage({ late: "held" }, async (page, chunk) => {
    await settled(page);
    expect(chunk.asked()).toBe(0);
    await symbol(page).click();
    await cell(page, "Buch").waitFor();
    expect(chunk.asked()).toBe(1);
    // nothing is missing before a search
    expect(await page.getByText("Weitere Symbole").count()).toBe(0);
    await search(page).fill("truck");
    await page.getByText("Weitere Symbole werden geladen…").waitFor();
    expect(await names(page)).toEqual(["Lastwagen", "Lieferung"]);
    await shoot(page, "loading-1440");
    await search(page).press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    expect(await focused(cell(page, "Lieferung"))).toBe(true);
    chunk.release();
    await page.getByText("Weitere Symbole (6)").waitFor();
    expect(await page.getByText("Weitere Symbole werden geladen…").count()).toBe(0);
    expect((await names(page)).slice(0, 2)).toEqual(["Lastwagen", "Lieferung"]);
    expect((await names(page)).length).toBe(8);
    // the person stands where they stood, and goes on into what came
    expect(await focused(cell(page, "Lieferung"))).toBe(true);
    await page.keyboard.press("ArrowDown");
    expect(await current(page)).toEqual({ at: 3, shows: true });
    await page.keyboard.press("Enter");
    await panel(page).waitFor({ state: "hidden" });
    expect(await symbol(page).textContent()).toContain("Truck");
    expect(await focused(symbol(page))).toBe(true);
    await symbol(page).click();
    await cell(page, "Buch").waitFor();
    expect(chunk.asked()).toBe(1);
  });
}, 30_000);

test("of many matches at most 100 stand below the suggestions, with the true number", async () => {
  await withPage({ locale: "en" }, async (page) => {
    await symbol(page).click();
    await search(page).fill("letter");
    const title = page.getByText(/^More icons \(\d+\)$/);
    await title.waitFor();
    const count = Number(/\d+/.exec((await title.textContent())!)![0]);
    expect(count).toBeGreaterThan(200);
    await page.getByText(`100 of ${count}. “All icons” shows the rest.`).waitFor({ state: "attached" });
    expect((await names(page)).length).toBe((await page.locator('[role="rowgroup"]').first().getByRole("gridcell").count()) + 100);
    await allIcons(page).click();
    const rows = Number(await everything(page).getAttribute("aria-rowcount"));
    expect(Math.ceil((count + 1) / 5)).toBeLessThanOrEqual(rows);
    expect(await search(page).inputValue()).toBe("letter");
  });
}, 30_000);

for (const view of ["suggestions", "all icons"] as const)
  test(`${view}: when the late part does not load, the suggestions go on and a person can try again`, async () => {
    await withPage({ late: "failed", locale: "en" }, async (page, chunk) => {
      await symbol(page).click();
      await cell(page, "Book").waitFor();
      if (view === "all icons") await allIcons(page).click();
      else {
        await search(page).fill("drucker");
        await cell(page, "Printer").waitFor();
      }
      await page.getByText("The other icons could not be loaded.").filter({ visible: true }).waitFor();
      await shoot(page, `failed-${view.replace(" ", "-")}-1440`);
      if (view === "all icons") {
        await search(page).fill("drucker");
        await cell(page, "Printer").filter({ visible: true }).waitFor();
        await search(page).fill("");
      } else await search(page).fill("truck");
      const again = page.getByRole("button", { name: "Retry" }).filter({ visible: true });
      await again.click();
      await again.waitFor();
      await panel(page).waitFor();
      chunk.works();
      await again.focus();
      await page.keyboard.press("Enter");
      // all icons begin at the chosen one
      if (view === "all icons") await everything(page).getByRole("gridcell", { name: "Book", exact: true, selected: true }).waitFor();
      else await page.getByText("More icons (6)").waitFor();
      expect(await panel(page).evaluate((element) => element.contains(document.activeElement))).toBe(true);
      expect(await page.getByText("The other icons could not be loaded.").count()).toBe(0);
    });
  }, 30_000);

test("all icons take the place of the suggestions in the same window, and the keys go through them", async () => {
  await withPage({}, async (page) => {
    await symbol(page).click();
    await page.getByRole("radio", { name: "Orte" }).click();
    await cell(page, "Berg").waitFor();
    await scroller(page).evaluate((element) => element.scrollTo(0, 100));
    await settled(page);
    await shoot(page, "group-1440");
    const before = await panel(page).boundingBox();
    const strip = await page.getByRole("radiogroup").evaluate((element) => element.scrollLeft);
    await allIcons(page).click();
    await everything(page).waitFor();
    await settled(page);
    expect(await panel(page).boundingBox()).toEqual(before);
    expect(await focused(search(page))).toBe(true);
    await shoot(page, "all-1440");
    // the chosen icon shows, and only the rows around it are drawn
    await cell(page, "Buch").waitFor();
    expect(await page.getByRole("gridcell").count()).toBeLessThan(150);
    const rows = Number(await everything(page).getAttribute("aria-rowcount"));
    expect(rows).toBeGreaterThan(1000);

    await page.keyboard.press("ArrowDown");
    expect(await focused(cell(page, "Buch"))).toBe(true);
    let { at } = await current(page);
    const go = async (key: string, by: (at: number) => number) => {
      await page.keyboard.press(key);
      const now = await current(page);
      expect({ key, ...now }).toEqual({ key, at: by(at), shows: true });
      at = now.at;
    };
    await go("ArrowDown", (from) => from + 5);
    await go("ArrowUp", (from) => from - 5);
    await go("ArrowRight", (from) => from + 1);
    await go("Home", (from) => from - (from % 5));
    await go("End", (from) => from + 4);
    await page.keyboard.press("PageDown");
    const page1 = await current(page);
    const step = page1.at - at;
    expect(step).toBeGreaterThan(5);
    expect(step % 5).toBe(0);
    expect(page1.shows).toBe(true);
    at = page1.at;
    for (let times = 0; times < 20; times++) await go("PageDown", (from) => from + step);
    for (let times = 0; times < 20; times++) await go("PageUp", (from) => from - step);
    await go("Control+Home", () => 0);
    expect(await focused(cell(page, "12 hours"))).toBe(true);
    await page.keyboard.press("Control+End");
    const last = await current(page);
    expect(last.shows).toBe(true);
    expect(Math.ceil((last.at + 1) / 5)).toBe(rows);
    expect(await focused(cell(page, "Zzz off"))).toBe(true);
    await page.keyboard.press("PageDown");
    expect(await current(page)).toEqual(last);

    // back: the group, the place and the window as they were
    await page.keyboard.press("Escape");
    await everything(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await panel(page).boundingBox()).toEqual(before);
    expect(await focused(allIcons(page))).toBe(true);
    expect(await page.getByRole("radio", { checked: true }).textContent()).toBe("Orte");
    expect(await page.getByRole("radiogroup").evaluate((element) => element.scrollLeft)).toBe(strip);
    expect(await scroller(page).evaluate((element) => element.scrollTop)).toBe(100);
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "hidden" });
    expect(await focused(symbol(page))).toBe(true);
  });
}, 40_000);

test("a person scrolls far through all icons and goes on with the keys from the icon they stood at", async () => {
  await withPage({ locale: "en" }, async (page) => {
    await symbol(page).click();
    await allIcons(page).click();
    await cell(page, "Book").waitFor();
    await page.keyboard.press("ArrowDown");
    const { at } = await current(page);
    await hoverInPlace(scroller(page));
    await page.mouse.wheel(0, 20_000);
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".k2-icons-all .k2-icons-grid")].some((list) => list.scrollTop > 15_000),
    );
    await settled(page);
    await page.keyboard.press("ArrowRight");
    expect(await current(page)).toEqual({ at: at + 1, shows: true });
  });
}, 30_000);

test("a search stays between the two lists, also one without a match", async () => {
  await withPage({}, async (page) => {
    await symbol(page).click();
    await search(page).fill("haus");
    await cell(page, "Haus").waitFor();
    await allIcons(page).click();
    expect(await search(page).inputValue()).toBe("haus");
    expect((await names(page))[0]).toBe("Haus");
    await search(page).fill("qwertz");
    await page.getByText("Kein Symbol passt.").filter({ visible: true }).waitFor();
    await back(page).click();
    await allIcons(page).waitFor();
    expect(await search(page).inputValue()).toBe("qwertz");
    await page.getByText("Kein Symbol passt.").filter({ visible: true }).waitFor();
    await shoot(page, "none-1440");
    // and without a match the way there and back works too
    await allIcons(page).click();
    await back(page).waitFor();
    await page.keyboard.press("Escape");
    await allIcons(page).waitFor();
    await search(page).fill("Schluessel");
    await cell(page, "Schlüssel").waitFor();
    await search(page).press("Enter");
    await panel(page).waitFor({ state: "hidden" });
    expect(await symbol(page).textContent()).toBe("Schlüssel");
  });
}, 30_000);

test("an icon chosen from all icons closes the window, and the field has the focus and the class", async () => {
  await withPage({ locale: "en" }, async (page) => {
    await symbol(page).click();
    await allIcons(page).click();
    await search(page).fill("zodiac leo");
    await cell(page, "Zodiac leo").click();
    await panel(page).waitFor({ state: "hidden" });
    expect(await symbol(page).textContent()).toBe("Zodiac leo");
    expect(await focused(symbol(page))).toBe(true);
    expect(await page.locator("form").evaluate((form: HTMLFormElement) => new FormData(form).get("symbol"))).toBe("ti ti-zodiac-leo");
  });
}, 30_000);

test("a stored icon keeps its value in every form, also one the font does not have", async () => {
  await withPage({ locale: "en" }, async (page) => {
    const stored = () =>
      page.locator("form").evaluate((form: HTMLFormElement) => [1, 2, 3].map((at) => new FormData(form).get(`stored${at}`)));
    const values = ["truck", "ti ti-gone-icon", "ti:truck"];
    expect(await stored()).toEqual(values);
    expect(await page.getByRole("button", { name: /^Stored \d/ }).allTextContents()).toEqual(["Truck", "Gone icon", "ti:truck"]);
    for (const at of [1, 2, 3]) {
      await page.getByRole("button", { name: new RegExp(`^Stored ${at}`) }).click();
      await page.getByRole("button", { name: "Clear selection" }).waitFor();
      // a bare name means the same icon as its class
      if (at === 1) {
        await page.getByRole("radio", { name: "Places" }).click();
        expect(await page.getByRole("gridcell", { selected: true }).textContent()).toBe("Truck");
      }
      await page.keyboard.press("Escape");
      await panel(page).waitFor({ state: "hidden" });
    }
    expect(await stored()).toEqual(values);
  });
}, 30_000);

test("the last ones used stand in one line above the suggestions, and a search hides them", async () => {
  await withPage({ query: "show=own" }, async (page) => {
    const recent = page.getByRole("rowgroup", { name: "Zuletzt benutzt" });
    await recent.waitFor();
    // as many as fit beside each other
    expect(await recent.getByRole("gridcell").allTextContents()).toEqual(["Lastwagen", "Außerirdischer", "Zodiac leo", "Gone icon"]);
    await page.getByRole("rowgroup", { name: "Empfohlen" }).waitFor();
    await recent.getByRole("gridcell").nth(1).focus();
    await page.keyboard.press("ArrowDown");
    expect(await current(page)).toEqual({ at: 5, shows: true });
    await page.keyboard.press("ArrowUp");
    expect(await current(page)).toEqual({ at: 1, shows: true });
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__k2IconsPicked)).toEqual(["ti ti-alien"]);
    await recent.getByRole("gridcell", { name: "Außerirdischer", selected: true }).waitFor();
    expect(await recent.getByRole("gridcell").allTextContents()).toEqual(["Außerirdischer", "Lastwagen", "Zodiac leo", "Gone icon"]);
    await page.getByRole("radio", { name: "Essen" }).click();
    await recent.waitFor({ state: "detached" });
  });
}, 30_000);

for (const width of [390, 320])
  test(`${width}: in a panel of an application's own a finger goes to all icons and back`, async () => {
    await withPage({ width, query: "show=own&width=100%25" }, async (page) => {
      const picker = page.locator('[data-k2-part="IconPicker"]');
      const before = await picker.boundingBox();
      await allIcons(page).tap();
      await everything(page).waitFor();
      await settled(page);
      expect(await picker.boundingBox()).toEqual(before);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await cell(page, "Buch").waitFor();
      await shoot(page, `own-all-${width}`);
      await back(page).tap();
      await everything(page).waitFor({ state: "detached" });
      await settled(page);
      expect(await picker.boundingBox()).toEqual(before);
      await shoot(page, `own-${width}`);
      await search(page).fill("lkw");
      await cell(page, "Lastwagen").tap();
      expect(await page.evaluate(() => window.__k2IconsPicked)).toEqual(["ti ti-truck"]);
    });
  }, 30_000);

for (const width of [1440, 390, 320])
  test(`${width}: at a field inside a panel all icons are a step of the step, with one way back at a time`, async () => {
    await withPage({ width, still: false }, async (page) => {
      const window = page.locator(".k2-pop:visible");
      await press(page, page.getByRole("button", { name: "Aussehen", exact: true }));
      await press(page, page.getByRole("button", { name: /^Kopf / }));
      await allIcons(page).waitFor();
      await settled(page);
      await shoot(page, `step-${width}`);
      const before = await window.boundingBox();
      await press(page, allIcons(page));
      await cell(page, "Buch").waitFor();
      await settled(page);
      expect(await window.count()).toBe(1);
      expect(await window.boundingBox()).toEqual(before);
      expect(await page.locator(".k2-panel-back").filter({ visible: true }).count()).toBe(1);
      await shoot(page, `step-all-${width}`);
      if (width < 1024) expect(await missedByFinger(window.locator("button:visible:not(.k2-icons-cell)"))).toEqual([]);
      await page.keyboard.press("Escape");
      await everything(page).waitFor({ state: "detached" });
      await settled(page);
      expect(await window.boundingBox()).toEqual(before);
      await press(page, allIcons(page));
      await press(page, back(page));
      // the two arrows stand in one place: sooner it is the second press of a double click
      await page.waitForTimeout(560);
      await press(page, page.getByRole("button", { name: "Zurück zu Kopf" }));
      await page.locator(".k2-icons-grid").first().waitFor({ state: "detached" });
      expect(await window.count()).toBe(1);
      expect(await focused(page.getByRole("button", { name: /^Kopf / }))).toBe(true);
    });
  }, 40_000);

for (const width of [1440, 390]) {
  const press2 = width === 390 ? "double tap" : "double click";
  test(`${width}: a ${press2} at a field does what one press does, on every way through the picker`, async () => {
    await withPage({ width }, async (page) => {
      await twice(page, symbol(page));
      await allIcons(page).waitFor();
      await twice(page, allIcons(page));
      await everything(page).waitFor();
      expect(await symbol(page).textContent()).toBe("Buch");
      await twice(page, back(page));
      await everything(page).waitFor({ state: "detached" });
      await panel(page).waitFor();
      // the bar brings the chosen group into sight, and another one under the pointer
      const group = page.getByRole("radio", { name: "Arbeit" });
      await twice(page, group);
      expect(await group.getAttribute("aria-checked")).toBe("true");
      const target = page.getByRole("gridcell").nth(6);
      const chosen = await target.textContent();
      await twice(page, target);
      await panel(page).waitFor({ state: "hidden" });
      expect(await symbol(page).textContent()).toBe(chosen!);
      // what lies below the panel got no press of it
      expect(await page.locator('.k2-pop:visible, [role="dialog"]:visible').count()).toBe(0);
      await symbol(page).focus();
      await page.keyboard.press("Enter");
      await twice(page, page.getByRole("button", { name: "Auswahl löschen" }));
      await panel(page).waitFor({ state: "hidden" });
      expect(await page.locator("form").evaluate((form: HTMLFormElement) => new FormData(form).get("symbol"))).toBe("");
    });
  }, 40_000);

  test(`${width}: a ${press2} in a panel leads one step on or back`, async () => {
    await withPage({ width, still: false }, async (page) => {
      const head = page.getByRole("button", { name: /^Kopf / });
      await press(page, page.getByRole("button", { name: "Aussehen", exact: true }));
      await head.waitFor();
      await twice(page, head);
      await allIcons(page).waitFor();
      await twice(page, allIcons(page));
      await everything(page).waitFor();
      await twice(page, back(page));
      await everything(page).waitFor({ state: "detached" });
      // the arrow of this step stands where the one before stood
      const out = page.getByRole("button", { name: "Zurück zu Kopf" });
      await out.waitFor();
      await twice(page, out);
      await out.waitFor({ state: "detached" });
      expect(await head.textContent()).toBe("Buch");
      expect(await page.locator(".k2-pop:visible").count()).toBe(1);
    });
  }, 40_000);

  test(`${width}: a ${press2} in a picker without a field chooses at most the icon that was pressed`, async () => {
    await withPage({ width, query: "show=own&width=100%25" }, async (page) => {
      const picked = () => page.evaluate(() => window.__k2IconsPicked);
      await twice(page, allIcons(page));
      await everything(page).waitFor();
      await twice(page, back(page));
      await everything(page).waitFor({ state: "detached" });
      expect(await picked()).toEqual([]);
      // the chosen icon goes to the front of the ones used last, and another one comes to its place
      await twice(page, page.getByRole("rowgroup", { name: "Zuletzt benutzt" }).getByRole("gridcell").nth(2));
      expect(await picked()).toEqual(["ti ti-zodiac-leo"]);
    });
  }, 40_000);

  test(`${width}: a ${press2} on "Retry" chooses nothing of what comes`, async () => {
    await withPage({ width, late: "failed", locale: "en" }, async (page, chunk) => {
      await press(page, symbol(page));
      await allIcons(page).waitFor();
      await settled(page);
      await press(page, allIcons(page));
      const again = page.getByRole("button", { name: "Retry" }).filter({ visible: true });
      await again.waitFor();
      chunk.works();
      await twice(page, again);
      await cell(page, "Book").waitFor();
      await panel(page).waitFor();
      expect(await symbol(page).textContent()).toBe("Book");
    });
  }, 30_000);
}

test("after Escape the next press counts at once, also on a page too busy for its timers", async () => {
  await withPage({}, async (page) => {
    await symbol(page).click();
    await allIcons(page).waitFor();
    await settled(page);
    await page.evaluate(() => {
      const real = window.setTimeout.bind(window);
      Object.assign(window, { setTimeout: (run: () => void, ms?: number) => real(run, ms || 400) });
    });
    for (let round = 0; round < 3; round++) {
      await allIcons(page).click();
      await everything(page).waitFor();
      await page.keyboard.press("Escape");
      await everything(page).waitFor({ state: "detached" });
    }
  });
}, 30_000);

test("Enter that stays down opens one thing and chooses nothing", async () => {
  await withPage({}, async (page) => {
    await symbol(page).focus();
    await holdEnter(page);
    await panel(page).waitFor();
    expect(await focused(search(page))).toBe(true);
    await allIcons(page).focus();
    await holdEnter(page);
    await everything(page).waitFor();
    expect(await focused(search(page))).toBe(true);
    await back(page).focus();
    await holdEnter(page);
    await everything(page).waitFor({ state: "detached" });
    expect(await focused(allIcons(page))).toBe(true);
    await search(page).fill("lkw");
    await cell(page, "Lastwagen").waitFor();
    await search(page).focus();
    await holdEnter(page);
    await panel(page).waitFor({ state: "hidden" });
    expect(await focused(symbol(page))).toBe(true);
    expect(await symbol(page).textContent()).toBe("Lastwagen");
  });
}, 30_000);

for (const from of ["the search", "an icon", "a group", "all icons"] as const)
  test(`Escape from ${from} clears the word first, and only the next one reaches the panel of an application`, async () => {
    await withPage({ query: "show=own" }, async (page) => {
      await page.evaluate(() => {
        window.__k2Escapes = 0;
        document.querySelector("[data-own]")?.addEventListener("keydown", (event) => {
          if (event instanceof KeyboardEvent && event.key === "Escape") window.__k2Escapes = (window.__k2Escapes ?? 0) + 1;
        });
      });
      const reached = () => page.evaluate(() => window.__k2Escapes);
      await search(page).fill("paket");
      await cell(page, "Paket").waitFor();
      if (from === "an icon") await search(page).press("ArrowDown");
      if (from === "a group") await page.getByRole("radio", { checked: true }).focus();
      if (from === "all icons") {
        // there it leads back, and the word stays
        await allIcons(page).click();
        await everything(page).waitFor();
        await page.keyboard.press("Escape");
        await everything(page).waitFor({ state: "detached" });
        expect(await search(page).inputValue()).toBe("paket");
      }
      await page.keyboard.press("Escape");
      expect(await search(page).inputValue()).toBe("");
      expect(await focused(search(page))).toBe(true);
      expect(await reached()).toBe(0);
      await page.keyboard.press("Escape");
      expect(await reached()).toBe(1);
    });
  }, 30_000);

test("390: the sheet of a field keeps its height for all icons", async () => {
  await withPage({ width: 390, height: 844, dark: true }, async (page) => {
    await symbol(page).tap();
    await allIcons(page).waitFor();
    await settled(page);
    await shoot(page, "sheet-dark-390");
    const before = await panel(page).boundingBox();
    await allIcons(page).tap();
    await cell(page, "Buch").waitFor();
    await settled(page);
    expect(await panel(page).boundingBox()).toEqual(before);
    expect(await missedByFinger(panel(page).locator("button:visible:not(.k2-icons-cell)"))).toEqual([]);
    await shoot(page, "sheet-all-dark-390");
    await search(page).fill("karte");
    await cell(page, "Kreditkarte").waitFor();
    await shoot(page, "sheet-search-dark-390");
    await cell(page, "Kreditkarte").tap();
    await panel(page).waitFor({ state: "hidden" });
    expect(await symbol(page).textContent()).toBe("Kreditkarte");
  });
}, 30_000);
