import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-list-keys.client";
import type {} from "../../test/v2-list-keys.fixture";

// Lists the keyboard walks (`List keys`, `onExpandedChange`, `selection`): one stop of the Tab key per list, the
// arrows, Home and End inside it, Enter acts, → and ← open and close levels, and rows to choose with DataTable's
// rules. Rendered on the server and hydrated in the browser (test/v2-list-keys.fixture.tsx), in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let server: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-list-keys-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-list-keys.server.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  server = render();
  [client, browser] = await Promise.all([bundleV2Entry("v2-list-keys.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const withPage = async (run: (page: Page) => Promise<void>, { height = 900, touch = false } = {}) => {
  const page = await browser.newPage({ viewport: { width: 1440, height }, hasTouch: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await page.evaluate(() => {
      window.__k2Sent = document.getElementById("root")!.cloneNode(true);
    });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The focused element: the value of its row and the name of its list. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    return { list: active?.closest(".k2-list")?.getAttribute("aria-label"), value: active?.getAttribute("data-value") };
  });
/** Each row of a list: its value, whether it is the tab stop, and what it says to assistive technology. */
const rowsOf = (page: Page, label: string) =>
  page.evaluate(
    (label) =>
      [...document.querySelectorAll<HTMLElement>(`.k2-list[aria-label="${label}"] > .k2-row`)].map((row) => ({
        value: row.dataset.value,
        tabindex: row.getAttribute("tabindex"),
        role: row.getAttribute("role"),
        selected: row.getAttribute("aria-selected"),
        expanded: row.getAttribute("aria-expanded"),
        level: row.getAttribute("aria-level"),
      })),
    label,
  );
const row = (page: Page, label: string, value: string) => page.locator(`.k2-list[aria-label="${label}"] > .k2-row[data-value="${value}"]`);
const chosen = (page: Page) => page.evaluate(() => ({ colours: window.__listKeys.colours(), ticks: window.__listKeys.ticks() }));

test("hydration: the lists the keyboard walks are what the server sent, with their roles and tab stops", async () => {
  await withPage(async (page) => {
    expect(await page.evaluate(sentVsLive)).toEqual([]);
    expect(await page.evaluate(() => window.__documentKeys)).toBe(0);
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll(".k2-list")].map((list) => [
          list.getAttribute("aria-label"),
          list.getAttribute("role"),
          list.getAttribute("aria-multiselectable"),
        ]),
      ),
    ).toEqual([
      ["Kategorien", "tree", null],
      ["Farben", "listbox", "true"],
      ["Material", "listbox", "true"],
      ["Orte", "listbox", null],
      ["Fächer", "listbox", null],
      ["Seiten", "list", null],
      ["Regale", "listbox", null],
    ]);
    expect(await rowsOf(page, "Kategorien")).toEqual([
      { value: "holz", tabindex: "0", role: "treeitem", selected: null, expanded: "true", level: "1" },
      { value: "laubholz", tabindex: "-1", role: "treeitem", selected: null, expanded: "false", level: "2" },
      { value: "nadelholz", tabindex: "-1", role: "treeitem", selected: null, expanded: null, level: "2" },
      { value: "metall", tabindex: "-1", role: "treeitem", selected: null, expanded: "false", level: "1" },
      { value: "stein", tabindex: "-1", role: "treeitem", selected: null, expanded: null, level: "1" },
    ]);
    // the chosen row is the tab stop
    expect((await rowsOf(page, "Farben")).map((each) => [each.value, each.tabindex, each.selected, each.role])).toEqual([
      ["rot", "-1", "false", "option"],
      ["gruen", "-1", "false", "option"],
      ["blau", "0", "true", "option"],
      ["gelb", "-1", "false", "option"],
      ["schwarz", "-1", "false", "option"],
    ]);
  });
});

