import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-filter.demo";
import { heights, textEdge } from "./tokens";

// FilterBar, Lookup and ListOrder of v2 in a real engine with v2.css, on the Artikel list of the approved concept
// (ui-v2-filter-konzept v4): statements that wrap between whole statements and are never cut, focus rings that no
// container clips, no shift when an editor opens or a lookup loads, the lookup's wait, abort, failure and retry, the
// keys, the address as the one state (reload, back), the phone's line and sheet, and saving a view into a store.
// The page has a real address (a routed origin), because the bar writes the history.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 var(--beside, 0px) 0 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const origin = "http://filter.test";

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-filter"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const articles = "status=consigned,photographed&category=furniture,clocks&price=500..";

const withPage = async (
  search: string,
  run: (page: Page) => Promise<void>,
  {
    width = 1440,
    host = width,
    touch = false,
    timezoneId,
    before,
  }: {
    width?: number;
    /** The room of the workspace, by default the whole window; a column beside it (the panel) takes the rest. */
    host?: number;
    touch?: boolean;
    timezoneId?: string;
    before?: (page: Page) => Promise<unknown>;
  } = {},
) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch, timezoneId });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  await page.route(`${origin}/**`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" style="--beside: ${width - host}px"><div id="root"></div></body></html>`,
    }),
  );
  try {
    await page.goto(`${origin}/artikel${search ? `?${search}` : ""}`);
    await before?.(page);
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const statements = (page: Page) => page.locator(".k2-fbar-flow .k2-stmt-b").allTextContents();
const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`no box for ${selector}`);
  return found;
};
/** Waits until the element keeps its place for two frames, such as a sheet once it has slid up. */
const steady = async (page: Page, selector: string) => {
  // each wait measures afresh: a top kept from an earlier wait would match the one frame in which a sheet whose content
  // just changed still stands at its old place
  await page.evaluate((s) => document.querySelector(s)?.removeAttribute("data-test-top"), selector);
  await page.waitForFunction(
    (s) => {
      const element = document.querySelector(s);
      if (!element) return false;
      // in a loaded WebKit the sheet can wait below the window for a moment before it slides: standing still is not
      // enough, it must stand inside the window
      const box = element.getBoundingClientRect();
      const last = Number(element.getAttribute("data-test-top") ?? "NaN");
      element.setAttribute("data-test-top", String(box.top));
      return box.top === last && box.bottom <= innerHeight + 1;
    },
    selector,
    { polling: 100, timeout: 5000 },
  );
};
const calls = (page: Page) =>
  page.evaluate(() => (window.__lookup?.calls ?? []).map((call) => ({ query: call.query, aborted: call.aborted() })));

test("the statements read as sentences, joined by “und”, from the address alone", async () => {
  await withPage(`${articles}&consignor=c-1005`, async (page) => {
    expect(await statements(page)).toEqual([
      "Status ist Eingeliefert oder Fotografiert",
      "Kategorie ist Möbel oder Uhren",
      "Preis ab 500 €",
      "Einlieferer ist Nachlass Kessler",
    ]);
    expect(await page.locator(".k2-fbar-and").allTextContents()).toEqual(["und", "und", "und"]);
    expect(await page.getByRole("group", { name: "Filter" }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Filter Status ist Eingeliefert oder Fotografiert bearbeiten" }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Filter Status entfernen" }).count()).toBe(1);
  });
});

// In a desktop window from 1024 px; a workspace of 768 px stands in one of 1024 px beside a column (the panel).
test("from 768 px of room the bar wraps between whole statements; “+ Filter” and “Zurücksetzen” follow the last one", async () => {
  const many = `${articles}&location=hall-b,workshop&received=last-30d&consignor=c-1001,c-1002,c-1004,c-1006`;
  for (const width of [1440, 1024, 768]) {
    await withPage(
      many,
      async (page) => {
        const bar = await box(page, ".k2-fbar");
        const items = await page.locator(".k2-fbar-flow > *").evaluateAll((nodes) =>
          nodes.map((node) => {
            const rect = node.getBoundingClientRect();
            const words = node.querySelector(".k2-stmt-b");
            return { left: rect.left, right: rect.right, top: rect.top, cut: words ? words.scrollWidth > words.clientWidth + 1 : false };
          }),
        );
        // nothing leaves the bar, no statement is cut
        for (const item of items) {
          expect(item.left).toBeGreaterThanOrEqual(bar.x);
          expect(item.right).toBeLessThanOrEqual(bar.x + bar.width + 0.5);
          expect(item.cut).toBe(false);
        }
        const rows = new Set(items.map((item) => Math.round(item.top)));
        if (width < 1440) expect(rows.size).toBeGreaterThan(1);
        // "+ Filter" and "Zurücksetzen" stand after the last statement
        const add = await box(page, ".k2-fbar-add");
        const last = await page.locator(".k2-fbar-item").last().boundingBox();
        if (!last) throw new Error("no last statement");
        expect(add.y > last.y + 1 || add.x > last.x).toBe(true);
        // each further line is 34 px: 28 for the control, 6 between
        const lines = rows.size;
        // The table's columns need 820 px: from 1024 px it stands as a table, at 768 px (a pane of 766 px) as its rows
        // (#6117), which have no column head
        const rowsForm = await page.locator(".k2-table-phone").isVisible();
        expect(rowsForm).toBe(width === 768);
        // set beside its StatusRow above a table, the statements leave their line to the table head; above the rows,
        // which have none, they keep the block's closing line, as in a narrow pane; the status row above them keeps
        // its own (`data-pair="set"`)
        // in a row of its own the bar has as much room above its first control as at its start (the edge), 6 px below
        expect(Math.round(bar.height)).toBe(textEdge.wide + heights.controlSmall + 6 + (lines - 1) * 34 + (rowsForm ? 1 : 0));
        expect(await page.locator(".k2-fbar").evaluate((node) => getComputedStyle(node).borderBottomWidth)).toBe(rowsForm ? "1px" : "0px");
        expect(
          await page
            .locator('[data-slot="status"][data-pair="set"] > [data-status-row]')
            .evaluate((node) => getComputedStyle(node).borderBottomWidth),
        ).toBe("1px");
        // "Ansicht ▾" stays at the end of the first line
        const view = await box(page, ".k2-fbar-end");
        expect(Math.round(view.y)).toBe(Math.round(bar.y + textEdge.wide));
      },
      { width: Math.max(textEdge.phoneBelow, width), host: width },
    );
  }
}, 20_000);

