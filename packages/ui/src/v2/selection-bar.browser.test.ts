import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-selection-bar.client";
import { describeV2Page, measureV2Layout } from "./testing";

// The floating bar of what is chosen (approved mockup cloud-dev/selection-bar, test/v2-selection-bar.client.tsx): its
// place and shape, nothing moves when it comes, the views and filters rest, the overflow by the pane's width, the
// keys, the one bar beside a save bar, a failure, and the phone.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-selection-bar.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** `before`: the fixture's settings on `window` before it mounts (`__selNested`, `__selHead`, `__selStart`). */
type Before = {
  __selNested?: boolean;
  __selSplit?: boolean;
  __selDeep?: "split" | "pane";
  __selHead?: boolean;
  __selStart?: { chosen: number; unsaved: boolean };
};
const withPage = async (width: number, run: (page: Page) => Promise<void>, height = 900, before: Before = {}) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((values) => Object.assign(window, values), before);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const act = async (page: Page, call: string) => {
  await page.evaluate(call);
  await settled(page);
};

/** The bar and its pane, and where the head, the status row and the first rows stand. */
const place = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return [rect.left, rect.top, rect.width, rect.height].map(Math.round);
    };
    const bar = document.querySelector(".k2-selbar")!;
    return {
      shown: getComputedStyle(bar).visibility === "visible",
      bar: box(bar),
      pane: box(document.querySelector(".k2-pane")),
      still: [...document.querySelectorAll('[data-slot="head"], [data-slot="status"], tbody tr, .k2-table-phone .k2-row')]
        .slice(0, 8)
        .map((element) => box(element)!.join(" ")),
      radius: getComputedStyle(bar).borderTopLeftRadius,
    };
  });

for (const width of [1440, 390])
  test(`${width}: the bar comes at the bottom of its pane, in its shape, and nothing else moves`, async () => {
    await withPage(width, async (page) => {
      const before = await place(page);
      expect(before.shown).toBe(false);
      await act(page, "window.__sel.choose(12)");
      const after = await place(page);
      expect(after.shown).toBe(true);
      expect(after.still).toEqual(before.still);
      const [left, top, barWidth, barHeight] = after.bar!;
      const [paneLeft, paneTop, paneWidth, paneHeight] = after.pane!;
      // a small pill in the middle: 48 px and 22 above the bottom, on the phone 52 and 16
      expect(Math.abs(left! + barWidth! / 2 - (paneLeft! + paneWidth! / 2))).toBeLessThanOrEqual(1);
      expect([barHeight, after.radius, paneTop! + paneHeight! - (top! + barHeight!)]).toEqual(
        width < 1024 ? [52, "26px", 16] : [48, "26px", 22],
      );
      // the floating main action gives way
      if (width < 1024) await page.locator(".k2-fab").waitFor({ state: "hidden" });
      await page.getByText("12 ausgewählt", { exact: true }).waitFor();
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      // the bar may stand over the rows, but its own parts may not lie over each other
      await page.evaluate(() => {
        document.querySelectorAll<HTMLElement>(".k2-selbar-item")[1]!.style.marginLeft = "-40px";
      });
      await settled(page);
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems.some((problem) => problem.includes("lie over each other"))).toBe(
        true,
      );
      await page.evaluate(() => {
        document.querySelectorAll<HTMLElement>(".k2-selbar-item")[1]!.style.marginLeft = "";
      });
      await settled(page);
      // its filled action stands beside the page's main action, and on the phone the floating one gives way: both on
      // purpose
      const outline = await describeV2Page(page);
      expect(outline).not.toContain("primary buttons");
      expect(outline).not.toContain("the primary action is hidden");
    });
  }, 30_000);

for (const width of [1440, 390])
  test(`${width}: scrolled to the end, the last row stands above the bar`, async () => {
    await withPage(width, async (page) => {
      await act(page, "window.__sel.choose(3)");
      await page.evaluate(() => {
        for (const scroller of document.querySelectorAll(".k2-scroll, .k2-ws-main, .k2-table-scroll")) scroller.scrollTop = 1e6;
      });
      await settled(page);
      const gap = await page.evaluate(() => {
        const last = [...document.querySelectorAll("tbody tr, .k2-table-phone .k2-row")]
          .filter((row) => row.getClientRects().length)
          .at(-1)!;
        return document.querySelector(".k2-selbar")!.getBoundingClientRect().top - last.getBoundingClientRect().bottom;
      });
      expect(gap).toBeGreaterThanOrEqual(12);
    });
  }, 30_000);