test("Tab enters each list once on its stop, and Shift+Tab comes back to the row last focused", async () => {
  await withPage(async (page) => {
    await row(page, "Kategorien", "holz").focus();
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "laubholz" });
    await page.keyboard.press("Tab");
    expect(await focused(page)).toEqual({ list: "Farben", value: "blau" });
    await page.keyboard.press("Tab");
    expect(await focused(page)).toEqual({ list: "Material", value: "brett" });
    await page.keyboard.press("Tab");
    expect(await focused(page)).toEqual({ list: "Orte", value: "lager" });
    await page.keyboard.press("Tab");
    expect(await focused(page)).toEqual({ list: "Fächer", value: "a" });
    // the plain list keeps its links in the order of the Tab key
    await page.keyboard.press("Tab");
    // (the row's link lies over the row and is named by its lines, so it holds no text itself)
    expect(await page.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("#start");
    for (let back = 0; back < 5; back++) await page.keyboard.press("Shift+Tab");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "laubholz" });
    // the row the Tab key enters on is the one last focused, and it is the only one
    expect((await rowsOf(page, "Kategorien")).filter((each) => each.tabindex === "0").map((each) => each.value)).toEqual(["laubholz"]);
  });
});

// A test that presses on the list itself (`getByRole("tree").press(…)`, which focuses it first) and a script's
// `list.focus()` reach the rows' keys: the list hands the focus to its stop, as a menu takes it itself. It stays out of
// the order of the Tab key.
test("the list itself takes the focus and hands it to its stop, so a press on the list reaches the rows' keys", async () => {
  await withPage(async (page) => {
    await page.getByRole("tree", { name: "Kategorien" }).press("ArrowDown");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "laubholz" });
    // the chosen row is the stop of a list to choose in
    await page.getByRole("listbox", { name: "Farben" }).press("ArrowDown");
    expect(await focused(page)).toEqual({ list: "Farben", value: "gelb" });
    expect(await chosen(page)).toEqual({ colours: ["gelb"], ticks: [] });
    await page.evaluate(() => document.querySelector<HTMLElement>('.k2-list[aria-label="Orte"]')?.focus());
    expect(await focused(page)).toEqual({ list: "Orte", value: "lager" });
    // the list is no stop of the Tab key of its own, and a plain list takes no focus
    expect(await page.evaluate(() => [...document.querySelectorAll(".k2-list")].map((list) => list.getAttribute("tabindex")))).toEqual([
      "-1",
      "-1",
      "-1",
      "-1",
      "-1",
      null,
      "-1",
    ]);
    await row(page, "Kategorien", "holz").focus();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toEqual({ list: "Farben", value: "gelb" });
  });
});

// A press of the mouse or a finger on the list outside its rows (a group's head, a gap) focuses the list itself. It
// hands the focus to its stop without scrolling: the place being read stays, and the keys go on from the stop.
for (const touch of [false, true])
  test(`a ${touch ? "tap" : "click"} on a group's head in a scrolled pane keeps the place being read; the keys go on from the stop`, async () => {
    await withPage(
      async (page) => {
        const head = page.locator('.k2-list[aria-label="Regale"] > .k2-list-group');
        await head.evaluate((element) => element.scrollIntoView({ block: "start" }));
        await settled(page);
        /** The scroll offsets of the list's ancestors, and whether its first row, the stop, stands above the view. */
        const reading = () =>
          page.evaluate(() => {
            const list = document.querySelector<HTMLElement>('.k2-list[aria-label="Regale"]')!;
            const tops: number[] = [];
            let scroller: HTMLElement | undefined;
            for (let at = list.parentElement; at; at = at.parentElement) {
              tops.push(at.scrollTop);
              if (!scroller && at.scrollTop > 0) scroller = at;
            }
            const first = list.querySelector('[data-value="r1"]')!.getBoundingClientRect();
            return { tops, stopAbove: scroller !== undefined && first.bottom <= scroller.getBoundingClientRect().top + 1 };
          });
        const before = await reading();
        expect(before.stopAbove).toBe(true);
        if (touch) await head.tap();
        else await head.click();
        await settled(page);
        expect(await reading()).toEqual(before);
        expect(await focused(page)).toEqual({ list: "Regale", value: "r1" });
        await page.keyboard.press("ArrowDown");
        expect(await focused(page)).toEqual({ list: "Regale", value: "r2" });
      },
      { height: 400, touch },
    );
  });

