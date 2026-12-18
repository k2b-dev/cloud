import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
import type { GridsBase } from "../../../engine/base";
import { tablePage } from "../../../engine/page";
import { applySchema } from "../../../engine/schema-change";
import { serveWerkstatt, tableProps, werkstattEngine, werkstattSchema } from "../_fixtures/werkstatt-engine";
import { BASE_COLORS, optionColor } from "../bases/identity";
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
    __gridsReleaseEndScroll?: () => void;
  }
}

let werkstatt: { engine: GridsBase; ids: Map<string, number> };
beforeAll(async () => {
  werkstatt = await werkstattEngine();
});

const TABLE = "/app/grids/werkstatt/rechnungen";
/**
 * The rows a table keeps in the page (VirtualTableBody): those in view (900 px over rows of 44, 844 over 58 on the
 * phone), four on either side and a focused one, never the hundreds it holds.
 */
const WINDOW = 40;
const ALLE = `${TABLE}?group=state`;
/** A choice's tint as the chip gets it: the palette colour in light, its light step in dark (`bases/identity.ts`). */
const BLUE = "light-dark(#2563eb, #60a5fa)";
const EMERALD = "light-dark(#047857, #34d399)";
/** Text as a person reads it: the narrow spaces of numbers and units as plain spaces. */
const words = async (locator: { innerText: () => Promise<string> }) => (await locator.innerText()).replace(/[\u00A0\u202F]/g, " ");
const table = (tab: Page) => tab.locator("table.gv-tbl");
const rows = (tab: Page) => table(tab).locator("tbody tr:not(.gv-grp, .gv-more, .k2-virtual-gap)");
/**
 * How many rows the table holds, its group heads too, also those outside its window (VirtualTableBody): the place of
 * its last row once the view scrolled to the end.
 */
const held = async (tab: Page) => {
  await settled(tab);
  // Restoration and measured row heights can move the end after a scroll. Follow it until the final row stands,
  // then read its index in that same browser task, without sampling an earlier window between two calls.
  const end = await tab.waitForFunction(() => {
    const element = document.querySelector<HTMLTableElement>("table.gv-tbl");
    if (!element) return 0;
    let scroller = element.parentElement;
    while (scroller && !(/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight))
      scroller = scroller.parentElement;
    const view = scroller ?? document.documentElement;
    view.scrollTop = view.scrollHeight;
    const last = element.tBodies[0]?.lastElementChild;
    return last instanceof HTMLElement && last.matches("tr[data-virtual-index]") ? Number(last.dataset.virtualIndex) + 1 : 0;
  });
  try {
    return await end.jsonValue();
  } finally {
    await end.dispose();
  }
};
/**
 * Whether the column heads stand at the top of the pane's scroll (sticky), and the values that end in "…" in the rows
 * drawn, a customer's name or any cell: every value of the fixture fits its column at 1440 px and wider, as in the mockup.
 */
const heads = (tab: Page) =>
  table(tab).evaluate((element) => {
    const scroller = element.closest(".k2-scroll")!;
    const head = element.querySelector("thead th")!;
    return {
      stuck: Math.round(head.getBoundingClientRect().top) === Math.round(scroller.getBoundingClientRect().top),
      cut: [...element.querySelectorAll<HTMLElement>(".gv-cust-nm, tbody td")]
        .filter((value) => value.scrollWidth > value.clientWidth)
        .map((value) => value.innerText),
    };
  });
/** The pane's scroller: its offset, and the place of the first row whose top is in view. */
const place = (tab: Page) =>
  table(tab).evaluate((element) => {
    const scroller = element.closest<HTMLElement>(".k2-scroll")!;
    const top = scroller.getBoundingClientRect().top + 34;
    const first = [...element.querySelectorAll<HTMLElement>("[data-virtual-index]")].find(
      (row) => row.getBoundingClientRect().top >= top - 1,
    );
    return { offset: scroller.scrollTop, index: Number(first?.dataset.virtualIndex) };
  });