test("1440: views and filters remain usable with a selection and rest only during an action", async () => {
  await withPage(1440, async (page) => {
    const parts = '[data-slot="head"] .k2-tabs, [data-k2-part="StatusRow"] > .k2-bar-end';
    const state = () =>
      page.locator(parts).evaluateAll((list) => list.map((part) => [(part as HTMLElement).inert, part.hasAttribute("data-k2-resting")]));
    expect(await state()).toEqual([
      [false, false],
      [false, false],
    ]);
    await act(page, "window.__sel.choose(2)");
    expect(await state()).toEqual([
      [false, false],
      [false, false],
    ]);
    const tab = page.locator('[data-slot="head"] .k2-tabs a').first();
    await tab.focus();
    expect(await tab.evaluate((el) => document.activeElement === el)).toBeTrue();
    await act(page, "window.__sel.busy(true)");
    expect(await state()).toEqual([
      [true, true],
      [true, true],
    ]);
    await act(page, "window.__sel.busy(false)");
    expect(await state()).toEqual([
      [false, false],
      [false, false],
    ]);
    // A part another bar holds too (the shared head of panes side by side), or one that rested before, stays at rest
    // when this bar lets go.
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('[data-slot="head"] .k2-tabs')!.setAttribute("data-k2-resting", "1");
      document.querySelector<HTMLElement>('[data-slot="head"] .k2-tabs')!.inert = true;
      document.querySelector<HTMLElement>('[data-k2-part="StatusRow"] > .k2-bar-end')!.inert = true;
    });
    await act(page, "window.__sel.busy(true)");
    await act(page, "window.__sel.choose(0)");
    expect(await state()).toEqual([
      [true, true],
      [true, false],
    ]);
  });
}, 30_000);

test("1440: a list in a split inside a column rests the filters of that column too", async () => {
  await withPage(
    1440,
    async (page) => {
      const outer = page.locator('[data-k2-part="StatusRow"]', { hasText: "Ablage" }).locator("xpath=./div[contains(@class,'k2-bar-end')]");
      expect(await outer.evaluate((end) => (end as HTMLElement).inert)).toBe(false);
      await act(page, "window.__sel.choose(2)");
      expect(await outer.evaluate((end) => (end as HTMLElement).inert)).toBe(false);
      await act(page, "window.__sel.busy(true)");
      expect(await outer.evaluate((end) => (end as HTMLElement).inert)).toBe(true);
      // the list does not scroll by itself: the bar stands 22 px above the bottom of what is in sight, and scrolled
      // to the end the last row stands above it
      const gap = () => page.evaluate(() => Math.round(innerHeight - document.querySelector(".k2-selbar")!.getBoundingClientRect().bottom));
      expect(Math.abs((await gap()) - 22)).toBeLessThanOrEqual(1);
      await page.evaluate(() => {
        for (const scroller of document.querySelectorAll(".k2-scroll, .k2-table-scroll")) scroller.scrollTop = 1e6;
      });
      await settled(page);
      expect(Math.abs((await gap()) - 22)).toBeLessThanOrEqual(1);
      const above = await page.evaluate(() => {
        const last = [...document.querySelectorAll("tbody tr")].filter((row) => row.getClientRects().length).at(-1)!;
        return document.querySelector(".k2-selbar")!.getBoundingClientRect().top - last.getBoundingClientRect().bottom;
      });
      expect(above).toBeGreaterThanOrEqual(12);
    },
    900,
    { __selNested: true },
  );
}, 30_000);