test("a focus ring is never cut: no container of a statement clips it, on the desktop and on the phone", async () => {
  for (const width of [1440, 390]) {
    await withPage(
      articles,
      async (page) => {
        // the way into the filters that shows: a statement, or on a tight phone line their count
        const clipped = await page
          .locator(".k2-stmt, .k2-fbar > .k2-btn")
          .filter({ visible: true })
          .first()
          .evaluate((statement) => {
            const ring = 3;
            const own = statement.getBoundingClientRect();
            const found: string[] = [];
            for (let node = statement.parentElement; node && node !== document.body; node = node.parentElement) {
              const style = getComputedStyle(node);
              if (style.overflowX === "visible" && style.overflowY === "visible") continue;
              const rect = node.getBoundingClientRect();
              if (own.top - ring < rect.top || own.bottom + ring > rect.bottom) found.push(`${node.className} (${style.overflowY})`);
            }
            return found;
          });
        expect(clipped).toEqual([]);
      },
      { width, touch: width < 1024 },
    );
  }
});

test("nothing moves when a statement is hovered, focused or opened, or when the lookup loads", async () => {
  await withPage(articles, async (page) => {
    const before = await box(page, ".k2-fbar-item:first-child .k2-stmt");
    const status = await box(page, "[data-status-row]");
    await hoverInPlace(page.locator(".k2-fbar-item:first-child .k2-stmt"));
    await settled(page);
    expect(await box(page, ".k2-fbar-item:first-child .k2-stmt")).toEqual(before);
    await page.keyboard.press("Tab");
    await page.locator(".k2-fbar-item:first-child .k2-stmt-b").focus();
    await settled(page);
    expect(await box(page, ".k2-fbar-item:first-child .k2-stmt")).toEqual(before);
    await page.keyboard.press("Enter");
    await page.locator(".k2-fpop").waitFor();
    expect(await box(page, ".k2-fbar-item:first-child .k2-stmt")).toEqual(before);
    expect(await box(page, "[data-status-row]")).toEqual(status);
  });
  await withPage("consignor=c-1005", async (page) => {
    await page.locator(".k2-stmt-b").first().click();
    await page.locator(".k2-lookup").waitFor();
    const state = await box(page, ".k2-lookup-state");
    // the placeholders take the place of three rows (3 × 32 px, as three matches) from the start and only show after 150 ms
    expect(Math.round(state.height)).toBeGreaterThanOrEqual(96);
    expect(await page.locator(".k2-lookup-skel").evaluate((node) => getComputedStyle(node).visibility)).toBe("hidden");
    await page.waitForTimeout(250);
    expect(await page.locator(".k2-lookup-skel").evaluate((node) => getComputedStyle(node).visibility)).toBe("visible");
    expect(await box(page, ".k2-lookup-state")).toEqual(state);
  });
});

test("lookup: typing waits, a newer search aborts the one that runs, and closing aborts too", async () => {
  await withPage("consignor=c-1005", async (page) => {
    await page.locator(".k2-stmt-b").first().click();
    await page.getByRole("searchbox", { name: "Einlieferer suchen" }).waitFor();
    await page.evaluate(() => window.__lookup?.answer());
    expect(await calls(page)).toEqual([{ query: "", aborted: false }]);
    // typing within 200 ms loads once, for the whole word
    await page.keyboard.type("ber", { delay: 20 });
    await page.waitForTimeout(260);
    expect((await calls(page)).map((call) => call.query)).toEqual(["", "ber"]);
    // a newer search while one runs aborts it
    await page.keyboard.type("g");
    await page.waitForTimeout(260);
    const after = await calls(page);
    expect(after.map((call) => call.query)).toEqual(["", "ber", "berg"]);
    expect(after[1]?.aborted).toBe(true);
    expect(after[2]?.aborted).toBe(false);
    await page.evaluate(() => window.__lookup?.answer());
    await page.getByRole("option", { name: /Haus Bergmann/ }).waitFor();
    expect(await page.locator(".k2-lookup .k2-opt-head").allTextContents()).toEqual(["Gewählt", "Treffer für „berg“"]);
    // the chosen value stays on top
    expect(await page.locator(".k2-lookup [role=option]").first().textContent()).toContain("Nachlass Kessler");
    // closing while a load runs aborts it
    await page.keyboard.type("x");
    await page.waitForTimeout(260);
    await page.keyboard.press("Escape");
    await page.locator(".k2-fpop").waitFor({ state: "detached" });
    expect((await calls(page)).at(-1)).toEqual({ query: "bergx", aborted: true });
  });
});

test("lookup: a failed load says so, keeps the choice, and “Erneut versuchen” loads again", async () => {
  await withPage("consignor=c-1005", async (page) => {
    await page.locator(".k2-stmt-b").first().click();
    await page.getByRole("searchbox", { name: "Einlieferer suchen" }).waitFor();
    await page.evaluate(() => window.__lookup?.fail());
    await page.getByText("Laden fehlgeschlagen. Die Auswahl bleibt erhalten.").waitFor();
    expect(await page.locator(".k2-lookup [role=option]").allTextContents()).toEqual(["Nachlass KesslerWaldkirch"]);
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    expect((await calls(page)).length).toBe(2);
    await page.evaluate(() => window.__lookup?.answer());
    await page.getByRole("option", { name: /Antik Weber KG/ }).waitFor();
    // choosing a loaded value applies at once and names it in the statement
    await page.getByRole("option", { name: /Antik Weber KG/ }).click();
    expect(new URL(page.url()).searchParams.get("consignor")).toBe("c-1005,c-1004");
    expect(await statements(page)).toEqual(["Einlieferer ist Nachlass Kessler oder Antik Weber KG"]);
    // the value chosen just now stays in sight as well while the next search is slow, and after it failed
    const both = [expect.stringContaining("Nachlass Kessler"), expect.stringContaining("Antik Weber KG")];
    await page.getByRole("searchbox", { name: "Einlieferer suchen" }).fill("berg");
    await page.locator(".k2-lookup-skel[data-shown]").waitFor();
    expect(await page.locator(".k2-lookup [role=option]").allTextContents()).toEqual(both);
    await page.evaluate(() => window.__lookup?.fail());
    await page.getByText("Laden fehlgeschlagen. Die Auswahl bleibt erhalten.").waitFor();
    expect(await page.locator(".k2-lookup [role=option]").allTextContents()).toEqual(both);
  });
}, 20_000);

