import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { text as streamText } from "node:stream/consumers";
import type { Locator, Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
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
  expectResizableColumn,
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
import { listOf, type SqlRun } from "./model";

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const laptop: View = { width: 1024, height: 768, touch: false, name: "1024" };
const CONSOLE = `/app/grids/${WERKSTATT_BASE.id}/-/sql`;
/** The page as Cloud serves it: on the phone the shell's bar names the page (`page.tsx`). */
const openConsole = (view: View, address: string, configure: (tab: Page) => Promise<void>) =>
  openV2(view, address, configure, { title: "SQL-Konsole", headTitle: "page" });
type Call = { method: string; path: string; query: string; body: unknown };

/**
 * Stands in for the console's API: a query with `json_each` is cut, one naming the table "kunde" fails, and one with
 * "-- langsam" gets its answer only once `slow` is done. It keeps each run, as the server does, for the next look at the
 * history.
 */
const serve = async (tab: Page, slow?: Promise<void>) => {
  const calls: Call[] = [];
  const ran: SqlRun[] = [];
  await tab.route(`${origin}/api/grids/bases/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postData() ? (request.postDataJSON() as Record<string, unknown>) : null;
    calls.push({
      method: request.method(),
      path: url.pathname.replace(`/api/grids/bases/${WERKSTATT_BASE.id}/sql`, ""),
      query: url.search,
      body,
    });
    const path = calls.at(-1)!.path;
    if (path === "" && request.method() === "POST") {
      const sql = String(body?.sql ?? "");
      ran.unshift({
        id: String(100 + ran.length),
        sql,
        at: "2026-11-30T09:45:00.000Z",
        summary: { outcome: "rows", rows: 18, ms: 12, bytes: 2150, truncated: null },
      });
      const json = sql.includes("-- worst")
        ? worstOutcome
        : sql.includes("JOIN kunde ")
          ? unknownTableOutcome
          : sql.includes("json_each")
            ? cutOutcome()
            : openInvoicesOutcome;
      if (!sql.includes("-- langsam")) return route.fulfill({ json });
      await slow;
      // the console may have let go of the request meanwhile
      return route.fulfill({ json }).catch(() => undefined);
    }
    if (path === "/runs") return route.fulfill({ json: listOf([...ran, ...sqlConsoleFixture().runs.items]) });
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
    // a change to a saved query comes back as the saved query with that change
    if (path.startsWith("/saved/") && request.method() === "PATCH")
      return route.fulfill({
        json: {
          id: path.slice("/saved/".length),
          name: "Offene Rechnungen, älteste zuerst",
          rows: null,
          ...body,
          updatedAt: "2026-11-30T09:45:00.000Z",
        },
      });
    if (request.method() === "DELETE") return route.fulfill({ json: null });
    return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Not found" } });
  });
  return calls;
};

const editor = (tab: Page) => tab.getByRole("textbox", { name: "SQL-Abfrage", exact: true });
const runButton = (tab: Page) => tab.getByRole("button", { name: /^Ausführen/ }).first();
/** Shows a tab of the side; on the phone the side first takes the place of the editor. */
const showSide = async (tab: Page, view: View, which: "Tabellen" | "Gemerkt" | "Verlauf") => {
  if (view === phone) await tab.getByRole("button", { name: "Tabellen, gemerkte Abfragen und Verlauf", exact: true }).click();
  await tab.locator(".sq-seg").getByText(which, { exact: true }).click();
};
const isFocused = (target: Locator) => target.evaluate((element) => element === document.activeElement);
/** The tables follow a search a few at a time; the tree says so until the last one did. */
const treeDone = (tab: Page) => tab.locator(".sq-tree:not([aria-busy])").waitFor({ timeout: 20_000 });
/** Whether the note that an answer is from before an edit shows whole: the answer's line cuts what has no room in it. */
const noteShows = async (tab: Page) => {
  await settled(tab);
  return tab.locator(".sq-facts").evaluate((line) => {
    const [note, place] = [line.querySelector(".sq-old"), line].map((each) => each?.getBoundingClientRect());
    return !!note && !!place && note.width > 0 && note.left >= place.left && note.right <= place.right;
  });
};
/** A promise and what fulfils it: holds an answer of the server back until the test lets it go. */
const gate = () => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open: () => open(), opened };
};

describe("Grids v2 SQL console", () => {
  test("the context column has a full-height draggable separator", async () => {
    const { context, tab, errors } = await openConsole(wide, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      await expectResizableColumn(tab, ".sq-side");
      // as narrow as it gets, its three tabs still show and none goes into a "Mehr"
      await tab.getByRole("separator").last().press("Home");
      await settled(tab);
      expect(await tab.locator(".sq-seg").getByRole("button").filter({ visible: true }).allInnerTexts()).toEqual([
        "Tabellen",
        "Gemerkt",
        "Verlauf",
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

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
        // the base's tables in their own colour
        expect(await tab.locator('.sq-ed .k2-codefield-token[data-kind="table"]').allInnerTexts()).toEqual(["rechnungen", "kunden"]);
        // the editor is the console's area: no frame and no foot of its own, from one pane edge to the other, right under
        // the head without a line, the result's line under it
        const look = await tab.evaluate(() => {
          const field = document.querySelector<HTMLElement>(".sq-ed .k2-codefield")!;
          const main = document.querySelector<HTMLElement>(".sq-main")!;
          const result = document.querySelector<HTMLElement>(".sq-res")!;
          const [box, place, bar] = [field, main, document.querySelector(".sq-bar")!].map((each) => each.getBoundingClientRect());
          return {
            plain: field.hasAttribute("data-plain"),
            edge: getComputedStyle(field).borderTopWidth,
            corner: getComputedStyle(field).borderTopLeftRadius,
            foot: field.querySelector(".k2-codefield-foot") !== null,
            left: Math.round(box!.left - place!.left),
            right: Math.round(place!.right - Number.parseFloat(getComputedStyle(main).borderRightWidth) - box!.right),
            underHead: Math.round(box!.top - bar!.bottom),
            headLine: getComputedStyle(document.querySelector(".sq-bar")!).borderBottomWidth,
            resultLine: [Math.round(result.getBoundingClientRect().top - box!.bottom), getComputedStyle(result).borderTopWidth],
          };
        });
        expect(look).toEqual({
          plain: true,
          edge: "0px",
          corner: "0px",
          foot: false,
          left: 0,
          right: 0,
          underHead: 0,
          headLine: "0px",
          resultLine: [0, "1px"],
        });
        // the head holds only "Ausführen" and the menu of the other ways, on the phone also the way to the side
        expect(await tab.locator(".sq-bar button").filter({ visible: true }).count()).toBe(view === phone ? 3 : 2);
        expect(
          await tab.locator('.sq-bar [data-k2-part="SplitButton"]').getByRole("button", { name: "Ausführen", exact: true }).count(),
        ).toBe(1);
        expect(await tab.getByText("Noch nichts ausgeführt.", { exact: true }).count()).toBe(1);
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

  for (const view of [wide, phone]) {
    test(`after an edit an answer says first that it is from before, also an error of a run the edit fell into (${view.name})`, async () => {
      const slow = gate();
      const { context, tab, errors } = await openConsole(view, `${CONSOLE}?draft`, async (tab) => {
        await serve(tab, slow.opened);
      });
      try {
        const query = "SELECT p.value FROM rechnungen AS r, json_each(r.positionen) AS p";
        await editor(tab).fill(query);
        await runButton(tab).click();
        await tab.getByText("Das Ergebnis ist bei 1 MB abgeschnitten.", { exact: false }).waitFor();
        expect(await noteShows(tab)).toBe(false);
        await editor(tab).fill(`${query} LIMIT 20`);
        expect(await tab.locator(".sq-facts").innerText()).toStartWith("vor der Änderung · 6.214 Zeilen");
        expect(await noteShows(tab)).toBe(true);
        await shoot(tab, `sql-before-${view.name}`);

        await editor(tab).fill(`${REVENUE_BY_CUSTOMER}\n-- langsam`);
        await runButton(tab).click();
        await tab.getByRole("button", { name: "Abbrechen", exact: true }).waitFor();
        // the first line goes while the query runs: line 3 of the answer is the second one now
        await editor(tab).fill(REVENUE_BY_CUSTOMER.slice(REVENUE_BY_CUSTOMER.indexOf("\n") + 1));
        slow.open();
        const alert = tab.locator(".sq-err");
        await alert.waitFor();
        expect(await alert.innerText()).toContain("Zeile 3, Zeichen 27");
        expect(await noteShows(tab)).toBe(true);
        // nothing in the text of now is marked or replaced for it
        expect(await alert.getByRole("button").count()).toBe(0);
        expect(await tab.locator(".sq-ed [data-mistake]").count()).toBe(0);
        await shoot(tab, `sql-error-before-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        slow.open();
        await context.close();
      }
    }, 30_000);

    test(`a result over 1 MB scrolls through every returned row and exports the same rows (${view.name})`, async () => {
      let calls: Call[] = [];
      const { context, tab, errors } = await openConsole(view, `${CONSOLE}?draft`, async (tab) => {
        calls = await serve(tab);
      });
      try {
        await editor(tab).fill("SELECT r.nr, p.value ->> 'bezeichnung' AS bezeichnung\nFROM rechnungen AS r, json_each(r.positionen) AS p");
        await runButton(tab).click();
        await tab.getByText("Das Ergebnis ist bei 1 MB abgeschnitten.", { exact: false }).waitFor();
        const region = tab.getByRole("region", { name: "Ergebnis", exact: true });
        const rows = region.locator("tbody tr");
        const first = region.getByText("RE-2026-00001", { exact: true });
        const last = region.getByText("RE-2026-03107", { exact: true });
        await first.nth(1).waitFor();
        expect(await rows.count()).toBeLessThan(100);
        expect(await region.locator("table").getAttribute("aria-rowcount")).toBe("6215");
        const columns = () => region.locator("th").evaluateAll((heads) => heads.map((head) => head.getBoundingClientRect().width));
        const widths = await columns();
        await shoot(tab, `sql-cut-${view.name}`);
        await region.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await last.nth(1).waitFor();
        expect(await region.locator('tr[aria-rowindex="6215"]').innerText()).toContain("RE-2026-03107");
        expect(await first.count()).toBe(0);
        expect(await rows.count()).toBeLessThan(100);
        expect(await columns()).toEqual(widths);
        await region.evaluate((el) => {
          el.scrollTop = 0;
        });
        await first.nth(1).waitFor();
        expect(await last.count()).toBe(0);
        expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
        const [download] = await Promise.all([tab.waitForEvent("download"), tab.getByRole("button", { name: "CSV" }).click()]);
        const lines = (await streamText(await download.createReadStream())).split("\r\n");
        expect(lines).toHaveLength(6215);
        expect(lines.at(-1)).toStartWith("RE-2026-03107,");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
  }

  test("a table's name stands in its colour also quoted or in other letters; a quoted keyword or another name does not", async () => {
    const { context, tab, errors } = await openConsole(wide, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      await editor(tab).fill('SELECT "select", r.nr FROM "rechnungen" AS r JOIN Kunden AS k ON k.id = r.kunde');
      const tables = tab.locator('.sq-ed .k2-codefield-token[data-kind="table"]');
      await tab.waitForFunction(() => document.querySelectorAll('.sq-ed .k2-codefield-token[data-kind="table"]').length === 2);
      expect(await tables.allInnerTexts()).toEqual(['"rechnungen"', "Kunden"]);
      // a quoted name is a name, never a keyword
      expect(await tab.locator('.sq-ed .k2-codefield-token[data-kind="keyword"]').allInnerTexts()).toEqual([
        "SELECT",
        "FROM",
        "AS",
        "JOIN",
        "AS",
        "ON",
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("the menu beside Ausführen holds the assistant and keeping the query: a change to the open one, once there is one", async () => {
    for (const view of [wide, phone]) {
      let calls: Call[] = [];
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        calls = await serve(tab);
      });
      try {
        const more = tab.getByRole("button", { name: "Weitere Aktionen", exact: true });
        await more.click();
        const items = tab.getByRole("menuitem");
        await items.first().waitFor();
        const shown = await items.filter({ visible: true }).allInnerTexts();
        expect(shown.length).toBe(2);
        expect(shown[0]).toBe("Mit Gustav auswerten");
        // the open query is unchanged: keeping it waits, and says why
        expect(shown[1]).toStartWith("Änderung merken");
        expect(shown[1]).toContain("Seit dem Merken ist nichts geändert.");
        expect(await tab.getByRole("menuitem", { name: /^Änderung merken/ }).isDisabled()).toBe(true);
        await shoot(tab, `sql-menu-${view.name}`);
        await tab.keyboard.press("Escape");
        await items.first().waitFor({ state: "hidden" });

        // the query runs and is changed after: its 18 rows are none of the changed query
        await runButton(tab).click();
        await tab.getByText("Campus-Café Nord", { exact: true }).waitFor();
        await editor(tab).click();
        await editor(tab).press("ControlOrMeta+End");
        await editor(tab).pressSequentially(" ");
        await more.click();
        const keep = tab.getByRole("menuitem", { name: /^Änderung merken/ });
        await keep.waitFor();
        expect(await keep.isDisabled()).toBe(false);
        expect(await keep.innerText()).toBe("Änderung merken");
        expect(await tab.locator(".sq-bar .qname-changed").count()).toBe(1);
        // keeping the change sends the editor's text to the open saved query; the name no longer says "geändert"
        const sql = await editor(tab).inputValue();
        await keep.click();
        await tab.locator(".sq-bar .qname-changed").waitFor({ state: "detached" });
        // run as it stands, a changed query takes its row count along
        await editor(tab).pressSequentially(" ");
        await runButton(tab).click();
        await runButton(tab).waitFor();
        await tab.getByText("Campus-Café Nord", { exact: true }).waitFor();
        await more.click();
        await keep.click();
        await tab.locator(".sq-bar .qname-changed").waitFor({ state: "detached" });
        const path = "/saved/9c7e1f20-3a4b-4c5d-8e6f-000000000001";
        expect(calls.filter((call) => call.method === "PATCH")).toEqual([
          { method: "PATCH", path, query: "", body: { sql, rows: null } },
          { method: "PATCH", path, query: "", body: { sql: `${sql} `, rows: 18 } },
        ]);
        expect(await tab.locator(".sq-bar .qname-text").innerText()).toBe("Offene Rechnungen, älteste zuerst");
        await more.click();
        expect(await tab.getByRole("menuitem", { name: /^Änderung merken/ }).isDisabled()).toBe(true);
        await tab.keyboard.press("Escape");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("on the phone the keys alone keep a new query: menu, name, cancel and save; the focus comes back to the menu's button", async () => {
    const { context, tab, errors } = await openConsole(phone, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      const split = tab.locator('.sq-bar [data-k2-part="SplitButton"]');
      const more = split.getByRole("button", { name: "Weitere Aktionen", exact: true });
      const focusInSplit = () => split.evaluate((element) => element.contains(document.activeElement));
      const naming = tab.getByRole("dialog", { name: "Abfrage merken" });
      // the menu opens from its button with Enter; the arrows walk to "Merken", Enter takes it
      const openNaming = async () => {
        await more.focus();
        await tab.keyboard.press("Enter");
        await tab.getByRole("menuitem", { name: "Merken", exact: true }).waitFor();
        for (let step = 0; step < 4; step++) {
          if (await tab.getByRole("menuitem", { name: "Merken", exact: true }).evaluate((item) => item === document.activeElement)) break;
          await tab.keyboard.press("ArrowDown");
        }
        expect(await tab.getByRole("menuitem", { name: "Merken", exact: true }).evaluate((item) => item === document.activeElement)).toBe(
          true,
        );
        await tab.keyboard.press("Enter");
        await naming.waitFor();
        await settled(tab);
      };

      const cancel = naming.getByRole("button", { name: "Abbrechen", exact: true });
      const name = naming.getByRole("textbox", { name: "Name", exact: true });

      // on the phone the dialog starts on its first action, not in the text field, so no keyboard opens unasked
      await openNaming();
      expect(await isFocused(cancel)).toBe(true);
      await tab.keyboard.press("Enter");
      await naming.waitFor({ state: "hidden" });
      await settled(tab);
      expect(await focusInSplit()).toBe(true);
      expect(await tab.locator(".sq-bar .qname-text").innerText()).toBe("Neue Abfrage");

      // Escape cancels too
      await openNaming();
      await tab.keyboard.press("Escape");
      await naming.waitFor({ state: "hidden" });
      await settled(tab);
      expect(await focusInSplit()).toBe(true);

      // Shift+Tab reaches the name; Enter in it keeps the query under that name
      await openNaming();
      await tab.keyboard.press("Shift+Tab");
      expect(await isFocused(name)).toBe(true);
      await tab.keyboard.press("ControlOrMeta+a");
      await tab.keyboard.type("Umsatz je Monat");
      await tab.keyboard.press("Enter");
      await naming.waitFor({ state: "hidden" });
      await settled(tab);
      expect(await focusInSplit()).toBe(true);
      expect(await tab.locator(".sq-bar .qname-text").innerText()).toBe("Umsatz je Monat");
      expect(new URL(tab.url()).searchParams.get("q")).toBe("9c7e1f20-3a4b-4c5d-8e6f-000000000099");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("typing a name after an alias offers the fields of its table", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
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
        // each name with its field type's symbol, and under them whose fields they are and the keys
        expect(await list.getByRole("option").first().locator(".k2-icon").getAttribute("data-name")).toBe("currency-euro");
        const foot = tab.locator('[data-k2-part="CodeField.popup"] .k2-codefield-popfoot');
        expect(await foot.innerText()).toBe("Felder von rechnungen · ↵ einsetzen · Esc schließen");
        expect(await list.getAttribute("aria-describedby")).toBe(await foot.getAttribute("id"));
        await shoot(tab, `sql-complete-${view.name}`);
        await area.press("Enter");
        expect(await area.inputValue()).toEndWith("AND r.brutto");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("a query is saved under a name, deleted and brought back; a run of the history loads without running", async () => {
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      // a new query is kept from the menu beside "Ausführen", under the name its first comment gives
      await tab.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Merken", exact: true }).click();
      const naming = tab.getByRole("dialog", { name: "Abfrage merken" });
      const name = naming.getByRole("textbox", { name: "Name", exact: true });
      expect(await name.inputValue()).toBe("Offene Rechnungen, älteste zuerst");
      await name.fill("Umsatz je Monat");
      await naming.getByRole("button", { name: "Merken", exact: true }).click();
      await naming.waitFor({ state: "hidden" });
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
      // a run is named as its query names itself, under the day it ran on
      const previous = tab.getByRole("group", { name: "Heute", exact: true }).getByRole("button").nth(1);
      expect(await previous.innerText()).toContain("Umsatz je Kunde");
      expect(await previous.innerText()).toContain("Fehler in Zeile 3");
      expect(await previous.locator("time").getAttribute("datetime")).toBe("2026-11-30T09:38:00.000Z");
      await previous.click();
      expect(await editor(tab).inputValue()).toStartWith("-- Umsatz je Kunde");
      expect(await tab.getByText("Noch nichts ausgeführt.", { exact: true }).count()).toBe(1);
      await shoot(tab, "sql-history-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a query on its way to be kept holds its dialog, and a refusal lets it go again", async () => {
    const answer = Promise.withResolvers<void>();
    let sent = 0;
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
      await tab.route(/\/sql\/saved$/, async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        sent++;
        await answer.promise;
        await route.fulfill({ status: 409, json: { message: "full" } });
      });
    });
    try {
      await tab.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Merken", exact: true }).click();
      const naming = tab.getByRole("dialog", { name: "Abfrage merken" });
      const cancel = naming.getByRole("button", { name: "Abbrechen", exact: true });
      await naming.getByRole("textbox", { name: "Name", exact: true }).fill("Umsatz je Monat");
      await Promise.all([
        tab.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/sql/saved")),
        tab.keyboard.press("Enter"),
      ]);
      // Enter again keeps no second copy, and neither key nor button lets go of a query that may be kept already
      await tab.keyboard.press("Enter");
      await tab.keyboard.press("Escape");
      await settled(tab);
      await naming.waitFor({ state: "visible" });
      expect(await cancel.isDisabled()).toBe(true);
      answer.resolve();
      await cancel.and(tab.locator(":enabled")).click();
      await naming.waitFor({ state: "hidden" });
      expect(sent).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      answer.resolve();
      await context.close();
    }
  }, 30_000);

  test("opening another query ends a slow run: its answer never shows, and the new query runs at once", async () => {
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls: Call[] = [];
    const { context, tab, errors } = await openConsole(wide, CONSOLE, async (tab) => {
      calls = await serve(tab, slow);
    });
    try {
      await editor(tab).fill("-- langsam\nSELECT * FROM rechnungen");
      await runButton(tab).click();
      await tab.getByRole("button", { name: "Abbrechen", exact: true }).waitFor();
      await tab
        .locator(".sq-seg")
        .getByText(/^Gemerkt/)
        .click();
      await tab.locator(".sq-side").getByText("Umsatz je Kunde", { exact: true }).click();
      // what was typed stands nowhere else yet: the console asks before the other query takes its place
      await tab.getByRole("alertdialog").getByRole("button", { name: "Verwerfen und öffnen", exact: true }).click();
      await tab.getByText("Noch nichts ausgeführt.", { exact: true }).waitFor();
      expect(await editor(tab).inputValue()).toStartWith("-- Umsatz je Kunde");
      // Run answers at once, for the query now in the editor
      await runButton(tab).click();
      await tab.locator(".sq-err").waitFor();
      expect(calls.filter((call) => call.method === "POST" && call.path === "").map((call) => (call.body as { sql: string }).sql)).toEqual([
        "-- langsam\nSELECT * FROM rechnungen",
        REVENUE_BY_CUSTOMER,
      ]);
      // the slow answer comes late and changes nothing
      release();
      await settled(tab);
      expect(await tab.locator(".sq-err").count()).toBe(1);
      expect(await tab.getByText("Campus-Café Nord", { exact: true }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      release();
      await context.close();
    }
  }, 30_000);

  test("of two answers for the history the later one stays, also when the older one comes last", async () => {
    const slow = gate();
    let asked = 0;
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
      await tab.route(/\/sql\/runs/, async (route) => {
        if (++asked > 1) return route.fallback();
        await slow.opened;
        return route.fulfill({ json: sqlConsoleFixture().runs });
      });
    });
    try {
      await showSide(tab, wide, "Verlauf");
      for (const sql of ["SELECT 1", "SELECT 2"]) {
        await editor(tab).fill(sql);
        await runButton(tab).click();
        await runButton(tab).waitFor();
      }
      const newest = tab.getByRole("group", { name: "Heute", exact: true }).getByRole("button").filter({ hasText: "SELECT 2" });
      await newest.waitFor();
      const [late] = await Promise.all([tab.waitForResponse(/\/sql\/runs/), slow.open()]);
      await late.finished();
      await settled(tab);
      expect(asked).toBe(2);
      expect(await newest.count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      slow.open();
      await context.close();
    }
  }, 30_000);

  test("after a saved query is deleted, the next page begins where the list now ends", async () => {
    let calls: Call[] = [];
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?worst`, async (tab) => {
      calls = await serve(tab);
    });
    try {
      await tab
        .locator(".sq-seg")
        .getByText(/^Gemerkt/)
        .click();
      await tab.getByRole("button", { name: "Mehr zu Ü", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Löschen", exact: true }).click();
      await tab.getByText("„Ü“ gelöscht", { exact: true }).waitFor();
      await tab.getByRole("button", { name: "Weitere laden" }).click();
      await tab.getByText("Seite zwei").waitFor();
      // two of the first page were read, one is gone: the third in the list is now the second
      expect(calls.filter((call) => call.method === "GET" && call.path === "/saved").map((call) => call.query)).toEqual(["?after=1"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a saved query past the first page opens from the address; its Windows line ends count as one", async () => {
    let calls: Call[] = [];
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?jenseits`, async (tab) => {
      calls = await serve(tab);
    });
    try {
      const text = "-- Zahlungen ohne Rechnung\nSELECT z.betrag\nFROM zahlungen AS z\nWHERE ";
      expect(await tab.locator(".sq-bar .qname").innerText()).toBe("Zahlungen ohne Rechnung");
      expect(await editor(tab).inputValue()).toBe(text);
      // a name from the side goes in where the caret stands, at the very end
      await editor(tab).click();
      await editor(tab).press("ControlOrMeta+End");
      await tab.locator(".sq-side .tb-name").filter({ hasText: "Rechnungen" }).first().click();
      expect(await editor(tab).inputValue()).toBe(`${text}rechnungen`);
      await runButton(tab).click();
      await tab.getByText("Campus-Café Nord", { exact: true }).waitFor();
      expect((calls.find((call) => call.method === "POST")?.body as { sql: string }).sql).toBe(`${text}rechnungen`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  /** The worst case of `?worst`: 200 tables of 200 fields, long unbroken names, a result of 14 long columns. */
  const openWorst = async (view: View) => {
    const page = await openConsole(view, `${CONSOLE}?worst`, async (tab) => {
      await serve(tab);
    });
    const sideways = () => page.tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    return { ...page, sideways };
  };
  /** Types into the search of the tables and waits until every table followed. */
  const searchTables = async (tab: Page, word: string) => {
    await tab.getByRole("searchbox", { name: "Tabelle oder Feld", exact: true }).fill(word);
    await treeDone(tab);
  };

  for (const view of [wide, phone]) {
    test(`the worst case keeps its shape: the result cuts long values, the page never scrolls sideways (${view.name})`, async () => {
      const { context, tab, errors, sideways } = await openWorst(view);
      try {
        await runButton(tab).click();
        // the result's own table: while the run lasts, a placeholder table of the same class stands in its place
        const rows = tab.getByRole("region", { name: "Ergebnis", exact: true }).locator("tbody tr");
        await rows.nth(1).waitFor();
        expect(await sideways()).toBe(0);
        const cell = await rows.nth(1).locator("td").nth(2).boundingBox();
        expect(cell?.width).toBeLessThanOrEqual(481);
        await shoot(tab, `sql-worst-${view.name}`);
        expect(await axeViolations(tab, ".sq-main")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

    test(`the worst case keeps its shape: 200 table lines, a few fields found under each, all of one on request (${view.name})`, async () => {
      const { context, tab, errors, sideways } = await openWorst(view);
      try {
        // 200 tables, each with its label and its name in SQL to read, however long they are
        await showSide(tab, view, "Tabellen");
        await settled(tab);
        const lines = await tab.locator(".sq-tree .tb").evaluateAll((all) =>
          all.map((line) => {
            const box = line.getBoundingClientRect();
            const [label, name] = [line.querySelector("b")!, line.querySelector(".tb-name")!].map((each) => each.getBoundingClientRect());
            return box.height === 36 && label!.width >= 40 && name!.width >= 40 && label!.right <= name!.left && name!.right < box.right;
          }),
        );
        expect(lines).toEqual(Array.from({ length: 200 }, () => true));
        expect(await sideways()).toBe(0);
        await shoot(tab, `sql-worst-tables-${view.name}`);
        // a word that 198 fields of 199 tables hold: a few stand under each table, and a line opens the others of one
        const fields = tab.locator(".sq-tree .fl");
        await searchTables(tab, "feld");
        expect(await fields.count()).toBe(199 * 6);
        await shoot(tab, `sql-worst-search-${view.name}`);
        const more = tab.locator(".sq-tree .fl-more").first();
        expect(await more.innerText()).toBe("193 weitere Felder zeigen");
        await more.click();
        expect(await fields.count()).toBe(198 * 6 + 198);
        const first = tab.locator('.sq-tree [role="group"]').first().getByRole("button");
        expect(await first.count()).toBe(198);
        // the line is gone, and the focus stands on the first field that came for it
        expect(await isFocused(first.nth(5))).toBe(true);
        expect(await axeViolations(tab, ".sq-side")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

    test(`the worst case keeps its shape: cut names and types say their full words (${view.name})`, async () => {
      const { context, tab, errors } = await openWorst(view);
      try {
        await showSide(tab, view, "Tabellen");
        // a name or a type that is cut has its full words on hover
        for (const word of ["f_abrechnung", "verweis"]) {
          await searchTables(tab, word);
          const cut = await tab
            .locator(".sq-tree :is(.fl-name, .fl-type)")
            .evaluateAll((all) =>
              all
                .filter((words) => words.scrollWidth > words.clientWidth)
                .map((words) => words.getAttribute("title") === words.textContent),
            );
          expect(cut.length).toBeGreaterThanOrEqual(199);
          expect(cut).not.toContain(false);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

    test(`the worst case keeps its shape: a table found by its name stays closed, the lists end as they should (${view.name})`, async () => {
      const { context, tab, errors } = await openWorst(view);
      try {
        await showSide(tab, view, "Tabellen");
        // a table found by its own name stays closed
        await searchTables(tab, "tabelle 1");
        expect(await tab.locator(".sq-tree .tb").count()).toBeGreaterThan(50);
        expect(await tab.locator(".sq-tree .fl").count()).toBe(0);
        await searchTables(tab, "");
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
        expect(await axeViolations(tab, ".sq-side")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
  }

  test("a letter in the search of 200 tables reaches the first at once and the others slice by slice", async () => {
    const { context, tab, errors } = await openWorst(wide);
    try {
      // the clock runs 10 ms with each look, so a slice of the search is a few tables on every machine
      const atOnce = await tab.evaluate(() => {
        let now = 0;
        performance.now = () => (now += 10);
        const input = document.querySelector<HTMLInputElement>(".sq-find input")!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "feld");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const groups = document.querySelectorAll('.sq-tree [role="group"]');
        return { tables: groups.length, busy: document.querySelector(".sq-tree")!.getAttribute("aria-busy") };
      });
      expect(atOnce.busy).toBe("true");
      expect(atOnce.tables).toBeGreaterThan(0);
      expect(atOnce.tables).toBeLessThan(20);
      await treeDone(tab);
      expect(await tab.locator(".sq-tree .fl").count()).toBe(199 * 6);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  // the way of the approved mockup: find a table, open it, put a column in, run, and take the query back from the history
  for (const view of [wide, phone]) {
    test(`a table is found and opened, its column goes into the query, and the run comes back from the history (${view.name})`, async () => {
      let calls: Call[] = [];
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        calls = await serve(tab);
      });
      try {
        const side = tab.getByRole("complementary", { name: "Tabellen, gemerkte Abfragen und Verlauf", exact: true });
        const parts = side.getByRole("group", { name: "Ersatzteile", exact: true });
        const line = side.getByRole("button", { name: "Ersatzteile", exact: true });
        await editor(tab).fill("SELECT  FROM ersatzteile");
        await editor(tab).evaluate((area: HTMLTextAreaElement) => area.setSelectionRange(7, 7));
        await showSide(tab, view, "Tabellen");
        await settled(tab);

        // the drawing's numbers: the side 300 px wide or the whole phone, its tabs 48, the search 36, a table 36, a column 32
        const edge = view === phone ? 16 : 20;
        const at = await tab.evaluate(() => {
          const place = document.querySelector(".sq-side")!.getBoundingClientRect();
          // WebKit draws a scrollbar that takes room; the edges count from where the scrolled place ends
          const body = document.querySelector<HTMLElement>(".sq-side-body")!;
          const bar = body.offsetWidth - body.clientWidth;
          const of = (part: string) => {
            const found = document.querySelector(`.sq-side ${part}`)!;
            const box = found.getBoundingClientRect();
            const right = place.right - (body.contains(found) ? bar : 0);
            return [box.left - place.left, box.top - place.top, right - box.right, box.height].map(Math.round);
          };
          return {
            bar,
            width: place.width,
            head: of(".sq-seg"),
            search: of(".sq-find > *"),
            table: of(".tb"),
            sign: of(".tb-open > :first-child"),
            chevron: of(".tb-chev"),
            column: of(".fl"),
            name: of(".fl-name").slice(0, 1),
            type: of(".fl-type").slice(2, 3),
          };
        });
        const field = view === phone ? 44 : 36;
        const first = 48 + edge + field + edge;
        // where the sign and the chevron end, counted from the other side
        const across = (view === phone ? 390 : 300) - at.bar - edge - 17;
        expect(at).toEqual({
          bar: at.bar,
          width: view === phone ? 390 : 300,
          head: [0, 0, 0, 48],
          search: [edge, 48 + edge, edge, field],
          table: [0, first, 0, 36],
          sign: [edge, first + 10, across, 17],
          chevron: [across, first + 10, edge, 17],
          column: [0, first + 36, 0, 32],
          name: [44],
          type: [edge],
        });
        await shoot(tab, `sql-tables-${view.name}`);
        expect(await axeViolations(tab)).toEqual([]);

        // the search opens what it finds and shows only the columns meant; a line folds it again
        const search = side.getByRole("searchbox", { name: "Tabelle oder Feld", exact: true });
        await search.fill("mindest");
        expect(await side.locator(".tb").count()).toBe(1);
        expect(await parts.getByRole("button").allInnerTexts()).toEqual(["mindestbestand\nText"]);
        await line.click();
        expect(await line.getAttribute("aria-expanded")).toBe("false");
        await search.fill("gibt es nicht");
        const nothing = side.getByText("Keine Tabelle und kein Feld passt.");
        await nothing.waitFor();
        await settled(tab);
        // the phone's keyboard covers the lower half: the words stand over it, right under the field
        if (view === phone) expect((await nothing.boundingBox())!.y).toBeLessThan(view.height / 2);
        await shoot(tab, `sql-nothing-${view.name}`);
        await search.fill("");
        await treeDone(tab);
        expect(await side.locator(".tb").count()).toBe(6);
        expect(await line.getAttribute("aria-expanded")).toBe("false");
        await line.click();
        expect(await line.getAttribute("aria-expanded")).toBe("true");

        // a column goes in where the caret stands, and the person writes on
        await parts.getByRole("button", { name: /^mindestbestand/ }).click();
        const query = "SELECT mindestbestand FROM ersatzteile";
        expect(await editor(tab).inputValue()).toBe(query);
        expect(await isFocused(editor(tab))).toBe(true);
        await tab.locator(".sq-side").waitFor({ state: view === phone ? "hidden" : "visible" });

        await runButton(tab).click();
        await tab.getByText("Campus-Café Nord", { exact: true }).waitFor();
        expect(calls.filter((call) => call.path === "").map((call) => call.body)).toEqual([{ sql: query }]);
        await editor(tab).fill("SELECT 2");
        // the result stays, and says that it answers the query as it was
        expect(await tab.locator(".sq-meta").innerText()).toContain("vor der Änderung");
        await showSide(tab, view, "Verlauf");
        // the list comes in again after the run: the newest entry is this one only then
        const last = side.getByRole("group", { name: "Heute", exact: true }).getByRole("button").filter({ hasText: query });
        await last.waitFor();
        expect(await side.locator(".h.run").first().innerText()).toContain(query);
        await shoot(tab, `sql-runs-${view.name}`);
        expect(await axeViolations(tab)).toEqual([]);
        // "SELECT 2" is neither run nor saved: it stays until the person lets it go
        await last.click();
        const question = tab.getByRole("alertdialog", { name: "Änderungen an der Abfrage verwerfen?" });
        await question.getByRole("button", { name: "Abbrechen", exact: true }).click();
        await question.waitFor({ state: "hidden" });
        // on the phone the editor waits behind the side, so it is read without its role
        expect(await tab.locator(".sq-ed textarea").inputValue()).toBe("SELECT 2");
        await last.click();
        await question.getByRole("button", { name: "Verwerfen und öffnen", exact: true }).click();
        await question.waitFor({ state: "hidden" });
        await settled(tab);
        expect(await editor(tab).inputValue()).toBe(query);
        expect(await isFocused(editor(tab))).toBe(true);
        await tab.locator(".sq-side").waitFor({ state: view === phone ? "hidden" : "visible" });
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
  }

  test("on the phone the side takes the place of the editor; Escape and its × bring the editor and the focus back", async () => {
    const { context, tab, errors } = await openConsole(phone, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      const way = tab.getByRole("button", { name: "Tabellen, gemerkte Abfragen und Verlauf", exact: true });
      const main = tab.locator(".sq-main");
      await way.click();
      await main.waitFor({ state: "hidden" });
      expect(await isFocused(tab.locator(".sq-seg").getByRole("button", { name: "Tabellen", exact: true }))).toBe(true);
      await tab.keyboard.press("Escape");
      await main.waitFor();
      expect(await isFocused(way)).toBe(true);
      await showSide(tab, phone, "Gemerkt");
      await tab.getByText("Ersatzteile unter Mindestbestand", { exact: true }).waitFor();
      await shoot(tab, "sql-saved-390");
      await tab.getByRole("button", { name: "Zurück zum Editor", exact: true }).click();
      expect(await isFocused(way)).toBe(true);
      await showSide(tab, phone, "Gemerkt");
      await tab.locator(".sq-side").getByText("Umsatz je Kunde", { exact: true }).click();
      expect(await editor(tab).inputValue()).toStartWith("-- Umsatz je Kunde");
      await main.waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("nothing found, no tables, a query that was not sent and a history that did not load each say so, with a way on", async () => {
    const slow = gate();
    const { context, tab } = await openConsole(wide, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      const search = tab.getByRole("searchbox", { name: "Tabelle oder Feld", exact: true });
      await search.fill("gibt es nicht");
      await tab.getByText("Keine Tabelle und kein Feld passt.").waitFor();
      await tab.getByRole("button", { name: "Suche zurücksetzen", exact: true }).click();
      expect(await tab.locator(".sq-side .tb").count()).toBe(6);
      expect(await isFocused(search)).toBe(true);

      let down = true;
      await tab.route(/\/sql$/, (route) =>
        down ? route.fulfill({ status: 500, json: { code: "INTERNAL", message: "x" } }) : route.fallback(),
      );
      await tab.route(/\/sql\/runs/, (route) =>
        down ? route.fulfill({ status: 500, json: { code: "INTERNAL", message: "x" } }) : route.fallback(),
      );
      await runButton(tab).click();
      await tab.getByText("Die Abfrage ließ sich nicht senden.").waitFor();
      await shoot(tab, "sql-failed-1440");
      down = false;
      await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
      await tab.getByText("Campus-Café Nord", { exact: true }).waitFor();

      // the query runs, but its run does not come into the history
      await tab.unroute(/\/sql$/);
      down = true;
      await runButton(tab).click();
      await showSide(tab, wide, "Verlauf");
      await tab.getByText("Verlauf nicht aktualisiert.").waitFor();
      await shoot(tab, "sql-runs-failed-1440");
      down = false;
      await tab.route(/\/sql\/runs/, async (route) => {
        await slow.opened;
        return route.fallback();
      });
      const again = tab.getByRole("button", { name: "Erneut versuchen", exact: true });
      expect(await again.getAttribute("aria-busy")).toBe(null);
      await again.click();
      expect(await again.getAttribute("aria-busy")).toBe("true");
      slow.open();
      await tab.getByText("Verlauf nicht aktualisiert.").waitFor({ state: "detached" });
    } finally {
      slow.open();
      await context.close();
    }

    for (const view of [wide, phone]) {
      const empty = await openConsole(view, `${CONSOLE}?leer`, async (tab) => {
        await serve(tab);
      });
      try {
        await showSide(empty.tab, view, "Tabellen");
        await empty.tab.getByText("Diese Base hat noch keine Tabellen.", { exact: true }).waitFor();
        expect(await empty.tab.getByRole("searchbox", { name: "Tabelle oder Feld" }).count()).toBe(0);
        await shoot(empty.tab, `sql-no-tables-${view.name}`);
        expect(await axeViolations(empty.tab)).toEqual([]);
        // every tab of the side has the motif over its sentence, as the result beside it has on a wide screen
        for (const which of ["Tabellen", "Gemerkt", "Verlauf"]) {
          await empty.tab.locator(".sq-seg").getByText(which, { exact: true }).click();
          expect(
            await empty.tab.locator('.sq-side [data-k2-part="Empty"] [data-k2-part="Illustration"]').filter({ visible: true }).count(),
          ).toBe(1);
          expect(await empty.tab.locator('.sq [data-k2-part="Illustration"]').filter({ visible: true }).count()).toBe(
            view === wide ? 2 : 1,
          );
        }
        expect(empty.errors).toEqual([]);
      } finally {
        await empty.context.close();
      }
    }
  }, 60_000);
});