test("1024 and 320: actions without room go into “…” from the end; the main action keeps its words", async () => {
  for (const width of [1024, 320])
    await withPage(width, async (page) => {
      await act(page, "window.__sel.words(true)");
      await act(page, "window.__sel.choose(12)");
      const fits = await page.evaluate(() => {
        const bar = document.querySelector(".k2-selbar")!.getBoundingClientRect();
        const pane = document.querySelector(".k2-pane")!.getBoundingClientRect();
        return bar.left >= pane.left + 11 && bar.right <= pane.right - 11;
      });
      expect(fits).toBe(true);
      const shown = await page
        .locator(".k2-selbar-item:not([data-folded]) .k2-btn")
        .evaluateAll((buttons) =>
          buttons.map((button) => [button.getAttribute("aria-label"), getComputedStyle(button.querySelector(".k2-btn-label")!).display]),
        );
      // the main action keeps its words, every other one is its symbol
      expect(shown[0]).toEqual(["In ein anderes Lager umbuchen", expect.not.stringMatching("none")]);
      for (const [, display] of shown.slice(1)) expect(display).toBe("none");
      await page.getByRole("button", { name: "Weitere Aktionen" }).click();
      const entries = await page.getByRole("menuitem").allTextContents();
      const folded = 4 - shown.length;
      // at 1024 the symbols all fit; on the phone "Alle 312 wählen" and four of them do not
      if (width < 1024) expect(folded).toBeGreaterThan(0);
      // the folded actions first, in their order, then the rare deeds
      expect(entries.at(-1)).toContain("Löschen");
      expect(entries.length).toBe(folded + 2 + (await page.locator(".k2-selbar-all[data-folded]").count()));
      await page.keyboard.press("Escape");
      // Escape closed the menu, the selection stays
      await page.getByRole("menuitem").first().waitFor({ state: "hidden" });
      expect(await page.locator(".k2-selbar[data-on]").count()).toBe(1);
    });
}, 60_000);

// The number is the only thing that grows: a circle to two digits, a pill from three, on the bar's left. The bar keeps
// its right end, so nothing beside the number moves from 9 to 10, from 99 to 100 or from 1 to 12,345.
test("390 and 1440: the number grows to the left of the bar, nothing beside it moves", async () => {
  for (const width of [390, 1440])
    await withPage(width, async (page) => {
      const read = async (count: number) => {
        await act(page, `window.__sel.count(${count})`);
        await settled(page);
        return page.locator(".k2-selbar").evaluate((bar) => {
          const number = bar.querySelector(".k2-bars-count")!.getBoundingClientRect();
          return {
            number: [Math.round(number.width), Math.round(number.height)],
            end: Math.round(bar.getBoundingClientRect().right),
            beside: [...bar.querySelectorAll(".k2-btn")]
              .filter((button) => button.getClientRects().length > 0)
              .map((button) => [button.getAttribute("aria-label"), Math.round(button.getBoundingClientRect().left)]),
            said: bar.querySelector("[aria-live]")!.querySelector(".k2-hidden-text")!.textContent,
          };
        });
      };
      const one = await read(1);
      expect(one.number).toEqual([28, 28]);
      expect(one.said).toBe("1 ausgewählt");
      for (const [count, wide] of [
        [2, 28],
        [9, 28],
        [10, 28],
        [99, 28],
        [100, 36],
        [12345, 52],
      ] as const) {
        const found = await read(count);
        expect({ width, count, number: found.number }).toEqual({ width, count, number: [wide, 28] });
        expect({ width, count, end: found.end, beside: found.beside }).toEqual({ width, count, end: one.end, beside: one.beside });
      }
    });
}, 60_000);

test("1440: one Tab stop, the arrows, Home and End; Escape clears and the focus goes back to the box", async () => {
  await withPage(1440, async (page) => {
    const box = page.getByRole("checkbox", { name: "Schraube M6 × 20 · 3", exact: true });
    await box.click();
    await page.getByText("1 ausgewählt", { exact: true }).waitFor();
    await settled(page);
    const stops = await page
      .locator(".k2-selbar")
      .evaluate((bar) => [...bar.querySelectorAll<HTMLElement>("button")].filter((button) => button.tabIndex === 0).length);
    expect(stops).toBe(1);
    await page.locator(".k2-selbar button[tabindex='0']").focus();
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent);
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("Etiketten drucken");
    await page.keyboard.press("End");
    expect(await focused()).toBe("Auswahl aufheben");
    await page.keyboard.press("Home");
    expect(await focused()).toBe("Verschieben");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__sel.did)).toEqual(["Verschieben"]);
    await page.keyboard.press("Escape");
    await page.locator(".k2-selbar[data-on]").waitFor({ state: "detached" });
    expect(await box.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await box.isChecked()).toBe(false);
  });
}, 30_000);

