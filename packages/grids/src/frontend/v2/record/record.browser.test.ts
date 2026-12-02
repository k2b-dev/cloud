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

// A record of Grids v2 (mockup cloud-dev/grids-v2-neu v19, part 5, approved), in a real browser inside the Cloud
// shell: the flat field list with the compact list editor, computed sums that follow the rows, a missing value as a
// red ring with one sentence, a rule of the table under the head with the way to its field, the phone's list of rows,
// and the v2 rules and axe at 1440 and 390 px.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const MIA = "/app/grids/v2/werkstatt/rechnungen/re-mia";
const CAMPUS = "/app/grids/v2/werkstatt/rechnungen/re-campus";
/** Text as a person reads it: the narrow spaces of numbers and units as plain spaces. */
const words = async (locator: { innerText: () => Promise<string> }) => (await locator.innerText()).replace(/[  ]/g, " ");
const bar = (tab: Page) => tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
const cell = (tab: Page, column: string, row: number) => tab.getByRole("textbox", { name: `${column}, Zeile ${row}`, exact: true });

describe("Datensatz", () => {
  test("long names, missing people and mixed scripts keep the record and its rows inside the screen", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, `${MIA}?variant=worst`);
      try {
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        if (view === phone) {
          const gap = await tab
            .locator(".gv-fl dt")
            .filter({ hasText: "Leistungsdatum" })
            .evaluate((label) => {
              const text = document.createRange();
              text.selectNodeContents(label);
              return (label.nextElementSibling?.getBoundingClientRect().left ?? 0) - text.getBoundingClientRect().right;
            });
          expect(gap).toBeGreaterThanOrEqual(4);
          const visible = await tab.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>(".gv-pr-top b, .gv-pp")].every((item) => {
              const box = item.getBoundingClientRect();
              return box.right <= innerWidth - 16 && item.scrollWidth <= item.clientWidth;
            }),
          );
          expect(visible).toBe(true);
        }
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await shoot(tab, `record-worst-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("keeps the v2 rules and axe at 1440 and 390 px", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, MIA);
      try {
        await shoot(tab, `record-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("rows change the sums at once; a row without its name is a red ring and one sentence, and saving says why not", async () => {
    const { context, tab, errors } = await openV2(wide, MIA);
    try {
      const record = tab.locator(".gv-rec");
      expect(await words(record)).toContain("Netto\n223,56 €");
      await cell(tab, "Menge", 3).fill("1");
      await cell(tab, "Menge", 3).press("Tab");
      await settled(tab);
      expect(await cell(tab, "Menge", 3).inputValue()).toBe("1,000");
      expect(await bar(tab).innerText()).toContain("1 Änderung");
      await tab.getByRole("button", { name: "Zeile", exact: true }).click();
      await cell(tab, "Einzelpreis", 4).fill("12,4");
      await cell(tab, "Einzelpreis", 4).press("Tab");
      await settled(tab);
      expect(await cell(tab, "Einzelpreis", 4).inputValue()).toMatch(/^12,4000\s€$/);
      expect(await tab.locator(".gv-perr").innerText()).toContain("Zeile 4: Bezeichnung fehlt.");
      expect(await cell(tab, "Bezeichnung", 4).getAttribute("aria-invalid")).toBe("true");
      expect(await bar(tab).innerText()).toContain("2 Änderungen");
      // the row without its name is no part of the record yet: the sum stays 217,32 € as in the mockup
      expect(await words(record)).toContain("Netto\n217,32 €");
      await shoot(tab, "record-a-light-1440");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await bar(tab).getByText("Zeile 4: Bezeichnung fehlt.").waitFor();
      await cell(tab, "Bezeichnung", 4).fill("Schlauch 28 Zoll");
      await bar(tab).getByRole("button", { name: "Erneut versuchen" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the grid keeps its approved measures: rows of 32 px with their line, a square ring in the focus, 49 px on the phone", async () => {
    const heights = (rows: Element[]) => rows.map((row) => row.getBoundingClientRect().height);
    const desk = await openV2(wide, MIA);
    try {
      await settled(desk.tab);
      expect(await desk.tab.locator(".gv-grid tbody tr").evaluateAll(heights)).toEqual([32, 32, 32, 32]);
      await cell(desk.tab, "Menge", 1).focus();
      await settled(desk.tab);
      expect(await cell(desk.tab, "Menge", 1).evaluate((input) => getComputedStyle(input).borderRadius)).toBe("0px");
      expect(await desk.tab.locator(".gv-grid tbody tr").evaluateAll(heights)).toEqual([32, 32, 32, 32]);
      expect(desk.errors).toEqual([]);
    } finally {
      await desk.context.close();
    }
    const hand = await openV2(phone, MIA);
    try {
      await settled(hand.tab);
      expect(await hand.tab.locator(".gv-pr").evaluateAll(heights)).toEqual([49, 49, 49]);
      expect(hand.errors).toEqual([]);
    } finally {
      await hand.context.close();
    }
  }, 60_000);

  test("up and down move between the rows of a column; Enter in the last row adds one", async () => {
    const { context, tab, errors } = await openV2(wide, MIA);
    try {
      await cell(tab, "Menge", 1).focus();
      await tab.keyboard.press("ArrowDown");
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Menge, Zeile 2");
      await cell(tab, "Bezeichnung", 3).focus();
      await tab.keyboard.press("Enter");
      await cell(tab, "Bezeichnung", 4).waitFor();
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Bezeichnung, Zeile 4");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a rule the record breaks stands under the head, with the way to its field", async () => {
    const { context, tab, errors } = await openV2(wide, CAMPUS);
    try {
      await cell(tab, "Bezeichnung", 1).fill("Lastenrad, Wartung");
      await cell(tab, "Bezeichnung", 1).press("Tab");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      const problem = tab.locator(".gv-rec-err");
      await problem.waitFor();
      expect(await problem.innerText()).toContain("Nicht gespeichert. Campus-Café Nord braucht immer eine Bestellnummer.");
      await shoot(tab, "record-c-light-1440");
      await problem.getByRole("button", { name: "Zum Feld Bestellnummer" }).click();
      expect(await tab.evaluate(() => document.activeElement?.id)).toBe("gv-f-bestellnummer");
      await tab.keyboard.type("CN-2026-118");
      await bar(tab).getByRole("button", { name: "Erneut versuchen" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the rows are a list; a row opens to edit and Fertig applies it", async () => {
    const { context, tab, errors } = await openV2(phone, MIA);
    try {
      const rows = tab.getByRole("list", { name: "Positionen" });
      await rows.waitFor();
      expect(await words(rows)).toContain("Arbeitszeit Inspektion\n210,08 €");
      await rows.getByRole("button", { name: /Kabelbinder/ }).click();
      const dialog = tab.getByRole("dialog", { name: "Zeile 2" });
      await dialog.waitFor();
      await shoot(tab, "record-row-light-390");
      await dialog.getByRole("textbox", { name: "Menge" }).fill("6");
      await dialog.getByRole("button", { name: "Fertig" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(await words(rows)).toContain("Kabelbinder schwarz\n2,00 €");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
