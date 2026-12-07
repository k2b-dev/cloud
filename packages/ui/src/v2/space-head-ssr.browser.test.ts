import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-space-head.client";
import { measureV2Layout } from "./testing";

// A space's list head (W3, #4671; test/v2-space-head.fixture.tsx): tabs of views, a search, people, the space's "…" and
// the primary. In a head the open tab and the primary never give way, and the page the server sends is the page the
// browser keeps: the same controls in sight, nothing over the bar's edge, before and after it comes alive.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; } .case { position: relative; height: 400px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let server: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-space-head-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-space-head.server.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  server = render();
  [client, browser] = await Promise.all([bundleV2Entry("v2-space-head.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/** The page as the server sent it; with `live` hydrated. */
const withPage = async (width: number, live: boolean, run: (page: Page) => Promise<void>, extra = "") => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<style>${css}</style><style>${testCss} ${extra}</style></head><body class="k2-ui" data-k2-host-navigation><div id="root">${server.html}</div></body></html>`,
    );
    if (live) {
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
    }
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** What the list's head shows: the pane's width, the tabs and controls in sight, and what lies over the bar's edges. */
const look = (page: Page, which: string) =>
  page.evaluate((which) => {
    const pane = document.querySelector<HTMLElement>(`[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"]`)!;
    const bar = pane.querySelector<HTMLElement>(':scope > [data-slot="head"] > .k2-bar')!;
    const box = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    const left = box.left + Number.parseFloat(style.paddingLeft);
    const right = box.right - Number.parseFloat(style.paddingRight);
    // in sight: shown, not cut away by a box that clips it (a part the end's line let go wraps below it), and not
    // covered at its middle (the menu that the end's last piece covers)
    const inSight = (element: HTMLElement) => {
      const own = element.getBoundingClientRect();
      if (!element.checkVisibility({ visibilityProperty: true }) || own.width < 1) return false;
      for (let around = element.parentElement; around && around !== document.body; around = around.parentElement) {
        const clip = getComputedStyle(around);
        if (clip.overflowX === "visible" && clip.overflowY === "visible") continue;
        const edge = around.getBoundingClientRect();
        if (Math.min(own.right, edge.right) - Math.max(own.left, edge.left) < 1) return false;
        if (Math.min(own.bottom, edge.bottom) - Math.max(own.top, edge.top) < 1) return false;
      }
      const top = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, own.left + own.width / 2)), own.top + own.height / 2);
      return top !== null && (element === top || element.contains(top));
    };
    const name = (element: HTMLElement) => (element.getAttribute("aria-label") || element.textContent || "").trim();
    const controls = [...bar.querySelectorAll<HTMLElement>(".k2-tab, .k2-btn, .k2-chip, .k2-input, .k2-avs, .k2-fbar-results")].filter(
      inSight,
    );
    return {
      pane: Math.round(pane.getBoundingClientRect().width),
      // the head's block: its toolbar in the head's row (`line`) or in a row of its own
      block: pane.querySelector(':scope > [data-slot="head"]')?.getAttribute("data-block") ?? null,
      height: Math.round(box.height),
      tabs: [...bar.querySelectorAll<HTMLElement>(".k2-tab")].filter(inSight).map(name),
      current: [...bar.querySelectorAll<HTMLElement>('.k2-tab[aria-current="page"], .k2-tab[aria-selected="true"]')].some(inSight),
      // the open tab whole: its words and its line (the tab's bottom edge) inside every box that clips it, and its
      // words on its one line, not wrapped out of it
      open: [...bar.querySelectorAll<HTMLElement>('.k2-tab[aria-current="page"]')].some((tab) => {
        const own = tab.getBoundingClientRect();
        if (!inSight(tab) || tab.scrollWidth > tab.clientWidth + 0.5) return false;
        for (let around = tab.parentElement; around && around !== document.body; around = around.parentElement) {
          const clip = getComputedStyle(around);
          if (clip.overflowX === "visible" && clip.overflowY === "visible") continue;
          const edge = around.getBoundingClientRect();
          if (own.left < edge.left - 0.5 || own.right > edge.right + 0.5 || own.top < edge.top - 0.5 || own.bottom > edge.bottom + 1.5)
            return false;
        }
        return true;
      }),
      shown: controls.map(name),
      // a control whose box reaches over the content edges of its row by more than half a pixel: the head's row, or the
      // status row under the head's line where the toolbar stands in a pane under 480 px (#5898)
      over: controls
        .filter((element) => {
          const own = element.getBoundingClientRect();
          const row = element.closest<HTMLElement>('[data-slot="status"] > *');
          const under = row !== null && row.getBoundingClientRect().top >= box.bottom - 0.5;
          const edge = under ? row.getBoundingClientRect() : box;
          const ownStyle = under ? getComputedStyle(row) : style;
          const rowLeft = under ? edge.left + Number.parseFloat(ownStyle.paddingLeft) : left;
          const rowRight = under ? edge.right - Number.parseFloat(ownStyle.paddingRight) : right;
          return own.right > rowRight + 0.5 || own.left < rowLeft - 0.5;
        })
        .map((element) => `${name(element)} ${Math.round(element.getBoundingClientRect().right - right)}`),
    };
  }, which);