test("the arrows, Home and End move the focus without wrapping; Ctrl+arrow belongs to the page", async () => {
  await withPage(async (page) => {
    await row(page, "Kategorien", "holz").focus();
    await page.keyboard.press("ArrowUp");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "holz" });
    await page.keyboard.press("End");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "stein" });
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "stein" });
    await page.keyboard.press("ArrowUp");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "metall" });
    await page.keyboard.press("Home");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "holz" });
    await page.keyboard.press("Control+ArrowDown");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "holz" });
    // the keys stay in the list that has the focus: the colours did not move or change
    expect(await chosen(page)).toEqual({ colours: ["blau"], ticks: [] });
    expect((await rowsOf(page, "Farben")).find((each) => each.tabindex === "0")?.value).toBe("blau");
  });
});

test("Enter acts once on the row, and without onAction follows the row's link", async () => {
  await withPage(async (page) => {
    await row(page, "Kategorien", "metall").focus();
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__listKeys.actions)).toEqual(["metall"]);
    await row(page, "Orte", "werkstatt").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => location.hash === "#werkstatt");
    // the row's link is no stop of its own
    expect(await row(page, "Orte", "werkstatt").locator("a").getAttribute("tabindex")).toBe("-1");
  });
});

test("→ opens a level and enters it, ← closes it and goes back to the parent", async () => {
  await withPage(async (page) => {
    await row(page, "Kategorien", "laubholz").focus();
    await page.keyboard.press("ArrowRight");
    await settled(page);
    expect(await row(page, "Kategorien", "laubholz").getAttribute("aria-expanded")).toBe("true");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "laubholz" });
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "eiche" });
    // a leaf: → does nothing, ← goes to the parent
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "eiche" });
    await page.keyboard.press("ArrowLeft");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "laubholz" });
    await page.keyboard.press("ArrowLeft");
    await settled(page);
    expect(await row(page, "Kategorien", "laubholz").getAttribute("aria-expanded")).toBe("false");
    expect(await row(page, "Kategorien", "eiche").count()).toBe(0);
    await page.keyboard.press("ArrowLeft");
    expect(await focused(page)).toEqual({ list: "Kategorien", value: "holz" });
    expect(await page.evaluate(() => window.__listKeys.expanded)).toEqual([
      ["laubholz", true],
      ["laubholz", false],
    ]);
  });
});

test("the arrow opens and closes a level for the pointer, and the words of every row at one level start at one edge", async () => {
  await withPage(async (page) => {
    const arrow = row(page, "Kategorien", "metall").locator(".k2-tree-chev");
    await arrow.click();
    await settled(page);
    expect(await row(page, "Kategorien", "metall").getAttribute("aria-expanded")).toBe("true");
    expect(await row(page, "Kategorien", "stahl").count()).toBe(1);
    await arrow.click();
    await settled(page);
    expect(await row(page, "Kategorien", "metall").getAttribute("aria-expanded")).toBe("false");
    expect(await row(page, "Kategorien", "stahl").count()).toBe(0);
    expect(await page.evaluate(() => window.__listKeys.expanded)).toEqual([
      ["metall", true],
      ["metall", false],
    ]);
    // a leaf has no arrow, and its words stand where a branch's words stand at its level
    expect(await row(page, "Kategorien", "stein").locator(".k2-tree-chev .k2-icon").count()).toBe(0);
    const left = (value: string) =>
      row(page, "Kategorien", value)
        .locator(".k2-row-title")
        .evaluate((element) => element.getBoundingClientRect().left);
    expect(await left("stein")).toBe(await left("metall"));
    expect(await left("nadelholz")).toBe(await left("laubholz"));
    expect((await left("laubholz")) - (await left("holz"))).toBe(20);
  });
});

