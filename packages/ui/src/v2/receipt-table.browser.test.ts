import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import type { states } from "../../skills/k2b-ui/recipes/receipt-table";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { describeV2Page, measureV2Layout } from "./testing";

const css = await Bun.file(join(import.meta.dir, "v2.css")).text();
const root = mkdtempSync(join(tmpdir(), "receipt-table-"));
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-receipt-table.server").render;

beforeAll(async () => {
  const file = join(root, "render.mjs");
  const [server, bundle] = await Promise.all([
    bundleV2Entry("v2-receipt-table.server.tsx", "ssr"),
    bundleV2Entry("v2-receipt-table.client.tsx", "dom"),
  ]);
  await Bun.write(file, server);
  ({ render } = await import(file));
  client = bundle;
  browser = await launchBrowser();
}, launchHookMs);

afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const receipt = (page: Page, id: string) => page.locator(`a[href="#/receipts/${id}"]:visible`);
const links = (page: Page) => page.locator('a[href^="#/receipts/"]:visible');
const count = (page: Page, text: string) =>
  page.getByRole("group", { name: "Filters" }).getByText(text, { exact: true }).locator("visible=true");
const group = (page: Page, name: string) => page.locator("[data-group][data-virtual-index]:visible").filter({ has: button(page, name) });
const headers = (page: Page) => page.getByRole("columnheader").allTextContents();
const retry = (page: Page) => page.getByRole("button", { name: /^(Retry|Try again)$/ });
// On the phone the list and its receipt stand in one stack that scrolls as a whole.
const viewport = (page: Page, width: number) => page.locator(width < 660 ? ".k2-split" : ".k2-pane > .k2-scroll:has(.k2-table-scroll)");

async function checkGroup(page: Page, name: string, total: string, gross: string) {
  const heading = group(page, name);
  await heading.waitFor();
  expect(await heading.count()).toBe(1);
  expect(await heading.getByText(total, { exact: true }).count()).toBe(1);
  expect(await heading.getByText(gross, { exact: true }).count()).toBe(1);
}

async function hydrate(page: Page) {
  await page.addScriptTag({ content: client });
  await page.locator("#root[data-hydrated]").waitFor();
  await settled(page);
}

/** When the pages after the first one come: after their usual time, at once, or only when the test lets them (`release`). */
type Pages = "usual" | "at once" | "held";
declare global {
  interface Window {
    __releasePages: () => void;
  }
}

