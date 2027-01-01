import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-deeds.client";
import { describeV2Page, measureV2Layout } from "./testing";

// The deeds of a table's rows (`Table menu`, test/v2-table-deeds.client.tsx), as Files' rows have them: a "…" at the
// row's end always shows and fills its cell in a column of its own, a right-click, a long press and Shift+F10 open
// the same menu, the row keeps the pointer's tint while it is open, and an entry's key (F2, Delete) runs it on the
// row's focus once at a time, while the page's own key (U), the table's moves, a field, a control and a dialog in a
// cell keep theirs. All rows share one menu. `TABLE_DEEDS_SHOTS=<dir>` keeps pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const shots = process.env.TABLE_DEEDS_SHOTS;
const dist = resolve(import.meta.dir, "../../dist");
const fonts = shots
  ? readFileSync(join(dist, "onest.css"), "utf8").replaceAll("./fonts/", "http://deeds.test/fonts/") +
    readFileSync(join(dist, "tabler.css"), "utf8").replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "http://deeds.test/$1")
  : "";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-deeds.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, { width = 1440, search = "", touch = false } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: touch, hasTouch: touch });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://deeds.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
      return route.fulfill({ body: readFileSync(join(dist, `.${path}`)) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}${fonts}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  try {
    await page.goto(`http://deeds.test/${search}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await settled(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

const deeds = (page: Page) => page.evaluate(() => window.__deeds ?? []);
const row = (page: Page, name: string) => page.locator("table tbody tr").filter({ hasText: name });
const phoneRow = (page: Page, name: string) => page.locator(".k2-table-phone .k2-row").filter({ hasText: name });
const dots = (page: Page, name: string) => row(page, name).locator("td[data-row-menu] > .k2-btn");
const opacity = (page: Page, name: string) => dots(page, name).evaluate((button) => getComputedStyle(button).opacity);
/** The left edge and width of every cell of every row: what must not move when a "…" shows. */
const cells = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("table tr > :is(td, th)")].map((cell) => {
      const box = cell.getBoundingClientRect();
      return [Math.round(box.left), Math.round(box.width)];
    }),
  );
const menu = (page: Page) => page.getByRole("menu").filter({ visible: true });
const entries = async (page: Page) =>
  (await menu(page).getByRole("menuitem").allInnerTexts()).map((entry) => entry.replace(/\s+/g, " ").trim());
/** The tint of a row's cells (a table) or of the row (the phone). */
const tint = (target: ReturnType<typeof row>) =>
  target.evaluate((element) => getComputedStyle(element.matches("tr") ? element.children[0]! : element).backgroundColor);
const clear = "rgba(0, 0, 0, 0)";
/** Nothing opens for a while: a menu that would open has done so by then. */
const noMenu = async (page: Page) => {
  await page.waitForTimeout(400);
  expect(await menu(page).count()).toBe(0);
};

test("1440: a row's '…' always shows and fills its own cell, its menu keeps the row tinted, and an entry runs instead of the row's link", async () => {
  await withPage(async (page) => {
    const before = await cells(page);
    expect(await opacity(page, "Angebot")).toBe("1");
    // one menu and one context area for all rows: no menu stands on a row
    expect(await page.evaluate(() => document.querySelectorAll('tbody [id^="k2-context-"], tbody [aria-haspopup]').length)).toBe(0);
    expect(await page.evaluate(() => document.querySelectorAll('[id^="k2-context-"]').length)).toBeLessThanOrEqual(2);
    await hoverInPlace(row(page, "Angebot"));
    await settled(page);
    expect(await cells(page)).toEqual(before);
    // the "…" is the pointer's only: no Tab stop and hidden from assistive technology, its row names Shift+F10
    expect(await dots(page, "Angebot").getAttribute("tabindex")).toBe("-1");
    expect(await dots(page, "Angebot").getAttribute("aria-hidden")).toBe("true");
    const link = row(page, "Angebot").locator(".k2-row-open");
    expect(await link.getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
    expect(await link.getAttribute("aria-description")).toBe("Aktionen: lange drücken oder Umschalt+F10");
    await settled(page);
    // the button fills its cell: from the line before it to the row's end, and as high as the row above its line
    const [button, line] = await Promise.all([dots(page, "Angebot").boundingBox(), row(page, "Angebot").boundingBox()]);
    if (!button || !line) throw new Error("no row");
    expect([button.width, line.x + line.width - (button.x + button.width)]).toEqual([43, 0]);
    expect([button.y, button.height]).toEqual([line.y, line.height - 1]);
    // the row under the pointer is tinted, its neighbour is not
    expect(await tint(row(page, "Angebot"))).not.toBe(clear);
    expect(await tint(row(page, "Aufmaß"))).toBe(clear);
    await dots(page, "Angebot").click();
    await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
    // lines stand between the groups, not between entries
    expect(await entries(page)).toEqual(["Öffnen", "Herunterladen", "Umbenennen F2", "Duplizieren", "In den Papierkorb Entf"]);
    expect(await menu(page).getByRole("separator").count()).toBe(2);
    // the menu stands below the "…", lined up with its end
    const box = await menu(page).boundingBox();
    if (!box) throw new Error("no menu");
    expect(Math.abs(box.x + box.width - (button.x + button.width))).toBeLessThanOrEqual(2);
    expect(box.y).toBeGreaterThanOrEqual(button.y + button.height - 1);
    // the row whose menu is open keeps the pointer's tint, also once the pointer left it, and its "…" stays
    await page.mouse.move(700, 700);
    await settled(page);
    expect(await row(page, "Angebot").getAttribute("data-menu-open")).toBe("");
    expect(await tint(row(page, "Angebot"))).not.toBe(clear);
    expect(await tint(row(page, "Aufmaß"))).toBe(clear);
    expect(await opacity(page, "Angebot")).toBe("1");
    await shoot(page, "table-deeds-1440");
    await menu(page).getByRole("menuitem", { name: "Umbenennen" }).click();
    await menu(page).waitFor({ state: "hidden" });
    expect([await deeds(page), await page.evaluate(() => location.hash)]).toEqual([["rename:angebot"], ""]);
    expect(await row(page, "Angebot").getAttribute("data-menu-open")).toBe(null);
    await settled(page);
    expect(await tint(row(page, "Angebot"))).toBe(clear);
    // the focus a closing menu gives back goes to the row's link
    await page.waitForFunction(() => document.activeElement?.classList.contains("k2-row-open"));
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Angebot 2026-118.pdf");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    const outline = await describeV2Page(page, "#root");
    expect(outline.includes("Problems (") ? outline : "").toBe("");
  });
});

const menuColumns = (page: Page) => page.locator("thead [data-row-menu], colgroup col[data-row-menu]").count();

/** Where the column heads stand; the "…" column's cell in the head counts too. */
const heads = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll("thead tr > *")].map((head) => Math.round(head.getBoundingClientRect().left)));

test("the columns keep their place while rows with a '…' come and go, and without a menu there is no such column", async () => {
  const walk = async (page: Page, more: boolean) => {
    const before = await heads(page);
    const step = async (act: () => Promise<unknown>, dotsNow: number) => {
      await act();
      await page.waitForFunction((count) => document.querySelectorAll("td[data-row-menu] > .k2-btn").length === count, dotsNow);
      await settled(page);
      expect(await heads(page)).toEqual(before);
    };
    const chevron = row(page, "Fotos").locator(".k2-tree-chev");
    const deed = (id: string, has: boolean) => () => page.evaluate(([id, has]) => window.__files?.deeds(id, has), [id, has] as const);
    // a folder unfolds and folds: neither it nor its file has deeds
    await step(async () => {
      await chevron.click();
      await row(page, "Ansicht Front").waitFor();
    }, 0);
    await step(() => chevron.click(), 0);
    // the next page brings the first row with deeds
    await step(
      async () => {
        await page.evaluate(() => window.__files?.page());
        await row(page, "Lieferschein").waitFor();
      },
      more ? 1 : 0,
    );
    // a shown row gets its only entry and loses it, and so does the last one
    await step(deed("angebot", true), more ? 2 : 0);
    await step(deed("angebot", false), more ? 1 : 0);
    await step(deed("lieferschein", false), 0);
  };
  const search = "?tree&paged&bare=fotos,front,angebot,aufmass";
  await withPage(
    async (page) => {
      expect(await menuColumns(page)).toBe(2);
      await walk(page, true);
      expect(await menuColumns(page)).toBe(2);
    },
    { search },
  );
  await withPage(
    async (page) => {
      await walk(page, false);
      expect(await menuColumns(page)).toBe(0);
      expect(await page.locator("tbody [data-row-menu]").count()).toBe(0);
    },
    { search: `${search}&nomenu` },
  );
});

test("in a table with marks the '…' stands in the middle of its row", async () => {
  await withPage(
    async (page) => {
      const [button, line] = await Promise.all([dots(page, "Angebot").boundingBox(), row(page, "Angebot").boundingBox()]);
      if (!button || !line) throw new Error("no row");
      expect(Math.abs(button.y + button.height / 2 - (line.y + line.height / 2))).toBeLessThanOrEqual(1);
    },
    { search: "?marks" },
  );
});

test("a right-click on a row opens the same menu at the pointer, and another row takes it over", async () => {
  await withPage(async (page) => {
    await row(page, "Angebot").click({ button: "right", position: { x: 300, y: 10 } });
    await menu(page).getByRole("menuitem", { name: "Öffnen" }).waitFor();
    expect(await row(page, "Angebot").getAttribute("data-menu-open")).toBe("");
    await row(page, "Aufmaß").click({ button: "right", position: { x: 700, y: 10 } });
    await page.waitForFunction(() => document.querySelector("tbody tr[data-menu-open]")?.textContent?.includes("Aufmaß"));
    expect(await page.locator("tbody tr[data-menu-open]").count()).toBe(1);
    await menu(page).getByRole("menuitem", { name: "In den Papierkorb" }).click();
    // a deed that runs keeps the menu open until it is done, as everywhere
    await page.evaluate(() => window.__files?.finish());
    await menu(page).waitFor({ state: "hidden" });
    expect([await deeds(page), await page.evaluate(() => location.hash)]).toEqual([["trash:aufmass"], ""]);
  });
});

test("the keys: Shift+F10 opens the menu, F2 and Delete run once at a time on the row's focus, a failure says so, U stays the page's", async () => {
  await withPage(async (page) => {
    const link = row(page, "Angebot").locator(".k2-row-open");
    await link.focus();
    await settled(page);
    await page.keyboard.press("Shift+F10");
    await menu(page).getByRole("menuitem", { name: "Öffnen" }).waitFor();
    expect(await page.locator(".k2-menu").count()).toBe(1);
    await page.keyboard.press("Escape");
    await menu(page).waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("k2-row-open"));
    await page.keyboard.press("F2");
    // a held key and a second press while the deed runs start it no second time; the row says it is busy
    await page.keyboard.down("Delete");
    await page.keyboard.down("Delete");
    await page.keyboard.up("Delete");
    await page.keyboard.press("Delete");
    expect(await row(page, "Angebot").getAttribute("data-pending")).toBe("");
    await page.keyboard.press("u");
    // with Shift, Ctrl or a letter the row's keys stay out of it
    await page.keyboard.press("Shift+Delete");
    expect(await deeds(page)).toEqual(["rename:angebot", "trash:angebot", "page:u"]);
    // once the deed is done, the key starts it again
    await page.evaluate(() => window.__files?.finish());
    await page.waitForFunction(() => !document.querySelector("tbody tr[data-pending]"));
    await page.keyboard.press("Delete");
    expect(await deeds(page)).toEqual(["rename:angebot", "trash:angebot", "page:u", "trash:angebot"]);
    await page.evaluate(() => window.__files?.finish());
    // a deed that fails says so
    await row(page, "Aufmaß").locator(".k2-row-open").focus();
    await page.keyboard.press("F2");
    await page.getByText("„Umbenennen“ hat nicht geklappt.").waitFor();
    // a field keeps its keys
    await page.getByRole("textbox", { name: "Notiz" }).focus();
    await page.keyboard.press("F2");
    await page.keyboard.press("Delete");
    expect(await deeds(page)).toEqual(["rename:angebot", "trash:angebot", "page:u", "trash:angebot"]);
    expect(await page.evaluate(() => location.hash)).toBe("");
  });
});

test("in levels the row takes the focus: it names Shift+F10, its keys run there, and the arrows still move", async () => {
  await withPage(
    async (page) => {
      const first = row(page, "Fotos");
      expect(await first.getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
      await first.focus();
      await page.keyboard.press("ArrowDown");
      await row(page, "Angebot").and(page.locator(":focus")).waitFor();
      await page.keyboard.press("F2");
      await page.keyboard.press("ArrowDown");
      await row(page, "Aufmaß").and(page.locator(":focus")).waitFor();
      await page.keyboard.press("Delete");
      await page.keyboard.press("Shift+F10");
      await menu(page).getByRole("menuitem", { name: "Duplizieren" }).click();
      await menu(page).waitFor({ state: "hidden" });
      expect(await deeds(page)).toEqual(["rename:angebot", "trash:aufmass", "duplicate:aufmass"]);
      await row(page, "Aufmaß").and(page.locator(":focus")).waitFor();
    },
    { search: "?tree" },
  );
});

test("rows that open nothing take the focus themselves: Tab reaches them, they name Shift+F10, and their keys run", async () => {
  await withPage(
    async (page) => {
      await page.getByRole("textbox", { name: "Notiz" }).focus();
      await page.keyboard.press("Tab");
      await page.waitForFunction(
        () => document.activeElement?.matches("tbody tr") && document.activeElement.textContent?.includes("Fotos"),
      );
      expect(await row(page, "Fotos").getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
      expect(await row(page, "Fotos").getAttribute("aria-description")).toBe("Aktionen: lange drücken oder Umschalt+F10");
      await page.keyboard.press("F2");
      await page.keyboard.press("Tab");
      await row(page, "Angebot").and(page.locator(":focus")).waitFor();
      await page.keyboard.press("Shift+F10");
      await menu(page).getByRole("menuitem", { name: "Herunterladen" }).click();
      await menu(page).waitFor({ state: "hidden" });
      expect(await deeds(page)).toEqual(["rename:fotos", "download:angebot"]);
      await page.waitForFunction(
        () => document.activeElement?.matches("tbody tr") && document.activeElement.textContent?.includes("Angebot"),
      );
    },
    { search: "?plain" },
  );
});

test("a field in a cell keeps the browser's menu and its keys; a control and a dialog in a cell keep their keys", async () => {
  await withPage(
    async (page) => {
      // what the browser's own menu needs: nobody took the event
      await page.evaluate(() => {
        document.addEventListener("contextmenu", (event) => {
          (window as { __taken?: boolean }).__taken = event.defaultPrevented;
        });
      });
      const field = page.getByRole("textbox", { name: "Neuer Name" });
      await field.click({ button: "right" });
      await noMenu(page);
      expect(await page.evaluate(() => (window as { __taken?: boolean }).__taken)).toBe(false);
      await field.focus();
      await page.keyboard.press("Shift+F10");
      await page.keyboard.press("F2");
      await page.keyboard.press("Delete");
      // the button in the row and the dialog it opens keep their keys
      const button = row(page, "Aufmaß").getByRole("button", { name: "Details" });
      await button.focus();
      await page.keyboard.press("Delete");
      await page.keyboard.press("F2");
      await button.click();
      const inside = page.getByRole("dialog").getByRole("button", { name: "Vorschau" });
      await inside.focus();
      await page.keyboard.press("Delete");
      await page.keyboard.press("F2");
      await page.waitForTimeout(400);
      expect(await deeds(page)).toEqual([]);
      await page.getByRole("dialog").getByRole("button", { name: "Fertig" }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      // the rest of the row still opens the row's menu
      await row(page, "Aufmaß").click({ button: "right", position: { x: 300, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Öffnen" }).waitFor();
      expect(await page.evaluate(() => (window as { __taken?: boolean }).__taken)).toBe(true);
    },
    { search: "?inner" },
  );
});

test("a finger held on a field in a cell opens no row menu", async () => {
  // Playwright drives WebKit touch only as a whole tap; a held finger needs Chromium's touch input
  if (browserName !== "chromium") return;
  await withPage(
    async (page) => {
      const box = await page.getByRole("textbox", { name: "Neuer Name" }).boundingBox();
      if (!box) throw new Error("no field");
      // the clock runs well past core's hold before the finger lifts, whatever the machine's speed
      await page.clock.install();
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 20, y: box.y + box.height / 2 }] });
        await page.clock.runFor(2000);
        expect(await menu(page).count()).toBe(0);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally {
        await cdp.detach();
      }
    },
    { search: "?inner", touch: true },
  );
});

test("390 with a keyboard and a pointer: the phone's rows name Shift+F10, show their '…' on hover and run their keys", async () => {
  await withPage(
    async (page) => {
      const phone = phoneRow(page, "Angebot");
      await phone.waitFor();
      const link = phone.locator(".k2-row-open");
      expect(await link.getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
      expect(await link.getAttribute("aria-description")).toBe("Aktionen: lange drücken oder Umschalt+F10");
      await link.focus();
      await page.keyboard.press("Shift+F10");
      await menu(page).getByRole("menuitem", { name: "Öffnen" }).waitFor();
      expect(await phone.getAttribute("data-menu-open")).toBe("");
      expect(await tint(phone)).not.toBe(clear);
      await page.keyboard.press("Escape");
      await menu(page).waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.closest(".k2-row")?.textContent?.includes("Angebot"));
      await page.keyboard.press("F2");
      await page.keyboard.press("Delete");
      expect(await deeds(page)).toEqual(["rename:angebot", "trash:angebot"]);
      expect(await phone.getAttribute("data-pending")).toBe("");
      // the pointer over a row shows its "…", which opens the menu
      await hoverInPlace(phoneRow(page, "Aufmaß"));
      const more = phoneRow(page, "Aufmaß").locator("[data-row-deeds]");
      await page.waitForFunction(() => getComputedStyle(document.querySelectorAll(".k2-table-phone .k2-row-end")[2]!).opacity === "1");
      await more.click();
      await menu(page).getByRole("menuitem", { name: "Duplizieren" }).click();
      expect(await deeds(page)).toEqual(["rename:angebot", "trash:angebot", "duplicate:aufmass"]);
    },
    { width: 390 },
  );
});

test("390 on a touch screen: no '…' stands on a row, the menu shows no keys, and its row keeps its tint", async () => {
  await withPage(
    async (page) => {
      const phone = phoneRow(page, "Angebot");
      await phone.waitFor();
      expect(await phone.locator(".k2-row-end").evaluate((end) => getComputedStyle(end).display)).toBe("none");
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      const outline = await describeV2Page(page, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      await shoot(page, "table-deeds-390");
      // as a long press opens it (WebKit's Playwright touch knows no held finger)
      const box = await phone.boundingBox();
      if (!box) throw new Error("no row");
      await phone.dispatchEvent("contextmenu", { button: 2, clientX: box.x + 60, clientY: box.y + box.height / 2 });
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      expect(await entries(page)).toEqual(["Öffnen", "Herunterladen", "Umbenennen", "Duplizieren", "In den Papierkorb"]);
      expect(await phone.getAttribute("data-menu-open")).toBe("");
      expect(await tint(phone)).not.toBe(clear);
    },
    { width: 390, touch: true },
  );
});

test("390: a finger held on a row opens its deeds", async () => {
  // Playwright drives WebKit touch only as a whole tap; a held finger needs Chromium's touch input
  if (browserName !== "chromium") return;
  await withPage(
    async (page) => {
      const phone = phoneRow(page, "Angebot");
      const box = await phone.boundingBox();
      if (!box) throw new Error("no row");
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 60, y: box.y + box.height / 2 }] });
        await page.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally {
        await cdp.detach();
      }
      await shoot(page, "table-deeds-390-menu");
      await page.getByRole("menuitem", { name: "Umbenennen" }).tap();
      await menu(page).waitFor({ state: "hidden" });
      expect(await deeds(page)).toEqual(["rename:angebot"]);
    },
    { width: 390, touch: true },
  );
});

test("while a row's menu is open its entries follow the row's data, a new order keeps it on its row, and a removed row closes it", async () => {
  await withPage(async (page) => {
    await row(page, "Angebot").click({ button: "right", position: { x: 300, y: 10 } });
    await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
    // a new name and an entry that turned disabled reach the open menu
    await page.evaluate(() => {
      window.__files?.rename("angebot", "Angebot final.pdf");
      window.__files?.lock("angebot");
    });
    await page.waitForFunction(() =>
      document.querySelector('[role=menu] [role=menuitem][aria-disabled="true"]')?.textContent?.includes("Umbenennen"),
    );
    // a new order keeps the menu on its row
    await page.evaluate(() => window.__files?.rotate());
    await settled(page);
    expect(await page.locator("tbody tr[data-menu-open]").textContent()).toContain("Angebot final.pdf");
    await menu(page).getByRole("menuitem", { name: "Öffnen" }).click();
    await menu(page).waitFor({ state: "hidden" });
    expect(await deeds(page)).toEqual(["open:Angebot final.pdf"]);
    // the row goes while its menu is open: the menu goes with it
    await row(page, "Aufmaß").click({ button: "right", position: { x: 300, y: 10 } });
    await menu(page).getByRole("menuitem", { name: "Duplizieren" }).waitFor();
    await page.evaluate(() => window.__files?.remove("aufmass"));
    await menu(page).waitFor({ state: "hidden" });
    expect(await page.locator("tbody tr[data-menu-open]").count()).toBe(0);
  });
});

test("a deed a key started runs once per row, also when the table turns into the phone's list meanwhile", async () => {
  await withPage(async (page) => {
    await row(page, "Angebot").locator(".k2-row-open").focus();
    await page.keyboard.press("Delete");
    await page.setViewportSize({ width: 390, height: 800 });
    const phone = phoneRow(page, "Angebot");
    await phone.waitFor();
    await settled(page);
    expect(await phone.getAttribute("data-pending")).toBe("");
    await phone.locator(".k2-row-open").focus();
    await page.keyboard.press("Delete");
    expect(await deeds(page)).toEqual(["trash:angebot"]);
    await page.evaluate(() => window.__files?.finish());
    await page.waitForFunction(() => !document.querySelector(".k2-table-phone .k2-row[data-pending]"));
    await page.keyboard.press("Delete");
    expect(await deeds(page)).toEqual(["trash:angebot", "trash:angebot"]);
    await page.evaluate(() => window.__files?.finish());
  });
});

test("in a virtual table the menu keeps its row while the list scrolls far away, and gives the focus back to it", async () => {
  await withPage(
    async (page) => {
      await row(page, "Datei 003.pdf").click({ button: "right", position: { x: 300, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      await page.evaluate(() => {
        let at = document.querySelector("tbody tr")?.parentElement ?? null;
        while (at && !(at.scrollHeight > at.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(at).overflowY))) at = at.parentElement;
        if (!at) throw new Error("no scroller");
        at.scrollTop = at.scrollHeight;
      });
      await page.waitForFunction(() => [...document.querySelectorAll("tbody tr")].some((row) => row.textContent?.includes("Datei 300")));
      // the menu's row stays, still marked as the menu's
      expect(await row(page, "Datei 003.pdf").getAttribute("data-menu-open")).toBe("");
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).click();
      await menu(page).waitFor({ state: "hidden" });
      expect(await deeds(page)).toEqual(["rename:file-003"]);
      await page.waitForFunction(() => document.activeElement?.closest("tr")?.textContent?.includes("Datei 003"));
    },
    { search: "?virtual" },
  );
});

test("in a virtual table the arrows move between rows that open nothing, onto the row and never onto its '…'", async () => {
  await withPage(
    async (page) => {
      await page.getByRole("textbox", { name: "Notiz" }).focus();
      await page.keyboard.press("Tab");
      await page.waitForFunction(
        () => document.activeElement?.matches("tbody tr") && document.activeElement.textContent?.includes("Datei 001"),
      );
      await page.keyboard.press("ArrowDown");
      await page.waitForFunction(
        () => document.activeElement?.matches("tbody tr") && document.activeElement.textContent?.includes("Datei 002"),
      );
      await page.keyboard.press("F2");
      expect(await deeds(page)).toEqual(["rename:file-002"]);
    },
    { search: "?virtual&plain" },
  );
});

test("a table inside a row keeps its own presses and keys: one menu opens, its own", async () => {
  await withPage(
    async (page) => {
      const inside = page.locator("table table tbody tr").filter({ hasText: "Innen.txt" });
      await inside.click({ button: "right" });
      await menu(page).getByRole("menuitem", { name: "Innen öffnen" }).waitFor();
      expect(await menu(page).count()).toBe(1);
      expect(await page.locator("tr[data-menu-open]").count()).toBe(1);
      await menu(page).getByRole("menuitem", { name: "Innen öffnen" }).click();
      await menu(page).waitFor({ state: "hidden" });
      expect(await deeds(page)).toEqual(["inner:innen"]);
      // the row around it keeps its own menu elsewhere
      await row(page, "Fotos").click({ button: "right", position: { x: 100, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Duplizieren" }).click();
      await menu(page).waitFor({ state: "hidden" });
      expect(await deeds(page)).toEqual(["inner:innen", "duplicate:fotos"]);
    },
    { search: "?nested" },
  );
});

test("a finger held on a table inside a row opens its menu alone", async () => {
  // Playwright drives WebKit touch only as a whole tap; a held finger needs Chromium's touch input
  if (browserName !== "chromium") return;
  await withPage(
    async (page) => {
      const box = await page.locator("table table tbody tr").filter({ hasText: "Innen.txt" }).boundingBox();
      if (!box) throw new Error("no row");
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 20, y: box.y + box.height / 2 }] });
        await page.getByRole("menuitem", { name: "Innen öffnen" }).waitFor();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally {
        await cdp.detach();
      }
      await settled(page);
      expect(await menu(page).count()).toBe(1);
      expect(await page.getByRole("menuitem", { name: "Duplizieren" }).count()).toBe(0);
    },
    { search: "?nested", touch: true },
  );
});

test("a row's menu takes the theme and the app colour of the table's scope, from a right-click and from its '…', in one layer, and follows the scope while it is open", async () => {
  const look = (page: Page) =>
    menu(page).evaluate((element) => {
      const scope = element.closest(".k2-ui");
      return {
        theme: scope?.getAttribute("data-theme"),
        app: scope && getComputedStyle(scope).getPropertyValue("--k2-app").trim(),
      };
    });
  const dark = { theme: "dark", app: "#0f766e" };
  for (const width of [1440, 390]) {
    await withPage(
      async (page) => {
        if (width === 1440) {
          await row(page, "Angebot").click({ button: "right", position: { x: 300, y: 10 } });
          await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
          expect(await look(page)).toEqual(dark);
          // the layer stays one element: another row's menu does not rebuild it
          await menu(page).evaluate((element) => element.closest<HTMLElement>(".k2-ui")?.setAttribute("data-first", ""));
          await page.keyboard.press("Escape");
          await menu(page).waitFor({ state: "hidden" });
          await row(page, "Aufmaß").hover();
          await dots(page, "Aufmaß").click();
        } else {
          await phoneRow(page, "Angebot").hover();
          await phoneRow(page, "Angebot").locator("[data-row-deeds]").click();
        }
        await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
        expect(await look(page)).toEqual(dark);
        await shoot(page, "table-deeds-dark-scope-" + width);
        if (width === 1440) {
          expect(await menu(page).evaluate((element) => element.closest(".k2-ui")?.hasAttribute("data-first"))).toBe(true);
          // the scope turns light and takes another colour while the menu stays open: the menu follows
          await page.evaluate(() => {
            const scope = document.querySelector<HTMLElement>("[data-scope]");
            scope?.setAttribute("data-theme", "light");
            scope?.style.setProperty("--k2-app", "#b45309");
          });
          await page.waitForFunction(() => {
            const layer = document.querySelector('[role="menu"]')?.closest<HTMLElement>(".k2-ui");
            return layer?.getAttribute("data-theme") === "light" && layer.style.getPropertyValue("--k2-app") === "#b45309";
          });
          await menu(page).waitFor({ state: "visible" });
          await page.evaluate(() => document.querySelector<HTMLElement>("[data-scope]")?.setAttribute("data-theme", "dark"));
          await page.waitForFunction(
            () => document.querySelector('[role="menu"]')?.closest(".k2-ui")?.getAttribute("data-theme") === "dark",
          );
        }
      },
      { width, search: "?scope" },
    );
  }
});

test("an open row menu follows the theme the page gives its scope, as the system's theme switches it, and lets go when it closes", async () => {
  await withPage(
    async (page) => {
      const theme = (name: string) =>
        page.waitForFunction(
          (name) => document.querySelector('[role="menu"]:not([hidden])')?.closest(".k2-ui")?.getAttribute("data-theme") === name,
          name,
        );
      // the scope names no theme of its own: it has the page's, light
      await page.evaluate(() => document.querySelector("[data-scope]")?.removeAttribute("data-theme"));
      await row(page, "Angebot").click({ button: "right", position: { x: 300, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      await theme("light");
      // an attribute that gives no theme or colour, on the scope or the page, reads nothing again
      await page.evaluate(() => {
        const read = window.getComputedStyle;
        const counted = window as unknown as { __reads: number };
        counted.__reads = 0;
        window.getComputedStyle = (element, pseudo) => {
          if (element instanceof Element && element.hasAttribute("data-scope")) counted.__reads++;
          return read.call(window, element, pseudo);
        };
        document.documentElement.setAttribute("aria-busy", "true");
        document.querySelector("[data-scope]")?.setAttribute("aria-label", "Dateien");
      });
      await settled(page);
      expect(await page.evaluate(() => (window as unknown as { __reads: number }).__reads)).toBe(0);
      // the page turns dark while the menu is open, and light again: the menu follows
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await theme("dark");
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      await theme("light");
      expect(await page.evaluate(() => (window as unknown as { __reads: number }).__reads)).toBeGreaterThan(0);
      // closed, the layer watches nothing: the scope and the page around it share one watcher
      await page.keyboard.press("Escape");
      await menu(page).waitFor({ state: "hidden" });
      await page.waitForFunction(() => window.__scopeWatchers?.() === 0);
    },
    { search: "?scope" },
  );
});

test("a layer watches its scope only while a popup in it is open: closed, after its row went, unmounted, and beside another layer", async () => {
  await withPage(
    async (page) => {
      const watchers = () => page.evaluate(() => window.__scopeWatchers?.() ?? -1);
      const none = () => page.waitForFunction(() => window.__scopeWatchers?.() === 0);
      const scope = (theme: string, app: string) =>
        page.evaluate(
          ([theme, app]) => {
            const element = document.querySelector<HTMLElement>("[data-scope]");
            element?.setAttribute("data-theme", theme);
            element?.style.setProperty("--k2-app", app);
          },
          [theme, app] as const,
        );
      /** The look of a layer: the open menu's, or the one marked `mark`. */
      const look = (mark?: string) =>
        page.evaluate((mark) => {
          const layer = mark
            ? document.querySelector<HTMLElement>("[" + mark + "]")
            : document.querySelector('[role="menu"]:not([hidden])')?.closest<HTMLElement>(".k2-ui");
          return { theme: layer?.getAttribute("data-theme"), app: layer?.style.getPropertyValue("--k2-app") };
        }, mark);
      const mark = (name: string) => menu(page).evaluate((element, name) => element.closest(".k2-ui")?.setAttribute(name, ""), name);
      const close = async () => {
        await page.keyboard.press("Escape");
        await menu(page).waitFor({ state: "hidden" });
        await none();
      };
      const dark = { theme: "dark", app: "#0f766e" };
      const light = { theme: "light", app: "#b45309" };

      // nothing open: nobody watches the scope
      expect(await watchers()).toBe(0);
      await row(page, "Angebot").click({ button: "right", position: { x: 300, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      expect(await watchers()).toBe(1);
      expect(await look()).toEqual(dark);
      await mark("data-outer");
      await close();

      // closed: a new look of the scope is not copied, the layer keeps the last one
      await scope("light", "#b45309");
      await settled(page);
      expect(await look("data-outer")).toEqual(dark);

      // open again: the layer takes the scope's look at once
      await row(page, "Aufmaß").click({ button: "right", position: { x: 300, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      expect(await look()).toEqual(light);
      expect(await look("data-outer")).toEqual(light);
      expect(await watchers()).toBe(1);
      await close();

      // a second layer at the same scope (the table inside a row): one watcher at a time, its own look
      await page.locator("table table tbody tr").filter({ hasText: "Innen.txt" }).click({ button: "right" });
      await menu(page).getByRole("menuitem", { name: "Innen öffnen" }).waitFor();
      expect(await look()).toEqual(light);
      await mark("data-inner");
      expect(await page.locator("[data-outer][data-inner]").count()).toBe(0);
      expect(await watchers()).toBe(1);
      await close();

      // the menu's row went: the closed layer watches nothing and keeps its look; the next row's menu takes the new one
      await row(page, "Aufmaß").click({ button: "right", position: { x: 300, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      await page.evaluate(() => window.__files?.remove("aufmass"));
      await menu(page).waitFor({ state: "hidden" });
      await none();
      await scope("dark", "#0f766e");
      await settled(page);
      expect(await look("data-outer")).toEqual(light);
      await row(page, "Angebot").click({ button: "right", position: { x: 300, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      expect(await look()).toEqual(dark);
      await close();

      // unmounted while its menu is open: the layers go, nobody watches, and a new look of the scope touches nothing
      await row(page, "Angebot").click({ button: "right", position: { x: 300, y: 10 } });
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      expect(await watchers()).toBe(1);
      await page.evaluate(() => window.__files?.unmount());
      await settled(page);
      expect(await page.locator("[data-outer], [data-inner]").count()).toBe(0);
      expect(await watchers()).toBe(0);
      await scope("light", "#b45309");
      await settled(page);
    },
    { search: "?scope&nested" },
  );
});