test("1440: the loaded page offers the whole list, then says so", async () => {
  await withPage(1440, async (page) => {
    await act(page, "window.__sel.choose(50)");
    await page.getByRole("button", { name: "Alle 312 wählen", exact: true }).click();
    await page.getByText("Alle 312 ausgewählt", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Alle 312 wählen", exact: true }).count()).toBe(0);
  });
}, 30_000);

for (const width of [1440, 390])
  test(`${width}: beside a save bar what is chosen stands in the status row, one floating bar`, async () => {
    await withPage(width, async (page) => {
      await act(page, "window.__sel.choose(12)");
      await act(page, "window.__sel.unsaved(true)");
      expect(await page.locator(".k2-selbar[data-on]").count()).toBe(0);
      await page.locator(".k2-unsaved").waitFor();
      expect(await describeV2Page(page)).not.toContain("primary buttons");
      const row = page.locator('[data-k2-part="StatusRow"][data-selecting]');
      await row.getByText("12 ausgewählt", { exact: true }).waitFor();
      // the filters do not rest: the status row holds the selection itself
      expect(await page.locator("[data-k2-resting]").count()).toBe(0);
      // in the head's one row (a wide pane) the status row of the selection stands as the head's middle, not as a band
      await settled(page);
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      await act(page, "window.__sel.unsaved(false)");
      await page.locator(".k2-selbar[data-on]").waitFor();
      expect(await page.locator('[data-k2-part="StatusRow"][data-selecting]').count()).toBe(0);
    });
  }, 30_000);

/** Where a part of the status row of a selection reaches past the row's column, or onto a part of the head beside it. */
const outOfRow = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('[data-k2-part="StatusRow"][data-selecting]');
    if (!row) return ["no status row of a selection"];
    // the row is the head grid's item in its column (its slot is laid out as its contents)
    const slot = row.getBoundingClientRect();
    const found: string[] = [];
    const parts = [...row.querySelectorAll<HTMLElement>(".k2-btn, .k2-status-lead")].filter((part) => part.getClientRects().length > 0);
    const beside = [
      ...document.querySelectorAll<HTMLElement>('[data-slot="head"] .k2-bar-end > .k2-btn, [data-slot="head"] .k2-bar-end > * > .k2-btn'),
    ].filter((part) => !row.contains(part) && part.getClientRects().length > 0);
    for (const part of parts) {
      const box = part.getBoundingClientRect();
      const name = part.textContent?.trim() || part.getAttribute("aria-label") || part.className;
      if (box.right > slot.right + 0.5 || box.left < slot.left - 0.5)
        found.push(`${name} reaches past the column by ${Math.round(Math.max(box.right - slot.right, slot.left - box.left))} px`);
      for (const other of beside) {
        const near = other.getBoundingClientRect();
        if (box.right > near.left + 0.5 && box.left < near.right - 0.5 && box.bottom > near.top && box.top < near.bottom)
          found.push(`${name} lies on ${other.textContent?.trim()}`);
      }
    }
    return found;
  });

test("1440: chosen and changed as the page opens, the status row keeps the deeds that have room in the head's row", async () => {
  await withPage(
    1440,
    async (page) => {
      // the head's bar and the status row in it are measured in the same pass
      const row = page.locator('[data-k2-part="StatusRow"][data-selecting]');
      await row.getByText("7 ausgewählt", { exact: true }).waitFor();
      await settled(page);
      const shown = await row.evaluate((element) =>
        [...element.querySelectorAll<HTMLElement>(".k2-status-acts > .k2-btn:not([aria-haspopup])")]
          .filter((button) => button.getClientRects().length > 0 && !button.hasAttribute("data-k2-folded"))
          .map((button) => button.textContent?.trim()),
      );
      expect(shown).toEqual(["Verschieben", "Etiketten drucken", "Exportieren"]);
      expect(await outOfRow(page)).toEqual([]);
    },
    900,
    { __selStart: { chosen: 7, unsaved: true } },
  );
}, 30_000);

for (const head of [false, true])
  for (const width of [1440, 1100])
    test(`${width}${head ? ", a second deed in the head" : ""}: long words of a selection beside a save bar stay in the status row's column`, async () => {
      await withPage(
        width,
        async (page) => {
          await act(page, "window.__sel.words(true)");
          await act(page, "window.__sel.choose(12)");
          await act(page, "window.__sel.unsaved(true)");
          await page.locator('[data-k2-part="StatusRow"][data-selecting]').waitFor();
          await settled(page);
          expect(await outOfRow(page)).toEqual([]);
          expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
        },
        900,
        head ? { __selHead: true } : {},
      );
    }, 30_000);