test("keys: Enter opens the editor in its values, Space ticks, Escape returns to the statement, × moves on", async () => {
  await withPage(articles, async (page) => {
    await page.locator(".k2-fbar-item:first-child .k2-stmt-b").focus();
    await page.keyboard.press("Enter");
    await page.locator(".k2-fpop [role=listbox]").waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "option");
    expect(await page.locator(".k2-fpop [role=listbox]").getAttribute("aria-multiselectable")).toBe("true");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press(" ");
    expect(new URL(page.url()).searchParams.get("status")).toBe("consigned,photographed,online");
    await page.keyboard.press("Escape");
    await page.locator(".k2-fpop").waitFor({ state: "detached" });
    expect(await page.evaluate(() => document.activeElement?.classList.contains("k2-stmt-b"))).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Status ist Eingeliefert, Fotografiert oder Online");
    // removing a statement hands the focus to the next one
    await page.getByRole("button", { name: "Filter Status entfernen" }).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.textContent === "Kategorie ist Möbel oder Uhren");
    expect(new URL(page.url()).searchParams.has("status")).toBe(false);
  });
});

test.each(["replace", "manual"])("filters and order share the %s policy without adding entries", async (mode) => {
  await withPage(mode === "manual" ? `${articles}&_manual` : articles, async (page) => {
    const length = await page.evaluate(() => history.length);
    const initial = page.url();
    await page.locator(".k2-fbar-item:first-child .k2-stmt-b").click();
    await page.getByRole("option", { name: /Online/ }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Eingang/ }).click();
    await page.getByRole("menuitemradio", { name: "Preis ↓" }).click();
    expect(await page.evaluate(() => history.length)).toBe(length);
    expect(await page.evaluate(() => window.__changes?.length)).toBe(2);
    if (mode === "manual") expect(page.url()).toBe(initial);
    else {
      expect(new URL(page.url()).searchParams.get("sort")).toBe("price.desc");
      expect(new URL(page.url()).searchParams.get("status")).toContain("online");
    }
  });
});

test("opt-in push: one history entry per editor, back restores, a reload shows the same", async () => {
  await withPage(`${articles}&_push`, async (page) => {
    const length = await page.evaluate(() => history.length);
    await page.locator(".k2-fbar-item:first-child .k2-stmt-b").click();
    await page.getByRole("option", { name: /Online/ }).click();
    await page.getByRole("option", { name: /Reserviert/ }).click();
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => history.length)).toBe(length + 1);
    const url = page.url();
    expect(new URL(url).searchParams.get("status")).toBe("consigned,photographed,online,reserved");
    // more than three values: "A, B oder 2 weitere"
    expect((await statements(page))[0]).toBe("Status ist Eingeliefert, Fotografiert oder 2 weitere");
    // sort and group from the status row write the address too
    await page.getByRole("button", { name: /Eingang/ }).click();
    await page.getByRole("menuitemradio", { name: "Preis ↓" }).click();
    expect(new URL(page.url()).searchParams.get("sort")).toBe("price.desc");
    await page.goBack();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has("sort"));
    await page.goBack();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("status") === "consigned,photographed");
    expect((await statements(page))[0]).toBe("Status ist Eingeliefert oder Fotografiert");
    // "Zurücksetzen" returns to the view (here: no filters) in one step
    await page.getByRole("button", { name: "Zurücksetzen" }).click();
    expect(new URL(page.url()).searchParams.has("status")).toBe(false);
    expect(await statements(page)).toEqual([]);
    expect(await page.getByRole("button", { name: "Zurücksetzen" }).count()).toBe(0);
  });
  // a reload of a written address shows the same statements
  await withPage("status=consigned,photographed,online,reserved&sort=price.desc", async (page) => {
    expect((await statements(page))[0]).toBe("Status ist Eingeliefert, Fotografiert oder 2 weitere");
    expect(await page.locator(".k2-order .k2-btn").first().textContent()).toContain("Preis ↓");
  });
});

test("“+ Filter” adds a dashed statement that applies once it has a value; a range applies on Enter", async () => {
  await withPage(articles, async (page) => {
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitem", { name: /Lagerort/ }).click();
    await page.locator(".k2-stmt[data-draft]").waitFor();
    expect(await page.locator(".k2-stmt[data-draft] .k2-stmt-b").textContent()).toBe("Lagerort ist …");
    expect(new URL(page.url()).searchParams.has("location")).toBe(false);
    await page.getByRole("option", { name: "Halle B" }).click();
    expect(new URL(page.url()).searchParams.get("location")).toBe("hall-b");
    expect(await page.locator(".k2-stmt[data-draft]").count()).toBe(0);
    await page.keyboard.press("Escape");
    // the range: "Von" above "Bis" is refused with a sentence; Enter applies
    await page.getByRole("button", { name: "Filter Preis ab 500 € bearbeiten" }).click();
    const to = page.locator(".k2-fpop .k2-fed-field").nth(1).locator("input");
    await to.fill("300");
    await to.press("Enter");
    await page.getByText("„Von“ ist größer als „Bis“. Der Filter gilt so nicht.").waitFor();
    expect(new URL(page.url()).searchParams.get("price")).toBe("500..");
    await to.fill("2000");
    await to.press("Enter");
    expect(new URL(page.url()).searchParams.get("price")).toBe("500..2000");
    expect(await statements(page)).toContain("Preis 500 € bis 2.000 €");
  });
});