/** Waits until the pane's offset stays the same across two reads 200 ms apart. */
const still = (tab: Page) =>
  tab.waitForFunction(
    () => {
      const scroller = document.querySelector<HTMLElement>(".gv-tbl")?.closest<HTMLElement>(".k2-scroll");
      if (!scroller) return false;
      const now = String(scroller.scrollTop);
      const same = scroller.dataset.testTop === now;
      scroller.dataset.testTop = now;
      return same;
    },
    undefined,
    { polling: 200 },
  );
/** Waits until a drawn row stands at the top of the pane's view, under the sticky column head. */
const covered = (tab: Page) =>
  tab.waitForFunction(() => {
    const scroller = document.querySelector<HTMLElement>(".gv-tbl")?.closest<HTMLElement>(".k2-scroll");
    if (!scroller) return false;
    const top = scroller.getBoundingClientRect().top + 34;
    return [...scroller.querySelectorAll<HTMLElement>("[data-virtual-index]")].some((row) => {
      const box = row.getBoundingClientRect();
      return box.top <= top + 1 && box.bottom > top;
    });
  });
/** The WCAG contrast of each coloured chip's words to its ground in the table, as the browser paints both. */
const chipContrasts = (tab: Page) =>
  table(tab)
    .locator("td [data-k2-part=Chip]")
    .evaluateAll((chips) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const pen = canvas.getContext("2d", { willReadFrequently: true });
      if (!pen) return [];
      const light = (color: string) => {
        pen.clearRect(0, 0, 1, 1);
        pen.fillStyle = color;
        pen.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0] = [...pen.getImageData(0, 0, 1, 1).data].map((value) => {
          const s = value / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return chips.map((chip) => {
        const style = getComputedStyle(chip);
        const [a, b] = [light(style.color), light(style.backgroundColor)];
        return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 10) / 10;
      });
    });
/** The shell names the table on the phone, as `table/page.tsx` gives it (`headTitle="page"`). */
const shellOf = (address: string) => {
  const label = werkstattSchema.tables.find((t) => t.name === address.split(/[/?]/)[5])?.label;
  return label ? { title: label, headTitle: "page" as const } : undefined;
};
const open = (address: string, view = wide, engine = werkstatt.engine, calls?: { method: string; path: string; body: unknown }[]) =>
  openV2(view, address, (tab) => serveWerkstatt(tab, engine, calls), shellOf(address));

