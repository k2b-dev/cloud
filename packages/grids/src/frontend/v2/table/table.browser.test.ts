import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

// A table's view on Grids v2 (mockup cloud-dev/grids-v2-neu v19, part 1), in a real browser inside the Cloud shell:
// the records in their groups with the groups' sums, the order and the filters in the address, a box to select,
// "N weitere" for the next page, the phone's two-line rows, and the v2 rules and axe at 1440 and 390 px.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

declare global {
  interface Window {
    __gridsResizeWrites: string[];
  }
}

const ALLE = "/app/grids/v2/werkstatt/rechnungen?group=zustand";
/** Text as a person reads it: the narrow spaces of numbers and units as plain spaces. */
const words = async (locator: { innerText: () => Promise<string> }) => (await locator.innerText()).replace(/[  ]/g, " ");
const table = (tab: Page) => tab.locator("table.gv-tbl");

describe("Tabelle", () => {
  test("filter-view selection while resizing keeps hiding writes outside resize delivery", async () => {
    const { context, tab, errors } = await openV2(wide, ALLE, async (tab) => {
      await tab.addInitScript(() => {
        const Native = ResizeObserver;
        let delivering = false;
        window.__gridsResizeWrites = [];
        // Observe write attempts without changing native delivery, resizing the page, or filtering its errors.
        const toggle = Element.prototype.toggleAttribute;
        Element.prototype.toggleAttribute = function (this: Element, name: string, force?: boolean) {
          if (delivering && name === "data-k2-wrapped" && this.closest(".k2-fbar-tail"))
            window.__gridsResizeWrites.push(`${this.tagName}: ${name}`);
          return arguments.length === 1 ? toggle.call(this, name) : toggle.call(this, name, force);
        };
        window.ResizeObserver = class extends Native {
          constructor(callback: ResizeObserverCallback) {
            super((entries, observer) => {
              delivering = true;
              try {
                callback.call(observer, entries, observer);
              } finally {
                delivering = false;
              }
            });
          }
        };
      });
    });
    try {
      for (const width of [1280, 1080, 1024]) {
        await tab.setViewportSize({ width: 1440, height: 900 });
        await settled(tab);
        await tab
          .getByRole("link", { name: /Nicht finalisiert/ })
          .first()
          .click();
        await Promise.all([
          tab.setViewportSize({ width, height: 900 }),
          tab.getByRole("checkbox", { name: "Mia Lindqvist · Mo., 30.11. auswählen" }).check(),
        ]);
        await tab.locator(".gv-count").filter({ hasText: "1 ausgewählt" }).waitFor({ state: "visible" });
        await settled(tab);
        expect(await words(tab.locator(".gv-count"))).toContain("1 ausgewählt");
        expect(errors).toEqual([]);
        expect(await tab.evaluate(() => window.__gridsResizeWrites)).toEqual([]);
        await tab.setViewportSize({ width: 1440, height: 900 });
        await settled(tab);
        await tab.getByRole("link", { name: /^Alle/ }).first().click();
        await settled(tab);
      }
    } finally {
      await context.close();
    }
  }, 120_000);

  test("unfinished preview actions explain their limit without leaving the table", async () => {
    const { context, tab, errors } = await openV2(wide, ALLE);
    try {
      await tab.getByRole("button", { name: "Rechnung", exact: true }).click();
      await tab.getByText("In dieser Vorschau mit Beispieldaten lassen sich noch keine Datensätze oder Ansichten anlegen.").waitFor();
      expect(new URL(tab.url()).pathname).toBe("/app/grids/v2/werkstatt/rechnungen");
      const newView = tab.getByRole("button", { name: "Neue Ansicht", exact: true });
      expect(await newView.innerText()).toBe("");
      expect(await newView.locator(".ti-plus").count()).toBe(1);
      await newView.click();
      expect(new URL(tab.url()).searchParams.has("neue-ansicht")).toBe(false);
      expect(await tab.locator('.gw-kind[aria-disabled="true"]').count()).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("long, unbreakable, non-Latin and one-letter names keep the table inside the screen", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, `${ALLE}&variant=worst`);
      try {
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        if (view === wide) {
          await tab.locator('[data-k2-part="ListOrder"] .ti-arrows-sort').waitFor({ state: "visible" });
          await tab.locator('[data-k2-part="ListOrder"] .ti-stack-2').waitFor({ state: "visible" });
        }
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (view === phone) {
          expect(
            await tab.locator(".gv-pamt").evaluateAll((amounts) =>
              amounts.every((amount) => {
                const box = amount.getBoundingClientRect();
                return box.right <= innerWidth - 16 && amount.scrollWidth <= amount.clientWidth;
              }),
            ),
          ).toBe(true);
          expect(await table(tab).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        }
        expect(await table(tab).locator("tbody tr:not(.gv-grp, .gv-more)").count()).toBe(100);
        await shoot(tab, `table-worst-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("keeps the v2 rules and axe at 1440 and 390 px", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, ALLE);
      try {
        await shoot(tab, `table-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        const newView = tab.getByRole("button", { name: "Neue Ansicht", exact: true });
        await newView.waitFor({ state: "visible" });
        await settled(tab);
        expect(
          await newView.evaluate((button) => {
            const box = button.getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth;
          }),
        ).toBe(true);
        if (view === phone) await tab.locator("[data-k2-more]").waitFor({ state: "visible" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("groups the records by state with the groups' counts and sums, and pages the rest", async () => {
    const { context, tab, errors } = await openV2(wide, ALLE);
    try {
      const text = await words(table(tab));
      expect(text).toContain("Nicht finalisiert\t");
      expect(text).toContain("3 · Netto 1.139,17 €");
      expect(text).toContain("211 · Brutto 48.312,40 € · Offen 1.284,10 €");
      expect(text).toContain("RE-2026-00214");
      expect(text).toContain("Storno zu 00209");
      expect(await table(tab).locator("tbody tr:not(.gv-grp, .gv-more)").count()).toBe(100);
      await tab.getByRole("button", { name: "114 weitere" }).click();
      await settled(tab);
      expect(await table(tab).locator("tbody tr:not(.gv-grp, .gv-more)").count()).toBe(200);
      await tab.getByRole("button", { name: "14 weitere" }).click();
      expect(await table(tab).locator("tbody tr:not(.gv-grp, .gv-more)").count()).toBe(214);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter view lives in the address; a box selects a row and the count says so", async () => {
    const { context, tab, errors } = await openV2(wide, ALLE);
    try {
      await tab
        .getByRole("link", { name: /Nicht finalisiert/ })
        .first()
        .click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("zustand") === "entwurf");
      // Navigation commits the address before the new document's module has rendered its filtered rows.
      await tab.waitForFunction(() => document.querySelectorAll("table.gv-tbl tbody tr").length === 3);
      expect(await table(tab).locator("tbody tr").count()).toBe(3);
      await tab.getByRole("checkbox", { name: "Mia Lindqvist · Mo., 30.11. auswählen" }).check();
      await tab.locator(".gv-count").filter({ hasText: "1 ausgewählt" }).waitFor({ state: "visible" });
      expect(await words(tab.locator(".gv-count"))).toContain("1 ausgewählt");
      // the selected row keeps open and "…" at its end, as the mockup draws it
      await tab.mouse.move(0, 0);
      await tab.getByRole("link", { name: "Öffnen: Mia Lindqvist" }).waitFor({ state: "visible" });
      await shoot(tab, "table-filtered-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a record opens from its row", async () => {
    const { context, tab, errors } = await openV2(wide, ALLE);
    try {
      expect(
        await tab
          .getByRole("link", { name: /Paula Brandt/ })
          .first()
          .getAttribute("href"),
      ).toBe("/app/grids/v2/werkstatt/rechnungen/re-00214");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
