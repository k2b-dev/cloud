import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
import type { GridsBase } from "../../../engine/base";
import { serveWerkstatt, werkstattEngine, werkstattSchema } from "../_fixtures/werkstatt-engine";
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

// A table's view on Grids v2 (mockup cloud-dev/grids-v2-neu v19, part 1) on a real engine, in a real browser inside the
// Cloud shell: the records in their groups with the groups' sums, the order and the filters in the address, other
// filters and the next page from the records API, a box to select, deleting a draft, the phone's two-line rows, and the
// v2 rules and axe at 1440 and 390 px.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

declare global {
  interface Window {
    __gridsResizeWrites: string[];
  }
}

let werkstatt: { engine: GridsBase; ids: Map<string, number> };
beforeAll(async () => {
  werkstatt = await werkstattEngine();
});

const TABLE = "/app/grids/v2/werkstatt/rechnungen";
const ALLE = `${TABLE}?group=state`;
/** Text as a person reads it: the narrow spaces of numbers and units as plain spaces. */
const words = async (locator: { innerText: () => Promise<string> }) => (await locator.innerText()).replace(/[\u00A0\u202F]/g, " ");
const table = (tab: Page) => tab.locator("table.gv-tbl");
const rows = (tab: Page) => table(tab).locator("tbody tr:not(.gv-grp, .gv-more)");
/** The shell names the table on the phone, as `table/page.tsx` gives it (`headTitle="page"`). */
const shellOf = (address: string) => {
  const label = werkstattSchema.tables.find((t) => t.name === address.split(/[/?]/)[5])?.label;
  return label ? { title: label, headTitle: "page" as const } : undefined;
};
const open = (address: string, view = wide, engine = werkstatt.engine, calls?: { method: string; path: string; body: unknown }[]) =>
  openV2(view, address, (tab) => serveWerkstatt(tab, engine, calls), shellOf(address));