/** Whether the live head folded: buttons of its end into "…", or tabs into "Mehr". */
const folded = (page: Page, which: string) =>
  page.evaluate(
    (which) =>
      document.querySelectorAll(`[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"] > [data-slot="head"] [data-k2-folded]`)
        .length > 0 ||
      [
        ...document.querySelectorAll(`[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"] > [data-slot="head"] .k2-tab`),
      ].some((tab) => tab.textContent?.startsWith("Mehr") && (tab as HTMLElement).checkVisibility()),
    which,
  );

// "item400": W3's measure, a list pane of 400 px beside the open item at 1024 px (the box narrowed by what the list
// has over 400 px with the item beside it at that width)
const cases = [
  { width: 390, which: "list", extra: "" },
  { width: 1024, which: "list", extra: "" },
  { width: 1024, which: "item", extra: "" },
  { width: 1024, which: "item", extra: '.case[data-case="item"] { width: 802px; }', pane: 400 },
  { width: 1440, which: "list", extra: "" },
  { width: 1440, which: "item", extra: "" },
  { width: 1920, which: "item", extra: "" },
  // RV5921c: from 560 px of pane the quick filter's floor comes in; in panes of 560 to 576 and of 640 to 700 px the
  // people beside it once wrapped the open tab out of sight on the server's page; from 950 px the server's page shows
  // them again (live from 956 in WebKit, 1002 in Chromium). The list pane beside the item is half of the box without
  // 252 px.
  ...[559, 560, 564, 568, 569, 570, 640, 670, 700, 948, 1008].map((pane) => ({
    width: Math.max(1440, 2 * pane + 252),
    which: "item",
    extra: `.case[data-case="item"] { width: ${2 * pane + 252}px; }`,
    pane,
  })),
];
/** The quiet toolbar's parts that the server's page shows as the live one: the filter and the quick filter. */
const quietParts = ["Filter", "2 überfällig"];
for (const { width, which, extra, pane } of cases)
  test(`${width} px, ${which}${pane ? ` in ${pane} px` : ""}: the open tab and the primary stay and nothing lies over the edge, on the server's page and live`, async () => {
    let sent: Awaited<ReturnType<typeof look>> | undefined;
    await withPage(
      width,
      false,
      async (page) => {
        sent = await look(page, which);
        // the server's page keeps the v2 rules for its tabs too: none cuts its words (RV5921b: at 390 px the tabs before
        // the open one narrowed and cut "Personen", "Allgemein"; beside an item the words of a narrowed "Liste" showed
        // under its line). The quiet toolbar's parts the live fold moves into the "…" are #4697's.
        const tabs = { root: `[data-case="${which}"]`, controls: '[data-slot="head"] .k2-tab' };
        expect((await measureV2Layout(page, tabs)).problems).toEqual([]);
      },
      extra,
    );
    await withPage(
      width,
      true,
      async (page) => {
        const live = await look(page, which);
        if (pane) expect(live.pane).toBe(pane);
        for (const [side, head] of [
          ["server", sent!],
          ["live", live],
        ] as const) {
          expect(head.over).toEqual([]);
          // the open tab and its line are whole on the first paint and live, on every width (the server's page once
          // showed "Liste" alone beside an item, the open "Tabelle" cut, and then jumped to "Tabelle · Mehr +3")
          expect({ side, open: head.open, tabs: head.tabs }).toMatchObject({ side, open: true });
          // on the phone the floating button stands for the primary (`floats`)
          if (width >= 768) expect(head.shown.some((name) => name.includes("Neue Aufgabe"))).toBe(true);
        }
        expect(live.current).toBe(true);
        // one "Filter" in sight on every width (W3: two side by side at 390); beside an item in a pane of 400 px it
        // stands in a row of its own (#5898), no longer in "…"
        expect(live.shown.filter((shown) => shown === "Filter").length).toBe(1);
        // nothing lies over anything, no control is cut (W3: "Ansicht" over the count at 1440 beside an item)
        expect((await measureV2Layout(page, { root: `[data-case="${which}"]` })).problems).toEqual([]);
        // The order of giving way (coordinator 29.11.): "+ Filter" to its symbol; the order and the grouping into
        // "Ansicht"; the head's buttons and people into "…"; the other tabs into "Mehr"; then the count; then "Ansicht"
        // or the quick filter into "…"; the filter's symbol last, only where the open tab or the primary would fall
        // otherwise. So the count stays wherever a tab still gives way, and "Ansicht" stays in reach beside the filter.
        // The quick filter stands first and leaves last (at 1440 beside an item, a pane of 594 px, it once wrapped out
        // of sight and inert). In a pane of 480 to 560 px (1024 beside an item: the open tab, "Mehr", the filter's
        // symbol and the end fill the row) the head's "…" offers it (#5921).
        const quick = live.shown.includes("2 überfällig");
        const band = live.pane >= 480 && live.pane < 560;
        expect({ quick, shown: live.shown }).toMatchObject({ quick: !band });
        if (!quick) {
          await page.locator(`[data-case="${which}"] [aria-label="Space-Menü"]`).click();
          await page.getByRole("menuitemcheckbox", { name: "2 überfällig" }).waitFor({ state: "visible" });
          await page.keyboard.press("Escape");
        }
        await settled(page);
        // a quick filter that is pressed is a button, and draws no frame of the browser's (it drew 2 px outset)
        expect(
          await page.evaluate(
            (which) => getComputedStyle(document.querySelector(`[data-case="${which}"] .k2-fbar-quick .k2-chip`)!).borderTopStyle,
            which,
          ),
        ).toBe("none");
        const count = live.shown.includes("41 offen");
        const view = live.shown.includes("Ansicht") || live.shown.includes("Fällig ↑");
        if (pane === 400) {
          // a pane under 480 px of a wide window: the quiet bar is a status row under the head's line, as on the phone,
          // where a selection takes its place (#5898); the head keeps its row (K1 beside the item), count and order show
          expect([count, view, live.block, live.height]).toEqual([true, true, "line", 49]);
          // as in the phone's own line: the row's first part (the quick filter) starts on the pane's edge, where the
          // rows' symbols start, and the filter stands at the row's end (one edge for the pane, not the filter's
          // symbol before the row's words)
          const edges = await page.evaluate((which) => {
            const pane = document.querySelector<HTMLElement>(`[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"]`)!;
            const left = (selector: string) => pane.querySelector(selector)!.getBoundingClientRect().left;
            return {
              first: Math.round(left(".k2-fbar-quick")),
              symbol: Math.round(left(".k2-row-lead")),
              filter: left(".k2-fbar-add") > pane.querySelector(".k2-fbar-results")!.getBoundingClientRect().right,
            };
          }, which);
          expect({ ...edges, onEdge: Math.abs(edges.first - edges.symbol) <= 1 }).toMatchObject({ onEdge: true, filter: true });
          // what wrapped out of sight starts below the end's cut: none of it stands in the rings' room under the line,
          // where it covered the status row's own line (a white strip over it)
          const bleeds = await page.evaluate((which) => {
            const tail = document.querySelector<HTMLElement>(
              `[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"] .k2-fbar-tail`,
            )!;
            const box = tail.getBoundingClientRect();
            const inner = box.bottom - Number.parseFloat(getComputedStyle(tail).paddingBottom);
            // the order and the grouping stand in the line through `.k2-order` of `display: contents`
            return [...tail.querySelectorAll(":scope > *, :scope > .k2-order > *")]
              .map((part) => [part.className, part.getBoundingClientRect()] as const)
              .filter(([, own]) => own.width > 0 && own.top >= inner - 0.5 && own.top < box.bottom - 0.5)
              .map(([name, own]) => `${name} ${Math.round(own.top - inner)}`);
          }, which);
          expect(bleeds).toEqual([]);
        } else if (width === 390) {
          // the phone: the quiet bar takes its own line under the tabs, "Filter · 41 offen · Fällig ↑ · …" (mockup)
          expect([count, live.shown.includes("Fällig ↑"), live.block, live.height > 80]).toEqual([true, true, "line", true]);
          // one line: the words of the chip, the count and the order share their middle (the count stood 10 px over it)
          const middles = await page.evaluate((which) => {
            const tail = document.querySelector(`[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"] .k2-fbar-tail`)!;
            const middle = (element: Element) => {
              const words = document.createRange();
              words.selectNodeContents(element);
              const box = words.getBoundingClientRect();
              return Math.round((box.top + box.height / 2) * 2) / 2;
            };
            const order = [...tail.querySelectorAll(".k2-btn")].find((button) => button.textContent?.includes("Fällig"))!;
            return {
              chip: middle(tail.querySelector(".k2-chip-text")!),
              count: middle(tail.querySelector(".k2-fbar-results")!),
              order: middle(order.querySelector(".k2-btn-label") ?? order),
            };
          }, which);
          const spread = Math.max(...Object.values(middles)) - Math.min(...Object.values(middles));
          expect({ middles, apart: spread <= 1 }).toMatchObject({ apart: true });
        } else if (pane === undefined) {
          // (a pane of a width of its own, RV5921c's cases, steps as the fold measures it; the checks above and below hold)
          expect(view).toBe(true);
          // the count gives way only once every other tab has (1440 beside an item: "Tabelle, Mehr+3, Filter")
          if (!count) expect(live.tabs).toEqual(["Tabelle", "Mehr+3"]);
          if (width === 1440 && which === "list") expect(count).toBe(true);
        }
        // The filter and the quick filter on the server's page are the live ones on every width (#5921: the quick
        // filter came in after the first paint at 1024, 1440 and 1920 beside an item and in the list at 1024).
        const quietOf = (shown: string[]) => shown.filter((name) => quietParts.includes(name));
        expect(quietOf(sent!.shown)).toEqual(quietOf(live.shown));
        // Where nothing folds, the whole head is the live one. Where it folds, the server still shows its tabs, its
        // buttons and the count as they stand unfolded until the page is alive: that is bar-fold's measure, on main
        // too, and #4697 folds them before the first paint. The head's block and height are the server's everywhere.
        expect([sent!.block, sent!.height]).toEqual([live.block, live.height]);
        if (!(await folded(page, which))) expect(sent).toEqual(live);
      },
      extra,
    );
  });