test("a press on a row's link gives the focus to the row: the arrows go on from it, and Shift+Tab comes back to it", async () => {
  await withPage(async (page) => {
    await row(page, "Orte", "lager").click();
    await page.waitForFunction(() => location.hash === "#lager");
    expect(await focused(page)).toEqual({ list: "Orte", value: "lager" });
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toEqual({ list: "Orte", value: "werkstatt" });
    await page.keyboard.press("Home");
    expect(await focused(page)).toEqual({ list: "Orte", value: "lager" });
    await row(page, "Orte", "werkstatt").click();
    expect(await focused(page)).toEqual({ list: "Orte", value: "werkstatt" });
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest(".k2-list")?.getAttribute("aria-label"))).toBe("Fächer");
    await page.keyboard.press("Shift+Tab");
    expect(await focused(page)).toEqual({ list: "Orte", value: "werkstatt" });
    expect((await rowsOf(page, "Orte")).filter((each) => each.tabindex === "0").map((each) => each.value)).toEqual(["werkstatt"]);
  });
});

test("a row the selection refuses stays in the walk, says it cannot be chosen, and is not chosen", async () => {
  await withPage(async (page) => {
    const disabled = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.k2-list[aria-label="Fächer"] > .k2-row')].map((each) => each.getAttribute("aria-disabled")),
      );
    expect(await disabled()).toEqual([null, "true", null]);
    await row(page, "Fächer", "a").click();
    expect(await page.evaluate(() => window.__listKeys.shelves())).toEqual(["a"]);
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toEqual({ list: "Fächer", value: "b" });
    await page.keyboard.press(" ");
    // (the pointer presses it anyway: Playwright itself waits for an element that is not aria-disabled)
    await row(page, "Fächer", "b").click({ force: true });
    expect(await page.evaluate(() => window.__listKeys.shelves())).toEqual(["a"]);
    expect(await row(page, "Fächer", "b").getAttribute("aria-selected")).toBe("false");
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toEqual({ list: "Fächer", value: "c" });
    expect(await page.evaluate(() => window.__listKeys.shelves())).toEqual(["c"]);
  });
});

test("with a selection, Ctrl or Cmd with an arrow, Home or End moves the focus and keeps the choice; Alt belongs to the page", async () => {
  await withPage(async (page) => {
    await row(page, "Farben", "blau").focus();
    await page.keyboard.press("ControlOrMeta+ArrowDown");
    expect(await focused(page)).toEqual({ list: "Farben", value: "gelb" });
    expect(await chosen(page)).toMatchObject({ colours: ["blau"] });
    await page.keyboard.press("ControlOrMeta+End");
    expect(await focused(page)).toEqual({ list: "Farben", value: "schwarz" });
    await page.keyboard.press("ControlOrMeta+Home");
    expect(await focused(page)).toEqual({ list: "Farben", value: "rot" });
    expect(await chosen(page)).toMatchObject({ colours: ["blau"] });
    await page.keyboard.press("Alt+ArrowDown");
    expect(await focused(page)).toEqual({ list: "Farben", value: "rot" });
    expect(await chosen(page)).toMatchObject({ colours: ["blau"] });
  });
});

test("rows to choose follow DataTable's rules: a press, Ctrl, Shift, the arrows, Ctrl+A and Escape", async () => {
  await withPage(async (page) => {
    await row(page, "Farben", "rot").click();
    expect(await chosen(page)).toMatchObject({ colours: ["rot"] });
    await row(page, "Farben", "gelb").click({ modifiers: ["ControlOrMeta"] });
    expect((await chosen(page)).colours).toEqual(["rot", "gelb"]);
    await row(page, "Farben", "blau").click({ modifiers: ["Shift"] });
    // a range from the row last changed (gelb) to this one, in place of the choice
    expect([...(await chosen(page)).colours].sort()).toEqual(["blau", "gelb"]);
    // the arrows move the choice along from the focused row (blau), Shift+arrow extends it
    await page.keyboard.press("ArrowDown");
    expect((await chosen(page)).colours).toEqual(["gelb"]);
    expect(await focused(page)).toEqual({ list: "Farben", value: "gelb" });
    await page.keyboard.press("Shift+ArrowDown");
    expect([...(await chosen(page)).colours].sort()).toEqual(["gelb", "schwarz"]);
    await page.keyboard.press("ControlOrMeta+a");
    expect((await chosen(page)).colours).toHaveLength(5);
    await page.keyboard.press("Escape");
    expect((await chosen(page)).colours).toEqual([]);
    // Space chooses the focused row (schwarz)
    await page.keyboard.press(" ");
    expect((await chosen(page)).colours).toEqual(["schwarz"]);
    await settled(page);
    // aria-selected and the blue tint
    const look = await page.evaluate(() => {
      const probe = document.createElement("i");
      document.body.append(probe);
      probe.style.backgroundColor = "var(--k2-blue-tint)";
      const blue = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const rowOf = (value: string) => document.querySelector(`.k2-list[aria-label="Farben"] > .k2-row[data-value="${value}"]`)!;
      return {
        blue: getComputedStyle(rowOf("schwarz")).backgroundColor === blue,
        plain: getComputedStyle(rowOf("rot")).backgroundColor !== blue,
        selected: [rowOf("schwarz").getAttribute("aria-selected"), rowOf("rot").getAttribute("aria-selected")],
      };
    });
    expect(look).toEqual({ blue: true, plain: true, selected: ["true", "false"] });
  });
});