describe("Tabelle", () => {
  test("even a table containing only long text has a visible record link on phones", async () => {
    const props = (await tableProps(werkstatt.engine, TABLE, ""))!;
    const row = props.page.rows[0]!;
    const { tab, context } = await openV2(phone, TABLE, async (tab) => {
      await tab.route("**/__grids-view/**", (route) =>
        route.fulfill({
          json: {
            ...props,
            table: { ...props.table, finalise: undefined, fields: [{ type: "longtext", name: "details", label: "Details" }] },
            page: { ...props.page, rows: [row] },
          },
        }),
      );
    });
    try {
      const link = tab.locator(".gv-c-lead a");
      await link.waitFor({ state: "visible" });
      expect(await link.innerText()).toContain(String(row.id));
      expect(await link.getAttribute("href")).toEndWith("/" + row.id);
    } finally {
      await context.close();
    }
  }, 30000);
  test("the configured title leads and zero stays in the amount column and group total", async () => {
    const props = (await tableProps(werkstatt.engine, TABLE, "?group=state"))!;
    const { tab, context } = await openV2(phone, ALLE, async (tab) => {
      await tab.route("**/__grids-view/**", (route) =>
        route.fulfill({
          json: {
            ...props,
            titleField: "zweck",
            table: { ...props.table, fields: [...props.table.fields, { type: "text", name: "zweck", label: "Zweck" }] },
            page: {
              ...props.page,
              groups: props.page.groups.map((group) => ({ ...group, sums: { ...group.sums, brutto: 0 } })),
              rows: props.page.rows.map((row) => ({ ...row, zweck: "Reparatur", brutto: 0, ust: 123 })),
            },
          },
        }),
      );
    });
    try {
      expect(await words(tab.locator(".gv-cust-nm").first())).toBe("Reparatur");
      expect(await words(tab.locator(".gv-pamt").first())).toBe("0,00 €");
      await tab.setViewportSize({ width: 1280, height: 900 });
      await tab.locator(".gv-grp-more").first().waitFor({ state: "visible" });
      expect(await words(tab.locator(".gv-grp").first())).toContain("Brutto 0,00 €");
    } finally {
      await context.close();
    }
  }, 30000);
  test("counting the held rows waits for the end window after a delayed scroll event", async () => {
    const { context, tab, errors } = await open(ALLE);
    let reading: Promise<number> | undefined;
    try {
      // Hold delivery of the scroll, as a busy browser can, while layout and its frames still settle.
      await table(tab).evaluate((element) => {
        const scroller = element.closest<HTMLElement>(".k2-scroll")!;
        const hold = (event: Event) => {
          if (event.target !== scroller) return;
          event.stopImmediatePropagation();
          scroller.dataset.testScrollHeld = "true";
        };
        document.addEventListener("scroll", hold, true);
        window.__gridsReleaseEndScroll = () => {
          document.removeEventListener("scroll", hold, true);
          scroller.dispatchEvent(new Event("scroll"));
          delete window.__gridsReleaseEndScroll;
        };
      });
      let finished = false;
      reading = held(tab).then((count) => {
        finished = true;
        return count;
      });
      await tab.waitForFunction(
        () => document.querySelector<HTMLElement>(".gv-tbl")?.closest<HTMLElement>(".k2-scroll")?.dataset.testScrollHeld === "true",
      );
      await settled(tab);
      expect(finished).toBe(false);
      await tab.evaluate(() => window.__gridsReleaseEndScroll?.());
      expect(await reading).toBe(102);
      expect(errors).toEqual([]);
    } finally {
      try {
        await tab.evaluate(() => window.__gridsReleaseEndScroll?.());
        await reading;
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("groups the records by state with the groups' counts and sums, and pages the rest from the records API", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      const text = await words(table(tab));
      expect(text).toContain("Nicht finalisiert\t");
      expect(text).toContain("3 · Netto 1.139,17 €");
      expect(text).toContain("211 · Netto 40.598,55 € · USt 7.713,85 € · Brutto 48.312,40 €");
      // the engine numbers the invoices as it finalises them, oldest first
      expect(text).toContain("RE-2026-00211");
      // 100 records under their two group heads, then the next pages after the last row shown
      expect(await held(tab)).toBe(102);
      await tab.getByRole("button", { name: "114 weitere" }).click();
      await tab.getByRole("button", { name: "14 weitere" }).waitFor();
      expect(await held(tab)).toBe(202);
      await tab.getByRole("button", { name: "14 weitere" }).click();
      await tab.getByRole("button", { name: "14 weitere" }).waitFor({ state: "detached" });
      expect(await held(tab)).toBe(216);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter lives in the address; a box selects a row and the count stays the table's, as in the mockup; reset loads all again", async () => {
    const { context, tab, errors } = await open(`${TABLE}?state=draft`);
    try {
      expect(await rows(tab).count()).toBe(3);
      expect(await words(tab.locator(".gv-count"))).toContain("3 von 214");
      await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).check();
      await settled(tab);
      expect(await words(tab.locator(".gv-count"))).toContain("3 von 214");
      // The menu stays reachable on the selected row.
      await tab.mouse.move(0, 0);
      await tab.getByRole("button", { name: "Aktionen für Mia Lindqvist" }).waitFor({ state: "visible" });
      await shoot(tab, "table-filtered-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    const empty = await open(`${TABLE}?state=draft&bestellnummer=gibt-es-nicht`);
    try {
      await empty.tab.getByText("Keine Rechnungen für diese Filter").waitFor();
      await empty.tab.getByRole("link", { name: "Filter zurücksetzen" }).click();
      await empty.tab.getByRole("button", { name: "114 weitere" }).waitFor();
      expect(new URL(empty.tab.url()).search).toBe("");
      expect(empty.errors).toEqual([]);
    } finally {
      await empty.context.close();
    }
  }, 60_000);

  test("a search in the address filters nothing: the page shows no search field, so nothing filters out of sight", async () => {
    const { context, tab, errors } = await open(`${TABLE}?q=gibt-es-nicht`);
    try {
      expect(await held(tab)).toBe(100);
      expect(await tab.locator(".gv-count").count()).toBe(0);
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
      await tab.waitForFunction(
        () => document.querySelectorAll("table.gv-tbl tbody tr:not(.gv-grp, .gv-more, .k2-virtual-gap)").length === 2,
      );
      expect(calls).toEqual([
        { method: "DELETE", path: `/api/grids/bases/werkstatt/tables/rechnungen/records/${own.ids.get("re-mia")}`, body: null },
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
        expect(await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).isChecked()).toBe(true);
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
        await shoot(tab, `table-worst-light-${view.name}`);
        expect(await held(tab)).toBe(102);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("rows of records that name nothing still link to their records", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/notizen", view);
      try {
        const links = await table(tab)
          .locator("a.gv-cust")
          .evaluateAll((all) => all.map((link) => link.getAttribute("href")));
        expect(links).toEqual([3, 2, 1].map((id) => `/app/grids/werkstatt/notizen/${id}`));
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
      const config = await openV2(view, "/app/grids/werkstatt/rechnungen/konfiguration");
      try {
        const hint = config.tab.getByText("Tabellen richtest du am Computer ein");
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
    const { context, tab, errors } = await open("/app/grids/werkstatt/kunden?group=stammkunde");
    try {
      const heads = await table(tab).locator("tr.gv-grp").allInnerTexts();
      expect(heads.map((head) => head.replace(/\s+/g, " ").trim())).toEqual(["Nein 6", "Ja 4"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a choice with colours shows its options as chips in their colour, in the table and in a finalised record", async () => {
    const own = await werkstattEngine();
    const anna = { id: "account:anna" };
    const zahlart = {
      name: "zahlart",
      label: "Zahlart",
      type: "select" as const,
      options: ["Überweisung", "Karte", "Bar"],
      colors: { Karte: "blue" as const, Bar: "emerald" as const },
    };
    // one table per step, as the configuration saves them
    for (const name of ["kunden", "rechnungen"]) {
      const schema = own.engine.schema;
      await applySchema(
        own.engine,
        anna,
        { ...schema, tables: schema.tables.map((t) => (t.name === name ? { ...t, fields: [...t.fields, zahlart] } : t)) },
        { expectVersion: schema.version, backupName: `vor Zahlart in ${name}` },
      );
    }
    const customers = await own.engine.store.query("SELECT id FROM kunden ORDER BY id");
    for (const [index, customer] of customers.entries())
      await own.engine.update(anna, "kunden", Number(customer.id), { zahlart: zahlart.options[index % 4] ?? null });
    const invoice = await own.engine.insert(anna, "rechnungen", {
      kunde: Number(customers[0]!.id),
      datum: "2026-11-30",
      zahlart: "Karte",
      positionen: [{ bezeichnung: "Werkstattleistung", menge: 1_000, einzelpreis: 1_000_000, ust_satz: 1_900 }],
    });
    const net = Number((await own.engine.get("rechnungen", invoice))!.netto);
    await own.engine.finalise(anna, "rechnungen", invoice, { ust: 1_900, brutto: net + 1_900 });
    const tint = (chip: Locator) => chip.evaluate((element) => (element as HTMLElement).style.getPropertyValue("--k2-c"));

    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/kunden", view, own.engine);
      try {
        if (view === phone) {
          // the phone row is the name and two quiet values in words, as the mockup draws it: no chip in that line
          await tab.locator(".gv-pmeta", { hasText: "Karte" }).first().waitFor();
          expect(await tab.locator("[data-k2-part=Chip]").filter({ visible: true }).count()).toBe(0);
        } else {
          await table(tab).locator("td [data-k2-part=Chip]").first().waitFor();
          expect(await tint(table(tab).locator("td [data-k2-part=Chip]", { hasText: "Karte" }).first())).toBe(BLUE);
          expect(await tint(table(tab).locator("td [data-k2-part=Chip]", { hasText: "Bar" }).first())).toBe(EMERALD);
          // an option without a colour stays plain words
          expect(await table(tab).locator("td [data-k2-part=Chip]", { hasText: "Überweisung" }).count()).toBe(0);
          expect(await words(table(tab))).toContain("Überweisung");
        }
        await shoot(tab, `table-option-colors-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        if (view === wide) {
          // axe cannot read a colour mixed by `color-mix`: the chips' words are measured against their ground here
          expect(Math.min(...(await chipContrasts(tab)))).toBeGreaterThanOrEqual(4.5);
          await tab.emulateMedia({ colorScheme: "dark" });
          await tab.evaluate(
            () => document.documentElement.classList.replace("light", "dark") || document.documentElement.classList.add("dark"),
          );
          await settled(tab);
          await shoot(tab, `table-option-colors-dark-${view.name}`);
          expect(await axeViolations(tab)).toEqual([]);
          const dark = await chipContrasts(tab);
          expect(dark.length).toBe(5);
          expect(Math.min(...dark)).toBeGreaterThanOrEqual(4.5);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }

    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(`${TABLE}/${invoice}`, view, own.engine);
      try {
        await tab.getByRole("heading", { level: 1, name: "RE-2026-00212" }).waitFor();
        expect(await tint(tab.locator("dd [data-k2-part=Chip]", { hasText: "Karte" }))).toBe(BLUE);
        await shoot(tab, `record-option-colors-light-${view.name}`);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("a coloured choice that leads its table shows as its chip inside the record link, and every palette colour reads in light and dark", async () => {
    const own = await werkstattEngine();
    const anna = { id: "account:anna" };
    // a table without a text or reference field: its choice leads the row
    const options = BASE_COLORS.map((color) => `Art ${color}`);
    const schema = own.engine.schema;
    await applySchema(
      own.engine,
      anna,
      {
        ...schema,
        tables: [
          ...schema.tables,
          {
            name: "zahlarten",
            label: "Zahlarten",
            record: "Zahlart",
            fields: [
              {
                name: "art",
                label: "Art",
                type: "select",
                options,
                colors: Object.fromEntries(BASE_COLORS.map((color) => [`Art ${color}`, color])),
              },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: schema.version, backupName: "vor Zahlarten" },
    );
    const ids = new Map<string, number>();
    for (const option of options) ids.set(option, await own.engine.insert(anna, "zahlarten", { art: option }));
    const lead = (tab: Page, option: string) => table(tab).locator("td.gv-c-lead a.gv-cust", { hasText: option });

    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/zahlarten", view, own.engine);
      try {
        await lead(tab, "Art blue").waitFor();
        for (const [index, color] of BASE_COLORS.entries()) {
          const link = lead(tab, options[index]!);
          // the record link stays: the chip stands inside it
          expect(await link.getAttribute("href")).toBe(`/app/grids/werkstatt/zahlarten/${ids.get(options[index]!)}`);
          const chip = link.locator("[data-k2-part=Chip]");
          expect(await chip.filter({ visible: true }).count()).toBe(1);
          // the chip is the row's mark: no face beside it in a second colour
          expect(await link.locator("[data-k2-part=Avatar]").count()).toBe(0);
          // a row of one line stands in the middle of its row, on the phone too
          const [box, row] = await Promise.all([chip.boundingBox(), link.locator("xpath=ancestor::td[1]").boundingBox()]);
          expect(box !== null && row !== null && Math.abs(box.y + box.height / 2 - (row.y + row.height / 2)) <= 1).toBe(true);
          // ...and keeps the row's measure: 58 px on the phone, as every other row
          if (view === phone) expect(row?.height).toBe(58);
          expect(await chip.evaluate((element) => (element as HTMLElement).style.getPropertyValue("--k2-c"))).toBe(optionColor(color));
        }
        await shoot(tab, `table-option-colors-lead-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        if (view === wide) {
          // axe cannot read a colour mixed by `color-mix`: each of the nine chips' words against its ground, light and dark
          const light = await chipContrasts(tab);
          expect(light.length).toBe(BASE_COLORS.length);
          expect(Math.min(...light)).toBeGreaterThanOrEqual(4.5);
          await tab.emulateMedia({ colorScheme: "dark" });
          await tab.evaluate(
            () => document.documentElement.classList.replace("light", "dark") || document.documentElement.classList.add("dark"),
          );
          await settled(tab);
          await shoot(tab, `table-option-colors-lead-dark-${view.name}`);
          expect(await axeViolations(tab)).toEqual([]);
          const dark = await chipContrasts(tab);
          expect(dark.length).toBe(BASE_COLORS.length);
          expect(Math.min(...dark)).toBeGreaterThanOrEqual(4.5);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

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
      await tab.getByRole("button", { name: "114 weitere" }).waitFor();
      await tab.goBack();
      await tab.waitForFunction(
        () => document.querySelectorAll("table.gv-tbl tbody tr:not(.gv-grp, .gv-more, .k2-virtual-gap)").length === 3,
      );
      expect(new URLSearchParams(new URL(tab.url()).search).get("q")).toBe("gibt-es-nicht");
      expect(asked.length).toBeGreaterThan(0);
      for (const body of asked) expect(body).not.toHaveProperty("search");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("N weitere asks for the page after the last row shown, by its keyset cursor, and keeps only the rows in view", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      const asked: Record<string, unknown>[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/query")) asked.push(request.postDataJSON());
      });
      await tab.getByRole("button", { name: "114 weitere" }).click();
      await tab.getByRole("button", { name: "14 weitere" }).waitFor();
      // the last row shown was a finalised invoice: the next page continues its group after it, never at an offset
      expect(asked).toHaveLength(1);
      expect(asked[0]).not.toHaveProperty("offset");
      expect(asked[0]?.after).toMatchObject({ groupField: "state", group: "final" });
      expect(typeof (asked[0]?.after as { id?: unknown } | undefined)?.id).toBe("number");
      expect(await rows(tab).count()).toBeLessThanOrEqual(WINDOW);
      // the end of the list: the rows of the second page and "14 weitere" after them
      expect(await held(tab)).toBe(202);
      // scrolled to the end: the column heads hold at the pane's top, and no name of a customer ends in "…"
      expect(await heads(tab)).toEqual({ stuck: true, cut: [] });
      await shoot(tab, "table-more-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    // on a wider screen the customers' column takes the room the others leave
    const { context: wider, tab: big, errors: bigErrors } = await open(ALLE, { ...wide, width: 1920, name: "1920" });
    try {
      expect(await heads(big)).toEqual({ stuck: true, cut: [] });
      await shoot(big, "table-light-1920");
      await big.getByRole("button", { name: "114 weitere" }).click();
      await big.getByRole("button", { name: "14 weitere" }).waitFor();
      expect(await held(big)).toBe(202);
      expect(await heads(big)).toEqual({ stuck: true, cut: [] });
      await shoot(big, "table-more-light-1920");
      expect(bigErrors).toEqual([]);
    } finally {
      await wider.close();
    }
  }, 60_000);

  test("a record deleted between two pages ends the list only where no record follows", async () => {
    // 201 customers: after the first page one of its rows is deleted, so after the second page as many rows are shown as
    // still match, and one more follows them
    const own = await werkstattEngine();
    const before = (await tablePage(own.engine, "kunden", { limit: 1 })).matching;
    for (let n = before; n < 201; n++) await own.engine.insert({ id: "account:anna" }, "kunden", { name: `Kunde ${n}` });
    const { context, tab, errors } = await open("/app/grids/werkstatt/kunden", wide, own.engine);
    try {
      const href = await rows(tab).first().locator("a[href*='/kunden/']").first().getAttribute("href");
      await own.engine.delete({ id: "account:anna" }, "kunden", Number(href!.split("/").at(-1)));
      await tab.getByRole("button", { name: "101 weitere" }).click();
      await tab.getByRole("button", { name: "1 weitere" }).click();
      await tab.getByRole("button", { name: / weitere$/ }).waitFor({ state: "detached" });
      // the deleted row stays shown until the table reads again; the last customer is reached
      expect(await held(tab)).toBe(201);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("reload and Back after three pages read the rows again in one request and come back to the place", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      await tab.getByRole("button", { name: "114 weitere" }).click();
      await tab.getByRole("button", { name: "14 weitere" }).click();
      await tab.getByRole("button", { name: / weitere$/ }).waitFor({ state: "detached" });
      // a place in the second page, far past the server's first
      await table(tab).evaluate((element) => {
        element.closest<HTMLElement>(".k2-scroll")!.scrollTop = 150 * 44;
      });
      await settled(tab);
      const there = await place(tab);
      expect(there.index).toBeGreaterThan(140);
      // the place is kept under the base, the table and the list state, so another base's table of the same name has its own
      expect(
        await tab.evaluate(() => Object.keys(sessionStorage).some((key) => key.startsWith("k2-virtual:grids-table:werkstatt:rechnungen:"))),
      ).toBe(true);
      const asked: Record<string, unknown>[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/query")) asked.push(request.postDataJSON());
      });
      const comesBack = async (navigate: () => Promise<unknown>) => {
        // Module top-level await does not hold document load: the fixture can still be reading its view then.
        // Hold that response until the restoration predicate has seen the new document without its table.
        const render = Promise.withResolvers<void>();
        await tab.route(
          "**/__grids-view**",
          async (route) => {
            await render.promise;
            await route.fallback();
          },
          { times: 1 },
        );
        const restored = (offset: number) => document.querySelector(".gv-tbl")?.closest<HTMLElement>(".k2-scroll")?.scrollTop === offset;
        try {
          const reading = tab.waitForRequest("**/__grids-view**");
          await navigate();
          await reading;
          expect(await table(tab).count()).toBe(0);
          expect(await tab.evaluate(restored, there.offset)).toBe(false);
          render.resolve();
          await tab.waitForFunction(restored, there.offset);
          await settled(tab);
          // after the server's first page, the other 114 rows in one request after its last row
          expect(asked).toHaveLength(1);
          expect(asked[0]).toMatchObject({ limit: 114, after: { groupField: "state", group: "final" } });
          expect(await place(tab)).toEqual(there);
          expect(await tab.getByRole("button", { name: / weitere$/ }).count()).toBe(0);
          expect(await held(tab)).toBe(216);
        } finally {
          render.resolve();
        }
      };
      await comesBack(() => tab.reload());
      // Back from a record: as after the reload
      await table(tab).evaluate((element) => {
        element.closest<HTMLElement>(".k2-scroll")!.scrollTop = 150 * 44;
      });
      await settled(tab);
      expect(await place(tab)).toEqual(there);
      asked.length = 0;
      await tab.goto(`${new URL(tab.url()).origin}/app/grids/werkstatt/rechnungen/1`);
      // the record's page stands, its scripts loaded, before Back leaves it
      await tab.waitForLoadState("networkidle");
      await settled(tab);
      await comesBack(() => tab.goBack());
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("a reload reads more rows than one request may again, in requests one after the other, and keeps their number", async () => {
    // 2,400 rows held: past the server's page of 100, at most 1,000 in one request, so three follow each other
    const own = await werkstattEngine();
    const before = (await tablePage(own.engine, "kunden", { limit: 1 })).matching;
    for (let n = before; n < 2500; n++) await own.engine.insert({ id: "account:anna" }, "kunden", { name: `Kunde ${n}` });
    const { context, tab, errors } = await open("/app/grids/werkstatt/kunden", wide, own.engine);
    try {
      await tab.waitForFunction(() => (history.state as { gridsTable?: { rows: number } } | null)?.gridsTable?.rows === 100);
      // 1,100 rows loaded and the view past the first 1,000 of them: the place a reload comes back to
      for (let rows = 200; rows <= 1100; rows += 100) {
        await tab.getByRole("button", { name: / weitere$/ }).click();
        await tab.waitForFunction((count) => (history.state as { gridsTable?: { rows: number } } | null)?.gridsTable?.rows === count, rows);
      }
      // near the place, then the last 100 px with the wheel, as a person scrolls: in Chromium the window can miss a lone
      // jump of the offset after pages were appended until the next scroll comes (an engine matter of its own)
      await table(tab).evaluate((element) => {
        element.closest<HTMLElement>(".k2-scroll")!.scrollTop = 1050 * 44 - 100;
      });
      await table(tab).hover();
      await tab.mouse.wheel(0, 100);
      // read the place once the scroll stands still (WebKit scrolls smoothly) and a drawn row stands at the top of the view
      await still(tab);
      await covered(tab);
      const there = await place(tab);
      expect(there.index).toBeGreaterThan(1000);
      await tab.evaluate(() => {
        const state = history.state as { gridsTable: { key: string; rows: number } };
        history.replaceState({ ...state, gridsTable: { ...state.gridsTable, rows: 2400 } }, "");
      });
      const asked: Record<string, unknown>[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/query")) asked.push(request.postDataJSON());
      });
      await tab.reload();
      // 2,400 of the 2,500 customers stand again: the 100 after them are still to load
      await tab.getByRole("button", { name: "100 weitere" }).waitFor();
      await covered(tab);
      expect(asked.map((body) => body.limit)).toEqual([1000, 1000, 300]);
      // the same place: the offset and the first row in view
      expect(await place(tab)).toEqual(there);
      expect(await held(tab)).toBe(2400);
      expect(await tab.evaluate(() => (history.state as { gridsTable: { rows: number } }).gridsTable.rows)).toBe(2400);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);

  test("a place still waiting for its rows gives way to a scroll of one's own, and the rows still load", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      await tab.getByRole("button", { name: "114 weitere" }).click();
      await tab.getByRole("button", { name: "14 weitere" }).click();
      await tab.getByRole("button", { name: / weitere$/ }).waitFor({ state: "detached" });
      await table(tab).evaluate((element) => {
        element.closest<HTMLElement>(".k2-scroll")!.scrollTop = 150 * 44;
      });
      await settled(tab);
      // the rows a reload reads again wait until the test lets them through
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route("**/query", async (route) => {
        await gate;
        await route.fallback();
      });
      await tab.reload();
      await settled(tab);
      // a scroll of one's own while they wait
      await table(tab).hover();
      await tab.mouse.wheel(0, 1200);
      await settled(tab);
      const scrolled = (await place(tab)).offset;
      expect(scrolled).toBeGreaterThan(600);
      expect(scrolled).toBeLessThan(3000);
      release();
      await tab.getByRole("button", { name: / weitere$/ }).waitFor({ state: "detached" });
      await settled(tab);
      // the rows came, and the view stayed where it was scrolled to
      expect(Math.abs((await place(tab)).offset - scrolled)).toBeLessThanOrEqual(2);
      expect(await held(tab)).toBe(216);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("1,200 more customers with worst-case names: each next page appends, and the page holds only the rows in view", async () => {
    const own = await werkstattEngine();
    const worst = ["Aleksandra Wiśniewska-Kowalczyk", "ZweiradwerkstattBodenseeErsatzteilversorgung", "李明 🚲", "J"];
    for (let n = 0; n < 1200; n++)
      await own.engine.insert({ id: "account:anna" }, "kunden", { name: `${worst[n % worst.length]} ${n}`, stammkunde: n % 3 === 0 });
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/kunden", view, own.engine);
      try {
        // ten next pages: the first 1,100 customers, never more than a window of them in the page
        for (let next = 1; next <= 10; next++) {
          const more = tab.getByRole("button", { name: / weitere$/ });
          const label = (await more.innerText()).trim();
          await more.click();
          await tab.waitForFunction(
            (before) =>
              [...document.querySelectorAll("button")].some(
                (button) => /weitere$/.test(button.textContent?.trim() ?? "") && button.textContent?.trim() !== before,
              ),
            label,
          );
          expect(await rows(tab).count()).toBeLessThanOrEqual(WINDOW);
        }
        expect(await held(tab)).toBe(1100);
        expect(await rows(tab).count()).toBeLessThanOrEqual(WINDOW);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await shoot(tab, `table-1100-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 180_000);
});