/** Opens the head's "…" of a case by keyboard and moves to the entry of the quick filter. */
const toQuickEntry = async (page: Page, which: string) => {
  await page.locator(`[data-case="${which}"] [aria-label="Space-Menü"]`).focus();
  await page.keyboard.press("Enter");
  const entry = page.getByRole("menu").locator('.k2-mi:has-text("2 überfällig")');
  await entry.waitFor({ state: "visible" });
  for (let step = 0; step < 8 && !(await entry.evaluate((own) => own === document.activeElement)); step++)
    await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => document.activeElement?.textContent?.includes("2 überfällig") === true);
  return entry;
};
const quickState = (page: Page, which: string) =>
  page.evaluate((which) => {
    const chip = document.querySelector(`[data-case="${which}"] .k2-fbar-quick .k2-chip`)!;
    return { pressed: chip.getAttribute("aria-pressed"), current: chip.getAttribute("aria-current") };
  }, which);

// The quick filter that the head's "…" offers (1024 beside an item, a pane of 511 px) keeps its state there (RV5921):
// pressed by keyboard in the "…", the chip is on, and the entry, opened again, is ticked; pressed again, both are off.
test("1024 px beside an item: the quick filter in the head's '…' is pressed by keyboard and the '…' shows its state", () =>
  withPage(1024, true, async (page) => {
    expect(await quickState(page, "item")).toEqual({ pressed: "false", current: null });
    for (const on of [true, false]) {
      const entry = await toQuickEntry(page, "item");
      expect(await entry.getAttribute("role")).toBe("menuitemcheckbox");
      expect(await entry.getAttribute("aria-checked")).toBe(String(!on));
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        ([which, on]) =>
          document.querySelector(`[data-case="${which}"] .k2-fbar-quick .k2-chip`)?.getAttribute("aria-pressed") === String(on),
        ["item", on] as const,
      );
      await page.keyboard.press("Escape");
      await settled(page);
      const again = await toQuickEntry(page, "item");
      expect(await again.getAttribute("aria-checked")).toBe(String(on));
      await page.keyboard.press("Escape");
      await settled(page);
    }
  }));