// W3 (Spaces' board, WebKit): an app whose state follows a change only once it has loaded. The new statement stays
// while the value is on its way, so its popover stays the same layer and Escape right after the choice closes it
test("a value an app takes in late keeps its statement, and Escape right after the choice closes the editor", async () => {
  await withPage(`${articles}&_late`, async (page) => {
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitem", { name: /Lagerort/ }).click();
    await page.getByRole("option", { name: "Halle B" }).click();
    expect(new URL(page.url()).searchParams.get("location")).toBe("hall-b");
    // the state has not come yet: the statement is still there, its editor open
    expect(await page.locator(".k2-stmt").count()).toBe(4);
    await page.keyboard.press("Escape");
    await page.locator(".k2-fpop").waitFor({ state: "detached" });
    expect(await page.locator(".k2-stmt").count()).toBe(4);
    // once the state comes, the editor stays shut and the statement says its value
    await page.evaluate(() => window.__arrive!());
    await page.getByRole("button", { name: "Filter Lagerort ist Halle B bearbeiten" }).waitFor();
    await page.waitForTimeout(400);
    expect(await page.locator(".k2-fpop").count()).toBe(0);
    expect(await page.locator(".k2-stmt[data-draft]").count()).toBe(0);
  });
});

test("at the length limit of the address a change is refused and every filter stays", async () => {
  // 1,995 characters of owned parameters: one more value or a sort goes over the 2,000 a link carries
  const base = "status=consigned&q=";
  const search = `${base}${"x".repeat(1995 - base.length)}`;
  await withPage(search, async (page) => {
    expect(await statements(page)).toEqual(["Status ist Eingeliefert"]);
    await page.locator(".k2-stmt-b").first().click();
    // a value that would not fit is locked where it is offered; pressing it changes nothing
    expect(await page.getByRole("option", { name: /Fotografiert/ }).getAttribute("aria-disabled")).toBe("true");
    await page.getByRole("option", { name: /Fotografiert/ }).click({ force: true });
    expect(new URL(page.url()).searchParams.get("status")).toBe("consigned");
    expect(await statements(page)).toEqual(["Status ist Eingeliefert"]);
    expect(await page.getByRole("option", { name: /Fotografiert/ }).getAttribute("aria-selected")).toBe("false");
    await page.keyboard.press("Escape");
    // a sort that would not fit is locked in its menu; the current one stays chosen
    await page.locator(".k2-order .k2-btn").first().click();
    expect(await page.getByRole("menuitemradio", { name: "Preis ↓" }).getAttribute("aria-disabled")).toBe("true");
    expect(await page.getByRole("menuitemradio", { name: "Eingang ↓" }).getAttribute("aria-checked")).toBe("true");
    await page.keyboard.press("Escape");
    expect(new URL(page.url()).search.length).toBe(search.length + 1);
  });
});

test("a value the address cannot hold is refused at its field; nothing is written and nothing throws", async () => {
  await withPage(articles, async (page) => {
    await page.getByRole("button", { name: "Filter Preis ab 500 € bearbeiten" }).click();
    const from = page.locator(".k2-fpop .k2-fed-field").first().locator("input");
    // 1e21 is a number, but the list query writes numbers without an exponent, so its URL cannot hold it
    await from.fill("1e21");
    await from.press("Enter");
    await page.getByText("Dieser Wert geht als Filter nicht. Die Liste bleibt, wie sie ist.").waitFor();
    expect(await from.getAttribute("aria-invalid")).toBe("true");
    expect(new URL(page.url()).searchParams.get("price")).toBe("500..");
    expect(await statements(page)).toContain("Preis ab 500 €");
    // a value it can hold clears the error and applies
    await from.fill("800");
    await from.press("Enter");
    expect(new URL(page.url()).searchParams.get("price")).toBe("800..");
    expect(await page.locator(".k2-fpop .k2-fed-error").count()).toBe(0);
  });
});

test("phone: one line that never scrolls, its statements or, without room, their count; a tap opens the sheet at a filter", async () => {
  await withPage(
    articles,
    async (page) => {
      const bar = page.locator(".k2-fbar");
      expect(await bar.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      // three statements do not fit beside the order at 390 px: their count is the one way in, never beside them
      expect(await page.locator(".k2-fbar-item").filter({ visible: true }).count()).toBe(0);
      expect(await page.getByRole("button", { name: /^Filter\s*3$/ }).count()).toBe(1);
      await openSheet(page);
      await page.locator(".k2-fsheet-row", { hasText: "Status" }).tap();
      const sheet = page.getByRole("dialog", { name: "Status" });
      await sheet.waitFor();
      // the sheet slides up; it stands once its animation ends
      await steady(page, '[role="dialog"]');
      await sheet.getByRole("option", { name: /Online/ }).tap();
      expect(new URL(page.url()).searchParams.get("status")).toBe("consigned,photographed,online");
      await page.getByRole("button", { name: "Zurück", exact: true }).tap();
      await page.getByRole("dialog", { name: "Filter" }).waitFor();
      const status = page.locator(".k2-fsheet-row").first().locator(".k2-fsheet-value");
      expect(await status.textContent()).toContain("Eingeliefert, Fotografiert oder Online");
      // Back replaces the picker with a taller sheet. Let it finish resizing at 390 before changing the viewport.
      await settled(page);
      await page.setViewportSize({ width: 320, height: 780 });
      await settled(page);
      expect(await status.evaluate((value) => value.scrollWidth - value.clientWidth)).toBe(0);
      expect(await status.evaluate((value) => value.clientHeight > Number.parseFloat(getComputedStyle(value).lineHeight))).toBe(true);
      expect(await page.getByRole("button", { name: /Artikel zeigen$/ }).textContent()).toBe("8 Artikel zeigen");
    },
    { width: 390, touch: true },
  );
});

test("views: “Als neue Ansicht speichern” waits for a change and saves the whole address into the chosen store", async () => {
  await withPage("", async (page) => {
    await page.getByRole("button", { name: "Ansicht" }).click();
    const save = page.getByRole("menuitem", { name: /Als neue Ansicht speichern/ });
    expect(await save.getAttribute("aria-disabled")).toBe("true");
    await page.keyboard.press("Escape");
  });
  await withPage(`${articles}&group=location`, async (page) => {
    await page.getByRole("button", { name: "Ansicht" }).click();
    await page.getByRole("menuitem", { name: /Als neue Ansicht speichern/ }).click();
    const dialog = page.getByRole("dialog", { name: "Ansicht speichern" });
    await dialog.waitFor();
    // "für alle" is named but locked: the person may not write there
    expect(await dialog.getByRole("radio", { name: /Alle/ }).isDisabled()).toBe(true);
    expect(await dialog.getByRole("radio", { name: /Nur ich/ }).isChecked()).toBe(true);
    expect(await dialog.locator(".k2-fsave-sum dd").first().textContent()).toContain("Preis ab 500 €");
    await dialog.getByRole("textbox").fill("Möbel in Arbeit");
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__changes?.filter((change) => change.startsWith("saved")))).toEqual([
      `saved person Möbel in Arbeit ${articles}&group=location`,
    ]);
  });
});