describe("Tabelle", () => {
  test("groups the records by state with the groups' counts and sums, and pages the rest from the records API", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      const text = await words(table(tab));
      expect(text).toContain("Nicht finalisiert\t");
      expect(text).toContain("3 · Netto 1.139,17 €");
      expect(text).toContain("211 · Netto 40.598,55 € · USt 7.713,85 € · Brutto 48.312,40 €");
      // the engine numbers the invoices as it finalises them, oldest first
      expect(text).toContain("RE-2026-00211");
      expect(await rows(tab).count()).toBe(100);
      await tab.getByRole("button", { name: "114 weitere" }).click();
      await tab.getByRole("button", { name: "14 weitere" }).waitFor();
      expect(await rows(tab).count()).toBe(200);
      await tab.getByRole("button", { name: "14 weitere" }).click();
      await tab.waitForFunction(() => document.querySelectorAll("table.gv-tbl tbody tr:not(.gv-grp, .gv-more)").length === 214);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter lives in the address; a box selects a row and the count says so; reset loads all again", async () => {
    const { context, tab, errors } = await open(`${TABLE}?state=draft`);
    try {
      expect(await rows(tab).count()).toBe(3);
      expect(await words(tab.locator(".gv-count"))).toContain("3 von 214");
      await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).check();
      await tab.locator(".gv-count").filter({ hasText: "1 ausgewählt" }).waitFor({ state: "visible" });
      // the selected row keeps open and "…" at its end, as the mockup draws it
      await tab.mouse.move(0, 0);
      await tab.getByRole("link", { name: "Öffnen: Mia Lindqvist" }).waitFor({ state: "visible" });
      await shoot(tab, "table-filtered-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    const empty = await open(`${TABLE}?state=draft&bestellnummer=gibt-es-nicht`);
    try {
      await empty.tab.getByText("Keine Rechnungen für diese Filter").waitFor();
      await empty.tab.getByRole("link", { name: "Filter zurücksetzen" }).click();
      await empty.tab.waitForFunction(() => document.querySelectorAll("table.gv-tbl tbody tr:not(.gv-grp, .gv-more)").length === 100);
      expect(new URL(empty.tab.url()).search).toBe("");
      expect(empty.errors).toEqual([]);
    } finally {
      await empty.context.close();
    }
  }, 60_000);

  test("a search in the address filters nothing: the page shows no search field, so nothing filters out of sight", async () => {
    const { context, tab, errors } = await open(`${TABLE}?q=gibt-es-nicht`);
    try {
      expect(await rows(tab).count()).toBe(100);
      expect(await words(tab.locator(".gv-count"))).not.toContain(" von ");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a record opens from its row; a new record has its own address", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      expect(
        await tab
          .getByRole("link", { name: /Paula Brandt/ })
          .first()
          .getAttribute("href"),
      ).toBe(`${TABLE}/${werkstatt.ids.get("re-00214")}`);
      expect(await tab.getByRole("link", { name: "Rechnung", exact: true }).first().getAttribute("href")).toBe(`${TABLE}/neu`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("deleting a draft asks first, sends its revision and reads the table again", async () => {
    const own = await werkstattEngine();
    const calls: { method: string; path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open(`${TABLE}?state=draft`, wide, own.engine, calls);
    try {
      await tab.getByRole("row", { name: /Mia Lindqvist/ }).hover();
      await tab.getByRole("button", { name: "Aktionen für Mia Lindqvist" }).click();
      await tab.getByRole("menuitem", { name: "Löschen" }).click();
      await tab.getByRole("button", { name: "Löschen", exact: true }).last().click();
      await tab.getByText("Mia Lindqvist gelöscht").waitFor();
      await tab.waitForFunction(() => document.querySelectorAll("table.gv-tbl tbody tr:not(.gv-grp, .gv-more)").length === 2);
      expect(calls).toEqual([
        { method: "DELETE", path: `/api/grids/v2/bases/werkstatt/tables/rechnungen/records/${own.ids.get("re-mia")}`, body: null },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("selecting while the page resizes keeps hiding writes outside resize delivery", async () => {
    const { context, tab, errors } = await openV2(wide, `${TABLE}?state=draft`, async (tab) => {
      await serveWerkstatt(tab, werkstatt.engine);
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
        await Promise.all([
          tab.setViewportSize({ width, height: 900 }),
          tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).check(),
        ]);
        await tab.locator(".gv-count").filter({ hasText: "1 ausgewählt" }).waitFor({ state: "visible" });
        await settled(tab);
        expect(await tab.evaluate(() => window.__gridsResizeWrites)).toEqual([]);
        await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).uncheck();
        await tab.setViewportSize({ width: 1440, height: 900 });
        await settled(tab);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);

  test("long, unbreakable, non-Latin and one-letter names keep the table inside the screen", async () => {
    const worst = await werkstattEngine({
      names: ["Aleksandra Wiśniewska-Kowalczyk", "ZweiradwerkstattBodenseeErsatzteilversorgung", "李明 🚲", "J"],
    });
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(ALLE, view, worst.engine);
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
        expect(await rows(tab).count()).toBe(100);
        await shoot(tab, `table-worst-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("rows of records that name nothing still link to their records", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/v2/werkstatt/notizen", view);
      try {
        const links = await table(tab)
          .locator("a.gv-cust")
          .evaluateAll((all) => all.map((link) => link.getAttribute("href")));
        expect(links).toEqual([3, 2, 1].map((id) => `/app/grids/v2/werkstatt/notizen/${id}`));
        await tab
          .getByRole("link", { name: /Notiz 3/ })
          .first()
          .waitFor({ state: "visible" });
        await shoot(tab, `table-empty-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a record's face leads its one line at 24 px on a wide screen and its two lines at 32 px on the phone", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(ALLE, view);
      try {
        await rows(tab).first().waitFor();
        // the face in sight in each record's first cell: one per record, of one size
        const sizes = await tab
          .locator(".gv-c-lead .k2-av")
          .evaluateAll((faces) => [
            ...new Set(
              faces.filter((face) => face.getClientRects().length > 0).map((face) => Math.round(face.getBoundingClientRect().width)),
            ),
          ]);
        expect({ view: view.name, sizes }).toEqual({ view: view.name, sizes: [view === phone ? 32 : 24] });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a table is set up on a computer: no settings on the phone, and its configuration says so there", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(ALLE, view);
      try {
        const settings = tab.getByRole("link", { name: "Tabelle konfigurieren" });
        await settings.first().waitFor({ state: view === wide ? "visible" : "hidden" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
      const config = await openV2(view, "/app/grids/v2/werkstatt/rechnungen/konfiguration");
      try {
        const hint = config.tab.getByText("Tabellen richtest du am Computer ein.");
        await hint.waitFor({ state: view === wide ? "hidden" : "visible" });
        await config.tab
          .getByRole("heading", { level: 1 })
          .first()
          .waitFor({ state: view === wide ? "visible" : "hidden" });
        if (view === phone) await shoot(config.tab, "config-phone-light-390");
        expect(config.errors).toEqual([]);
      } finally {
        await config.context.close();
      }
    }
  }, 60_000);

  test("Ja/Nein groups by its value, with each group's head", async () => {
    const { context, tab, errors } = await open("/app/grids/v2/werkstatt/kunden?group=stammkunde");
    try {
      const heads = await table(tab).locator("tr.gv-grp").allInnerTexts();
      expect(heads.map((head) => head.replace(/\s+/g, " ").trim())).toEqual(["Nein 6", "Ja 4"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a reversal names the original it cancels; the cancelled original is struck through and names its reversal", async () => {
    // the engine numbers the invoices as it finalises them: read the numbers it gave, without the table's prefix
    const numberOf = async (key: string) =>
      String((await werkstatt.engine.get("rechnungen", werkstatt.ids.get(key)!))!.nr).replace("RE-2026-", "");
    const [original, reversal] = [await numberOf("re-00209"), await numberOf("re-00211")];
    const { context, tab, errors } = await open(TABLE);
    try {
      const row = (number: string) => rows(tab).filter({ hasText: `RE-2026-${number}` });
      const cancelling = row(reversal).locator(".gv-state");
      expect(await cancelling.evaluate((state) => [...state.childNodes].map((node) => node.textContent?.trim()))).toEqual([
        "Storno zu",
        original,
      ]);
      const cancelled = row(original).locator(".gv-state[data-void]");
      expect(await cancelled.evaluate((state) => [...state.children].map((node) => node.textContent))).toEqual([
        "Storniert",
        `durch ${reversal}`,
      ]);
      // its amounts stand quiet, as the mockup draws them; the link to the original has no column of its own
      expect(await row(original).locator("td.gv-num:not([data-muted])").count()).toBe(0);
      expect(await table(tab).locator("thead").innerText()).not.toContain("Storno zu");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("keeps the v2 rules and axe at 1440 and 390 px", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(ALLE, view);
      try {
        if (view === wide) {
          // as the mockup draws it: the first draft selected, the deeds of the next under the pointer
          await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).check();
          await tab
            .getByRole("row", { name: /Campus-Café Nord/ })
            .first()
            .hover();
          // the row's deeds stand inside the screen at 1440, "…" included
          await settled(tab);
          const deeds = await tab.getByRole("button", { name: "Aktionen für Mia Lindqvist" }).boundingBox();
          expect(deeds !== null && deeds.x + deeds.width <= 1440 - 16).toBe(true);
        }
        await shoot(tab, `table-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("back to an address with a search reads no search, as the page shows no search field", async () => {
    // the server's first picture takes no `q` (a view's state, `resolveView`); back must not take it either
    const { context, tab, errors } = await open(`${TABLE}?state=draft&q=gibt-es-nicht`);
    try {
      const asked: unknown[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/query")) asked.push(request.postDataJSON());
      });
      expect(await rows(tab).count()).toBe(3);
      await tab.getByRole("button", { name: /^Filter .* entfernen$/ }).click();
      await tab.waitForFunction(() => document.querySelectorAll("table.gv-tbl tbody tr:not(.gv-grp, .gv-more)").length === 100);
      await tab.goBack();
      await tab.waitForFunction(() => document.querySelectorAll("table.gv-tbl tbody tr:not(.gv-grp, .gv-more)").length === 3);
      expect(new URLSearchParams(new URL(tab.url()).search).get("q")).toBe("gibt-es-nicht");
      expect(asked.length).toBeGreaterThan(0);
      for (const body of asked) expect(body).not.toHaveProperty("search");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