// A quick filter that is a link keeps its state in the "…" (RV5921): the chip that is on is the current link
// (`aria-current`), and its entry the page's entry, still a link that goes where the chip goes.
for (const which of ["link-on", "link-off"] as const)
  test(`1024 px beside an item, a quick filter that is a link (${which === "link-on" ? "on" : "off"}): its entry in the '…' says so and leads where it leads`, () =>
    withPage(1024, true, async (page) => {
      const on = which === "link-on";
      expect(await quickState(page, which)).toEqual({ pressed: null, current: on ? "true" : null });
      const entry = await toQuickEntry(page, which);
      expect([await entry.getAttribute("role"), await entry.getAttribute("href"), await entry.getAttribute("aria-current")]).toEqual([
        "menuitem",
        "#overdue",
        on ? "page" : null,
      ]);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => location.hash === "#overdue");
      await settled(page);
    }));

// Under 480 px of pane (449 and 479.5) the quick filter stands in the status row, on the server's page as live; pressed
// by keyboard it is on, and nothing in the row moves.
for (const [pane, box] of [
  [449, 901],
  [479.5, 962],
] as const)
  test(`1024 px beside an item, a pane of ${pane} px: the quick filter in the status row is the server's and is pressed by keyboard in place`, async () => {
    const extra = `.case[data-case="item"] { width: ${box}px; }`;
    let sent: Awaited<ReturnType<typeof look>> | undefined;
    await withPage(
      1024,
      false,
      async (page) => {
        sent = await look(page, "item");
      },
      extra,
    );
    await withPage(
      1024,
      true,
      async (page) => {
        const live = await look(page, "item");
        const exact = await page.evaluate(
          () => document.querySelector(`[data-case="item"] [data-k2-part="Pane"][aria-label="Aufgaben"]`)!.getBoundingClientRect().width,
        );
        expect(exact).toBe(pane);
        expect(live.shown.filter((name) => quietParts.includes(name))).toEqual(sent!.shown.filter((name) => quietParts.includes(name)));
        expect(live.shown).toContain("2 überfällig");
        const chip = page.locator('[data-case="item"] .k2-fbar-quick .k2-chip');
        const where = () =>
          page.evaluate(() =>
            [...document.querySelectorAll('[data-case="item"] .k2-fbar-tail > *')].map((part) => {
              const own = part.getBoundingClientRect();
              return [Math.round(own.left), Math.round(own.top), Math.round(own.width)];
            }),
          );
        const before = await where();
        await chip.focus();
        await page.keyboard.press("Space");
        await page.waitForFunction(
          () => document.querySelector('[data-case="item"] .k2-fbar-quick .k2-chip')?.getAttribute("aria-pressed") === "true",
        );
        await settled(page);
        expect(await where()).toEqual(before);
        expect(await chip.evaluate((own) => own === document.activeElement)).toBe(true);
      },
      extra,
    );
  });