test("a checklist: a press adds or removes a row, the arrows only move the focus", async () => {
  await withPage(async (page) => {
    await row(page, "Material", "brett").click();
    await row(page, "Material", "schrauben").click();
    expect((await chosen(page)).ticks).toEqual(["brett", "schrauben"]);
    await row(page, "Material", "brett").click();
    expect((await chosen(page)).ticks).toEqual(["schrauben"]);
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toEqual({ list: "Material", value: "leim" });
    expect((await chosen(page)).ticks).toEqual(["schrauben"]);
    await page.keyboard.press(" ");
    expect([...(await chosen(page)).ticks].sort()).toEqual(["leim", "schrauben"]);
  });
});

test("when the focused row goes, the focus goes to the next row (keepRowFocus), which is then the only stop", async () => {
  await withPage(async (page) => {
    await row(page, "Farben", "blau").focus();
    await page.evaluate(() => window.__listKeys.removeColour("blau"));
    await settled(page);
    expect(await focused(page)).toEqual({ list: "Farben", value: "gelb" });
    expect((await rowsOf(page, "Farben")).filter((each) => each.tabindex === "0").map((each) => each.value)).toEqual(["gelb"]);
    await page.keyboard.press("ArrowUp");
    expect(await focused(page)).toEqual({ list: "Farben", value: "gruen" });
  });
});

test("when the tab stop's row goes, another row of the list takes the stop", async () => {
  await withPage(async (page) => {
    await row(page, "Kategorien", "holz").focus();
    await page.evaluate(() => window.__listKeys.removeColour("blau"));
    await settled(page);
    const stops = (await rowsOf(page, "Farben")).filter((each) => each.tabindex === "0").map((each) => each.value);
    expect(stops).toHaveLength(1);
    await page.keyboard.press("Tab");
    expect((await focused(page)).list).toBe("Farben");
  });
});

test("the focus ring of a row stands inside it, so nothing moves", async () => {
  await withPage(async (page) => {
    const boxes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".k2-list > .k2-row")].map((each) => {
          const box = each.getBoundingClientRect();
          return [box.top, box.height, box.width];
        }),
      );
    const before = await boxes();
    await row(page, "Kategorien", "holz").focus();
    await page.keyboard.press("ArrowDown");
    await settled(page);
    const ring = await row(page, "Kategorien", "laubholz").evaluate((element) => ({
      shadow: getComputedStyle(element).boxShadow,
      outline: getComputedStyle(element).outlineStyle,
    }));
    expect(ring.shadow).toContain("inset");
    expect(ring.outline).toBe("none");
    expect(await boxes()).toEqual(before);
  });
});

test("a plain list stays a list: its rows are list items and its links stay stops of the Tab key", async () => {
  await withPage(async (page) => {
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll('.k2-list[aria-label="Seiten"] > .k2-row')].map((each) => [
          each.getAttribute("role"),
          each.getAttribute("tabindex"),
          each.querySelector("a")?.getAttribute("tabindex") ?? null,
        ]),
      ),
    ).toEqual([
      ["listitem", null, null],
      ["listitem", null, null],
    ]);
  });
});