test("views: Enter saves the named view, but not the Enter that confirms an input method's characters", async () => {
  await withPage(`${articles}&group=location`, async (page) => {
    await page.getByRole("button", { name: "Ansicht" }).click();
    await page.getByRole("menuitem", { name: /Als neue Ansicht speichern/ }).click();
    const dialog = page.getByRole("dialog", { name: "Ansicht speichern" });
    await dialog.waitFor();
    const name = dialog.getByRole("textbox");
    await name.fill("家具");
    // an Enter while the input method composes, and Safari's Enter that ends it (`isComposing` false, keyCode 229)
    for (const safari of [false, true])
      await name.evaluate((input, safari) => {
        const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", isComposing: !safari, bubbles: true, cancelable: true });
        if (safari) Object.defineProperty(event, "keyCode", { get: () => 229 });
        input.dispatchEvent(event);
      }, safari);
    await page.waitForTimeout(100);
    await dialog.waitFor({ state: "visible" });
    expect(await page.evaluate(() => (window.__changes ?? []).filter((change) => change.startsWith("saved")))).toEqual([]);
    // the Enter after the composition saves
    await name.press("Enter");
    await dialog.waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__changes?.filter((change) => change.startsWith("saved")))).toEqual([
      `saved person 家具 ${articles}&group=location`,
    ]);
  });
});

// ── Review findings of #4136: each test failed before its fix ──────────────────────────────────────────────────

test("a lookup code nobody can name is asked for once, and stays a code with a warning", async () => {
  await withPage("consignor=c-9999", async (page) => {
    await page.waitForFunction(() => (window.__resolves ?? []).length > 0);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__resolves)).toEqual([["c-9999"]]);
    expect(await statements(page)).toEqual(["Einlieferer ist c-9999"]);
    expect(await page.locator(".k2-stmt-b b .k2-icon").getAttribute("aria-label")).toBe(
      "Name nicht gefunden. Der Eintrag wurde vielleicht gelöscht.",
    );
  });
});

test("a number the field cannot read keeps the active filter and says so at the field", async () => {
  await withPage(articles, async (page) => {
    await page.getByRole("button", { name: "Filter Preis ab 500 € bearbeiten" }).click();
    const from = page.locator(".k2-fpop .k2-fed-field").first().locator("input");
    await from.fill("");
    await from.pressSequentially("1e");
    await from.press("Tab");
    await page.getByText("Dieser Wert geht als Filter nicht. Die Liste bleibt, wie sie ist.").waitFor();
    expect(new URL(page.url()).searchParams.get("price")).toBe("500..");
    expect(await statements(page)).toContain("Preis ab 500 €");
  });
});

test("a long field name stays inside the filter editor head", async () => {
  await withPage(articles, async (page) => {
    await page.getByRole("button", { name: "Filter Preis ab 500 € bearbeiten" }).click();
    const title = page.locator(".k2-fpop .k2-fed-t");
    expect(await title.getAttribute("title")).toBe("Preis");
    await title.evaluate((element) => {
      element.textContent = "W".repeat(60);
    });
    await settled(page);
    expect(
      await title.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const end = element.parentElement!.querySelector(".k2-fed-end")!.getBoundingClientRect();
        const style = getComputedStyle(element);
        return box.right <= end.left + 0.5 && (element.scrollWidth <= element.clientWidth || style.textOverflow === "ellipsis");
      }),
    ).toBe(true);
  });
});

// #4153: a focus move that came late took the focus from a field the person had already put it in; the emptied field
// then applied "no range" on blur, the filter and its editor went away under the typing.
test("an editor takes the focus once, in its values, and never moves it again", async () => {
  await withPage(articles, async (page) => {
    await page.evaluate(() => {
      window.__focus = [];
      document.addEventListener("focusin", (event) => {
        const target = event.target;
        if (target instanceof HTMLElement) window.__focus?.push(target.textContent?.trim() || target.tagName);
      });
    });
    await page.getByRole("button", { name: "Filter Preis ab 500 € bearbeiten" }).click();
    await page.locator(".k2-fpop").waitFor();
    await page.waitForFunction(() => (window.__focus ?? []).length > 1);
    // the statement's button, then straight the first control of the values (the first preset); never "Entfernen"
    expect(await page.evaluate(() => window.__focus)).toEqual(["Preis ab 500 €", "bis 500 €"]);
    const from = page.locator(".k2-fpop .k2-fed-field").first().locator("input");
    await from.focus();
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => document.activeElement?.matches(".k2-fpop .k2-fed-field input"))).toBe(true);
  });
});