// The rules for a quiet toolbar with a quick filter are keyed to it (RV5921b): beside an item in a pane of 520 px (a
// window of 1100 px, the cases' box 1043 px) the other heads stand as before them. A notes list (two views, no end, a
// quiet toolbar without a quick filter, as Notebooks shows it) keeps its count and its order, its toolbar is contained
// on the server's page and its tabs keep their width; a head of one view with people and no toolbar keeps its people;
// and in the space's head a person in a button is a control, never hidden as people.
const pane520 = (which: string) => `.case[data-case="${which}"] { width: 1043px; } .case:not([data-case="${which}"]) { display: none; }`;
/** The server's page of a case: what its head shows, its tabs' widths and whether its quiet toolbar is contained. */
const sentOf = async (which: string) => {
  let sent: { head: Awaited<ReturnType<typeof look>>; widths: number[]; contain: string; assignee: string | null } | undefined;
  await withPage(
    1100,
    false,
    async (page) => {
      const head = await look(page, which);
      const parts = await page.evaluate((which) => {
        const pane = document.querySelector(`[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"]`)!;
        const toolbar = pane.querySelector('[data-slot="head"] .k2-fbar');
        const assignee = pane.querySelector('[data-slot="head"] .k2-bar-end button .k2-av');
        return {
          widths: [...pane.querySelectorAll('[data-slot="head"] .k2-tabs > .k2-tab')].map((tab) =>
            Math.round(tab.getBoundingClientRect().width),
          ),
          contain: toolbar ? getComputedStyle(toolbar).contain : "",
          assignee: assignee ? getComputedStyle(assignee).display : null,
        };
      }, which);
      sent = { head, ...parts };
    },
    pane520(which),
  );
  return sent!;
};
const tabWidths = (page: Page, which: string) =>
  page.evaluate(
    (which) =>
      [
        ...document.querySelectorAll(
          `[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"] > [data-slot="head"] .k2-tabs > .k2-tab`,
        ),
      ].map((tab) => Math.round(tab.getBoundingClientRect().width)),
    which,
  );