async function example(scene: keyof typeof states | "", width: number, exercise: (page: Page) => Promise<void>, pages: Pages = "usual") {
  const phone = width < 660;
  const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: width < 1024, reducedMotion: "reduce" });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    const server = render(scene);
    await page.route("https://example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<style>${css}
        html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
        .ti { display: inline-block; width: 1em; height: 1em; }
        </style></head><body class="k2-ui" data-theme="${phone ? "dark" : "light"}"><div id="root" data-scene="${scene}">${server.html}</div></body></html>`,
      }),
    );
    // the recipe's service answers after 550 ms, and nothing else on the page waits that long
    if (pages !== "usual")
      await page.addInitScript((held) => {
        const later = window.setTimeout.bind(window);
        const waiting: (() => void)[] = [];
        let open = !held;
        window.__releasePages = () => {
          open = true;
          for (const run of waiting.splice(0)) run();
        };
        Object.assign(window, {
          setTimeout: (run: () => void, ms?: number) => {
            if (ms !== 550) return later(run, ms);
            return open ? later(run, 0) : waiting.push(run);
          },
        });
      }, pages === "held");
    await page.goto(`https://example.test/recipe?state=${scene}`);
    // Both server forms contain just the first page. Its last group continues on the next page.
    expect(await links(page).count()).toBe(18);
    expect(await headers(page)).toEqual(phone ? [] : ["Receipt", "Counterparty", "Due", "Status", "Gross"]);
    expect(await count(page, "112 receipts").count()).toBe(1);
    await checkGroup(page, "Next 7 days", "15", "€10,399.65");
    await hydrate(page);
    // these two begin to load their next page at once: only its end says where the list stands
    if (scene === "pageError") await retry(page).waitFor();
    if (scene === "paging") await receipt(page, "IN-2026-1824").waitFor();
    await settled(page);
    // Measured at the start of the list: further down a row can end right behind the sticky headings, where its covered
    // line counts as a double.
    const start = await viewport(page, width).evaluate((element) => element.scrollTop);
    const scroll = async (to: number) => {
      await viewport(page, width).evaluate((element, top) => element.scrollTo({ top }), to);
      await settled(page);
    };
    if (start) await scroll(0);
    expect(await describeV2Page(page, "#root")).not.toContain("Problems");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (start) await scroll(start);
    await exercise(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

for (const width of [1440, 390]) {
  test(
    `receipts at ${width} px keep the search, result count and group totals without tabs`,
    () =>
      example("", width, async (page) => {
        expect(await page.locator('[data-k2-part="Tabs"]').count()).toBe(0);
        await count(page, "112 receipts").waitFor({ state: "visible" });
        await checkGroup(page, "Overdue", "4", "€1,886.40");
        await checkGroup(page, "Today", "3", "€5,112.50");
        const total = group(page, "Overdue").getByText("€1,886.40", { exact: true });
        const end = await total.evaluate((el) => {
          const row = el.closest("[data-group]")!;
          return row.getBoundingClientRect().right - el.getBoundingClientRect().right;
        });
        expect(end).toBeGreaterThanOrEqual(8);
        expect(end).toBeLessThanOrEqual(24);
        const first = receipt(page, "IN-2026-1840");
        const entry = width === 390 ? page.getByRole("listitem") : page.getByRole("row");
        const row = entry.filter({ has: first });
        expect(await row.textContent()).toContain("Falk & Sons");
        expect(await row.textContent()).toContain("€1,240");
        expect(await row.textContent()).toContain(width === 390 ? "Open · 12 Dec" : "12 Dec 2026");
        const search = page.getByRole("searchbox");
        await search.fill("Falk");
        await count(page, "10 of 112").waitFor();
        await checkGroup(page, "Later", "8", "€10,228");
        await search.fill("CN-2026-1729");
        await receipt(page, "CN-2026-1729").waitFor();
        await checkGroup(page, "Later", "1", "€247.90");
        await search.fill("Nothing found");
        await count(page, "0 of 112").waitFor();
        await page.setViewportSize({ width: width === 390 ? 1440 : 390, height: 720 });
        await settled(page);
        expect(await count(page, "0 of 112").count()).toBe(1);
        await button(page, "clear the search").click();
        await first.waitFor();
        expect(await search.evaluate((node) => node === document.activeElement)).toBe(true);
      }),
    15000,
  );

  test(
    `sticky receipt groups at ${width} px hand over under the headings and return from details`,
    () =>
      example("sticky", width, async (page) => {
        const desktop = width === 1440;
        const view = viewport(page, width);
        const top = async () => {
          if (!desktop) return (await view.boundingBox())!.y;
          const head = (await view.locator("thead").boundingBox())!;
          return head.y + head.height;
        };
        const groupBox = async (label: string) => {
          const header = group(page, label);
          return (await (desktop ? header.locator("td") : header).boundingBox())!;
        };
        expect(await view.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        const box = await groupBox("Overdue");
        expect(box.y).toBeCloseTo(await top());
        const third = page.getByRole(desktop ? "row" : "listitem").filter({ has: receipt(page, "IN-2026-1838") });
        expect((await third.boundingBox())!.y).toBeCloseTo(box.y + box.height);
        await view.evaluate((element) => {
          element.scrollTop = 350;
        });
        await settled(page);
        expect((await groupBox("Today")).y).toBeCloseTo(await top());
        await button(page, "Today").press("Space");
        expect(await receipt(page, "IN-2026-1835").count()).toBe(0);
        const link = receipt(page, "IN-2026-1832");
        await link.focus();
        const before = await view.evaluate((element) => element.scrollTop);
        await link.press("Enter");
        // The receipt opens in a pane beside the list; on the phone it is the page.
        const detail = page.getByRole("region", { name: "IN-2026-1832", exact: true });
        await detail.getByText("West Furniture").waitFor();
        expect(new URL(page.url()).hash).toBe("#/receipts/IN-2026-1832");
        await page.goBack();
        await detail.waitFor({ state: "hidden" });
        await settled(page);
        expect(await button(page, "Today").getAttribute("aria-expanded")).toBe("false");
        // On the phone the receipt took the stack; the shell's navigation brings its place back by the scroll key.
        if (desktop) expect(await view.evaluate((element) => element.scrollTop)).toBe(before);
        expect(await link.evaluate((node) => node === document.activeElement)).toBe(true);
      }),
    15000,
  );

  test(
    `receipt paging at ${width} px retains rows and retries the failed cursor once`,
    () =>
      example("pageError", width, async (page) => {
        await retry(page).waitFor();
        await checkGroup(page, "Next 7 days", "15", "€10,399.65");
        expect(await receipt(page, "IN-2026-1823").count()).toBe(1);
        expect(await receipt(page, "IN-2026-1824").count()).toBe(0);
        await count(page, "112 receipts").waitFor({ state: "visible" });
        if (width === 390) await retry(page).tap();
        else await retry(page).press("Enter");
        await receipt(page, "IN-2026-1824").waitFor();
        await checkGroup(page, "Next 7 days", "15", "€10,399.65");
        await checkGroup(page, "Later", "90", "€76,068.70");
        expect(await receipt(page, "IN-2026-1823").count()).toBe(1);
        expect(await retry(page).count()).toBe(0);
      }),
    15000,
  );
}

test(
  "the status and amount filters recalculate complete group totals and survive reload",
  () =>
    example("sticky", 1440, async (page) => {
      await button(page, "Filter").click();
      await page.getByRole("menuitem", { name: "Status" }).click();
      await page.getByRole("option", { name: "Open" }).click();
      await page.keyboard.press("Escape");
      await count(page, "68 of 112").waitFor();
      await checkGroup(page, "Overdue", "3", "€1,496.90");
      await button(page, "Filter").click();
      await page.getByRole("menuitem", { name: "Amount" }).click();
      const lower = page.getByLabel(/^From/);
      await lower.fill("500");
      await lower.press("Enter");
      await page.keyboard.press("Escape");
      await count(page, "22 of 112").waitFor();
      await checkGroup(page, "Later", "17", "€36,002");
      await page.waitForURL((url) => url.searchParams.get("amount") === "500..");
      expect(new URL(page.url()).searchParams.get("state")).toBe("sticky");
      await page.reload();
      await hydrate(page);
      await count(page, "22 of 112").waitFor();
      await checkGroup(page, "Next 7 days", "3", "€6,545.50");
      await button(page, "Remove filter Amount").click();
      await count(page, "68 of 112").waitFor();
      await button(page, "Reset").click();
      await count(page, "112 receipts").waitFor();
    }),
  15000,
);

test("a slow receipt sort retains the group, rows and focus through failure and retries the requested order", () =>
  example("sortError", 1440, async (page) => {
    const table = page.getByRole("table", { name: "All receipts" });
    const sort = table.getByRole("link", { name: "Gross", exact: true });
    const before = await links(page).first().getAttribute("href");
    const url = page.url();
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await sort.press("Enter");
    await page.clock.runFor(250);
    expect(await sort.getAttribute("data-sorting")).toBe("");
    expect(await table.locator("th[aria-sort]").textContent()).toBe("Due");
    expect(await table.locator("tr[data-loading]").count()).toBe(0);
    expect(await links(page).first().getAttribute("href")).toBe(before);
    await checkGroup(page, "Next 7 days", "15", "€10,399.65");
    await page.clock.runFor(350);
    await page.clock.resume();
    await retry(page).waitFor();
    expect(await links(page).first().getAttribute("href")).toBe(before);
    expect(await sort.getAttribute("aria-busy")).toBeNull();
    expect(await sort.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(page.url()).toBe(url);
    await retry(page).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("sort") === "amount.desc");
    expect(await table.locator('th[aria-sort="descending"]').textContent()).toBe("Gross");
    expect(await retry(page).count()).toBe(0);
    await checkGroup(page, "Next 7 days", "15", "€10,399.65");
  }));

test(
  "group by kind or person, then sort the ungrouped ledger and reveal its hidden sort column",
  () =>
    example("", 1440, async (page) => {
      await button(page, "Group: Due date").click();
      await page.getByRole("menuitemradio", { name: "Receipt type" }).click();
      await checkGroup(page, "Credit note", "13", "€8,148.10");
      await checkGroup(page, "Invoice", "99", "€85,319.15");
      await button(page, "Group: Receipt type").click();
      await page.getByRole("menuitemradio", { name: "Counterparty" }).click();
      await checkGroup(page, "Cherry family", "9", "€4,437");
      await checkGroup(page, "Clara Brandt", "9", "€17,208");
      await button(page, "Group: Counterparty").click();
      await page.getByRole("menuitemradio", { name: "No groups" }).click();
      await page.getByRole("columnheader", { name: /Gross/ }).getByRole("link").click();
      await receipt(page, "IN-2026-1739").waitFor();
      expect(await links(page).first().getAttribute("href")).toBe("#/receipts/IN-2026-1739");
      expect(await page.locator("[data-group][data-virtual-index]:visible").count()).toBe(0);
      await button(page, "Columns").click();
      await page.getByRole("checkbox", { name: "Gross" }).uncheck();
      await button(page, "Done").click();
      expect(await headers(page)).not.toContain("Gross");
      await button(page, "Show sorted column Gross").click();
      expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Gross");
      expect(await storedCookie(page, "k2_table_layouts")).toBeUndefined();
    }),
  15000,
);

for (const width of [320, 390, 700]) {
  test(
    `one tap opens grouping beside search and the result count at ${width} px`,
    () =>
      example("", width, async (page) => {
        const filter = button(page, "Filter");
        const total = count(page, "112 receipts");
        const grouping = button(page, "Group: Due date");
        await grouping.waitFor();
        const [input, funnel, number, choice] = await Promise.all(
          [page.getByRole("searchbox"), filter, total, grouping].map((target) => target.boundingBox()),
        );
        if (!input || !funnel || !number || !choice) throw new Error("Missing receipt list control");
        expect(input.width).toBeGreaterThan(50);
        expect(input.x + input.width).toBeLessThanOrEqual(funnel.x);
        expect(funnel.x + funnel.width).toBeLessThanOrEqual(number.x);
        expect(number.x + number.width).toBeLessThanOrEqual(choice.x);
        expect(choice.x + choice.width).toBeLessThanOrEqual(width);
        expect(Math.abs(input.y + input.height / 2 - choice.y - choice.height / 2)).toBeLessThan(2);
        for (const control of [filter, grouping]) {
          expect(
            await control.evaluate((target) => {
              const rect = target.getBoundingClientRect();
              const x = rect.x + rect.width / 2;
              const y = rect.y + rect.height / 2;
              return [-21, 21].every(
                (d) => target.contains(document.elementFromPoint(x + d, y)) && target.contains(document.elementFromPoint(x, y + d)),
              );
            }),
          ).toBe(true);
        }
        await grouping.tap();
        await page.getByRole("menuitemradio", { name: "No groups" }).tap();
        await button(page, "Group by").waitFor();
        expect(new URL(page.url()).searchParams.get("group")).toBe("none");
        await page.getByRole("searchbox").fill("Falk");
        await count(page, "10 of 112").waitFor();
        await settled(page);
        expect(await page.getByRole("searchbox").evaluate((field) => field.clientWidth >= field.scrollWidth)).toBe(true);
        await button(page, "Group by").tap();
        await page.getByRole("menuitemradio", { name: "Due date" }).tap();
        await checkGroup(page, "Later", "8", "€10,228");
        expect(await page.getByRole("searchbox").inputValue()).toBe("Falk");
      }),
    20000,
  );
}

test(
  "the phone sheet and the tablet headings share grouping and sort order",
  () =>
    example("", 390, async (page) => {
      await button(page, "Filter").tap();
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("button", { name: /Group/ }).tap();
      await sheet.getByRole("option", { name: "No groups" }).tap();
      await button(page, "Back").tap();
      await sheet.getByRole("button", { name: /Sort/ }).tap();
      await sheet.getByRole("option", { name: "Gross ↓" }).tap();
      await button(page, "Show 112 receipts").tap();
      await sheet.waitFor({ state: "hidden" });
      await receipt(page, "IN-2026-1739").waitFor();
      expect(await links(page).first().getAttribute("href")).toBe("#/receipts/IN-2026-1739");
      await page.setViewportSize({ width: 700, height: 720 });
      await settled(page);
      expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Gross");
      expect(new URL(page.url()).searchParams.get("group")).toBe("none");
      expect(await count(page, "112 receipts").count()).toBe(1);
      await button(page, "Columns").waitFor({ state: "visible" });
    }),
  15000,
);

test(
  "the paging scene loads through the final receipt while keeping only a window in the DOM",
  () =>
    example("paging", 1440, async (page) => {
      const view = viewport(page, 1440);
      await receipt(page, "IN-2026-1824").waitFor();
      await checkGroup(page, "Next 7 days", "15", "€10,399.65");
      for (const id of ["IN-2026-1806", "IN-2026-1788", "IN-2026-1770", "IN-2026-1752", "IN-2026-1731"]) {
        await view.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await receipt(page, id).waitFor();
      }
      await checkGroup(page, "Later", "90", "€76,068.70");
      expect(await links(page).count()).toBeLessThan(112);
      expect(await receipt(page, "IN-2026-1840").count()).toBe(0);
      expect(await view.locator("[data-more]").count()).toBe(0);
      await page.getByRole("searchbox").fill("Invoice");
      await count(page, "99 of 112").waitFor();
      await settled(page);
      expect(await view.evaluate((element) => element.scrollTop)).toBe(0);
      expect(await links(page).first().getAttribute("href")).toBe("#/receipts/IN-2026-1840");
    }),
  20000,
);

test(
  "a new search cancels a retry without moving focus or appending stale receipts",
  () =>
    example("pageError", 1440, async (page) => {
      await retry(page).waitFor();
      await page.clock.install({ time: new Date("2026-12-20T12:00:00Z") });
      await page.clock.pauseAt(new Date("2026-12-20T12:00:01Z"));
      await retry(page).press("Enter");
      await page.locator('tr[data-more][aria-busy="true"]').waitFor();
      expect(await receipt(page, "IN-2026-1823").count()).toBe(1);
      const search = page.getByRole("searchbox");
      await search.fill("CN-2026-1729");
      await page.clock.runFor(1000);
      await count(page, "1 of 112").waitFor();
      await page.getByRole("status").getByText("1 receipt found").waitFor();
      expect(await links(page).count()).toBe(1);
      expect(await receipt(page, "CN-2026-1729").count()).toBe(1);
      expect(await retry(page).count()).toBe(0);
      expect(await search.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(new URL(page.url()).searchParams.get("q")).toBe("CN-2026-1729");
    }),
  15000,
);

// After "Back" from a receipt the list stands where the person left it (#6808). Beside the receipt it is narrower and some
// rows take two lines. On the way back the page gets shorter under a view near its end, and the browser pulls the offset
// up before the list knows its rows again.
type Seen = { at: number; end: number; rows: Record<string, number> };
/** The list now: its offset, how far that is from the end, and where the receipts that are whole in view stand. */
const seen = (page: Page): Promise<Seen> =>
  viewport(page, 1440).evaluate((view) => {
    const head = view.querySelector("thead");
    const top = Math.max(view.getBoundingClientRect().top, head?.getBoundingClientRect().bottom ?? 0);
    const rows: Record<string, number> = {};
    for (const link of view.querySelectorAll('a[href^="#/receipts/"]')) {
      const row = link.closest("tr")?.getBoundingClientRect();
      const bottom = Math.min(view.getBoundingClientRect().bottom, window.innerHeight);
      // free of the group's heading below the column heads
      if (row?.height && row.top >= top + 36 && row.bottom <= bottom) rows[link.getAttribute("href")!.slice(11)] = row.top;
    }
    return { at: view.scrollTop, end: view.scrollHeight - view.clientHeight - view.scrollTop, rows };
  });
const goTo = async (page: Page, place: { end: number } | { start: number }) => {
  await viewport(page, 1440).evaluate((view, place) => {
    view.scrollTop = "end" in place ? view.scrollHeight - view.clientHeight - place.end : place.start;
  }, place);
  await settled(page);
};
const open = async (page: Page, id: string) => {
  await receipt(page, id).click();
  await page.getByRole("region", { name: id, exact: true }).waitFor();
  await settled(page);
};
const goBack = async (page: Page, id: string) => {
  await page.goBack();
  await page.getByRole("region", { name: id, exact: true }).waitFor({ state: "hidden" });
  await settled(page);
};
/** Opens the first, a middle and the last receipt in view from each place, goes back, and returns those that moved. */
const moved = async (page: Page, places: readonly ({ end: number } | { start: number })[]) => {
  const out: string[] = [];
  for (const place of places)
    for (const which of [0, 0.5, 1]) {
      await goTo(page, place);
      const before = await seen(page);
      const ids = Object.keys(before.rows);
      const id = ids[Math.round(which * (ids.length - 1))]!;
      await open(page, id);
      const beside = await seen(page);
      await goBack(page, id);
      const after = await seen(page);
      const by = (after.rows[id] ?? Number.NaN) - before.rows[id]!;
      const note = `${JSON.stringify(place)} ${id}: ${before.rows[id]} -> ${beside.rows[id]} -> ${after.rows[id]}, offset ${before.at} -> ${beside.at} -> ${after.at}`;
      if (!(Math.abs(by) <= 1)) out.push(note);
    }
  return out;
};
const loadAll = async (page: Page) => {
  // a page can bring the next one with it, so the last receipt says when all are there
  for (let pages = 0; pages < 6 && (await receipt(page, "CN-2026-1729").count()) === 0; pages++) await goTo(page, { end: 0 });
  await receipt(page, "CN-2026-1729").waitFor();
  await settled(page);
};

test(
  "back from a receipt, the list with all its rows stands where it stood, from its end to its start",
  () =>
    example(
      "",
      1440,
      async (page) => {
        await loadAll(page);
        const ends = [0, 20, 60, 200, 600].map((end) => ({ end }));
        expect(await moved(page, [...ends, { start: 2000 }, { start: 100 }, { start: 0 }])).toEqual([]);
      },
      "at once",
    ),
  90000,
);

test(
  "back from a receipt, a list whose next page still loads stands where it stood, also with a folded group",
  () =>
    example(
      "",
      1440,
      async (page) => {
        const ends = [0, 20, 60, 200].map((end) => ({ end }));
        expect(await moved(page, ends)).toEqual([]);
        await goTo(page, { start: 0 });
        await button(page, "Today").press("Space");
        await settled(page);
        expect(await moved(page, ends)).toEqual([]);
        // the page comes at last: what is in view stays
        await goTo(page, { end: 0 });
        const before = await seen(page);
        const id = Object.keys(before.rows).at(-1)!;
        await page.evaluate(() => window.__releasePages());
        await receipt(page, "IN-2026-1822").waitFor();
        await settled(page);
        expect(Math.abs((await seen(page)).rows[id]! - before.rows[id]!)).toBeLessThanOrEqual(1);
      },
      "held",
    ),
  90000,
);

test(
  "back from a receipt, a list that scrolls only a little stands where it stood",
  () =>
    example("", 1440, async (page) => {
      await page.setViewportSize({ width: 1440, height: 420 });
      await page.getByRole("searchbox").fill("Credit note");
      await count(page, "13 of 112").waitFor();
      await settled(page);
      expect(
        await moved(
          page,
          [0, 20, 60, 200].map((end) => ({ end })),
        ),
      ).toEqual([]);
    }),
  90000,
);

test(
  "back from a receipt, the list keeps what the person did beside it",
  () =>
    example(
      "",
      1440,
      async (page) => {
        await loadAll(page);
        // a scroll beside the open receipt, with its row in view and far out of it
        const moved: string[] = [];
        for (const by of [-150, -900, 1200]) {
          await goTo(page, { end: 1500 });
          const id = Object.keys((await seen(page)).rows).at(4)!;
          await open(page, id);
          await hoverInPlace(viewport(page, 1440));
          await settled(page);
          const from = (await seen(page)).at;
          await page.mouse.wheel(0, by);
          // WebKit scrolls a while after the wheel turned
          await page.waitForFunction(([view, to]) => view instanceof Element && Math.abs(view.scrollTop - Number(to)) <= 1, [
            await viewport(page, 1440).elementHandle(),
            from + by,
          ] as const);
          await settled(page);
          const beside = await seen(page);
          await goBack(page, id);
          const after = await seen(page);
          // With its own row out of view, the list holds the one at the top of the view. That one and the next can stand under
          // the headings and take one line less now.
          const inView = id in beside.rows;
          const row = inView ? id : Object.keys(beside.rows)[1]!;
          const note = `${by}, ${row}: ${beside.rows[row]} -> ${after.rows[row]}, offset ${beside.at} -> ${after.at}`;
          if (!(Math.abs(after.rows[row]! - beside.rows[row]!) <= (inView ? 1 : 24))) moved.push(note);
        }
        expect(moved).toEqual([]);
        // scrolled to the end beside the receipt: the list stands at its end, as the rows in view need less room now
        await goTo(page, { end: 1500 });
        const id = Object.keys((await seen(page)).rows).at(4)!;
        await open(page, id);
        await goTo(page, { end: 0 });
        await goBack(page, id);
        const end = await seen(page);
        expect(Math.round(end.end)).toBe(0);
        // the next receipt, opened from there
        await goTo(page, { end: 300 });
        const ids = Object.keys((await seen(page)).rows);
        await open(page, ids[1]!);
        await goTo(page, { end: 700 });
        const next = Object.keys((await seen(page)).rows).at(-2)!;
        await open(page, next);
        const beside = await seen(page);
        await page.goBack();
        await page.goBack();
        await page.getByRole("region", { name: ids[1]!, exact: true }).waitFor({ state: "hidden" });
        await page.getByRole("region", { name: next, exact: true }).waitFor({ state: "hidden" });
        await settled(page);
        const after = await seen(page);
        expect(Math.abs(after.rows[next]! - beside.rows[next]!)).toBeLessThanOrEqual(1);
      },
      "at once",
    ),
  90000,
);

// The narrow page scrolls as a whole. WebKit forgets the offset of the column meanwhile, so there the wide page starts at
// its top again.
test.skipIf(browserName === "webkit")(
  "a window that gets narrow and wide again leaves the receipts where they stood, also with tiles above them that wrap",
  () =>
    example(
      "",
      1440,
      async (page) => {
        await loadAll(page);
        const out: string[] = [];
        for (const tiles of [false, true]) {
          if (tiles)
            await viewport(page, 1440).evaluate((view) => {
              const style = document.createElement("style");
              style.textContent = ".tiles { flex: none; height: 88px; } @media (max-width: 1100px) { .tiles { height: 164px; } }";
              const box = document.createElement("div");
              box.className = "tiles";
              document.head.append(style);
              view.querySelector(".k2-table-scroll")!.before(box);
            });
          for (const place of [...[0, 10, 20, 40, 60, 200, 600].map((end) => ({ end })), { start: 2000 }, { start: 0 }]) {
            await goTo(page, place);
            const before = await seen(page);
            for (const width of [1000, 1440]) {
              await page.setViewportSize({ width, height: 700 });
              await settled(page);
            }
            const after = await seen(page);
            const by = Object.keys(before.rows).map((id) => (after.rows[id] ?? Number.NaN) - before.rows[id]!);
            if (!by.some((by) => Math.abs(by) <= 2) || by.some((by) => Math.abs(by) > 2))
              out.push(`${tiles} ${JSON.stringify(place)}: by ${by[0]}, offset ${before.at} -> ${after.at}`);
          }
        }
        expect(out).toEqual([]);
      },
      "at once",
    ),
  90000,
);

test.skipIf(browserName === "webkit")(
  "a window that gets narrow and wide again leaves a list near its start there, also when it stood far down before",
  () =>
    example(
      "",
      1440,
      async (page) => {
        await loadAll(page);
        const out: string[] = [];
        for (const start of [2000, 30, 2000, 60, 10]) {
          await goTo(page, { start });
          for (const width of [1000, 1440]) {
            await page.setViewportSize({ width, height: 700 });
            await settled(page);
          }
          const { at } = await seen(page);
          // the first rows are not held, so their heights in the narrow page can move them by a few pixels
          if (Math.abs(at - start) > 8) out.push(`${start} -> ${at}`);
        }
        expect(out).toEqual([]);
      },
      "at once",
    ),
  90000,
);

test(
  "rows that moved with a box above them stay there, whatever happens next",
  () =>
    example(
      "",
      1440,
      async (page) => {
        await loadAll(page);
        const out: string[] = [];
        const size = (width: number, height: number) => async () => {
          await page.setViewportSize({ width, height });
          await settled(page);
        };
        /** The box above the table gets this high, or comes new; with a transition its height changes over several frames. */
        const box = async (height: number, transition = "none") => {
          await viewport(page, 1440).evaluate(
            (view, [height, transition]) => {
              let box = view.querySelector<HTMLElement>("[data-box]");
              if (!box) {
                box = document.createElement("div");
                box.dataset.box = "";
                box.style.flex = "none";
                view.querySelector(".k2-table-scroll")!.before(box);
              }
              box.style.setProperty("transition", transition, "important");
              box.style.height = `${height}px`;
            },
            [height, transition] as const,
          );
          await settled(page);
        };
        for (const [from, to, transition] of [
          [0, 76, "none"],
          [76, 20, "none"],
          [20, 96, "none"],
          [20, 96, "height 100ms linear"],
        ] as const)
          for (const place of [{ start: 2000 }, { end: 300 }, { end: 0 }]) {
            for (const step of ["a receipt and Back", "a lower window", "a wider window"]) {
              if (from > 0) await box(from);
              else await viewport(page, 1440).evaluate((view) => view.querySelector("[data-box]")?.remove());
              await goTo(page, place);
              await box(to, transition);
              const before = await seen(page);
              const id = Object.keys(before.rows)[2]!;
              if (step === "a receipt and Back") {
                await open(page, id);
                await goBack(page, id);
              } else if (step === "a lower window") await size(1440, 690)();
              else await size(1500, 700)();
              const after = await seen(page);
              const by = after.rows[id]! - before.rows[id]!;
              // a lower window at the end of the list leaves its rows too
              if (!(Math.abs(by) <= 1))
                out.push(
                  `${from} -> ${to} (${transition}), ${JSON.stringify(place)}, ${step}: by ${by}, offset ${before.at} -> ${after.at}`,
                );
              await size(1440, 700)();
            }
          }
        expect(out).toEqual([]);
      },
      "at once",
    ),
  90000,
);

// The next page can come in any frame around "Back", also right after the browser has pulled the offset up and before the
// list has measured its rows. The steps run in the page, so each one is a counted number of frames after the other.
for (const late of [1, 2])
  test(`back from a receipt, the list stands where it stood when the next page comes ${late} frames later`, () =>
    example(
      "sticky",
      1440,
      async (page) => {
        // the closed group leaves so few rows that the list stands at its end
        await goTo(page, { start: 350 });
        await button(page, "Today").press("Space");
        await settled(page);
        const link = receipt(page, "IN-2026-1832");
        await link.focus();
        await settled(page);
        const before = (await seen(page)).rows["IN-2026-1832"];
        expect((await seen(page)).end).toBeLessThanOrEqual(1);
        await link.evaluate(async (link: HTMLElement, late) => {
          const frames = async (count: number) => {
            for (let frame = 0; frame < count; frame++) await new Promise((next) => requestAnimationFrame(next));
          };
          link.click();
          await frames(2);
          history.back();
          await frames(late);
          window.__releasePages();
        }, late);
        await receipt(page, "IN-2026-1822").waitFor();
        await page.getByRole("region", { name: "IN-2026-1832", exact: true }).waitFor({ state: "hidden" });
        await settled(page);
        expect((await seen(page)).rows["IN-2026-1832"]).toBe(before);
      },
      "held",
    ));