test("emptying every bound in an open editor keeps the editor: the filter waits as a dashed draft", async () => {
  await withPage(articles, async (page) => {
    await page.getByRole("button", { name: "Filter Preis ab 500 € bearbeiten" }).click();
    const from = page.locator(".k2-fpop .k2-fed-field").first().locator("input");
    await from.fill("");
    await from.press("Tab");
    await page.waitForFunction(() => !new URL(location.href).searchParams.has("price"));
    expect(await page.locator(".k2-fpop").count()).toBe(1);
    expect(await page.locator(".k2-stmt[data-draft] .k2-stmt-b").textContent()).toBe("Preis …");
    // the editor is still the one the person types in
    await from.fill("800");
    await from.press("Enter");
    expect(new URL(page.url()).searchParams.get("price")).toBe("800..");
    expect(await statements(page)).toContain("Preis ab 800 €");
  });
});

test("renaming a saved view keeps the query it holds, also while the list shows a changed state", async () => {
  await withPage("view=person-1&status=consigned&category=furniture&price=2000..", async (page) => {
    await page.getByRole("button", { name: "Ansicht" }).click();
    await page.getByRole("menuitem", { name: /„Teure Möbel“ umbenennen/ }).click();
    const dialog = page.getByRole("dialog", { name: "Ansicht umbenennen" });
    await dialog.getByRole("textbox").fill("Teure Stücke");
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__changes?.filter((change) => change.startsWith("saved")))).toEqual([
      "saved person Teure Stücke category=furniture&price=2000..",
    ]);
  });
});

test("lookup: a value shows its face, and one that cannot be chosen stays dimmed with its reason", async () => {
  await withPage("buyer=c-1001", async (page) => {
    await page.locator(".k2-stmt-b").first().click();
    await page.getByRole("searchbox", { name: "Käufer suchen" }).waitFor();
    const option = (name: string) => page.locator(".k2-lookup [role=option]").filter({ hasText: name });
    await option("Atelier Ost").waitFor();
    expect(await option("Lena Hof").locator('[data-k2-part="Avatar"]').count()).toBe(1);
    expect(await option("Galerie Nord").locator('[data-k2-part="Mark"]').count()).toBe(1);
    // the one that cannot be chosen says why, and a press does not choose it
    expect(await option("Atelier Ost").textContent()).toContain("gesperrt");
    expect(await option("Atelier Ost").getAttribute("aria-disabled")).toBe("true");
    await option("Atelier Ost").click({ force: true });
    await settled(page);
    expect(page.url()).not.toContain("c-3003");
  });
});

test("two lookup fields with the same code keep their own names", async () => {
  await withPage("consignor=c-1001&buyer=c-1001", async (page) => {
    await page.waitForFunction(() => document.querySelectorAll(".k2-stmt-b b .k2-icon").length === 0);
    expect(await statements(page)).toEqual(["Einlieferer ist Haus Bergmann", "Käufer ist Lena Hof"]);
  });
});

/** On the phone: opens the filter sheet with its button and waits until it stands. */
/** The phone's sheet of all filters, from their count (it stands where the statements have no room). */
const openSheet = async (page: Page) => {
  await page.getByRole("button", { name: /^Filter\s*\d+$/ }).tap();
  await page.getByRole("dialog", { name: "Filter" }).waitFor();
  await steady(page, '[role="dialog"]');
};
/** The phone's sheet at one field: from its statement, or, where the statements have no room, from their count. */
const sheetAt = async (page: Page, field: string, statement: string) => {
  const own = page.getByRole("button", { name: statement }).filter({ visible: true });
  if ((await own.count()) > 0) await own.first().tap();
  else {
    await openSheet(page);
    await page.locator(".k2-fsheet-row", { hasText: field }).tap();
  }
  await page.getByRole("dialog", { name: field }).waitFor();
};

test("phone: each sheet session is one history entry, so Back returns to the state of the session before", async () => {
  await withPage(
    `${articles}&_push`,
    async (page) => {
      const session = async (value: RegExp) => {
        await openSheet(page);
        await page.locator(".k2-fsheet-row").first().tap();
        await steady(page, '[role="dialog"]');
        await page.getByRole("option", { name: value }).tap();
        await page.getByRole("button", { name: /Artikel zeigen$/ }).tap();
        await page.getByRole("dialog").waitFor({ state: "detached" });
      };
      await session(/Online/);
      expect(new URL(page.url()).searchParams.get("status")).toBe("consigned,photographed,online");
      await session(/Reserviert/);
      expect(new URL(page.url()).searchParams.get("status")).toBe("consigned,photographed,online,reserved");
      await page.goBack();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("status") === "consigned,photographed,online");
      expect((await statements(page))[0]).toBe("Status ist Eingeliefert, Fotografiert oder Online");
    },
    { width: 390, touch: true },
  );
});

test("phone: a range editor follows a reset, so a new end never brings back the old one", async () => {
  await withPage(
    "price=500..2000",
    async (page) => {
      await sheetAt(page, "Preis", "Filter Preis 500 € bis 2.000 € bearbeiten");
      await steady(page, '[role="dialog"]');
      await page.getByRole("button", { name: "Zurücksetzen" }).tap();
      await page.waitForFunction(() => !new URL(location.href).searchParams.has("price"));
      const fields = page.locator(".k2-fsheet .k2-fed-field input");
      const sizes = () =>
        fields.evaluateAll((inputs) =>
          inputs.map((input) => ({
            height: input.parentElement!.getBoundingClientRect().height,
            font: getComputedStyle(input).fontSize,
          })),
        );
      expect(await sizes()).toEqual([
        { height: 44, font: "16px" },
        { height: 44, font: "16px" },
      ]);
      expect(await fields.first().inputValue()).toBe("");
      await fields.nth(1).focus();
      await settled(page);
      expect(await sizes()).toEqual([
        { height: 44, font: "16px" },
        { height: 44, font: "16px" },
      ]);
      await fields.nth(1).fill("3000");
      await settled(page);
      expect(await sizes()).toEqual([
        { height: 44, font: "16px" },
        { height: 44, font: "16px" },
      ]);
      await fields.nth(1).press("Enter");
      expect(new URL(page.url()).searchParams.get("price")).toBe("..3000");
    },
    { width: 390, touch: true },
  );
});