test("a pane of 520 px, a notes list without a quick filter: its count and its order stay, and the server's page lays it out as before", async () => {
  const sent = await sentOf("notes");
  await withPage(
    1100,
    true,
    async (page) => {
      const live = await look(page, "notes");
      expect(live.pane).toBe(520);
      // the band of 480 to 560 px took the count, the order and the grouping out of every quiet toolbar (RV5921b)
      expect(live.shown).toEqual(expect.arrayContaining(["Filter", "41 offen", "Fällig ↑"]));
      expect(live.over).toEqual([]);
      // the server's floor is for the quick filter only: this toolbar stays contained, and its tabs, which fit, are as
      // wide as live (the tabs before the open one narrow only where they have no room)
      expect(sent.contain).not.toBe("none");
      expect(sent.widths).toEqual(await tabWidths(page, "notes"));
      expect([sent.head.tabs, sent.head.open]).toEqual([live.tabs, true]);
    },
    pane520("notes"),
  );
});

test("a pane of 520 px, a head of one view with people and no toolbar: its people stay, on the server's page and live", async () => {
  const sent = await sentOf("people");
  await withPage(
    1100,
    true,
    async (page) => {
      const live = await look(page, "people");
      expect(live.pane).toBe(520);
      expect({ sent: sent.head.shown, live: live.shown }).toEqual({ sent: ["Übersicht", "Mitglieder"], live: ["Übersicht", "Mitglieder"] });
    },
    pane520("people"),
  );
});

test("a pane of 520 px, the space's head with a person in a button: the button keeps its face on the server's page", async () => {
  const sent = await sentOf("assignee");
  // the people of the head leave it (a head of tabs with a quick filter under 560 px), the person in the button stays
  expect(sent.assignee).not.toBe("none");
  expect(sent.head.shown).not.toContain("Mitglieder");
  expect(sent.head.open).toBe(true);
});