for (const width of [1440, 390])
  test(`${width}: a deed that runs rests the others; a failure keeps its reason and the selection`, async () => {
    await withPage(width, async (page) => {
      await act(page, "window.__sel.choose(12)");
      await act(page, "window.__sel.busy(true)");
      const states = await page
        .locator(".k2-selbar .k2-btn")
        .evaluateAll((buttons) => buttons.map((button) => [button.getAttribute("aria-busy"), (button as HTMLButtonElement).disabled]));
      expect(states.filter(([busy]) => busy === "true")).toHaveLength(1);
      expect(states.filter(([busy, disabled]) => busy !== "true" && !disabled)).toEqual([]);
      await act(page, "window.__sel.busy(false)");
      await act(page, "window.__sel.fail(true)");
      const alert = page.locator(".k2-selbar [role=alert]");
      await alert.getByText("Lager Süd hat keinen Platz mehr.").waitFor();
      await page.getByRole("button", { name: "Erneut versuchen" }).click();
      expect(await page.evaluate(() => window.__sel.did)).toEqual(["retry"]);
      await settled(page);
      // the reason stays whole inside the pane
      const inside = await page.evaluate(() => {
        const bar = document.querySelector(".k2-selbar")!.getBoundingClientRect();
        const pane = document.querySelector(".k2-pane")!.getBoundingClientRect();
        return bar.left >= pane.left && bar.right <= pane.right;
      });
      expect(inside).toBe(true);
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
    });
  }, 30_000);

// #6643: someone chooses five entries and finds "Etiketten drucken" greyed out: the action says why, as every Button
// with its reason does, by every way in, also from "…" and in the status row that stands in for the bar.
const why = "Ein Artikel ist gesperrt.";
const tip = (page: Page) => page.locator(".k2-tip:visible", { hasText: why });