test("at the length limit, the period cannot be applied and sorts that would not fit are locked", async () => {
  const base = "status=consigned&q=";
  const search = `${base}${"x".repeat(1995 - base.length)}`;
  await withPage(search, async (page) => {
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitem", { name: /Eingang/ }).click();
    const url = page.url();
    await page.getByRole("option", { name: "letzte 7 Tage" }).click();
    expect(await page.getByRole("button", { name: "Übernehmen" }).isDisabled()).toBe(true);
    expect(await page.locator(".k2-period [role=status]").textContent()).toContain("Die Adresse ist voll.");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Eingang wählen" }).waitFor({ state: "visible" });
    expect(page.url()).toBe(url);
  });
  await withPage(
    search,
    async (page) => {
      // the order opens the sheet at its place
      await page.locator(".k2-fbar-order .k2-btn").first().tap();
      await steady(page, '[role="dialog"]');
      expect(await page.getByRole("option", { name: "Preis ↓" }).getAttribute("aria-disabled")).toBe("true");
    },
    { width: 390, touch: true },
  );
});

test("phone: names that come later and no longer fit shorten the one statement in its place, never past the line", async () => {
  await withPage(
    "consignor=c-1001,c-1002,c-1003",
    async (page) => {
      const crowded = () => page.locator(".k2-fbar").evaluate((bar) => bar.hasAttribute("data-crowded"));
      // a phone width where the codes just fit (the browser's own font decides it): the line's own width with them,
      // measured where it cannot hold them, and the room around the line
      await page.setViewportSize({ width: 320, height: 900 });
      await settled(page);
      const width = await page.locator(".k2-fbar").evaluate((bar) => {
        bar.removeAttribute("data-tight");
        bar.removeAttribute("data-crowded");
        return bar.scrollWidth + (window.innerWidth - bar.clientWidth) + 8;
      });
      expect(width).toBeLessThan(768);
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      expect(await crowded()).toBe(false);
      await page.evaluate(() => window.__releaseNames?.());
      // the names are longer than the line: the bar measures again, the one statement shortens with its × (the count
      // would say less), and nothing stands outside the line
      await page.waitForFunction(() => document.querySelector(".k2-fbar")?.hasAttribute("data-tight") === true);
      expect(await crowded()).toBe(false);
      expect(await page.locator(".k2-fbar").evaluate((bar) => bar.scrollWidth <= bar.clientWidth + 1)).toBe(true);
      const statement = page.locator(".k2-fbar-item .k2-stmt-b").first();
      expect(await statement.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
      await page.locator(".k2-fbar-item .k2-stmt-x").first().waitFor({ state: "visible" });
    },
    { width: 700, touch: true, before: (page) => page.evaluate(() => (window.__holdNames = true)) },
  );
});

test("phone: “Keine Gruppen” in “Ansicht” takes the grouping away", async () => {
  await withPage(
    "status=consigned&group=status",
    async (page) => {
      // the grouping waits in "Ansicht" beside the order, not in the line
      await page.locator(".k2-fbar-view .k2-btn").tap();
      await page.getByRole("menuitemradio", { name: "Keine Gruppen" }).tap();
      await page.waitForFunction(() => !new URL(location.href).searchParams.has("group"));
    },
    { width: 390, touch: true },
  );
});

test("a view that fails to update says so and offers to try again", async () => {
  await withPage("view=person-1&status=consigned&category=furniture&price=2000..", async (page) => {
    await page.evaluate(() => {
      window.__failStore = true;
    });
    await page.getByRole("button", { name: "Ansicht" }).click();
    await page.getByRole("menuitem", { name: /„Teure Möbel“ aktualisieren/ }).click();
    await page.locator('[data-k2-part="Toast"]').getByText("Ansicht nicht gespeichert").waitFor();
    await page.evaluate(() => {
      window.__failStore = false;
    });
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.waitForFunction(() => (window.__changes ?? []).some((change) => change.startsWith("saved person Teure Möbel")));
  });
});

test("points in time read in the app's time zone, the same on the server and in any browser", async () => {
  const seen = "seen=2026-11-24T08:00Z..2026-11-24T09:30Z";
  // without a zone the bar reads UTC, as the server does, even in a browser in Berlin
  await withPage(
    seen,
    async (page) => {
      expect(await statements(page)).toEqual(["Gesehen 24.11., 08:00 bis 24.11., 09:30"]);
    },
    { timezoneId: "Europe/Berlin" },
  );
  await withPage(
    `${seen}&_tz=Europe/Berlin`,
    async (page) => {
      expect(await statements(page)).toEqual(["Gesehen 24.11., 09:00 bis 24.11., 10:30"]);
    },
    { timezoneId: "America/New_York" },
  );
});

test("lookup: Arrow up from the second entry goes to the first, and from the first to the search", async () => {
  await withPage("consignor=c-1005", async (page) => {
    await page.locator(".k2-stmt-b").first().click();
    await page.getByRole("searchbox", { name: "Einlieferer suchen" }).waitFor();
    await page.evaluate(() => window.__lookup?.answer());
    await page.getByRole("option", { name: /Haus Bergmann/ }).waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.locator('[role="option"]:focus', { hasText: "Haus Bergmann" }).waitFor();
    await page.keyboard.press("ArrowUp");
    await page.locator('[role="option"]:focus', { hasText: "Nachlass Kessler" }).waitFor();
    await page.keyboard.press("ArrowUp");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("type"))).toBe("search");
  });
});

// ── Delta review of #4136 (a400358): each test failed before its fix ───────────────────────────────────────────

/**
 * Opens the calendar of "Von" (0) or "Bis" (1) of the open editor with the keys of a submenu. Keys, not clicks: in
 * WebKit each pointer action right after a popover opened or closed waits up to 1.7 s for Playwright's stable check.
 * The calendar moves the focus to its chosen day only after the popup has opened, so the helper waits for it: a key
 * pressed earlier elsewhere in the popup would lose its place to that late focus.
 */
