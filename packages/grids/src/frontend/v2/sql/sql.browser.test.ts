import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../ui/test/browser";
import { WERKSTATT_BASE } from "../_fixtures/bases";
import {
  cutOutcome,
  openInvoicesOutcome,
  REVENUE_BY_CUSTOMER,
  sqlConsoleFixture,
  unknownTableOutcome,
  worstOutcome,
} from "../_fixtures/sql";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  origin,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  type View,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const laptop: View = { width: 1024, height: 768, touch: false, name: "1024" };
const CONSOLE = `/app/grids/v2/${WERKSTATT_BASE.id}/-/sql`;
/** The page as Cloud serves it: on the phone the shell's bar names the page and carries its one "…" (`page.tsx`). */
const openConsole = (view: View, address: string, configure: (tab: Page) => Promise<void>) =>
  openV2(view, address, configure, { title: "SQL-Konsole", headTitle: "page" }, { pageMenu: true });
type Call = { method: string; path: string; body: unknown };

/** Stands in for the console's API: a query with `json_each` is cut, one naming the table "kunde" fails. */
const serve = async (tab: Page) => {
  const calls: Call[] = [];
  await tab.route(`${origin}/api/grids/v2/bases/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postData() ? (request.postDataJSON() as Record<string, unknown>) : null;
    calls.push({ method: request.method(), path: url.pathname.replace(`/api/grids/v2/bases/${WERKSTATT_BASE.id}/sql`, ""), body });
    const path = calls.at(-1)!.path;
    if (path === "" && request.method() === "POST") {
      const sql = String(body?.sql ?? "");
      return route.fulfill({
        json: sql.includes("-- worst")
          ? worstOutcome
          : sql.includes("JOIN kunde ")
            ? unknownTableOutcome
            : sql.includes("json_each")
              ? cutOutcome()
              : openInvoicesOutcome,
      });
    }
    if (path === "/runs") return route.fulfill({ json: sqlConsoleFixture().runs });
    if (path === "/saved" && request.method() === "GET")
      return route.fulfill({
        json: {
          items: [
            {
              id: "9c7e1f20-3a4b-4c5d-8e6f-000000000098",
              name: "Seite zwei",
              sql: "SELECT 2",
              rows: null,
              updatedAt: "2026-11-30T08:00:00.000Z",
            },
          ],
          total: 40,
          next: null,
        },
      });
    if (path === "/saved" && request.method() === "POST")
      return route.fulfill({
        json: { id: "9c7e1f20-3a4b-4c5d-8e6f-000000000099", rows: null, ...body, updatedAt: "2026-11-30T09:42:00.000Z" },
      });
    if (request.method() === "DELETE") return route.fulfill({ json: null });
    return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Not found" } });
  });
  return calls;
};

const editor = (tab: Page) => tab.getByRole("textbox", { name: "SQL-Abfrage", exact: true });
const runButton = (tab: Page) => tab.getByRole("button", { name: /^Ausführen/ }).first();

describe("Grids v2 SQL console", () => {
  test("the first render is whole: the open saved query, the tables, no loading and no call", async () => {
    for (const view of [wide, phone]) {
      let calls: Call[] = [];
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        calls = await serve(tab);
      });
      try {
        expect(await editor(tab).inputValue()).toStartWith("-- Offene Rechnungen");
        // the query reads in the mono face, its words and its line numbers too, as the mockup draws it
        const faces = await tab.evaluate(() =>
          [".k2-codefield-num", ".k2-codefield-text", '.k2-codefield-token[data-kind="keyword"]'].map(
            (part) => getComputedStyle(document.querySelector(`.sq-ed ${part}`)!).fontFamily,
          ),
        );
        // the first face of each list, without the quotes only Chromium writes
        expect(faces.map((face) => face.split(",")[0]!.replaceAll('"', ""))).toEqual(["Geist Mono", "Geist Mono", "Geist Mono"]);
        expect(await tab.getByText("Noch nichts ausgeführt", { exact: true }).count()).toBe(1);
        expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
        expect(calls).toEqual([]);
        await shoot(tab, `sql-open-${view.name}`);
        expect(await axeViolations(tab)).toEqual([]);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("running shows the rows in the order written, with their types, and keeps the run in the history", async () => {
    for (const view of [wide, laptop, phone]) {
      let calls: Call[] = [];
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        calls = await serve(tab);
      });
      try {
        await runButton(tab).click();
        await tab.getByText("Campus-Café Nord", { exact: true }).waitFor();
        expect(calls[0]).toMatchObject({ method: "POST", path: "", body: { sql: sqlConsoleFixture().text } });
        const heads = await tab.locator(".sq-tbl th").allInnerTexts();
        expect(heads.map((head) => head.split(/\s+/)[0]).filter((head) => head !== "#")).toEqual([
          "nr",
          "kunde",
          "datum",
          "brutto",
          "offen",
        ]);
        expect(await tab.locator(".sq-meta").innerText()).toContain("18");
        await shoot(tab, `sql-result-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("⌘↵ runs; an error names its place, underlines it and inserts the name meant", async () => {
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      await editor(tab).fill(REVENUE_BY_CUSTOMER);
      await editor(tab).press("ControlOrMeta+Enter");
      const alert = tab.locator(".sq-err");
      expect(await alert.innerText()).toContain("Zeile 3, Zeichen 27: Die Tabelle „kunde“ gibt es nicht.");
      // the field marks the line's number and puts a wavy line under the word
      expect(await tab.locator(".sq-ed [data-marked]").innerText()).toBe("3");
      expect(await tab.locator(".sq-ed [data-mistake]").innerText()).toBe("kunde");
      await shoot(tab, "sql-error-1440");
      await alert.getByRole("button", { name: "Einsetzen", exact: true }).click();
      expect(await editor(tab).inputValue()).toContain("JOIN kunden AS k");
      expect(await tab.locator(".sq-err").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a result over 1 MB says it is cut and draws the first 1,000 rows", async () => {
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      await editor(tab).fill("SELECT r.nr, p.value ->> 'bezeichnung' AS bezeichnung\nFROM rechnungen AS r, json_each(r.positionen) AS p");
      await runButton(tab).click();
      await tab.getByText("Das Ergebnis ist bei 1 MB abgeschnitten.", { exact: false }).waitFor();
      expect(await tab.locator(".sq-tbl tbody tr").count()).toBe(1001);
      expect(await tab.locator(".sq-tbl tr.more").innerText()).toContain("5.214 weitere geladene Zeilen");
      await shoot(tab, "sql-cut-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("typing a name after an alias offers the fields of its table", async () => {
    const { context, tab, errors } = await openConsole(wide, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      const area = editor(tab);
      await area.click();
      await area.press("ControlOrMeta+End");
      await area.pressSequentially("\nAND r.br");
      const list = tab.getByRole("listbox");
      await list.waitFor();
      expect(await list.getByRole("option").first().innerText()).toContain("brutto");
      await shoot(tab, "sql-complete-1440");
      await area.press("Enter");
      expect(await area.inputValue()).toEndWith("AND r.brutto");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a query is saved under a name, deleted and brought back; a run of the history loads without running", async () => {
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      await tab.getByRole("button", { name: "Merken", exact: true }).click();
      const name = tab.getByRole("textbox", { name: "Name", exact: true });
      expect(await name.inputValue()).toBe("Offene Rechnungen, älteste zuerst");
      await name.fill("Umsatz je Monat");
      await tab.getByRole("button", { name: "Merken", exact: true }).last().click();
      const saved = tab.locator(".sq-side .h.sv").first();
      expect(await saved.innerText()).toContain("Umsatz je Monat");
      expect(await saved.innerText()).toContain("gerade gemerkt");
      expect(new URL(tab.url()).searchParams.get("q")).toBe("9c7e1f20-3a4b-4c5d-8e6f-000000000099");
      await shoot(tab, "sql-saved-1440");

      await tab.getByRole("button", { name: "Mehr zu Umsatz je Kunde", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Löschen", exact: true }).click();
      await tab.getByText("„Umsatz je Kunde“ gelöscht", { exact: true }).waitFor();
      expect(await tab.locator(".sq-side .h.sv").filter({ hasText: "Umsatz je Kunde" }).count()).toBe(0);

      await tab.locator(".sq-seg").getByText("Verlauf", { exact: true }).click();
      await tab.locator(".sq-side .h").nth(1).click();
      expect(await editor(tab).inputValue()).toStartWith("-- Umsatz je Kunde");
      expect(await tab.getByText("Noch nichts ausgeführt", { exact: true }).count()).toBe(1);
      await shoot(tab, "sql-history-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("the worst case keeps its shape: long names wrap or end in …, the page never scrolls sideways", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openConsole(view, `${CONSOLE}?worst`, async (tab) => {
        await serve(tab);
      });
      try {
        await runButton(tab).click();
        await tab.locator(".sq-tbl tbody tr").first().waitFor();
        const sideways = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(sideways).toBe(0);
        const cell = await tab.locator(".sq-tbl tbody tr").nth(1).locator("td").nth(2).boundingBox();
        expect(cell?.width).toBeLessThanOrEqual(481);
        await shoot(tab, `sql-worst-${view.name}`);
        if (view === wide) {
          await tab
            .locator(".sq-seg")
            .getByText(/^Gemerkt/)
            .click();
          await shoot(tab, "sql-worst-saved-1440");
          // a list longer than one page ends in "load more", which appends the next page
          await tab.getByRole("button", { name: "Weitere laden" }).click();
          await tab.getByText("Seite zwei").waitFor();
          expect(await tab.getByRole("button", { name: "Weitere laden" }).count()).toBe(0);
        }
        expect(await axeViolations(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("on the phone the side opens from the bar's menu as a sheet", async () => {
    const { context, tab, errors } = await openConsole(phone, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      await tab.getByRole("button", { name: "SQL-Konsole", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Gemerkt", exact: true }).click();
      const sheet = tab.getByRole("dialog", { name: "Gemerkt" });
      await sheet.waitFor();
      expect(await sheet.getByText("Ersatzteile unter Mindestbestand", { exact: true }).count()).toBe(1);
      await shoot(tab, "sql-saved-390");
      await sheet.getByText("Umsatz je Kunde", { exact: true }).click();
      expect(await editor(tab).inputValue()).toStartWith("-- Umsatz je Kunde");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
});