test("a disabled action says why: by hover, by the keys, by a press and to assistive technology", async () => {
  await withPage(1440, async (page) => {
    await act(page, `window.__sel.choose(5); window.__sel.lock("Etiketten drucken", ${JSON.stringify(why)})`);
    const bar = page.getByRole("toolbar");
    const locked = bar.getByRole("button", { name: "Etiketten drucken", exact: true });
    expect(
      await locked.evaluate((button) => [button.ariaDisabled, button.getAttribute("aria-description"), button.hasAttribute("disabled")]),
    ).toEqual(["true", why, false]);
    const resting = await locked.evaluate((button) => getComputedStyle(button).backgroundColor);
    await locked.hover();
    await tip(page).waitFor();
    // it takes no press, so it does not look as if it did
    expect(await locked.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe(resting);
    await page.mouse.move(10, 10);
    await tip(page).waitFor({ state: "hidden" });
    // the arrows of the bar reach it, and the focus says why
    await bar.getByRole("button", { name: "Verschieben", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    expect(await locked.evaluate((button) => button === document.activeElement)).toBe(true);
    await tip(page).waitFor();
    await page.keyboard.press("Enter");
    await tip(page).waitFor();
    expect(await page.evaluate(() => window.__sel.did)).toEqual([]);
    // without the reason's cause it acts again, and says nothing
    await act(page, "window.__sel.lock()");
    await locked.click();
    expect(await page.evaluate(() => window.__sel.did)).toEqual(["Etiketten drucken"]);
    expect(await locked.getAttribute("aria-description")).toBeNull();
    // while another deed runs it rests as the others do, without a reason
    await act(page, "window.__sel.busy(true)");
    expect(await locked.evaluate((button) => [button.hasAttribute("disabled"), button.getAttribute("aria-description")])).toEqual([
      true,
      null,
    ]);
  });
}, 30_000);

test("390: a tap on the symbol of a disabled action says why, inside the window", async () => {
  await withPage(390, async (page) => {
    await act(page, `window.__sel.choose(5); window.__sel.lock("Etiketten drucken", ${JSON.stringify(why)})`);
    const before = await place(page);
    await page.getByRole("toolbar").getByRole("button", { name: "Etiketten drucken", exact: true }).tap({ force: true });
    await tip(page).waitFor();
    await settled(page);
    const box = (await tip(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(382);
    expect(box.y + box.height).toBeLessThanOrEqual(before.bar![1]!);
    expect(await place(page)).toEqual(before);
    expect(await page.evaluate(() => window.__sel.did)).toEqual([]);
  });
}, 30_000);

test("320: in '…' the reason stands under the action, and the arrows reach it", async () => {
  await withPage(320, async (page) => {
    await act(
      page,
      `window.__sel.words(true); window.__sel.choose(5); window.__sel.lock("Preis und Bestand gemeinsam ändern", ${JSON.stringify(why)})`,
    );
    await page.getByRole("toolbar").getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
    const entry = page.getByRole("menuitem", { name: /^Preis und Bestand gemeinsam ändern/ });
    await entry.waitFor();
    expect([await entry.getAttribute("aria-disabled"), await entry.locator(".k2-mi-desc").innerText()]).toEqual(["true", why]);
    // The arrows go to the page until the menu has the focus. A mouse left where the sheet slides in chooses an entry, too.
    await page.mouse.move(2, 2);
    await page.locator('[role="menu"]:focus-within').waitFor();
    for (let press = 0; press < 8 && !(await entry.evaluate((element) => element === document.activeElement)); press++)
      await page.keyboard.press("ArrowDown");
    expect(await entry.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__sel.did)).toEqual([]);
    // the entries that can be chosen say no reason
    expect(await page.locator(".k2-mi-desc").count()).toBe(1);
  });
}, 30_000);

// beside the head's views the action has no room and stands in the row's "…"; on the phone it is a symbol
for (const [width, folded] of [
  [1440, true],
  [390, false],
] as const)
  test(`${width}: beside a save bar the status row says why too`, async () => {
    await withPage(width, async (page) => {
      const label = "Preis und Bestand gemeinsam ändern";
      await act(
        page,
        `window.__sel.words(true); window.__sel.choose(5); window.__sel.unsaved(true); window.__sel.lock("${label}", ${JSON.stringify(why)})`,
      );
      const row = page.locator('[data-k2-part="StatusRow"][data-selecting]');
      const button = row.locator(".k2-status-acts").getByRole("button", { name: label, exact: true });
      expect(await button.count()).toBe(folded ? 0 : 1);
      if (!folded) {
        expect(await button.getAttribute("aria-description")).toBe(why);
        await button.tap({ force: true });
        await tip(page).waitFor();
        expect(await page.evaluate(() => window.__sel.did)).toEqual([]);
      } else {
        await row.locator(".k2-bar-fold > .k2-btn").click();
        const entry = page.getByRole("menuitem", { name: new RegExp(`^${label}`) });
        await entry.waitFor();
        expect([await entry.getAttribute("aria-disabled"), await entry.locator(".k2-mi-desc").innerText()]).toEqual(["true", why]);
      }
    });
  }, 30_000);

/** The painted colour one pixel inside a bar's upper and lower edge, left of its words, and the bar's own colour. */
const edgeColours = async (page: Page, bar: Locator) => {
  const box = (await bar.boundingBox())!;
  const strip = await page.screenshot({ clip: { x: box.x + 24, y: box.y, width: 1, height: box.height } });
  const edges = await page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const pixels = canvas.getContext("2d")!;
    pixels.drawImage(image, 0, 0);
    return [3, image.height - 4].map((y) => [...pixels.getImageData(0, y, 1, 1).data].join());
  }, strip.toString("base64"));
  const own = await bar.evaluate((element) => getComputedStyle(element).backgroundColor);
  return { edges, own: `${own.match(/\d+/g)!.join()},255` };
};

// the column that scrolls holds the bar itself, or the split or pane that holds the list
for (const [layout, before] of [
  ["a column of a split", { __selSplit: true }],
  ["a split inside a column of a split", { __selDeep: "split" }],
  ["a pane inside a column of a split", { __selDeep: "pane" }],
] as const)
  test(`1440: in ${layout} with more rows below, the bar has one colour from its upper to its lower edge`, async () => {
    await withPage(
      1440,
      async (page) => {
        const column = page.locator(".k2-split > .k2-pane > .k2-scroll").first();
        const bar = page.locator(".k2-selbar");
        const fade = () => column.evaluate((element) => getComputedStyle(element).maskImage);
        // the column fades its end while nothing is chosen
        expect(await fade()).toContain("linear-gradient");
        await act(page, "window.__sel.choose(3)");
        for (const place of [0, 0.5, 1]) {
          const below = await column.evaluate((element, place) => {
            element.scrollTop = (element.scrollHeight - element.clientHeight) * place;
            return element.scrollHeight - element.clientHeight - element.scrollTop;
          }, place);
          await settled(page);
          expect(below > 40).toBe(place < 1);
          const { edges, own } = await edgeColours(page, bar);
          expect({ place, edges }).toEqual({ place, edges: [own, own] });
        }
        await act(page, "window.__sel.choose(0)");
        expect(await fade()).toContain("linear-gradient");
      },
      900,
      before,
    );
  }, 30_000);