const openBound = async (page: Page, index: number) => {
  await page.locator(".k2-fpop .k2-fed-bounds .k2-mi").nth(index).focus();
  await page.keyboard.press("ArrowRight");
  await page.locator(".k2-dpop .k2-cal-day[data-selected]:focus").waitFor();
};

/** The time a bound's calendar shows, as `HH:MM` from its hour and minute segments. */
const shownTime = async (page: Page) => {
  const time = page.locator(".k2-dpop").getByRole("group", { name: "Uhrzeit" });
  return `${await time.getByRole("spinbutton", { name: "Stunde" }).inputValue()}:${await time.getByRole("spinbutton", { name: "Minute" }).inputValue()}`;
};
const minuteSegment = (page: Page) => page.locator(".k2-dpop").getByRole("spinbutton", { name: "Minute" });

test("daylight saving: both bounds applied unchanged keep their instants, also a wall time that comes twice", async () => {
  // 00:30Z is 02:30 summer time in Berlin; 02:30 comes twice that night. 03:00Z is 04:00 winter time.
  const seen = "seen=2026-10-25T00:30Z..2026-10-25T03:00Z";
  await withPage(`${seen}&_tz=Europe/Berlin`, async (page) => {
    await page.getByRole("button", { name: /^Filter Gesehen .* bearbeiten$/ }).click();
    expect(await page.locator(".k2-fpop .k2-fed-bounds .k2-mi").allTextContents()).toEqual(["Von25.10., 02:30", "Bis25.10., 04:00"]);
    const cascade = page.locator(".k2-dpop");
    for (const index of [1, 0]) {
      await openBound(page, index);
      expect(await shownTime(page)).toBe(index === 0 ? "02:30" : "04:00");
      await minuteSegment(page).press("Enter");
      await cascade.waitFor({ state: "detached" });
      expect(new URL(page.url()).searchParams.get("seen")).toBe("2026-10-25T00:30Z..2026-10-25T03:00Z");
    }
  });
});

test("daylight saving: a wall time the clocks jump over is refused at its calendar", async () => {
  // 00:30Z is 01:30 winter time in Berlin on 29 March 2026; at 02:00 the clocks jump to 03:00, so 02:30 does not exist
  const seen = "seen=2026-03-29T00:30Z..2026-03-29T03:00Z";
  await withPage(`${seen}&_tz=Europe/Berlin`, async (page) => {
    await page.getByRole("button", { name: /^Filter Gesehen .* bearbeiten$/ }).click();
    await openBound(page, 0);
    expect(await shownTime(page)).toBe("01:30");
    await page.locator(".k2-dpop").getByRole("spinbutton", { name: "Stunde" }).focus();
    await page.keyboard.type("0230");
    await minuteSegment(page).press("Enter");
    await page.locator(".k2-dpop").getByText("Diese Uhrzeit gibt es an diesem Tag nicht (Zeitumstellung).").waitFor();
    expect(new URL(page.url()).searchParams.get("seen")).toBe(seen.slice(5));
  });
});

test("retrying a failed view update writes exactly what failed, not what the list shows by then", async () => {
  await withPage("view=person-1&status=consigned&category=furniture&price=2000..", async (page) => {
    await page.evaluate(() => {
      window.__failStore = true;
    });
    await page.getByRole("button", { name: "Ansicht" }).click();
    await page.getByRole("menuitem", { name: /„Teure Möbel“ aktualisieren/ }).click();
    await page.getByText("Ansicht nicht gespeichert").waitFor();
    // the list moves on before the retry
    await page.getByRole("button", { name: "Filter Status entfernen" }).click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has("status"));
    await page.evaluate(() => {
      window.__failStore = false;
    });
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.waitForFunction(() => (window.__changes ?? []).some((change) => change.startsWith("saved")));
    expect(await page.evaluate(() => window.__changes?.filter((change) => change.startsWith("saved")))).toEqual([
      "saved person Teure Möbel status=consigned&category=furniture&price=2000..",
    ]);
  });
});

test("options locked by the full address say why and what to do, visibly and to assistive technology", async () => {
  const base = "status=consigned&q=";
  const search = `${base}${"x".repeat(1995 - base.length)}`;
  await withPage(search, async (page) => {
    await page.locator(".k2-stmt-b").first().click();
    const hint = page.getByText("Die Adresse ist voll. Für eine größere Auswahl einen Filter entfernen oder die Suche kürzen.");
    await hint.waitFor();
    const id = (await hint.getAttribute("id")) ?? "";
    expect(id).toBeTruthy();
    const option = page.getByRole("option", { name: /Fotografiert/ });
    expect(await option.getAttribute("aria-disabled")).toBe("true");
    expect((await option.getAttribute("aria-describedby"))?.split(" ")).toContain(id);
  });
});

test("“+ Filter” is a quiet word without frame or chevron; it tints under the pointer and keeps its focus ring", async () => {
  await withPage(articles, async (page) => {
    const add = page.locator(".k2-fbar-add .k2-btn");
    const look = () =>
      add.evaluate((element) => {
        const style = getComputedStyle(element);
        const chevron = element.querySelector(":scope > .k2-icon:last-child:not(:first-child)");
        return {
          border: style.borderTopColor,
          background: style.backgroundColor,
          chevron: chevron ? getComputedStyle(chevron).display : "none",
          ring: style.boxShadow,
        };
      });
    const quiet = await look();
    expect(quiet.border).toBe("rgba(0, 0, 0, 0)");
    expect(quiet.background).toBe("rgba(0, 0, 0, 0)");
    expect(quiet.chevron).toBe("none");
    // the statements stay chips
    expect(
      await page
        .locator(".k2-fbar-flow .k2-stmt")
        .first()
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    ).not.toBe("rgba(0, 0, 0, 0)");
    await hoverInPlace(add);
    await settled(page);
    expect((await look()).background).not.toBe("rgba(0, 0, 0, 0)");
    await page.mouse.move(0, 0);
    await add.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await settled(page);
    expect((await look()).ring).not.toBe("none");
  });
});
